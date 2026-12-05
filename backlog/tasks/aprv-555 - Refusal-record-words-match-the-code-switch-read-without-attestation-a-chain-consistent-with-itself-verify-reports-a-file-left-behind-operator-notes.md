---
id: APRV-555
title: >-
  Refusal record words match the code: switch read without attestation, a chain
  consistent with itself, verify reports a file left behind; operator notes
status: Done
assignee: []
created_date: '2026-12-05 08:51'
updated_date: '2026-12-05 08:51'
labels:
  - refusals
dependencies:
  - APRV-553
priority: high
ordinal: 423000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The SPEC amendment and the operator docs said more than the code does. The switch is read from the policy the hook loaded, with no attestation check, and records carry policy_attested null. The chain has no key and no anchor, so a clean walk shows the file is consistent with itself, not that nobody with write access rewrote it. With the switch off the hook is unchanged, but log verify reports a refusals file that exists. The operator page gains the gitignore note for repositories that commit their log, the unlock limit across boots, hosts and containers (with the by-hand repair in the refusal message), and three switch-on items.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 SPEC section 8 bullet: OFF unless the policy the hook loaded sets the key; no attestation check; policy_attested null; the hook changes nothing when off and verify reports a file that exists
- [x] #2 SPEC, docs, comments and the verify output say a clean walk shows self-consistency, not that nobody rewrote it nor that none is missing from the end
- [x] #3 docs/refusals-record.md: gitignore note, unlock limit with the by-hand repair, switch-on items for attestation, upgrade-before-the-key and the stall variable
- [x] #4 unlockRefusals names the by-hand repair for a holder it cannot judge, with a test
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The SPEC marker now reads Amended APRV-547, APRV-553 and APRV-555, pending sign-off. The rewrite limit is pinned by a test that rewrites a record, recomputes every later hash and gets a clean walk. The unlock test uses a holder record naming another host and boot, which no platform can judge, and checks the CLI refusal and the function message.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Words corrected in SPEC.md, docs and comments; verify output says what a clean walk shows; the unlock refusal for an unjudgeable holder names the by-hand repair. Verified with tests/refusals-verify.test.ts and the help tests.
<!-- SECTION:FINAL_SUMMARY:END -->
