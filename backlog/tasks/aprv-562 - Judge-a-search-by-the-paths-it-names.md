---
id: APRV-562
title: Judge a search by the paths it names
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-22 20:04'
labels: []
dependencies: []
priority: high
type: bug
ordinal: 428000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A grep, rg, find, du or tree is judged by the directory it runs in even when its arguments name the files it reads, so in a Hermes home, where agents run their terminal, 'grep x notes.md' and '... | grep x' are account.credential. Judge a search whose argv proves its paths by those paths, and judge a recursive read by everything its directory reaches.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A grep, rg, find, du or tree whose argv proves the paths it reads is judged by them, not by the working directory
- [ ] #2 Every unproven argv keeps the answer it had: unknown, abbreviated, path-list, link-following and shell-expanded forms
- [ ] #3 Where a Hermes home is configured, a recursive read of a directory at or above it, or holding a credential file at any depth, is account.credential, by path and by working directory
- [ ] #4 Every command the tests allow is run for real beside marker files and prints none
- [ ] #5 npm test and lint pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. directoryReaches in src/cli/hook.ts for recursive readers, copiers, git and diff, and the read tools. 2. A pure allowlist argv reader (src/cli/search-argv.ts), asked by both credential passes. 3. A table of argv forms with real runs. 4. docs/hermes-hook.md and CHANGELOG.
<!-- SECTION:PLAN:END -->
