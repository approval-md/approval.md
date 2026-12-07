# The Claude Code hook — `approval hook claude-code` (APRV-82)

`approval run` gates the commands an agent hands to the runtime. It cannot gate
the ones the agent's harness runs directly, and those are most of them: `git
push`, `gh pr create`, `npm install`, `curl`. Until this verb, enforcement of
`vcs.push.*`, `deps.add`, `network.call` and `release.publish` in this repository
was prose in CLAUDE.md plus an agent's willingness to read it, which is the
AGENTS.md failure SPEC.md §2 exists to criticize.

`approval hook claude-code` is a [Claude Code PreToolUse
hook](https://code.claude.com/docs/en/hooks). Claude Code runs it before a tool
call, hands it the event as JSON on stdin, and reads a decision back on stdout.
The hook classifies the command, resolves the class against `APPROVAL.md`, and
answers:

| resolved autonomy | answer | what reaches the log |
|---|---|---|
| `autonomous` | allow | `execution.started` |
| `supervised` | allow | `task.registered`, `execution.started` |
| `manual` | wait for a human, then allow or deny | `task.registered`, `approval.requested`, the decision, `execution.started` on an allow |
| unclassifiable | deny | nothing |
| no built-in rule, under `defaults.unclassified_command: abstain` | no verdict (empty stdout, exit 0; its PostToolUse report is silent too): Claude Code's own permission flow decides | nothing |

The abstain row is fail-closed: a no-rule segment stands in only when every
other segment is a read, no segment changes directory (`cd`, `pushd`, `popd`,
zsh's `chdir`, behind any word; a `bash -c`/`sh -c`/`zsh -c` script after an
outer directory change included), no word looks like a path or carries `$`,
`=` or `:`, no word names a protected file or a credential (in any letter
case), and no LATER word of the segment, read as a command, is one a built-in
rule covers. That last check makes `command`, `builtin` and every runner
transparent: `command npm publish`, `uv run npm publish`, `caffeinate -i npm
publish` and `su x -c 'npm publish'` (a quoted word is read as the script a
runner may hand to a shell, and must be one plain segment that passes the
same guard) keep today's deny. Because APFS folds case and Unicode (`NPM
publish` runs npm), the command word and every later word must be lower-case
ASCII (`[a-z0-9_.+/-]`): anything else keeps the deny. A binary the rule
table knows, with a subcommand no row lists (`npm pub`, a git or gh alias),
is a miss on a known program and keeps the deny; so does a command word
that names an agent harness or an alias of one (`claude-b1`, `claude-edge`,
`codex-x`: `^(claude|codex|hermes|cursor|muse|grok)([-_].*)?$`, as written or
read in a tail), and under a tripped loop floor no command abstains. So does an unknown CLI whose
subcommand is also a command (`railway whoami`: `whoami` is `read.shell`).
Anything else is today's deny. A push, a mutating `git remote` and a write
into `.git` are never reads, so a line holding one keeps the deny, and a
no-rule stand-in before a push makes that push unreadable (APRV-518, "What the
checkout says about a push" below). Known limits: a bare word can name a symlink in
a neutral cwd; and an unknown command name may be an alias, a shell function or
a directory under zsh `AUTO_CD` / bash `autocd` that changes directory, which
no text classifier can see; an alias can also run any command, a classified
one or a harness launch, under a name outside that pattern (`alias cb='claude
-p'`).

No approval lifecycle exists off the manual path (amended SPEC.md §6.3): the
`autonomous` and `supervised` rows request nothing, ask nobody, and record no
decision. What they do record, since APRV-141, is the execution itself, marked
`execution: "harness"` because this runtime hands over permission and never sees
an exit status. That record is the one budgets charge and the one the
retrospective audit sampler draws from, so without it the path carrying most of
an agent's traffic was unbudgeted and unsampled. It binds the `payload_hash` of
the bytes about to run (APRV-146), so it says WHAT ran and not merely that
something did, and the only thing that ever closes it is the outcome the
post-execution registration below reports (APRV-145).

Before any of those rows allows, the hook establishes two facts from the
verified log (APRV-139): a human has attested the live policy bytes, and the
task is not loop-escalated. Either failing, or the log being unreachable at all,
is a deny.

The decision arrives through whatever channel the policy names. In this
repository that is Telegram: the command sits at the gate, the phone buzzes, a
tap grants it, and the hook returns allow to the harness that was blocked on it.

## Installing it

The hook lives in `.claude/settings.json`. **A human commits this file.** It is
`policy.core` in the taxonomy and in this repository's own policy: a file that
configures the gate is part of the gate, and an agent that could write its own
hook entry could write itself out of it. The hook classifies edits to it as
`policy.core` for the same reason.

**After editing it, attest it (APRV-272).** Because the class is human-only the
gate mints nothing for the change (no request, no grant), so the CI-side guard
below has only one kind of evidence it can accept for this file, and it is this:

```
approval policy attest --organ .claude/settings.json --as human:<id>
```

That appends one `gate.organ.attested` record carrying the path and the SHA-256
of the bytes you just committed, and the guard passes the file when the blob at
head hashes to a digest attested for that same path. The record is invisible to
the gate itself: it makes no policy operative and changes no verdict. Skip it
and the pull request carrying your edit fails `no-evidence`, with the command
above in the failure text. `approval doctor`'s `gate-organs` row says, before
you open the pull request, which harness files are in that state.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "approval hook claude-code --dir <primary checkout> --as agent:claude-code --timeout 9m",
            "timeout": 600
          }
        ]
      }
    ]
  }
}
```

**Register the same command for the post-execution event too (APRV-145).**
Without it the gate answers every tool call and learns the outcome of none, so
the loop escalation of SPEC.md §10.2 holds at zero however wedged a session is,
and `approval doctor`'s `harness-hook-outcomes` check fails to say so:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "approval hook claude-code --dir <primary checkout> --as agent:claude-code"
          }
        ]
      }
    ],
    "PostToolUseFailure": [
      {
        "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [
          {
            "type": "command",
            "command": "approval hook claude-code --dir <primary checkout> --as agent:claude-code"
          }
        ]
      }
    ]
  }
}
```

One binary, two events, dispatched on `hook_event_name`. The post-execution run
answers no permission question — it cannot, the tool has already run — so it
prints an empty stdout and one machine-readable JSON line on stderr.
`--timeout` and `--interval` are meaningless on it; it never waits for anybody.

**Its exit code says whether anybody should read that line (APRV-303).** Claude
Code discards a hook's stderr when the hook exits 0, and shows a post-execution
hook's stderr when it exits 2. So the counterpart exits 0 for `post-tool-reported`,
the one code that means the counterpart landed, and exits 2 for every other code,
every one of which means a tool call's outcome went unrecorded. Neither exit is a
verdict and neither blocks anything; 2 here is the harness protocol's "show this",
not the CLI's usage error.

What it carries, and what it does with it. The event names `session_id` and
`tool_use_id`, which are the two segments the pre-execution run put in the task
id, so the task and the action keys are read back out of the VERIFIED log rather
than out of the report.

**THE EVENT NAME IS THE OUTCOME.** `PostToolUse` runs immediately after a tool
completes successfully; `PostToolUseFailure` runs when a tool that started
executing fails, and carries `error` plus an optional `is_interrupt` with no
`tool_response` at all. Claude Code fires exactly one of the two, and neither
when a permission decision stopped the call before it ran (that is
`PermissionDenied`). So `PostToolUse` is a completion and `PostToolUseFailure` is
a failure, read off the harness's own choice of code path.

`tool_response` is the TOOL'S OWN structured output object, verbatim, and it is
read only to move an answer AWAY from "completed" (SPEC.md §11.1 invariant 4):

| what is read | reading |
|---|---|
| `interrupted: true`, or `is_interrupt: true` | UNREADABLE, append nothing. A call somebody stopped neither completed nor failed on its own terms. |
| `type: "error"`, or a non-empty `error` string | a failure, whatever the event name said. |
| anything else, on `PostToolUse` | a completion. |

APRV-303 replaced an earlier reading that asked `tool_response.type` to be
`text`, `base64` or `error`. That is the shape of an API content block and no
gated tool sends it: `BashOutput` carries `stdout`/`stderr`/`interrupted` and no
`type`, `FileEditOutput` carries `filePath`/`oldString`/`newString` and no
`type`, and `FileWriteOutput`'s `type` is `create` or `update`. Every successful
tool call was therefore reported unreadable and appended nothing, while every
failure landed, so the §10.2 streak only ever counted up. On this project's own
log that came to 22062 starts, 10 reports, and not one completion from the
Claude Code adapter.

An unreadable outcome APPENDS NOTHING and says why on stderr at exit 2. A
failure nobody observed would trip an escalation on noise; a completion nobody
observed would clear one on nothing. None of the text inside `tool_response`
reaches the log, ever (SPEC.md §11.1 invariant 3 has no exception for
diagnostics): the fields above are inspected for shape and for kind, never
carried.

A few things about those numbers and paths:

- `--dir <primary checkout>` points policy discovery AND the log at the primary
  checkout, whose committed log the daemon writes: the log path is
  `<dir>/.approval/log/events.jsonl`, never relative to the session's working
  directory. `--policy` and `--log` override either half; with neither `--dir`
  nor `--log`, the hook asks git for the primary checkout
  (`git rev-parse --git-common-dir`, whose parent is the primary root) and uses
  its policy and its log, so a session inside a linked worktree still writes to
  the one log. A plain checkout resolves to itself, and outside a repository (or
  without git) the hook falls back to its working directory.
- **The hook never creates a log.** If the resolved log is not there, it denies
  with `hook-log-unreachable` naming the path it looked for, rather than
  scaffolding a second chain that forks from the real one's tail — hash chains
  do not survive a merge. Run `approval init` and `approval policy attest` in
  the primary checkout first.
- `timeout` is Claude Code's cap on the hook process, in seconds. `--timeout` is
  how long the hook waits for a human, in the SPEC.md §5.2 duration grammar. Keep
  `--timeout` comfortably below `timeout`, so a wait that runs out produces a
  `hook-timeout` deny with an explanation rather than a killed process.
- The default `--timeout` is 55s, which suits Claude Code's default 60s hook
  timeout. Raise both together if you want a human to have minutes rather than a
  minute.
- `--harness-cap <duration>` tells the hook what `timeout` you wrote, and it is
  the one flag that changes how long the QUESTION lives rather than how long
  this process waits. See the next section.

Install the CLI on `PATH` (`npm link`, or an absolute path in the `command`).
**A hook whose binary cannot be launched is a non-blocking error in Claude Code,
which means the tool call proceeds.** An uninstalled CLI is therefore an open
gate, and `approval doctor` will not know to look for it.

### The hook's own deadline: `hook-deadline`

A killed hook is a call that proceeds, so the hook must never be the thing the
harness kills. Two rules keep it inside the harness's timeout whatever the
tool call holds:

- **Reading the call has a deadline of its own: 15s**, or the harness ceiling
  less two seconds where one is stated or assumed and that is shorter (8s
  under `--harness-cap 10s`; under a ceiling too short to spare two seconds, a
  quarter of it: 500ms under 2s). A call the hook cannot classify and land on the
  disk in that time is refused `hook-deadline`, with nothing registered or
  requested. Reading an ordinary call takes milliseconds; a megabyte of
  command takes a second or two. The environment variable
  `APPROVAL_HOOK_DESCRIBE_DEADLINE_MS` can shorten the deadline and can never
  lengthen it.
- **An entry whose `timeout` is under about 17s must say so.** The hook does
  not see the `timeout` you wrote. Without `--harness-cap` the deadline is the
  full 15s, and a harness that stops listening sooner has let the call through
  before the hook refuses it. `--harness-cap <that timeout>` puts the deadline
  inside it. (A stated cap at or under 60s still leaves no window for a human,
  so a call that needs one is refused `hook-harness-cap-too-short`; a call that
  needs none is answered as usual.)
- **A slow read shortens the wait.** `--timeout` sits a little under the
  harness's own timeout, and the harness's timer started before the read did.
  A read that takes more than one second shortens the wait for a decision by
  the rest, down to none; the hook says so on stderr. The question stays open
  for the retry grace as after any wait that ran out. An ordinary read takes
  milliseconds and changes nothing.

The deadline interrupts the hook's own JavaScript. It does not interrupt a
blocking system call. A read that is stopped is stopped part way, so a process
that answers many calls on one thread (the Codex bridge) refuses every later
call `hook-deadline` too, and says so, until it is started again. A hook the
harness runs once per call starts fresh each time, and `approval serve`
retires the thread that was stopped.

### The effective window: `--harness-cap`, and the 60s margin (APRV-423)

Claude Code kills the hook process at the `timeout` in `.claude/settings.json`,
and a killed hook is a non-blocking error, so the tool call proceeds. Before
this flag the request that hook had opened stayed pending afterwards, and a tap
that arrived later was recorded as an ordinary grant on a tool call nobody was
holding: the deny and the grant described the same request and disagreed about
it (APRV-410, observed 2026-09-20).

`--harness-cap` closes that by making the question end before its asker does.
The hook records the ceiling on the `approval.requested` record
(`payload.harness_cap_ms`), and the runtime judges the request against the
**shorter** of two windows:

| | |
| --- | --- |
| the policy's `defaults.approval_ttl` | what an operator declared for every request |
| the cap minus a **60s margin** | what this harness leaves room for |

The margin is a constant in `src/core/harness-wait.ts`
(`HARNESS_CAP_MARGIN_MS`) and it is 60s because the daemon's TTL sweep runs on a
30s interval: a request that lapses a moment after one sweep waits a full
interval for the next, so two intervals of room mean the `approval.expired`
record is appended while Claude Code is still listening in the common case. It
is the common case and not a guarantee. The daemon skips a sweep when the
previous tick is still running, and the request's `ts` is stamped at the write
boundary, some intake latency after Claude Code spawned the hook, so an
overrunning tick plus a slow intake can put the record after the kill. What
keeps a late tap safe regardless is the lazy refusal: the gate judges the lapse
by arithmetic whether or not the record exists, so the tap is refused `expired`
and the record is written then. The margin buys the ordering, so the two records
agree without anyone seeing them disagree; the refusal is what makes the grant
impossible. With `"timeout": 600` the effective window is **540s**, or the
policy's `approval_ttl` if that is shorter.

Three consequences worth stating plainly:

- **The cap can only shorten.** It is a number the hook states about itself, and
  SPEC.md §11.1 invariant 4 says a self-reported field never reduces scrutiny.
  The runtime takes a minimum, so a cap longer than the TTL changes nothing and
  a cap shorter than it moves the deadline earlier. There is no spelling of this
  flag that buys an agent more time.
- **`approval.expired` is the runtime's.** The hook never appends one. The
  daemon's sweep materialises it on its cadence, and `approval grant` on a
  lapsed request materialises it before refusing. A tap after the window is
  refused with the gate's existing `expired` code and is never a grant; on a
  channel it lands as `audit.decision_refused` carrying that code, and the
  sender is told the question expired.
- **A cap at or below 60s is refused**, with the deny code
  `hook-harness-cap-too-short`, before anything is registered or requested.
  There is no window left for a human in it, and opening a question that lapses
  as it is asked would put a dead prompt on a phone.

Without the flag nothing changes: Claude Code documents a default hook timeout
and no maximum, so this adapter assumes no ceiling and the policy's TTL governs
alone. The hook also now prints one stderr line when `--timeout` is not shorter
than the cap it was told about. That is the check this document used to say the
runtime could not make, because a hook was not told the cap it ran under.

## What the classifier decides

`src/core/command-class.ts` is a pure function from a command line to classes.
`approval hook classify -- <command…>` prints its answer for any command, which
is the fastest way to see why something was denied:

```sh
approval hook classify -- git push origin main
# vcs.push.main	git-push-main	git push origin main
# classes: vcs.push.main
```

The tokenizer understands quotes, backslash escapes and line continuations,
`VAR=value` prefixes, redirections (including heredocs, whose bodies are data and
are never classified), the operators `&& || ; | &` and newline, subshell
parentheses, and `$(…)` command substitution. Every segment of a command line is
classified, and the command's classes are the union: `git status && curl -d … `
is gated as `network.call`.

Quoted argument text is never read as syntax (APRV-353): a quoted argument is
one word to the shell, so nothing inside it is an operator, a redirection, a
separator or a command name here either, and a note that says the word `bash`,
carries an angle-bracketed placeholder, a pipe or a semicolon classifies as the
workspace write it is. The two exceptions are the shell's own: inside DOUBLE
quotes, `$(…)` and backticks are expanded before the command runs, so they keep
whatever class they have anywhere else. Single quotes make the same text
literal, which is the spelling to reach for when a note has to quote a command.
Quoting that does not balance is `hook-unparseable`, never a guess.

A `curl`, `wget`, `cp`, `mv`, `ln` or `install` argv word the shell may still
turn into an option (an unquoted variable or `$(…)` anywhere in it, a variable
at its head quoted or not, an unquoted glob at its head, or a brace group making
a word that begins with `-`) may name a write target this text cannot see, so
the command is `policy.core` (`fetch-output-unknown`, `copy-target-unknown`)
unless the word follows `--` (APRV-511 fix round 3).

### Assignments in front of a command (APRV-521, APRV-540, APRV-541)

A `NAME=value` word in front of a command can change which program runs or
what it loads (`PATH=. cat f` runs `./cat`, `GH_PAGER=./x gh pr diff 1` runs
`./x`), so every classified command is judged by the assignments in front of
it as well as by its verb. One table answers, in three parts:

