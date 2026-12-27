---
id: APRV-561
title: Link a site through a human terminal prompt
status: Done
assignee: []
created_date: '2026-12-20 20:16'
updated_date: '2026-12-27 21:17'
labels: []
dependencies: []
ordinal: 429000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Bind the existing checkpoint key to a site without exposing its code to the carrier.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A human-only offline link command signs the shared vector and refuses unsafe hosts, invalid codes, nonterminal input and agent actors.
- [x] #2 Test output and log privacy, hook isolation, signed grant terminal checks and document the draft protocol.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Use the setup prompter and existing key resolver, sign the four-field canonical message, append only public evidence and print the carrier fields. Register the verb as human-only. Require a terminal on CLI handle grant signing, retaining verified Telegram taps. Exercise the wire vector, CLI refusals and mutations.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Shared vector matched. Four pseudo-terminal runs confirmed origin presentation, hidden input, one public event and the carrier output. Tests caught five mutations covering terminal, actor, code privacy, HTTP and path checks. All three local test groups passed after rebuilding and rerunning the third group for two stale build checks. The final 55 signing and checkpoint tests, typecheck, lint and 1074 conformance cases passed.

Joined main at 0.4.12. The link prompt now needs the terminal for both input and output, and a site must be a well-formed DNS name or IP address that is not itself a link code. Documented how to undo a link. A local run against the ZZZ service covered link, a signed handle claim, revocation, rotation and relinking, and code expiry. The 71 covering test files and all 1074 conformance cases passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added offline human-only site linking, CLI terminal checks for signed handle changes and draft setup instructions. Authenticated Telegram approvals still work.
<!-- SECTION:FINAL_SUMMARY:END -->
