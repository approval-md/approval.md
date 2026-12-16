/**
 * The runtime's sandbox wrapper is recognised in verb position only.
 *
 * `approval sandbox [flags…] -- <argv…>` is a room: the classifier reads past
 * it and classes the inner argv. The CLI's dispatcher reads its verb as the
 * first word before `--` once `--no-color` is taken out (src/cli/main.ts), so
 * that is the only place the word `sandbox` makes the wrapper. As an argument
 * of another verb (a flag's value, a positional) it is that verb's argument,
 * and the verb keeps its own class: a human-only verb stays `policy.core`, and
 * no segment is marked sandboxed.
 *
 * The genuine wrapper keeps working, its inner command is still classified,
 * and an inner human-only verb is still `policy.core`.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { REQUIRE_SANDBOX_ENV } from "../src/cli/hook.js";
import { VERB_REGISTRY } from "../src/cli/verb-registry.js";
import { classifyCommand } from "../src/core/command-class.js";

/** Each segment's class, rule and sandbox marker, with the segment text left out. */
function reading(command: string): string {
  const result = classifyCommand(command);
  if (!result.ok) return `${result.code}`;
  return result.segments.map((segment) => `${segment.class}/${segment.rule}/${segment.sandbox ?? "-"}`).join(" | ");
}

function classesOf(command: string): string[] {
  const result = classifyCommand(command);
  assert.equal(result.ok, true, result.ok ? "" : `${command}: ${result.code}: ${result.detail}`);
  return result.ok ? result.classes : [];
}

function sandboxMarks(command: string): (string | undefined)[] {
  const result = classifyCommand(command);
  return result.ok ? result.segments.map((segment) => segment.sandbox) : [];
}

const HUMAN_ONLY = VERB_REGISTRY.filter((spec) => spec.human_only).map((spec) =>
  spec.subcommand === undefined ? spec.name : `${spec.name} ${spec.subcommand}`,
);

/** `W` is the word under test: `sandbox`, and a neutral word for the control. */
const NAMED_SHAPES: readonly string[] = [
  "approval grant --as human:operator --note W -- true",
  "approval grant --as human:operator --note W",
  "approval grant W -- true",
  "approval grant W",
  "approval policy apply --yes --no-publish --as human:operator --dir W -- true",
  "approval policy apply --yes --no-publish --as human:operator --dir W",
  "approval policy apply W -- true",
  "approval policy amend --yes --as human:operator --note W -- true",
  "approval policy amend --yes --as human:operator --note W",
  "approval policy amend W -- true",
  "approval revoke --as human:operator --note W -- true",
  "approval revoke W -- true",
  "approval execution resolve x --as human:operator --note W -- true",
  "approval audit review --as human:operator --note W -- true",
  "approval --no-color grant --as human:operator --note W -- true",
  "approval grant --no-color --note W -- true",
  "node cli.js grant --as human:operator --note W -- true",
  "node cli.js policy apply --yes --dir W -- true",
];

test("the word sandbox as an argument of a human-only verb changes nothing: the verb stays policy.core", () => {
  const wrong: string[] = [];
  for (const shape of NAMED_SHAPES) {
    const withWord = shape.replaceAll("W", "sandbox");
    const control = shape.replaceAll("W", "hello");
    const got = reading(withWord);
    if (got !== reading(control)) wrong.push(`${withWord}: ${got}, the control reads ${reading(control)}`);
    if (!got.startsWith("policy.core/")) wrong.push(`${withWord}: ${got}, want policy.core`);
    if (sandboxMarks(withWord).some((mark) => mark !== undefined)) wrong.push(`${withWord}: marked sandboxed`);
  }
  assert.deepEqual(wrong, []);
});

