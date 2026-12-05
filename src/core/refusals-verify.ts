/**
 * Reading the refusals sibling file back (SPEC.md §8, amended APRV-546): the
 * chain walk `approval log verify` reports as a SECOND, SEPARATE result, and
 * the operator's unlock for a lock a dead child left.
 *
 * The chain has no key and no anchor. A clean walk shows the file is
 * consistent with itself: no record changed without every later hash being
 * recomputed, none removed from the middle. It does not show that nobody with
 * write access rewrote it, nor that none is missing from the end: a file
 * whose tail was cut off, or that was deleted, still verifies.
 * Nothing here is read by an enforcement path, and no result here changes the
 * ledger's verdict or exit code.
 */

import { readFileSync, unlinkSync } from "node:fs";

import { GENESIS_PREV, computeRecordHash, type EventRecord } from "./log.js";
import { createLockFile, judgeHolder, NODE_LIVENESS_PROBE, parseHolder, releaseLockFile, selfIdentity, type OwnLock } from "./log-lock.js";
import { REFUSAL_SCHEMA, refusalsLockPathFor, type RefusalRecord } from "./refusal-record.js";
import { prepareValidator, type ValidateOptions } from "./validate.js";


export type RefusalVerifyResult =
  | { status: "absent"; path: string }
  | { status: "clean"; path: string; records: number; head: { seq: number; hash: string } | null; capped: boolean }
  | { status: "torn-tail"; path: string; records: number; intactThroughSeq: number; message: string }
  | { status: "corrupt"; path: string; records: number; firstBadSeq: number | null; line: number; reason: RefusalVerifyFailure; message: string }
  | { status: "unreadable"; path: string; message: string };

export const REFUSAL_VERIFY_FAILURES = [
  "not-json",
  "schema",
  "seq-gap",
  "prev-mismatch",
  "hash-mismatch",
  "blank-line",
] as const;

export type RefusalVerifyFailure = (typeof REFUSAL_VERIFY_FAILURES)[number];

/**
 * Walk the sibling file's chain from its first record: every line a record
 * that passes the refusal schema, `seq` from 1 without a gap, `prev` the hash
 * before it (null first), and every hash re-derived.
 *
 * A clean result shows the file is consistent with ITSELF. Anyone who can
 * write the file can rewrite a record and recompute every hash after it, and
 * a file with its tail cut off, or deleted outright, verifies.
 * This result is reported beside the ledger's and never folded into it.
 */
export function verifyRefusals(refusalsPath: string, options: ValidateOptions = {}): RefusalVerifyResult {
  let raw: string;
  try {
    raw = readFileSync(refusalsPath, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent", path: refusalsPath };
    return { status: "unreadable", path: refusalsPath, message: `${refusalsPath} could not be read: ${message(cause)}` };
  }
  if (raw.length === 0) return { status: "clean", path: refusalsPath, records: 0, head: null, capped: false };
  // Compiled once for the walk (a 64 MiB file holds about 100,000 records).
  const prepared = prepareValidator(REFUSAL_SCHEMA, options);
  if (!prepared.ok) {
    return { status: "unreadable", path: refusalsPath, message: `the refusal schema could not be loaded: ${prepared.errors.map((error) => error.message).join("; ")}` };
  }
  const torn = !raw.endsWith("\n");
  const lines = raw.split("\n");
  lines.pop(); // the empty string after the last newline, or the torn tail
  let prev: string | null = GENESIS_PREV;
  let seq = 0;
  let lastEvent: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index] as string;
    const at = index + 1;
    const fail = (reason: RefusalVerifyFailure, detail: string): RefusalVerifyResult => ({
      status: "corrupt",
      path: refusalsPath,
      records: seq,
      firstBadSeq: seq + 1,
      line: at,
      reason,
      message: `${refusalsPath} line ${String(at)}: ${detail}`,
    });
    if (text.trim().length === 0) return fail("blank-line", "a blank line inside the chain");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail("not-json", "not JSON");
    }
    const checked = prepared.check(parsed);
    if (!checked.ok) return fail("schema", `does not pass the refusal schema (${checked.errors.map((error) => `${error.path} ${error.message}`).join("; ")})`);
    const record = parsed as RefusalRecord;
    if (record.seq !== seq + 1) return fail("seq-gap", `seq ${String(record.seq)} follows seq ${String(seq)}`);
    if (record.prev !== prev) return fail("prev-mismatch", `prev does not name the hash of seq ${String(seq)}`);
    if (computeRecordHash(record as unknown as EventRecord) !== record.hash) return fail("hash-mismatch", "the hash does not re-derive");
    prev = record.hash;
    seq = record.seq;
    lastEvent = record.event;
  }
  if (torn) {
    return {
      status: "torn-tail",
      path: refusalsPath,
      records: seq,
      intactThroughSeq: seq,
      message: `${refusalsPath} ends without a newline: ${String(seq)} record(s) verify and the last line is torn; nothing more is appended until an operator archives the file`,
    };
  }
  return {
    status: "clean",
    path: refusalsPath,
    records: seq,
    head: prev === null ? null : { seq, hash: prev },
    capped: lastEvent === "audit.refusals_capped",
  };
}
// ---------------------------------------------------------------------------
// The operator's unlock
// ---------------------------------------------------------------------------

