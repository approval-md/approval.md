---
id: APRV-549
title: >-
  approval refusals unlock: serialize unlockers so a second one cannot remove a
  live writer lock
status: Done
assignee: []
created_date: '2026-12-05 06:10'
updated_date: '2026-12-05 06:11'
labels:
  - refusals
dependencies:
  - APRV-546
priority: high
ordinal: 417000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two concurrent unlockers could both read the same stale refusals lock; the first unlinks it, a hook child takes the freed path, and the second (whose re-read came before the first unlink) unlinks the live child lock. Unlockers now hold a second file beside the lock, <lock>.unlock, created wx, tried once, never waited on or reclaimed, around the whole read, judge, re-read and unlink.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 With A paused after its re-read, a second unlocker is refused by the unlock file and a writer takes nothing while the stale lock stands
- [x] #2 The regression test fails against the previous function (the live writer lock is unlinked) and passes now
- [x] #3 A held unlock file refuses, removes nothing and is not reclaimed
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a test seam after the re-read; write the interleaving test (A paused after its re-read, B runs, a writer tries the lock) and show it red against the current function. 2. Wrap the unlock in <lock>.unlock (createLockFile wx, releaseLockFile in finally); a held unlock file is refused with a plain message. 3. Check the claim that nothing else can change the lock path in the window against the writer code.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Checked against the writer code before relying on it: appendRefusal (src/core/refusals-log.ts) only creates the lock with wx (createLockFile), which fails while any lockfile exists, and only removes the lock it created (releaseLockFile compares its own inode and bytes, src/core/log-lock.ts:652-658); it never reclaims. No other code in src/ or scripts/ touches refusals.jsonl.lock (grep of refusalsLockPathFor and unlockRefusals). So with unlockers serialized, the only actor left that can change the lock path between the re-read and the unlink is a person removing it by hand. Red before the fix: "the live writer lock was unlinked by the paused unlocker". The unlock options gained a test-only afterReread seam; judge moved into the same options object (the CLI and the script pass neither). The dead-holder unlock test judges the holder with the ledger lock judgment, which off Linux reads the boot time from os.uptime (src/core/log-lock.ts:364-370; an EPERM there leaves boot undefined).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Unlockers are serialized by <lock>.unlock. Verified with tests/refusals-verify.test.ts (the interleaving test was red on the old function and is green now).
<!-- SECTION:FINAL_SUMMARY:END -->
