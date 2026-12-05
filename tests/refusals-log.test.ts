/**
 * The refusals sibling file's writer (APRV-544): its own lock tried once, its
 * own chain, the tail check, fsync, and the 64 MiB cap with its one
 * `audit.refusals_capped` record.
 *
 * Every file here is built through the real append path in a temporary home;
 * nothing writes a record by hand. The one exception is a DAMAGED tail, which
 * is damage on purpose: a torn or altered line a writer must refuse to extend.
 * The ledger beside it is built by the CLI (`policy attest`), and every test
 * that appends to the sibling file checks the ledger's bytes, head and lock
 * file did not move.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { holderRecord } from "../src/core/log-lock.js";
import { setAppendWriteLayerForTests, appendWriteLayer, type AppendWriteLayer } from "../src/core/log-write-layer.js";
import { refusalPayload, refusalsPathFor, REFUSALS_CAP_BYTES, type CallRefusedPayload } from "../src/core/refusal-record.js";
import { appendRefusal, type RefusalAppendOutcome } from "../src/core/refusals-log.js";
import { verifyRefusals } from "../src/core/refusals-verify.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const LOG_MODULE = fileURLToPath(new URL("../src/core/refusals-log.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-refusals-log-")));
let counter = 0;

after(() => {
  setAppendWriteLayerForTests(null);
  rmSync(scratch, { recursive: true, force: true });
});

const POLICY = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: manual", '  approval_ttl: "1h"', "  on_expiry: reject", "```", ""].join("\n");

/** A home with a ledger the CLI wrote (`policy attest`), and the sibling path beside it. */
function home(): { dir: string; ledger: string; refusals: string } {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "APPROVAL.md"), POLICY, "utf8");
  const env = { ...process.env };
  delete env["APPROVAL_HUMAN"];
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: dir, encoding: "utf8", env });
  assert.equal(attested.status, 0, attested.stderr);
  const ledger = join(dir, ".approval", "log", "events.jsonl");
  assert.ok(existsSync(ledger));
  return { dir, ledger, refusals: refusalsPathFor(ledger) };
}

function payload(code: CallRefusedPayload["refusal_code"] = "hook-class-human-only"): CallRefusedPayload {
  return refusalPayload({ code, harness: "claude-code", callKind: "shell", segments: [{ class: "network.call", rule: "curl" }], classes: ["network.call"] }, null, null);
}

function entry(task = "hook:s:t"): Parameters<typeof appendRefusal>[1] {
  return { event: "audit.call_refused", task, payload: payload() };
}

/** The ledger as a reader sees it: bytes, and whether its lock file exists. */
function ledgerState(ledger: string): { bytes: string; lock: boolean } {
  return { bytes: readFileSync(ledger, "utf8"), lock: existsSync(`${ledger}.lock`) };
}

function written(outcome: RefusalAppendOutcome): void {
  assert.equal(outcome.outcome, "written", JSON.stringify(outcome));
}

test("the first append creates the file 0600, chains from prev null at seq 1, and the chain verifies", () => {
  const { ledger, refusals } = home();
  const before = ledgerState(ledger);
  written(appendRefusal(refusals, entry("hook:s:1")));
  written(appendRefusal(refusals, entry("hook:s:2")));
  assert.equal(statSync(refusals).mode & 0o777, 0o600);
  const lines = readFileSync(refusals, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]?.["seq"], 1);
  assert.equal(lines[0]?.["prev"], null);
  assert.equal(lines[1]?.["prev"], lines[0]?.["hash"]);
  assert.equal(lines[0]?.["actor"], "system:hook");
  const verified = verifyRefusals(refusals);
  assert.equal(verified.status, "clean");
  if (verified.status === "clean") assert.equal(verified.records, 2);
  assert.equal(existsSync(`${refusals}.lock`), false, "the sibling lock is released");
  assert.deepEqual(ledgerState(ledger), before, "the ledger's bytes, head and lock file did not move");
});

