/**
 * The refusals sibling record (SPEC.md §8, amended APRV-543): the shape of one
 * line of `<home>/log/refusals.jsonl`, and the pure mapping from what the hook
 * holds about a refused call to that shape.
 *
 * When the harness hook refuses an agent's tool call by policy, after the call
 * was classified and before anything was registered, a record may say so:
 * which code, which harness, which classes and rules, which policy, and a keyed
 * fingerprint of the call. Never the command text, its arguments, its working
 * directory, a path or a sentence.
 *
 * The record lives BESIDE the ledger and never in it, in four modules:
 *
 * - this one: the constants, the record's shape and the mapping into it;
 * - `core/refusals-log.ts`: the writer, with its own lock (tried once, never
 *   reclaimed), its own chain and the size cap;
 * - `core/refusal-fingerprint.ts`: the keyed fingerprint;
 * - `core/refusals-verify.ts`: the chain walk `approval log verify` reports as
 *   a second, separate result, and the operator's unlock.
 *
 * The record reuses the ledger's envelope and hash scheme under a schema of
 * its own (`schema/refusal.schema.json`). The ledger's event enum, its schema,
 * its lock and its head are untouched, so no reader of the ledger changes and
 * an older runtime reads a home holding this file as it read one without it.
 *
 * What it cannot say, stated where the code is: a count of records is a FLOOR.
 * A refusal goes unrecorded whenever the switch is off, the lock is held, the
 * tail does not verify, the spawn failed or the home is not writable, and the
 * file alone cannot say how many. A side chain has no key and no anchor: a
 * clean walk shows the file is consistent with itself, not that nobody with
 * write access rewrote it, nor that none is missing from the end. Order
 * against the ledger is by `ts` only.
 *
 * Nothing here is read by an enforcement path. No verdict, budget, sample,
 * floor or token depends on this file.
 */

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import type { ALG } from "./log.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The sibling file's name, beside `events.jsonl` in the approval home's `log/`. */
export const REFUSALS_FILENAME = "refusals.jsonl";

/** The schema every record passes before it is written (`schema/refusal.schema.json`). */
export const REFUSAL_SCHEMA = "refusal";

/**
 * The most bytes the file holds before recording stops: 64 MiB, a constant in
 * v1 (about 100,000 records of about 600 bytes). The writer stats the file
 * under the sibling lock before it appends, so the file never passes this by
 * more than one refusal record and the one cap record.
 */
export const REFUSALS_CAP_BYTES = 67_108_864;

/**
 * The refusal codes that are recorded: denies the hook reaches AFTER the call
 * was classified and BEFORE anything was registered. One named constant,
 * pinned by the conformance suite (`refusal-unions`) and by the schema's enum.
 *
 * Not recorded, and why: a rejection, revocation, expiry, withdrawal, timeout
 * or unverified grant already has its request's records in the ledger;
 * plumbing failures (`hook-gate-refused:*`, `hook-log-unreachable`,
 * `hook-policy-unavailable`, `hook-io`, `hook-deadline`, `hook-interrupted`)
 * are not policy refusals; and a refusal before classification has no
 * resolved home to write into.
 */
export const RECORDED_REFUSAL_CODES = [
  "hook-class-human-only",
  "hook-harness-launch-unruled",
  "hook-sandbox-required",
  "hook-unclassified",
  "hook-opaque",
  "hook-unparseable",
  "hook-harness-cap-too-short",
] as const;

export type RecordedRefusalCode = (typeof RECORDED_REFUSAL_CODES)[number];

/** The two record kinds the file holds. */
export const REFUSAL_EVENT_TYPES = ["audit.call_refused", "audit.refusals_capped"] as const;

export type RefusalEventType = (typeof REFUSAL_EVENT_TYPES)[number];

/** What kind of call was refused; it also selects which bytes the fingerprint covers. */
export const CALL_KINDS = ["shell", "native_tool", "patch", "exec_code"] as const;

export type CallKind = (typeof CALL_KINDS)[number];

/** The one actor that writes this file. */
export const REFUSAL_ACTOR = "system:hook";

/** At most this many segments are kept; more sets `segments_truncated`. */
export const MAX_REFUSAL_SEGMENTS = 32;

