---
id: APRV-542
title: >-
  a command word holding a slash is a listed program only when its real file is
  a system program
status: In Progress
assignee: []
created_date: '2026-11-29 12:09'
updated_date: '2026-11-29 16:17'
labels:
  - classifier
  - security
dependencies: []
references:
  - src/core/command-class.ts
  - src/cli/hook.ts
priority: high
ordinal: 409000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Finding L67600, lead ruling L67606 (reproduced by review-a on released 0.4.9 and main defb3f70). The classifier keyed every table on the command word's last path part, so a workspace script named like a listed program took that program's class: ./cat f and ./sort f were read.shell (allowed) while ./foo f was refused hook-unclassified. Every list was open the same way: writers (./rm, ./cp), vcs (./git), package tools (./npm, ./npx), the network reader (./curl), harnesses (./codex), node_modules/.bin tools. An agent can write a file named cat and run it with no ask. Built on branch data/reader-name-real-path (lane:claude-data@edge), cut from main defb3f70.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Any other slash command word answers exactly as the plain workspace script ./foo f does, never lighter; a name main refuses as opaque keeps main's refusal
- [ ] #2 The system directory set is one constant; the decision is one helper in the classifier, so a further kind of command word is one edit
- [ ] #3 Tests through the built hook for review-a's lines, every list matched by basename, the attack list and main's unchanged answers; hermetic unit tests for the resolver with injected directories
- [ ] #4 Real-line count on corpus721, main against head: transitions by shape, none lighter
- [ ] #5 Every relative slash command word is a script: no cd is followed and no workspace link is trusted (both security reviews: a swap earlier on the same line, and a cd the shell may not make)
- [ ] #6 Missing paths, directories and expansions fail closed (a script)
- [ ] #7 A command word holding a slash takes a listed program's class only when it is absolute, a plain literal in normal form, directly in a system program directory (main's SYSTEM_BIN_DIRS and /opt/homebrew/bin), and its real path is a regular file of the same name (or a listed alias) directly in a system bin or in a Homebrew Cellar <formula>/<version>/bin; neither spelling nor real path in HOME, the workspace, the gate root, the write, scratch or temp roots
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented on data/reader-name-real-path (lane:claude-data@edge), cut from main defb3f70. Ideas reused, after a read of its diff, from build-2's unreviewed draft build-2/slash-command-word (a9c22733): the programAt hook point in the classifier and the opaque-name fallback. The branch is not built on it.

One decision site: commandWordProgram in src/core/command-class.ts answers named or script for the segment's command word. Every RELATIVE word holding a slash is a script; an ABSOLUTE exact word is named only when the hook's systemProgramAt (src/cli/hook.ts) finds it a system program. A script's name for the tables is its spelled path, which no table holds, so it answers as ./foo does. A name main refuses as opaque (env, xargs, time, nohup, sudo, the shells, python3 -c) keeps that refusal. The pure classifier (no programAt) is unchanged.

systemProgramAt (src/cli/hook.ts) names an absolute word only when (1) it is a plain literal already in normal form (word === path.resolve(word): no `.` or `..` part, no repeated or trailing slash); (2) its directory is exactly one of SYSTEM_PROGRAM_DIRS (main's SYSTEM_BIN_DIRS /bin /sbin /usr/bin /usr/sbin /usr/local/bin, and /opt/homebrew/bin); (3) realpath(3) of it is a regular file of the same name directly in a system bin directory (by real path) or at <Cellar>/<formula>/<version>/bin/ under SYSTEM_PROGRAM_CELLARS (/opt/homebrew/Cellar, /usr/local/Cellar), or of a name SYSTEM_PROGRAM_ALIASES allows (one row: python3 to python3.N, in /usr/bin or in Homebrew's python@3.N framework bin); (4) neither the spelling nor the real path lies in HOME, the shell's starting directories, their write and scratch roots, the gate root, the declared write roots or the temp folder. Missing paths, directories and expansions fail closed. Links into /opt/homebrew/lib/node_modules (Homebrew's npm, npx, backlog) and corepack's pnpm and yarn are scripts when spelled by absolute path.

Four security reviews of earlier cuts closed the rule. (1) Time of check against time of use: a workspace link to /bin/cat was read as cat, and an earlier segment of the same line could swap it for a script (ln -sf ../foo c && ./c f) with each write allowed on its own. (2) The shell's place: relative words were resolved from the hook's cwd moved by the line's literal cd's, while a cd in a subshell, in the background, behind ||, through CDPATH, or a failing one leaves the shell elsewhere ((cd /bin); ./cat f was allowed). (3) A system link named like a reader could lead to any file under a trusted root, and the line was judged as the spelled name. (4) A `..` after a linked directory: the lexically normalised parent was a system directory while the kernel walked through the link. Now no relative word is resolved, no place the line can write to can be part of a system program's spelling or real path, the real file must carry the spelled name in a fixed shape, and the spelling must already be normal. A write into a system directory is itself gated on main (cp foo /opt/homebrew/bin/rg asks).