test("no home: nothing is created where no log directory exists", () => {
  const dir = join(scratch, `nohome-${String(++counter)}`);
  mkdirSync(dir);
  const refusals = join(dir, ".approval", "log", "refusals.jsonl");
  const outcome = appendRefusal(refusals, entry());
  assert.equal(outcome.outcome, "not-written");
  if (outcome.outcome === "not-written") assert.equal(outcome.reason, "no-home");
  assert.equal(existsSync(join(dir, ".approval")), false);
});

test("a held lock gives no record and no wait", () => {
  const { ledger, refusals } = home();
  written(appendRefusal(refusals, entry()));
  const bytes = readFileSync(refusals);
  writeFileSync(`${refusals}.lock`, `${JSON.stringify(holderRecord("append"))}\n`);
  const began = Date.now();
  const outcome = appendRefusal(refusals, entry());
  const took = Date.now() - began;
  assert.equal(outcome.outcome, "not-written");
  if (outcome.outcome === "not-written") assert.equal(outcome.reason, "lock-held");
  assert.ok(took < 1_000, `one try and no wait, took ${String(took)}ms`);
  assert.ok(readFileSync(refusals).equals(bytes));
  assert.ok(existsSync(`${refusals}.lock`), "the lock is left where it is");
  assert.equal(existsSync(`${ledger}.lock`), false);
});

test("a dead holder's lock gives no record and is not reclaimed", () => {
  const { refusals } = home();
  written(appendRefusal(refusals, entry()));
  const bytes = readFileSync(refusals);
  const gone = spawnSync(process.execPath, ["-e", "0"]);
  const holder = { ...holderRecord("append"), pid: gone.pid };
  const lockBytes = `${JSON.stringify(holder)}\n`;
  writeFileSync(`${refusals}.lock`, lockBytes);
  const outcome = appendRefusal(refusals, entry());
  assert.equal(outcome.outcome, "not-written");
  if (outcome.outcome === "not-written") assert.equal(outcome.reason, "lock-held");
  assert.ok(readFileSync(refusals).equals(bytes), "no record");
  assert.equal(readFileSync(`${refusals}.lock`, "utf8"), lockBytes, "no reclaim: the dead holder's lock is untouched");
  assert.doesNotMatch(readFileSync(refusals, "utf8"), /lock_reclaimed/u);
});

for (const [name, damage] of [
  ["a torn last line", (path: string) => appendFileSync(path, '{"seq":2,"ts":')],
  ["a last line that is not JSON", (path: string) => appendFileSync(path, "not json\n")],
  ["a last line that fails the schema", (path: string) => appendFileSync(path, '{"seq":2}\n')],
  [
    "a last record whose hash does not re-derive",
    (path: string) => {
      const lines = readFileSync(path, "utf8").trimEnd().split("\n");
      const last = JSON.parse(lines[lines.length - 1] as string) as Record<string, unknown>;
      last["task"] = "hook:s:altered";
      lines[lines.length - 1] = JSON.stringify(last);
      writeFileSync(path, `${lines.join("\n")}\n`);
    },
  ],
] as const) {
  test(`a damaged tail is not appended to: ${name}`, () => {
    const { refusals } = home();
    written(appendRefusal(refusals, entry()));
    damage(refusals);
    const bytes = readFileSync(refusals);
    const outcome = appendRefusal(refusals, entry());
    assert.equal(outcome.outcome, "not-written", JSON.stringify(outcome));
    if (outcome.outcome === "not-written") assert.ok(["tail-unreadable", "chain-invalid"].includes(outcome.reason), outcome.reason);
    assert.ok(readFileSync(refusals).equals(bytes), "the damaged chain was not extended");
    assert.equal(existsSync(`${refusals}.lock`), false);
  });
}

