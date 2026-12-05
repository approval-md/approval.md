---
id: APRV-545
title: >-
  Hook hand-off after each recorded deny: detached child, per-call-kind keyed
  fingerprint, switch read from the policy
status: Done
assignee: []
created_date: '2026-12-05 04:37'
updated_date: '2026-12-05 05:19'
labels:
  - refusals
  - hook
dependencies:
  - APRV-544
priority: high
ordinal: 413000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
After the hook prints a deny whose code is in the recorded set, and only when the loaded policy sets audit.record_refusals: true, it starts one detached child (own process group, stdio detached, unrefd, not awaited), passes the record fields on stdin and exits. The deny decision, text and exit code are fixed and printed first; nothing after can change them and no refusal text changes. The child re-reads the policy switch, hashes the policy bytes it read and appends through the sibling writer. The fingerprint is HMAC-SHA-256 keyed by APPROVAL_REFUSAL_HASH_KEY (launch environment only, 64 hex; absent gives nulls; present and invalid is treated as absent with one stderr line) over a label, the call kind and the JCS bytes of the value the hook binds for that call. With the switch off nothing is spawned and the hook output, exit codes and ledger are exactly as before.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Switch OFF (absent or false): no child is spawned, no sibling file or lock is created, and the hook stdout bytes and exit codes are identical to the same call before this change; every existing suite passes unchanged
- [x] #2 Switch ON with a recorded code: exactly one record in the sibling file with the designed fields and no command text, cwd or path; the deny stdout and exit code are identical with the switch on and off; the ledger bytes, head and lock file are identical before and after
- [x] #3 An unrecorded code with the switch on creates no sibling file
- [x] #4 Per adapter, through the real CLI exit path, the hook exits promptly with the child stalled in its fsync for seconds, and with the sibling lock held
- [x] #5 Fingerprints: per call kind, different calls differ and the same call repeats; no key and an invalid key give nulls; two keys (homes) differ; a call whose bound value the hook does not hold gives null
- [x] #6 The value fingerprinted per call kind is listed with file and line in the implementation notes
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Hook: a RefusalNote filled in place by decideHarnessSteps (switch, policy path, log path after the load; call kind, bound value, segments, classes after the description; task once minted) and by runBypass; ToolDescription gains callKind on gated results and a bound value on classifier denies.
2. runHarnessHook renders the verdict, THEN calls handOffRefusal for a printed deny; the window path wraps its deny the same way.
3. src/cli/refusal-handoff.ts: returns at once unless the switch is on and the code is recorded; computes the fingerprint from the value the hook holds; spawns process.execPath on the child script detached, stdio ignore but stdin, writes one JSON line, unrefs.
4. src/cli/refusal-child.ts: reads the message, re-reads the policy bytes, checks the switch, stamps policy_sha256, appends once.
5. src/core/refusal-fingerprint.ts: key from the launch environment, key id, HMAC over label, call kind and JCS of the bound value.
6. tests/cli-hook-refusals.test.ts through the real CLI on every harness.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Values fingerprinted per call kind (the value the hook binds, what it hands to payloadHash at src/core/payload.ts:81), at this commit's src/cli/hook.ts lines:
- shell: {command, cwd} (Codex: its binding) at hook.ts:11814; recorded from the gated description, or from a classifier deny's bound value (hook.ts:11886) and the abstain denies (hook.ts:11907, 12038).
- exec_code: the exec.code binding (program hash and length, never its text): hook.ts:12045 (shell program), hook.ts:11716 (Hermes execute_code).
- patch: Codex apply_patch codexBinding payload at hook.ts:11758; the app-server change map's payload from describeCodexFileChanges (hook.ts:8954).
- native_tool: {tool, input} for rule-table and policy-mapped tools (hook.ts:12071, 12109); the credential-read and read-scope payloads (hook.ts:12128, 12143); the file tool gate's payload (hook.ts:12156).
- No bound value (a description that refused before binding anything): fingerprint null.
Decisions: the HMAC is computed in the hook from the value it already holds (CPU only, no I/O), so the child receives no command bytes; the key is read from the launch environment only (invariant 7), and approval env lists APPROVAL_REFUSAL_HASH_KEY when the switch is on. An invalid key prints one stderr line from the hook; stdout and exit code are unchanged. The child re-reads the policy file the hook loaded, checks the switch in those bytes and stamps policy_sha256 with their SHA-256 (a policy edited between the two reads is named by the child's bytes). The child is a script run with process.execPath, not a CLI verb, so the gate-self pass-through cannot reach it. APPROVAL_REFUSAL_CHILD_STALL_MS (read by the child only) pins the hook's exit time with the child stalled before its fsync. The open-window path records its recorded-code denies on the same terms. Codex abstain on a non-Claude harness prints a deny and is recorded; Claude Code's abstain prints nothing and is not.
Measured (scripts/refusals-switch-on.mjs --smoke, this machine): added hook time for a recorded deny, switch on against off, median of 3: claude-code 5-7 ms, cursor -2 to 7 ms, codex -6 to 3 ms, grok 19 ms, muse -1 ms, hermes 5 ms; noise is of the same order.
Invariants touched: 1 and 8 (the deny is printed first, nothing reads the record), 3 (no raw command in any record), 6 (no deny code or text changes), 7 (key from the launch environment only).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The hook hands a recorded deny to a detached child after printing it, switch off spawns nothing. Verified with tests/cli-hook-refusals.test.ts on all six harnesses (byte-identical deny on/off, no sibling when off, stalled-child exit time, fingerprints) and the full suite.
<!-- SECTION:FINAL_SUMMARY:END -->
