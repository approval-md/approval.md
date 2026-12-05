---
id: APRV-557
title: Tests for the refusals verifier chain guards and the refusal child own guards
status: Done
assignee: []
created_date: '2026-12-05 08:55'
updated_date: '2026-12-05 08:55'
labels:
  - refusals
dependencies:
  - APRV-546
priority: medium
ordinal: 425000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Guards with no test of their own: the verifier seq-gap, prev-mismatch and blank-line paths, and the child refusing a message that does not parse, a relative refusals_path or policy_path, a policy that no longer sets the switch and one that no longer loads. Each new test was run with its guard removed from the built output and went red.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Verifier: duplicated, swapped, deleted middle and deleted first lines are seq gaps; a renumbered and rehashed deletion is a prev mismatch; a blank line is refused as such
- [x] #2 Child: each untrusted message or switched-off or unloadable policy writes nothing, beside a control that writes
- [x] #3 Each new test shown red with its guard removed
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Red runs, guard removed in dist then restored: seq check (4 tests red, the reason became prev-mismatch), prev check (red, the walk came back clean), blank-line check (red, not-json), parse catch (red, the error escaped), absolute refusals_path (red, no-home), absolute policy_path (red, policy), switch check (red, written), load check (red, TypeError). The stderr comparison in the switch-off baseline went into the APRV-556 commit and was red with the hand-off key line forced on. Red runs ran from an empty scratch directory, which stayed empty.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Nine new guard tests, each shown red without its guard. Verified with tests/refusals-verify.test.ts and tests/refusal-child-guards.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
