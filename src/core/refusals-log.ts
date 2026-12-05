/**
 * The writer of the refusals sibling file, `<home>/log/refusals.jsonl`
 * (SPEC.md §8, amended APRV-544). Separate from `core/log.ts` on purpose: it
 * shares no lock and no head with the ledger, so a refusal record can never
 * take the ledger's lock or move its head. They do share a disk, and the size
 * cap bounds what this file can take of it.
 *
 * - Its own lock, `<file>.lock`, created `wx` and tried ONCE: no wait, no
 *   reclaim of a stale lock, no `audit.lock_reclaimed`. A lock a dead writer
 *   left stays until an operator clears it (`approval refusals unlock`).
 * - Its own chain, hashed exactly as the ledger's records are.
 * - A tail that does not verify is never appended to; there is no retry, no
 *   truncation and no repair.
 * - The cap: at or over {@link REFUSALS_CAP_BYTES} nothing more is appended,
 *   except the one `audit.refusals_capped` record the first writer to find the
 *   file there adds.
 */

import { constants as fsConstants, existsSync, fstatSync, readSync } from "node:fs";
import { dirname } from "node:path";

import { ALG, GENESIS_PREV, computeRecordHash, serializeRecord, type EventRecord } from "./log.js";
import { createLockFile, releaseLockFile, type OwnLock } from "./log-lock.js";
import { appendWriteLayer, fsyncDirectory } from "./log-write-layer.js";
import {
  REFUSAL_ACTOR,
  REFUSAL_SCHEMA,
  REFUSALS_CAP_BYTES,
  refusalsLockPathFor,
  type CallRefusedPayload,
  type RefusalRecord,
} from "./refusal-record.js";
import { prepareValidator, type ValidateOptions } from "./validate.js";


/**
 * Why nothing was written. Every member is SPEC's "not written": the deny the
 * agent received is unchanged by any of them.
 */
export const REFUSAL_NOT_WRITTEN_REASONS = [
  /** The approval home's `log/` directory does not exist. */
  "no-home",
  /** Another writer holds the sibling lock, or a dead one left it. */
  "lock-held",
  /** The lock could not be created for a reason other than another holder. */
  "lock-io",
  /** The tail could not be read, or is not a complete line. */
  "tail-unreadable",
  /** The last record does not verify (parse, schema, or its own hash). */
  "chain-invalid",
  /** The file is at or over the cap and its last record already says so. */
  "capped",
  /** The record failed the schema (a writer defect; nothing is written). */
  "schema",
  /** The file could not be opened, or the write itself failed with nothing written. */
  "io",
] as const;

export type RefusalNotWrittenReason = (typeof REFUSAL_NOT_WRITTEN_REASONS)[number];

export type RefusalAppendOutcome =
  | { outcome: "not-written"; reason: RefusalNotWrittenReason; detail: string }
  | { outcome: "written"; record: RefusalRecord }
  /** Bytes reached the file and a later step failed: a short write, a file or directory fsync. */
  | { outcome: "written-durability-unknown"; record: RefusalRecord; detail: string };

/** What a caller asks to append: the call's task and payload, or the cap record. */
export type RefusalEntry =
  | { event: "audit.call_refused"; task: string; payload: CallRefusedPayload }
  | { event: "audit.refusals_capped" };

export interface RefusalAppendOptions extends ValidateOptions {
  /** RFC 3339 instant for `ts`; the real clock when absent. */
  now?: () => string;
  /** The cap, for tests that cannot write 64 MiB. Production never passes it. */
  capBytes?: number;
  /**
   * Called once the lock is held and before the record is built: a seam for
   * tests that race writers or stall a holder. Production never passes it.
   */
  onLocked?: () => void;
  /** Called after the write and before the file fsync. Tests only. */
  beforeFsync?: () => void;
}

const NEWLINE = 0x0a;

type TailRead =
  | { ok: true; seq: number; hash: string | null; event: string | null }
  | { ok: false; reason: "tail-unreadable" | "chain-invalid"; detail: string };

/**
 * The last record of the file, read from its end, and checked: a complete
 * line, a JSON object that passes the refusal schema, whose hash re-derives.
 * A file whose tail does not verify is never appended to.
 */
function readRefusalTail(fd: number, size: number, check: (document: unknown) => { ok: boolean }): TailRead {
  if (size === 0) return { ok: true, seq: 0, hash: GENESIS_PREV, event: null };
  let line: string | null = null;
  for (let window = 64 * 1024; ; window *= 2) {
    const length = Math.min(window, size);
    const start = size - length;
    const buffer = Buffer.allocUnsafe(length);
    for (let filled = 0; filled < length; ) {
      const got = readSync(fd, buffer, filled, length - filled, start + filled);
      if (got === 0) return { ok: false, reason: "tail-unreadable", detail: "the file ended early while its tail was read" };
      filled += got;
    }
    if (buffer[length - 1] !== NEWLINE) {
      return { ok: false, reason: "tail-unreadable", detail: "the file does not end with a newline: its last line is torn" };
    }
    const cut = buffer.lastIndexOf(NEWLINE, length - 2);
    if (cut === -1 && start > 0) continue;
    line = buffer.toString("utf8", cut + 1, length - 1);
    break;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, reason: "chain-invalid", detail: "the last line is not JSON" };
  }
  if (!check(parsed).ok) {
    return { ok: false, reason: "chain-invalid", detail: "the last line does not pass the refusal schema" };
  }
  const record = parsed as RefusalRecord;
  if (computeRecordHash(record as unknown as EventRecord) !== record.hash) {
    return { ok: false, reason: "chain-invalid", detail: "the last record's hash does not re-derive" };
  }
  return { ok: true, seq: record.seq, hash: record.hash, event: record.event };
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Append one record to the sibling file, under its own lock, tried once.
 *
 * The order: the home must exist; the lock is tried once; the file is opened
 * (created `0600` when absent); its tail is read and checked; its size is read
 * (`fstat`, under the lock); at or over the cap only the one cap record may be
 * appended; the record is chained on the tail, validated, written in one
 * `write(2)`, fsynced, and the directory fsynced when this call created the
 * file. No retry, no truncation, no repair.
 */
