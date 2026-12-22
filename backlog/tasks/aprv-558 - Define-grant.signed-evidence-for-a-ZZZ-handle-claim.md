---
id: APRV-558
title: Define grant.signed evidence for a ZZZ handle claim
status: Done
assignee: []
created_date: '2026-12-20 08:37'
updated_date: '2026-12-20 09:31'
labels: []
dependencies: []
ordinal: 426000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
ZZZ needs a schema-validated human grant record distinct from approval.granted.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Validate human actor, action key, algorithm, fingerprint and signature in the event schema and writer.
- [x] #2 Exercise the event contract with schema and log tests.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Extend the closed event set and schema, update matching type and fixture coverage and verify the log append boundary.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The shared fixture matches bountify-ai/zzz ad6b5c81, git blob 4fa18d68ffdbc6ada3b4f0f0b83954bb9de603aa. Schema and writer tests passed, including rejection of mismatched action keys. Integrated conformance passed 1070 cases. Full local CI passed the affected suites. The sandbox file required a separate run with Homebrew npm, passing 8/8.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Defined grant.signed human evidence, closed its payload, enforced matching action keys and added schema fixtures and conformance vectors.
<!-- SECTION:FINAL_SUMMARY:END -->
