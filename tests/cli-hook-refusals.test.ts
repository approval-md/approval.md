/**
 * The hook's hand-off of a refusal record (APRV-545), through the real CLI.
 *
 * The first property, and the one every other line here leans on: with
 * `audit.record_refusals` absent or false, nothing is spawned, no sibling file
 * or lock appears, and the hook's stdout bytes and exit code are the ones it
 * printed before this feature existed. With it on, a recorded deny is printed
 * FIRST and identically, and a detached child appends one record beside the
 * ledger, which itself does not move.
 *
 * Spawn the compiled CLI; never hand-write log lines.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { commandHook } from "../src/cli/hook.js";
import { refusalHandOffs, type RefusalHandOffMessage } from "../src/cli/refusal-handoff.js";
import { recordHandOff, REFUSAL_CHILD_STALL_ENV } from "../src/cli/refusal-child.js";
import { policyBytesHash } from "../src/core/attest.js";
import { openWindow } from "../src/core/gate-window.js";
import { refusalPayload, refusalsPathFor } from "../src/core/refusal-record.js";
import { holderRecord } from "../src/core/log-lock.js";
import { HARNESS_KINDS, type HarnessKind } from "../src/core/harness-version.js";
import { REFUSAL_HASH_KEY_ENV, refusalKeyId } from "../src/core/refusal-fingerprint.js";
import { verifyRefusals } from "../src/core/refusals-verify.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-hook-refusals-")));
let counter = 0;

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const LOG = ".approval/log/events.jsonl";
const REFUSALS = ".approval/log/refusals.jsonl";
const KEY_A = "11".repeat(32);
const KEY_B = "22".repeat(32);

type Switch = "absent" | "false" | "true";

function policy(switchState: Switch, extra: string[] = []): string {
  return [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: manual",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    "classes:",
    "  read.*:",
    "    autonomy: autonomous",
    "  network.call:",
    "    autonomy: human-only",
    "  files.write.*:",
    "    autonomy: human-only",
    ...extra,
    ...(switchState === "absent" ? [] : ["audit:", `  record_refusals: ${switchState}`]),
    "```",
    "",
  ].join("\n");
}

function baseEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["APPROVAL_HUMAN"];
  delete env[REFUSAL_HASH_KEY_ENV];
  delete env[REFUSAL_CHILD_STALL_ENV];
  delete env["APPROVAL_HOOK_REQUIRE_SANDBOX"];
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

function ready(switchState: Switch, extra: string[] = []): string {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "APPROVAL.md"), policy(switchState, extra), "utf8");
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: dir, encoding: "utf8", env: baseEnv() });
  assert.equal(attested.status, 0, attested.stderr);
  return dir;
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

function hook(kind: HarnessKind, dir: string, input: string, env: NodeJS.ProcessEnv = baseEnv()): Run {
  const began = Date.now();
  const result = spawnSync(process.execPath, [CLI_ENTRY, "hook", kind, "--dir", dir], { cwd: dir, encoding: "utf8", env, input });
  assert.equal(result.error, undefined, String(result.error));
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, ms: Date.now() - began };
}

function hookAsync(kind: HarnessKind, dir: string, input: string, env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve, reject) => {
    const began = Date.now();
    const child = spawn(process.execPath, [CLI_ENTRY, "hook", kind, "--dir", dir], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", reject);
    // `exit`, not `close`: the detached child holds no pipe of the hook's, and
    // what is measured is when the hook process itself is gone.
    child.on("exit", (code) => resolve({ code: code ?? -1, stdout, stderr, ms: Date.now() - began }));
    child.stdin.end(input);
  });
}

/** The call each harness sends for `command` (a shell call; Codex's is a patch). */
function envelope(kind: HarnessKind, dir: string, command: string, toolUseId = "tool-1"): string {
  switch (kind) {
    case "claude-code":
      return JSON.stringify({ hook_event_name: "PreToolUse", session_id: "sess-1", tool_use_id: toolUseId, cwd: dir, tool_name: "Bash", tool_input: { command } });
    case "cursor":
      return JSON.stringify({ hook_event_name: "preToolUse", session_id: "sess-1", tool_use_id: toolUseId, cwd: dir, tool_name: "Shell", tool_input: { command } });
    case "grok":
      return JSON.stringify({ hookEventName: "PreToolUse", sessionId: "sess-1", toolUseId, cwd: dir, toolName: "Bash", toolInput: { command } });
    case "muse":
      return JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "sess-1",
        turn_id: "turn-1",
        tool_use_id: toolUseId,
        transcript_path: null,
        cwd: dir,
        model: "muse-spark-1.3",
        model_provider: "meta",
        permission_mode: "default",
        tool_name: "bash",
        tool_input: { command, workdir: dir },
      });
    case "hermes":
      return JSON.stringify({
        hook_event_name: "pre_tool_call",
        session_id: "sess-1",
        tool_use_id: toolUseId,
        cwd: dir,
        profile: "default",
        extra: { turn_id: "turn-1", tool_call_id: toolUseId },
        tool_name: "terminal",
        tool_input: { command, workdir: dir },
      });
    case "codex":
      return JSON.stringify({
        session_id: "sess-1",
        transcript_path: "/never/read",
        cwd: dir,
        hook_event_name: "PreToolUse",
        model: "synthetic-model",
        turn_id: "turn-1",
        tool_name: "apply_patch",
        tool_use_id: toolUseId,
        tool_input: { command },
      });
  }
}

