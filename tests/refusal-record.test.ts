/**
 * The refusal record's shape and the policy switch (APRV-543).
 *
 * The record lives in `log/refusals.jsonl`, beside the ledger and never in it,
 * under `schema/refusal.schema.json`. These tests pin the mapping from what the
 * hook holds into that shape, the schema's own enums against the runtime's
 * constants, and `audit.record_refusals` (absent means false; anything but a
 * boolean fails the policy closed).
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HARNESS_KINDS } from "../src/core/harness-version.js";
import { loadPolicyText } from "../src/core/policy-load.js";
import {
  CALL_KINDS,
  MAX_REFUSAL_CLASSES,
  MAX_REFUSAL_SEGMENTS,
  RECORDED_REFUSAL_CODES,
  REFUSAL_EVENT_TYPES,
  REFUSALS_CAP_BYTES,
  REFUSALS_FILENAME,
  identifierValue,
  isRecordedRefusalCode,
  refusalPayload,
  refusalsPathFor,
} from "../src/core/refusal-record.js";
import { HOOK_DENY_CODES } from "../src/cli/hook.js";
import { DEFAULT_SCHEMA_DIR, validate } from "../src/core/validate.js";

const SCHEMA = JSON.parse(readFileSync(join(DEFAULT_SCHEMA_DIR, "refusal.schema.json"), "utf8")) as {
  properties: { event: { enum: string[] } };
  $defs: {
    callRefusedPayload: { properties: Record<string, { enum?: string[] }> };
    cappedPayload: { properties: { cap_bytes: { const: number } } };
  };
};

const LEDGER_EVENTS = (
  JSON.parse(readFileSync(join(DEFAULT_SCHEMA_DIR, "event.schema.json"), "utf8")) as { properties: { event: { enum: string[] } } }
).properties.event.enum;

const HASH = "a".repeat(64);

function record(payload: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seq: 1,
    ts: "2026-12-05T00:00:00.000Z",
    event: "audit.call_refused",
    actor: "system:hook",
    alg: "sha256/jcs",
    prev: null,
    hash: HASH,
    task: "hook:session-1:tool-1",
    payload,
    ...extra,
  };
}

function facts(segments: number, classes: number): Parameters<typeof refusalPayload>[0] {
  return {
    code: "hook-class-human-only",
    harness: "claude-code",
    callKind: "shell",
    segments: Array.from({ length: segments }, (_, index) => ({ class: `read.c${String(index)}`, rule: `rule-${String(index)}` })),
    classes: Array.from({ length: classes }, (_, index) => `read.c${String(index)}`),
  };
}

test("the sibling file sits beside events.jsonl and nowhere else", () => {
  assert.equal(REFUSALS_FILENAME, "refusals.jsonl");
  assert.equal(refusalsPathFor("/home/x/.approval/log/events.jsonl"), "/home/x/.approval/log/refusals.jsonl");
  assert.equal(REFUSALS_CAP_BYTES, 67_108_864);
});

test("the recorded set is exactly the seven codes, each a member of the hook's frozen union", () => {
  assert.deepEqual([...RECORDED_REFUSAL_CODES], [
    "hook-class-human-only",
    "hook-harness-launch-unruled",
    "hook-sandbox-required",
    "hook-unclassified",
    "hook-opaque",
    "hook-unparseable",
    "hook-harness-cap-too-short",
  ]);
  for (const code of RECORDED_REFUSAL_CODES) {
    assert.ok((HOOK_DENY_CODES as readonly string[]).includes(code), code);
    assert.equal(isRecordedRefusalCode(code), true);
  }
  for (const code of ["hook-rejected", "hook-io", "hook-deadline", "hook-interrupted", "hook-gate-refused:append-failed", "hook-window-guarded-write"]) {
    assert.equal(isRecordedRefusalCode(code), false, code);
  }
});

test("the schema's enums are the runtime's constants", () => {
  assert.deepEqual(SCHEMA.properties.event.enum, [...REFUSAL_EVENT_TYPES]);
  assert.deepEqual(SCHEMA.$defs.callRefusedPayload.properties["refusal_code"]?.enum, [...RECORDED_REFUSAL_CODES]);
  assert.deepEqual(SCHEMA.$defs.callRefusedPayload.properties["call_kind"]?.enum, [...CALL_KINDS]);
  assert.deepEqual([...(SCHEMA.$defs.callRefusedPayload.properties["harness"]?.enum ?? [])].sort(), [...HARNESS_KINDS].sort());
  assert.equal(SCHEMA.$defs.cappedPayload.properties.cap_bytes.const, REFUSALS_CAP_BYTES);
});

test("the ledger's event enum gains nothing: the two refusal events are not ledger events", () => {
  for (const event of REFUSAL_EVENT_TYPES) {
    assert.equal(LEDGER_EVENTS.includes(event), false, event);
    const asLedger = validate("event", { ...record(refusalPayload(facts(0, 0), null, null) as unknown as Record<string, unknown>), event });
    assert.equal(asLedger.ok, false, `${event} must not validate as a ledger record`);
  }
});

test("identifiers map totally: kept, hashed, or null, never odd text and never silently null", () => {
  assert.equal(identifierValue("vcs.push.main"), "vcs.push.main");
  assert.equal(identifierValue(null), null);
  assert.equal(identifierValue(undefined), null);
  const long = `a${"b".repeat(64)}`;
  assert.equal(long.length, 65);
  assert.deepEqual(identifierValue(long), { sha256: createHash("sha256").update(long, "utf8").digest("hex") });
  const upper = "Policy.Core";
  assert.deepEqual(identifierValue(upper), { sha256: createHash("sha256").update(upper, "utf8").digest("hex") });
  const spaced = "rm -rf /";
  assert.deepEqual(identifierValue(spaced), { sha256: createHash("sha256").update(spaced, "utf8").digest("hex") });
  assert.deepEqual(identifierValue(""), { sha256: createHash("sha256").update("", "utf8").digest("hex") });
});

test("truncation keeps the first entries in order and sets each flag exactly when something was dropped", () => {
  for (const [segments, classes] of [[0, 0], [1, 1], [32, 8], [33, 9], [40, 20]] as const) {
    const payload = refusalPayload(facts(segments, classes), null, null);
    assert.equal(payload.segments.length, Math.min(segments, MAX_REFUSAL_SEGMENTS));
    assert.equal(payload.segments_truncated, segments > MAX_REFUSAL_SEGMENTS);
    assert.equal(payload.classes.length, Math.min(classes, MAX_REFUSAL_CLASSES));
    assert.equal(payload.classes_truncated, classes > MAX_REFUSAL_CLASSES);
    if (segments > 0) assert.deepEqual(payload.segments[0], { class: "read.c0", rule: "rule-0" });
    const checked = validate("refusal", record(payload as unknown as Record<string, unknown>));
    assert.equal(checked.ok, true, JSON.stringify(checked));
  }
});

test("a shaped payload carries no command text, no cwd and no path, only its fields", () => {
  const payload = refusalPayload(facts(1, 1), { command_hmac: `hmac-sha256:${HASH}`, hmac_key_id: "0123456789abcdef" }, HASH);
  assert.deepEqual(Object.keys(payload).sort(), [
    "call_kind",
    "classes",
    "classes_truncated",
    "command_hmac",
    "harness",
    "hmac_key_id",
    "policy_attested",
    "policy_sha256",
    "refusal_code",
    "segments",
    "segments_truncated",
  ]);
  assert.equal(payload.policy_attested, null);
  assert.equal(validate("refusal", record(payload as unknown as Record<string, unknown>)).ok, true);
});

test("the cap record validates with exactly {cap_bytes} and no task, and fails with anything more", () => {
  const capped = { seq: 2, ts: "2026-12-05T00:00:00.000Z", event: "audit.refusals_capped", actor: "system:hook", alg: "sha256/jcs", prev: HASH, hash: HASH, payload: { cap_bytes: REFUSALS_CAP_BYTES } };
  assert.equal(validate("refusal", capped).ok, true);
  assert.equal(validate("refusal", { ...capped, task: "hook:s:t" }).ok, false);
  assert.equal(validate("refusal", { ...capped, payload: { cap_bytes: REFUSALS_CAP_BYTES, note: "x" } }).ok, false);
  assert.equal(validate("refusal", { ...capped, payload: { cap_bytes: 1 } }).ok, false);
});

const POLICY_HEAD = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
];

function policyWith(lines: string[]): string {
  return [...POLICY_HEAD, ...lines, "```", ""].join("\n");
}

test("audit.record_refusals: absent means false, an old policy stays valid, true and false load", () => {
  const absent = loadPolicyText("/p/APPROVAL.md", policyWith([]));
  assert.equal(absent.ok, true);
  if (absent.ok) assert.equal(absent.policy.audit?.record_refusals === true, false);
  const withAudit = loadPolicyText("/p/APPROVAL.md", policyWith(["audit:", "  supervised_sample_rate: 0.1"]));
  assert.equal(withAudit.ok, true);
  for (const value of [true, false]) {
    const loaded = loadPolicyText("/p/APPROVAL.md", policyWith(["audit:", `  record_refusals: ${String(value)}`]));
    assert.equal(loaded.ok, true, JSON.stringify(loaded));
    if (loaded.ok) assert.equal(loaded.policy.audit?.record_refusals, value);
  }
});

test("audit.record_refusals that is not a boolean fails the whole policy closed", () => {
  for (const value of ['"yes"', "1", "on-ish", "[]"]) {
    const loaded = loadPolicyText("/p/APPROVAL.md", policyWith(["audit:", `  record_refusals: ${value}`]));
    assert.equal(loaded.ok, false, value);
  }
});
