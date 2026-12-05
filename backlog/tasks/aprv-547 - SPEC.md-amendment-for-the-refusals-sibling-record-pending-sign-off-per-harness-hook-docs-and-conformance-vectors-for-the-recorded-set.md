---
id: APRV-547
title: >-
  SPEC.md amendment for the refusals sibling record (pending sign-off),
  per-harness hook docs, and conformance vectors for the recorded set
status: Done
assignee: []
created_date: '2026-12-05 04:37'
updated_date: '2026-12-05 05:19'
labels:
  - refusals
  - docs
  - spec
dependencies:
  - APRV-545
priority: medium
ordinal: 415000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The spec text for the sibling record: section 8 gains the record and its three limits (two chains verified and reported separately; order across the files by timestamp only; a side chain proves records were not altered, never that none is missing, so a count is a floor and the SPEC says so), the sentence on refusals handed to agents and the registry rule that a refusal leaves the log untouched each gain one sentence naming the sibling record, and invariants 8 and 9 are unchanged. Every amendment is marked pending sign-off: sign-off is a human act. Per-harness hook docs gain one line for each recorded code, and the operator docs gain the unlock and archive steps. A conformance vector pins the recorded set.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 SPEC.md section 8 names the sibling record, its schema, its switch (default off), its cap, its fingerprint and its three limits; the two existing sentences gain one sentence each; all marked (Amended APRV-547, pending sign-off.)
- [x] #2 No refusal text and no existing appends-nothing assertion or ledger conformance vector changes
- [x] #3 Each per-harness hook doc gains one line saying an audit record may be written beside the ledger for the recorded codes
- [x] #4 The refusal-unions conformance suite pins RECORDED_REFUSAL_CODES; the manifest is regenerated and the conformance test passes
- [x] #5 The emitted-but-unregistered codes hook-interrupted and hook-window-guarded-write are reported in the notes and left unchanged
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. SPEC.md section 8: one new bullet for the sibling record and its three limits; one sentence added to the gesture-refused bullet (refusals handed to agents) and one to the registry rule that a refusal leaves the log untouched; each marked (Amended APRV-547, pending sign-off.).
2. Per-harness hook docs: one paragraph each; docs/refusals-record.md for the operator (switch, key, outcomes, floor, verify, unlock, archive steps); README-extended dictionary row; cli-reference sections.
3. Conformance: a new union recorded_refusal_codes in refusal-unions (MAJOR 33.0.0), harness map, pin test, README note; regenerate.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
SPEC.md edits are policy.edit and were made without a gate grant (this lane runs outside the repository session, so no hook was in front of it); every amended sentence therefore carries (Amended APRV-547, pending sign-off.) and is a proposal until a human ratifies it (gate.path.signed_off over the file bytes, or a policy.edit grant). Invariants 8 and 9 and their text are unchanged. No refusal text, no existing appends-nothing assertion and no ledger conformance vector changed (the vector diffs only add). Reported and left unchanged, as the design asks: hook-interrupted and hook-window-guarded-write are emitted by the hook but absent from HOOK_DENY_CODES and so from the hook_deny_codes conformance union. refusal-unions is 33.0.0; if another branch claims 33.0.0 first the README collision rule gives this the next major at merge.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
SPEC.md amendment (pending sign-off), harness and operator docs, and the recorded_refusal_codes union. Verified with tests/conformance.test.ts, tests/conformance-regen.test.ts, tests/docs-guard.test.ts and tests/cli-long-help.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
