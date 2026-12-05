/**
 * `approval log advance` leaves the refusals sibling file alone (APRV-552).
 *
 * The advance stages a closed list of paths (`ADVANCE_PATHS`), and
 * `log/refusals.jsonl` is not on it. These tests pin that: with the sibling
 * file, its lock and the unlock file present and NOT ignored, an advance
 * commits the ledger and nothing of the sibling's, and leaves the file's bytes
 * where they were. They also pin that this repository's own `.gitignore`
 * ignores the three files where its tracked `.approval/log` lives.
 *
 * Real git with a bare remote; `gh` is stubbed. No log line is written by hand.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { appendAttestation } from "../src/core/attest.js";
import { register } from "../src/core/gate.js";
import { ADVANCE_PATHS, logAdvance } from "../src/cli/log-advance.js";
import { refusalPayload, refusalsPathFor } from "../src/core/refusal-record.js";
import { appendRefusal } from "../src/core/refusals-log.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-advance-refusals-")));
let counter = 0;

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const LOG_RELATIVE = ".approval/log/events.jsonl";
const SIBLING_RELATIVE = ".approval/log/refusals.jsonl";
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
  "  log.advance:",
  "    autonomy: supervised",
  "```",
  "",
].join("\n");

function git(args: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" },
  });
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function ghStub(): string {
  counter += 1;
  const dir = join(scratch, `gh-bin-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "gh");
  writeFileSync(path, ["#!/bin/sh", 'case "$1" in', '  pr) case "$2" in', "    list) echo '[]'; exit 0 ;;", '    create) echo "https://example.invalid/pr/1"; exit 0 ;;', '    merge) echo "armed"; exit 0 ;;', "  esac ;;", "esac", "exit 1", ""].join("\n"), "utf8");
  chmodSync(path, 0o755);
  return dir;
}

test("the sibling file is not on the advance's closed path list", () => {
  for (const path of ADVANCE_PATHS) {
    assert.equal(SIBLING_RELATIVE === path || SIBLING_RELATIVE.startsWith(`${path}/`), false, path);
  }
});

test("an advance commits the ledger and nothing of the refusals file, its lock or the unlock file, and leaves them as they were", () => {
  counter += 1;
  const remote = join(scratch, `remote-${String(counter)}.git`);
  const dir = join(scratch, `work-${String(counter)}`);
  mkdirSync(join(dir, ".approval", "log"), { recursive: true });
  const policyPath = join(dir, "APPROVAL.md");
  writeFileSync(policyPath, POLICY, "utf8");
  writeFileSync(join(dir, ".approval", "QUEUE.md"), "# queue\n", "utf8");
  const logPath = join(dir, LOG_RELATIVE);
  const attested = appendAttestation(logPath, policyPath, "human:tester");
  assert.equal(attested.ok, true, attested.ok ? "" : attested.error.message);
  assert.equal(git(["init", "-q", "--bare", "-b", "main", remote], scratch).code, 0);
  assert.equal(git(["init", "-q", "-b", "main", "."], dir).code, 0);
  // The advance's own commit runs under the process environment, not the
  // helper's, so the identity lives in the fixture repository's config.
  assert.equal(git(["config", "user.email", "test@example.invalid"], dir).code, 0);
  assert.equal(git(["config", "user.name", "Test"], dir).code, 0);
  assert.equal(git(["add", "-A"], dir).code, 0);
  assert.equal(git(["commit", "-qm", "seed"], dir).code, 0);
  assert.equal(git(["remote", "add", "origin", remote], dir).code, 0);
  assert.equal(git(["push", "-q", "-u", "origin", "main"], dir).code, 0);

  // A record owed to the ledger, and a sibling file beside it with its lock
  // and an unlock file, none of them ignored in this fixture.
  const registered = register(
    logPath,
    { task: "filler", envelope: { origin: { app: "fixture", created_by: "human:tester" }, state: "proposed", actions: [{ class: "read.local", idempotency_key: "filler" }] } },
    "human:tester",
    { policy: { file: policyPath } },
  );
  assert.equal(registered.ok, true);
  const sibling = refusalsPathFor(logPath);
  const appended = appendRefusal(sibling, {
    event: "audit.call_refused",
    task: "hook:s:t",
    payload: refusalPayload({ code: "hook-opaque", harness: "claude-code", callKind: "shell", segments: [], classes: [] }, null, null),
  });
  assert.equal(appended.outcome, "written");
  writeFileSync(`${sibling}.lock`, "");
  writeFileSync(`${sibling}.lock.unlock`, "");
  const before = readFileSync(sibling);

  const previous = process.env["PATH"] ?? "";
  process.env["PATH"] = `${ghStub()}${delimiter}${previous}`;
  let result: ReturnType<typeof logAdvance>;
  try {
    result = logAdvance({ cwd: dir, remote: "origin", base: "main", pr: false, branch: "records-log-2026-12-05", today: "2026-12-05T09:00:00.000Z" });
  } finally {
    process.env["PATH"] = previous;
  }
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  if (!result.ok) return;
  assert.ok(result.report.commit !== null, "the advance committed the owed record");
  assert.deepEqual(result.report.staged.filter((path) => path.includes("refusals")), []);

  const files = git(["show", "--name-only", "--format=", "records-log-2026-12-05"], remote);
  assert.equal(files.code, 0, files.stderr);
  assert.ok(files.stdout.includes(LOG_RELATIVE), files.stdout);
  assert.doesNotMatch(files.stdout, /refusals/u, "the advance commit carries nothing of the sibling's");
  const tree = git(["ls-tree", "-r", "--name-only", "records-log-2026-12-05"], remote);
  assert.doesNotMatch(tree.stdout, /refusals/u);

  assert.ok(readFileSync(sibling).equals(before), "the sibling file's bytes did not move");
  assert.ok(existsSync(`${sibling}.lock`) && existsSync(`${sibling}.lock.unlock`), "its lock and the unlock file are left where they were");
  const status = git(["status", "--porcelain", "--untracked-files=all"], dir);
  assert.match(status.stdout, /\?\? \.approval\/log\/refusals\.jsonl/u, "still untracked in the working checkout");
});

test("this repository's .gitignore ignores the refusals file, its lock and the unlock file beside its tracked log", () => {
  for (const path of [SIBLING_RELATIVE, `${SIBLING_RELATIVE}.lock`, `${SIBLING_RELATIVE}.lock.unlock`]) {
    const checked = git(["check-ignore", "--no-index", "-q", path], REPO_ROOT);
    assert.equal(checked.code, 0, `${path} is not ignored by the repository's .gitignore`);
  }
  // And the ledger itself stays tracked.
  assert.notEqual(git(["check-ignore", "--no-index", "-q", LOG_RELATIVE], REPO_ROOT).code, 0);
});
