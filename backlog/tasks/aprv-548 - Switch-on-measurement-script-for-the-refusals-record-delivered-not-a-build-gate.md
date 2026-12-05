---
id: APRV-548
title: >-
  Switch-on measurement script for the refusals record (delivered, not a build
  gate)
status: Done
assignee: []
created_date: '2026-12-05 04:37'
updated_date: '2026-12-05 05:19'
labels:
  - refusals
  - measurement
dependencies:
  - APRV-545
priority: low
ordinal: 416000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Before the default flips or any resident box is switched on, the switch-on list needs numbers: the ledger still appends with the sibling file at its cap; the hook still denies on a full disk; a refusal flood measured with separate processes, restarts, concurrency and session rotation (child count, memory, CPU at stated refusal rates, the latency of a concurrent allow per adapter, with 100 children running); how often a child dies holding the sibling lock in the flood run and whether the operator unlock is enough; the bound on one record size and what happens when the cap record append fails. This task delivers the script that measures them. Its numbers are the gate on the switch, not on this build.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 scripts/refusals-switch-on.mjs runs against temporary homes only, never a live home or log, and prints each item of the switch-on list with its measured number or its observed outcome
- [x] #2 The script is documented, runs with a short smoke setting, and is not part of npm test
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. scripts/refusals-switch-on.mjs against temporary homes only: (1) the ledger appends with the sibling at its cap, full disk per harness with an operator-supplied --full-disk-dir; (2) a flood from separate processes with rotating sessions, peak children, memory, CPU, records against refusals and a concurrent allow; (3) allow per harness with 100 stalled children; (4) the lock left by the flood and the unlock; (5) the largest record and a failing cap-record append; (6) added deny time per harness. --smoke and --json.
2. Run it in --smoke; it is not part of npm test.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Smoke run (this machine, 20 refusals at 20/s, 10 stalled children): every refusal recorded, chain clean, no lock left; each refusal child is about 75 to 100 MB resident while alive (10 stalled children held about 1 GB), which is the number that matters most for the flood item; allow latency with 10 children was within noise of an allow alone; the largest possible refusal record is 7,851 bytes (32 hashed segments, 8 hashed classes, a 1,024-character task), which bounds the cap overshoot at about 7.9 KB plus the cap record; a cap record whose fsync fails reports written-durability-unknown and the next writer then finds the cap record last and writes nothing. The full-disk item needs an operator-prepared nearly full volume and was not measured here. The full run (600 refusals, 100 children, a real 64 MiB file) was not run in this lane: its numbers are the gate on the switch, for the lead to rule on.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Measurement script delivered and smoke-run; it is not a build gate.
<!-- SECTION:FINAL_SUMMARY:END -->
