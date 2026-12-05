/**
 * Reading the refusals sibling file back (SPEC.md §8, amended APRV-546): the
 * chain walk `approval log verify` reports as a SECOND, SEPARATE result.
 *
 * A clean walk proves the records were not altered. It never proves none is
 * missing: a file whose tail was cut off, or that was deleted, still verifies.
 * Nothing here is read by an enforcement path, and no result here changes the
 * ledger's verdict or exit code.
 */

import { readFileSync } from "node:fs";

import { GENESIS_PREV, computeRecordHash, type EventRecord } from "./log.js";
import { REFUSAL_SCHEMA, type RefusalRecord } from "./refusal-record.js";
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
 * A clean result proves the records were not ALTERED. It does not prove none
 * is missing: a file with its tail cut off, or deleted outright, verifies.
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

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
