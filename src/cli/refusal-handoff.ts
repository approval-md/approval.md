/**
 * The hook's hand-off of a refusal record (SPEC.md §8, amended APRV-545).
 *
 * The deny goes first. By the time anything here runs, the hook has decided,
 * the verdict's bytes are on stdout and its exit code is fixed; nothing here
 * can change either, and nothing here waits for the record. What it does is
 * start ONE detached child (its own process group, no stdio but a stdin it
 * writes once, unref'd, never awaited), hand it the record's fields, and
 * return. The child (`cli/refusal-child.ts`) reads the policy switch again,
 * appends to the sibling file through `core/refusals-log.ts`, and exits.
 *
 * The record's `policy_sha256` is the digest of the policy that DECIDED the
 * refusal: the bytes the hook's own load read and parsed (`bytesSha256` on the
 * load, APRV-553), carried in the payload. The child's read checks the switch
 * and nothing else, so a policy edited between the two reads cannot change
 * which policy the record names.
 *
 * Off is the default and off is free. The switch is read from the policy the
 * hook already loaded, so with `audit.record_refusals` absent or false this
 * module spawns nothing, touches no file and prints nothing: the hook's output,
 * exit codes and the ledger are byte-for-byte what they were before it existed.
 *
 * The fingerprint is computed HERE, from the value the hook already holds,
 * so the bytes of the command never cross into the child: what the child
 * receives is the record's fields and two paths, and nothing it receives is a
 * command, an argument, a working directory or a file's content.
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isRecordedRefusalCode, refusalPayload, refusalsPathFor, type CallKind, type CallRefusedPayload } from "../core/refusal-record.js";
import { REFUSAL_KEY_INVALID_LINE, refusalFingerprint, refusalKeyFrom } from "../core/refusal-fingerprint.js";

/** The child's entry point, beside this file in the build. */
export const REFUSAL_CHILD_SCRIPT = fileURLToPath(new URL("./refusal-child.js", import.meta.url));

/**
 * What the hook learns about one call as it decides it, filled in place as
 * the decision proceeds. Created per invocation by the hook's own verb and by
 * nothing else; a caller that passes none (the Codex bridge) records nothing.
 */
export interface RefusalNote {
  /** `audit.record_refusals: true` in the policy the hook loaded. */
  on: boolean;
  /** The file that policy was read from, for the child's second read (the switch check). */
  policyPath: string | null;
  /** SHA-256 of the policy bytes the hook's load read and decided under (`bytesSha256`). */
  policySha256: string | null;
  /** The ledger this call would have registered in; the sibling sits beside it. */
  logPath: string | null;
  /** The task id the hook minted for the call, once it has. */
  task: string | null;
  callKind: CallKind | null;
  /** The value the hook binds for the call (what it hands to `payloadHash`); `undefined` when it holds none. */
  bound: unknown;
  segments: ReadonlyArray<{ class?: string | null; rule?: string | null }>;
  classes: readonly string[];
}

export function newRefusalNote(): RefusalNote {
  return { on: false, policyPath: null, policySha256: null, logPath: null, task: null, callKind: null, bound: undefined, segments: [], classes: [] };
}

/** The one line the hook writes to the child's stdin. */
export interface RefusalHandOffMessage {
  v: 1;
  refusals_path: string;
  policy_path: string;
  task: string;
  payload: CallRefusedPayload;
}

/**
 * How many children this process has started. Read by tests to pin that the
 * switch OFF spawns nothing; nothing in `src/` reads it.
 */
export const refusalHandOffs = { count: 0 };

/**
 * Start the child for a deny the hook has ALREADY printed, when the switch is
 * on and the code is in the recorded set. Returns whether a child was started.
 * A spawn that fails is swallowed: the hook exits as it would have.
 */
export function handOffRefusal(
  note: RefusalNote,
  code: string,
  harness: string,
  fallbackTask: () => string,
  stderr: (text: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!note.on || !isRecordedRefusalCode(code)) return false;
  if (note.policyPath === null || note.logPath === null) return false;
  const key = refusalKeyFrom(env);
  if (key.kind === "invalid") stderr(REFUSAL_KEY_INVALID_LINE);
  const callKind = note.callKind ?? "native_tool";
  const payload = refusalPayload(
    { code, harness, callKind, segments: note.segments, classes: note.classes },
    refusalFingerprint(key, callKind, note.bound),
    note.policySha256,
  );
  const message: RefusalHandOffMessage = {
    v: 1,
    refusals_path: refusalsPathFor(note.logPath),
    policy_path: note.policyPath,
    task: note.task ?? fallbackTask(),
    payload,
  };
  refusalHandOffs.count += 1;
  try {
    const child = spawn(process.execPath, [REFUSAL_CHILD_SCRIPT], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      env,
    });
    child.on("error", () => undefined);
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`${JSON.stringify(message)}\n`);
    child.unref();
    return true;
  } catch {
    return false;
  }
}