Basename sites swept (main line numbers): command-class.ts 14981 changed (the tables' one name). Left as they are, since each only adds a class or a refusal, or follows a cd on a line the segment's own refusal already denies: command-class.ts 5696 (nextShellDir), 6685 (printerCommand), 9444 (wrappedProgram, credential writes), 10313 (lineMaySetDotglob), 14754 (git/gh dollar-quote refusal), 14841 (credential beside a protected redirect); hook.ts 3303, 4593, 4665, 5670, 5781, 6017, 6276, 6822, 11245, 11719.

Not covered: a PATH assignment in front of a bare name. PATH=.:$PATH cat f and PATH=. cat f are allowed on main and here; export PATH=.:$PATH; cat f is refused on both.

node_modules/.bin (the lead's ruling and bar, a separate commit): a RELATIVE command word spelled [./]<dirs>/node_modules/.bin/<name>, with no `..` and no empty part, is a package's tool (PACKAGE_TOOL_DIRS and isPackageToolSpelling in src/core/command-class.ts). A name the workspace-tool row holds (npx tsx ts-node tsc oxlint eslint prettier vitest jest backlog make) answers as main answers it, line for line. Any other listed name answers as npx <name> does on main (packageToolOutcome, one place), with the class the bare name gives on main beside the runner's and a refusal from either standing, so it is never lighter than npx <name> and never lighter than main: node_modules/.bin/cat f is files.write.workspace with read.shell beside it, node_modules/.bin/git push origin main keeps vcs.push.main, node_modules/.bin/env cat f stays opaque, an unlisted name stays refused. The form is read from the spelling alone, with no directory and no disk: the word names what a package runner would run from where the shell stands, workspace code wherever that is, so a cd the hook cannot follow, a swap earlier on the line, a missing file or a link out of node_modules gives the same answer the runner or bare form gives on the same line (tested with both security reviews' shapes). Behind a variable or a tilde, spelled absolute, or holding `..`, it is a script. A venv's bin is not on the list: main refuses python -m and every venv runner as unclassified.

Security review of 9f693619, findings 5 and 6 (one commit on top). 5: a relative command word must be exact before the node_modules/.bin form is read, and no part may hold a glob, brace or zsh pattern character (* ? [ ] { } ^ #); such a word is a script. Absolute words were already never looked up when they hold a pattern (/bin/c[a]t is a script on main and here; /bin/[ is no pattern and keeps its answer). 6: packageToolOutcome merged the runner answer with the bare name class but dropped the bare answer exec.code binding; under exec.code.custody: attested, node_modules/.bin/node -e and kin were allowed where main refused. Now an answer of the exec.code row or class, a program binding, or a sandbox marker the two answers do not share makes the word the script it is (a refusal), never a merge; patternAlso and parentAlso now ride beside as classes too.

Sandbox wrapper (lead ruling on #731): sandboxWrapper read approval, sandbox-exec and node by their last path part, so a workspace ./approval sandbox -- npm test, or node_modules/.bin/approval sandbox -- ..., met APPROVAL_HOOK_REQUIRE_SANDBOX=1 and ran the workspace file with the inner command class. Now the wrapper word goes through commandWordProgram: it is the wrapper only when named (a bare name or an absolute system program); any other slash word is the script it is, refused with or without the variable. The pure classifier and gitPushSegmentClass read the word as main does. Open: the node form trusts its script argument (cli.js in the cwd, or any .../dist/src/cli/main.js), on main and here.

Linux (CI run 46273854431, ubuntu-26.04, 5 failures): Ubuntu 26.04 ships uutils, so /usr/bin/cat, sort, ls, [, printf lead to /usr/lib/cargo/bin/coreutils/<name>, outside every system bin; rule 3 refused them and /bin/cat, /usr/bin/sort, /usr/bin/printf answered as scripts. Rule 3 now also accepts a word spelled directly in /bin, /sbin, /usr/bin or /usr/sbin whose real file and every directory above it are owned by root and writable by no group or other user (uutils, alternatives, dash, busybox); the spelled name answers, as on main. /usr/local/bin and /opt/homebrew/bin are not root directories here. Reproduced and verified in an ubuntu:26.04 container as uid 1001.

Homebrew keg links (lead ANSWER L67655 (b), folded into the Linux commit): a word spelled exactly /opt/homebrew/opt/<formula>/bin/<name> (or /usr/local/opt/...) takes the same real-file test as /opt/homebrew/bin: a same-name file (or the alias row) in a Cellar <formula>/<version>/bin. On this Mac opt/node/bin/node is named; opt/node/bin/npm and npx lead into lib/node_modules and stay scripts.

Finding 7 (review of 1684cdbb, MEDIUM): the root-held test checked only the end of the link chain. Now rootHeldChain walks the spelling from / component by component as the kernel does: every directory entered, every link followed and the final regular file must be owned by uid 0 and (links aside) writable by no group or other user, and none may be an excluded root; the walk must land on the same real path. Applies only to words spelled directly in /bin, /sbin, /usr/bin, /usr/sbin. On this Mac the only listed name that moves is /usr/bin/tar (a link to bsdtar), back to main answer.
<!-- SECTION:NOTES:END -->