/** A write layer that delegates to the real one and fails one named step. */
function failing(step: "short-write" | "file-fsync" | "dir-fsync"): AppendWriteLayer {
  const real = appendWriteLayer();
  const directories = new Set<number>();
  return {
    open(path, flags, mode) {
      const fd = real.open(path, flags, mode);
      try {
        if (statSync(path).isDirectory()) directories.add(fd);
      } catch {
        // A path that cannot be stated is not a directory this layer tracks.
      }
      return fd;
    },
    write(fd, data) {
      if (step === "short-write") return real.write(fd, data.subarray(0, Math.floor(data.length / 2)));
      return real.write(fd, data);
    },
    fsync(fd) {
      if (step === "file-fsync" && !directories.has(fd)) throw Object.assign(new Error("EIO: injected"), { code: "EIO" });
      if (step === "dir-fsync" && directories.has(fd)) throw Object.assign(new Error("EIO: injected"), { code: "EIO" });
      real.fsync(fd);
    },
    close: (fd) => real.close(fd),
    rename: (from, to) => real.rename(from, to),
  };
}

test("a short write is 'written, durability unknown', and the torn tail then stops further appends", () => {
  const { refusals } = home();
  written(appendRefusal(refusals, entry()));
  setAppendWriteLayerForTests(failing("short-write"));
  let outcome: RefusalAppendOutcome;
  try {
    outcome = appendRefusal(refusals, entry());
  } finally {
    setAppendWriteLayerForTests(null);
  }
  assert.equal(outcome.outcome, "written-durability-unknown", JSON.stringify(outcome));
  const after = appendRefusal(refusals, entry());
  assert.equal(after.outcome, "not-written");
  assert.equal(verifyRefusals(refusals).status, "torn-tail");
  assert.equal(existsSync(`${refusals}.lock`), false);
});

test("a failed file fsync is 'written, durability unknown'", () => {
  const { refusals } = home();
  written(appendRefusal(refusals, entry()));
  setAppendWriteLayerForTests(failing("file-fsync"));
  let outcome: RefusalAppendOutcome;
  try {
    outcome = appendRefusal(refusals, entry());
  } finally {
    setAppendWriteLayerForTests(null);
  }
  assert.equal(outcome.outcome, "written-durability-unknown", JSON.stringify(outcome));
  if (outcome.outcome === "written-durability-unknown") assert.match(outcome.detail, /file fsync/u);
  assert.equal(verifyRefusals(refusals).status, "clean");
});

test("a failed directory fsync on the first append is 'written, durability unknown'", () => {
  const { refusals } = home();
  setAppendWriteLayerForTests(failing("dir-fsync"));
  let outcome: RefusalAppendOutcome;
  try {
    outcome = appendRefusal(refusals, entry());
  } finally {
    setAppendWriteLayerForTests(null);
  }
  assert.equal(outcome.outcome, "written-durability-unknown", JSON.stringify(outcome));
  if (outcome.outcome === "written-durability-unknown") assert.match(outcome.detail, /directory fsync/u);
  // Later appends do not create the file and do not fsync the directory.
  setAppendWriteLayerForTests(failing("dir-fsync"));
  try {
    written(appendRefusal(refusals, entry()));
  } finally {
    setAppendWriteLayerForTests(null);
  }
});

function events(path: string): string[] {
  return readFileSync(path, "utf8").trimEnd().split("\n").map((line) => String((JSON.parse(line) as Record<string, unknown>)["event"]));
}