export function appendRefusal(
  refusalsPath: string,
  entry: RefusalEntry,
  options: RefusalAppendOptions = {},
): RefusalAppendOutcome {
  const home = dirname(refusalsPath);
  if (!existsSync(home)) {
    return { outcome: "not-written", reason: "no-home", detail: `${home} does not exist; the refusals file is never created where no ledger home is` };
  }
  const lockPath = refusalsLockPathFor(refusalsPath);
  let own: OwnLock;
  try {
    own = createLockFile(lockPath, "append");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") {
      return { outcome: "not-written", reason: "lock-held", detail: `${lockPath} is held; one try, no wait and no reclaim` };
    }
    return { outcome: "not-written", reason: "lock-io", detail: `${lockPath} could not be created: ${message(cause)}` };
  }
  try {
    options.onLocked?.();
    return appendLocked(refusalsPath, entry, options);
  } finally {
    try {
      releaseLockFile(own);
    } catch {
      // Best effort: the record's outcome is already decided.
    }
  }
}

function appendLocked(refusalsPath: string, entry: RefusalEntry, options: RefusalAppendOptions): RefusalAppendOutcome {
  // One compile for the tail check and the write-boundary check.
  const prepared = prepareValidator(REFUSAL_SCHEMA, options);
  if (!prepared.ok) {
    return { outcome: "not-written", reason: "schema", detail: `the refusal schema could not be loaded: ${prepared.errors.map((error) => error.message).join("; ")}` };
  }
  const layer = appendWriteLayer();
  const flags = fsConstants.O_RDWR | fsConstants.O_APPEND | fsConstants.O_CREAT;
  let fd: number;
  let created = false;
  try {
    fd = layer.open(refusalsPath, flags | fsConstants.O_EXCL, 0o600);
    created = true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") {
      return { outcome: "not-written", reason: "io", detail: `${refusalsPath} could not be created: ${message(cause)}` };
    }
    try {
      fd = layer.open(refusalsPath, flags, 0o600);
    } catch (again) {
      return { outcome: "not-written", reason: "io", detail: `${refusalsPath} could not be opened: ${message(again)}` };
    }
  }
  try {
    let size: number;
    let tail: TailRead;
    try {
      size = fstatSync(fd).size;
      tail = readRefusalTail(fd, size, prepared.check);
    } catch (cause) {
      return { outcome: "not-written", reason: "tail-unreadable", detail: `the tail could not be read: ${message(cause)}` };
    }
    if (!tail.ok) return { outcome: "not-written", reason: tail.reason, detail: tail.detail };

    const cap = options.capBytes ?? REFUSALS_CAP_BYTES;
    let toWrite: RefusalEntry = entry;
    if (size >= cap) {
      if (tail.event === "audit.refusals_capped") {
        return { outcome: "not-written", reason: "capped", detail: `the file is at its ${String(cap)}-byte cap and its last record says so` };
      }
      toWrite = { event: "audit.refusals_capped" };
    }

    const unhashed: Omit<RefusalRecord, "hash"> = {
      seq: tail.seq + 1,
      ts: (options.now ?? (() => new Date().toISOString()))(),
      event: toWrite.event,
      actor: REFUSAL_ACTOR,
      alg: ALG,
      prev: tail.hash,
      ...(toWrite.event === "audit.call_refused" ? { task: toWrite.task } : {}),
      payload: toWrite.event === "audit.call_refused" ? toWrite.payload : { cap_bytes: REFUSALS_CAP_BYTES },
    };
    const record = { ...unhashed, hash: computeRecordHash(unhashed as unknown as EventRecord) } as RefusalRecord;
    const checked = prepared.check(record);
    if (!checked.ok) {
      return { outcome: "not-written", reason: "schema", detail: checked.errors.map((error) => `${error.path} ${error.message}`).join("; ") };
    }
    const bytes = Buffer.from(`${serializeRecord(record as unknown as EventRecord)}\n`, "utf8");

    let wrote: number;
    try {
      wrote = layer.write(fd, bytes);
    } catch (cause) {
      return { outcome: "not-written", reason: "io", detail: `the write failed: ${message(cause)}` };
    }
    if (wrote !== bytes.length) {
      return { outcome: "written-durability-unknown", record, detail: `short write: ${String(wrote)} of ${String(bytes.length)} bytes reached the file, so its tail is torn and nothing more is appended until an operator archives it` };
    }
    try {
      options.beforeFsync?.();
      layer.fsync(fd);
    } catch (cause) {
      return { outcome: "written-durability-unknown", record, detail: `the file fsync failed: ${message(cause)}` };
    }
    if (created) {
      try {
        fsyncDirectory(dirname(refusalsPath));
      } catch (cause) {
        return { outcome: "written-durability-unknown", record, detail: `the directory fsync failed: ${message(cause)}` };
      }
    }
    return { outcome: "written", record };
  } finally {
    try {
      layer.close(fd);
    } catch {
      // The outcome is decided; a failed close changes nothing on disk.
    }
  }
}
