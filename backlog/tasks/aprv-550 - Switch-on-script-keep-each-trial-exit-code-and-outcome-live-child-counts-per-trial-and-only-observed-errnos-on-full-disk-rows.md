---
id: APRV-550
title: >-
  Switch-on script: keep each trial exit code and outcome, live child counts per
  trial, and only observed errnos on full-disk rows
status: Done
assignee: []
created_date: '2026-12-05 06:11'
updated_date: '2026-12-05 06:11'
labels:
  - refusals
  - measurement
dependencies:
  - APRV-548
priority: low
ordinal: 418000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The measurement script reported medians only. Each adapter call now keeps its exit code and permission outcome beside its milliseconds; the 100-children item counts live stalled children at the start and end of each trial (stall sized to outlive the trials) and marks a trial invalid when any died; full-disk rows record the errno actually printed, or not observed.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Every trial row carries ms, exit code and outcome, and the summaries tally them
- [x] #2 Each with-children trial records the live child count at start and end and is marked invalid when they differ from the number started
- [x] #3 Full-disk rows never claim an errno that was not printed
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. runHook captures stderr and the stdout permission; a trial row is {ms, exit, outcome}. 2. Section 3: stall = harnesses x trials x 2 s + 30 s; children counted at each trial start and end; invalid trials excluded from the median and counted. 3. Full-disk: errno parsed from the run output, else not observed. 4. Smoke run.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Smoke run after the change: every with-children trial valid (10 of 10 children at start and end, stall 66 s); outcomes tallied per harness (0/allow for allows; 0/deny for deny on claude-code, cursor, codex and muse, 2/deny on grok and hermes, as their contracts say). Kept to the existing script; no new harness.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Trials now carry exit codes, outcomes and child counts; full-disk rows claim only observed errnos. Verified with a --smoke run.
<!-- SECTION:FINAL_SUMMARY:END -->