test("the cap: one under takes one refusal; at the cap one cap record and nothing else; later nothing; never past cap by more than two records", () => {
  const { ledger, refusals } = home();
  const before = ledgerState(ledger);
  written(appendRefusal(refusals, entry()));
  written(appendRefusal(refusals, entry()));
  // The cap sits one byte above the file as it stands: one record under it.
  const cap = statSync(refusals).size + 1;
  const size = statSync(refusals).size / 2 + 64;
  assert.ok(statSync(refusals).size < cap, "one record under the cap");
  written(appendRefusal(refusals, entry(), { capBytes: cap }));
  assert.ok(statSync(refusals).size >= cap, "the refusal that crossed the cap was taken");
  const capped = appendRefusal(refusals, entry(), { capBytes: cap });
  written(capped);
  if (capped.outcome === "written") {
    assert.equal(capped.record.event, "audit.refusals_capped");
    assert.deepEqual(capped.record.payload, { cap_bytes: REFUSALS_CAP_BYTES });
    assert.equal(capped.record.task, undefined);
  }
  for (let index = 0; index < 3; index += 1) {
    const later = appendRefusal(refusals, entry(), { capBytes: cap });
    assert.equal(later.outcome, "not-written");
    if (later.outcome === "not-written") assert.equal(later.reason, "capped");
  }
  assert.deepEqual(events(refusals), ["audit.call_refused", "audit.call_refused", "audit.call_refused", "audit.refusals_capped"]);
  const capRecordBytes = readFileSync(refusals, "utf8").trimEnd().split("\n").at(-1)?.length ?? 0;
  assert.ok(statSync(refusals).size <= cap + size + capRecordBytes + 1, "never past the cap by more than one refusal record and the cap record");
  const verified = verifyRefusals(refusals);
  assert.equal(verified.status, "clean");
  if (verified.status === "clean") assert.equal(verified.capped, true);
  assert.deepEqual(ledgerState(ledger), before);
});

/** Spawn `count` real processes that each append once, released together. */
async function race(refusals: string, count: number, capBytes: number | null): Promise<string[]> {
  const go = `${refusals}.go`;
  const script = [
    `import { appendRefusal } from ${JSON.stringify(LOG_MODULE)};`,
    `import { existsSync } from "node:fs";`,
    `while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 2));`,
    `const payload = ${JSON.stringify(payload())};`,
    `const out = appendRefusal(${JSON.stringify(refusals)}, { event: "audit.call_refused", task: "hook:race:" + process.pid, payload }${capBytes === null ? "" : `, { capBytes: ${String(capBytes)} }`});`,
    `process.stdout.write(out.outcome === "not-written" ? out.reason : out.outcome);`,
  ].join("\n");
  const children = Array.from({ length: count }, () =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`racer exited ${String(code)}: ${err}`))));
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  writeFileSync(go, "");
  const outcomes = await Promise.all(children);
  rmSync(go, { force: true });
  return outcomes;
}

test("ten writers at once write at most as many records as got the lock, and the chain verifies", async () => {
  const { ledger, refusals } = home();
  const before = ledgerState(ledger);
  const outcomes = await race(refusals, 10, null);
  const wrote = outcomes.filter((outcome) => outcome === "written").length;
  for (const outcome of outcomes) assert.ok(["written", "lock-held"].includes(outcome), outcome);
  const records = existsSync(refusals) ? readFileSync(refusals, "utf8").trimEnd().split("\n").filter((line) => line.length > 0).length : 0;
  assert.equal(records, wrote);
  assert.ok(wrote >= 1, "at least the first writer got the lock");
  assert.equal(verifyRefusals(refusals).status, wrote === 0 ? "absent" : "clean");
  assert.equal(existsSync(`${refusals}.lock`), false);
  assert.deepEqual(ledgerState(ledger), before);
});

test("twenty writers racing at the cap write exactly one cap record", async () => {
  const { refusals } = home();
  written(appendRefusal(refusals, entry()));
  const cap = statSync(refusals).size; // at the cap already
  let rounds = 0;
  // Rounds repeat only until some writer has got the lock; the property is that
  // however many rounds that takes, exactly one cap record is ever written.
  while (!events(refusals).includes("audit.refusals_capped") && rounds < 5) {
    rounds += 1;
    const outcomes = await race(refusals, 20, cap);
    for (const outcome of outcomes) assert.ok(["written", "lock-held", "capped"].includes(outcome), outcome);
  }
  const outcomes = await race(refusals, 20, cap);
  for (const outcome of outcomes) assert.ok(["lock-held", "capped"].includes(outcome), outcome);
  assert.deepEqual(events(refusals).filter((event) => event === "audit.refusals_capped"), ["audit.refusals_capped"]);
  assert.deepEqual(events(refusals), ["audit.call_refused", "audit.refusals_capped"]);
  assert.equal(verifyRefusals(refusals).status, "clean");
});
