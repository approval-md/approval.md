/**
 * The detached child that writes one refusal record (SPEC.md §8, amended
 * APRV-545), started by `cli/refusal-handoff.ts` after the hook printed its
 * deny and exited.
 *
 * It reads one line from stdin, reads the policy file the hook named and
 * checks the switch in THOSE bytes (a policy that no longer loads, or no
 * longer sets `audit.record_refusals: true`, writes nothing), appends through
 * `core/refusals-log.ts`, and exits. One append, no retry, and nothing it can
 * do reaches the deny the agent already has.
 *
 * Its read is for the switch check only. The record's `policy_sha256` arrives
 * in the payload, the digest of the bytes the hook decided under (APRV-553),
 * and is written as it came: a policy edited between the hook's read and this
 * one cannot make the record name a policy that did not decide the refusal.
 *
 * Not a CLI verb, on purpose: a verb would be one an agent could run through
 * the hook's gate-self pass-through to write records of its own. It is a file
 * the hook runs with the same Node binary it runs under.
 */

import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import { loadPolicyText } from "../core/policy-load.js";
import { appendRefusal, type RefusalAppendOutcome } from "../core/refusals-log.js";
import type { CallRefusedPayload } from "../core/refusal-record.js";

/**
 * A pause before the record's fsync, in milliseconds, read from the
 * environment. It exists for the tests that pin the hook's exit time with the
 * child stalled in its fsync (it can only make this process slower; it cannot
 * change what is written), and production leaves it unset.
 */
export const REFUSAL_CHILD_STALL_ENV = "APPROVAL_REFUSAL_CHILD_STALL_MS";

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The hand-off message, read and checked, or `null`. */
function readMessage(raw: string): { refusalsPath: string; policyPath: string; task: string; payload: CallRefusedPayload } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const message = parsed as Record<string, unknown>;
  const refusalsPath = message["refusals_path"];
  const policyPath = message["policy_path"];
  const task = message["task"];
  const payload = message["payload"];
  if (message["v"] !== 1) return null;
  if (typeof refusalsPath !== "string" || !isAbsolute(refusalsPath)) return null;
  if (typeof policyPath !== "string" || !isAbsolute(policyPath)) return null;
  if (typeof task !== "string") return null;
  if (typeof payload !== "object" || payload === null) return null;
  // The schema check at the write boundary is the real one; this is shape.
  return { refusalsPath, policyPath, task, payload: payload as CallRefusedPayload };
}

/**
 * Write the record a hand-off message describes. Exported for the tests that
 * drive the child's logic in-process; the entry below is the only production
 * caller.
 */
export function recordHandOff(raw: string, env: NodeJS.ProcessEnv = process.env): RefusalAppendOutcome | { outcome: "not-written"; reason: "message" | "switch-off" | "policy"; detail: string } {
  const message = readMessage(raw);
  if (message === null) return { outcome: "not-written", reason: "message", detail: "the hand-off message did not parse" };
  let text: string;
  try {
    text = readFileSync(message.policyPath, "utf8");
  } catch {
    return { outcome: "not-written", reason: "policy", detail: "the policy file could not be read" };
  }
  const load = loadPolicyText(message.policyPath, text);
  if (!load.ok) return { outcome: "not-written", reason: "policy", detail: `the policy does not load (${load.code})` };
  if (load.policy.audit?.record_refusals !== true) {
    return { outcome: "not-written", reason: "switch-off", detail: "the policy read here does not set audit.record_refusals: true" };
  }
  const stall = Number(env[REFUSAL_CHILD_STALL_ENV] ?? "");
  return appendRefusal(
    message.refusalsPath,
    { event: "audit.call_refused", task: message.task, payload: message.payload },
    Number.isInteger(stall) && stall > 0 ? { beforeFsync: () => sleepSync(stall) } : {},
  );
}

/** The entry point: read stdin whole, record, exit 0 whatever happened. */
function main(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    return;
  }
  try {
    recordHandOff(raw);
  } catch {
    // Nobody reads this process's exit status or output; the record is the
    // only effect it has, and a failure leaves the file as it found it.
  }
}

/** Is this module the process's entry script (and not an import from a test)? */
function isEntry(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isEntry()) main();