export type RefusalUnlockResult =
  | { kind: "none"; lockPath: string }
  | { kind: "unlocked"; lockPath: string; holder: string }
  | { kind: "refused"; lockPath: string; message: string };

export interface RefusalUnlockOptions {
  /** How the lockfile's holder is judged; the ledger lock's judgment by default. */
  judge?: (bytes: Buffer) => { gone: boolean; why: string };
  /** Called after the second read and before the unlink, inside the unlock file. Tests only. */
  afterReread?: () => void;
}

/**
 * Clear a sibling lock a dead writer left (`approval refusals unlock`).
 *
 * Only a holder judged GONE (a dead pid in this process's own pid namespace
 * and boot, the judgment the ledger's lock uses) loses the lock. A running
 * holder is refused. A lockfile naming no holder, and a holder this process
 * cannot judge (another boot, host or container, whose processes it cannot
 * see), are refused with the one-line repair: remove the file by hand when no
 * hook child is running. Nothing is appended anywhere: the sibling file records refusals and
 * the cap, and a lock cleared is neither.
 *
 * Unlockers are serialized by a second file beside the lock, `<lock>.unlock`,
 * created `wx`, tried once, never waited on and never reclaimed, held around
 * the whole read, judge, re-read and unlink, and released in `finally`.
 * Without it, two unlockers could both judge the same stale lock; the first
 * unlinks it, a hook child takes the freed path, and the second (whose re-read
 * came before the first's unlink) unlinks the live child's lock. With unlockers
 * serialized, nothing else can change the lock path between the re-read and
 * the unlink while a stale lock stands: a writer (`core/refusals-log.ts`)
 * only creates the lock with `wx`, which fails while any lockfile exists, and
 * only removes the lock it created itself (`releaseLockFile` checks its own
 * inode and bytes), and it never reclaims another's. The one remaining actor
 * is a person removing the file by hand, which this verb exists to replace.
 */
export function unlockRefusals(refusalsPath: string, options: RefusalUnlockOptions = {}): RefusalUnlockResult {
  const lockPath = refusalsLockPathFor(refusalsPath);
  const judge = options.judge ?? ((bytes: Buffer) => judgeLockBytes(bytes, lockPath));
  const unlockPath = `${lockPath}.unlock`;
  let held: OwnLock;
  try {
    held = createLockFile(unlockPath, "hold");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") {
      return {
        kind: "refused",
        lockPath,
        message: `${unlockPath} exists: another unlock is running, or a dead one left this file; remove it by hand if no unlock is running`,
      };
    }
    return { kind: "refused", lockPath, message: `${unlockPath} could not be created: ${message(cause)}` };
  }
  try {
    let bytes: Buffer;
    try {
      bytes = readFileSync(lockPath);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none", lockPath };
      return { kind: "refused", lockPath, message: `${lockPath} could not be read: ${message(cause)}` };
    }
    const verdict = judge(bytes);
    if (!verdict.gone) return { kind: "refused", lockPath, message: verdict.why };
    // Unlink only the file that was judged: a lock that changed in between has
    // other bytes, and is left where it is.
    try {
      const again = readFileSync(lockPath);
      if (!again.equals(bytes)) return { kind: "refused", lockPath, message: `${lockPath} changed while it was judged; run the command again` };
      options.afterReread?.();
      unlinkSync(lockPath);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none", lockPath };
      return { kind: "refused", lockPath, message: `${lockPath} could not be removed: ${message(cause)}` };
    }
    return { kind: "unlocked", lockPath, holder: verdict.why };
  } finally {
    try {
      releaseLockFile(held);
    } catch {
      // Best effort: the unlock's outcome is already decided.
    }
  }
}

function judgeLockBytes(bytes: Buffer, lockPath: string): { gone: boolean; why: string } {
  const repair = `if no hook child is running, remove ${lockPath} by hand`;
  const parsed = parseHolder(bytes);
  if (parsed.kind !== "v1") {
    return { gone: false, why: `the lockfile names no holder this runtime can check, so nobody can say it is gone; ${repair}` };
  }
  const verdict = judgeHolder(parsed.holder, selfIdentity(), NODE_LIVENESS_PROBE);
  if (verdict.state === "gone") return { gone: true, why: verdict.why };
  if (verdict.running) return { gone: false, why: `the holder may be alive: ${verdict.why}` };
  return { gone: false, why: `the holder cannot be judged gone from here: ${verdict.why}; ${repair}` };
}


function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