- **Admitted** words keep the command's class: a plain locale (`LANG`,
  `LC_*`) or zone (`TZ`); `NO_COLOR`, `CLICOLOR`, `CLICOLOR_FORCE`,
  `FORCE_COLOR`, `CI`, `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER` and
  `GH_SPINNER_DISABLED` as switches; `COLUMNS` and `LINES` as digits; `TERM`
  as a name; `GH_PAGER=cat` or empty; `GH_REPO=OWNER/REPO`; and git's own
  no-op words (`GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `PAGER=cat`,
  `GIT_EDITOR`, `EDITOR` or `VISUAL` set to `true` or `:`).
- **Steering** names are refused in front of every command (two exceptions,
  below: `TMPDIR` and `NODE_ENV` in front of the three workspace-code rules,
  and any name in front of a bare `cd`): `PATH`, `IFS`,
  `ENV`, `SHELLOPTS`, `BASHOPTS`, `PS4`, `PROMPT_COMMAND`, `ZDOTDIR`,
  `CDPATH`, `SHELL`, `HOME`, `CURL_HOME`, `WGETRC`, `RIPGREP_CONFIG_PATH`,
  `TMPDIR`, `VISUAL`, `MANOPT`, `GREP_OPTIONS`, `GZIP`, `BZIP2`, `XZ_OPT`,
  `XZ_DEFAULTS`, `TAR_OPTIONS`, `ZIPOPT`, `UNZIP`, `UNZIPOPT`,
  `POSIXLY_CORRECT`, `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`,
  `CLASSPATH`, `LANG`, `LANGUAGE`, `TZ`, `TZDIR`, `LOCPATH`, `GCONV_PATH`,
  `NLSPATH`, `TERMINFO`, `TERMINFO_DIRS`, `TERMCAP` (`LANG`, `LC_*` and `TZ`
  only with a value that is not a plain locale or zone); every name starting
  `LD_`, `DYLD_`, `BASH_`, `XDG_`, `GH_`, `GIT_`, `OPENSSL_`, `LESS`, `LC_`,
  `PYTHON`, `PERL`, `RUBY`, `NODE_`, `npm_config_`, `NPM_CONFIG_`, `BUN_` or
  `DENO_`; every name ending `PAGER`, `EDITOR`, `BROWSER` or `ASKPASS`; and
  the names git and the programs it starts read (`LV`, `SSH_ASKPASS`,
  `GNUPGHOME` and the rest of APRV-521's list). A steering name set bare
  earlier on the line (`IFS=x; cat f`, `GH_PAGER=./x && gh pr diff 1`,
  `printf -v`, `${NAME:=v}`) refuses the whole line, whatever the commands
  are; `TMPDIR` and `NODE_ENV` are not kept there, so `NODE_ENV=test; npm
  test` and `NODE_ENV=test && npm test` are refused while `NODE_ENV=test npm
  test` keeps its class. A name that is not steering, set bare earlier, is
  never refused, before any command.
  The toolchain's names are steering too: `npm_config_*`, `yarn_*` and
  `pnpm_*` in any case (npm reads its own in any case), `YARN_`, `PNPM_`,
  `COREPACK_`, `TS_NODE_`, `TSX_`, `CARGO_`, `RUSTC`, `RUSTUP_`, `PIP_`,
  `UV_`, `POETRY_`, `PYTEST_`, `BUNDLE_`, `GEM_`, `CCACHE_`, `DISTCC_`,
  `CGO_` names, `MAKEFILES`, `MAKEFLAGS`, `MFLAGS`, `GNUMAKEFLAGS`, `MAKE`,
  `VPATH`, GNU make's "Variables Used by Implicit Rules" (the programs `CC`,
  `CXX`, `CPP`, `LD`, `AR`, `AS`, `NM`, `RANLIB`, `STRIP`, `RM`, `YACC`,
  `LEX`, `FC`, `F77`, `M2C`, `PC`, `M4`, `CO`, `GET`, `LINT`, `MAKEINFO`,
  `TEX`, `TEXI2DVI`, `WEAVE`, `CWEAVE`, `TANGLE`, `CTANGLE`, and the flags
  `CFLAGS`, `CXXFLAGS`, `CPPFLAGS`, `LDFLAGS`, `ARFLAGS`, `ASFLAGS`,
  `YFLAGS`, `LFLAGS`, `FFLAGS`, `RFLAGS`, `PFLAGS`, `COFLAGS`, `GFLAGS`,
  `LINTFLAGS`, `LDLIBS`, `LOADLIBES`, `TARGET_ARCH`), `INSTALL`, `AWK`,
  `SED`, `PKG_CONFIG`, `PKG_CONFIG_PATH`, the gcc and clang driver's
  `GCC_EXEC_PREFIX`, `COMPILER_PATH`, `LIBRARY_PATH`, `CPATH`,
  `C_INCLUDE_PATH`, `CPLUS_INCLUDE_PATH`, `OBJC_INCLUDE_PATH`,
  `DEPENDENCIES_OUTPUT`, `SUNPRO_DEPENDENCIES`, `ESBUILD_BINARY_PATH`,
  `GOFLAGS`, `GOPROXY`, `GOPATH`, `GOROOT`, `GOTOOLCHAIN`, `GOSUMDB`,
  `GONOSUMDB`, `GOPRIVATE`, `GONOPROXY`, `GOINSECURE`, `GOBIN`, `GOENV`,
  `GOWORK`, `GOEXPERIMENT`, `GOMODCACHE`, `GOCACHE`, `GOVCS`, `GOAUTH`,
  `GOFIPS140`, `GOTOOLDIR`, `RUSTFLAGS`, `RUSTDOCFLAGS`, `JAVA_HOME`,
  `JAVA_OPTS`, `JVM_OPTS`, `MAVEN_OPTS`, `MAVEN_ARGS`, `MAVEN_CONFIG`,
  `GRADLE_OPTS`, `GRADLE_HOME`, `GRADLE_USER_HOME`, `SBT_OPTS`, `ANT_OPTS`,
  `ANT_ARGS`, Xcode's `DEVELOPER_DIR`, `SDKROOT` and `TOOLCHAINS` (the
  developer directory, SDK and toolchain behind macOS's `/usr/bin` shims for
  `make`, `git`, `cc` and `python3`: `DEVELOPER_DIR=./d make --version` runs
  `./d/usr/bin/xcrun`), and, in either case, `http_proxy`, `https_proxy`,
  `ftp_proxy`, `all_proxy`, `no_proxy`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
  `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS`.
  A short, common-looking name such as `RM` or `AWK` is refused in front of
  `make`, `npm test` and the other workspace-code commands on purpose:
  make's built-in rules run its value as a command (`RM='sh -c …' make
  clean` runs the value, with no change to any workspace file). `MAKELEVEL`
  only counts make's recursion and stays an unknown name.
- **Unknown** names (any other) are refused, except in front of a command
  that already runs the workspace's own code, where they keep its class.

The principle. In front of a workspace-code command an unknown name is kept:
such a command runs the workspace's code, and the name gains an agent nothing
it lacks without it. The keep goes by rule id, whatever the arguments, so it
also covers forms of those rules that run no workspace code (`node -v`, `node
--check x.js`, `make --version`, `make -n`, `npx --version`, `vitest
--version`). A name is on the steering list when it can make the toolchain
run or fetch code from outside the workspace, pick another toolchain binary
(`DEVELOPER_DIR` and its kin), or redirect its network trust; a package
script or a Makefile can call any tool, so every tool's family counts. The
steering list is a denylist, and a denylist can be incomplete. It decides in
two places: in front of the workspace-code rules below, where the command
runs arbitrary workspace code anyway, and for a name set bare earlier on the
line, in front of every command. For assignments in front of any other
command the admitted list (an allowlist) decides, and an unknown name is
refused.

The rules that run the workspace's own code are a closed list, by rule id
(and, where one rule names several programs, by program):

| rule | commands | why it runs workspace code |
|---|---|---|
| `npm-script` | `npm`, `pnpm`, `yarn`, `bun` with `run`, `run-script`, `test`, `start`, `build`, `lint`, `exec` | runs a `package.json` script, or a package binary, the workspace names |
| `node-script` | `node` with any arguments but `-e` or `-p` (`node <file>`, and `node -v`, `node --check x.js`) | runs a JavaScript file |
| `workspace-tool` | `npx`, `tsx`, `ts-node`, `vitest`, `jest`, `make` only, with any arguments (`make --version` too) | a package binary, a TypeScript file, test files, a Makefile's recipes |

The same row's `tsc`, `oxlint` and `backlog` run no workspace code, and
`eslint` and `prettier` load a JavaScript config only when one exists, so an
unknown name in front of them stays refused, as it does in front of `npm
pack`, `npm init <pkg>`, an install, a harness launch, and every reading,
writing, network, VCS or gate command. In front of these three rules two
steering names are kept as well: `TMPDIR` (it says where temporary files go
and names no program) and `NODE_ENV` (it names a mode the project reads to
pick its own configuration). So `NODE_ENV=test npm test`, `PORT=3000 npm
start` and `FOO=bar make` keep their class, while `NODE_OPTIONS=--require=./x
npm test` and `PATH=. npm test` are refused, and `FOO=1 cat f` and `FOO=1
touch x` are refused.

The decision reads the word right after the assignments: behind a sandbox
wrapper (`approval sandbox --`, `node <cli> sandbox --`, `sandbox-exec -f`)
the assignment steers the wrapper, so `FOO=1 approval sandbox -- npm test` is
refused; a bare `cd` is left to its own rules. A refusal is `unclassified`,
and its detail says why and what to do: run the command without the
assignment, or have a person set the variable in the environment the session
starts from.

### The rule table

One row per binary group. The first row whose binary and subcommand match
decides; a row with more than one class in the last column reads the flags before
answering (`git push --force` is a rewrite, `npm install` with no package is not
an addition).

| rule | binaries | subcommands | classes |
|---|---|---|---|
| `git-push` | git | push | vcs.push.main, vcs.push.branch, vcs.history.rewrite, vcs.ref.delete |
| `git-rewrite` | git | rebase \| filter-branch \| filter-repo | vcs.history.rewrite † |
| `git-reset` | git | reset | vcs.commit.branch, vcs.history.rewrite † |
| `git-commit` | git | commit | vcs.commit.branch, vcs.history.rewrite † |
| `git-branch` | git | branch | read.shell, vcs.commit.branch |
| `git-tag` | git | tag | read.shell for a LISTING (`-l`, `--list`, `-n`, `-n<num>`, `--contains`, `--points-at`, `--merged`, `--sort`, `--format`, `--color`, `--ignore-case`, `--omit-empty`, or no argument at all, rule `git-tag-read`); release.publish for everything else, which is every creation, deletion, force-move and signature, a bare tag name, and any flag the listing allowlist does not name (APRV-397) |
| `git-clone` | git | clone | network.call |
| `git-write` | git | add \| apply \| checkout \| cherry-pick \| merge \| mv \| pull \| restore \| revert \| rm \| stash \| switch \| worktree | vcs.commit.branch |
| `git-remote-read` | git | fetch \| ls-remote \| remote | read.vcs.remote; vcs.history.rewrite for every `git remote` form outside the read list (`-v`, `show [-n]`, `get-url`, `update` without `--prune`), rule `git-remote-write` (APRV-518) |
| `git-read` | git | blame \| describe \| diff \| grep \| log \| ls-files \| reflog \| rev-list \| rev-parse \| shortlog \| show \| status | read.shell |
| `gh-release` | gh | release | release.publish |
| `gh-api` | gh | api \| auth \| gist \| secret \| workflow | read.vcs.remote for a `gh api` with no method flag (or `GET`) and no `-f`/`-F`/`--field`/`--raw-field`/`--input`; vcs.remote.meta § for `gh api graphql` on the checkout's own repository whose document carries no `mutation`; every other call, and every other subcommand on the row, network.call |
| `gh-simple-read` | gh | browse \| search \| status | read.vcs.remote |
| `gh` | gh | pr \| issue \| repo \| run \| cache | read.vcs.remote for view/list/status/checks/diff; vcs.remote.meta § for `pr update-branch` and `run rerun` on the checkout's own repository; `gh pr create` vcs.pr.open, `gh pr edit/comment/review/ready/close/reopen` vcs.pr.update, `gh pr merge` vcs.push.main, `gh pr checkout` vcs.commit.branch; every other write network.call |
| `npm-version` | npm, pnpm, yarn, bun | (an argv that is nothing but `--version`, `-v`, `-V`, `--help` or `-h`) | read.shell (APRV-397: the row matches that argv and nothing else, so every subcommand this table does not name keeps its `unclassified` deny) |
| `npm-publish` | npm, pnpm, yarn, bun | publish \| version \| deprecate \| dist-tag \| unpublish | release.publish |
| `npm-pack` | npm, pnpm, yarn, bun | pack | files.write.workspace for the tarball, scoped to `--pack-destination`; files.delete.out_of_scope ¶ when that destination is outside the workspace; network.call when a positional names a registry package, which `npm pack` downloads before it packs (APRV-397) |
| `npm-init` | npm, pnpm, yarn, bun | init | files.write.workspace (`package.json` in the working directory); rule `npm-init-create` when a positional names an initializer package, which is downloaded and run (APRV-397) |
| `npm-install` | npm, bun | install \| i \| add | deps.add, deps.install |
| `yarn-add` | yarn, pnpm | add | deps.add |
| `yarn-install` | yarn, pnpm | install | deps.install |
| `npm-ci` | npm, pnpm, yarn, bun | ci | deps.install |
| `npm-update` | npm, pnpm, yarn, bun | update \| upgrade \| up | deps.upgrade |
| `npm-remove` | npm, pnpm, yarn, bun | uninstall \| remove \| rm \| un | deps.remove |
| `npm-link` | npm, pnpm, yarn, bun | link | deps.add |
| `npm-network` | npm, pnpm, yarn, bun | audit \| outdated \| view \| search \| info \| login \| whoami | network.call |
| `npm-list` | npm, pnpm, yarn, bun | ls \| list \| config \| help | read.shell |
| `npm-script` | npm, pnpm, yarn, bun | run \| run-script \| test \| start \| build \| lint \| exec | files.write.workspace |
| `harness-update` | claude, codex, gemini | update | deps.upgrade (APRV-228: the harness's own self-update verb, matched above the launch rows so an upgrade keeps the stricter class) |
| `harness-updater` | uca | (any) | deps.upgrade (APRV-228: the unattended harness updater, `--dry-run` included, taken at its strictest) |
| `harness-launch-codex` | codex | (any) | harness.launch.codex, read.shell (APRV-354) |
| `harness-launch-muse` | muse | (any) | harness.launch.muse, read.shell (APRV-354) |
| `harness-launch-grok` | grok | (any) | harness.launch.grok, read.shell (APRV-354) |
| `harness-launch-claude` | claude | (any) | harness.launch.claude, read.shell (APRV-354) |
| `harness-launch-cursor` | cursor-agent | (any) | harness.launch.cursor, read.shell (APRV-354) |
| `harness-launch-hermes` | hermes | (any) | harness.launch.hermes, read.shell (APRV-398) |
| `node` | node | (any) | files.write.workspace, gate.self, log.sync, log.advance, exec.local (rule `node-skill-script` for a skill script, APRV-502) |
| `skill-script` | bun, python, python3 | a skill-script path § | exec.local (APRV-502) |
| `exec-code` | python, python3, node, bun, deno, perl, ruby | an inline program, or a file that is not a skill script, only when the policy declares `exec.code.custody: attested` | exec.code (`exec-code-inline`, `exec-code-file`; APRV-510) |
| `approval` | approval | (any) | gate.self, log.sync, log.advance |
| `workspace-tool` | npx, tsx, ts-node, tsc, oxlint, eslint, prettier, vitest, jest, backlog, make | (any) | files.write.workspace (plus the `harness.launch.*` family, for `npx` naming a harness package exactly — APRV-354) |
| `workspace-write` | mkdir, cp, mv, touch, tee, ln, chmod, truncate, rmdir | (any) | files.write.workspace |
| `rm` | rm | (any) | files.write.workspace, files.delete.out_of_scope, files.delete.scratch ‡ |
| `sed` | sed | (any) | read.shell, files.write.workspace |
| `find` | find | (any) | read.shell for a walk; files.delete.out_of_scope for `-delete`; files.write.workspace for `-fprint`, `-fprintf`, `-fls`; OPAQUE for `-exec`, `-execdir`, `-ok`, `-okdir`, which run a command this classifier does not read (APRV-283) |
| `tar` | tar | (any) | read.shell for a listing (`-t`, `--list`, and the old-style `tvf` bundle) and for `--version`/`--help`; files.write.workspace for an extraction into `-C` or the working directory and for a creation of the archive `-f` names; files.delete.out_of_scope ¶ when that destination is outside the workspace; OPAQUE when the mode is not in the words (APRV-397) |
| `gunzip` | gunzip | (any) | read.shell for `-c`/`--stdout`, `-t`/`--test` and `-l`/`--list`; files.write.workspace otherwise, because the default form REPLACES the file it names (`-k` keeps the input and still creates the output); files.delete.out_of_scope ¶ when the named path is outside the workspace (APRV-397) |
| `base64` | base64 | (any) | read.shell for a decode or encode to stdout; files.write.workspace when `-o`/`--output` names a file; files.delete.out_of_scope ¶ when that file is outside the workspace (APRV-397) |
| `openssl-digest` | openssl | dgst \| md5 \| sha1 \| sha256 \| sha384 \| sha512 | read.shell for the digest of its named files; files.write.workspace when `-out` names a file; files.delete.out_of_scope ¶ when that file is outside the workspace. Every other `openssl` subcommand (`enc`, `genrsa`, `req`, `rand`, `s_client`) stays `unclassified` (APRV-397) |
| `web-fetch` | curl, wget, http, httpie | (any) | read.web for a GET-shaped fetch; network.call for a body, an upload, a non-GET method, or anything ambiguous |
| `network` | ssh, scp, sftp, rsync, nc, telnet, ftp | (any) | network.call |
| `keychain` | security, secret-tool, keyring, pass | (any) | account.credential |
| `printenv` | printenv | (any) | account.credential bare, or with a variable whose NAME is credential-bearing; read.shell otherwise |
| `date-read` | date | (display forms only) | read.shell for `date`, one `+FORMAT` operand, `-u`, `--utc`, `--universal`, `-R`, `--rfc-email`, `--rfc-2822`, `-I`/`-I<precision>`, `--iso-8601[=precision]`, `--rfc-3339 <precision>`, `-d`/`-ud`/`--date STRING`, `--date=STRING`, `--debug`, `--resolution`, `-h`, `--help`, `-V`, `--version`, and the clusters `-uR`/`-Ru` only; an exact-spelling allow-grammar read for GNU and uutils alike, with no flag given twice. Only `TZ`, `LANG`, `LANGUAGE`, `LC_ALL` and `LC_TIME` may be assigned in front, with a value that names no file. Every setting form (`-s`, `--set`, a bare `MMDDhhmm` operand, `--`), every file-reading form (`-f`, `-r` in any spelling, a zone path in `TZ` or in a `-d` string), a value starting with `-`, an attached short value, abbreviations, unlisted clusters, words carrying `$`, backticks, globs or braces, and a binary spelled outside `/bin`, `/usr/bin`, `/usr/local/bin`, `/sbin`, `/usr/sbin` stay `unclassified` (APRV-508) |
| `sysinfo-read` | uptime, whoami | (no operand) | read.shell with no arguments or exactly `--help`/`--version`; anything else (`uptime FILE` reads a utmp file) stays `unclassified` (APRV-508) |
| `hostname-read` | hostname | (no operand) | read.shell with no arguments or exactly ONE of `-s`, `--short`, `-f`, `--fqdn`, `--long`, `-d`, `--domain`, `-i`, `--ip-address`, `-I`, `--all-ip-addresses`, `--help`, `--version`. An operand SETS the host name, so it stays `unclassified`, as do `-F`/`--file`, `-b`/`--boot`, `--` and clusters (APRV-508) |
| `df-read` | df | (no operand) | read.shell for display flags only (`-h`, `-H`, `-k`, `-T`, `-i`, `-a`, `-l`, `-P`, their long forms, `--total`, and the clusters `-hT`, `-Th`, `-hi`, `-ih`, `-hl`, `-lh`), each at most once; a path operand, `--output`, type filters and `--` stay `unclassified` (APRV-508) |
| `free-read` | free | (no operand) | read.shell for display flags only (units, `-h`, `-l`, `-t`, `-w`, `-v`, their long forms, and the clusters `-ht`, `-th`, `-hw`, `-wh`), each at most once; `-s`/`-c` (repeat on a timer) and any operand stay `unclassified` (APRV-508) |
| `seq-read` | seq | (numbers) | read.shell for one to three decimal numbers after `-w`, `-s SEP`, `--separator=SEP`, `-f FMT` or `--format=FMT` (one float directive), each at most once and all before the first number, printing at most 100,000 values; hex, `inf`, a zero increment, a longer range, a number past 15 significant digits or 2^53, attached short values, flag-shaped values, `-w` with a format, and `--` stay `unclassified` (APRV-508) |
| `paste-read` | paste | (files) | read.shell for file operands (or `-`) with `-s`, `-z`, their long forms, and a delimiter list ATTACHED (`-d,`, `--delimiters=,`), each at most once; operands are read targets exactly as `cat`'s are. A separate `-d` value, `--` and abbreviations stay `unclassified` (APRV-508) |
| `read-shell` | [, basename, cat, cd, cksum, cut, diff, dirname, du, echo, false, file, grep, head, jq, ls, md5sum, printf, pwd, readlink, realpath, rg, shasum, sha256sum, sort, stat, tail, test, tr, tree, true, type, uniq, wc, which | (any) | read.shell; `test` and `[` stay `unclassified` with a `-v`/`-R` operand carrying `[` (bash evaluates the subscript) or an unquoted substitution (APRV-508) |

§ APRV-502. `skill-script` (bun, python, python3) and `node-skill-script` (the
`node` row) match only an interpreter whose first non-flag word is a skill
script: relative `skills/<skill>/scripts/<file>` (a leading `./` is allowed),
or an absolute path ending `.hermes/skills/<skill>/scripts/<file>` or
`.hermes/profiles/<p>/skills/<skill>/scripts/<file>`. Every segment must be
non-empty, neither `.` nor `..`, and free of `$`, backticks, glob and brace
characters. Flags before the script come from an allowlist (bun `--bun`,
`--smol`; node `--no-warnings`, `--enable-source-maps`,
`--experimental-strip-types`; python `-I -u -B -E -s -S -O -q`, alone or
clustered); any other flag, a `--flag=value`, inline code, stdin, a
substituted word, or any `NAME=value` assignment before the interpreter
(`BUN_OPTIONS`, `NODE_OPTIONS`, `PYTHONPATH` and `HOME` move the file or load
other code, so even `NO_COLOR=1` declines) means the row does not match, so the
command keeps its earlier answer. Words after the script are its arguments. Protected and credential paths
anywhere in the segment still answer first. The hook then checks the disk: where
it can read it, the real script must sit under the real
`skills/<skill>/scripts/` directory it was spelled in (resolved from the
per-call working directory), and no component of `skills/<skill>/scripts` may
itself be a symlink (a symlinked working directory is fine). Anything else is
refused `hook-unclassified` with the landing named, a real path on a protected
or credential file included: it is refused rather than given that file's class.
Where it cannot read it, or the file is absent, the text answer stands: under co-location the
daemon user cannot read a Hermes home (mode 0700), so on a hosted box the
classifier's text check is the whole check. Both rule ids are in
`CODE_EXECUTING_RULES`.

† These rewrites are LOCAL, and the hook refines them against the checkout it
runs in: see [Rewriting unpublished history](#rewriting-unpublished-history).
`git push --force` is not marked, and never refines.

‡ `files.delete.scratch` needs roots the classifier cannot know and checks it
cannot make from text: see [Deleting scratch](#deleting-scratch).

§ `vcs.remote.meta` is reserved for the checkout's OWN repository: see
[GitHub metadata on your own remote](#github-metadata-on-your-own-remote).

¶ A packaging write whose destination the text puts outside the workspace takes
`files.delete.out_of_scope`, rule `packaging-write-out-of-scope`, with the
destination bound: see
[Packing, unpacking and hashing](#packing-unpacking-and-hashing).

Five overrides sit on top of the table:

- **`redirect-protected` / `protected-path` → `policy.edit`, `policy.core` or
  `log.mutate`.** Any effectful segment naming a protected path takes that
  path's class, redirect targets included, and every positional is scanned, so
  `cp` is direction-blind: a copy OUT of a protected path is as gated as a copy
  into it. The protected set is the built-ins plus `policy.protected_paths`,
  and since APRV-198 it is split three ways by consequence:

  | Class | Built-in surface | What it is |
  |---|---|---|
  | `log.mutate` | anything under `.approval/log/` | a write to the record of what happened, not to the rules |
  | `policy.core` | `APPROVAL.md`, `APPROVALS.md`, the rest of `.approval/` (env, payloads, vault, keys, `QUEUE.md`), `.claude/settings*`, `.cursor/hooks.json`, `.cursor/hooks/`, `.cursor/agents/` | the gate's own organs, including the files that install the hook |
  | `policy.edit` | `CLAUDE.md`, `AGENTS.md`, `.npmrc`, `.github/workflows/`, and every `policy.protected_paths` entry | the prose and configuration *about* the gate |

  | `policy.edit.<name>` | nothing built in: only what a routed `policy.protected_paths` entry names (APRV-266) | one family of that same surface, carrying its own line |

  The check order is the precedence: a path is answered by the strictest
  surface it names (`log.mutate`, then `policy.core`, then a routed
  `policy.edit` sub-class, then built-in `policy.edit`), and so is a segment
  naming several of them. The built-ins hold whatever the policy says, so a
  policy can widen the protected surface and never narrow it.
  `policy.protected_paths` (SPEC.md §5.2, APRV-107) lists repo-relative paths:
  an exact file (`SPEC.md`, matched against a candidate's trailing segments, so
  a bare filename matches in any directory as the built-ins do) or a directory
  prefix ending in `/` (`design/`, matched wherever those segments appear). No
  globs, no negation. `approval hook classify --dir <checkout>` answers under
  that checkout's policy, which is how to ask what a path classifies as before
  touching it.

  Since APRV-266 an entry may also be written `{path, class}`, routing that
  path family to a named sub-class under `policy.edit`:

  ```yaml
  protected_paths:
    - SPEC.md                                            # policy.edit, as before
    - { path: design/, class: policy.edit.design }
    - { path: .github/workflows/, class: policy.edit.ci }
  ```

  A routed class is an ordinary §7 class taking an ordinary `classes` line, so
  a project can see one in ten specification edits and every CI edit and no
  design-doc edits at all, with no new class per path in the runtime. Four
  names are reserved with fixed meanings, so two policies mean the same thing
  by them: `policy.edit.spec` (the governing specification),
  `policy.edit.harness` (agent instruction files and harness configuration that
  is not the hook itself), `policy.edit.ci` (continuous-integration and release
  configuration), `policy.edit.design` (design documents and decision records).
  An author may mint any other lowercase word beside them. A routed class with
  no line of its own **inherits the `policy.edit` line**, so adopting a routing
  changes nothing until the author declares otherwise.

  Two rules bound it, and both fail the policy rather than bending:

  - The namespace is closed to exactly one extra segment under `policy.edit`. A
    route to `policy.core`, to `log.mutate`, or to any class outside it is
    refused: those are the gate's own organs and the record of what happened,
    and a policy widening its own protected surface mints no authority over
    them (SPEC.md §11.1 invariant 9). A route aimed at a path the runtime
    already answers as `policy.core` or `log.mutate` could never fire, and is
    refused at load rather than left inert for an author to misread.
  - A route aimed at a path the runtime protects on its own — the built-in
    `policy.edit` set — must resolve **at least as strictly** as the
    `policy.edit` line itself, comparing the level first and the live rate on a
    tie. Routing `.github/workflows/` to `manual` under a supervised-live line
    is the point of the feature; routing it to `autonomous` would be a policy
    editing its way out of the gate, and the loader refuses it with
    `protected-route-floor`. A refused policy does not load, and a policy that
    does not load resolves every class to `manual`.

  Paths the runtime does not protect on its own are unfloored. `design/` is
  protected only because the policy lists it, so its author is choosing the
  autonomy of a surface they invented, and a loose choice there narrows nothing.
- **`read-out-of-scope` / `read-unreadable-path` / `read-out-of-scope-resolved`
  → `read.file.out_of_scope`.** The read jail (APRV-347). A shell reader whose
  target falls outside every read root takes this class instead of `read.shell`,
  with the resolved path bound to the segment. Full rules in [The read
  scope](#the-read-scope) below.
- **`credential-path` / `credential-env` / `env-dump` → `account.credential`.**
  Credential material, whatever binary names it (APRV-194). A segment naming
  `.approval/vault*`, `.approval/keys/` or `.approval/env` is
  `account.credential` — including under a binary the table does not know, so
  `base64 .approval/vault.enc` is named rather than refused as `unclassified` —
  and so is a word expanding `$APPROVAL_*`, `$TELEGRAM_*` or `$VAULT_*` (minus
  the runtime's own non-secret names: `APPROVAL_HUMAN`, `APPROVAL_AGENT`,
  `APPROVAL_ASCII`, `APPROVAL_MD`, `APPROVAL_HOME`, `APPROVAL_DIR`). A bare
  `env` prints the whole environment and is answered before the opaque table;
  `env <command>` stays opaque, and so does `sudo cat .approval/env`, because
  the credential check sits below the opaque one and a refusal must not be
  softened into a request.

  **An input redirection is the argument it stands in for** (APRV-503). A `<`
  target, at any descriptor (`0<`, `3<`), is read with the same check: `cat <
  ~/.hermes/.env`, `grep x < .approval/vault.enc` and `tee out.txt <
  .approval/env` are `account.credential` with the target bound as the path,
  and so is a bare `< file`, which makes `echo "$(< ~/.hermes/.env)"` an opaque
  refusal (its substitution reads a credential). A `<` is a read whatever the
  binary, so the write-only exemption that sends `tee .approval/env` to
  `policy.core` does not apply to it. A secret-named variable in any
  redirection target counts as it does in an argument. The redirect check sits
  where the argument check sits: `sudo cat < .approval/env` stays opaque. A
  credential path, named or redirected, never lowers a `log.mutate` or
  `policy.core` answer: when the segment also names a path of either class, it
  answers what it answers without the credential word (`rm -rf .approval/log <
  .approval/env` and `cp .approval/env .approval/log/events.jsonl` are
  `log.mutate`, which an open window refuses with no policy consulted). The
  credential read is not dropped: the segment carries both classes, the
  protected one first and `account.credential` as a second entry over the same
  text, so a policy that holds the credential class stricter still refuses. A
  here-string (`<<<`) is refused as `unparseable` rather than parsed, as it
  always was, now with a detail of its own. In an effectful segment a protected
  `<` target joins the positional scan above (`node x.js < APPROVAL.md` is
  `policy.core`, rule `protected-path`); under a reader it is a read, as `cat
  APPROVAL.md` is.

  **Precedence with the protected classes:** a WRITE to those files is
  `policy.core` — it edits the gate's own directory — and a READ of them is
  `account.credential`, because what leaves the machine is the secret. `cp` is
  the deliberate exception: it is direction-blind, and a `cp` touching
  credential material is `account.credential` either way, and when it also names a `log.mutate` or `policy.core` path it carries that class too, first (APRV-503). Nothing here reads an
  environment, so a refusal can only ever name a variable's NAME; no rule can
  print a value.
  **`.approval-journal/` is NOT any of these** (APRV-195). The journal of
  `approval journal write` is a sibling of the approval home rather than a
  directory inside it, so no rule above was loosened to let an agent write
  there: it shares a string prefix with `.approval` and shares no path SEGMENT
  with it, and a write to it classifies `files.write.workspace` like any other
  workspace write. That is what makes the channel ungated — an outlet a policy
  could close is not an outlet. Two consequences hold in the other direction:
  traversal back out of it (`.approval-journal/../.approval/vault.enc`) is
  protected again, and a copy FROM credential material INTO the journal is
  still `account.credential`, because that rule reads every argument.

  **Every spelling, and every landing (APRV-522).** The credential rows match
  after `..`, `.` and `//` are resolved and with case folded, in the shell and
  in the read tools alike. git is judged as `cp` is: a reading verb that names
  credential material is `account.credential`, and only the path-writing verbs,
  read past the globals and with every option on that verb's closed list, keep
  their `policy.core` answer. A file named inside a reader's own option
  (`--name=FILE`, an attached short value, curl's `@FILE` forms) is a read. The
  hook then lands every path a segment reads, whatever class the segment took,
  inside every `$(…)` and inside the script of every `bash -c`-style wrapper
  the classifier unwraps: through earlier `cd`s, symlinks (lexical and
  physical `..`), globs, brace lists, `~`, `$HOME`, `$PWD` and
  `${VAR:-default}`, and adds `credential-path-resolved` → `account.credential`
  beside the segment's own class when one lands on credential material. A
  directory handed to a recursive reader (the grep family, `rg`, `find`,
  `tar`, a copier, git and `diff` among them) is a read of what it holds; a
  recursive search and `git grep` read the working directory too, whether or
  not they name a path; a one-operand `ln` reads its only operand. The pass
  starts from the hook process's directory AND the envelope's `cwd`.

  Where the hook cannot know where a read lands, the read is a credential
  read. After a `cd` it cannot resolve, every later relative read word is one,
  a word holding an unexpandable `$` included. A `cd` is unresolvable when its
  operand is a variable, `-`, a glob, a brace list or an unexpanded tilde
  prefix; when it carries an assignment prefix (`CDPATH=`, `HOME=`); and when
  its argv is one bash and zsh read differently from a plain directory (an
  option other than `-L`, `-P`, `-e`, `-q`, `-s`; two or more operands; an
  operand that is empty or opens with `-` or `+`). `popd` always is.

  A relative operand that does not open with `./` or `../` (and is not exactly
  `.` or `..`) may be found through `CDPATH`, which the hook cannot see. The
  hook keeps the directory the operand names from the known one, and also
  judges each later relative word as `<unknown directory>/<operand>/<word>`.
  That word is a credential read only when the path could name credential
  material or a gate home: the operand carries a credential name (`keys`,
  `vault*`, `env*`, `.env*`, `auth.json`); the joined path matches a
  credential row with the unknown directory taken as an approval, Hermes or
  profiles directory; the word reaches `.env*` or `auth.json` directly below
  the operand's directory, which may be a profile home of any name; or the
  path ends in `.approval`, `.hermes`, the configured Hermes home's name or
  `profiles/<name>`. So `cd src && npm test` keeps its normal class. What this
  still costs: after such a `cd`, a recursive reader (the grep family, `rg`,
  `find`, `tar`, a copier such as `cp`, git or `diff` with a path or message
  word), a word holding `..`, and a `**` glob are credential reads, because
  what they reach below an unknown directory cannot be bounded. A `./`
  spelling or an absolute `cd` avoids that.

  `$OLDPWD` and the directory stack fail closed as `~-` does. A `cd ..` is
  judged against the directory as spelled (the shell's logical `cd`) as well
  as with its symlinks resolved. A recursive `**` glob judges the directory it
  starts from as a recursive read. A word opening with `~+`, `~-` or `~name`,
  a brace list past 64 words, `$(…)` or script nesting past 8 levels, and a
  shell handed an inline script in a shape the classifier does not unwrap are
  credential reads too.

  A path held in a variable, or produced by a substitution's output, is judged
  on every adapter (APRV-524): it is a credential read when its text could
  name credential material, when its literal prefix lands somewhere that makes
  it one, or when its LAST component is the unresolved one and the prefix
  lands on a Hermes home, a profile home, the install's `hermes-agent/`, an
  approval home or a directory that holds credentials. A word holding a
  substitution is also judged with the substitution empty, as the literal
  path left (its globs expanded on disk), so a substitution in a middle
  component, glued to a directory's name or after a glob is judged where that
  literal path lands. The Hermes hook, and Muse with a `workdir`, go further:
  there every recursive read of such a word is a credential read.

  Out of reach, stated so nobody assumes otherwise: beyond that, a path held
  in a variable or produced by a substitution's output (an unknown span may
  hold a `/` or a `..`, which moves the literal names after it, and a
  variable may be empty, which moves them as much: only a substitution is
  also read empty); a
  recursive search of an ANCESTOR of a credential directory with a filename
  filter; after a `CDPATH`-steerable `cd`, a symlink inside the unknown
  directory, a `CDPATH` entry that itself lies inside a credential subtree,
  and a `cdable_vars` option or `cd` function from the user's profile; and a
  Bash directory that is neither the hook process's nor the
  envelope's `cwd` (the Bash tool keeps its directory between calls, and the
  hook sees only what the envelope reports).
- **`redirect-write` → `files.write.workspace`.** A read command with a `>` or
  `>>` writes a file, and the class says so. Since APRV-283 a redirection onto a
  DISCARD device is exempt, because it creates nothing: `/dev/null`,
  `/dev/stdout`, `/dev/stderr`, `/dev/tty` and `/dev/fd/<n>`, exactly those.
  `grep -r TODO src 2>/dev/null` is the read it looks like; `grep -r TODO src
  2> errors.log` still writes. The set is closed, so any other device node is
  read as a write.
- **`gate.self`.** The `approval` CLI (and `node …/dist/src/cli/main.js`) is the
  enforcement path; gating it with itself would deadlock. It is allowed and
  nothing is logged.
- **`log.sync` / `log.advance`.** The two exceptions to that (APRV-125).
  `approval log sync` and `approval log advance` move the log FILE and drive git
  against a shared remote, which is a real-world effect, so they classify by
  name and the policy decides. Under a policy that declares neither, the
  unknown-class default applies and both are manual.
- **`rewrite-unpublished` → `vcs.commit.branch`.** A local rewrite of history
  this checkout never published is a commit. See below.

Stricter-when-unsure, throughout: `git push` with no refspec is `vcs.push.main`,
an `rm` path holding an unexpanded `$VAR` is `files.delete.out_of_scope`, and a
remote-branch deletion takes the trunk class rather than the branch one.

### Sandbox wrappers (APRV-193)

A wrapper is a room, not a command, so the class belongs to what runs inside it.
`approval sandbox -- npm install left-pad` is `deps.add`, with the same rule id
(`npm-install-package`) the bare command has, and `sandbox-exec -f p.sb npm test`
is `files.write.workspace` by the `npm-script` row.

Both directions matter. If the wrapper kept a class of its own,
`approval sandbox -- <anything>` would be `gate.self` — the pass-through
pseudo-class — and wrapping would BE a laundering device. And before this rule
existed, every `sandbox-exec` spelling was `hook-unclassified` and denied, so the
hook penalised the safe form of a command it allowed unwrapped.

What the rule will not do is guess. `sandbox-exec` is read only in the
`-f <profile>` form: `-p`, `-n` and `-D` change what the profile allows, so a
command carrying one is `hook-unclassified` rather than read past the part that
matters. `approval sandbox` with no `--` runs nothing (it prints help) and stays
`gate.self`.

The wrapper is also recorded per segment as `runtime` (a profile this runtime
wrote) or `external` (a profile the caller wrote), which is what
`APPROVAL_HOOK_REQUIRE_SANDBOX=1` reads: only `runtime` satisfies it, because a
profile a caller wrote can allow everything. See `docs/sandboxed-exec.md`.

### GET-shaped fetches

SPEC.md §7 puts "web fetch, API GET" under `read.*`, and the classifier used to
answer `network.call` for every curl and every `gh api` alike. In a repository
whose policy holds `network.call` at manual, that priced a documentation lookup
at a human decision, and a session doing research generated one approval per
URL. The rule is narrower now (APRV-114): `curl`, `wget`, `http` and `httpie`
answer `read.web` when the invocation is GET-shaped, and `gh api` answers
`read.vcs.remote`, the class `gh pr view` already had.

A fetch is GET-shaped when nothing in it says otherwise. Any of these takes
`network.call` instead:

- a body or upload flag: `-d`, `--data*`, `--json`, `-F`, `--form*`, `-T`,
  `--upload-file`, `--post-data`, `--post-file`, `--body-data`, `--body-file`,
  and for `gh api` the field flags `-f`, `-F`, `--field`, `--raw-field`,
  `--input`;
- a method flag naming anything but `GET` or `HEAD`: `-X`, `--request`,
  `--method`, joined or separate;
- an httpie method word (`http POST …`) or request item (`http url name=x`);
- a config file that could hold either: `curl -K`, `--config`;
- anything unreadable: `-X "$METHOD"`, a method flag with no value, a bare
  `$VAR` argument, an argument produced by `$(…)`, or a short-flag bundle whose
  method value is in the next word (`curl -sSX POST`), which this classifier
  does not unbundle.

The transports (`ssh`, `scp`, `sftp`, `rsync`, `nc`, `telnet`, `ftp`) are
unchanged and unconditional: what happens at the far end is not written in the
argv, so there is no read-shaped invocation to carve out. A GET-shaped fetch
redirected into a file is still `files.write.workspace`, by the `redirect-write`
override above.

### Launching an agent harness (APRV-354)

Starting a second agent is its own class family, `harness.launch.NAME`, with the
argv bound to the segment's `path`:

| harness | binary | class | rule |
|---|---|---|---|
| Codex | `codex` | `harness.launch.codex` | `harness-launch-codex` |
| Muse Code | `muse` | `harness.launch.muse` | `harness-launch-muse` |
| Grok | `grok` | `harness.launch.grok` | `harness-launch-grok` |
| Claude Code | `claude` | `harness.launch.claude` | `harness-launch-claude` |
| Cursor | `cursor-agent` | `harness.launch.cursor` | `harness-launch-cursor` |
| Hermes Agent | `hermes` | `harness.launch.hermes` | `harness-launch-hermes` |

Five spellings reach the same class, because the classifier matches on the
BASENAME of the first word: bare (`codex exec …`), absolute
(`/opt/homebrew/bin/codex …`), home-relative in either form
(`~/.local/bin/muse`, `$HOME/.local/bin/muse`), env-prefixed (`FOO=1 codex …`),
and the package runner (`npx @openai/codex …`, `npx codex`, with a version
suffix stripped). A spelling the basename cannot see through — `$MUSE_BIN`, a
wrapper script of another name — stays `hook-unclassified`, which is where it
was. `npx` matches the package spec EXACTLY: `npx codex-helper` is not a codex
launch, and everything `npx` did before it does still.

**A version or help probe is a read.** `--version`, `-V`, `--help`, `-h`, or a
lone `help` as the whole argv is `read.shell`, rule `harness-probe`: it prints a
string and starts nothing, and a session should be able to read a harness
version without spending a person's attention. A probe word beside other
arguments (`codex help me refactor this`) is a launch — the classifier cannot
know which of the two the binary will honour, and a session is the stricter
reading.

**What a grant of the class covers.** The launch, and nothing the launched
session then does. A harness runs its own tools OUTSIDE this gate unless that
harness's own adapter is installed and attested, so every file the inner session
writes, every command it runs and every request it makes happens where this
runtime cannot see it. That is why SPEC.md §7 says the family is never inferred
autonomous and why the reference proposal holds it at `manual`: a policy that
made it autonomous would have written itself out of the gate in one line. The
blessed Codex entry point is the confined [`approval codex
start`](codex-activation.md), which keeps its own class and is not a launch here.

**Muse carries a second hazard.** A Muse Code model id ending `-contributor`
trades price for permission to train on prompts and completions, so running one
over real code shares that code. The classifier cannot enforce a model choice —
the value is self-reported, and a session may pick one in its own UI where no
command line shows it — so it does the one thing it honestly can: it binds the
`--model` value in both spellings (`--model x` and `--model=x`) and gives a
contributor value its own rule id, `harness-launch-muse-contributor`, so a
prompt and a policy can both see it. This may only RAISE scrutiny. A `-standard`
id classifies exactly as no `--model` at all, because a self-reported field that
could lower scrutiny is one an agent would learn to write (SPEC.md §11.1
invariant 4).

`codex update` and `claude update` are unchanged: the `harness-update` row sits
above these and keeps `deps.upgrade`, since an upgrade swaps the binary that
hosts this hook. Every launch and probe rule is in `CODE_EXECUTING_RULES`, so
`APPROVAL_HOOK_REQUIRE_SANDBOX=1` still applies to them.

**A policy with no line for the family refuses the launch.** This one class does
not fall to `defaults.autonomy` the way every other unmatched class does: a
launch resolves only under a rule somebody wrote, `harness.launch.*` or
`harness.launch.NAME`, and a policy naming neither denies with
`hook-harness-launch-unruled`. Nothing is registered, requested or appended, and
the refusal names the line that would allow it.

That is SPEC §7's "never inferred autonomous", read at its strongest, and the
family needs the strong reading. Letting the new class fall to a `manual`
default would have made every harness launch grantable by a single tap in every
project whose defaults are manual, from the moment they upgraded, and what that
tap covers is a whole second agent whose own actions this gate never sees. A
capability that arrives by upgrade rather than by decision is not a capability
anybody chose. The same refusal applies on the `approval register` / `approval
request` path, as `harness-launch-unruled`, so a caller that declares the class
rather than having it classified meets the same door.

A probe is outside the family, so reading a harness version needs no opt-in.
This repository's lines are proposed in
`docs/proposals/harness-launch-2026-09.md`.

### Deleting a remote ref (APRV-352)

A `git push` that removes a remote ref is `vcs.ref.delete`, rule
`git-ref-delete`, with the ref names bound to the segment's `path` so an
approver is told what is about to disappear rather than being handed a class and
left to re-read the command. Every spelling lands there:

| command | class | bound |
|---|---|---|
| `git push origin --delete feature/x` | `vcs.ref.delete` | `feature/x` |
| `git push origin -d feature/x` | `vcs.ref.delete` | `feature/x` |
| `git push origin :refs/heads/x` | `vcs.ref.delete` | `refs/heads/x` |
| `git push origin :x` | `vcs.ref.delete` | `x` |
| `git push origin --delete a b c` | `vcs.ref.delete` | `a b c` |
| `git push origin feature :stale` | `vcs.ref.delete` | `stale` |
| `git push -ud origin feature/x` | `vcs.ref.delete` | `feature/x` |
| `git push --del origin main` | `vcs.ref.delete` | `main` |
| `git push --prune origin --all` | `vcs.ref.delete` (rule `git-push-prune`) | nothing |

"Every spelling" means every spelling git's own option parser accepts
(APRV-517). The classifier walks the argv the way git 2.50's `parse-options`
walks it over `git push`'s option table (`src/core/git-push-argv.ts`): a
short bundle carrying `d` (`-ud`, `-du`, `-dn`, `-do x`) is `-d`, a unique
prefix of a long option is that option (`--de` through `--delet` are
`--delete`, `--pru` is `--prune`, `--m` is `--mirror`), a value-taking option
consumes its value (`-o x`, `--repo x`), and a global option in front of
`push` (`git --no-pager push …`) does not shift the positionals. `--prune`
binds nothing, because the refs it removes are the ones a pattern no longer
matches on the remote, which the text does not show.

What that walk cannot read is never read as a plain push. An option git does
not know, an ambiguous abbreviation (`--d` could be `--delete` or
`--dry-run`), a value where none is taken, a missing value, a global option
the classifier does not read past, `--exec` / `--receive-pack` (the program
git starts for the far side, which runs on this machine for a local remote)
and `git --exec-path=…` are `opaque`. A word the shell may expand (`$B`, `"$B"`, a `$(…)`, a
glob, a brace expansion), and an assignment or global option in front of
`push` that steers git's configuration (`GIT_*=`, `HOME=`,
`XDG_CONFIG_HOME=`, `--git-dir=`, `--work-tree=`, `--config-env=`), are
`vcs.history.rewrite`, rule `git-push-unreadable`: any of them can hold
`-d`, `:main` or `+main`. Write the ref name out. The word scan the row made
before stays as a floor under the walk, so no command classifies looser than
it did.

It used to be `vcs.push.main`, which reads as "this reaches the trunk". In a
project that samples trunk pushes retrospectively that meant an irreversible
removal proceeded unasked and was looked at afterwards, and APRV-318 found 233
of them queued behind one command. The two acts are not the same: a push adds
commits somebody can still see, while a deletion removes the only name an
unmerged branch had, and the reflog that could find it again is on a server
nobody in the session can reach.

Three boundaries hold around it. A **force** push is still
`vcs.history.rewrite`, including one that also deletes, because moving shared
history is the stricter fact about the command. A **tag** deletion is still
`release.publish` — the name a release was published under is a release surface
however it is removed — and so is a bulk deletion that mixes a tag in. A
`--delete` naming **no ref at all** stays in the class with nothing bound: an
invocation whose targets cannot be read is the one that least deserves the
looser answer. A `--delete` whose ref is an unexpanded word (`--delete
$BRANCH`) takes the stricter `git-push-unreadable` reading above.

A policy that has no `vcs.ref.delete` line resolves the class by
`defaults.autonomy`, like any other class no rule matches, so adopting it is an
explicit act and shipping the class ahead of the line is safe in the strict
direction. This repository's line is proposed in
`docs/proposals/vcs-ref-delete-2026-09.md`.

### What the checkout says about a push (APRV-518)

Some pushes send what the repository's configuration says rather than what the
command line says, so the text alone cannot class them. Each of these was
proven on git 2.50.1 against a bare local remote
(`tests/git-push-remote-config.test.ts`):

- `remote.<name>.mirror` makes a refspec-less push to that remote a mirror
  push: every remote branch the checkout lacks is deleted and the rest are
  force-updated, `--tags` and `--all` included. `git remote add --mirror=push
  m <url>` followed by `git push m` deleted remote branches while it read as an
  implicit `vcs.push.main`.
- `remote.<name>.push` is the refspec list of a refspec-less push
  (`:refs/heads/x` deletes, `+…` forces), and a colon-less refspec on the line
  takes its destination and its force from the configured refspec that maps
  it: under `+refs/heads/lane:refs/heads/main`, `git push origin lane` is a
  forced update of the trunk.
- `HEAD` and `@` push the current branch, which may be main. They take no
  configured mapping.
- A colon-less word that names a local tag publishes the tag, and
  `push.followTags` / `push.recurseSubmodules` add tags or submodule trunks to
  an ordinary push.

The rules below close this.

**Writing `git remote` is `vcs.history.rewrite`** (rule `git-remote-write`),
the class of the mirror push it can arm. The read list is closed: `git remote`,
`-v` / `--verbose`, `show [-n] <name>…`, `get-url [--push] [--all] <name>`, and
`update [--no-prune] [<group>|<remote>…]` (a fetch, like `git fetch`). Every
other form (`add`, `rename`, `remove` / `rm`, `set-url`, `set-head`,
`set-branches`, `prune`, `update --prune`, an unknown subcommand, a word the
shell may expand where the subcommand or an `update` option goes) writes.
`git config` has no row, so a `git config remote.…` write stays `unclassified`
and refused, and `git -c remote.…=… push` is refused too.

**A write into a `.git` directory is `vcs.history.rewrite`** (rule
`git-dir-write`, the path bound). `printf '[remote "origin"]\n\tpush =
:refs/heads/lane\n' >> .git/config && git push origin` deleted `lane` on git
2.50.1 while it read as a workspace write and an implicit trunk push, and a
file under `.git/hooks/` runs on the next push. Any redirection target with a
`.git` path segment (any case), and any positional or `--flag=value` value of
a segment that is not a read (`tee`, `cp`, `mv`, `sed -i`, `rm`, `ln`, and
`curl -o` / `wget -O`, which otherwise read as `read.web`), takes the class.
Reads (`cat .git/config`), `.gitignore`, and prose with spaces in it are
unmoved. `rm -f .git/index.lock` is in the class too.

The rule follows a write past the literal text of its target. The classifier
follows the line's own literal `cd`, `pushd` and `popd` (absolute, `./` or
`../`, `~/`), so `cd .git && printf … >> config` and `cd .git/hooks && cp
/tmp/x pre-push` are `git-dir-write`, while `cd .git/.. && echo x > notes`
and `cd sub && echo x > notes.txt` are not; a `cd` it cannot follow (`cd
"$D"`, `cd -`, one behind `HOME=` or `CDPATH=`) moves nothing. A bare
redirection (`> .git/config`) takes the same rule. An option value attached
to its letter names a target as surely as a separate word: `curl
-o.git/config`, `wget -O.git/hooks/pre-push`, `cp -t.git/hooks`, `tar -C.git`
and their `--long=` forms. Before any other pass, the hook resolves every
write target where the disk lands it, from its own directory and every place
a `cd`, `chdir` or `pushd` before it may lead (a bare name is tried from each
directory and from each `CDPATH` entry of the hook's environment). It walks
the path one component at a time as the kernel does: `..` is applied to the
physical directory, and every symlink is followed whether or not its target
exists yet, so a dangling link into `.git/hooks` counts. A missing component
is applied as text, as the kernel applies it; any other failure (an
unreadable directory, a name over 255 bytes, a link loop) leaves the landing
unknown, and a sure write target (a redirection, any word of a file-write
segment, curl's `-o`, `--output` and `--output-dir`, wget's `-O`, `-P` and
its log file `-o` / `-a` / `--output-file` / `--append-output`, a value
letter at the end of a short cluster taking the next word, as in `curl -so
f`) whose landing is unknown is `git-dir-write`, while a word that is only a
possible target (a `curl -d` payload) is judged by its normalised text: a
`.git` segment, or a place within a known git directory. The pass adds its class beside the segment's own rather than in
its place, and every tail of an option cluster (`-vthooks`) is a candidate.
A landing inside a
git directory, the checkout's own as its `.git` file names it (a linked
worktree, a `--separate-git-dir`) included, is `git-dir-write`, and so is a
relative write from a hook whose own directory is inside one. A directory
change is followed only where its landing is certain, and then at both
landings: the logical one (the shell's default `cd -L` removes `.` and `..`
as text) and the physical one (`cd -P`). Every other change is unknown: `cd
-`, `cd +1` and `-1`, two operands, a word the shell may still change, `~user`,
one behind an assignment, and a relative or no-argument `cd` after the line
may have changed `HOME`, `CDPATH`, `OLDPWD` or `PWD`. Known limit: a relative
write after an unknown change is judged from the places the hook can name, as
0.4.8 judges it, and the hook says so in its notes. The strict answer would
move ordinary lines (`cd "$D" && echo x > f` is autonomous today), so it waits
for the owner.

Patterns, git's own options and the line itself count too. A glob or brace
target is read as a pattern: `.gi?/config`, `.[g]it/config` and
`.g{i,}t/config` name `.git` (a POSIX class in brackets may match anything,
and `*` or `?` never match a leading dot, so `cd *` does not), and the hook
expands a pattern on disk and walks each matching directory or link. Past
100,000 entries, or under a directory it cannot list, a sure target is
judged the strict way. git's own options that write a file are write
targets: `--output` of `diff`, `log`, `show` and every verb that takes it,
`apply --directory` and `--build-fake-ancestor`, `worktree add <path>`, and
`clone <dir>` and `--separate-git-dir`, read by any prefix of one letter or
more, as git's option parser reads `apply` and `clone`. `format-patch`,
`archive`, `bundle`, `init` and `config --file` have no row and stay refused.
A read-class command that names a file it writes takes the same rules for
that file: `sort -o` / `--output`, `uniq`'s second operand and `tree -o`;
its class is otherwise a read. A sed script is not parsed, since every
hand-written reading differs from BSD's or GNU's somewhere: a script with a
`w` or `W` anywhere may write, and the rest of each such line and every
word of the script are possible targets under the same rules, each judged
both as its literal text (sed expands nothing in a `w` name) and as a shell
word (the shell expands an unquoted script word first), a hit from either
counting. This Mac's
sed has no `e` command (GNU sed's runs a shell command); a script holding
one is judged by the same text rule and is otherwise a read.
A read whose only write is its redirection writes nothing through its own
words, so `cat .git/HEAD > /tmp/x` is a workspace write and only a
redirection into `.git` is `git-dir-write`. On a line that spells `.git` in
an assignment's value (a pattern counts), a command substitution or a quoted
string, a target that expands, or a relative one after a directory change
the text cannot place, is `git-dir-write`. At hook level a copy or move
whose source is a tree with a `.git` entry at its top (`cp -R /x/. .`,
`rsync -a /x/ .`) is too.

A substitution may spell `.git` in two more ways, and each counts as the
line spelling it. The first is git's own answer: a body that runs `git
rev-parse` with an option that prints the git directory or a path in it
(`--git-dir`, `--absolute-git-dir`, `--git-common-dir`, `--git-path`,
`--resolve-git-dir`, `--shared-index-path`, by any prefix of three
characters or more). So `cd "$(git rev-parse --git-dir)" && echo x >>
config` and `echo x >> "$(git rev-parse --git-path hooks)/pre-push"` are
`git-dir-write`, while `--show-toplevel`, `--short` and `--abbrev-ref` move
nothing. The other git commands whose output may name the git directory
(`git worktree list`, `git config --show-origin`, `git var`) are refused
inside a substitution already. The second is a spelling split across the substitution's edge: a
word whose literal text and a substitution's output can join into a `.git`
segment (`$(printf .gi)t`, `.g$(printf it)`, `$(printf .)git`, `.$(echo
g)it`). An output is read as any text, a `/` included, so the literal run
beside it is what decides: `out/$(date +%F).txt`, `$(pwd)/build/x` and
`v$(cat VERSION).tgz` cannot make `.git` and do not move. A body is read as
a line of its own, so either spelling one level down counts too, and a
script a shell wrapper runs (`bash -lc '...'`) reads its own text as well
as its line's. The backtick forms were refused before and still are. The
hook adds nothing here: the pure classifier already answers these lines,
and the disk pass leaves a segment it has raised alone.

Two more spellings count the same way. An ANSI-C quoted string whose
escapes decode to `.git` (`$'\x2egit'`, `$'.\147it/config'`), and a
substitution body whose escapes `printf` or `echo -e` may decode to it
(`"$(printf '\x2egit')/config"`). And the word a parameter expansion may
expand to (`${VAR:-.git}`, `${VAR-.git}`, `${VAR:=.git}`, `${VAR:+.git}`),
judged as an assignment's value is. `${VAR:?.git}` carries no value and does
not count, nor does a word with no `.git` (`${OUT:-build}`, `${TMPDIR:-/tmp}`).
These readings fail closed. A word holding `$'…'` is read quote by quote as
the shell reads it, its pieces decoded and joined (`$'\x2e'"g""i""t"`), and a
quote that does not close counts. What `printf` or `echo` prints is read from
the body's words with quotes removed: the format filled from its arguments,
escapes decoded, an argument the text cannot read an unknown output, and a
body's segments printed in turn (`$(printf .g; printf it)`). `printf` and
`echo` named by the system's path (`/usr/bin/printf`) are read the same way,
and also as an unknown output, as before they were read, so a body is never
read looser than that (`printf .g; /usr/bin/printf x` still counts). Any
other path whose last name is a printer (`/usr/bin//printf`,
`/bin/../usr/bin/printf`, `./printf`) may run the system's own, and what it
prints counts. `printf -v` and zsh's `print -v` set a variable to what
would be printed: the line then counts as spelling `.git`, so a target the
variable reaches counts (`printf -v d %.4s .gitfoo; echo x > "$d/config"`),
and in a body such a segment counts.
printf is read only when its format is a literal word using no conversion
but `%s`, `%b`, `%c` and `%d` (with flags, width and precision) and every word
after it keeps its place: a literal word, or a fully quoted plain scalar
whose whole text is one name (`"$SHA"`, `"${SHA}"`). Anything else counts
as naming `.git`: a quoted word whose text this lexer does not keep as the
shell's (`"\x2e""git"`, whose backslash it drops), a `\c` in any printf
or echo word (it stops all output: `printf %b '.g\cX'; printf it` is
`.git`), a format held in a
variable (`F=%.4s; printf "$F" .gitfoo`, `printf $F`), a length modifier
(`%.4ls`, which bash cuts as `%.4s`), `%q`, `%Q`, bash's `%(…)T`, a `%` the
parse did not take (`printf %`, `printf '%s%' a`; a `%%` is read), and a word that may become no word or several (`$u`,
`"$@"`, `${a[@]}`, `${!r}`, `{a,b}`, `*`), since it moves which conversion
takes the words after it (`printf '%.4s%.0s' $u .gitfoo` is `.git` when `u`
is empty). `echo` is read only when every word keeps its place and holds
no value the text cannot read, since zsh's `echo` decodes escapes without
`-e` (`X='\056git'; echo x > "$(echo "$X")/config"` lands in `.git`); `%b`
of such a value, zsh's `print` with one, an ANSI-C or locale word
(`$'.gitfoo'`) and a format whose escapes decode to a `%` count too. So
`"$(echo $(date +%F))"` asks, while `"$(cat $(date +%F))"` does not. Every operator
that transforms a value (removal, substring, replacement, case, `@`) counts,
on any parameter, a name the line sets included: so `echo x >
"${f%.txt}.log"` and `"${1%.md}.html"` are `git-dir-write`, while a length,
a plain `${f}`, an indirection and `:?` stay unknown values. zsh's
subscripts and modifiers count the same way: in braces any subscript but
`[@]` and `[*]` (`${f[1,4]}`, `${f[2]}`), and after an unbraced parameter,
special ones included, any `[` or a `:` then a letter or `&` (`$f[1,4]`,
`$f:r`, `$f:S/x/i/`, `$@:r`), as do zsh's flags before an unbraced name
(`$=f`, `$~f`, `$^f`); this also asks for `"$HOST:path"`. (Working the
result out exactly was tried and left out: each review round found another
shell corner.) `${!-.git}` is the default word of `$!`, read as the operator
it is; and a `${` that does not close counts. Inside an operator's word a nested
expansion is an unknown output, and a default word stands for its expansion
(`.g${A:-i}t`).

The cost of reading a line is bounded. Each word and each glob pattern is
walked once against the four characters of `.git` (or a file name), so a word
of 10,000 substitutions or a run of 1,000 `*` takes well under a second of
CPU. Past 1,024 glob characters one pattern segment is judged to name
`.git`. Substitution bodies are read for `.git` to 64 levels of nesting, and
a deeper body counts as naming it. Past 128 levels of nesting the line is
refused (`opaque`), where it used to run until the call stack gave out.

Known limits: a variable set in an EARLIER call, or a value built from
several expansions on the line (`A=.g; B=it; cd $A$B`), cannot be seen, so
`cd $VAR && echo x >> config` with `VAR` set before the call stays the
unknown-`cd` limit above; `git rev-parse` with its option passed in a
variable (`git rev-parse $OPT`) is read as a revision; two substitutions
whose outputs only together spell `.git` (`"$(printf .g)$(printf
it)/config"`) are not read, nor is an encoding a command decodes (`base64
-d`); a plain variable beside literal text (`.g$X`, `${!REF}`) is not read;
an
archive unpacked into the checkout (`tar -xf`, `unzip`) is judged by its
named directory only, not by what the archive holds; a git include file
(`~/.gitconfig.local`, a path named by `include.path`) is judged as an
ordinary file; a `sed -f` script file is not read. The push pass does not
read `core.hooksPath`.

**The hook reads the checkout before it answers a push.** After the pure
classifier, `refinePushRepo` (`src/cli/push-repo.ts`) re-reads every `git push`
segment under what the checkout says: `git rev-parse --git-common-dir`, `git
symbolic-ref --quiet HEAD`, `git config -z --get-regexp` over the mirror, push,
followTags and submodule keys, `git for-each-ref refs/tags
refs/remotes/origin/HEAD`, and the legacy `remotes/` and `branches/`
directories. It reads every directory the push may run in: the hook's own, and
each literal `cd` before it (a `cd` that fails leaves the shell where it was,
so both count; a bare relative name goes through `CDPATH` and is not
followed). The strictest answer wins. `git config` reads includes,
`includeIf` and a per-worktree `config.worktree` the way the push will.

It reads the checkout BEFORE the command runs, so it trusts that reading only
when nothing else on the line can change what git will read. Any segment
before the push that is not a read (a `git checkout` moves HEAD and flips an
`includeIf "onbranch:"`, `npm test` runs code, `printf … >> ~/.gitconfig`
writes the user file, a write to a path the shell expands), and, when the line
runs segments at the same time (`|`, `&`), any other segment that is not a
read, makes the push unreadable. An unreadable push its configuration decides
is `vcs.history.rewrite`; one whose refs are on the line is at least
`release.publish`, because `push.followTags` may be on by then; a push that
only deletes stays `vcs.ref.delete`. Push in its own Bash call to get the
checkout's real answer: `git add -A && git commit -m x` first, then `git push
-u origin lane`.

Writes to git's own configuration files outside a repository (`~/.gitconfig`,
anything under `~/.config/git/`, `/etc/gitconfig`) are `vcs.history.rewrite`
too (rule `git-config-file-write`), and a bare `GIT_*=` or
`XDG_CONFIG_HOME=` assignment is refused, as `HOME=` already was (APRV-521's
bare-assignment rule; its harmless words, such as `GIT_PAGER=cat`, still pass).

A tag can also appear on the line itself. A plain `git fetch` follows tags
(on git 2.50.1 it created a local tag), and `git tag`, `git pull`, `git
remote update` and a fetch into `refs/tags/` can make one, after the hook read
the checkout. So after such a segment a colon-less push word that is no local
branch is at least `release.publish` (rule `git-push-new-tag`): `git fetch
origin main:refs/tags/rel2 && git push origin rel2` published a tag while it
read as a branch push. A word that is a local branch keeps its answer, because
git refuses a source that is both a branch and a tag, and `HEAD` and `@` are
unaffected, so `git fetch && git push -u origin lane` is still a branch push.
The same holds for the source of a `src:dst` whose destination is not under
`refs/`: git gives such a destination the kind of its source (on git 2.50.1
`git push origin v1:plain` with a local tag `v1` created `refs/tags/plain`), so
a source that is a local tag, or no local branch after a segment that can
create a tag, makes the push at least `release.publish`.

Destinations are read the way git's ref DWIM reads them, in the pure
classifier too: `heads/main` is `refs/heads/main` (git tries `refs/<name>`
first, and `git push origin lane:heads/main` moved the remote trunk), the
comparison ignores case (`MAIN` is the same loose ref as `main` on a
case-insensitive filesystem), `tags/x` on either side is a tag, and the
branch `refs/remotes/origin/HEAD` names is a trunk beside main and master when
the hook can read it.

Letter case never loosens any of these rules, because APFS and the default
macOS volume fold case. Where git opens a file by the name on the line, the
fold is real: `git push OLD` opens a legacy `remotes/old` (on git 2.50.1 it
deleted a remote branch through it), and `git push origin head` pushes the
current branch. So a legacy remotes file's name and `HEAD` are compared
without case, as are the `.git` segment of a write target and the names of
git's configuration files. The `refs/`, `heads/`, `tags/` and `remotes/`
prefixes of a destination and a local tag's name are compared without case
too (`lane:refs/HEADS/main` and `lane:HEADS/MAIN` read as the trunk push,
`TAGS/v1`, and `V1` beside a local tag `v1`, as a tag); git 2.50.1 refused
those spellings or pushed another ref, so the stricter reading costs nothing
(`tests/command-class-remote-config-case.test.ts` prints what git did). A
command word in another case (`GIT push`, `git REMOTE add`, `CD sub`) has no
row and is refused. A remote's own name is compared exactly, because git
compares it exactly: `git push M` does not use a mirror configured for `m`.

| what the checkout shows | class | rule |
|---|---|---|
| the push may use a mirror remote | `vcs.history.rewrite` | `git-push-config-mirror` |
| a refspec-less or colon-less push, under configured push refspecs | the class of those refspecs | `git-push-config-refspec` |
| a colon-less word that names a local tag | `release.publish` | `git-push-local-tag` |
| `push.followTags` on | `release.publish` | `git-push-config-tags` |
| submodule recursion on | `vcs.push.main` | `git-push-config-submodules` |
| `HEAD` / `@` on main, master, the branch `origin/HEAD` names, or detached | `vcs.push.main` | `git-push-head` |
| `HEAD` / `@` on any other branch | `vcs.push.branch` | `git-push-branch` |
| a legacy remotes file the push may use (its name compared without case), a `cd` it cannot follow (`cd "$D"`, `cd -`, `cd sub`, `pushd`), an earlier non-read segment or a concurrent one, or a checkout git cannot read, for a push its configuration decides | `vcs.history.rewrite` | `git-push-config-unreadable` |
| the same, for a push whose refs are on the line (`lane:lane`, `HEAD`) | `release.publish` or stricter | `git-push-config-unreadable` |

Without a checkout to read, the pure classifier reads `HEAD` / `@` as the trunk
(`git-push-head`), because the text cannot show it is not main. A directory
that is not a repository at all adds nothing: git refuses the push there for
the same reason `rev-parse` did. Every answer is at least as strict as the
pure classifier's, with one exception, and it is the answer the classifier
gave before this task: a `HEAD` / `@` that every directory shows to be a
feature branch is that branch's `vcs.push.branch`.

#### What it costs, and the way round

In this repository's policy `vcs.history.rewrite` is human-only, so each of
these is denied to an agent and needs a person to run it:

- a push on the same line as an earlier segment that is not a read, such as
  `git add -A && git commit -m x && git push -u origin lane`: the commit may
  change what git reads, so the push is unreadable, and `lane` is a name a
  configured refspec could map;
- every `git remote` form outside the read list: `add`, `set-url`, `rename`,
  `remove`, `set-head`, `set-branches`, `prune` and `update --prune`;
- any write into `.git`, such as `rm -f .git/index.lock` after a crashed git
  process or `cd .git && rm index.lock`, and any write to `~/.gitconfig`,
  `~/.config/git/` or `/etc/gitconfig`.

A push after a fetch of a word that is no local branch (`git fetch && git push
-u origin new-branch`) is `release.publish`, manual here; git refuses that push
anyway unless the word is a tag.

The way round for an agent is the push in its own Bash call. `git add -A &&
git commit -m x` first, then `git push -u origin lane` alone: the hook reads
the checkout, finds no mirror or push refspec and a feature branch, and the
push keeps its `vcs.push.branch`. A remote change, a `.git` write or a git
config file write has no agent spelling; a person makes it.

#### Beside the no-rule abstain

Under `defaults.unclassified_command: abstain` (the table at the top of this
page) a segment no built-in rule covers stands in as `unclassified` and the
harness decides, but only when every other segment is a read. None of the
rules above can be bypassed that way:

- the push-repository pass counts only `read.*` as a read, so a no-rule
  stand-in before a push, or beside it under `|` or `&`, makes the push
  unreadable;
- a line with a mutating `git remote`, a write into `.git` or into a git
  configuration file, or a push carries a class that is not a read, so it
  keeps the deny rather than abstaining (`railway status && git remote add
  --mirror=push m <url>` abstained on 0.4.8, while `git remote add` was
  `read.vcs.remote`);
- `git config remote.…` and `git config push.…` have no row and stay refused:
  `git` is a binary the rule table knows, so its unlisted subcommand never
  stands in.

### Rewriting unpublished history

`vcs.history.rewrite` guards SHARED history: a force push, a rebase of a branch
someone else has pulled, an amend of a commit that is already on the remote. An
agent amending its own unpushed worktree branch destroys nothing anyone can
observe, so pricing that at a human's attention spends the audit budget on a
non-event.

The classifier stays pure and keeps answering `vcs.history.rewrite` from the
text alone. The hook then applies one impure refinement, in the directory it
runs in, to any segment classified `vcs.history.rewrite` by a marked (†) rule:

| git state | `git commit --amend` | `git rebase` / `reset --hard` / `filter-branch` |
|---|---|---|
| branch has no upstream | `vcs.commit.branch`, rule `rewrite-unpublished` | `vcs.commit.branch`, rule `rewrite-unpublished` |
| upstream set, HEAD not reachable from it | `vcs.commit.branch`, rule `rewrite-unpublished` | `vcs.history.rewrite` |
| upstream set, HEAD reachable from it | `vcs.history.rewrite` | `vcs.history.rewrite` |
| the default branch (`main`, `master`, or whatever `refs/remotes/origin/HEAD` names) | `vcs.history.rewrite` | `vcs.history.rewrite` |
| detached HEAD, not a repository, no git, any git failure | `vcs.history.rewrite` | `vcs.history.rewrite` |

Only two cases downgrade, then: a branch with **no upstream at all**, and an
**amend whose HEAD is not yet on the upstream**. A rebase or reset names a base
the text cannot resolve, so on a branch that has published anything it may be
rewriting published commits and stays a rewrite. Everything push-side
(`git push --force`, `--force-with-lease`, a `+refspec`) stays
`vcs.history.rewrite` whatever the branch state is.

The queries are `git rev-parse --abbrev-ref HEAD`, `git symbolic-ref
refs/remotes/origin/HEAD`, `git for-each-ref --format=%(upstream:short)
refs/heads/<branch>`, and `git merge-base --is-ancestor HEAD <upstream>`. Every
one of them failing, or answering ambiguously, leaves the class alone.

`approval hook classify` runs the same refinement in the same directory, so what
it prints is what the hook decides, and a refined segment shows the rule name
`rewrite-unpublished`. When the hook refines, its
`permissionDecisionReason` says so.

### GitHub metadata on your own remote

`network.call` exists for the calls whose whole purpose is that something
leaves: a webhook, an email, an arbitrary POST. In this repository's log, 52 of
those questions between 2026-08-17 and 2026-09-05 produced 48 approvals, and
three forms account for the bulk of them: `gh api graphql` queries, `gh pr
update-branch` and `gh run rerun`, all aimed at the repository the checkout
already tracks. Asking GitHub a question about your own pull request, or telling
it to redo bookkeeping about work you already pushed, is not the act the class
was written for, and it had no class of its own to be granted through. APRV-268
gives it one, `vcs.remote.meta`, beside `read.vcs.remote` and `vcs.pr.open`.

**Exactly three forms**, and no wider:

| form | condition |
|---|---|
| `gh pr update-branch` | the checkout's own repository |
| `gh run rerun` | the checkout's own repository |
| `gh api graphql` | the checkout's own repository, and a document carrying no `mutation` anywhere, not read from a file (`-f query=@doc`, `--input`) |

Every one of those classified `network.call` before APRV-268. Nothing that
already read moves: `gh pr view`, `gh pr list`, `gh pr checks`, `gh pr diff`,
`gh pr status`, `gh run view`, `gh run list`, `gh run watch`, `gh issue
view/list`, `gh repo view` and a plain `gh api` GET all stay `read.vcs.remote`.
That restraint is deliberate. `vcs.remote.meta` is undeclared until a policy
ceremony names it, and an undeclared class falls to the manual default, so
moving a read onto it would RAISE the friction on the commonest commands in the
repository rather than lower it.

**The target must be the checkout's own repository**, which means gh's DEFAULT
repository resolution, reading the repository off this checkout's git remotes.
The classifier is pure and cannot resolve a remote, so it cannot tell
`-R approval-md/approval-md` from `-R someone/else`: **any** `-R`, `--repo` or
`--hostname` makes the invocation foreign and it keeps the class it had before.
So does any `$VAR` or `$(…)` in the argv, because one of the words the
classifier cannot see could be a `--repo`.

`pr update-branch` and `run rerun` are mutations, and are included because what
they change is GitHub's bookkeeping about work already pushed (a branch's
merge-base, a re-run of a workflow that already ran), with no content of the
operator's authorship leaving the machine.

Everything else is untouched. `gh pr create` stays `vcs.pr.open`, `gh pr merge`
stays `vcs.push.main`; `gh release`, `gh gist`, `gh secret`, `gh auth`,
`gh workflow`, a `gh api` with a method or a body, a graphql document carrying a
`mutation`, and every `curl` that is not a plain GET stay where they were.

### Packing, unpacking and hashing

A release verification is mostly reading: pack a tarball, list what is in it,
unpack it somewhere disposable, hash a file, decode a base64 blob, ask a binary
its version. Every one of those commands was `unclassified` until APRV-397, so
every one of them was denied, and the verifier that met that wall on 2026-09-20
did the work anyway by fetching the tarball with `curl` and parsing it in a
script. A gate that refuses the legible spelling and leaves the illegible one
open has made the session less inspectable rather than safer.

The rows above are the repair, and they share one rule: each command either
reads what it names or writes into a destination it names, and the destination is
in the text.

| the command names | class |
|---|---|
| a relative destination, or none at all (the working directory) | `files.write.workspace`, the row's own rule |
| a destination strictly under a scratch root the caller resolved | `files.write.workspace`, the row's own rule |
| an ABSOLUTE destination anywhere else | `files.delete.out_of_scope`, rule `packaging-write-out-of-scope`, destination bound |
| a destination holding `..`, or one whose expansion is not in the text (`$DEST`, a glob, `~`) | `files.delete.out_of_scope`, rule `packaging-write-out-of-scope` |
| a destination flag present with nothing readable after it | `files.delete.out_of_scope`, rule `packaging-write-out-of-scope`, nothing bound |

That is the arithmetic the delete rule below already uses, against the same
roots, and it is reused rather than reinvented on purpose. Three consequences are
worth stating plainly.

**The class is a `files.delete.*` one, and that is deliberate.** Minting
`files.write.out_of_scope` would have been the one change here capable of
loosening something: a class no policy names resolves by `defaults.autonomy`
(SPEC.md §7), so in a deployment whose defaults are permissive a brand-new name
arrives autonomous, while `files.delete.out_of_scope` is held at `manual` by the
reference policy and by this repository's. The name also describes the act:
unpacking an archive over a directory overwrites whatever it finds there.

**An absolute destination is out of scope even inside the checkout.** The
classifier holds no workspace root, and the read roots it does hold are a read
notion that must not become a write authorization. `tar -xzf pkg.tgz -C build`
is a workspace write; `tar -xzf pkg.tgz -C /Users/you/project/build` is a
question. This is exactly the strictness `rm` has had since APRV-267.

**A write destination gets a disk pass too, since APRV-402.** It used to be the
one rule of the three answered from the text alone, so a relative or
scratch-rooted destination that reached outside the roots through a SYMLINK
classified as the workspace write the text described: `cp x build/y`,
`tee build/y`, `mkdir build/y`, `tar -x -C build` and
`npm pack --pack-destination build` were all autonomous with `build` pointing
anywhere at all. The hook now re-reads each destination the same way it re-reads
a delete target and tightens:

| the hook finds | class |
|---|---|
| the destination's nearest existing ancestor resolves and stays under the working directory or a scratch root | `files.write.workspace`, the rule's own |
| a symlink in the path resolves the destination out of every root | `files.delete.out_of_scope`, rule `write-out-of-scope-resolved` |
| nothing on the path resolves, or the segment cannot be re-read | `files.delete.out_of_scope`, rule `write-out-of-scope-resolved` |

The roots are the resolved working directory plus the same scratch roots the
delete rule uses, so the two rules cannot disagree about where the agent's
scratch is. The read scope is deliberately NOT among them: a read notion must
not become a write authorization, which is the same sentence the paragraph above
makes about the classifier. The pass reads every argument that is not spelled as
a flag, plus the value half of `--opt=value`, which reaches `-C`, `-o`, `-out`
and `--pack-destination` without a second copy of the classifier's flag table.
It covers the `workspace-write` row and the six packaging answers; `rm` of a
relative path in the workspace and a shell redirect into one still answer from
the text.

It resolves the argument as written and performs no shell expansion, so
`cp x ~/Desktop/y` and a glob destination are still the workspace writes the
text describes. Like the other two passes it can only ever narrow, which is what
lets `approval hook classify` and the hook itself share it.

`tar` has one more answer of its own: a `tar` whose MODE is not in its words
(`tar -f pkg.tgz`, with no `-t`, `-x` or `-c` anywhere) is `hook-opaque`. The
old-style bundle is read, so `tar tvf pkg.tgz` and `tar xzf pkg.tgz -C build`
classify as the listing and the extraction they are; a bundle carrying both
value-taking letters (`-xzCf`) is refused, because which following word feeds
which letter is tar's own option order rather than anything in the text.

### Deleting scratch

`files.delete.out_of_scope` exists to hold a delete that leaves the workspace.
In this repository's own log every one of those questions between 2026-08-17 and
2026-09-05 was an agent removing the temp directory it had just made: eleven
approved, two expired, thirteen interruptions and no decisions. `rm` of the
agent's own scratch is not a decision, so APRV-267 gives it a class of its own,
`files.delete.scratch`, a sibling of `files.delete.out_of_scope` rather than a
replacement for it.

The rule has two halves, and both must say yes.

**Text (pure, in the classifier).** Every target of the `rm` must be an absolute
path, hold no `..` segment, hold nothing the classifier cannot read (`$VAR`, a
glob, `~`), and be a STRICT descendant of a scratch root the caller supplied.
All of them, not some: a command removing one scratch file beside one real one
is not a scratch delete. A root is never under itself, so `rm -rf /tmp` does not
qualify. With no roots supplied, nothing qualifies and the answer is exactly
what it was before this rule existed.

**Disk (impure, in the hook).** The hook resolves the roots and then re-checks
each target, tightening back to `files.delete.out_of_scope` (rule
`rm-scratch-rejected`) on any doubt at all:

| the hook finds | class |
|---|---|
| the target's nearest existing ancestor resolves, stays under a root, and no `.git` sits at or above the target up to that root | `files.delete.scratch`, rule `rm-scratch` |
| a symlink in the path resolves the target out of every root | `files.delete.out_of_scope`, rule `rm-scratch-rejected` |
| a `.git` at or above the target: a checkout living inside the temp root | `files.delete.out_of_scope`, rule `rm-scratch-rejected` |
| nothing on the path resolves, or the segment cannot be re-read | `files.delete.out_of_scope`, rule `rm-scratch-rejected` |

The roots are `CLAUDE_SCRATCHPAD_DIR` and `CLAUDE_CODE_SCRATCHPAD_DIR` when a
harness exports them (none does today: Claude Code names the session scratchpad
in its system prompt and nowhere else), plus `os.tmpdir()` and the fixed temp
roots `/tmp`, `/private/tmp` and `/var/tmp`. Each is realpath'd, and three
guards mean no value an agent could reach can widen the class: a root must
resolve to a real directory, must clear the depth floor, and must not contain
the directory the hook runs in.

The depth floor is two path segments, so `/` can never be a scratch root even
from a poisoned `TMPDIR`, and neither can `/etc` or `/home`. The three fixed
temp roots are exempt from it, because on Linux `os.tmpdir()` IS `/tmp`, one
segment, while on macOS the same directory resolves through the `/tmp` symlink
to `/private/tmp` and clears the floor by accident of layout. The exemption is
keyed on the resolved value being one of those three compiled-in names, so a
reported value still has to resolve to a directory that is already a root.

`approval hook classify` runs both halves in the same directory, so what it
prints is what the hook decides.

### The read scope

`read.file.out_of_scope` (APRV-347) is the read-side mirror of the delete rule
above. Before it, writes and deletes were path-scoped and reads were not, at any
layer: every shell reader classified `read.shell` with no path bound, and `Read`,
`Glob` and `Grep` were answered `allow` before classification ran. A policy could
say a great deal about what an agent may write and nothing at all about what it
may see.

**The roots.** The GATE ROOT (the directory holding the policy file this hook
resolved), the session scratchpad, and the system temp root. They are the same
roots the delete rule computes, with the same three guards, plus the gate root
at the front. A policy may WIDEN them and may not narrow them:

```yaml
read_scope:
  roots:
    - /opt/reference-corpus   # absolute, taken as written
    - ../vendor               # relative, resolved against the gate root
```

The gate root is the whole of the feature for a single-project session. An agent
working in `~/dev/muse` under a `~/dev/muse/APPROVAL.md` has `~/dev/muse` as its
gate root, so every sibling under `~/dev` is out of scope with no grammar at all.

**Text (pure, in the classifier).** For a reader the table knows — `cat`, `head`,
`tail`, `grep`, `rg`, `ls`, `find`, `sed`, `wc`, `stat`, `file`, `diff`, `du`,
`sort`, `uniq`, `cut`, `jq`, `tree`, the checksum tools, and (since APRV-397)
`tar`, `gunzip`, `base64` and `openssl` in their READ forms — the classifier
works out which words are paths (all positionals for most; everything after the
pattern for `grep`, `rg`, `sed` and `jq`, unless the pattern came in through
`-e` or `-f`, in which case all of them; everything before the first primary for
`find`) and answers only what the text settles: an ABSOLUTE target outside every
root is `read.file.out_of_scope` (rule `read-out-of-scope`), and a target whose
expansion is not in the text (`$VAR`, a glob, `~`) is too (rule
`read-unreadable-path`). A relative target means nothing without a working
directory, so it is left alone for the disk pass. `echo`, `printf`, `basename`,
`dirname`, `readlink`, `realpath`, `test`, `which` and `pwd` are NOT scoped: they
take a path without opening it, or their positionals are not paths at all.

**Disk (impure, in the hook).** Every remaining `read.shell` segment is re-read
against the hook's OWN directory, resolving the nearest existing ancestor and
re-appending the tail, exactly as the delete rule does. It tightens and never
loosens (rule `read-out-of-scope-resolved`):

| the hook finds | class |
|---|---|
| every target resolves and lands inside a root | `read.shell`, rule unchanged |
| a relative target resolves out of every root (`cat ../other/x`) | `read.file.out_of_scope` |
| a symlink inside a root resolves out of it | `read.file.out_of_scope` |
| nothing on the path resolves | `read.file.out_of_scope` |
| the command names NO target (`ls`, a piped `grep needle`) | checked against the working directory |

**The read tools.** `Read`, `Glob` and `Grep` are gated by the same roots, from
the path in `file_path`, `notebook_path` or `path`. A call naming no path at all
keeps the `is not a gated tool` allow it has always had: `Glob` and `Grep`
default to the workspace, and a path the harness did not send is not one this
runtime may invent. The bytes a grant binds are `{tool, rule, file, input}` with
`file` RESOLVED, so a grant over one spelling cannot be spent on another.

**Registering it.** The read gate only sees a tool call the harness sends it, so
add the three tools to the `PreToolUse` matcher when you want it:

```json
{ "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|Read|Glob|Grep" }
```

This is left out of the matchers under [Installing it](#installing-it) on
purpose, and the reason is cost rather than doubt. A read is the most frequent
tool call a session makes, and every matched call is a Node process start. The
hook keeps that as cheap as it can — an in-scope read is answered before the
policy is loaded, before the log is read and before the window is looked up,
because `read_scope` can only widen the roots and a target already inside the
built-in ones is inside the effective ones whatever the policy says — but a
process is still a process. Register the three tools when the scope is worth
that, and leave them out when it is not.

**What it does not reach.** A read performed by a tool this runtime has no name
for, a read inside code the session runs (`node script.mjs` opening whatever it
likes), and a read by any process the harness did not route here. The classifier
is a gate on what is ASKED for. For custody over what a process CAN open, the
Seatbelt read jail in [docs/sandboxed-exec.md](./sandboxed-exec.md) denies file
reads by default and opens the same roots.

### Tools the adapter does not know (APRV-499)

The adapter knows `Bash`, the four file tools and the three read tools. Every
other tool a session calls, `WebFetch`, `Task`, `TodoWrite` and every MCP tool
(`mcp__<server>__<tool>`) among them, used to be answered `allow` with "is not a
gated tool" and no record. Two policy keys now say what happens to those calls,
and adding an app to a session needs a policy line rather than a release of this
runtime:

```yaml
# an excerpt of the approval-policy block
defaults:
  autonomy: manual
  unmapped_tool: record          # or ask; absent = not gated, no record

classes:
  marketplace.*:                 { autonomy: manual }
  marketplace.app.read:          { autonomy: autonomous }
  marketplace.contextsling.publish: { autonomy: manual }

tools:
  - match: mcp__contextsling__publish
    class: marketplace.contextsling.publish
  - match: "mcp__contextsling__*"
    class: marketplace.app.read
```

- **`tools` is an ordered list, and the first match wins.** `match` is compared
  against the whole tool name, case-sensitively; `*` is the only wildcard and
  matches any run of characters, including none. Put the narrow line first:
  above, `publish` takes its own class and every other tool of that server is a
  recorded read. Swap the two lines and the glob claims `publish` too.
- **The adapter's own tables come first, always.** A `tools` entry is consulted
  only for a call that `Bash`, the file tools and the read tools do not claim, so
  a catch-all `- match: "*"` reaches `WebFetch` and never reaches `Bash`. Those
  tables read the call's arguments, and an entry reads only its name.
- **Every `class` must be declared.** It has to be an exact key of `classes` or
  sit under a trailing family key (`marketplace.*` covers
  `marketplace.contextsling.publish`). An undeclared class, a `match` with `**`
  or a character outside letters, digits, `_`, `.`, `:` and `-`, a wildcard in a
  `class`, two entries with the same `match`, or an entry naming
  `harness.tool.unmapped` makes the whole policy fail to load, and every class is
  then `manual`. Under a policy that does not load, a tool the adapter does not
  know is refused `hook-policy-unavailable` like every gated call, instead of the
  old allow: a mapping the runtime cannot read is not evidence that a tool is
  unmapped. The refusal lists the first entries at fault and the repair (fix
  them, then `approval policy attest`).
- **"Not a gated tool" is believed only of the attested policy.** A tool the
  adapter does not know is allowed unrecorded only when the policy loads, maps
  nothing for it, declares no `unmapped_tool`, and is byte-for-byte the policy
  a human last attested. An edited or never-attested file is refused
  `hook-gate-refused:policy-not-attested` for these calls exactly as it is for
  `Bash`, so deleting a `tools` line or the `unmapped_tool` key on disk
  loosens nothing until a human attests the edit. This costs one verified read
  of the log per such call (resumed behind the daemon's snapshot where there is
  one). Under an open window, a policy that does not load or is not attested
  cannot vouch for a tool either: the call is recorded as `gate.bypassed` under
  `harness.tool.unmapped`.
- **`defaults.unmapped_tool` covers what no entry claims.** `record` classifies
  the call `harness.tool.unmapped`, which resolves `autonomous` when no `classes`
  rule matches it: the call proceeds and leaves an `execution.started` carrying
  `harness_tool` (the tool name) and the hash of `{tool, input}`, so the
  arguments never reach the log. `ask` resolves the same class `manual`, so the
  call waits for a human, and the request carries the whole call as its
  payload. A `classes` line for `harness.tool.unmapped` decides it instead
  (`supervised-retro` to sample the recorded calls, `human-only` to refuse them).
  Absent, which is every policy written before the key existed, nothing changes:
  allowed, not recorded.
- **A mapped call is an ordinary gated call.** Its payload is `{tool, input}`, its
  start or request is under the entry's class, and every start it writes
  (autonomous, supervised, or the spend of a human's grant) records
  `harness_tool` too, since several tools may share one class. A mapped start
  is charged like any autonomous start: `daily_actions` counts it, and a run of
  its failures counts toward the loop floor.
- **A record-only unmapped start is a record, not an action** (ruling H1). A
  `harness.tool.unmapped` start no human granted is not counted by a global
  `daily_actions` budget and is not refused by a spent one, and its failures
  and completions are invisible to the loop floor. A granted one (`ask`) counts
  like any approved action, and a `limits` block on a rule matching the class
  still meters it. The floor still ROUTES an unmapped call to a human once other
  calls have tripped it. The exemption needs a harness start carrying
  `harness_tool`, which the gate writes only after checking the name against
  the attested mapping; a task that merely declares the class gets none.
- **`harness.tool.unmapped` belongs to the hook.** Only the hook may declare it.
  A task envelope, `approval propose` or an HTTP registration naming it is
  refused `envelope-invalid`, and `approval run` refuses a key declared under it
  (`harness-executed`), so the autonomy `record` gives the class reaches only the
  calls the hook itself found unmapped.
- **A tool name the record cannot carry is refused by name.** Under a mapping or
  an unmapped default, a name outside 1 to 256 of letters, digits, `_`, `.`,
  `:` and `-` is refused `hook-io` with `tool-name-invalid` before anything is
  appended.
- **A tool name is only as trustworthy as the configuration that named it.** An
  entry trusts that `mcp__contextsling__*` is the server the operator
  installed. An agent able to write the MCP configuration could register a
  server under a name a looser entry claims, so put that file under
  `protected_paths` (`.mcp.json` is not a built-in protected path) or keep
  the loose classes for tools whose server the human controls.
- **The matcher decides what reaches the hook at all.** Claude Code runs this
  hook only for the tools the `PreToolUse` entry's `matcher` names, and the
  installed matcher names the five gated tools. To gate MCP tools, widen it: add
  `|mcp__.*` for every MCP tool, or match every tool, and register the same
  matcher on `PostToolUse` so recorded starts are closed. Every matched call is a
  process start and, for a tool the adapter does not know, one policy load.

The Agent Village's resident template sets `unmapped_tool: record`, so every
tool call a resident's agent makes is on the record from the first day, and an
installed app adds its own `tools` lines and classes as a settings change the
resident attests.

### What the approver reads (APRV-124)

The prompt binds to the payload, and the payload is the thing being done, whole.
A `summary` is a headline and may be ellipsized; the FULL PAYLOAD block never is.

| tool | payload the grant binds to |
| --- | --- |
| `Bash` | `{command, cwd}` — the complete command line, not the headline |
| `Edit` | `{tool, rule, file, before, after}` (plus `replace_all` when the call sets it) |
| `Write` | `{tool, rule, file, content}` |
| other file tools | `{tool, rule, file, input}`, the tool input verbatim |

An `Edit` or a `Write` renders on the phone as a diff (removed lines `-`, added
lines `+`), so the human approves the change rather than the fact that a file
was touched. The diff is the whole rendering (APRV-162): it shows every byte of
the payload or the payload is not a file change at all, so it never folds and
carries no canonical-JSON copy of itself. A change too long for one screen
arrives as several messages, never as a shortened one.

A `Bash` command renders over the lines it really has, with `cwd` on its own
line beneath it and the store path of the exact bytes under that (APRV-126).
Showing a real line break as a line break raises the question of what a
*literal* backslash-`n` should look like, and the answer is that it is marked:
`«\n»` is the two bytes, a line break is a line break, and no two payloads
render the same way. The block says `the hash binds the RAW BYTES, not this
view`, and a long command renders whole, over as many messages as it takes.

`rule` is the tier of a protected-path touch, on the class the path itself selects:

- `protected-path` — the target is the LIVE checkout's file;
- `protected-path-proposal` — the target resolves inside
  `<primary>/.claude/worktrees/<name>/`, so the edit is a branch proposal and
  the merge that makes it real is separately gated;
- `protected-name-elsewhere` — the target resolves outside the gated checkout
  altogether (a scratchpad `APPROVAL.md`, a demo fixture): a file named like a
  policy file, gated because a protected name is protected wherever it sits.

The tier is resolved from the hook's own process view (`git rev-parse
--git-common-dir`, then the real paths), never from the `cwd` the harness sends,
and it fails closed: anything not provably inside an agent worktree and not
provably outside the checkout is live-tier. It changes no policy semantics —
every tier resolves exactly as the path's own protected class resolves — only what the prompt
says.

## Opening the gate to debug it (APRV-214)

A hook that fails closed on every axis strands the session that would fix it:
an unattested policy, a drifted attestation, a hung daemon, or a dark channel
denies every command, including the ones a human would use to find out why.
The escape is a window, and only a human can open one:

```
approval gate open --for 30m --reason "debugging the protected-path tier" --as human:carter
```

The verb prints what the window will do and reads one line. Only a typed
`understood` opens it; anything else, an end of input included, refuses
`gate-confirmation-mismatch` and appends nothing. stdin has to be a terminal
and there is no `--yes`: a Claude Code Bash tool has no terminal, which is one
of the two locks. The other is classification: `approval gate open` and
`approval gate close` are `policy.core`, so a hook that is on denies an agent
the ceremony with `hook-class-human-only`. `approval gate status` stays
pass-through.

The state is the log. `gate open` appends `gate.opened` (human actor, runtime
`ts`, `expires_at` derived from the duration, default 30m, cap 24h), and
`gate close` appends `gate.closed` naming it. Expiry appends nothing. There is
no flag file: a file the hook read on its own would let anything able to write
it act as the human.

While a window is open the hook reads it from the verified log before it loads
the policy, so every policy-side failure is bypassed. Each gated tool call is
still classified, then recorded as `gate.bypassed` (the window's seq, the tool,
the classes, a bounded summary and the payload hash), and only then allowed:

```
{"permissionDecision":"allow","permissionDecisionReason":"gate-open: vcs.push.main bypassed by the window opened at seq 41 by human:carter (expires 2026-09-02T11:14:02Z); recorded as gate.bypassed seq 57"}
```

with a banner on stderr every time:

```
!! APPROVAL GATE OPEN — this command was NOT approved !!
   window seq 41, opened by human:carter, expires 2026-09-02T11:14:02Z
   reason: debugging the protected-path tier
   classes: vcs.push.main; recorded as gate.bypassed seq 57
   close it with `approval gate close`
```

Three things the window does not reach:

- `log.mutate`, unconditionally, and any class the policy resolves to
  `human-only`: both deny `hook-class-human-only` as they do with the gate
  closed. Under a policy that does not load nothing resolves, so only the
  `log.mutate` refusal applies there, and the allow reason says the policy
  did not load.
- A command the classifier cannot read (`hook-opaque`, `hook-unclassified`,
  `hook-unparseable`). The window bypasses the policy, and a command the hook
  cannot read is one it cannot show to be neither of the above.
- A log it cannot reach or cannot verify. The window is derived from verified
  records, so `hook-log-unreachable` and `hook-io` fire exactly as before, and
  an append that fails denies `hook-gate-refused:append-failed` rather than
  allowing with no record.

`approval status` reports the window and goes unhealthy for as long as it is
open, and any check keyed on `healthy` (doctor, CI) goes red with it. Close it
early with `approval gate close`; nothing bypassed under it was charged to a
budget or entered in the retrospective sample, because none of it was
authorized, only recorded.

**The window a call was decided under is the window it records (APRV-294).** The
hook derives the window once, near the top of the invocation, and hands that
verified read to the append, so the same records answer "is a window open" and
"which head does this record chain onto". A window that ends in between (a human
closes it, it lapses, a later `gate.opened` supersedes it) is refused
`hook-gate-refused:gate-window-closed`, naming the `gate.closed` seq or the
expiry that ended it. That is a different fact from
`hook-gate-refused:gate-not-open`, which says there was no window to begin with,
and on 2026-09-07 the second was printed for the first: a call decided under an
open window was told that no window is open. Nothing is appended on either, the
command did not run, and neither refusal is an execution, so no loop-safety
streak accrues (SPEC §10.2); the retry goes down the ordinary gated path.

## Deny reasons

The `permissionDecisionReason` is `<code>: <detail>`, and the codes are frozen in
`HOOK_DENY_CODES`:

| code | meaning |
|---|---|
| `hook-unclassified` | no rule covers some segment of the command |
| `hook-class-human-only` | some class of the command resolves to `human-only`: the policy reserves it to human hands, so the command is denied outright and no gate lifecycle is opened. Nothing is registered, requested or appended, and a person runs the command instead. The gate's own code for the same fact is `class-human-only`, which the detail names |
| `hook-harness-launch-unruled` | some class of the command is in the `harness.launch.*` family and this policy names no rule for it (APRV-354). The family resolves only under an explicit rule and never under `defaults.autonomy`, so a launch arrives exactly as refused as it was before the family existed until an operator opts in. Nothing is registered, requested or appended. The gate's own code, for a class a caller DECLARES rather than one classified from a command line, is `harness-launch-unruled`. The repair is a line in `APPROVAL.md`, which is what makes it the opposite of `hook-class-human-only` |
| `hook-opaque` | a construct whose effect cannot be read from the text |
| `hook-unparseable` | the command line could not be tokenized |
| `hook-rejected` | a human said no |
| `hook-revoked` | a granted approval was withdrawn before use |
| `hook-expired` | the TTL lapsed before a decision |
| `hook-timeout` | no decision inside `--timeout` (clamped to what a stated or assumed harness ceiling leaves); the request stays OPEN, and a decision inside the RETRY GRACE authorizes an identical retry, once. Past the grace it authorizes nothing: the next gated call of this actor withdraws the question, and a retry does not carry a grant written after the grace ran out (APRV-410). Under a harness ceiling the deny names the instant the request expires |
| `hook-harness-cap-too-short` | the `--harness-cap` this hook was told about does not clear the 60s margin, so no window is left for a human. Nothing registered, nothing requested, no prompt sent |
| `hook-deadline` | reading the call (classifying it and landing its paths on the disk) outlasted the hook's own 15s limit, shorter under a short harness ceiling. The call is refused while the hook can still say so: a hook the harness kills at its timeout is a call that proceeds. Nothing registered, nothing requested. Make the call shorter or split it |
| `hook-withdrawn` | the request was withdrawn before a decision landed |
| `hook-gate-refused:<code>` | the gate refused intake; `<code>` is its own frozen refusal code |
| `hook-grant-unverified` | the grant was spent, and the verified log cannot be seen to carry the `execution.started` recording it. On this surface the record IS the authorization, because the harness executes and never sees the gate's return value, so no verdict is printed until the chain carries it. The grant is spent by then: the retry costs one prompt and authorizes nothing meanwhile |
| `hook-sandbox-required` | `APPROVAL_HOOK_REQUIRE_SANDBOX=1` is set and this command runs code the runtime did not author, unwrapped. The one deny that names a spelling that works: re-run it as `approval sandbox -- <command>` (`docs/sandboxed-exec.md`). Off unless the operator set the variable |
| `hook-policy-unavailable` | `APPROVAL.md` could not be loaded |
| `hook-log-unreachable` | no log where the hook was pointed; it writes to an existing log and creates none |
| `hook-unsupported-execution-context` | the harness does not tell the hook where the call will run, so no verdict over the visible bytes can bind the action. Never produced on this adapter: Claude Code's events carry the directory. It is the refusal native Codex Bash takes on every event, because Codex 0.152.1 honours a per-call working directory that appears in no field of the event (`docs/codex-hook.md`) |
| `hook-muse-contributor-model` | the session names a Contributor-tier model, so every tool call is refused above the policy: Meta trains on that tier's prompts and completions, and a session on one discloses every byte it reads. Never produced on this adapter, which is Anthropic's; it is Meta Muse Code's (`docs/muse-hook.md`). The repair is to change the model in Muse's own picker, not to ask an approver |
| `hook-hermes-execute-code-unbound` | a Hermes Agent `execute_code` call, refused before anything else looks at it: it carries a program and no path, no argv and no working directory, so no class can be resolved and no payload can bind what it would do. Never produced on this adapter; it is Hermes Agent's (`docs/hermes-hook.md`). Distinct from `hook-opaque`, whose repair is to write the command differently — there is no spelling of an `execute_code` call this hook could answer, so the repair is to do the work through the shell tool or through `approval run` with a granted token |
| `hook-exec-code-custody-unattested` | an opaque program (`python3 -c`, `node -e` and kin, an interpreter running a file that is not a skill script, or a Hermes `execute_code` with `exec.code.execute_code: hooked`) under a policy that NAMES the `exec.code` class (a row, or the `exec` block) without declaring `exec.code.custody: attested` (APRV-510). The repair is that line in the attested policy. A policy that never names `exec.code` keeps `hook-opaque` / `hook-unclassified` byte for byte. Nothing is appended |
| `hook-exec-code-unreadable` | an `exec.code` file program this hook cannot read and hash: absent, EACCES, not a regular file, over 16 MiB, or relative after a `cd` in the same line (APRV-510); or one it cannot place by the kernel's reading: a path with `..` (or a `.` or empty component after the first), a directory that is not its own realpath, a program that is not the line's sole segment, or an envelope with no absolute `cwd` (fix round 2). A record of an opaque program binds its hash, so a program whose bytes cannot be read is refused rather than recorded without one. Nothing is appended |
| `hook-io` | malformed hook input, or an unreadable log |

**The refusal record (APRV-545).** When the policy sets `audit.record_refusals: true`, a deny with `hook-class-human-only`, `hook-harness-launch-unruled`, `hook-sandbox-required`, `hook-unclassified`, `hook-opaque`, `hook-unparseable` or `hook-harness-cap-too-short` may also leave an audit record beside the ledger, in `.approval/log/refusals.jsonl`, written after the deny is printed by a detached child; the deny's text, exit code and the ledger are unchanged, and the record never carries the command. Off by default. See [docs/refusals-record.md](refusals-record.md).

`hook-opaque` is the one worth knowing by sight. `eval`, `source`, `sudo`,
`env`, `xargs`, `node -e`, `python3 -c`, backticks, arithmetic expansion, and
any `$(…)` that is not purely a read: all deny. The fix is to write the command
out, or to run the effect through `approval run` with a granted token.

**An operator can open the inline programs as a class of their own** (APRV-510).
With `exec.code.custody: attested` in the attested policy, `python3 -c`, `node -e`
/ `--eval`, `bun -e`, `deno eval`, `perl -e`, `ruby -e`, and `python3` / `bun`
running a file that is not a skill script classify `exec.code` and the policy
decides (an `exec.code` row, an `exec.*` row, or `defaults.autonomy`). The record
binds the program's SHA-256 and length and the command line's SHA-256, never the
program text, and it records that the program existed rather than what it did.
The shape is exact and everything outside it keeps the refusal above: `bash -c`
and every shell wrapper, `eval`, `env`, `sudo`, a pipe into an interpreter, stdin
(`python3 -`), an assignment prefix, a substituted or shell-expanded program word,
a heredoc, a redirection other than a discard write, a program inside a
subshell `( … )` or a `{ …; }` group, a word after an inline
program, an interpreter outside `/usr/bin`, `/bin` and `/usr/local/bin` or
spelled relatively, and anything after a segment that can
change what a bare name resolves to. The open window does not reach the class.
A FILE program is read from the directory the event's `cwd` names, never the
hook process's own directory, and an event with no absolute `cwd` gets no file
mode (`hook-exec-code-unreadable`); it must also be the line's sole segment and
be named by a path with no `..` through directories that are their own
realpath. `docs/hermes-hook.md` has the payload and the limits.

**A login shell around one inline script is the exception** (APRV-380). When
the words are exactly a known shell (`bash`, `sh`, `zsh`, `dash`, `ksh`,
`fish`, bare or at a path in `/bin`, `/usr/bin`, `/usr/local/bin`, `/sbin` or
`/usr/sbin`, spelled with no expansion and no backslash; APRV-523: any other
path, an assignment-shaped word, or a word the shell would still expand
keeps the wrapper opaque), one inline-script flag (`-c`, `-lc`, `-ic` and
the like), and one script, the SCRIPT is classified, through this same
classifier and the same segment rules. So `/bin/zsh -lc 'git push origin main'`
is `vcs.push.main`, and the command bound in the record is still the outer one
you wrote. That is not a second parser for shell text: the script is the same
string a `Bash` call hands this hook directly.

Everything else about a shell stays opaque, and the line is exact: a script
FILE (`zsh -l script.sh`), a fourth word, a redirection on the wrapper, an
assignment prefix, or a shell nested inside the script. Each is a shape whose
effect the words alone do not state.

### When the wait runs out (APRV-106, revised by APRV-117)

A `hook-timeout` leaves the request **open** for the retry grace below. The tool
call is denied, nothing is withdrawn yet, and a decision that lands inside the
policy's approval TTL authorizes a retry of the same command in the same
directory, once. Past the grace the hook takes the question back: see [How long
the question outlives the wait](#how-long-the-question-outlives-the-wait-aprv-287).

This is a change on a change, and both halves are worth saying.

The incident first. On 2026-08-19 a `git commit --amend` was classified manual,
the hook waited nine minutes, got nothing, denied and moved on; half an hour
later the human was pinged on their phone and approved it, and the grant
authorized nothing at all, because a retried tool call was a new `tool_use_id`
and filed a new request. A person spent attention on a question whose asker had
left, and SPEC §11 makes human attention the audit budget. APRV-106's answer was
to retract the question when the hook stopped waiting.

APRV-117 answers the same incident the other way, by making the late decision
useful. Hook requests are matched by the **payload hash** — of `{command, cwd}`
for a Bash call, of the change itself for a file tool (see [What the approver
reads](#what-the-approver-reads-aprv-124)) — so the answer belongs to the bytes
rather than to one invocation:

- a retry while the question is still pending **adopts** it and waits out the
  remainder — the approver never sees two prompts for one command;
- a retry after a grant landed **proceeds on it**, with no new prompt, provided
  the TTL has not lapsed and nothing has spent it;
- a grant is spent **exactly once**. Consumption is an `execution.started`
  carrying `execution: "harness"` and the `payload_hash` the grant binds to
  (APRV-146: a start that cannot state its bytes says only that something ran),
  appended through compare-and-append by `consumeHarnessGrant` before the
  `allow` is printed. The harness runs the command, so this runtime observes no
  exit status and writes no outcome of its own over that record: the human
  recovery verbs refuse a delegated start with `execution-delegated`, and its
  only counterpart is the one the post-execution registration REPORTS
  (`execution.completed` or `execution.failed`, carrying `reported_by:
  "post-tool-use"`, APRV-145). Where that registration is absent, or the event
  carries no `tool_use_id` to reconstruct the task id from, the start stands
  open and terminal.

**The replay bounds, exactly.** Same command bytes, same `cwd`, same class, once,
inside the TTL, and only against a request that declared `execution: "harness"`.
Any difference in any of those is a different question and gets a new prompt. A
second retry after the grant has been spent is refused through the ordinary path:
it files a fresh request and waits like any other.

**What still withdraws.** Every path where nothing can adopt the question: a
`SIGTERM` or `SIGINT` arriving while the hook polls (the session is ending; see
"When a signal ends the wait" below), an unexpected failure mid-wait, and an
intake refusal partway through a multi-class command. Withdrawal remains
requester-only, so an adopted request is never withdrawn by the process that
adopted it.

**What the human sees.** A pending prompt stays live and keeps its buttons until
it is answered or the TTL lapses, and every terminal state still annotates the
message in place (APRV-113): `✓ APPROVED`, `✗ EXPIRED — the approval window
closed`, `WITHDRAWN — no decision is needed`. The prompt's own waiting line now
reads `requested 4 min ago · expires 10:34 UTC` — the policy's TTL, which is the
deadline that actually governs. Hook requests no longer declare a `wait_until`,
because "requester waits until 10:10 UTC" stopped being true the moment a late
answer started authorizing a retry.

### When a signal ends the wait (APRV-475)

A `SIGTERM` or `SIGINT` that reaches the hook while it waits on a human means
Claude Code has stopped waiting for this tool call: its own hook timeout, the
session ending, a Ctrl-C. The hook ends the wait at once, in this order:

1. stdout carries Claude Code's ordinary deny,
   `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"hook-interrupted: the hook received SIGTERM while waiting for a decision; nothing authorizes this call"}}`,
   written before anything else so a harness that follows its SIGTERM with a
   SIGKILL is already holding the block;
2. the question this invocation opened is withdrawn (`approval.withdrawn`,
   reason `cancelled`, the note naming the signal). The withdrawal can wait up
   to the log's lock timeout behind another writer; one that does not land
   leaves the question open, as a timed-out one is;
3. the process exits 0, the code at which Claude Code reads that verdict. If
   stdout could not take the whole line (a closed pipe, a short write), it exits
   2 instead, which Claude Code reads as a blocking error on its own.

A grant that arrives afterwards is refused `request-withdrawn`, and nothing
records `execution.started` for the call. If the human's grant landed in the log
first, between two polls, the withdrawal is refused `already-decided` and writes
nothing over the decision; the hook still denies and the grant stays unspent, so
a retry inside the grace can carry it like any grant. A question this invocation
adopted from an earlier tool call is left alone, because a withdrawal belongs to
the requester.

Until APRV-475 the wait was a synchronous poll, so a signal was held until the
wait returned and then discarded with the wait's listener: the hook answered
whatever the wait reached, and a grant that landed meanwhile was recorded as the
start of a call Claude Code had abandoned. The pauses between polls now run on the event
loop, on the same `--interval` cadence and inside the same `--timeout`, so a
signal is dispatched within one pause. The hook also passes through a poll phase
of the loop before it records the spend of a grant the wait found, so a signal
that landed while the poll read that grant is answered with the deny before
anything is spent. That pause is the same code for every harness this runtime
gates (`BEFORE_SPEND` in `src/cli/hook.ts`); `docs/hermes-hook.md` explains why
it is two `setImmediate` hops.

Two stretches are outside that rule. Neither lets a start follow a signal the
hook had already seen, and only the first is safe for the call as well as for
the log.

- **Before the wait.** The hook registers no signal listener until it starts
  polling, so a signal before that, including the stretch in which it appends
  its requests, ends the process at once by its default disposition, with
  nothing printed and nothing spent. A request already opened stays open as a
  timed-out one does, under the retry grace below. Claude Code reads a killed
  hook as a non-blocking error, so the tool call then proceeds with nothing in
  the log authorizing it (the reading the `--harness-cap` section above
  describes for a killed hook). APRV-477
  tracks a guard for this stretch.
- **The spend.** From that last pause until the start record lands, plus the
  verification read after it, the hook runs synchronously: the spend's own read
  of the log, one try at the log's lock, and its append. A signal there is
  answered by the verdict the hook already reached, an allow included. The
  wait for the lock sits before that pause, on the event loop (APRV-478):
  while another writer holds the lock (the daemon does, routinely), the hook
  sleeps on a timer and tries again every 20 ms, so a signal during that wait
  is answered with the deny and nothing is spent. If another writer takes the
  lock between the last pause and the try (the spend's read sits in that gap),
  the hook goes back to waiting on the event loop, for as long as the
  two-second bound every writer has; a spend that still cannot get the lock by
  then denies the call with `hook-gate-refused:append-failed` (`lock-timeout`)
  and appends nothing, as it did before. One consequence: a lock that is only
  ever free for gaps shorter than the spend's read (a writer holding it almost
  continuously) can run the spend out of that bound where the old synchronous
  wait, which read first and then spun on the lock, got through. That ends in
  the deny, with the grant left for a retry. A command with several gated classes
  spends them one at a time, each behind its own pause, so a signal that lands
  between two of them blocks the call with the earlier classes' starts
  already recorded and the rest unspent: the same outcome as a spend that fails
  on a later class, and nothing is recorded after the signal.

Neither stretch can leave the log's lock behind any more (APRV-479). A process
that is about to create `events.jsonl.lock` (the requests' appends before the
wait, the spend) and has no listener for SIGTERM, SIGINT or SIGHUP gets one
first, held until the lockfile is removed: a signal there waits until the
append is done, and the process then dies of it when its event loop next turns,
which for these routes is the next pause. SIGKILL cannot be caught, and a hook
killed by it mid-append still leaves the lockfile, so the lockfile now names its
holder (pid, host, boot, and on Linux the pid and time namespaces and the start
time). A writer that has waited out its whole lock timeout takes the lock only
when it can prove that holder gone in its own pid namespace and boot (on Linux
`kill(pid, 0)` answering ESRCH with `/proc/<pid>` absent or a zombie, or a later
process under the same pid; elsewhere the same host and boot and ESRCH), and
records the reclaim as `audit.lock_reclaimed` before its own record. A live
holder's lock, or one this process cannot check (another host, boot or
container, an EPERM pid, anything at the lock's path that is not a lockfile), is
never taken: the writer times out as before, and its refusal names the holder
and the human command, `approval log unlock --pid <n>`. Until then every writer
refused `lock-timeout` and the gate stayed wedged until a human removed the
file.

What Claude Code does with a hook it killed on its own timeout is its own rule
(see "When the grant can follow the write" below); `--harness-cap` is what keeps
the hook answering before that kill.

### How long the question outlives the wait (APRV-287)

The open request above is open for a **retry grace**, not forever. `--retry-grace`
sets it and the default is **5 minutes**, measured from the `approval.requested`
record's own timestamp; `core/harness-wait.ts` holds the number and the reasoning.

- **Inside the grace** nothing changes: the request stays pending, the prompt
  keeps its buttons, and a retry of the identical command in the identical
  directory adopts it or carries its grant exactly as APRV-117 describes.
- **Past the grace** the hook takes it back. The invocation that runs out of both
  its wait and the grace appends `approval.withdrawn` with reason `timeout` for
  the requests it opened, and a later invocation of the same actor sweeps the
  ones earlier tool calls left behind — the requests it is not itself asking
  about, whose grace has run out, and which the verified log still shows as
  pending. Withdrawal stays requester-only, so a hook only ever withdraws
  questions this actor asked.

#### Who withdraws, and what happens when nobody does (APRV-410)

The sentence above says "a later invocation of the same actor", and the word
doing the work is *later*. The process that denied is over; there is no
scheduler, and nothing outside the asking actor may take the question back:

- `withdraw` is requester-only (APRV-106 rule 1, `not-requester`), and it
  refuses a `system:` actor outright, because the runtime's way of ending a
  request it was not asked to end is the TTL.
- The event schema allows exactly one `system:` withdrawal and binds it to
  reason `policy-drift`, in both directions (APRV-235). There is no spelling of
  a daemon withdrawal under reason `timeout`.

So the daemon cannot do it and the channel cannot do it. Until APRV-410 the
sweep also ran on fewer invocations than that sentence covers: it sat at the
intake of the gated path, which only a command carrying a `manual` or
`supervised` class reaches. A session that denied on a timeout and then retried
in a form that classified `autonomous` swept nothing, and its question stood
until the TTL. That is the shape of the 2026-09-20 incident: a request opened at
18:43:37, a wait expired at 18:52:37, a grace out at 18:57:37, and
`approval.granted` seq 64473 recorded at 19:03:32 on a question no process was
holding.

Two things changed, and between them they bound the state rather than remove it:

1. **The sweep now also runs on the autonomous path**, from the verified read
   that invocation already performs for the open-window lookup. So any gated
   tool call (autonomous, supervised or manual) takes back this actor's
   abandoned questions. A **pass-through** allow still sweeps nothing,
   deliberately: a call the hook answers before it has classes at all (the
   `approval` CLI itself, a tool whose input names nothing gateable) holds no
   payload hash, and sweeping with nothing to protect could take back a
   question a sibling hook process had adopted and was waiting on.
2. **A grant written past the grace carries nothing.** `findHarnessCarry` bounds
   a grant by its request's effective window (the policy TTL, narrowed by a
   recorded harness cap minus the 60s margin, APRV-423) and, now, by the life
   of the question: when the
   decision's own timestamp is later than the request's timestamp plus the
   caller's wait and grace, a retry does not adopt it and asks again. So the
   answer to "may a retry of that exact command in that directory adopt a late
   grant" is **no**, definitively, whether or not anyone withdrew.

What is NOT fixed, and is worth knowing before you read a log: a decision that
lands past the grace on a request nobody withdrew is still recorded as an
ordinary `approval.granted`, and the approver is still told their tap landed. A
distinct refusal at the decision surface (the channel telling the sender the
question expired, and the log carrying that rather than a grant) needs a new
member of `channel_decision_refusal_codes`, which SPEC.md §11.2 requires a
registry row for. That is a spec amendment and its own task.

The reason is what a stale request costs. On 2026-09-06 three waits expired
behind a dead daemon, nothing retried them, and a dozen requests sat live until
the TTL — so the daemon's restart re-delivered every one of them to a phone, one
message each, and each tap answered a question no tool call was holding. A tap on
a withdrawn request is refused `request-withdrawn`, authorizes nothing, appends
nothing, and the channel says so in the approver's own terms: *Withdrawn — the
requester took this back and is no longer waiting; nothing was recorded.*

The deny text says which of the two happened, in as many words: either
`NOTHING WAS WITHDRAWN … the request(s) stay open for the 5m retry grace`, or
`the 5m retry grace has run out: <key> WAS WITHDRAWN (reason timeout)`.

### When the verified view lags its own requests (APRV-294)

Every enforcement read this hook makes is a verified read: the chain is walked
(or a proved prefix is resumed behind, see [Where the hook's reads come
from](#where-the-hooks-reads-come-from-aprv-188)) and the records it hands back
are the records that chain carries. Right after `approval log sync` replaces the
committed baseline, or right after the daemon restarts, that view can be
**behind the log this hook just wrote to**.

Seen on 2026-09-07 at 02:00Z, minutes after both. The hook appended its
requests, re-read, found every one of its own keys in state `none`, and denied
at once:

```text
hook-io: the verified log does not show every request for hook:… as granted
         (states: none, none, none)
