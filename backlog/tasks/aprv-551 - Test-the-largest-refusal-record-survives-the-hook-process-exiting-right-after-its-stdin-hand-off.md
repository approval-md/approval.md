---
id: APRV-551
title: >-
  Test: the largest refusal record survives the hook process exiting right after
  its stdin hand-off
status: Done
assignee: []
created_date: '2026-12-05 06:11'
updated_date: '2026-12-05 06:11'
labels:
  - refusals
  - tests
dependencies:
  - APRV-545
priority: medium
ordinal: 419000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The hook writes the hand-off line to the child stdin and its process then exits. No test proved that a record of the largest payload is written after that exit. Two tests: the largest record a real spawned hook produces (40 segments truncated to 32, a 1,000-character task, a key), and the handoff function run in a real process that exits at once with the largest record the schema admits (about 7.8 KB).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A real hook process exits and its 40-segment, long-task record is written
- [x] #2 A real process exits right after handing off a record above 7.5 KB, and the record is written
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Real CLI hook, claude-code, 40 curl segments, long session and tool ids, key set; wait for the record. 2. A real node process imports handOffRefusal, hands off 32 hashed segments, 8 hashed classes and a 1,024-character task, and exits; wait for the record.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The real hook cannot produce the full 7.8 KB record: the classifier only emits short known class and rule names, so hashed identifiers never arise on the shell path; its largest record is about 3 KB (32 segments plus a 1,000-character task). The second test covers the full size through the same handOffRefusal the hook calls, in a process that exits naturally as the hook does. Also noted: a session id plus tool-use id over about 1,018 characters makes the task fail the schema maxLength (1024), and that refusal is then not written (an ordinary not-written outcome).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Two tests prove the record is written after the handing process exits, at the largest real-hook size and at the largest schema size. Verified in tests/cli-hook-refusals.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
