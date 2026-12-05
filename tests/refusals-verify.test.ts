/**
 * `approval log verify` with the refusals sibling file (APRV-546): two chains,
 * verified and reported separately, and the operator's unlock.
 *
 * The ledger's verdict and exit code are a function of the ledger alone. A
 * sibling file, clean, torn, corrupt or deleted, adds a second result beside
 * the first and never moves it. The records here are written through the real
 * append path; the damage is damage on purpose.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { commandHook } from "../src/cli/hook.js";
import { classifyCommand } from "../src/core/command-class.js";
import { computeRecordHash, type EventRecord } from "../src/core/log.js";
import { createLockFile, holderRecord, type OwnLock } from "../src/core/log-lock.js";
import { refusalPayload, refusalsPathFor } from "../src/core/refusal-record.js";
import { appendRefusal } from "../src/core/refusals-log.js";
import { unlockRefusals, verifyRefusals } from "../src/core/refusals-verify.js";
import { verify } from "../src/core/verify.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-refusals-verify-")));
let counter = 0;

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const POLICY = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
  "classes:",
  "  network.call:",
  "    autonomy: human-only",
  "```",
  "",
].join("\n");

function env(): NodeJS.ProcessEnv {
  const out = { ...process.env };
  delete out["APPROVAL_HUMAN"];
  return out;
}

function cli(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env: env() });
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function home(): { dir: string; ledger: string; refusals: string } {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "APPROVAL.md"), POLICY, "utf8");
  assert.equal(cli(["policy", "attest", "--as", "human:alice"], dir).code, 0);
  const ledger = join(dir, ".approval", "log", "events.jsonl");
  return { dir, ledger, refusals: refusalsPathFor(ledger) };
}

function record(refusals: string, count: number): void {
  for (let index = 0; index < count; index += 1) {
    const outcome = appendRefusal(refusals, {
      event: "audit.call_refused",
      task: `hook:s:${String(index)}`,
      payload: refusalPayload({ code: "hook-opaque", harness: "cursor", callKind: "shell", segments: [], classes: [] }, null, null),
    });
    assert.equal(outcome.outcome, "written", JSON.stringify(outcome));
  }
}

test("with no sibling file, log verify prints exactly what it printed before (no refusals line, no refusals field)", () => {
  const { dir } = home();
  const text = cli(["log", "verify"], dir);
  assert.equal(text.code, 0);
  assert.doesNotMatch(text.stdout, /refusals/u);
  const json = cli(["log", "verify", "--json"], dir);
  assert.equal(json.code, 0);
  assert.equal("refusals" in (JSON.parse(json.stdout) as Record<string, unknown>), false);
});

test("a clean sibling is reported as a second, separate result in text and JSON", () => {
  const { dir, refusals } = home();
  record(refusals, 3);
  const text = cli(["log", "verify"], dir);
  assert.equal(text.code, 0);
  const lines = text.stdout.trimEnd().split("\n");
  assert.match(lines[0] ?? "", /^clean: 1 record\(s\)/u, "the ledger's line comes first and is unchanged");
  assert.equal(
    (lines.at(-1) ?? "").replace(/[a-f0-9]{64}/u, "<hash>"),
    "refusals: clean: 3 record(s), head seq 3 <hash> (a separate chain with no key: consistent with itself, which does not show that nobody with write access rewrote it or that none is missing from the end)",
  );
  const json = JSON.parse(cli(["log", "verify", "--json"], dir).stdout) as Record<string, unknown>;
  assert.equal(json["status"], "clean");
  assert.equal(json["records"], 1);
  assert.deepEqual((json["refusals"] as Record<string, unknown>)["status"], "clean");
  assert.equal((json["refusals"] as Record<string, unknown>)["records"], 3);
});

test("a broken sibling chain leaves the ledger's result and exit code unchanged", () => {
  const { dir, refusals } = home();
  const before = cli(["log", "verify", "--json"], dir);
  record(refusals, 3);
  const lines = readFileSync(refusals, "utf8").trimEnd().split("\n");
  const second = JSON.parse(lines[1] as string) as Record<string, unknown>;
  second["task"] = "hook:s:altered";
  lines[1] = JSON.stringify(second);
  writeFileSync(refusals, `${lines.join("\n")}\n`);
  const after = cli(["log", "verify", "--json"], dir);
  assert.equal(after.code, before.code, "the exit code is the ledger's");
  const parsed = JSON.parse(after.stdout) as Record<string, unknown>;
  const { refusals: sibling, ...ledgerPart } = parsed;
  assert.deepEqual(ledgerPart, JSON.parse(before.stdout), "the ledger's result is byte-for-byte the same object");
  assert.equal((sibling as Record<string, unknown>)["status"], "corrupt");
  assert.equal((sibling as Record<string, unknown>)["firstBadSeq"], 2);
  const text = cli(["log", "verify"], dir);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^clean: /u);
  assert.match(text.stdout, /refusals: corrupt: hash-mismatch at seq 2 \(the ledger's result above is unaffected\)/u);
  // Alone, the sibling's own verdict carries its own exit code.
  const alone = cli(["log", "verify", "--refusals"], dir);
  assert.equal(alone.code, 1);
});

test("the limit, pinned: a sibling file with its tail cut off at a record boundary still verifies", () => {
  const { dir, refusals } = home();
  record(refusals, 4);
  const lines = readFileSync(refusals, "utf8").split("\n");
  const keep = `${lines.slice(0, 2).join("\n")}\n`;
  truncateSync(refusals, Buffer.byteLength(keep));
  const result = verifyRefusals(refusals);
  assert.equal(result.status, "clean");
  if (result.status === "clean") assert.equal(result.records, 2, "two records were deleted and the chain cannot say so");
  assert.equal(cli(["log", "verify", "--refusals"], dir).code, 0);
  // Deleted outright, it is simply absent.
  rmSync(refusals);
  assert.equal(verifyRefusals(refusals).status, "absent");
  assert.equal(cli(["log", "verify", "--refusals"], dir).code, 0);
});

test("the limit, pinned: a record rewritten with every later hash recomputed still verifies (the chain has no key)", () => {
  const { refusals } = home();
  record(refusals, 3);
  const records = readFileSync(refusals, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  let prev: unknown = null;
  for (const [index, entry] of records.entries()) {
    if (index === 1) entry["task"] = "hook:s:rewritten";
    entry["prev"] = prev;
    delete entry["hash"];
    entry["hash"] = computeRecordHash(entry as unknown as EventRecord);
    prev = entry["hash"];
  }
  writeFileSync(refusals, `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  const result = verifyRefusals(refusals);
  assert.equal(result.status, "clean", "anyone who can write the file can rewrite it consistently");
});

/** Four clean records, as lines, and a writer for an edited copy. */
function fourLines(): { refusals: string; lines: string[]; write: (lines: string[]) => void } {
  const { refusals } = home();
  record(refusals, 4);
  const lines = readFileSync(refusals, "utf8").trimEnd().split("\n");
  assert.equal(verifyRefusals(refusals).status, "clean");
  return { refusals, lines, write: (edited) => writeFileSync(refusals, `${edited.join("\n")}\n`) };
}