```

The requests were real. They reached the approver's phone a minute later, and
the tap authorized nothing, because the asker had already been told no.

A log is append-only, so a request that exists does not stop existing. `none` for
a key **this hook appended** is therefore a fact about the view rather than about
the request, and the hook treats it as one: it keeps waiting, bounded by the same
`--timeout` as any other wait, and says so once on stderr:

```text
approval: the verified log does not yet carry hook:sess-1:tu-9:deps.add
          (verified head: seq 26931). The request(s) were appended by this hook,
          so this is a view that lags rather than a decision; the hook keeps
          waiting for the verification to catch up …
```

Nothing reads unverified bytes as verified to get there. Waiting is the whole
remedy, and it is the only one SPEC §11.1 invariant 1 leaves open: the hook
declines to treat an absence as an answer, and it still allows only on records
the verified chain carries. If the view is still short when the wait runs out,
the deny is the ordinary `hook-timeout` and it names the repair (`approval log
verify`, `approval status`, in the checkout that owns the log) rather than
reading as a question nobody answered. The APRV-287 retry grace and withdrawal
are unchanged, and apply to the requests the view does carry.

The same fault has a second face on the bypass path, and it is described under
[Opening the gate to debug it](#opening-the-gate-to-debug-it-aprv-214): one read
decided and another acted.

### One command is one decision (APRV-287)

A shell command that touches several classes raises one request per class,
because the log records a decision per class and audit granularity depends on it.
It is still **one question**, and the Telegram channel now delivers it as one:
requests sharing a task id and a payload hash are one tool call, they go out as a
single card with one `Approve all`, and the command's bytes are sent once above
it rather than once per class. Seen on 2026-09-06: a commit-and-push produced
five separate messages and took three rounds of taps.

### A dead queue is one message (APRV-287)

A listener that starts or reconnects re-derives the pending set from the verified
log and re-delivers it (SPEC §10.3). On its **first cycle**, under `burst`
delivery, requests older than the hook's wait plus its retry grace — the point at
which no tool call can still be holding the answer — are delivered as ONE summary
message: how many, how old the oldest is, which classes, and a single
`Reject all`. Fresh requests keep one message each.

The summary carries **no payload and no approve button**, deliberately. SPEC
§10.3 requires the canonical rendering of a manual action's payload in front of
the approver before a decision is collected, and an approve-all here would
collect one for bytes nobody was shown; a rejection authorizes nothing, so it
needs no such showing. Any of those requests can still be approved on its own
card or with `approval grant <action key>`, and `/queue` lists them all.

Under `paced` delivery nothing is collapsed: that mode already puts one question
at a time in front of the approver behind a summary line, so a restart is two
messages rather than a dozen, and collapsing would take away the approve an
approver walking an old queue deliberately came for. Losing the summary — a
failed send, a restarted process — degrades to showing the requests again, never
to a pending request nobody is shown.

### The order the queue arrives in (APRV-425)

Dogfooding produced a shorter complaint than the flood: a live prompt arriving
buried behind dead ones, and an approver rejecting the one they wanted
(APRV-118). So the pending set has a stated order, applied once per cycle and
used by the delivery, the `paced` walkthrough's seeding and `/queue` alike:

1. **Live requests first, newest first.** Live means younger than the hook's
   wait plus its retry grace — the same boundary the collapse uses, so there is
   one meaning of "somebody may still be holding this". Newest first because the
   newest is the one most likely to have a tool call blocked on it right now.
2. **Stale requests after them, oldest first.** These are what the collapse
   takes on a first cycle; where it does not apply (fewer than two of them),
   oldest-first is the order to work a backlog in.
3. **Attestation prompts last**, which is where `approval queue` already put
   them: a policy amendment changes the rules every request above it was routed
   by, so an approver answers under the current policy before changing what the
   current policy is.

Ties break on log order, so one log at one instant has one order. Under `paced`
the order reaches only the SEEDING: a request already in the walkthrough keeps
the place `/skip` gave it, and only requests the listener has not seen before are
inserted in the new order.

**A superseded duplicate is collapsed whatever its age.** Two pending requests
naming the same payload bytes and the same class are two askings of one question,
and only the newer one has an asker: the older is what a `hook-timeout` past the
retry grace leaves behind when the session that would have withdrawn it never
came back. The older ones join the collapsed summary on a first cycle, and the
summary says which of its members are there for age and which for supersession
rather than claiming all of them are old. The pairing is by bytes and class
rather than by task, because a harness adapter mints a fresh task id per tool
call, so two askings of one command never share one.

Collapsing is not deciding, here as everywhere: a superseded request stays
pending in the log, is listed by `/queue`, and is decidable from any copy already
on the phone, because `callback_data` carries a restart-stable action reference
(APRV-196). Only a human's decision or the requester's own withdrawal ends it.

### What counts toward the loop floor (APRV-287)

Loop safety (SPEC §10.2) counts consecutive failed side-effecting **tool calls**
per session and per actor. Three of them route the next command's side-effecting
classes to a human (see [What a tripped floor
routes](#what-a-tripped-floor-routes-aprv-297)). What does and does not feed it:

- **An expired wait is not a failure.** It records a withdrawal, never an
  `execution.failed`, so the escalation cannot be fed by the timeouts it is
  causing (a floor that routed reads to the phone left unanswered reads to time
  out, and the timeouts extended the floor).
- **A harness-side misfire is not an execution.** A command the classifier cannot
  read, a tool call this hook denied, a tool the hook does not gate: none of them
  has an `execution.started`, so the completion counterpart refuses
  `not-delegated` and nothing accrues. A report may only ever close an execution
  this runtime authorized, and the task and the action key are read from the log
  rather than from the report.
- **A completion clears the floor, including a carried one.** The grant a later
  tool call carries is spent under the REQUESTING tool call's task, so the
  `execution.started` records `spent_by_task: <spending task id>` and the
  counterpart finds it from the event reporting how that tool call went. Before
  this it did not, so a granted commit-and-push that completed cleared nothing
  and the floor stood over the rest of the session (seen 2026-09-06).

### What a tripped floor routes (APRV-297)

Side effects, and only side effects. A tool call whose classes are **all
`read.*`** is answered by the policy under a tripped floor exactly as it is under
a clear one: no request is raised, nothing reaches a phone, and the allow says in
its own words that a floor is standing and was not applied here.

```text
allow — autonomous: read.shell (loop-escalated (amended SPEC.md §10.2) NOT
APPLIED to this call: session hook:sess-1 has 3 consecutive failed
side-effecting harness tool calls, and every class of this command is a read …)
```

The floor exists to stop an agent retrying a side effect that keeps failing, and
a read cannot cause that harm, so routing one buys no safety while costing the
thing the floor is meant to conserve: an approver's attention, one message per
`grep`, plus the wait the session spends before being refused anyway. On
2026-09-06/07 a floor tripped and the session that could not get an answer could
not read a file either, which is the state this removes. APRV-280 had already
stopped a read **counting** toward the floor; this stops a tripped floor
**routing** one.

Three edges are worth knowing:

- **A mixed call is still one question.** `ls -la && mkdir build` under a floor
  raises the write and leaves the read to the policy, so the approver sees one
  prompt, for what the command does. The read classes inside it are neither
  counted nor separately raised.
- **A read still clears nothing.** The exemption is about routing. A session
  cannot read its way out from under a floor; what clears one is a side-effecting
  tool call completing in the same scope, or a human opening the gate window.
- **The write boundary agrees.** `startHarnessExecution` re-checks the floor when
  it records an unattended execution, and carves reads out with the same
  predicate, so what the floor counts and what it routes cannot drift apart.
- **Every tool kind agrees (APRV-303, APRV-304).** An edit the policy does not
  protect is `files.write.workspace`, the same class a shell redirect into the
  workspace gets. The hook resolves that class through the policy and records
  `execution.started` before an autonomous or supervised allow. A manual rule
  waits for a decision, a `human-only` rule denies, and budgets apply at the
  recorded start. The post hook closes that start as completed or failed, so an
  ordinary file-tool result contributes to loop safety exactly as a shell write
  does. An open gate window records `gate.bypassed` instead of an execution; its
  post event remains a visible `not-delegated` diagnostic because there is no
  authorized start to close.

`approval status` says all of this on the escalation row it already prints, in
the `clears:` line.

### When the grant can follow the write (APRV-200)

A `hook-timeout` deny and a later grant are the same request seen twice, and that
raises the question this section answers: can a human's tap arrive *after* the
bytes it authorizes are already on disk, and if it can, what does the tap mean?

**What the runtime guarantees, and where the guarantee stops.** The hook decides
before the tool runs and the *harness* runs it. Everything up to the verdict is
this runtime's: the request, the wait, the spend, and — since APRV-200 — a
verified re-read establishing that the `execution.started` is in the chain before
`allow` reaches stdout. Everything after the verdict is Claude Code's. This
runtime never observes the tool call at all, so it cannot record when the write
landed, and no field on any event asserts that it did not land early.

**The three ways a tool call can proceed without a verdict.** Each is at the
harness boundary, and none of them is reachable from inside this runtime:

1. **The hook process is killed** at the `timeout` in `.claude/settings.json`.
   A killed hook exits non-zero with no JSON, which Claude Code reads as a
   non-blocking error, and the tool call proceeds. This is why `--timeout` MUST
   be comfortably below `timeout`: the relation is a requirement, not a nicety.
   Since APRV-423 the runtime enforces it, once `--harness-cap` tells it what
   the cap is: the wait is clamped to what the ceiling leaves after the 60s
   margin (a longer `--timeout` is reported once on stderr and shortened), so
   the hook answers `hook-timeout` before the kill even when it only adopted a
   question an earlier run opened, and the request's own window is shortened so
   the lapse is recorded before the kill. What it still cannot do is stop the
   tool call once Claude Code has decided to run it.
2. **Any non-zero exit that is not 2.** Exit 2 is a block with stderr as the
   reason; every other non-zero code is a non-blocking error and the tool runs.
   On the PRE-execution event the verb exits 2 only for a misconfigured hook and
   otherwise exits 0 with a verdict, which is what keeps a deny a deny. On the
   post-execution events exit 2 blocks nothing, because the tool has already
   run; there it means "show this line", and the counterpart uses it for every
   report that did not land (APRV-303).
3. **The binary cannot be launched at all** — an uninstalled CLI, a wrong path
   in `command`. Same reading, same outcome, and `approval doctor` will not know
   to look for it.

**So a grant CAN follow its write, and when it does it authorizes nothing that
already happened.** A tap that lands after the effect is a *ratification*: it
says the human would have approved, not that they did approve first. The runtime
does not treat the two differently, because it cannot tell them apart at the
moment of the spend — but it now records which window the spend sits in.

**`grant_origin`, on every harness `execution.started` that names a `grant_seq`:**

- `direct` — the tool call that spent the grant is the tool call that asked for
  it. One process opened the request, waited, saw the decision, spent it and then
  returned `allow`. The gate observed the whole ordering, and no write it
  authorized could have preceded the human's answer.
- `carried` — a *later* tool call spent it, under the carryover or the adoption
  above. The asking invocation had already returned its verdict, so if that
  verdict was one of the three cases above the bytes may be on disk. The runtime
  states the window rather than claiming the ordering.

The field is derived at the write boundary from the task the request record
carries, not from a caller's claim about itself: `carried` is the default and the
value a caller reaches by saying nothing, and `direct` is reachable only by naming
a fact the verified log already holds. That is SPEC.md §11.1 invariant 4 applied
to a marker — a self-report may add scrutiny and never remove it.

**What an auditor can and cannot derive from the log alone.** They can tell a
`direct` spend from a `carried` one, which is the only window in which the
ordering can be false; and they can read the `execution.completed` or
`execution.failed` a `PostToolUse` registration reports, which is the runtime's
only evidence that the tool call happened at all. They cannot derive **when the
tool call applied**, because nothing observes it: the record that would make the
ordering fully derivable is a harness-side timestamp for the write, and it would
be a claimed field authored by the party under oversight, which §11.1 invariant 4
bars from reducing scrutiny. A `carried` spend is therefore evidence to
investigate, not proof of a violation, and a `direct` spend is proof of the
ordering.

**Carryover when the bytes are already on disk.** Adoption and carryover do not
inspect the target, and deliberately so: a grant binds to *bytes*, not to a state
of the world. A carried grant says a human approved this exact change to this
exact file, once, inside the TTL. It never says the change had not been made. If
the ordering matters for a particular class — a policy edit, a release — the
control is a `manual` floor plus the `carried` marker in review, not a
best-effort check of the file at spend time, which would be a race the runtime
would lose to the harness by construction.

### No token is minted for a hook grant

The hook answers allow or deny; Claude Code runs the command, and nothing ever
calls `approval run`. So the hook's requests carry `execution: "harness"`, and a
grant on one mints no execution token — a minted token would be a live
credential with no spender. The grant is otherwise complete: class, cost and the
payload binding are all recorded. `approval token <key>` on such a grant reports
`none minted: harness-executed`, and `approval run` refuses with the same code,
so nobody hunts for a token that was deliberately never created.

## Harness version provenance (APRV-227)

A harness upgrade (`claude update`, a global npm install, an unattended updater
on a launchd timer) swaps the binary that hosts this hook, on a human's own
machine, at whatever hour the updater runs. A release can change the hook
envelope semantics, and the gate then answers a protocol nobody is speaking any
more. The gate cannot stop the upgrade and should not try. What it can do is
notice the effect.

**The records the hook writes name the binary that wrote them.** Two optional
payload fields, on the two records the hook authors:

| record | when the hook writes it | fields |
|---|---|---|
| `task.registered` | a supervised or manual class, at registration | `harness`, `harness_version` |
| `gate.bypassed` | a gated call allowed by an open window | `harness`, `harness_version` |

```json
{
  "event": "task.registered",
  "payload": {
    "actions": [{ "class": "vcs.push.main", "…": "…" }],
    "harness": "claude-code",
    "harness_version": "2.0.14 (Claude Code)"
  }
}
```

Where the version comes from, in order: the hook event's own `version` field
where the harness supplies one, then `claude --version` read at most once per
process, then absent. A hook that can establish nothing writes nothing, and
there is no placeholder. Both fields travel together or not at all, because a
version with no binary named beside it is a string nobody can compare against
anything: one log holds the records of every harness that ever wrote to it.

The write boundary constrains the SHAPE: one line, printable ASCII, at most 64
characters. The value is the output of a third-party process going into an
append-only log, and SPEC.md §11.1 invariant 3 has no exception for provenance,
so a banner (and whatever a banner quotes) is cut at the first newline. Since
APRV-419 the recorded value is the line's printable-ASCII prefix: everything from
the first character outside U+0020..U+007E (a control character, a non-ASCII
separator) onward is cut and the rest is trimmed, where the line used to be
refused whole. Hermes prints `Hermes Agent v0.21.3 (2026.9.14) · upstream
913d4098` and records `Hermes Agent v0.21.3 (2026.9.14)`. A prefix still longer
than 64 characters is refused rather than truncated, and every value recorded is
one the old rule would have accepted, so the schema is unchanged.

Both fields are OPTIONAL and additive. Every record written before they existed
still validates and still verifies, and the `execution.started` an autonomous
class charges is not stamped at all: the version is read only where a record
carrying it is about to be written, so the busiest path pays nothing for this.

**It reduces nothing.** The version is self-reported, and SPEC.md §11.1
invariant 4 holds here by construction rather than by care: no verdict, no
irreversibility floor, no budget, no loop streak and no sampling draw reads the
field. Its single reader is the doctor row below, which can only ADD a red line.
A harness that states a false version defeats a check that would have asked a
human to look, and buys itself no permission it did not already have.

### `approval doctor`'s `harness-version-unverified` row

The row compares the two facts it can establish: what `claude --version` says
now, and what the last hook-written record says the binary was.

| verdict | when |
|---|---|
| pass | they match |
| fail | they differ, and no record has been written under the new binary yet |
| skip | this checkout registers no `approval hook` command; or no hook record names a version yet; or `claude` is not on `PATH` |

It fails rather than warns for the reason `dark-sessions` does: an unverified
change is exactly the state in which nobody has checked, and a row in the pass
column would be saying that the gate may or may not still fire and that this is
fine. Read the pass wording carefully too. A match is NOT proof the hook fired;
it is the absence of the one thing this row can see.

### The self-test

Clearing the row costs nobody a prompt. Run one **supervised-class** tool call
through the upgraded hook: a supervised class registers the task and allows,
with no approval lifecycle and no question on anybody's phone (amended SPEC.md
§6.3). The `task.registered` it writes carries the new version, and the row is
green on the next look.

```sh
printf '%s' '{"session_id":"selftest","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git push origin main"},"tool_use_id":"selftest-1"}' \
  | approval hook claude-code --dir <primary checkout>