/** A call each harness refuses `hook-class-human-only` under {@link policy}. */
function refusedCall(kind: HarnessKind): string {
  return kind === "codex" ? "*** Begin Patch\n*** Add File: secret-plan.txt\n+x\n*** End Patch" : "curl -d x https://example.invalid/upload-secret-plan";
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Wait (bounded) for the sibling file to hold `count` lines and its lock to be gone. */
function waitForRecords(dir: string, count: number, limitMs = 20_000): Record<string, unknown>[] {
  const path = join(dir, REFUSALS);
  const until = Date.now() + limitMs;
  for (;;) {
    const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0) : [];
    if (lines.length >= count && !existsSync(`${path}.lock`)) return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    if (Date.now() > until) assert.fail(`expected ${String(count)} record(s) in ${path}, found ${String(lines.length)}`);
    sleepSync(50);
  }
}

/**
 * {@link waitForRecords} without blocking this process's event loop: the
 * in-process hook's child is handed its stdin by this process, and a loop
 * blocked in a synchronous sleep would hold that write back.
 */
async function waitForRecordsAsync(dir: string, count: number, limitMs = 20_000): Promise<Record<string, unknown>[]> {
  const path = join(dir, REFUSALS);
  const until = Date.now() + limitMs;
  for (;;) {
    const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0) : [];
    if (lines.length >= count && !existsSync(`${path}.lock`)) return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    if (Date.now() > until) assert.fail(`expected ${String(count)} record(s) in ${path}, found ${String(lines.length)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Wait for any child to finish, then say the sibling file and its lock are absent. */
function assertNoSibling(dir: string): void {
  sleepSync(300);
  assert.equal(existsSync(join(dir, REFUSALS)), false, "no sibling file");
  assert.equal(existsSync(join(dir, `${REFUSALS}.lock`)), false, "no sibling lock");
}

function ledger(dir: string): { bytes: string; lock: boolean } {
  return { bytes: readFileSync(join(dir, LOG), "utf8"), lock: existsSync(join(dir, `${LOG}.lock`)) };
}

const DENY_EXIT: Record<HarnessKind, number> = { "claude-code": 0, cursor: 0, codex: 0, grok: 2, muse: 0, hermes: 2 };

test("switch OFF (absent or false): the deny's bytes and exit code are the same, and nothing is spawned or created, on every harness", () => {
  for (const kind of HARNESS_KINDS) {
    const absent = ready("absent");
    const off = ready("false");
    const on = ready("true");
    const runs = [absent, off, on].map((dir) => ({ dir, before: ledger(dir), run: hook(kind, dir, envelope(kind, dir, refusedCall(kind))) }));
    for (const { run } of runs) {
      assert.equal(run.code, DENY_EXIT[kind], `${kind}: ${run.stdout}${run.stderr}`);
      assert.match(run.stdout, /hook-class-human-only/u, kind);
    }
    // The deny the agent reads is byte-identical whether the switch is absent,
    // false or true, and so is the exit code.
    assert.equal(runs[1]?.run.stdout, runs[0]?.run.stdout, `${kind}: false vs absent`);
    assert.equal(runs[2]?.run.stdout, runs[0]?.run.stdout, `${kind}: true vs absent`);
    assert.equal(runs[1]?.run.stderr, runs[0]?.run.stderr, `${kind}: stderr false vs absent`);
    assert.equal(runs[2]?.run.stderr, runs[0]?.run.stderr, `${kind}: stderr true vs absent`);
    assertNoSibling(absent);
    assertNoSibling(off);
    waitForRecords(on, 1);
    for (const { dir, before } of runs) assert.deepEqual(ledger(dir), before, `${kind}: the ledger did not move`);
  }
});

test("switch OFF: the in-process hook starts no child at all, and ON starts exactly one", async () => {
  const off = ready("absent");
  const on = ready("true");
  const run = (dir: string): number => {
    const out: string[] = [];
    const code = commandHook(["claude-code", "--dir", dir], { out: (text) => out.push(text), err: () => undefined }, dir, () => envelope("claude-code", dir, refusedCall("claude-code")));
    assert.match(out.join(""), /hook-class-human-only/u);
    return code;
  };
  const before = refusalHandOffs.count;
  run(off);
  assert.equal(refusalHandOffs.count, before, "switch off: no hand-off");
  assertNoSibling(off);
  run(on);
  assert.equal(refusalHandOffs.count, before + 1, "switch on: one hand-off");
  await waitForRecordsAsync(on, 1);
});

test("a hand-off that throws leaves the printed deny's stdout, stderr and exit code exactly as with the switch off, on the closed path and the window path", () => {
  const off = ready("absent");
  const on = ready("true");
  const opened = (dir: string): void => {
    const result = openWindow(join(dir, LOG), { durationText: "30m", durationMs: 30 * 60_000, reason: "a hand-off that throws, under a window" }, "human:alice");
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  const run = (dir: string): { code: number; stdout: string; stderr: string } => {
    const out: string[] = [];
    const err: string[] = [];
    const code = commandHook(["claude-code", "--dir", dir], { out: (text) => out.push(text), err: (text) => err.push(text) }, dir, () => envelope("claude-code", dir, refusedCall("claude-code")));
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  // The hand-off's one write to its counter, made to throw: the smallest
  // seam, already there, reached after the switch and the code are checked.
  const real = Object.getOwnPropertyDescriptor(refusalHandOffs, "count");
  assert.ok(real !== undefined);
  let thrown = 0;
  const throwing = (): void => {
    Object.defineProperty(refusalHandOffs, "count", {
      configurable: true,
      enumerable: true,
      get: () => real.value as number,
      set: () => {
        thrown += 1;
        throw new Error("the hand-off failed");
      },
    });
  };
  try {
    for (const path of ["closed", "window"] as const) {
      if (path === "window") {
        opened(off);
        opened(on);
      }
      const expected = run(off);
      assert.match(expected.stdout, /hook-class-human-only/u);
      if (path === "window") assert.match(expected.stdout, /open window does not reach it/u, "the deny came from the window path");
      throwing();
      const before = thrown;
      const actual = run(on);
      Object.defineProperty(refusalHandOffs, "count", real);
      assert.equal(thrown, before + 1, `${path}: the hand-off was reached and threw`);
      assert.deepEqual(actual, expected, `${path}: stdout, stderr and exit code are the switch-off ones`);
    }
  } finally {
    Object.defineProperty(refusalHandOffs, "count", real);
  }
  assertNoSibling(on);
});

test("switch ON: exactly one record with the designed fields and no command text, and the ledger's bytes, head and lock are unchanged", () => {
  const dir = ready("true");
  const before = ledger(dir);
  const command = refusedCall("claude-code");
  const run = hook("claude-code", dir, envelope("claude-code", dir, command, "tool-77"), baseEnv({ [REFUSAL_HASH_KEY_ENV]: KEY_A }));
  assert.equal(run.code, 0);
  assert.match(run.stdout, /"permissionDecision":"deny"/u);
  const [record, ...rest] = waitForRecords(dir, 1);
  assert.equal(rest.length, 0);
  assert.ok(record !== undefined);
  assert.equal(record["event"], "audit.call_refused");
  assert.equal(record["actor"], "system:hook");
  assert.equal(record["seq"], 1);
  assert.equal(record["prev"], null);
  assert.equal(record["task"], "hook:sess-1:tool-77");
  const payload = record["payload"] as Record<string, unknown>;
  assert.equal(payload["refusal_code"], "hook-class-human-only");
  assert.equal(payload["harness"], "claude-code");
  assert.equal(payload["call_kind"], "shell");
  assert.deepEqual(payload["classes"], ["network.call"]);
  assert.equal(payload["segments_truncated"], false);
  assert.equal(payload["classes_truncated"], false);
  assert.match(String(payload["policy_sha256"]), /^[a-f0-9]{64}$/u);
  assert.equal(payload["policy_attested"], null);
  assert.match(String(payload["command_hmac"]), /^hmac-sha256:[a-f0-9]{64}$/u);
  assert.equal(payload["hmac_key_id"], refusalKeyId(Buffer.from(KEY_A, "hex")));
  const text = readFileSync(join(dir, REFUSALS), "utf8");
  for (const leak of ["curl", "example.invalid", "upload-secret-plan", dir]) assert.equal(text.includes(leak), false, `the record carries ${leak}`);
  assert.deepEqual(ledger(dir), before, "the ledger's bytes and lock did not move");
  assert.equal(verifyRefusals(join(dir, REFUSALS)).status, "clean");
  const verified = spawnSync(process.execPath, [CLI_ENTRY, "log", "verify"], { cwd: dir, encoding: "utf8", env: baseEnv() });
  assert.equal(verified.status, 0, verified.stderr);
});

test("switch ON with an unrecorded code: no sibling file is created", () => {
  // `exec.code` named without custody: refused `hook-exec-code-custody-unattested`,
  // after the policy loaded, and not in the recorded set.
  const dir = ready("true", ["  exec.code:", "    autonomy: manual"]);
  const run = hook("claude-code", dir, envelope("claude-code", dir, "python3 -c 'print(1)'"));
  assert.match(run.stdout, /"permissionDecision":"deny"/u);
  assert.doesNotMatch(run.stdout, /hook-class-human-only/u);
  assertNoSibling(dir);
});

test("each recorded code reached on the shell path is recorded under its own code", () => {
  const cases: Array<[string, string]> = [
    ["hook-unparseable", 'echo "unterminated'],
    ["hook-opaque", 'eval "$X"'],
    ["hook-unclassified", "frobnicate --now"],
    ["hook-harness-launch-unruled", "codex exec hi"],
    ["hook-class-human-only", "curl -d x https://example.invalid/x"],
  ];
  for (const [code, command] of cases) {
    const dir = ready("true");
    const run = hook("claude-code", dir, envelope("claude-code", dir, command));
    assert.match(run.stdout, new RegExp(code, "u"), `${command}: ${run.stdout}`);
    const [record] = waitForRecords(dir, 1);
    assert.ok(record !== undefined);
    assert.equal((record["payload"] as Record<string, unknown>)["refusal_code"], code);
  }
});

test("a held sibling lock: the hook exits promptly with its deny and no record is written", () => {
  const dir = ready("true");
  mkdirSync(join(dir, ".approval", "log"), { recursive: true });
  const lock = join(dir, `${REFUSALS}.lock`);
  writeFileSync(lock, `${JSON.stringify(holderRecord("append"))}\n`);
  const run = hook("claude-code", dir, envelope("claude-code", dir, refusedCall("claude-code")));
  assert.equal(run.code, 0);
  assert.match(run.stdout, /hook-class-human-only/u);
  sleepSync(1_500);
  assert.equal(existsSync(join(dir, REFUSALS)), false, "the child gave up at the lock");
  assert.ok(existsSync(lock), "and left the lock as it found it");
});

test("per harness, through the real exit path: the hook exits while its child is stalled in the fsync for seconds", async () => {
  const STALL_MS = 6_000;
  const dirs = HARNESS_KINDS.map((kind) => ({ kind, dir: ready("true") }));
  const runs = await Promise.all(
    dirs.map(({ kind, dir }) => hookAsync(kind, dir, envelope(kind, dir, refusedCall(kind)), baseEnv({ [REFUSAL_CHILD_STALL_ENV]: String(STALL_MS) }))),
  );
  const exitedAt = Date.now();
  for (const [index, run] of runs.entries()) {
    const { kind } = dirs[index] as { kind: HarnessKind; dir: string };
    assert.equal(run.code, DENY_EXIT[kind], `${kind}: ${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /hook-class-human-only/u, kind);
    assert.ok(run.ms < STALL_MS - 1_000, `${kind}: the hook took ${String(run.ms)}ms with its child stalled ${String(STALL_MS)}ms`);
  }
  // The child is still running, inside its stall and holding its own lock,
  // after the hook that started it is gone.
  for (const { kind, dir } of dirs) {
    const lock = join(dir, `${REFUSALS}.lock`);
    while (!existsSync(lock) && Date.now() - exitedAt < STALL_MS) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(lock), `${kind}: the child was seen holding its lock after the hook exited`);
  }
  for (const { dir } of dirs) {
    const [record] = waitForRecords(dir, 1, STALL_MS + 20_000);
    assert.equal(record?.["event"], "audit.call_refused");
  }
});