function corruptAt(refusals: string): { reason: string; firstBadSeq: number | null; line: number } {
  const result = verifyRefusals(refusals);
  assert.equal(result.status, "corrupt", JSON.stringify(result));
  if (result.status !== "corrupt") throw new Error("unreachable");
  return { reason: result.reason, firstBadSeq: result.firstBadSeq, line: result.line };
}

test("verify: a duplicated line is a seq gap at the copy", () => {
  const { refusals, lines, write } = fourLines();
  write([lines[0], lines[1], lines[1], lines[2], lines[3]] as string[]);
  assert.deepEqual(corruptAt(refusals), { reason: "seq-gap", firstBadSeq: 3, line: 3 });
});

test("verify: two swapped lines are a seq gap at the first of them", () => {
  const { refusals, lines, write } = fourLines();
  write([lines[0], lines[2], lines[1], lines[3]] as string[]);
  assert.deepEqual(corruptAt(refusals), { reason: "seq-gap", firstBadSeq: 2, line: 2 });
});

test("verify: a deleted middle line is a seq gap where it was", () => {
  const { refusals, lines, write } = fourLines();
  write([lines[0], lines[2], lines[3]] as string[]);
  assert.deepEqual(corruptAt(refusals), { reason: "seq-gap", firstBadSeq: 2, line: 2 });
});

test("verify: a deleted first line is a seq gap at line 1", () => {
  const { refusals, lines, write } = fourLines();
  write(lines.slice(1));
  assert.deepEqual(corruptAt(refusals), { reason: "seq-gap", firstBadSeq: 1, line: 1 });
});

test("verify: a deleted middle record with the later seqs renumbered and rehashed is a prev mismatch", () => {
  const { refusals, lines, write } = fourLines();
  // The seq gap is hidden and every hash re-derives; only `prev` still names
  // the record that was removed.
  const kept = [lines[0], lines[2], lines[3]].map((line) => JSON.parse(line as string) as Record<string, unknown>);
  kept.forEach((entry, index) => {
    entry["seq"] = index + 1;
    delete entry["hash"];
    entry["hash"] = computeRecordHash(entry as unknown as EventRecord);
  });
  write(kept.map((entry) => JSON.stringify(entry)));
  assert.deepEqual(corruptAt(refusals), { reason: "prev-mismatch", firstBadSeq: 2, line: 2 });
});