# {"hookSpecificOutput":{"permissionDecision":"allow", …}}
approval doctor --json | jq '.checks[] | select(.check == "harness-version-unverified")'
```

Substitute a command your own policy resolves to `supervised`. `approval hook
classify -- <command…>` says which class a command falls under, and the verdict
line reports how it resolved. A manual class re-records just as well and costs
one prompt, which is why the supervised one is the ritual.

### What `harness-hook-wiring` reports (APRV-408)

The other doctor row over this file reads the `PreToolUse` entry in the checkout
it runs in, and since APRV-408 it reads four things rather than one. Its gated
roster is the adapter's own (`Bash`, `Edit`, `Write`, `MultiEdit`,
`NotebookEdit`), derived rather than restated, so a matcher missing one of them
is named instead of passed. The read tools the adapter declares and the matcher
leaves out (`Read`, `Glob`, `Grep`) get one informational line that says they
are held out by design and points at [The read scope](#the-read-scope) above;
that line never fails the row. A matcher tool the adapter handles as neither a
shell, file nor read tool is named as the `is not a gated tool` allow it will
actually receive, because the process cost is real and the coverage is not.
Finally the handler command is parsed rather than substring-matched: its `--dir`
is compared against this checkout's primary root, a command the parse cannot
read (a wrapper, a substitution, a shell function) is reported as unresolved and
is never a pass, and a matcher this file will not evaluate as a regular
expression is reported as resolving no coverage either way. The row stays
advisory, with one exception: a handler positively bound to a DIFFERENT checkout
fails, because such an entry answers from another policy, another log and
another open window, which is a different gate rather than a weaker one.

## The same binary, from a Python Agent SDK app (APRV-242)

An application built on `claude-agent-sdk` has no `.claude/settings.json` to
commit a hook entry into: it is its own host, and it decides its own permission
mode. It reaches this verb anyway, because the SDK's `HookMatcher` callbacks
receive the same PreToolUse event this hook reads on stdin and return the same
`hookSpecificOutput` object it prints. A shim that serializes the event, spawns
`approval hook claude-code`, and returns the verdict makes such an application
gateable with no new surface and no Python client.

The recipe, the one shape difference (`tool_use_id` arrives as a positional
argument rather than as a key), the fail-closed table for a gate the shim
cannot reach, and the limits are in `docs/agent-sdk-hook.md`. The Python itself
is `docs/agent-sdk-hook.py`; `tests/agent-sdk-hook.test.ts` runs this CLI on
the pinned event and asserts it still prints what the recipe expects.

## Limits, stated plainly

- **The classifier is best effort.** It reads shell text without being a shell.
  Parameter expansion is not resolved, aliases and shell functions are invisible
  to it, and a binary that wraps another (`make`, `npx`) is classified by the
  wrapper. Every one of those gaps resolves toward denial or toward the stricter
  class, but "resolves stricter" is not "cannot be fooled".
- **It is not scheming-robust** (SPEC.md §11, §13). An agent that intends to
  evade this will succeed: the hook is a speed bump against doing the wrong thing
  by mistake or by momentum. The hard boundary stays the vault and the execution
  token (SPEC.md §10.4), which do not care what the harness thinks it is running.
- **Self-reported fields are never read.** The event carries the agent's own
  `description` of its command. The hook ignores it (SPEC.md §11.1: a
  self-reported field never reduces scrutiny) and classifies the command text.
- **The outcome is a REPORT, not an observation.** The harness runs the command,
  not the runtime, so nothing the runtime observed can say how it went. Since
  APRV-141 the hook records the execution itself (`execution.started`, marked
  `execution: "harness"`), and since APRV-145 the post-execution event closes it
  with an `execution.completed` or `execution.failed` carrying `reported_by:
  "post-tool-use"`. That record is an assertion from the untrusted side and says
  so on its face. It is bounded in one direction (SPEC.md §11.1 invariant 4): a
  reported failure accrues the loop streak, and only a completion clears one.
- **A hook that fails to launch is an open gate.** See the install note above.
- **A hook the harness never invokes leaves no trace at all** (APRV-151). Not a
  deny, not a refused request, not a record of any kind. Two protected-path
  edits reached agent-created worktrees this way — SPEC.md on 2026-08-29,
  `.github/workflows/ci.yml` on 2026-08-30 — and nothing in this runtime could
  have noticed, because every other check on this page runs inside the session
  whose wiring is the thing in question. Asking a session whether it is hooked
  is asking the party under oversight to report its own oversight. The backstop
  is `scripts/protected-path-guard.mjs`, below, which asks from outside.
- **Latency.** Every gated tool call pays a Node start-up plus a verified read of
  the log. The read is accelerated when the daemon is running (see below);
  the start-up is not, and SPEC.md §13's post-v1 Rust fast-path is the
  accelerator for exactly this loop.

## Where the hook's reads come from (APRV-188)

A hook is a fresh process per gated tool call, so it starts with nothing
remembered and verifies the chain from genesis before it may decide anything.
That cost is linear in the log: measured on a ten-thousand-record log it was
65 ms of a 371 ms invocation, growing by about 6.5 ms per further thousand
records. The daemon, meanwhile, holds a warm cache and re-verifies only the
appended tail on every tick.

So the daemon publishes what it verified, at
`.approval/log/verified-head.json`, and a hook uses it instead of walking:

```json
{"v":1,"log":"/repo/.approval/log/events.jsonl","schema_dir":"",
 "byte_length":3391938,"sha256":"…","lines":10008,
 "head":{"seq":10008,"hash":"…"},"verified_at":"…","pid":812}
