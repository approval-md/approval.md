---
id: APRV-560
title: Define signed site link evidence
status: Done
assignee: []
created_date: '2026-12-20 20:16'
updated_date: '2026-12-20 21:00'
labels: []
dependencies: []
ordinal: 428000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A site needs an origin-bound public proof without storing the one-time code.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Validate link.signed human evidence with a closed payload and no code.
- [x] #2 Verify schema fixtures and regenerated conformance vectors.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Extend the event enum and schema alongside grant.signed, add positive and negative fixtures, regenerate schema conformance and run schema tests.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Event and fixture checks passed. Schema conformance 3.8.0 covers the new event. All 1074 conformance cases passed. The link vector SHA-256 is 48ad759edbbecdd6185b787a0464e95b4458e219cb3e5115ab03a85af163b45b.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Defined a closed human link.signed payload with public evidence only, including fixtures for rejected authorship, insecure origins and code leakage.
<!-- SECTION:FINAL_SUMMARY:END -->
