---
id: APRV-553
title: >-
  The refusal record names the policy that decided the refusal, from the hook
  own read
status: Done
assignee: []
created_date: '2026-12-05 06:47'
updated_date: '2026-12-05 06:48'
labels:
  - refusals
dependencies:
  - APRV-545
priority: high
ordinal: 421000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
policy_sha256 on audit.call_refused was the digest of the child second read of the policy, so a policy edited between the hook decision and the child read was named in place of the one that decided. loadPolicy now also returns bytesSha256, the SHA-256 of the exact bytes it read (the gate rule), the hook puts it on the refusal note at both load sites, the hand-off carries it in the payload, and the child no longer overwrites it: its read checks the switch only.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 loadPolicy successful result carries bytesSha256 equal to policyBytesHash of the bytes read; nothing else in the result changes and a failed load carries none
- [x] #2 Both hook load sites put the digest on the note and the hand-off carries it
- [x] #3 The child never writes the digest of its own read; a policy edited between the reads leaves the first digest in the record
- [x] #4 The record digest equals the attestation digest for the same file on the closed and window paths
- [x] #5 SPEC amendment, docs and schema description say the field names the deciding policy
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. policy-load: read the file once as bytes, decode as before, add bytesSha256 to a successful loadPolicy result only. 2. hook: note.policySha256 at the closed-path load and the window-path load. 3. hand-off: pass it to refusalPayload. 4. child: drop the overwrite. 5. Tests: edit between the reads, child writes what it was handed, digest equals the attestation digest on both paths, loadPolicy digest unit tests. 6. SPEC amendment, operator doc and schema description.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Digest computed once per successful loadPolicy for every caller, switch on or off: the switch is only known after the parse and the bytes are gone by then at the two hook sites, so gating the hash on the switch would mean carrying the bytes out of the loader; one SHA-256 over a policy file is microseconds. Nothing serializes a load result, and the off tests and baseline stay green. Computed in policy-load with createHash over the bytes (the policyBytesHash rule) rather than importing core/attest, to keep policy-load free of attest and its imports; a test pins equality with policyBytesHash and policyFileHash, including for a file with a byte that is not UTF-8, where the old child digest over decoded text differed from the gate. The two new hook tests were run against the old child stamping and both went red.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
policy_sha256 is now the digest of the bytes the hook decided under, carried from loadPolicy through the hand-off; the child reads only to check the switch. Verified with tests/cli-hook-refusals.test.ts and tests/policy-load-digest.test.ts.
<!-- SECTION:FINAL_SUMMARY:END -->
