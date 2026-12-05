---
id: APRV-556
title: Swallow anything the refusal hand-off throws at both hook call sites
status: Done
assignee: []
created_date: '2026-12-05 08:52'
updated_date: '2026-12-05 08:52'
labels:
  - refusals
dependencies:
  - APRV-545
priority: high
ordinal: 424000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The hand-off runs after the deny is printed and its exit code fixed. Both call sites, the window path deny helper and the closed path after renderVerdict, now wrap it in a try that swallows anything, so nothing after the printed deny can change it by structure, not only because handOffRefusal itself catches its spawn.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Both hook call sites wrap handOffRefusal in a try that swallows anything
- [x] #2 A test makes the hand-off throw and shows stdout, stderr and exit code equal the switch-off run on the closed path and the window path
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Seam: the existing refusalHandOffs counter, whose increment is made to throw with a property setter in the test; no new code seam. Without the closed-path guard the thrown error reached the hook outer handler and a second deny, hook-io, was printed; without the window-path guard the window case differed. Each guard was removed alone in the built hook and the test went red on its own path.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Both hand-off calls are wrapped; a throwing hand-off leaves the printed deny as it is. Verified with tests/cli-hook-refusals.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
