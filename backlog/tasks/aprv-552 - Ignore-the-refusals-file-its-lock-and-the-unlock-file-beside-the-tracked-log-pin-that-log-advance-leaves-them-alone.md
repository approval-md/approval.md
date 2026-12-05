---
id: APRV-552
title: >-
  Ignore the refusals file, its lock and the unlock file beside the tracked log;
  pin that log advance leaves them alone
status: Done
assignee: []
created_date: '2026-12-05 06:24'
updated_date: '2026-12-05 06:25'
labels:
  - refusals
dependencies:
  - APRV-549
priority: medium
ordinal: 420000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
This repository tracks its own .approval/log/events.jsonl. The refusal record writes log/refusals.jsonl beside it, with a lock and an unlock file, none of which belongs in the committed log. The checkout .gitignore now ignores all three, and a test pins that approval log advance commits the ledger and nothing of the sibling even when it is not ignored. The switch stays off in this repository policy.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The repository .gitignore ignores .approval/log/refusals.jsonl, its .lock and its .lock.unlock, and the ledger stays tracked
- [x] #2 A real log advance with the three files present commits the ledger and nothing of theirs, and leaves their bytes in place
- [x] #3 APPROVAL.md does not turn the switch on
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Root .gitignore (where the other .approval/log entries live): three lines. 2. Read log advance: it stages the closed ADVANCE_PATHS list, which does not include the sibling, so no code change. 3. tests/log-advance-refusals.test.ts: the list, a real advance against a bare remote with the three files present and not ignored, and git check-ignore on this repository.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
No log advance change was needed: it stages exactly ADVANCE_PATHS (src/cli/log-advance.ts:106-110: the ledger, QUEUE.md, payloads) and refuses any other staged path, so the sibling was already left alone; the test pins it with the sibling not ignored, so the guarantee does not rest on the .gitignore. The .gitignore lines sit in the root file beside the other .approval/log entries (verified-head.json); nothing under .approval/ was edited. APPROVAL.md has no record_refusals key, so the switch stays off here.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Three ignore lines and a test that log advance leaves the sibling alone. Verified with tests/log-advance-refusals.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
