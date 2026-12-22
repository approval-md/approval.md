---
id: APRV-559
title: Sign human ZZZ handle claims at the deciding surface
status: Done
assignee: []
created_date: '2026-12-20 08:37'
updated_date: '2026-12-20 09:31'
labels: []
dependencies: []
ordinal: 427000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A ZZZ owner should be able to approve an exact expiring handle change with their registered checkpoint key.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Match the shared ZZZ vector and sign verified pending human grants only, refusing changed or expired payloads and unreadable keys before writing.
- [x] #2 Exercise CLI and Telegram, policy exclusion and hook isolation, and document the manual operator policy and delivery.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Use checkpoint key resolution only from the deciding surfaces. Bind the signed record to approval.granted under the same log lock. Validate against the ZZZ fixture, use the actual gate and check policy and hook isolation. Include the owner-installable reference policy entry and docs.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Direct and interactive CLI and mock Telegram grants match the shared vector. Policy, missing key, payload, expiry, hook isolation and bounded partial-write recovery tests passed. Node 24.22.1 full CI had 8611 passes, 12 skips, 1 todo and one sandbox npm path failure. That file passed 8/8 on the same runtime with Homebrew npm on PATH. Typecheck, lint and 1070 conformance cases passed. The reference example checks as manual. The live policy remains human-only.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Sign exact ZZZ handle claims on a verified human grant using checkpoint key custody. Keep an incomplete decision pending without charging the budget. Document the operator policy and agent delivery. No release or live policy change.
<!-- SECTION:FINAL_SUMMARY:END -->
