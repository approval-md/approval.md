---
id: APRV-543
title: >-
  Refusal record schema, its fixtures and types, and the policy key
  audit.record_refusals (absent means false)
status: Done
assignee: []
created_date: '2026-12-05 04:36'
updated_date: '2026-12-05 05:18'
labels:
  - refusals
  - schema
dependencies: []
priority: high
ordinal: 411000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
When the harness hook refuses an agent tool call by policy after classifying it, a hash-chained record can say so in a sibling file beside the ledger (log/refusals.jsonl), never in events.jsonl. This task lands the record shape and the switch, with nothing yet writing: schema/refusal.schema.json (the ledger envelope reused under its own schema, closed envelope, closed payload, closed segments, event values audit.call_refused and audit.refusals_capped), its fixtures, the record type, and the policy key audit.record_refusals in policy.schema.json, the Policy type and the loader, absent meaning false so every existing policy stays valid and nothing changes. The ledger schema and EventType are not touched.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 schema/refusal.schema.json validates one record of the sibling file: envelope seq, ts, event, actor system:hook, alg sha256/jcs, prev, hash, task (call records only), payload; every object closed
- [x] #2 Payload fields per the design: refusal_code (the recorded set), harness (adapter enum), call_kind (shell, native_tool, patch, exec_code), segments 0..32 of {class, rule}, segments_truncated, classes 0..8, classes_truncated, policy_sha256, policy_attested, command_hmac, hmac_key_id; the cap record payload is exactly {cap_bytes: 67108864}
- [x] #3 Class and rule values map totally: the identifier when it matches ^[a-z][a-z0-9_.-]{0,63}$, its sha256 object otherwise, null when absent; cross-field rules hold (both HMAC fields null or both set; a truncated flag requires the array at its maximum)
- [x] #4 Fixtures cover 0, 1, 32 and 33 segments, 8 and 9 classes, a 65-character class, each null, and each cross-field violation; tests/fixtures.test.ts runs them and the schema-validation conformance vectors are regenerated with the new schema named
- [x] #5 audit.record_refusals is a boolean in policy.schema.json and the Policy type; absent means false; an old policy file stays valid; a non-boolean value fails the policy closed; fixtures and vectors cover both
- [x] #6 schema/event.schema.json and EventType are unchanged
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. schema/refusal.schema.json: envelope as the ledger (seq, ts, event, actor const system:hook, alg const sha256/jcs, prev, hash, task), payload closed per event via oneOf (audit.call_refused: the eleven fields; audit.refusals_capped: cap_bytes const 67108864). Identifier $def: pattern string, {sha256} object, or null. Cross-field rules: HMAC pair both-null-or-both-set via oneOf; truncated flags via if/then minItems.
2. schema/fixtures/refusal/{valid,invalid}: 0, 1, 32 segments and 8 classes valid; 33 segments, 9 classes, a 65-char class string, truncated-without-max, half-set HMAC pair, extra field, bad actor invalid; each null valid; cap record valid and with an extra payload key invalid.
3. src/core/refusals.ts: constants (file name, cap, recorded set, event types, call kinds, limits), the record type, identifierValue mapping, refusalPayload shaping (truncation and flags).
4. policy.schema.json audit.record_refusals boolean; Policy type field; loader unchanged beyond the type (schema validates). Fixtures: valid record-refusals.json, invalid record-refusals-not-boolean.json.
5. scripts/regen-conformance-vectors.mjs: add refusal to the schema suite list; bump the schema-validation suite MINOR with a note; regenerate vectors and manifest.
6. Tests: tests/refusal-schema.test.ts for the mapping and payload shaping; fixtures.test.ts covers the files.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Built schema/refusal.schema.json (envelope as the ledger, closed; payload closed per event via a top-level oneOf on event; identifier $def = pattern string | {sha256} | null; the HMAC pair both-null-or-both-set via oneOf; each truncated flag requires its array at maximum via if/then). Ajv strict mode needs "type" on every if/then/oneOf subschema; added. The cap record carries no task (task is required on call records only); the design names task as an envelope field without saying which events carry it, so the cap record, which is about the file, carries none. 13 valid and 24 invalid fixtures (generated once, then committed as data); two policy fixtures. src/core/refusal-record.ts holds the constants (file name, cap 67108864, RECORDED_REFUSAL_CODES, event types, call kinds, limits), the record type, identifierValue and refusalPayload. audit.record_refusals added to policy.schema.json (boolean, default false) and the Policy type; the loader needs nothing else because the schema validates it and absence reads as false. schema-validation conformance suite: refusal joins the named schema list, MINOR bump to 3.6.0, regenerated; no existing expectation moved (diff only adds). event.schema.json and EventType untouched. Invariants touched: none weakened; 6 (no code union changes here).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Record schema, fixtures, types and the default-off policy key landed. Verified with tests/refusal-record.test.ts, tests/fixtures.test.ts, the regenerated schema-validation vectors and tests/conformance-regen.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
