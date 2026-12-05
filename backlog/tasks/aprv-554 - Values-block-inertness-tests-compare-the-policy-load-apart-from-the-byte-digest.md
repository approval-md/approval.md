---
id: APRV-554
title: >-
  Values-block inertness tests compare the policy load apart from the byte
  digest
status: Done
assignee: []
created_date: '2026-12-05 07:02'
updated_date: '2026-12-05 07:02'
labels:
  - refusals
dependencies:
  - APRV-553
priority: medium
ordinal: 422000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two tests deep-compare loadPolicy results across policy files that differ only in their values block. Since APRV-553 a successful load carries bytesSha256, the digest of the whole file, which differs across different files by design, as the attestation digest does. The tests now compare everything else whole and assert each file has its own digest.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Both tests compare every policy-load field except bytesSha256 deep-equal across the variants
- [x] #2 Both tests assert the digest differs per file
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
tests/values-inert.test.ts and tests/values.test.ts. The full suite on the APRV-553 commit failed exactly these two; the policy fields they guard are unchanged. Hiding the field from deep equality (a non-enumerable property) was rejected: it would also hide it from spreads and JSON.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The two values-block tests compare the load apart from its byte digest and assert the digest moves with the file.
<!-- SECTION:FINAL_SUMMARY:END -->