```

**It is an endorsement of bytes, not a source of records.** It says: the first
`byte_length` bytes of this log, whose SHA-256 is this, verified clean and end
at this head. The hook then, on its own:

1. reads the log itself and computes the SHA-256 of those bytes — the proof, and
   the same one the in-process cache pays on every cached read;
2. parses the endorsed lines itself and re-derives the head and the line count,
   so a snapshot naming a head those bytes do not reach is refused by arithmetic
   rather than trusted;
3. re-checks the chain links (`alg`, `seq` succession, `prev` linkage) over its
   own parse;
4. walks everything appended past the endorsed prefix in full, cold, exactly as
   it walks a whole log today.

**Anything it cannot prove, it ignores.** A snapshot that is absent, stale,
truncated, for another log, verified against other schemas, owned by another
user, writable by group or other, malformed, of an unknown version, or wrong in
any of the checks above is dropped without comment and the hook verifies from
genesis. There is no failure mode where a hook is *worse off* for a bad
snapshot; the worst case is the behaviour of a machine that has never run the
daemon. `approval doctor`'s `verified-snapshot` row says which of the two is
happening.

What the hook takes on the publisher's word is exactly two checks over bytes it
has itself proved are the bytes the publisher named: the `event` schema
validation and the per-record hash recompute. That residue is not a new
capability. A snapshot can only endorse bytes already in the log file, and
anyone who can write `verified-head.json` can write `events.jsonl` beside it —
where, the chain being unkeyed, they could recompute a self-consistent forged
log that passes a cold walk too. The ownership and permission checks are what
keep that sentence true under a loose umask.

The file is local, derived, gitignored, and never evidence. Deleting it costs
latency and nothing else.

## The one decision the hook cannot make: the live draw (APRV-208)

`supervised-live` is the autonomy level this repository's own `policy.edit`
class runs at: one in ten edits blocks on the gate, the rest are sampled after
the fact. Which tenth is an HMAC under the operator's sampling secret, and the
hook holds no such secret. It cannot: the hook is a child of an agent session,
so a secret it could read is a secret the agent could read, and an agent that
can compute its own luck can grind its payload until the draw comes up
unsampled. That is why nothing sources the secret into a hook process, and why
nothing may.

For a fortnight the consequence was that the draw failed closed on every call
and `supervised-live` was, in practice, `manual`: 15 of 15 actions gated
(APRV-184). The hook now asks the daemon instead. One JSON line over an
owner-only Unix socket at `.approval/daemon/draw.sock`, one line back, and the
answer carries an HMAC over the question and the verdict that the hook cannot
check and therefore records, for an operator holding the secret to recompute
later from the request's own `action_key`, `payload_hash` and `policy_sha256`.

Three properties matter to anyone reading a hook decision:

- **Failure is always toward the human.** No socket, a socket nothing answers,
  or an answer that does not match the question asked each gate the action,
  under their own names (`draw-daemon-absent`, `draw-daemon-stale`,
  `draw-answer-invalid`). The worst a broken, absent, or hostile daemon can do
  is ask you to tap.
- **The daemon derives the rate itself.** It does not take the asking process's
  word for the class or the rate: it resolves both from its own policy and
  echoes what it derived, and the asker refuses an answer that does not echo the
  question it asked. A hook and a daemon reading different policy files fail
  closed rather than agreeing on the wrong rate.
- **The socket is not a private oracle.** It answers only for an action already
  registered in the verified log with exactly the payload hash being asked
  about, so every candidate a grinding agent could try is permanently in the
  append-only log, in order, and countable by anyone.

If `approval doctor`'s `live-draw` row is failing, `supervised-live` is gating at
100% on this machine, and the fix is to start the runtime in a shell where the
secret resolves. See "supervised-live needs this process up" in
`docs/dogfood-cutover.md`.

## The backstop outside the session: `scripts/protected-path-guard.mjs`

Everything above runs inside the agent's session, which is the right place for a
gate and the wrong place for the gate's own audit. A session whose harness never
invoked the hook produces no evidence that it did not, so from the log alone
such a session is indistinguishable from one that never existed.

The guard asks the same question where the answer cannot depend on session
wiring: it takes two commits, asks git which protected paths changed between
them, and requires evidence in the committed hash-chained log for each change.
Human approval follows `APPROVAL.md`: a policy-permitted unattended edit does
not need an extra human grant merely to satisfy CI.

```sh
node scripts/protected-path-guard.mjs --base "$(git merge-base origin/main HEAD)" --head HEAD
```

Exit 0 is a clean verdict, 1 is a protected path with no evidence (or a log that
failed closed), 2 is usage, 4 is "the guard could not look". Every blob it reads
comes from `git show <ref>:<path>`, never from the working tree: a guard that
read the checkout could be told a different story than the pull request carries.

### The unit of judgment is one commit (APRV-375)

The range above is enumerated rather than diffed. For every commit in
`base..head` the guard replays that commit alone: base is its first parent, head
is the commit, the changed paths are the ones it touched, and the timestamps are
its own pair. The pull request passes when every commit does, and the report
lists each commit with its verdict and the records that covered it.

A grant binds ONE edit, so that is the unit the guard asks about. The combined
base-to-head diff, which it replayed until 2026-09-19, is a change nobody made
and no record can cover: PR #427 failed it with fourteen uncovered lines while
each of its three commits was separately granted. Nothing escapes the smaller
question, because every byte that differs between the two trees was written by
some commit of the range; a merge contributes only what it resolved, which is
its dense combined diff (`--cc`), judged against its first parent, and a merge
that took one parent's bytes verbatim is listed as skipped. Work the branch
absorbed by merging `origin/main` is main's own and is excluded by two-dot
semantics, since the base is `git merge-base origin/main HEAD`.

`approval doctor`'s dark-session row judges the same unit through the same
helper, `src/core/commit-guard.ts`, so it cannot answer FAIL for a change this
guard passes.

### What counts as evidence

Verdicts distinguish human attestation, human grants and policy-authorized file
execution. Attestation covers two different surfaces.

| verdict | what it establishes |
|---|---|
| `attested` | CONTENT-level. The policy file's bytes at the head commit hash to a digest some `policy.updated` record carries, which is what `approval policy amend --commit` writes. No grant is sought, which is how amendment pull requests pass — they have an attestation and would never have a `policy.edit` grant. |
| `attested` (a gate ORGAN, APRV-272) | CONTENT-level, and PATH-bound. The organ's bytes at the head commit hash to a digest a `gate.organ.attested` record carries **for that same path**, which is what `approval policy attest --organ <path>` writes. A digest attested for another organ is not evidence for this one. The organs need this more than the policy file does: they are `policy.core`, `policy.core` is human-only, and the gate mints nothing for a human-only class, so `granted-file` and `granted-command` cannot exist for one however carefully a human edited it. PR #300 is that case: hand-committed `PostToolUse` entries that no evidence in the world could have passed. A deleted organ has no bytes at head and so cannot be attested; that fails, which is the fail-closed direction. |
| `granted-file` | HUNK-level. An `approval.granted` of class `policy.edit`, `policy.core` or (since APRV-266) any `policy.edit` sub-class, whose `payload_hash` resolves in the committed payload store to material whose `file` names this path. Since APRV-124 the hook binds the CHANGE rather than the touch, so the payload carries the exact edit, and since APRV-202 that is what is checked: the granted `after` bytes must occur verbatim in the blob at head, the `before` bytes in the blob at base, and the lines they contain are the ones they cover. |
| `granted-command` | ATTRIBUTED, one notch weaker. The granted command is re-run through this runtime's own `classifyCommand`, and it counts only when a segment classifies as a granting class BECAUSE of a word naming this path (`ClassifiedSegment.path`, or another word of that same segment that resolves exactly to this checkout's copy of the path — a batch names several files and the field holds one). A mention is not a grant: `cat SPEC.md` is `read.shell` and proves nothing. A command payload describes no bytes, so it covers the whole path only with the three tests below. |

APRV-316 adds `policy-authorized-file` evidence from a verified
`execution.started`. It requires a preceding unique registration matching the
task, action, protected-path class and payload hash, then recomputes that hash
from the stored Edit or Write payload. The same exact before/after anchors and
hunk coverage apply. The payload's `file` must name this checkout's copy of the
path: the hook binds an ABSOLUTE path (`fileToolGate` resolves the declared
target against the session's `cwd`, so a worktree edit of SPEC.md is recorded as
`/…/.claude/worktrees/<name>/SPEC.md`), and since APRV-337 this tier accepts
that shape by matching its trailing segments, as well as the bare
repository-relative path, because for Edit and Write material the bytes are the
proof (`before` in the blob at base, `after` in the blob at head, the replay
reaching HEAD byte-identical), so a scratch copy holding other bytes covers
nothing; a relative path with extra leading directories such as `dry/SPEC.md`
still names nothing here, and `granted-command` keeps its stricter `cwd`-join
rule because a command payload describes no bytes.
Backslashes and `..` segments are rejected, and conflicting applicable path classes in the
base/head policy entries leave this evidence tier unavailable, including
conflicts between directory and file rules.
The start must precede the change within the permitted
window, and an unresolved approval cycle cannot become unattended evidence.
Registration alone, a current policy allowance, an unrelated class, shell
attribution, raw patch text and changes limited to whitespace or file metadata
cannot supply this evidence. Human-only organs
retain their existing protection.

Inline edits can share a line or depend on an earlier approved edit. When
line coverage is insufficient, the guard can replay eligible exact `Edit`
records in execution order from the committed base file. Each applied edit
must have one unique, nonempty before-state match. The result must equal the
entire committed head file byte for byte. The guard tries no alternative edit
orders and accepts no input hybrids or replace-all edits. A human grant also needs its
matching execution start and registered payload binding; the grant alone is
insufficient for replay. The same class, path, hash and timing restrictions
apply. An extra unapproved change on an otherwise approved line still fails.
Replay also refuses decoded text containing Unicode replacement characters,
where the original bytes cannot be established from the decoded blobs.

This verdict records authorization by the gate, not a human decision or proof
that execution completed. CI trusts the verified runtime record; it does not
independently repeat the secret live-sampling calculation. Missing evidence
still fails closed.

There is deliberately **no class-level pass**. A `policy.edit` grant that exists
but names some other file is not evidence that anybody saw this edit, and
accepting it would let one approved edit launder every other edit beside it.
Class-level grants appear in the failure text as diagnosis, never as a verdict.
A grant whose payload the committed store does not carry is likewise not
evidence, and the failure names those hashes.

Routing changes which class opens the door and nothing about what decides
(APRV-266). Both a grant of the routed sub-class and a grant of `policy.edit`
itself are accepted for a routed path: the first is the ordinary case once a
policy adopts routing, and the second is accepted because a routing is itself a
policy edit and the two are never synchronized — a grant taken before the
routing existed was correct evidence for the edit it authorized, and adopting a
routing must not retroactively invalidate it. The naming and coverage tests are
untouched.

Where several grants qualify, the report names the strongest and then the
nearest, rather than the first one it happened to find. A true verdict resting
on a misleading reason is the kind of pass that survives review and then misleads
whoever reads the log after an incident.

### Grants go stale

Naming the path is necessary and not sufficient, because grants accumulate
forever: without a recency rule, a `git add SPEC.md` granted on 2026-08-20 passes
a SPEC.md edit made on 2026-08-29, and any path ever approved is approved
permanently. So evidence must also sit within seven days of the commit that
introduced the change, **on either side of it**. Either side, because both
orderings occur: a grant shortly before the commit is the ordinary case, and a
grant shortly after is the grant-follows-write anomaly (APRV-200), which is a
defect in its own right but a complete consent trail, and not this guard's to
adjudicate.

When git cannot date the change at all, no bound is applied rather than a weaker
one invented: a bound against the head commit would pass everything, since every
record in the log at head is already before it. The finding says which of the two
it got, every time.

The bound used to be the whole answer, and that was the guard's weakest joint: a
repeat edit to the same path inside the window inherited the earlier grant, and
PR #187, #196 and #207 each passed on a grant that authorized some earlier edit.
Since APRV-202 the window is a pre-filter and coverage is the verdict.

### Coverage: the change, not the path

The guard reads the blob at base and at head, reduces the difference to the
substantive lines added and removed, and requires every one to trace to the
bound material of some in-window grant. Coverage may be assembled from several
grants, and the finding lists every contributor.

- A **file grant** covers the lines its own `before`/`after` (or `content`)
  bytes contain, and only when those bytes are anchored: the after-state occurs
  verbatim in the blob at head, the before-state in the blob at base. A granted
  edit whose after-state is not in head approved something that did not land,
  and it covers nothing.
- A **command grant** has no bytes to check, so it is attributed instead, and
  three tests all have to hold. Its write has to land at THIS checkout's copy of
  the path (the payload's `cwd` joined with the repository-relative path equals
  the word the classifier matched); the log has to carry the RUN, an
  `execution.started` for the grant's `action_key`, because a grant nobody spent
  authorized a command that never ran; and that run has to sit within six hours
  of the commit and NOT after it, because a command's effect follows its own
  `execution.started`. The finding names the run it attributed the change to.
- A change that alters no substantive line (whitespace, a mode bit) has no hunk
  to cover, and a grant naming the path inside the window is still required. A
  change that only REORDERS lines is an uncovered hunk, not an empty diff.

Three limits, stated rather than buried. Coverage is by line text and not by
position, so an added line whose exact text appears in some granted edit counts
as covered wherever it landed; tightening that to positions would fail every
rebase and re-indent. Blank lines neither need coverage nor give it. And a
command grant still authorizes the whole file for the duration of its run, which
is as fine as a payload naming a script can get.

### The log lags, so ordering is a rule

The committed log on `main` trails the primary checkout's live log, because
advances land periodically as records pull requests. A grant made this morning
may not be on `main` yet, and the guard reads committed trees only. That is an
ordering rule rather than a bug to paper over, and every failure states it:
**the log advance carrying the grant must be pushed to a records branch or
merged to `main` before or with the protected-path pull request.** Each failure
also names the window it searched, the seq and timestamp range of the log it
read, so a reader can tell "the grant is not there" from "the grant is newer
than this log".

### When the log lags (APRV-260)

A grant becomes evidence the moment ANY committed copy of the log carries it:
a pushed `records-*` branch counts, and so does `main`. Both merges are no
longer required, because the guard does not read head's log alone.

- **What it reads.** Candidates, in order: the head ref, `origin/main`, and
  every `origin/records-*` branch. Each is verified end to end, and a candidate
  is admitted only when it carries HEAD's own last record (same seq, same hash,
  at the same index), which is what makes it a longer stretch of the same chain
  rather than a different history. The freshest admitted copy wins, payload
  bytes are read from it and then from head, and the report leads with the line
  `log from origin/records-log-2026-09-05, seq 1..19207 (head carried 1..16428)`,
  in `--json` as `log_source`.
- **Head still defines the chain.** A candidate that does not anchor is
  `diverged` and is never read, whatever it contains and however long it is; one
  that does not verify is `unverified` and is named in the output. A head log
  that is missing, unverified, or empty admits no extension at all: the guard
  falls back to head and fails closed, as it did before.
- **If it still fails,** the grant is in no committed copy yet. Wait for the
  next advance, or ask the operator to run `approval log advance` in the primary
  checkout; the push to a records branch is enough, the merge can follow later.
  `.github/workflows/guard-rerun.yml` re-runs the failed guard job of every open
  pull request when an advance reaches `main`, so the stale red check clears
  without anybody clicking it. Nothing re-decides on the pull request's behalf:
  the guard runs again and reaches its own verdict against the newer log.

### The evidence surface is not a protected write surface

`.approval/` is protected wherever it sits, and a records pull request changes
`.approval/log/events.jsonl`, the payload store beside it, and the regenerated
`QUEUE.md`. Demanding a grant for those would demand a grant for the evidence
and make it impossible to land the commits this guard reads. Exactly those three
prefixes are exempt, and they are reported by name in the output rather than
silently dropped. Everything else under `.approval/` — the vault, the
environment map — is still a protected write.

`policy.protected_paths` is read from BOTH sides of the diff and unioned, so a
change that drops an entry cannot un-protect the file it was protecting on the
way in. The built-in set of `core/command-class.ts` holds regardless, and the
guard shares that predicate with the hook: a CI guard whose idea of "protected"
drifted from the hook's would fail changes the hook already gated and pass ones
it would have caught.

### Fail closed

A missing log (`log-missing`), a log that does not pass chain verification
(`log-unverified`), a protected path nothing in the log names (`no-evidence`), a
change whose lines trace to no granted material even though grants DO name the
path (`uncovered-hunk`), and a change whose blobs could not be read at both
commits (`change-unreadable`) are all failures. The first two fire before any
evidence is sought, so an unreadable log is never mistaken for "no protected
paths changed", and records that have not passed verification are never read for
evidence at all (SPEC.md §11.1 invariant 1 applied to a new surface).

`uncovered-hunk` and `no-evidence` are separate because the reader's next move
differs. `no-evidence` says nobody approved anything about this file, and the
question is whether the hook fired at all. `uncovered-hunk` says somebody
approved something about this file and it was not this: the grant is real, the
consent trail for THESE bytes is missing, and the fix is to take the change to
the gate rather than to hunt for a lost record. The failure prints the uncovered
lines and why each naming grant was set aside.

### Prior art

An earlier attempt at this guard is PR #169 (`scripts/protected-grant-guard.mjs`,
unmerged). Two of its choices are worth recording because they differ. It
anchored paths against checkout roots recovered from the log's own worktree
summaries instead of matching path suffixes, which is stronger than what is
implemented here and remains the better answer to "two files with the same
repository-relative path in two checkouts". And it refused command-derived
grants outright, on the ground that the bytes a human read were the command line
and not the diff — correct as far as it goes, but it would fail the shell-granted
`CLAUDE.md` edits this repository actually makes, so the classifier-checked
`granted-command` verdict above is used instead. Its per-session census of hook
task ids is what established the root cause recorded in APRV-151.

## Related

- [docs/cursor-hook.md](cursor-hook.md) — the second adapter, and the one that
  first needed a per-harness verdict dialect.
- [docs/codex-hook.md](codex-hook.md) — the native hook whose contract withholds
  the per-call working directory, which is why its shell tool is refused outright.
- [docs/grok-hook.md](grok-hook.md) and [docs/muse-hook.md](muse-hook.md) — the
  two harnesses that fail OPEN, and the SPEC precedent that follows from it.
- [docs/hermes-hook.md](hermes-hook.md) — Hermes Agent, the first adapter since
  this one whose harness documents a fail-CLOSED hook, and the only one whose gate
  organ lives in the user home rather than in the repository.
