---
id: APRV-546
title: >-
  Verify reports the refusals chain as a second, separate result; operator
  commands to verify it alone and to clear a dead child lock
status: Done
assignee: []
created_date: '2026-12-05 04:37'
updated_date: '2026-12-05 05:19'
labels:
  - refusals
  - cli
dependencies:
  - APRV-544
priority: medium
ordinal: 414000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
approval log verify checks the ledger exactly as today and, when log/refusals.jsonl exists, checks it too and reports a second result beside the first. A broken refusals chain never changes the ledger result or the exit code. A flag verifies the sibling file alone. approval refusals unlock clears a sibling lock a dead child left, after checking the holder is gone, and appends nothing. The docs give the archive steps (stop, move, start: the next record starts a new chain with prev null).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 log verify text and JSON report the refusals result separately when the file exists, and are byte-for-byte as before when it does not
- [x] #2 A broken sibling chain leaves the ledger result and exit code unchanged; a deleted tail still verifies (the limit, pinned as a test)
- [x] #3 log verify --refusals verifies the sibling file alone, with its own exit code
- [x] #4 approval refusals unlock removes a lock whose holder is gone, refuses a live or unattributed holder, appends nothing, and is classified human-only like log unlock
- [x] #5 An older runtime reading a home with a sibling file: the ledger verify and the hook behave as before (pinned)
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. approval log verify: verifyRefusals on the sibling beside --log; JSON gains a refusals field, text gains a line after the ledger output; the ledger verdict and exit code computed exactly as before; --refusals verifies the sibling alone with its own exit code and the ledger JSON shape.
2. approval refusals unlock: judgeHolder as the ledger lock does; remove only the judged bytes; refuse live or unattributed; append nothing; human identity required; classified policy.core; registered human-only.
3. Help, cli-reference and the operator doc; tests/refusals-verify.test.ts.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The design names the operator command approval refusals unlock; built as a new top-level verb with that name (registry entry human_only, classified policy.core with rule approval-refusals-unlock, help and cli-reference section). --refusals is a log verify flag, left out of the registry flag list as --anchor and --checkpoints are, so approval serve publishes nothing new; the registry output schema gains an optional refusals field. The chain walk compiles the schema once. Older-runtime test: the core verify and the in-process hook answer identically with a garbage sibling file and lock present, which pins that the ledger paths (the code an older runtime runs) never read the sibling. Running log verify on a full 64 MiB sibling walks about 100,000 records; noted for the switch-on list. Invariants touched: 1 (no enforcement path reads the sibling), 9 (the unlock is human-only).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Verify reports the sibling chain separately, --refusals checks it alone, approval refusals unlock clears a dead child lock. Verified with tests/refusals-verify.test.ts and the registry, help and docs pin tests.
<!-- SECTION:FINAL_SUMMARY:END -->