test("fingerprints: the same call repeats, a different call differs, no key and an invalid key give nulls, two keys differ", () => {
  const dir = ready("true");
  const withKey = baseEnv({ [REFUSAL_HASH_KEY_ENV]: KEY_A });
  hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/a", "t1"), withKey);
  hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/a", "t2"), withKey);
  hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/b", "t3"), withKey);
  hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/a", "t4"), baseEnv());
  const invalid = hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/a", "t5"), baseEnv({ [REFUSAL_HASH_KEY_ENV]: "not-hex" }));
  assert.match(invalid.stderr, new RegExp(`${REFUSAL_HASH_KEY_ENV} is set but is not 64 hex`, "u"));
  assert.doesNotMatch(invalid.stderr, /not-hex/u, "the stderr line never carries the value");
  hook("claude-code", dir, envelope("claude-code", dir, "curl -d x https://example.invalid/a", "t6"), baseEnv({ [REFUSAL_HASH_KEY_ENV]: KEY_B }));
  const records = waitForRecords(dir, 6).map((record) => record["payload"] as Record<string, unknown>);
  const [same1, same2, other, none, bad, keyB] = records;
  assert.equal(same1?.["command_hmac"], same2?.["command_hmac"], "the same call repeats");
  assert.notEqual(same1?.["command_hmac"], other?.["command_hmac"], "a different call differs");
  assert.equal(none?.["command_hmac"], null);
  assert.equal(none?.["hmac_key_id"], null);
  assert.equal(bad?.["command_hmac"], null);
  assert.equal(bad?.["hmac_key_id"], null);
  assert.notEqual(keyB?.["command_hmac"], same1?.["command_hmac"], "two keys differ");
  assert.notEqual(keyB?.["hmac_key_id"], same1?.["hmac_key_id"]);
});