/** At most this many classes are kept; more sets `classes_truncated`. */
export const MAX_REFUSAL_CLASSES = 8;

/** A class or rule name kept as itself; anything else is kept as its hash. */
const IDENTIFIER = /^[a-z][a-z0-9_.-]{0,63}$/u;
// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** A class or rule as recorded: itself, its hash, or null. */
export type IdentifierValue = string | { sha256: string } | null;

export interface RefusalSegment {
  class: IdentifierValue;
  rule: IdentifierValue;
}

export interface CallRefusedPayload {
  refusal_code: RecordedRefusalCode;
  harness: string;
  call_kind: CallKind;
  segments: RefusalSegment[];
  segments_truncated: boolean;
  classes: IdentifierValue[];
  classes_truncated: boolean;
  policy_sha256: string | null;
  policy_attested: boolean | null;
  command_hmac: string | null;
  hmac_key_id: string | null;
}

export interface CappedPayload {
  cap_bytes: number;
}

/** One line of the sibling file. */
export interface RefusalRecord {
  seq: number;
  ts: string;
  event: RefusalEventType;
  actor: typeof REFUSAL_ACTOR;
  alg: typeof ALG;
  prev: string | null;
  hash: string;
  task?: string;
  payload: CallRefusedPayload | CappedPayload;
}
// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** `<dir of the ledger>/refusals.jsonl`: the sibling of `events.jsonl`. */
export function refusalsPathFor(logPath: string): string {
  return join(dirname(logPath), REFUSALS_FILENAME);
}

/** The sibling file's own lock. */
export function refusalsLockPathFor(refusalsPath: string): string {
  return `${refusalsPath}.lock`;
}

/** Is this a code the sibling record covers? */
export function isRecordedRefusalCode(code: string): code is RecordedRefusalCode {
  return (RECORDED_REFUSAL_CODES as readonly string[]).includes(code);
}

/**
 * A class or rule, mapped totally: the identifier when it matches
 * `^[a-z][a-z0-9_.-]{0,63}$`, the SHA-256 of its UTF-8 bytes when it does not
 * (a policy may name a subclass of any length), null when there is none. Never
 * text that fails the pattern, and never silently null for a value that exists.
 */
export function identifierValue(raw: string | null | undefined): IdentifierValue {
  if (raw === null || raw === undefined) return null;
  if (IDENTIFIER.test(raw)) return raw;
  return { sha256: createHash("sha256").update(raw, "utf8").digest("hex") };
}

/** What the hook holds about a refused call, before it is shaped into a payload. */
export interface RefusalFacts {
  code: RecordedRefusalCode;
  harness: string;
  callKind: CallKind;
  segments: ReadonlyArray<{ class?: string | null; rule?: string | null }>;
  classes: readonly string[];
}

/**
 * The payload of an `audit.call_refused`, with the fingerprint and the digest of
 * the policy that decided the refusal passed in (the hook's own load's,
 * APRV-553). Truncation keeps the
 * first entries in order and sets the flag exactly when something was dropped.
 */
export function refusalPayload(
  facts: RefusalFacts,
  fingerprint: { command_hmac: string; hmac_key_id: string } | null,
  policySha256: string | null,
): CallRefusedPayload {
  const segments = facts.segments.slice(0, MAX_REFUSAL_SEGMENTS).map((segment) => ({
    class: identifierValue(segment.class ?? null),
    rule: identifierValue(segment.rule ?? null),
  }));
  const classes = facts.classes.slice(0, MAX_REFUSAL_CLASSES).map((cls) => identifierValue(cls));
  return {
    refusal_code: facts.code,
    harness: facts.harness,
    call_kind: facts.callKind,
    segments,
    segments_truncated: facts.segments.length > MAX_REFUSAL_SEGMENTS,
    classes,
    classes_truncated: facts.classes.length > MAX_REFUSAL_CLASSES,
    policy_sha256: policySha256,
    // Attestation is not checked on any recorded path at v1, and a record that
    // said `false` would read as "checked and failed". Null says "not checked".
    policy_attested: null,
    command_hmac: fingerprint?.command_hmac ?? null,
    hmac_key_id: fingerprint?.hmac_key_id ?? null,
  };
}
