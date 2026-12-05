/**
 * The refusal child's own guards (APRV-557): a hand-off message it cannot
 * trust, or a policy that no longer asks for the record, writes nothing.
 *
 * Driven through `recordHandOff`, the function the child's entry runs, in
 * temporary homes. Each case first shows the same home takes a good message,
 * so "nothing written" is the guard's doing and not a broken fixture.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { recordHandOff } from "../src/cli/refusal-child.js";
import type { RefusalHandOffMessage } from "../src/cli/refusal-handoff.js";
import { refusalPayload, refusalsPathFor } from "../src/core/refusal-record.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-refusal-child-")));
let counter = 0;

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function policy(extra: string[]): string {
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
    "  network.call:",
    "    autonomy: human-only",
    ...extra,
    "```",
    "",
  ].join("\n");
}

const SWITCH_ON = ["audit:", "  record_refusals: true"];

interface Home {
  dir: string;
  policyPath: string;
  logDir: string;
  refusals: string;
}

function home(policyText = policy(SWITCH_ON)): Home {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  const logDir = join(dir, ".approval", "log");
  mkdirSync(logDir, { recursive: true });
  const policyPath = join(dir, "APPROVAL.md");
  writeFileSync(policyPath, policyText, "utf8");
  return { dir, policyPath, logDir, refusals: refusalsPathFor(join(logDir, "events.jsonl")) };
}

function message(at: Home, overrides: Partial<RefusalHandOffMessage> = {}): RefusalHandOffMessage {
  return {
    v: 1,
    refusals_path: at.refusals,
    policy_path: at.policyPath,
    task: "hook:sess-1:tool-1",
    payload: refusalPayload({ code: "hook-class-human-only", harness: "claude-code", callKind: "shell", segments: [{ class: "network.call", rule: null }], classes: ["network.call"] }, null, "3".repeat(64)),
    ...overrides,
  };
}

/** A good message in a twin home is written: the fixture works. */
function controlWrites(): void {
  const twin = home();
  const outcome = recordHandOff(JSON.stringify(message(twin)));
  assert.equal(outcome.outcome, "written", JSON.stringify(outcome));
}

function assertNothingWritten(at: Home, outcome: ReturnType<typeof recordHandOff>, reason: string): void {
  assert.equal(outcome.outcome, "not-written", JSON.stringify(outcome));
  if (outcome.outcome === "not-written") assert.equal(outcome.reason, reason, JSON.stringify(outcome));
  assert.equal(existsSync(at.refusals), false, "no refusals file");
  assert.deepEqual(readdirSync(at.logDir), [], "nothing at all in the log directory");
}

test("a message that does not parse writes nothing", () => {
  controlWrites();
  const at = home();
  const raw = JSON.stringify(message(at)).slice(0, -1);
  assertNothingWritten(at, recordHandOff(raw), "message");
});

test("a relative refusals_path writes nothing", () => {
  controlWrites();
  const at = home();
  // Relative to nothing this test owns, and never created: if the guard were
  // gone, the append would find no such home and refuse for another reason.
  const relative = join("no-such-dir-refusal-child-guard", "refusals.jsonl");
  assertNothingWritten(at, recordHandOff(JSON.stringify(message(at, { refusals_path: relative }))), "message");
  assert.equal(existsSync(relative), false);
});

test("a relative policy_path writes nothing", () => {
  controlWrites();
  const at = home();
  assertNothingWritten(at, recordHandOff(JSON.stringify(message(at, { policy_path: join("no-such-dir-refusal-child-guard", "APPROVAL.md") }))), "message");
});

test("a policy that no longer sets the switch writes nothing", () => {
  controlWrites();
  for (const extra of [[], ["audit:", "  record_refusals: false"]]) {
    const at = home(policy(extra));
    assertNothingWritten(at, recordHandOff(JSON.stringify(message(at))), "switch-off");
  }
});

test("a policy that no longer loads writes nothing", () => {
  controlWrites();
  const at = home(policy([...SWITCH_ON, "  not_a_key: true"]));
  assertNothingWritten(at, recordHandOff(JSON.stringify(message(at))), "policy");
});
