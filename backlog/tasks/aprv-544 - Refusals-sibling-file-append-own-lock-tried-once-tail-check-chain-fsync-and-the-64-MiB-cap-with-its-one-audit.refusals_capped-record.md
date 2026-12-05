---
id: APRV-544
title: >-
  Refusals sibling file append: own lock tried once, tail check, chain, fsync,
  and the 64 MiB cap with its one audit.refusals_capped record
status: Done
assignee: []
created_date: '2026-12-05 04:37'
updated_date: '2026-12-05 05:18'
labels:
  - refusals
dependencies:
  - APRV-543
priority: high
ordinal: 412000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The writer of log/refusals.jsonl, separate from the ledger append in core/log.ts. It shares no lock and no head with events.jsonl, so a refusal record can never take the ledger lock or move its head. It needs the home log/ directory to exist and creates nothing above it. The lock is <file>.lock, tried once with no wait and no reclaim (a dead holder leaves a visible, harmless state an operator clears). A file whose tail does not verify is never appended to. The file holds at most 67,108,864 bytes plus at most one refusal record and the cap record: the first writer to find it at the cap appends one audit.refusals_capped record and later writers append nothing. Outcomes are named: not written, written and durable, written with durability unknown.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Append creates the file 0600 when absent and fsyncs it, and fsyncs the directory when it created the file; records chain from prev null at seq 1 and pass the refusal schema before any byte is written
- [x] #2 Lock held gives no record and no wait; a dead holder lock gives no record and no reclaim; ten writers at once write at most as many records as got the lock and the chain verifies
- [x] #3 A damaged tail (torn, not JSON, failing the schema, or a hash that does not re-derive) is not appended to
- [x] #4 Short write, file fsync failure and directory fsync failure each give the named outcome of the design
- [x] #5 Cap: a file one record under the cap takes one refusal; at the cap the next writer writes the cap record and nothing else; later writers write nothing; the size never passes the cap by more than those two records; twenty writers racing at the cap write exactly one cap record
- [x] #6 The ledger events.jsonl bytes, its head and its lock file are identical before and after any sibling append
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. src/core/refusals-log.ts: appendRefusal(path, entry, options): home must exist (never create directories), createLockFile once (EEXIST = lock-held, no wait, no reclaim), open O_RDWR|O_APPEND|O_CREAT (O_EXCL first, mode 0600), fstat size and read the tail from the end, check it (newline, JSON, refusal schema, hash re-derives), cap: at or over, if the last record is the cap record write nothing, else write the cap record; build the record chained on the tail, validate, one write through the shared write layer, fsync the file, fsync the directory when created; release the lock in finally.
2. Outcomes: not-written (named reasons), written, written-durability-unknown (short write, file fsync, directory fsync).
3. verifyRefusals in src/core/refusals-verify.ts for the tests that check the chain (the CLI half comes with APRV-546).
4. tests/refusals-log.test.ts: the design tests, ten and twenty real racing processes, a write layer that fails one step, ledger bytes and lock compared around every append.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
The lock is taken before the file is opened (the design lists open then lock); creating the file under the lock is the stricter order and changes no outcome. The tail check reads only the last record (complete line, JSON, schema, hash re-derives): a full-chain walk per refusal would read up to 64 MiB on every deny. A short write is reported written-durability-unknown (bytes reached the file; its tail is then torn and the next writer refuses it). The cap test uses an injectable capBytes option the production child never passes; the 67108864 constant is pinned separately and the switch-on script fills a real 64 MiB file. One compiled validator per append (prepareValidator) for the tail check and the write-boundary check. The ledger append in core/log.ts is untouched; the shared pieces are computeRecordHash, serializeRecord, createLockFile/releaseLockFile and the write-layer seam. Invariants touched: 5 does not apply (no decision-relevant check-then-append; the sibling is audit only), 8 untouched (no verdict waits on this writer).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Sibling writer with its own try-once lock, tail check, chain, fsync and the cap record. Verified with tests/refusals-log.test.ts (real racing processes for 10 and 20 writers, injected short write and fsync failures).
<!-- SECTION:FINAL_SUMMARY:END -->