test("the largest record a real hook produces is written after the hook process exits (40 segments, a 1,000-character task, a key)", () => {
  const dir = ready("true");
  const command = Array.from({ length: 40 }, (_, index) => `curl -d x https://example.invalid/segment-${String(index)}`).join(" ; ");
  const session = `s${"x".repeat(499)}`;
  const tool = `t${"y".repeat(499)}`;
  const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: session, tool_use_id: tool, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = hook("claude-code", dir, input, baseEnv({ [REFUSAL_HASH_KEY_ENV]: KEY_A }));
  assert.equal(run.code, 0);
  assert.match(run.stdout, /hook-class-human-only/u);
  const [record] = waitForRecords(dir, 1);
  assert.ok(record !== undefined);
  const payload = record["payload"] as Record<string, unknown>;
  assert.equal((payload["segments"] as unknown[]).length, 32);
  assert.equal(payload["segments_truncated"], true);
  assert.equal(record["task"], `hook:${session}:${tool}`);
  const bytes = Buffer.byteLength(readFileSync(join(dir, REFUSALS), "utf8"));
  assert.ok(bytes > 3_000, `the record is ${String(bytes)} bytes`);
});

test("a hand-off of the largest possible record (about 7.8 KB) survives the handing process exiting at once", () => {
  // The hook writes the hand-off line to the child's stdin and then its
  // process exits. This runs that exact function in a real process that
  // returns from it and exits naturally, with the largest record the schema
  // admits: 32 segments and 8 classes whose names are all hashed, a
  // 1,024-character task and a fingerprint.
  const dir = ready("true");
  const handoff = fileURLToPath(new URL("../src/cli/refusal-handoff.js", import.meta.url));
  const logPath = join(dir, LOG);
  const long = "Z".repeat(200);
  const script = [
    `import { handOffRefusal, newRefusalNote } from ${JSON.stringify(handoff)};`,
    "const note = newRefusalNote();",
    "note.on = true;",
    `note.policyPath = ${JSON.stringify(join(dir, "APPROVAL.md"))};`,
    `note.policySha256 = ${JSON.stringify(policyBytesHash(readFileSync(join(dir, "APPROVAL.md"))))};`,
    `note.logPath = ${JSON.stringify(logPath)};`,
    `note.task = ${JSON.stringify(`hook:${"s".repeat(509)}:${"t".repeat(509)}`)};`,
    'note.callKind = "native_tool";',
    `note.bound = { tool: "Write", input: { content: ${JSON.stringify("c".repeat(100_000))} } };`,
    `note.segments = Array.from({ length: 40 }, () => ({ class: ${JSON.stringify(long)}, rule: ${JSON.stringify(long)} }));`,
    `note.classes = Array.from({ length: 20 }, () => ${JSON.stringify(long)});`,
    'const started = handOffRefusal(note, "hook-harness-cap-too-short", "claude-code", () => "unused", () => undefined);',
    'process.stdout.write(String(started));',
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: baseEnv({ [REFUSAL_HASH_KEY_ENV]: KEY_A }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "true");
  const [record] = waitForRecords(dir, 1);
  assert.ok(record !== undefined);
  const line = readFileSync(join(dir, REFUSALS), "utf8");
  assert.ok(Buffer.byteLength(line) > 7_500, `the record is ${String(Buffer.byteLength(line))} bytes`);
  const payload = record["payload"] as Record<string, unknown>;
  assert.equal(payload["segments_truncated"], true);
  assert.equal(payload["classes_truncated"], true);
  assert.match(String(payload["command_hmac"]), /^hmac-sha256:/u);
});

/** The digest the attestation in `dir`'s ledger carries: what the gate binds for the file. */
function attestedDigest(dir: string): string {
  const attested = readFileSync(join(dir, LOG), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { event: string; payload: Record<string, unknown> })
    .filter((record) => record.event === "policy.updated");
  // `sha256`: the field `checkAttestation` compares the file's bytes against.
  const digest = attested.at(-1)?.payload["sha256"];
  assert.equal(typeof digest, "string");
  return digest as string;
}

test("policy_sha256 is the digest of the policy that decided the refusal: an edit between the hook's read and the child's read does not change it", async () => {
  const dir = ready("true");
  const policyFile = join(dir, "APPROVAL.md");
  const decided = readFileSync(policyFile);
  const out: string[] = [];
  const code = commandHook(["claude-code", "--dir", dir], { out: (text) => out.push(text), err: () => undefined }, dir, () => envelope("claude-code", dir, refusedCall("claude-code")));
  assert.equal(code, 0);
  assert.match(out.join(""), /hook-class-human-only/u);
  // The hook has decided and returned; its child is started but cannot have
  // read the policy yet: it reads its stdin whole first, and this process
  // hands that over only once this synchronous block yields. The edit keeps
  // the switch on, so the child still writes, now under different bytes.
  const edited = Buffer.concat([decided, Buffer.from("\nEdited after the hook decided.\n", "utf8")]);
  writeFileSync(policyFile, edited);
  const [record] = await waitForRecordsAsync(dir, 1);
  assert.ok(record !== undefined);
  const payload = record["payload"] as Record<string, unknown>;
  assert.notEqual(policyBytesHash(edited), policyBytesHash(decided));
  assert.equal(payload["policy_sha256"], policyBytesHash(decided), "the record names the bytes the hook decided under");
});

test("the child writes the digest it was handed, whatever the policy file holds when it reads the switch", () => {
  const dir = ready("true");
  const policyFile = join(dir, "APPROVAL.md");
  const decided = policyBytesHash(readFileSync(policyFile));
  writeFileSync(policyFile, `${readFileSync(policyFile, "utf8")}\nEdited before the child read it.\n`, "utf8");
  const message: RefusalHandOffMessage = {
    v: 1,
    refusals_path: refusalsPathFor(join(dir, LOG)),
    policy_path: policyFile,
    task: "hook:sess-1:tool-1",
    payload: refusalPayload({ code: "hook-class-human-only", harness: "claude-code", callKind: "shell", segments: [{ class: "network.call", rule: null }], classes: ["network.call"] }, null, decided),
  };
  const outcome = recordHandOff(JSON.stringify(message), baseEnv());
  assert.equal(outcome.outcome, "written", JSON.stringify(outcome));
  const [record] = waitForRecords(dir, 1);
  assert.ok(record !== undefined);
  assert.equal((record["payload"] as Record<string, unknown>)["policy_sha256"], decided);
});

test("policy_sha256 equals the gate's digest for the same file, on the closed path and on the open-window path", () => {
  const dir = ready("true");
  const gate = attestedDigest(dir);
  assert.equal(gate, policyBytesHash(readFileSync(join(dir, "APPROVAL.md"))));
  const closed = hook("claude-code", dir, envelope("claude-code", dir, refusedCall("claude-code"), "tool-closed"));
  assert.match(closed.stdout, /"permissionDecision":"deny"/u);
  waitForRecords(dir, 1);
  const opened = openWindow(join(dir, LOG), { durationText: "30m", durationMs: 30 * 60_000, reason: "the refusal record names its policy under a window too" }, "human:alice");
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const windowed = hook("claude-code", dir, envelope("claude-code", dir, refusedCall("claude-code"), "tool-window"));
  assert.match(windowed.stdout, /"permissionDecision":"deny"/u);
  assert.match(windowed.stdout, /open window does not reach it/u, "the second deny came from the window path");
  const records = waitForRecords(dir, 2);
  assert.deepEqual(
    records.map((record) => [record["task"], (record["payload"] as Record<string, unknown>)["policy_sha256"]]),
    [
      ["hook:sess-1:tool-closed", gate],
      ["hook:sess-1:tool-window", gate],
    ],
  );
  // The same rule as the gate's: SHA-256 over the file's bytes, not its text.
  assert.equal(gate, createHash("sha256").update(readFileSync(join(dir, "APPROVAL.md"))).digest("hex"));
});