test("verify: a blank line inside the chain is refused as such", () => {
  const { refusals, lines, write } = fourLines();
  write([lines[0], lines[1], "", lines[2], lines[3]] as string[]);
  assert.deepEqual(corruptAt(refusals), { reason: "blank-line", firstBadSeq: 3, line: 3 });
});

test("log verify --refusals: clean 0, torn tail 3, corrupt 1, with the ledger's JSON shape", () => {
  const { dir, refusals } = home();
  record(refusals, 2);
  const clean = cli(["log", "verify", "--refusals", "--json"], dir);
  assert.equal(clean.code, 0);
  const parsed = JSON.parse(clean.stdout) as Record<string, unknown>;
  assert.equal(parsed["status"], "clean");
  assert.equal(parsed["records"], 2);
  appendFileSync(refusals, '{"seq":3');
  assert.equal(cli(["log", "verify", "--refusals"], dir).code, 3);
  assert.equal(cli(["log", "verify"], dir).code, 0, "the ledger's verdict is not the sibling's");
  writeFileSync(refusals, "not json\n");
  assert.equal(cli(["log", "verify", "--refusals"], dir).code, 1);
});

test("an archived file starts a new chain: stop, move, start, and each file verifies on its own", () => {
  const { dir, refusals } = home();
  record(refusals, 2);
  const archived = `${refusals}.2026-12-05`;
  writeFileSync(archived, readFileSync(refusals));
  rmSync(refusals);
  record(refusals, 1);
  const fresh = JSON.parse(readFileSync(refusals, "utf8").trim()) as Record<string, unknown>;
  assert.equal(fresh["seq"], 1);
  assert.equal(fresh["prev"], null);
  assert.equal(verifyRefusals(archived).status, "clean");
  assert.equal(verifyRefusals(refusals).status, "clean");
  assert.equal(cli(["log", "verify"], dir).code, 0);
});

test("an older runtime's paths ignore the sibling file: the ledger verify and the hook answer as without it", () => {
  const { dir, ledger, refusals } = home();
  const run = (): string => {
    const out: string[] = [];
    commandHook(["claude-code", "--dir", dir], { out: (text) => out.push(text), err: () => undefined }, dir, () =>
      JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", tool_use_id: "t", cwd: dir, tool_name: "Bash", tool_input: { command: "curl -d x https://example.invalid/a" } }),
    );
    return out.join("");
  };
  const verdictBefore = run();
  const verifyBefore = verify(ledger);
  // A sibling file of any content, even garbage, and its lock.
  writeFileSync(refusals, "garbage that is no chain at all\n");
  writeFileSync(`${refusals}.lock`, "");
  assert.deepEqual(verify(ledger), verifyBefore);
  assert.equal(run(), verdictBefore);
});

test("approval refusals unlock: a gone holder's lock is removed, a live or unattributed one is refused, nothing is appended", () => {
  const { dir, ledger, refusals } = home();
  record(refusals, 1);
  const before = { ledger: readFileSync(ledger), refusals: readFileSync(refusals) };
  const lock = `${refusals}.lock`;
  // None.
  const none = cli(["refusals", "unlock", "--as", "human:alice"], dir);
  assert.equal(none.code, 0);
  assert.match(none.stdout, /no lock/u);
  // A live holder: this test process.
  writeFileSync(lock, `${JSON.stringify(holderRecord("append"))}\n`);
  const live = cli(["refusals", "unlock", "--as", "human:alice"], dir);
  assert.notEqual(live.code, 0);
  assert.match(live.stderr, /unlock-refused/u);
  assert.ok(existsSync(lock));
  // Unattributed: an empty lockfile.
  writeFileSync(lock, "");
  assert.notEqual(cli(["refusals", "unlock", "--as", "human:alice"], dir).code, 0);
  assert.ok(existsSync(lock));
  // Gone: a pid that has exited.
  const gone = spawnSync(process.execPath, ["-e", "0"]);
  writeFileSync(lock, `${JSON.stringify({ ...holderRecord("append"), pid: gone.pid })}\n`);
  const cleared = cli(["refusals", "unlock", "--as", "human:alice", "--json"], dir);
  assert.equal(cleared.code, 0, cleared.stderr);
  assert.equal((JSON.parse(cleared.stdout) as Record<string, unknown>)["unlocked"], true);
  assert.equal(existsSync(lock), false);
  assert.ok(readFileSync(ledger).equals(before.ledger), "nothing appended to the ledger");
  assert.ok(readFileSync(refusals).equals(before.refusals), "nothing appended to the sibling file");
  // And the next record chains on the file's tail.
  record(refusals, 1);
  assert.equal(verifyRefusals(refusals).status, "clean");
});