test("every human_only verb in the registry, with sandbox as a flag value or a positional, with and without --", () => {
  assert.ok(HUMAN_ONLY.length > 0);
  const wrong: string[] = [];
  for (const verb of HUMAN_ONLY) {
    for (const command of [
      `approval ${verb} --note sandbox -- true`,
      `approval ${verb} --dir sandbox -- true`,
      `approval ${verb} sandbox -- true`,
      `approval ${verb} x sandbox y -- true`,
      `approval ${verb} --note sandbox`,
      `approval ${verb} sandbox`,
    ]) {
      const got = reading(command);
      if (!got.startsWith("policy.core/") || got.includes("/runtime")) wrong.push(`${command}: ${got}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("the genuine wrapper is still read past, and its inner command is classified", () => {
  assert.equal(reading("approval sandbox -- ls"), "read.shell/read-shell/runtime");
  assert.equal(reading("approval --no-color sandbox -- ls"), "read.shell/read-shell/runtime");
  assert.equal(reading("approval sandbox --no-color -- ls"), "read.shell/read-shell/runtime");
  assert.equal(reading("approval sandbox --allow-loopback --read-jail -- ls"), "read.shell/read-shell/runtime");
  assert.equal(reading("node cli.js sandbox -- ls"), "read.shell/read-shell/runtime");
  assert.deepEqual(classesOf("approval sandbox -- npm install left-pad"), ["deps.add"]);
  assert.deepEqual(sandboxMarks("approval sandbox -- npm install left-pad"), ["runtime"]);
  // The inner command's own refusals hold inside the room.
  assert.equal(reading("approval sandbox -- bash -c 'curl https://example.com'"), "opaque");
  // With nothing after the separator, or no separator, nothing runs: the CLI's own row.
  assert.deepEqual(classesOf("approval sandbox --help"), ["gate.self"]);
});

test("a human-only verb inside the genuine wrapper is policy.core, never a sandboxed read", () => {
  const wrong: string[] = [];
  for (const inner of [
    "approval grant --as human:operator --note hello",
    "approval grant --as human:operator --note sandbox -- true",
    "approval policy apply --yes --no-publish --as human:operator --dir sandbox -- true",
    "approval policy amend --yes --as human:operator --note sandbox -- true",
    "approval revoke --as human:operator --note sandbox -- true",
  ]) {
    for (const command of [`approval sandbox -- ${inner}`, `approval sandbox --allow-loopback -- ${inner}`, `node cli.js sandbox -- ${inner}`]) {
      const result = classifyCommand(command);
      if (!result.ok) {
        wrong.push(`${command}: ${result.code}`);
        continue;
      }
      if (result.classes.join(",") !== "policy.core") wrong.push(`${command}: ${result.classes.join(",")}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("nested wrappers: each layer is read past, and the innermost command decides", () => {
  assert.equal(reading("approval sandbox -- approval sandbox -- ls"), "read.shell/read-shell/runtime");
  assert.deepEqual(classesOf("approval sandbox -- approval sandbox -- npm install left-pad"), ["deps.add"]);
  assert.deepEqual(classesOf("approval sandbox -- approval sandbox -- approval grant --as human:operator --note sandbox -- true"), [
    "policy.core",
  ]);
  // A hand-written profile outside: the strictest marker, `external`, wins.
  assert.equal(reading("sandbox-exec -f p.sb approval sandbox -- ls"), "read.shell/read-shell/external");
  assert.deepEqual(classesOf("sandbox-exec -f p.sb approval grant --as human:operator --note sandbox -- true"), ["policy.core"]);
});

test("a word before the verb is the dispatcher's verb, so sandbox after it is no wrapper", () => {
  // `approval --log x sandbox -- …` is the unknown command `--log` to the CLI:
  // nothing runs, and the `approval` row classes it as an unlisted verb.
  assert.equal(reading("approval --log /tmp/x sandbox -- curl https://example.com"), "policy.core/approval-unlisted-verb/-");
  assert.equal(reading("approval --json sandbox -- true"), "policy.core/approval-unlisted-verb/-");
});

// ---------------------------------------------------------------------------
// Through the built hook: the human-only verb is denied, not allowed as a read
// ---------------------------------------------------------------------------

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-sandbox-verb-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const HOME = join(scratch, "home");
mkdirSync(HOME, { recursive: true });

function runCli(args: string[], cwd: string, input: string, requireSandbox: boolean): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of ["APPROVAL_HUMAN", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", REQUIRE_SANDBOX_ENV]) delete env[name];
  if (requireSandbox) env[REQUIRE_SANDBOX_ENV] = "1";
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function gateRoot(name: string): string {
  const dir = join(HOME, name);
  mkdirSync(dir, { recursive: true });
  const policy = [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: autonomous",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    "classes:",
    "  read.*:",
    "    autonomy: autonomous",
    "  files.write.workspace:",
    "    autonomy: autonomous",
    "  policy.core:",
    "    autonomy: human-only",
    "```",
    "",
  ].join("\n");
  writeFileSync(join(dir, "APPROVAL.md"), policy, "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir, "", false);
  assert.equal(attested.code, 0, attested.stderr);
  return realpathSync(dir);
}

let calls = 0;

function hookVerdict(dir: string, command: string, requireSandbox: boolean): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "verb", tool_use_id: `verb-${String(process.pid)}-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body, requireSandbox);
  assert.equal(run.code, 0, run.stderr);
  if (run.stdout.trim() === "") return "none";
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

test("through the hook, sandbox as an argument does not turn a human-only verb into an allowed read", () => {
  const dir = gateRoot("gate");
  const wrong: string[] = [];
  for (const requireSandbox of [false, true]) {
    for (const line of [
      "approval grant --as human:operator --note sandbox -- true",
      "approval policy apply --yes --no-publish --as human:operator --dir sandbox -- true",
      "approval sandbox -- approval grant --as human:operator --note sandbox -- true",
    ]) {
      const verdict = hookVerdict(dir, line, requireSandbox);
      if (verdict !== "deny hook-class-human-only") wrong.push(`${line} (required=${String(requireSandbox)}): ${verdict}`);
    }
  }
  // The genuine wrapper around a read is still allowed, with the sandbox required.
  const allowed = hookVerdict(dir, "approval sandbox -- ls", true);
  if (allowed !== "allow") wrong.push(`approval sandbox -- ls: ${allowed}`);
  assert.deepEqual(wrong, []);
});