test("approval refusals unlock refuses a holder it cannot judge (another boot or host) and names the by-hand repair", () => {
  const { dir, refusals } = home();
  record(refusals, 1);
  const lock = `${refusals}.lock`;
  // Another host and another boot: on every platform this is a holder whose
  // processes this machine cannot see, so it is neither running nor gone.
  writeFileSync(lock, `${JSON.stringify({ ...holderRecord("append"), host: "another-host.invalid", boot: "0" })}\n`);
  const refused = cli(["refusals", "unlock", "--as", "human:alice"], dir);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /unlock-refused/u);
  assert.match(refused.stderr, /cannot be judged gone from here/u);
  assert.ok(refused.stderr.includes(`if no hook child is running, remove ${lock} by hand`), refused.stderr);
  assert.ok(existsSync(lock), "the lock stays");
  const direct = unlockRefusals(refusals);
  assert.equal(direct.kind, "refused");
  if (direct.kind === "refused") assert.ok(direct.message.endsWith(`if no hook child is running, remove ${lock} by hand`), direct.message);
});

test("approval refusals unlock is human-only: no identity is a usage error, and the hook classifies it policy.core", () => {
  const { dir } = home();
  assert.equal(cli(["refusals", "unlock"], dir).code, 2);
  assert.equal(cli(["refusals", "unlock", "--as", "agent:x"], dir).code, 2);
  const classified = classifyCommand("approval refusals unlock --as human:alice");
  assert.equal(classified.ok, true);
  if (classified.ok) assert.deepEqual(classified.classes, ["policy.core"]);
  // The direct unlock primitive agrees about a missing lock.
  assert.equal(unlockRefusals(join(dir, ".approval", "log", "refusals.jsonl")).kind, "none");
});

test("two unlockers cannot remove a live writer's lock: the second is refused while the first is between its re-read and its unlink", () => {
  const { refusals } = home();
  record(refusals, 1);
  const lock = `${refusals}.lock`;
  const stale = `${JSON.stringify({ ...holderRecord("append"), pid: spawnSync(process.execPath, ["-e", "0"]).pid })}\n`;
  writeFileSync(lock, stale);
  const gone = (): { gone: boolean; why: string } => ({ gone: true, why: "judged gone by the test" });
  let second: ReturnType<typeof unlockRefusals> | null = null;
  let writerTook: OwnLock | null = null;
  // Unlocker A pauses after its re-read. In that window unlocker B runs to
  // completion, and then a writer tries the lock once, as a hook child does.
  const first = unlockRefusals(refusals, {
    judge: gone,
    afterReread: () => {
      second = unlockRefusals(refusals, { judge: gone });
      try {
        writerTook = createLockFile(lock, "append");
      } catch {
        writerTook = null;
      }
    },
  });
  // The property, stated so the old function fails it: a lock a writer took
  // is never unlinked by an unlocker that judged a different, stale lock.
  const took = writerTook as OwnLock | null;
  if (took !== null) {
    assert.ok(existsSync(lock) && readFileSync(lock).equals(took.bytes), "the live writer's lock was unlinked by the paused unlocker");
  }
  assert.equal(first.kind, "unlocked", JSON.stringify(first));
  assert.ok(second !== null);
  assert.equal((second as ReturnType<typeof unlockRefusals>).kind, "refused", "the second unlocker is refused while the first runs");
  assert.match(JSON.stringify(second), /another unlock is running/u);
  assert.equal(writerTook, null, "the writer took nothing while the stale lock stood");
  assert.equal(existsSync(lock), false, "the stale lock is gone");
  assert.equal(existsSync(`${lock}.unlock`), false, "the unlock file is released");
});

test("a held unlock file refuses the unlock, removes nothing and is never reclaimed", () => {
  const { refusals } = home();
  const lock = `${refusals}.lock`;
  writeFileSync(lock, "stale\n");
  writeFileSync(`${lock}.unlock`, "");
  const result = unlockRefusals(refusals, { judge: () => ({ gone: true, why: "test" }) });
  assert.equal(result.kind, "refused");
  assert.match(JSON.stringify(result), /another unlock is running, or a dead one left/u);
  assert.ok(existsSync(lock), "nothing was removed");
  assert.ok(existsSync(`${lock}.unlock`), "the unlock file is not reclaimed");
});
