# Gating Hermes Agent

`approval hook hermes` answers Hermes Agent's `pre_tool_call` hook in Hermes's
own dialect. It resolves every command through the same deterministic core as
`approval hook claude-code`, `cursor`, `codex`, `grok` and `muse`: same
classifier, same policy, same log, same refusal codes. What differs is the wire
format, the event names, and one thing no previous adapter has had.

Read the next three sections before you commit anything.

> ## THE HOOK IS FAIL-CLOSED, MEASURED, AND ONLY ABOVE A VERSION FLOOR
>
> The probe has run (2026-09-21, 60 envelopes, APRV-398's notes). On Hermes
> `main` at `118984d7` a per-entry `fail_closed: true` **BLOCKED all three ways a
> hook can be broken**: the armed crash was refused, the armed garbage was
> refused, and the armed hang was refused at exactly 300s, the per-entry cap. So
> `approval hook hermes` is the first adapter since Claude Code that is a **gate**
> rather than a backstop.
>
> **The floor: a build at or after `main` `118984d7` of 2026-09-20.** `v0.21.3`
> (build `2026.9.14`) does not know the key and **fails open silently** — the same
> three trials all proceeded on it — and `hermes hooks list` renders no
> `fail_closed` flag on either build, so the listing cannot be used to tell them
> apart. Both builds report the same semver, so the floor is compared on the
> BUILD DATE and the upstream commit that `hermes --version` prints:
>
> ```text
> Hermes Agent v0.21.3 (2026.9.14) · upstream 913d4098    <- fails open, silently
> ```
>
> `approval doctor`'s `harness-version-unverified` row reads that line and fails
> when the installed build is below the floor. It is the only surface that
> notices, because a hook cannot report from inside a failure that did not stop
> anything.
>
> **What a record keeps of that line (APRV-419).** The `harness_version` a
> Hermes `task.registered` or `gate.bypassed` carries is the line's
> printable-ASCII prefix, trimmed: `Hermes Agent v0.21.3 (2026.9.14)`. The
> middle dot is U+00B7, outside the printable-ASCII rule the log's write boundary
> applies (SPEC.md §11.1 invariant 3), so it and everything after it, the
> upstream commit included, are cut. Before APRV-419 the whole line was refused
> and no Hermes record carried a version. The doctor row now compares the
> recorded prefix against the installed one like any other harness; the floor
> above is still read from the full installed line, because it needs the commit.
>
> **A `post_tool_call` event is NOT evidence the tool ran.** It fired 29ms after
> an exit-2 deny and again after the refused hang. Hermes reports the end of its
> own dispatch, not the end of an execution, so the post half reads an outcome
> from the event's result and treats a result it cannot read as unreadable rather
> than as a completion.
>
> What is still **UNPROBED** is listed under "Still UNPROBED" below, five items,
> each with what would settle it. Nothing in this document is a guess
> about a field's NAME: those came from the published source of
> [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) on
> 2026-09-20 and the live run confirmed them.

## The fail-CLOSED hook, measured, which no harness since Claude Code has

This is why the adapter exists at all, and it is the thing the probe was pointed
at.

Every hook entry takes a per-entry `fail_closed`. With it set, three hook
failures become a **block** rather than a shrug. The right-hand columns are the
live run rather than the dispatcher's source:

| The hook… | `fail_closed: true` on `main` `118984d7` | On `v0.21.3` (2026.9.14) | Without the key |
| --- | --- | --- | --- |
| cannot be spawned (armed `crash`) | **blocked** | proceeded | proceeds |
| exceeds its `timeout` (armed `hang`) | **blocked at 300s** | proceeded | proceeds |
| prints stdout that is not a JSON object (armed `garbage`) | **blocked** | proceeded | proceeds |

Grok Build and Muse Code fail open on all three with no setting to change it
(`docs/grok-hook.md`, `docs/muse-hook.md`), so both adapters are enforcement only
while healthy. This one is a gate in the SPEC.md §11.1 sense, above the floor.

**Four caveats, and none of them is small.**

1. **The version floor.** `v0.21.3` ignores the key with no warning of any kind:
   it is not an error, not a startup complaint, and not visible in
   `hermes hooks list`. A deployment that pins an older build has a backstop while
   believing it has a gate. `approval doctor` is the check.
2. **The default is `false`.** An entry without the key fails open on every build.
   Set it on every entry; `approval hook hermes --help` prints a block that does.
3. **It does not cover a hook that exits non-zero having printed NOTHING.** The
   condition requires a non-empty stdout, so a crash with no output slips past
   it. That gap is covered here rather than by the key: **this adapter's deny
   exits 2**, which Hermes treats as an unconditional block, so every refusal it
   reaches blocks on the exit code alone, including the ones where the body never
   made it out.
4. **A hook Hermes never registered cannot fail either way.** See "The silent
   no-op" below. It is still the most dangerous thing in this document.

One thing the run showed that no reading of the dispatcher would have: **after a
block, the model retries the same effect through another tool or another path.**
The refused crash write reappeared as a second `write_file` under
`$HERMES_HOME/cache/scratch`, and the refused garbage write reappeared as a
`terminal` command. That is the reason every gated tool is covered by the
working-directory refusal below rather than the shell tool alone.

## The silent no-op, which is worse than an error

The first time a hook command runs, Hermes prompts on a TTY — *"Hermes is about
to register a shell hook that will run a command on your behalf… Commands run
with your full user credentials"* — and remembers the answer in
`$HERMES_HOME/shell-hooks-allowlist.json`.

**With no TTY and no consent setting, Hermes silently skips registering the
hook.** Not an error, not a warning that stops anything: the hook simply never
fires, and the session runs ungated with nothing saying so. A sandboxed tenant is
exactly that case.

So one of these must be set, and a deployment that forgets it has no gate:

- `hooks_auto_accept: true` in `$HERMES_HOME/config.yaml`, or
- `HERMES_ACCEPT_HOOKS=1` in the environment, or
- `--accept-hooks` on the command line.

`approval doctor` is the check that catches the omission after the fact: its
`harness-version-unverified` row reads `$HERMES_HOME/config.yaml`, reports whether
this checkout's hook is registered anywhere at all (APRV-398 gave the same row to
`grok` and `muse`, which had never had one), and since APRV-415 also reports a
build below the fail-closed floor.

The gateway pass added one fact to this section: **the hooks DO fire for gateway
sessions**, pre and post, when consent was recorded earlier from a TTY. What is
still unprobed is first use with no prior TTY approval, which is the sandbox case,
and that is precisely why one of the three settings above is mandatory rather than
convenient.

## The dialect: one form each way, and the allow is not what you would guess

Hermes's shell-hook parser accepts two block dialects, tried in this order. Every
row below was measured one trial at a time under `fail_closed: true`:

| Form | Blocks? |
| --- | --- |
| `{"action":"block","message":"…"}` | **yes**, observed (its own) |
| `{"decision":"block","reason":"…"}` | **yes**, observed (Claude-compatible) |
| exit code 2, with nothing on stdout | **yes**, observed, on `pre_tool_call` only |
| every dialect at once (`deny-mixed`) | **yes**, observed — Hermes tolerates a superset |
| `{}`, or an empty stdout | allows, observed |
| an invented `{"action":"allow"}` | allows, observed (it falls through as an unrecognised directive) |

**This adapter emits the native form, at exit 2, and nothing else.**

The native form over the compatible one because it is the shape the parser tries
first and the one least likely to be dropped by a release that tidies up a
compatibility layer. One form rather than both because of Muse: there, a verdict
carrying a key the harness did not support was itself unparseable, an unparseable
hook was a failed hook, and a failed hook failed open — so being *more* explicit
made the refusal *weaker*.

**Hermes is not Muse on that point, and the mixed payload blocked here.** One
dialect is kept anyway, and the reason is now the smaller one: the tolerance is a
property of one release, and a verdict whose meaning depends on how much of it the
harness understood is a verdict a reader cannot check. The measurement is in the
table so that a future task weighing the same question starts from it rather than
from this paragraph.

Exit 2 **as well as** the body, which is the one place Muse's lesson does not
carry over, and the difference is in Hermes's own code rather than in taste.
Hermes defines a blocking exit code, applies it to `pre_tool_call` and to no
other event, and states the precedence itself: the call is blocked whatever
stdout said, and the message is taken from the stdout directive first, from
stderr second, and from a default third. The body and the exit code are therefore
not two accounts of one answer that the harness has to reconcile — they agree by
its own rule. And exit 2 is what closes caveat 2 above.

**THE ALLOW IS `{}`.** Hermes has no allow directive. Its parser returns "no
directive" for an empty stdout, for `{}`, and for any JSON object naming no
directive key, and no directive means the call proceeds. So:

- `{}` rather than an empty stdout, because a human reading a log can tell a hook
  that decided from a hook that printed nothing — and under `fail_closed: true`
  those two are meant to mean opposite things;
- `{}` rather than an invented `{"action":"allow"}`, because that would be an
  allow only by falling through the parser's unrecognised-directive path, and a
  verdict that works by not being understood is one release away from being a
  block. Under `fail_closed: true` a parse failure blocks, so the invented
  spelling would stop a session rather than permit it.
- The allow therefore carries **no reason in the body**. It goes to stderr
  instead (`approval hook hermes: allow — …`), naming the classes authorized and
  the loop floor's own words when one stood. Hermes reads stderr only as a block
  message at the blocking exit code, which an allow never uses.

**Both halves are measured.** The `allow-empty-object` trial created its file
under `fail_closed: true`, which licenses `{}`; `allow-action-allow` also created
its file, which is the invented spelling working *by falling through*, and is
exactly why it is not shipped.

## Installing it

The file a human commits is **`$HERMES_HOME/config.yaml`**, and it is not in the
repository. Hermes has no project-local configuration directory: `HERMES_HOME`
comes from a context override, then the environment variable, then a default this
page deliberately does not build on.

**Name the home, and spell its last segment `.hermes`.** On this machine there is
one home, under the Hermes checkout rather than under `$HOME`, and every example
below uses it:

```sh
export HERMES_HOME=/Users/carter/dev/hermes/.hermes
```

Two reasons, and the first is enforcement rather than tidiness. The classifier is
pure and reads no environment, so it cannot know what `HERMES_HOME` points at: it
recognises the organ by a **`.hermes` path segment**. A home whose last segment is
spelled anything else — `/Users/carter/dev/hermes/home`, which is what the
2026-09-20 install created before it was renamed — holds the same `config.yaml` and
the same allowlist, and a write to it classifies as an ordinary workspace or
out-of-scope write rather than `policy.core`. The rule generalizes: any
`HERMES_HOME` is fine as long as its last segment is `.hermes`
(`/srv/tenant-7/.hermes`), and nothing else gets this protection.

The second reason is that a home nobody named is whatever `$HOME` resolves to in
the process that happens to start Hermes, and the live run caught a gateway service
and a terminal disagreeing about exactly that.

With the last segment right, the organ is recognised wherever it sits.
`.hermes/config.yaml`, `.hermes/agent-hooks/`,
`.hermes/shell-hooks-allowlist.json` and `.hermes/hooks*` are `policy.core` at any
path position, so `/Users/carter/dev/hermes/.hermes/config.yaml` and a
repository-relative `.hermes/config.yaml` both match: the classifier's segment walk
was already position-agnostic and nothing was extended for this. An agent that
could write any of them could write itself out of the gate, and the allowlist is
the sharpest of the four — an agent that could edit it could pre-consent itself to
a hook command of its own.

`$HERMES_HOME/.env` and `$HERMES_HOME/auth.json` are a different class again:
`account.credential`, human-only, because what leaves the machine there is the
secret rather than the rule. That is the same split `.approval/env` has.

**The home's other organs (APRV-511).** Three more paths change what the
gateway runs, read off Hermes v2026.9.24's loaders, and on an Agent Village box
the agent's uid owns all three:

| Path under the home | Why it is an organ | Write | Read |
|---|---|---|---|
| `config.yaml`, `config.yml` | the `hooks:` entries and `plugins.enabled` | `policy.core` | out of scope or `read.shell` |
| `agent-hooks/`, `hooks*`, `shell-hooks-allowlist.json` (and `.lock`), `approval/` | the hook scripts, the consent allowlist, the hook's own configuration | `policy.core` | unchanged |
| `.env`, `.env.*`, `auth.json` | the home's secrets; `.env` loads with `override=True` | `policy.core` | `account.credential` |
| `hermes-agent/` (all of it) | the runtime's source install: its code, its venv, its bundled `plugins/`, and its PROJECT_ROOT `.env`, which `load_hermes_dotenv` loads after the home's and which sets any name the home's left absent | `policy.core` | `hermes-agent/.env` and `.env.*` (except `.env.example`) `account.credential`; the rest unchanged |
| `plugins/` (all of it) | user plugins load from here (`plugins_discovery.py`), the gate's own `av-approval` and its `custody_keys.json` among them | `policy.core` | unchanged |
| `.op.env` (and `.op.env.*`) | the 1Password bootstrap file, loaded into the gateway with `override=False` | `policy.core` | `account.credential` |
| `scripts/` | scheduled job scripts run with no `pre_tool_call` | `cron.manage` | unchanged |
| `cron/` (all of it) | the scheduler's store: `jobs.json` is what `cronjob_manage` writes | its usual class, and `cron.manage` too | unchanged |
| `skills/` (all of it) | the agent's skills: what `skill_manage` writes | its usual class, and `skill.manage` too | unchanged |

Reading the runtime's or a plugin's source is not an edit, so those reads keep
their class. `plugin-data/` (Hermes's per-plugin state), `memories/`,
`sessions/` and `workspace/` stay ordinary work. A project's own
`.hermes/plugins/` (`HERMES_ENABLE_PROJECT_PLUGINS`) matches the same row. The
home and these names compare without case (a case-insensitive filesystem opens
`~/.Hermes/Plugins` as the home's), and a `..` below the home is resolved
before the rows are read (`~/.hermes/workspace/../plugins/x` is the plugin
directory), the stricter of the two readings winning. An unexpanded
`$HERMES_HOME` or `${HERMES_HOME}` is the home in the pure classifier too, so
`approval hook classify -- 'echo x >> $HERMES_HOME/config.yaml'` answers
`policy.core` without a disk pass; any other unexpanded variable (`$X/.env`,
`${D}/plugins/x`) may be the home, so its organ and credential rows apply.
A command substitution in a path word is read the same way (`$(echo
~/.hermes)/plugins/x`, `$(pwd)/../plugins/x`), and an unquoted brace group is
expanded first, each word judged (`~/.hermes/plugin{s,s}/x`,
`~/.hermes/.op.en{v,v}`), the strictest answering (APRV-511 refuter round 1).

Other write forms that reach the organs, and are judged as writes: a download's
output (`curl -o F`, `-O`, `--output-dir D`; `wget -O F`, `-P D`, and wget's
default name in the working directory), GNU `cp -t<dir>`, and a link whose
SOURCE is an organ or a credential (`ln -s ../plugins p`, `ln ../.op.env h`,
`cp -s`, `cp -l`), which is refused when it is planted because a later write
through it may be one the hook cannot see. Under the Hermes hook, a
side-effecting command run from inside `hermes-agent/`, `plugins/` or another
`policy.core` directory other than the home root (`git pull`, `git apply`,
`git reset --hard`, `npm install`, `git clone x`), and `git --work-tree` or
`--git-dir` naming one, is `policy.core`, as `hermes update` is. curl and wget
options are read from a table (long options by unique prefix, every short
cluster); a download with an option the table does not know, an ambiguous
prefix, or a config source (`curl -K`, `wget -e`) is `policy.core` under rule
`fetch-output-unknown`, since its output cannot be placed. An unmatched brace
stays literal, and a word only a stray brace keeps from an organ or a
credential is judged as that organ. A brace sequence that makes one word
(`plugin{s..s}`) is judged as that word; a word whose groups would make more
than 256 words, or take more than 1,024 expansions, is `policy.core` to write
(`account.credential` to read), unless every group yields plain numbers
(`echo {1..300}`, `touch f{1..300}`): those words differ only in digits, which
no organ or credential name turns on, so the first one answers for all. Every file curl or wget writes by option is a
write target through the landing check (`-o` placed in `--output-dir`, `-D`,
`-c`, `--trace`, `--trace-ascii`, `--libcurl`, `--etag-save`, `--stderr`,
`--hsts`, `--alt-svc`, `-w '%output{FILE}'`; wget `-O`, `-o`, `-a`, `-P`); an
output a variable decides, or a `-w @FILE` format, is `policy.core`, and so is
one holding `#<digit>`, which curl fills from a URL glob (`curl
'https://e/{s}' -o ~/.hermes/plugin#1/x`); `--output-dir` is joined onto an
absolute `-o` as well, as curl does. `cp`, `mv`, `ln` and `install` read `-t`
anywhere in a short cluster and `--target-directory` by unique prefix. The
class rule that ends the spelling chase (fix round 3): a `curl`, `wget`, `cp`,
`mv`, `ln` or `install` argv word the shell may still turn into an option (an
unquoted variable or `$(…)` anywhere in it, a variable at its head quoted or
not, an unquoted glob at its head, a brace group making a word that begins
with `-`, or an unquoted expansion in an option's value) makes the write
target unknown, so the command is `policy.core` (`fetch-output-unknown`,
`copy-target-unknown`) unless the word follows `--` (`cp -- "$f" bak/`,
`cp ./*.md docs/`, `curl -o out.json -- "$URL"` stay ordinary). Since 0.4.7
(EDGEOS-BLOCK), when a policy reserves `policy.core` and the cause is a curl or
wget word that starts with `$` (`curl "${BASE:-https://h}/x"`), the human-only
refusal ends with one fixed remedy line: pass the URL as the value of `--url`
(`curl --url "$VAR/..."`), which sits in a value slot and classes by its method;
wget has no `--url`, so the line names curl for both. Every other cause of the
rule keeps its refusal text unchanged.

**The `hermes` CLI and `skill_manage`.** The CLI writes the same files, so the
verbs that rewrite an organ take the organ's class, `policy.core`, under rule
`hermes-organ-write`: `hermes plugins install|update|remove|rm|uninstall|enable|disable`,
`plugins pack install`, bare `hermes plugins` (the interactive toggle),
`hermes config set|unset|edit|migrate`, `hermes hooks revoke|remove|rm`,
`hermes update` and `hermes uninstall`. Their read verbs (`plugins list|show|search|doctor`,
`config`, `config show|get|path`, `hooks list|test|doctor`) keep
`harness.launch.hermes`, and so does an unknown group. A help flag keeps the
earlier answer only as a flag in its own right (argparse prints usage and
exits), never after `--` or directly after another flag, where it may be that
flag's value; an organ group's argv carrying `--` is the write. On an Agent
Village box the overlay installs and enables plugins at provisioning, outside
any hooked tool call, so no village flow needs the agent to run these. (The
village template has no `harness.launch.hermes` row, so today every `hermes` call
there is refused `hook-harness-launch-unruled` before any of this applies; the
rows above matter the day a policy grants the launch class.)
`skill_manage` stays `skill.manage`: Hermes confines it to `skills/<name>/`
(`references`, `templates`, `scripts`, `assets`) and refuses `..`, so it cannot
reach `plugins/` or `hermes-agent/`. What a skill script or other agent code
does once it runs is outside the classifier: it runs as the same uid, which is
the custody lane's residual, not a classification.

```yaml
plugins:
  hook_callback_timeout: 600
hooks_auto_accept: true
hooks:
  pre_tool_call:
    - command: "approval hook hermes --dir /path/to/repo --timeout 4m --harness-cap 300s"
      timeout: 300
      fail_closed: true
  post_tool_call:
    - command: "approval hook hermes --dir /path/to/repo"
      timeout: 300
```

Five things about that shape:

- **The event is a mapping KEY, not an `event:` field.** `hooks:` maps an event
  name to a list of entries. An operator who copied another harness's
  `- event: pre_tool_call` shape would produce a file that configures nothing.
- **`--dir` is not optional.** It names the checkout whose policy and log the hook
  resolves against. Without it the hook resolves them from wherever Hermes happens
  to be running, and on this harness that is not the project: a gateway session's
  `cwd` was the user's home. See "The working directory is not where you think"
  below.
- **`matcher` is optional and is omitted here.** It is a regex (full match) on the
  tool name, supported on the two tool events only. Omitting it matches every
  tool, which is what a gate wants.
- **Register both events.** The pre half answers the verdict; the post half closes
  the `execution.started` records the pre half wrote, so the harness scopes of
  SPEC.md §10.2 have a failure signal to accrue. Only `pre_tool_call` can block.
- **Attest it.** It is a gate organ, so after editing it:
  `approval policy attest --organ <path> --as human:<id>` (APRV-272).

### Two timeouts bound the wait, and the shorter one wins

This is the subtlety most likely to bite, because the two numbers are in
different parts of the file and the smaller default belongs to the one nobody
would think to look for.

| Setting | Default | Maximum | What it bounds |
| --- | --- | --- | --- |
| the entry's `timeout` | 60s | **300s** | that one shell hook's process |
| `plugins.hook_callback_timeout` | **30s** | 600s | the whole hook dispatch, and it **fails closed** on `pre_tool_call` by itself |

Consequences, in order of how much they cost:

1. **Leave `hook_callback_timeout` alone and every manual-class call blocks at
   30s**, before a human has looked at their phone. Raise it.
2. **`--timeout` must be under 300s.** No entry may wait longer than the
   per-entry cap, so the 9m default wait does not fit this harness at all. The
   config above pairs `timeout: 300` with `--timeout 4m`.
3. A human therefore has **under five minutes** to answer, or the call is
   refused and the agent retries. That is a real reduction in the window this
   project's other adapters give an approver, and it is a property of the
   harness rather than a choice made here.

### The effective window: 240s once you say so, and refused until you do (APRV-423)

The 300s cap above is a ceiling on the hook PROCESS, and before APRV-423 it was
a fact this runtime was never told. When Hermes killed the hook the request it
had opened stayed pending, so a tap arriving afterwards was recorded as a grant
on a tool call nobody was holding: two records about one request, disagreeing
(APRV-410). The fix is to make the question end before its asker does.

The runtime judges every request the hook opens against the **shorter** of:

| | |
| --- | --- |
| the policy's `defaults.approval_ttl` | what the operator declared |
| the harness cap minus a **60s margin** | what this harness leaves room for |

The harness cap is what `--harness-cap` states. **Without the flag this adapter
assumes 30s**, Hermes's default `plugins.hook_callback_timeout`, because that is
the bound a Hermes install runs under until an operator raises it, and 30s does
not clear the margin: every manual-class call is refused
`hook-harness-cap-too-short` with the repair in the message, and nothing is
registered, requested or sent to a phone. (The first pass of APRV-423 assumed the
300s per-entry maximum instead, which on a default install asserted a T+240s
deadline for a hook Hermes kills at 30s: APRV-410 again, with a fictional
deadline. The review caught it; the stricter default is the fix.)

**The recommended config states both values and the flag.** Raise
`plugins.hook_callback_timeout` above the per-entry `timeout`, then pass
`--harness-cap` with the smaller of the two. The config above pairs
`hook_callback_timeout: 600` with `timeout: 300` and `--harness-cap 300s`, and
the effective approval window is then **240s**, four minutes rather than five,
unless the policy's TTL is shorter, in which case the policy wins. A stated cap is
still clamped to the observed 300s per-entry maximum (the probe above armed a
hang and Hermes refused it at exactly 300s), so `--harness-cap 10m` reads as
300s: stating one can only shorten the window, never lengthen it (SPEC.md §11.1
invariant 4). The post half opens no question, so the flag is inert there.

The margin is a constant in `src/core/harness-wait.ts` (`HARNESS_CAP_MARGIN_MS`),
and it is 60s because the daemon's TTL sweep runs on a 30s interval: two intervals
of room mean the `approval.expired` record lands while Hermes is still listening in
the common case. It is the common case and not a guarantee: the daemon skips a
sweep when the previous tick is still running, and the request's `ts` trails the
hook's spawn by intake latency, so a slow enough tick can put the record after the
kill. What keeps a late tap safe regardless is the lazy refusal: the gate judges
the lapse by arithmetic whether or not the record exists, refuses the tap
`expired`, and writes the record then. The margin buys the ordering; the refusal
is what makes the grant impossible.

Three things follow, and they matter here more than on any other adapter
because this is the harness with the smallest ceiling:

- **Say what you configured.** An entry written with `timeout: 120` under a
  raised `hook_callback_timeout` passes `--harness-cap 120s`; an entry at
  `timeout: 300` under `hook_callback_timeout: 200` passes `--harness-cap 200s`.
  The flag is the smaller of the two numbers Hermes will kill the hook at, and a
  flag that overstates it is a window the process will not live to see.
- **`approval.expired` is the runtime's record, never the hook's.** The daemon's
  sweep appends it, or `approval grant` on a lapsed request appends it before
  refusing. A tap after the window is refused with the gate's existing `expired`
  code, lands on the channel as `audit.decision_refused` carrying that code, and
  is never a grant.
- **A cap that does not clear 60s is refused** with `hook-harness-cap-too-short`
  before anything is registered or requested, and on this adapter the deny says
  exactly what to do: raise `plugins.hook_callback_timeout` above the per-entry
  `timeout`, then pass `--harness-cap` with the smaller of the two (or start
  `approval serve` with `--hook-harness-cap` for a hosted tenant).
- **The wait is clamped to the ceiling too.** `--timeout` is shortened to what
  the cap leaves after the margin, so a hook that ADOPTS a question an earlier,
  correctly-capped run opened (a retry of the same bytes, this time with the flag
  omitted) does not sit in its poll loop past a 30s ceiling and get killed: it
  reads the log once and answers `hook-timeout` at once, leaving the question
  open for the retry grace. The refusal above covers a question this run would
  open; the clamp covers one it only waits on.
- **Reading the call has a deadline too: `hook-deadline`.** A hook Hermes kills
  has decided nothing, so the hook stops its own reading of a call (classifying
  it and landing its paths on the disk) at 15s, or at the cap less two seconds
  when that is shorter: 15s under the 30s default and under `--harness-cap
  300s`, 8s under `--harness-cap 10s`. A call it cannot read in that time is
  blocked `hook-deadline`, with nothing registered or requested. An ordinary
  call is read in milliseconds; a `cat` of twenty thousand paths takes several
  seconds. The whole account is in
  [claude-code-hook.md](claude-code-hook.md#the-hooks-own-deadline-hook-deadline).

## What is gated

Tool names and argument keys are Hermes's own, read off its tool registrations:

| Tool | Role | Path carried in |
| --- | --- | --- |
| `terminal` | shell (an interpreter running `skills/<skill>/scripts/<file>` is `exec.local`, APRV-502) | `command`, with a **per-call `workdir`** |
| `write_file` | file write | `path` (plus `content`) |
| `patch` | file edit | `path` (plus `old_string`, `new_string`, `mode`, `replace_all`) |
| `read_file` | read | `path` (plus `offset`, `limit`) |
| `search_files` | read | `path`; its `target` enum selects a grep or a name search |
| `execute_code` | **refused outright**, unless the policy declares both `exec.code` keys (APRV-510) | `code`, bound by hash — see below |

**Hermes's own side-effecting tools have classes of their own (APRV-445).** They
were allowed as "not a gated tool" until the Agent Village survey of v2026.9.24
listed what they do. The class is the classifier's; what happens to it is the
policy's, so each takes an ordinary `classes:` line. The payload a grant binds is
the whole call, `{tool, input}`.

| Tool | Class | Read (allowed, no record) |
| --- | --- | --- |
| `cronjob_manage`, `cronjob` | `cron.manage` | `action: list` |
| `process_manage`, `process` | `process.write` | `action: list`, `poll`, `log`, `wait` |
| `browser_exec`, `browser_cdp`, every `browser_*` | `browser.exec` | none |
| `skill_manage` | `skill.manage` | none |
| `delegate_task` | `agent.delegate` | none |
| `send_message` | `message.send` (not agent-callable at v2026.9.24) | none |

An action the table does not know on a tool it does know takes the tool's class,
not the read. Paths under `$HERMES_HOME` add three rows, matched on a `.hermes`
path segment like the rest (so the home's last segment must be `.hermes`):
a write under `.hermes/scripts/` is `cron.manage`, because Hermes's scheduler
runs those scripts with no `pre_tool_call` at all; `.hermes/approval/` and
`.hermes/shell-hooks-allowlist.json.lock` are `policy.core` beside the allowlist
itself. A WRITE to `.hermes/.env`, `.hermes/.env.*` or `.hermes/auth.json`
(`write_file`, `patch`, `>`/`>>`, `sed -i`, `tee`, `cp`) is `policy.core`; a READ
of them (`cat`, `read_file`) is `account.credential`. Before the APRV-445 review
only the read was gated: the credential tier is consulted for reads, so a write
classified as an ordinary workspace write.

**A write into `cron/` or `skills/` is judged as the tool that makes it.** A
policy that asks about or refuses `cronjob_manage` or `skill_manage` gives the
same answer for `write_file` onto `cron/jobs.json`, a redirect, a `sed -i`, or a
`mv` or `rm -r` of the folder, of a profile's, or of the home. The class is added
beside the ones the call already has, and the strictest answer over all of them
decides: `rm -rf ~/.hermes/skills/x` is still `files.delete.out_of_scope`, an
`AGENTS.md` in a skill is still `policy.edit`, and a policy that leaves both
classes autonomous answers as it did before. The home is any `.hermes` folder,
the one `APPROVAL_HERMES_HOME` or `HERMES_HOME` names, and the `.hermes` of
`HOME` and of `APPROVAL_AGENT_HOME`, each also where it resolves to. Making a
link to a file in either folder counts as a write to it.

Reading either folder, copying out of it with `cp`, and running a skill's script
keep their classes. A program that may write what it is handed (a script, git,
`npm`, `gh`, `rsync`) takes the class for any word that names either folder, a
skill's own files and a commit message among them. What a script does inside itself is not read, so a
policy that needs these two to hold must also decide who may run one
(`exec.local`, `exec.code`). An existing hard link to a file in either folder has
no path that leads back to it and is not recognized.

**A `terminal` call's paths are judged where they land** (APRV-445 review and
recheck). Redirect targets (heredocs included) and the write positions of the
binaries whose writes are known (`cp`/`mv`/`ln`/`install`/`rsync` destinations,
every `tee`/`touch`/`rm`/`mkdir`/`truncate` operand, `sed -i` files, `chmod`
paths, `dd of=`) are resolved against the call's `workdir`, through every `cd`
before them in the command (both the directory before and after a `cd` are kept,
as a `cd` may not have run), and through `realpath` of the deepest existing
ancestor, so a symlinked parent or workdir is judged by where it lands. Because
`realpath` cancels a `..` before it reads the link in front of it, every path
(and a file tool's path) is ALSO resolved component by component as the kernel
does, a link replaced by its target and a `..` taken from what has been
resolved so far (`k/../.op.env` with `k -> ~/.hermes/skills` is the home's
`.op.env`; past a link to a file, `..` is its directory), and the stricter of
the two answers wins (fix round 3). A `..` out of something an earlier segment
of the same command writes, links, moves, deletes or extracts into (`ln -s
~/.hermes/skills k && cat k/../.op.env`), or after a program whose file effects
this pass does not model (`git`, `npm`, a script), and any path through
`/proc/<pid>/cwd` or `root`, is unknowable: `policy.core` to write and
`account.credential` to read. A read
segment's operands and a copy's sources that land on a credential are
`account.credential`, and so is a directory of credentials (see below) handed
to a recursive reader (`grep -r`, `rg`, `find`, `tar`, ...) or to a read tool
(`search_files`, Claude Code's `Grep`/`Glob`). The file a `curl` or `wget`
upload or body option reads (`curl -T ../.op.env`, `--data @F`, `-F f=@F`,
`wget --post-file F`) is judged as a read in the same way, and also takes the
class of an organ or protected path it lands on and, under a read scope,
`read.file.out_of_scope` outside it (APRV-511 fix round 5). The binary and ordinary
arguments are never resolved, so `./scripts/x.sh` or `echo approval > out.txt`
in the home are what they look like.

Where the hook runs as another user than the agent (a hosted daemon whose
`HOME` is its store), the operator names the agent's home in
`APPROVAL_AGENT_HOME` (`/home/<name>`, `/Users/<name>` or a root home; any other
value names none). Paths there are then judged as the agent's own home, not
another user's, but only where the daemon can search and read that home: a
lookup or a Claude Code settings file there it cannot read keeps the answer it
would have without the name.

`$HERMES_HOME` and `${HERMES_HOME}` expand to `APPROVAL_HERMES_HOME`, else
`HERMES_HOME`, from the hook process's environment (`~`, `$HOME`, `${HOME}` to
`HOME`). A hook Hermes spawns inherits Hermes's environment. Under `approval
serve` the hook runs in the daemon, so a hosted operator sets
`APPROVAL_HERMES_HOME` on the serve process. Unexpanded, a `$HERMES_HOME` path
is `policy.core` when written and `account.credential` when read. After a `cd`
this hook cannot resolve (`cd $X`, `cd "$D"`, `cd -`, `cd $HERMES_HOME` with the
home unknown, or a `cd` with an assignment prefix such as `CDPATH=`), every
later relative write is `policy.core` and every later relative read
`account.credential`; setting `APPROVAL_HERMES_HOME` on the serve process
removes that conservatism for the home. Reads are judged a second time by the
shared credential pass (APRV-522, see `docs/claude-code-hook.md`), which also
judges a relative `cd` operand not opening with `./` or `../` as possibly
found through an inherited `CDPATH`: after `cd project`, a later relative read
is `account.credential` when `<unknown directory>/project/<word>` could name
credential material or a gate home, and always for a recursive reader, a word
holding `..` and a `**` glob; other reads keep their class. The write judgement here does NOT assume an inherited `CDPATH`
(it would make every write after such a `cd` `policy.core`); a write landed
through one is a stated limit. `APPROVAL_HERMES_HOME` is
trusted as given: the operator sets it (under co-location the control plane sets
it from the tenant's home), and nothing an agent writes reaches the hook
process's environment. A read pattern (`cat .e*`) is expanded against its
directory when that directory exists, and is a credential read when it could
match a credential name and the directory is unknown. `<` input redirection is a
read of its target, here and in the pure classifier (APRV-503): `cat <
~/.hermes/.env` is `account.credential` from the text alone, and `cat < .env`
run with the home as `workdir` is `account.credential` once this pass resolves
the target. A copy or move into a directory (`cp x .`, `mv -t DIR`,
`--target-directory=`) writes `<dir>/<source name>`, and `tar -x` / `unzip`
write unknown names into `-C`/`-d` or the working directory.

**Only the home's own directories are organs; the rest of it is ordinary work**
(APRV-445 recheck 3). A hosted image sets `HERMES_HOME=/data/.hermes` and keeps
all agent work under it (`workspace/`, `skills/`, `memories/`, `sessions/`), so
the rules above are scoped to the gate's own directories: the home root (and a
profile home, `.hermes/profiles/<p>/`, which has the same organs), an approval
home, a home's `approval/`, and its `scripts/`. A write into `cron/` or `skills/`
is still ordinary work, with the class of the tool that writes there beside it.
A recursive read or a read tool
over a directory is `account.credential` only for the home root, an approval
home, a home's `approval/`, or a directory under a home that directly holds a
credential file (`.env`, `auth.json`, `config.yaml`, the allowlist or its lock).
With a Hermes home configured, a directory that reaches a credential file or a
gate home at any depth counts as well ("What a recursive read reaches", below).
A glob in a write is `policy.core` only when the write lands in one of the
gate's own directories or in any `policy.core` directory (`agent-hooks/`,
`hermes-agent/`, `plugins/` and below, APRV-511), or when a pattern in the path
could itself name `.hermes`, `.approval` or an organ, in its last component
(`../.h*/.env`) or in a directory component right under the home
(`~/.hermes/plu*/x`); anywhere else under the home it is a workspace write. An
unexpandable variable that decides the DIRECTORY a write lands in (`> "$OUT"`,
`>> $X/.env`, `cp f "$D/"`, `tar -C "$D"`) is `policy.core` wherever it is
written from (APRV-511, the custody recheck's M1'), since it can expand to an
organ; a variable inside a final name after a literal prefix (`out_$N.txt`)
leaves the directory known and is judged as above.

**Skill scripts run as `exec.local` (APRV-502).** The overlay's AGENTS.md routes
every skill script through `terminal` (`bun skills/index-network/scripts/welcome.ts`,
`python3 skills/agent-commons/scripts/search_forum.py --q x`), and until 0.4.3
the classifier had no row for `bun <file>` or `python3` at all, so under
enforcement each one was denied `hook-unclassified`. Rules `skill-script` (bun,
python, python3) and `node-skill-script` (node) classify an interpreter whose
first non-flag word is `skills/<skill>/scripts/<file>` (relative, `./` allowed)
or an absolute path ending `.hermes[/profiles/<p>]/skills/<skill>/scripts/<file>`.
Flags before the script come from a short allowlist of inert flags (`bun --bun`,
`--smol`; `python3 -I -u -B -E -s -S -O -q` and clusters of them; three inert
`node` flags); anything else, a `--flag=value`, inline code, stdin, a `..` or
`.` segment, a glob, a variable (`$HERMES_HOME/skills/…`, `~/.hermes/…`), a
substituted word, or any `NAME=value` assignment before the interpreter keeps
the earlier refusal. The assignment rule covers `BUN_OPTIONS='--cwd ../x'`,
which makes bun run a different directory's file, and `NODE_OPTIONS`,
`PYTHONPATH`, `PYTHONSTARTUP` and `HOME`; even `NO_COLOR=1` declines. A script under `$HERMES_HOME/scripts/`
is not this shape, and every protected and credential path in the segment
answers first. A policy that names no `exec.local` line resolves it by
`defaults.autonomy`.

The hook then looks at the disk from the call's `workdir` (and from any literal
`cd` before the script): the real script must sit under the real
`skills/<skill>/scripts/` directory it was spelled in, and no component of
`skills/<skill>/scripts` may itself be a symlink (a symlinked `workdir` or
Hermes home is fine, since both sides are resolved). Anything else is refused
`hook-unclassified`, naming where the script lands. A real path landing on
`.env`, `config.yaml`, `agent-hooks/`, `scripts/` or another organ is refused
the same way rather than given that path's class, because the direct spelling
(`bun ~/.hermes/scripts/job.sh`) is refused too. **Where the
hook cannot read the path, or the file does not exist, the text answer stands**
and a note says the disk pass could not look. That is the hosted case: under
co-location the daemon runs as `approvald` and the resident's home is 0700
`hermes`, so `realpath` fails with EACCES and the classifier's text check is the
whole check. Refusing there would deny every skill script on every box. The
same is true after a `cd` whose target the text cannot name.

**What a recursive read reaches.** With `APPROVAL_HERMES_HOME` or `HERMES_HOME`
set, a recursive reader (`grep`, `rg`, `find`, `du`, `tree`, `tar`, `zip`, a
copy, `git`, `diff`, and the `search_files` tool) is `account.credential` when
the directory it is handed, or runs in, is at or above the Hermes home or the
agent's home (`APPROVAL_AGENT_HOME`), or holds a credential file or a gate home
at any depth, links followed. A directory the hook cannot list, and a tree past
4,000 directories or 100,000 entries, takes the same answer, and so does a
reader that takes its paths from a file (`tar -T`, `--files-from`,
`--files0-from`). `~` is judged as the hook's own `HOME` and as the agent's.

**A search is judged by the paths it names.** `grep`, `rg`, `find`, `du` and
`tree` read the working directory when they name no path. When the argv proves
which paths are read, those are judged and the working directory is not, and a
pattern is not read as a path unless an entry has that name; so `grep x
notes.md` and `ls | grep x` read in a home. The proof is an allowlist (`src/cli/search-argv.ts`): every option is
listed there and spelled whole, and every word reaches the command as written
(a path may open with `~`, `$HOME` or `$HERMES_HOME`; a glob counts only for a
`grep` that does not recurse). Anything else proves nothing and the working
directory is judged: an unknown or abbreviated option, `-R`, `-d`, `-f`,
`rg -L`, `find -exec`, `$X`, an `rg` fed by a pipe that names no path, and any
line that also changes the shell (`alias`, `export`) or, where a path is named,
runs a program this pass does not know.

What stays unclassified or out of reach, stated so nobody assumes otherwise:
inline programs (`python3 -c`, `node -e`) are refused as opaque unless the policy opens `exec.code` (APRV-510, below); `dd` and
`install` have no classifier rule and are denied as unclassified; a link handed a
literal ancestor of the home, and, where no Hermes home is configured in the
hook's environment, a recursive read of one; and a READ through a variable this hook
cannot expand is judged by its spelling unless the name is a credential's
(`cat $X/.env` is `account.credential`, `cat "$F"` is not). A RECURSIVE
reader of such a word (`grep -r`, `rg`, `find`, `tar`, `du`, a copy, move or
sync source) is `account.credential` whatever it spells, since the word may
land on or above a home, and so is a recursive reader of a pattern this hook
cannot expand; a matched directory that holds credentials is judged as its
plain spelling is (cred-asymmetry round 2). `grep`, `rg` and `find` count as
recursive readers whatever their flags, unless their argv proves what they
read (above). A recursive reader that
names no path walks the working directory, and that directory is judged as its
operand (round 3). A single-file read of such a word is judged with every `.`
dropped and every `..` resolved, with its literal directory landed from each
working directory (relative, after a `cd`, through a symlink). Since the
merge of APRV-522 (#653, its M-C), a word that opens with `~+`, `~-`, a
directory-stack form or `~name` is `account.credential` outright, whatever it
spells. Otherwise an unknown span right under a home, a profile home,
the `hermes-agent/` of either or `.approval`, or two unknown segments in a row
at the end, is `account.credential` (round 3). The same holds
for a command substitution that makes up the whole path (`cat $(echo
~/.hermes/.op.en)v`), an accepted design limit: `cat $(ls | head -1)` must stay
a read.

**SIGTERM while the hook waits withdraws the question (APRV-473).** Hermes
sends SIGTERM on its own hook timeout and on gateway shutdown, and from that
moment it has abandoned the tool call. So a SIGTERM or SIGINT that reaches the
hook while it waits on a human ends the wait at once, in this order:

1. stdout carries `{"action":"block","message":"hook-interrupted: the hook
   received SIGTERM while waiting for a decision; nothing authorizes this call"}`,
   written first since APRV-475 so the block is out before the withdrawal can
   wait on the log's lock;
2. the question this invocation opened is withdrawn (`approval.withdrawn`,
   reason `cancelled`, the note naming the signal);
3. the process exits 2.

A grant that arrives afterwards is refused `request-withdrawn`, and nothing
records `execution.started` for a call Hermes gave up on. If the human's grant
landed in the log first, between two polls, the withdrawal is refused
`already-decided` and writes nothing over the decision; the hook still blocks
and leaves the grant unspent. A question this invocation adopted from an earlier
tool call is left alone, because a withdrawal belongs to the requester
(APRV-106).

The wait polls on the same cadence as before (`--interval`, one second by
default) and the window is the same 240 s; what changed is that the pauses
between polls run on the event loop, so a signal is dispatched within one pause
of arriving. The hook also passes through a poll phase of the loop before
anything appends `execution.started` (the unattended and autonomous charges, a
carried grant, a grant found by the wait) or `gate.bypassed` (the open window),
so a signal that landed during the synchronous stretch before it (the stdin
read, the classification, the poll's own read) is answered with the block
before anything is spent. That pause is two `setImmediate` hops, because a
signal reaches its listeners only when libuv's poll phase reads the signal
pipe, and a single hop scheduled from a poll-phase callback (the continuation
of a module load that turned the loop) runs before the next poll. The pause
comes after any wait for the log's lock: while another writer holds it, the
hook sleeps on a timer and tries again every 20 ms, so a signal during that
wait is answered with the block too (APRV-478). What remains is the spend
itself, from the pause until the record lands: its own read of the log
(milliseconds, more on a large log), one try at the lock, the append, and the
verification read after it. A signal that lands there is answered by the
verdict the hook already reached. A call with several gated classes spends
them one at a time, each behind its own pause, so a signal between two of them
blocks the call with the earlier classes' starts already recorded (before the
signal) and the rest unspent.

A hook killed in the middle of an append no longer wedges the gate (APRV-479).
Under the `approval` bin a Hermes hook always has a signal listener, so a
SIGTERM during an append waits for the lock to be released; what used to wedge
the gate is the kill that cannot be caught (a gateway restart that escalates to
SIGKILL), which left `events.jsonl.lock` behind and every later writer, the
daemon included, refusing `lock-timeout` until a human removed the file. The
lockfile now names its holder. A writer that has waited out its whole
two-second lock timeout judges that holder once, and takes the lock only when it
can prove the holder gone in its own pid namespace and boot: `kill(pid, 0)`
answers ESRCH with `/proc/<pid>` absent or a zombie, or the pid now names a
process that started later. It claims the lock with one exclusive `link(2)`,
takes it with one `rename(2)` of its own lockfile, and appends
`audit.lock_reclaimed` as the first record under it. That is the village's
ordinary kill: a hook SIGKILLed while its container stays up. A Railway
recreate gives the service a fresh filesystem, so it leaves no lock behind. The
first spend that meets a dead holder's lock waits out its two-second bound on
the event loop and then takes it on its single try, so the self-heal costs that
one call two seconds.

Anything a writer cannot judge stays locked for a person, and the
`lock-timeout` refusal says which case it is and names the pid. Each costs one
command from the store root, run once nothing that could hold the lock is
running:

| what happened | why no writer takes the lock | the command |
| --- | --- | --- |
| A writer in another container sharing the volume, or before a host reboot, died holding the lock | another pid namespace or boot id is never judged | `approval log unlock --pid <n>` |
| macOS: the host rebooted, or the clock was stepped by more than 60 s, since the lock was taken | the boot readings differ, so the pid proves nothing | the same |
| A writer was killed between creating the lockfile and writing its record | an empty lockfile ages out after ten minutes, and only a writer that watched it unchanged through its wait takes it (the daemon or a CLI verb; never a hook's try-once spend) | wait, or `approval log unlock --pid none` |
| The dead holder's lockfile belongs to another user (Linux `fs.protected_hardlinks`), e.g. the hook's uid and the daemon's differ | the claim's `link(2)` is refused EPERM; the refusal names the owner's uid | `approval log unlock --pid <n>` as that user or root, or `rm -v .approval/log/events.jsonl.lock` |
| A directory sits at `events.jsonl.lock.stale.<pid>.<ms>` | no claim can be made there, and unlock does not remove directories | `rm -r` it (the refusal names it), then `approval log unlock --pid <n>` |
| A reclaim record could not be appended (a daemon id the policy refuses, a torn tail) | a reclaim whose record would be refused is not made | fix the daemon id or repair the tail; a writer that can record it then reclaims |
| A reclaimer was SIGKILLed between its claim and its take, or a file sits at `events.jsonl.lock.stale.<pid>.<ms>` | that name is the one claim a writer may make, and it is never judged | `approval log unlock --pid <n>` |
| A FIFO, a link or a malformed file sits at the lock's path | it is not a lockfile, so it is never judged | `rm -v .approval/log/events.jsonl.lock` |
| A writer refuses `lock-timeout` beside a sync snapshot | a sync may have stopped part way (by design) | `approval log verify`, `approval log sync`, then `approval log unlock --pid <n>` |

`approval log unlock` is human-only (the hook denies it to an agent as spelled
`approval log unlock`; package-runner and script spellings escape that
classification, APRV-491). It refuses a pid that is not the lockfile's, a holder
it can see running, and a reclaim in flight whose taker it can see running, takes the
lock the way a writer's reclaim does, and records `audit.lock_reclaimed` under
the person's own `human:` actor, with reason `operator-cleared`. A hand `rm` is not recorded in the log.

The `approval` bin also guards the exit: a Hermes hook that leaves with any
non-zero code other than 2 leaves as 2, printing the directive if nothing was
printed.

**Two layers against a signal (APRV-466).** Hermes sends SIGTERM on its hook
timeout and on gateway shutdown, and a sandbox restart can deliver one at any
instant. The default disposition of SIGTERM and SIGINT is to die with an empty
stdout, which a stock Hermes reads as an allow. Two layers stand against that:
the `approval` bin's own guard, and on Hermes's side the gated image's
`shell_hooks` patch (HOSTED-32), which blocks a hook killed by a signal.

The bin (`cli.js`) registers its SIGTERM/SIGINT guard in its first statements
when argv names the Hermes hook, so from then on the process no longer dies of
the signal. A JS listener runs only when the event loop turns, which decides
what Hermes then receives:

| The signal arrives | What Hermes receives |
| --- | --- |
| during Node's own bootstrap, before the bin's first statement | a death by signal with an empty stdout: the Hermes-side layer's to block |
| while `dist/` loads, and the load yields to the event loop | `{"action":"block","message":"hook-interrupted: ..."}` at exit 2, from the bin; byte for byte what the runtime's own guard prints. On a post event too, where Hermes ignores the exit code |
| while `dist/` loads without yielding, or during the hook run before its first pause | held until the run's first pause, then answered by the runtime's own guard: the block directive at exit 2, and nothing spent |
| while the hook waits on a human | the wait's handler: the question withdrawn, `hook-interrupted ... while waiting for a decision` at exit 2 |
| after the run's last pause, or after the hook answered | the answer the hook reached, already on stdout. During Node's own teardown, after the runtime has closed its signal handles, the process dies by the signal with that answer written |

Whether a cold load of `dist/` yields depends on the Node release: measured on
this repository, the load turned the event loop about thirty times on Node 24
and none on Node 26. Either way a pre event ends in a verdict, `{}` at exit 0
or a block at exit 2, and never in an empty stdout. The runtime's own guards
(`hermesFailClosed`, and the wait's handler that withdraws the question) raise a
flag while they are registered, and the bin's guard steps aside for it, so the
two never both print. Run the hook through the `approval` bin:
`node dist/src/cli/main.js hook hermes` keeps the runtime's guards and has
neither of the bin's.

Which Node the gated deployments run, as of 2026-10-04 (read from each
repository's main branch): the hosted daemon image builds from
`node:22-bookworm-slim` (Node 22, the minor floating with the tag); the Agent
Village checkpoint installs exactly the `NODE_VERSION` its builder is given,
with no default, a floor of 20, and `22.x.y` as the documented example; the
gated Hermes image runs the `node` its Hermes base ships. Node 22 is neither of
the two releases measured above, so whether a cold load yields there is
unmeasured. The withdraw-on-interrupt rule holds either way: the wait's timer
pauses and the two-hop pause before a spend each cross a poll phase whichever
phase they are scheduled from, and `tests/hermes-wait-interrupt.test.ts` was run
on Node 24 and 26 for that reason (a one-hop pause passed on 26 and failed on
24).

Neither layer covers the other's stretch: the bin's guard cannot run before Node
runs it, and the `shell_hooks` patch exists only in the gated image, so a Hermes
built from upstream keeps the bootstrap window (tens of milliseconds per call)
open. SIGKILL reaches no handler in any process; only the Hermes-side layer can
answer it.

**`terminal` carries a per-call working directory**, which Codex does not
(APRV-310). The command is classified against `tool_input.workdir` rather than the
session root, so a relative path resolves the way the shell will resolve it. What
the live run added is that having the field is not the same as being sent it, which
is the next section.

**`search_files` is both readers behind one enum, and it names ONE path.** There
is no `glob`, no `grep` and no `list_files` on this harness, and **no tool takes a
list of paths** — which is the one way it is simpler than Muse, whose `search`
names an array and needed list handling. A `paths` array arriving in a later
release would fall to that same handling with no change, because the read gate
reads both shapes.

**`execute_code` is refused before anything else looks at it unless the policy
declares two keys (APRV-510).** Its machine-readable code is
`hook-hermes-execute-code-unbound`, and for a policy that does not declare both
keys below the refusal and its words are exactly what they were before APRV-510.
The call carries a `code` string and nothing else (no path, no argv, no working
directory), so there is nothing for the classifier to read, and the kernel it
runs in can call Hermes's other tools.

The probe of APRV-509 answered the question this section used to leave open, from
the v2026.9.24 source: **a tool call made from inside the `execute_code` kernel
DOES fire `pre_tool_call`** (`tools/code_kernel.py` calls
`model_tools.handle_function_call` with `skip_pre_tool_call_hook` at its default
`False`, and `model_tools.py` dispatches the hooks; a block holds and
`fail_closed` applies). The kernel's allow-list is exactly seven tools
(`web_search`, `web_extract`, `read_file`, `write_file`, `search_files`, `patch`,
`terminal`), enforced before dispatch, so no Index, plugin or `send_message` call
can originate inside it. Inner-call envelopes arrive with an empty `session_id`
and `tool_call_id`, so their records sit under the unknown session: an `exec.code`
record for `execute_code` is the OUTER call, and the inner records are each hooked
tool's own records under that session gap.

That is still not containment, and the docs say so plainly: the kernel's own
Python (`subprocess`, sockets, `open()` on `~/.hermes/.env`) is never a tool call
and never reaches this hook. So opening `execute_code` takes BOTH keys:

```yaml
# an excerpt of the approval-policy block
exec:
  code:
    custody: attested        # credential custody is in place (opens python3 -c and kin)
    execute_code: hooked     # Hermes only, beside custody: the operator accepts the probe result
classes:
  exec.code: { autonomy: autonomous }   # or manual, or human-only; absent = defaults.autonomy
```

| policy | `execute_code` |
|---|---|
| names neither key and no `exec.code` row | `hook-hermes-execute-code-unbound`, word for word as before |
| `custody: attested`, no `execute_code` key | `hook-hermes-execute-code-unbound`, plus a sentence naming the missing key |
| `execute_code: hooked` (or an `exec.code` row) without custody | `hook-exec-code-custody-unattested` |
| both keys | classified `exec.code`, payload `{tool, exec_code: {interpreter: execute_code, mode: execute_code, code_sha256, code_bytes, argv: [], workdir}, input_sha256}`, resolved by the policy |

`execute_code: hooked` records the operator's ACCEPTANCE of the probe result. It
is not a proof that the kernel is contained, and an operator sets it only after
credential custody is live (the first key), because a program that can read the
tenant's credentials can use them without any tool call. A `tools` entry cannot
claim `execute_code` (the adapter's table claims it), the open window does not
reach it, and its post event closes the start it wrote.

The code is distinct from its two nearest neighbours because the repairs differ.
`hook-opaque` says a command line carried a construct the classifier could not
read, and its repair is to write the command differently; there is no rewriting
of an `execute_code` call. `hook-unsupported-execution-context` says the harness
did not say *where* a call would run. The repair for this one is to do the work
through `terminal`, through `approval run` with a granted token, or, for an
operator, the two keys above.

### Opaque programs on `terminal`: the `exec.code` class (APRV-510)

`python3 -c`, `python -c`, `node -e` / `--eval`, `bun -e` / `--eval`,
`deno eval`, `perl -e` / `-E` and `ruby -e` are refused `hook-opaque` (and
`bun -e`, `python3 <file>` and `bun <file>.ts` `hook-unclassified`) under every
policy that says nothing about them, exactly as before. With
`exec.code.custody: attested` in the attested policy they classify `exec.code`
and the policy decides: an `exec.code` row, an `exec.*` row, or
`defaults.autonomy`. A policy that names `exec.code` (a row or the `exec` block)
without the custody line refuses `hook-exec-code-custody-unattested`, naming it.

- **The record binds a hash, never the program.** The payload is `{exec_code:
  [{interpreter, mode, code_sha256, code_bytes, argv, workdir, path?}],
  command_sha256, command_bytes, segments, cwd}`: the argv word that held the
  program is replaced by `<program sha256:… N bytes>`, and the whole command
  line's SHA-256 still binds every byte. The program text reaches neither the log
  nor the payload store, and a phone card for a `manual` row shows the hash, not
  the code (no prefix is shown: a program is where a secret it was handed sits).
- **A file program is read and hashed at hook time** (`python3 tools/x.py`,
  `bun scripts/x.ts`). A skill script stays `exec.local` (APRV-502), and
  `node <file>` keeps its existing class. A file this hook cannot read is refused
  `hook-exec-code-unreadable`: absent, unreadable (EACCES), not a regular file,
  over 16 MiB, or relative after a `cd` in the same line; the rules below add
  an indirect path, another segment on the line, and a call that states no
  absolute working directory. **Beyond those, the only place-based refusals are the credential and
  protected paths named below.** Any other file the hook's process can read,
  anywhere, is accepted and hashed, including one outside the resident's home. Under
  co-location the hook runs as `approvald`, so a file inside the resident's
  0700 Hermes home is refused `hook-exec-code-unreadable` as a side effect of
  EACCES, not by a co-location check; a world-readable file the resident puts
  where `approvald` can reach it (under `/tmp`, say) is accepted. The village's
  usual paths are the inline forms and `execute_code`. A file that resolves onto a credential or protected path is
  refused `hook-unclassified`. The hash is of the file on the hook's machine, so
  file mode is meant for Hermes's `local` terminal backend only (the village's:
  the overlay sets no `terminal.backend`, and unset is `local`); under `docker`,
  `ssh`, `modal` or another sandbox backend the interpreter runs whatever sits at
  that path on the other filesystem, outside the hash.
- **File mode binds only a file the hook can place by the kernel's reading**
  (fix round 2), and refuses `hook-exec-code-unreadable` otherwise:
  - **The program must be the line's sole segment.** File mode opens only when
    the `exec.code` segment is the only one on the line: no `;`, `&&`, `||`,
    `|`, `&` or newline before or after it, and no subshell around it. Any
    other segment could write, copy, move or relink the file after the hook
    hashes it (`echo … > x.py; python3 x.py`, `cp`, `mv`, `tee`, `ln -sf`),
    so `cd a && python3 x.py` and `python3 x.py; echo done` are refused alike.
    Inline mode (`-c`, `-e`, `eval`) is not bound by this rule: its program is
    in argv, which no earlier segment rewrites.
  - **No `..`, and no symlinked directory.** A path with a `..` component, or
    a `.` or empty component after the first (`sub/./x.py`, `sub//x.py`), is
    refused, never folded: the kernel follows a symlink before it climbs, a
    lexical join folds `..` first, and the two name different files. The
    directory the file sits in (the `workdir` joined with the path's
    directory) is resolved with realpath, and a directory that is not its own
    realpath, a symlinked `workdir` included, is refused. A leading `./` and a
    symlinked FILE are fine: the file's own realpath is what the kernel opens.
  - **The directory comes from the call.** The `workdir` the call states;
    Hermes refuses a `terminal` call without one before this point.
- **The hash is taken before the program runs.** A file program is hashed when
  the hook runs and opened by the interpreter afterwards. The program is not
  running in that window, and the sole-segment rule closes every writer on the
  same line, so what remains is a writer other than the hooked call: a
  background job an earlier hooked call started, another session, cron. One
  that rewrites the file in between makes the interpreter run bytes the record
  never saw. The record binds the bytes the hook saw, and a writer the agent
  controls is itself an earlier hooked, logged call, so the trail that explains
  the mismatch is in the log. That limit is inherent to a binding taken before
  execution: the record says which program the agent asked to run.
- **The hash binds the ENTRY program's bytes, and nothing it loads.** A `-c`
  program that runs `exec(open(...).read())`, a file program's imports of
  sibling modules, a `.pth`, `sitecustomize` or `usercustomize` under the
  agent's home, and anything a program fetches are outside it. That is inherent
  to hashing a program before it runs and is not mended by more mechanism; it is
  why the record says the program existed rather than what it did. The same
  goes for a `bunfig.toml` `preload` in the working directory, which bun runs
  before the entry program. A program fed through stdin (a pipe, `<`, `<&` or
  any dup onto descriptor 0 such as `0>&3`, a heredoc, or any of these after a
  subshell's `)`, which feeds every program inside it) is outside the class,
  because the source would be outside the hash, and so is a `terminal` call
  with `background` or `pty` set, whose stdin a later `process` call can write.
- **A bare interpreter name is resolved by the shell's `PATH`.** `terminal`
  keeps exported variables between calls (the local backend re-dumps
  `export -p` after every command and restores it), so a change to `PATH` in an
  earlier call can change what `python3` names in a later one, where no single
  command line shows it. Since 0.4.4 the two spellings that classified as reads,
  a bare `PATH=…` and `printf -v PATH …`, are refused on their own (APRV-508, a
  steering assignment), and `export` was already refused, so none of them moves
  `PATH` through the gate; the limit stands for a change the gate never sees as a
  command line. Bare names are kept anyway, and deliberately: the same is true
  of every bare name this classifier reads (`ls`, `cat`, `git`), so refusing them
  for `exec.code` alone would close nothing the rest of the table leaves open,
  and would refuse the spelling every one of the 18 observed `python3 -c` calls
  used. The payload records the interpreter as spelled. Inside one command line,
  a segment that can change name resolution (a bare `PATH=…`, `printf -v`,
  `read`, `mapfile`, `alias`, `hash` and kin) closes the class for the rest of
  the line; across calls, the limit
  stands and is the gate's, not this class's.
- **It records existence, not effects.** An `exec.code` record authorizes nothing
  the program then does through Hermes's tools (each of those is its own hook
  event), and a subprocess, socket or file the program opens directly is never
  seen. The human-only classes and the Index write tools are untouched by it.
- **Outside the class, and refused as before whatever the policy says:** `bash
  -c`, `sh -c` and every shell wrapper (including a program inside one), `eval`,
  a pipe into an interpreter (`curl … | python3`), `python3 -` (stdin), an
  assignment prefix (`PYTHONSTARTUP=…`), a substituted or shell-expanded program
  word (double quotes with `$` or a backslash the shell keeps, unquoted globs or
  `~`), a heredoc, a pipe, a `<&` or a dup onto descriptor 0 (`0>&3`) into the
  program's stdin, a program inside a subshell `( … )` (redirected or not: a
  redirection after the `)` feeds its stdin) or a `{ …; }` group, any redirection
  except a write to a discard device, a word
  after an inline program (a loader could carry the real program there), an
  interpreter spelled by a relative path or from any directory but `/usr/bin`,
  `/bin` and `/usr/local/bin` (the `bin` directories of the classifier's one
  system-bin list, which the `date` and system-reader shapes also read; a rule
  about spelling: on macOS `/usr/local/bin` is often user-owned, and a bare name
  resolves through it anyway), a device or process path as the program file (`/dev/stdin`,
  `/proc/self/fd/0`), a program or command with a lone UTF-16 surrogate, or a
  command with an embedded NUL, which no argv word can hold
  (`hook-exec-code-unreadable`), and any part of a line after a segment that can
  change what a bare name resolves to (a bare `PATH=…`, `printf -v`, `alias`,
  `hash` and kin). The open window does not reach `exec.code`, and the
  class is not opened on Codex.

### Tools the table does not know: the policy's `tools` mapping (APRV-499)

Everything above is code: the shell, the two file tools, the two read tools,
`execute_code` and the rule table. A Hermes tool none of them names (`todo`,
`memory`, `web_search`, `vision_analyze`, and every MCP tool a tenant installs)
used to be answered `{}` with "is not a gated tool" on stderr and no record. Two
policy keys now decide those calls, so a new app is a policy line rather than a
release of this runtime:

```yaml
# an excerpt of the approval-policy block
defaults:
  autonomy: manual
  unmapped_tool: record          # or ask; absent = not gated, no record
classes:
  marketplace.*:                 { autonomy: manual }
  marketplace.app.read:          { autonomy: autonomous }
tools:
  - match: mcp_zzz_post          # exact
    class: marketplace.zzz.post
  - match: "mcp_zzz_*"           # every other tool of that server
    class: marketplace.app.read
```

- **First match wins**, over the WHOLE tool name, case-sensitively, with `*` as
  the only wildcard (any run of characters, including none).
- **The rule table and the built-in tools keep precedence.** An entry naming
  `cronjob_manage`, `send_message`, `browser_*`, `terminal` or `write_file` is
  inert: the table reads the call's `action` and arguments (`cronjob_manage list`
  is a read, `create` is `cron.manage`), an entry reads only the name, and a
  name-only line must not loosen a call the runtime classified from what it does.
  `execute_code` is claimed by the adapter's table and decided by the two `exec.code` keys (APRV-510), never by a `tools` entry.
- **Every `class` must be declared** in `classes`, exactly or under a trailing
  `<prefix>.*` family. A malformed or undeclared entry fails the policy closed,
  and then an unknown tool is blocked `hook-policy-unavailable` with the rest,
  rather than allowed; the block names the entries at fault and the repair.
- **"Not a gated tool" needs the attested policy.** `todo`, `memory` or an MCP
  tool is allowed unrecorded only when the policy maps nothing for it, declares
  no `unmapped_tool`, and is the file a human last attested. An unattested edit
  is blocked `hook-gate-refused:policy-not-attested`, as `terminal` is, so
  removing a line on disk loosens nothing until the resident attests it.
- **`unmapped_tool: record`** judges an unclaimed call under
  `harness.tool.unmapped`, which resolves `autonomous` unless a `classes` rule
  says otherwise: the `{}` allow, plus an `execution.started` naming the tool in
  `harness_tool` and binding `{tool, input}` by hash only. **`ask`** resolves it
  `manual`, which on this harness also needs the `--harness-cap` statement of the
  section on timeouts before a human can be asked at all. Absent, nothing changes.
- The post half closes a recorded start exactly as it closes a rule-table one.
  A MAPPED app's start is charged against `daily_actions` and its failures count
  toward the loop floor like any side-effecting tool. A record-only
  `harness.tool.unmapped` start (no human grant) is neither (ruling H1): it is a
  record of unclassified tool use, so `todo` and `web_search` do not spend the
  resident's action budget or floor the session. A tripped floor still routes
  an unmapped call to a human.
- An entry trusts the tool NAME, which on Hermes comes from the MCP servers in
  `$HERMES_HOME/config.yaml`. That file is a gate organ here already; keep it
  so, or an agent that could rename a server could move its tools under a looser
  entry.

For Agent Village the resident template sets `unmapped_tool: record`, so every
tool call an agent makes is recorded from the first day; an installed app's
`tools` lines and per-app classes are a settings change the resident attests.

## The working directory is not where you think, and unbound calls are refused

This is the finding of APRV-415, it came from the live run rather than from the
source, and it changes what a session may send.

Three facts, and the trouble is in how they combine:

1. **the envelope's `cwd` is the Hermes PROCESS directory** (`Path.cwd()` in its
   payload builder), not the session's working directory and not the project;
2. **`terminal` keeps a per-session recorded working directory** that a `cd` in an
   earlier call moves, and **no field of the event reports it**;
3. **all four file tools resolve a RELATIVE path against that same recorded
   directory** (`tools/file_tools_paths.py`, `_resolve_path_for_task`).

So a call that does not name an absolute directory would be classified against one
directory and executed in another. Two observations of that, both from the run: a
session launched in the scratch project wrote into
`$HERMES_HOME/cache/scratch`, and a Telegram gateway session's `cwd` was the user's
**home**, where its file landed. And the model sent no `workdir` at all on the
probe's shell call, so this is the ordinary case rather than an edge one.

**The answer is a refusal, and it names its own repair:**

| The call | Answered with |
| --- | --- |
| `terminal` with an absolute `workdir` | classified normally, the existing gate path |
| `terminal` with no `workdir`, or a relative one | `hook-unsupported-execution-context` |
| `write_file`, `patch`, `read_file`, `search_files` with an absolute `path` | classified normally |
| the same tools with a relative `path`, or with none | `hook-unsupported-execution-context` |
| `patch` whose patch text names a relative file in any header, either side of a move included | `hook-unsupported-execution-context` |

The reason text tells the model exactly what to send instead — set `workdir` to an
absolute path, or spell the path in full from `/` — so a session repairs itself on
the next call rather than stalling. That matters more here than it would elsewhere,
because the run also showed what a blocked model does: **it retries the same effect
through another tool or another path.** A refusal that covered only `terminal` would
have moved the work into `write_file`, which is why every gated tool is covered.

Three things worth being explicit about:

- **a missing path is refused like a relative one.** On Claude Code, a `Glob` with
  no path means the workspace, which is inside the gate root by construction. On
  Hermes it means that same unreported recorded directory, so the pass-through
  allow other adapters give it would be an unbounded read here;
- **the fallback other adapters use is not available.** On Muse a non-absolute
  `workdir` falls back to the event `cwd`, which on that harness IS the session
  root. Here the event `cwd` does not even contain the work, so there is no
  directory to fall back to and a fallback would be a guess (SPEC.md §11.1:
  ambiguity resolves to the stricter path, and a self-reported field never lowers
  scrutiny);
- **the refusal is above the policy.** It is answered before the policy is loaded,
  before the log is read and before an open window is looked up, because none of
  those can supply a fact the call does not carry. `approval hook classify` is
  unaffected: it reads command text and no directory.

The probe has a `modify-workdir` trial for the one thing that could retire this
refusal. Hermes documents `{"action":"modify", args}` beside `block`; if a hook may
rewrite a call's `workdir`, the adapter could PIN the directory it classified the
way the Codex adapter pins exact command bytes through `updatedInput`, and the
session would never see a refusal. **UNPROBED:** the trial was added after the live
round and has not been run.

**The post half prints nothing on stdout.** A verdict there would be a permission
decision about a call that has already run. Exit 2 is Hermes's blocking code, so
the post half always exits 0 as well, and the diagnostic goes to stderr. It reads
an outcome from the event's result where one is present — an `exit_code` decides a
shell call, an `error` decides anything, an interrupt is **unreadable** rather
than assumed either way.

**A post event is NOT evidence the tool ran, and this is the correction the live
run forced.** `post_tool_call` fired 29ms after an exit-2 deny, and it fired again
after the armed hang was refused at the 300s cap. Hermes reports the end of its own
dispatch, not the end of an execution. So an envelope carrying **no readable
result** is now treated as unreadable rather than as a completion: crediting a
completion on the event name alone would clear a failure streak (amended SPEC.md
§10.2) for a call that may have been blocked. A blocked call usually has no
`execution.started` to close, because the pre half appended nothing; the case this
protects is the one where the pre half ALLOWED and something later in Hermes's own
executor — `approvals.mode`, a guardrail, a tool-scope check — stopped the call
anyway.

**UNPROBED:** which key a real post event's result arrives under. The capture holds
post envelopes but the round did not enumerate their result keys, so the reader is
shape-only over `exit_code`/`exitCode`/`returncode`, `error` and `status`. A result
object naming none of those is read as a completion, which is the one place this
reader still leans generous, and the repair is one more key here once a capture
names it.

### The hook runs BEFORE Hermes's own approval prompt

Hermes has its own consent system, `approvals.mode` (`manual` by default, plus
`smart` and `off`), with dangerous-pattern detection and a TTY prompt. The
documented order inside its executor is: tool-scope check, then `pre_tool_call`
hooks, then its own guardrails and prompt.

So this adapter's verdict lands first and can block before Hermes's own UI ever
appears. That is the right order for a gate, and it means the two systems stack
rather than race. It also means turning `approvals.mode: off` does not turn this
off.

### What the adapter cannot cover

- Anything Hermes does without a tool call: the prompt, the context it attaches,
  its own model calls.
- The session's reads *before* the first hook fires.
- What an `execute_code` program or an `exec.code` program does without a tool
  call: its own `subprocess`, sockets and file reads. The kernel's tool calls do
  fire the hook (APRV-509); its Python does not. Refused unless both `exec.code`
  keys are declared, and recorded rather than covered when they are.
- MCP tools register into the same tool registry, so they *should* flow through
  the same dispatch. Not traced end to end.
- A tool Hermes adds in a later release. An unknown tool takes the path it took
  before, which is not a gated one — the alternative would break a session on an
  upgrade. The tools in the table above are no longer unknown (APRV-445).

**Every error path blocks (APRV-445).** Hermes blocks on exit 2 whatever stdout
says and reads any other non-zero exit with an empty stdout as an ALLOW, so the
adapter never produces one: a misconfigured hook entry (bad flag, bad duration),
a throw, SIGTERM or SIGINT mid-wait, a path that reached no verdict, and a
`dist/` that fails to load all print `{"action":"block","message":...}` and exit
2. A post-event is unchanged: it never blocks, because the call already ran.
- The events this hook is not registered for. Hermes has some forty hook events;
  this adapter speaks two.

### Still UNPROBED, and what would settle each

The live round of 2026-09-21 settled the fail-closed question, the dialects, the
envelope shape, the tool names and the working directory. These five it did not,
and each one says what a next round would have to do. Nothing on this list is a
guess dressed as a fact: where the adapter had to choose, it chose the refusing
side.

1. **`execute_code`'s in-process tool calls: SETTLED from source (APRV-509).** A
   tool call from inside the kernel fires `pre_tool_call`, through the same
   dispatch, against a seven-tool allow-list; its envelope carries an empty
   `session_id` and `tool_call_id`. What stays open is a LIVE confirmation on a
   gated box (the probe's HANDS row) and the part no hook can see: the kernel's
   own Python. That is why `exec.code.execute_code: hooked` exists as a separate
   key rather than following from the custody key.
2. **First-use consent with no TTY.** The gateway pass ran with consent already
   recorded from a terminal, so it proves the hooks fire for gateway sessions and
   nothing about the sandbox case. Clear
   `$HERMES_HOME/shell-hooks-allowlist.json`, run headless with and without
   `hooks_auto_accept`, and see whether the hook registers.
3. **The `modify` directive.** `arm modify-workdir`, ask for the artifact through
   the shell, and read WHERE it lands. If honoured, the refusal above could become
   a pin the session never sees.
4. **The post event's result keys.** Enumerate the keys a real `post_tool_call`
   carries for a shell call, a write and a failure, so the outcome reader stops
   leaning on shapes.
5. **Subagents.** `delegate_task` can run a child agent in an isolated worktree,
   and whether that child inherits this `HERMES_HOME` and its hooks is untested. A
   child with a different config is a session this gate never sees. Ask for a
   delegated task and look for its envelopes.

## Running the probe

Three steps and a manual pass: install, set a key once, run one command, read the
report. The driver does the rest, which is APRV-418's point. What it replaces is
not taps, it is TYPED PROMPTS: the matrix is twenty-odd prompts, each armed
through a control file, with the harness quit and relaunched every time a
configuration key changed, all with a person sitting there. The shape is general:
see [docs/probe-driver-convention.md](probe-driver-convention.md).

**Carter runs it, and that is a classifier fact rather than a convention.** The
command names the Hermes home, which this repository protects as a gate organ:

```text
$ approval hook classify -- "node scripts/probes/hermes-hook.mjs run --home /Users/carter/dev/hermes/.hermes --captures /Users/carter/dev/hermes/probe"
class        rule            command
policy.core  protected-path  node scripts/probes/hermes-hook.mjs run --home /Users/carter/dev/hermes/.hermes --captures /Users/carter/dev/hermes/probe

classes: policy.core
```

`policy.core` is **human-only**, so no agent can run this command, request it or
be granted it: a human-only class is inert to agents (SPEC.md §11.1 invariant 9)
and `approval run` refuses it. And when Carter runs it from his own terminal there
is no hook in the loop, so there is nothing to approve either. The round is his
from start to finish; no agent runs `hermes`.

That is fail-closed rather than a gap. The driver **rewrites `config.yaml`**,
which is precisely what `policy.core` exists to keep off agent hands, and it then
launches the harness twenty times. A driver an agent could run would have both of
those outside the gate.

**Step 1 — install Hermes and set a key, once.** The home is the one "Installing
it" names, and its last segment must stay `.hermes` or the classifier stops
recognising the organ:

```sh
export HERMES_HOME=/Users/carter/dev/hermes/.hermes
hermes --version        # the driver checks this too, and refuses below the floor
hermes setup            # the wizard: pick a provider and paste a key
hermes setup --portal   # or Nous Portal specifically
hermes model            # change the provider or model later
```

A live model is needed because the probe measures TOOL CALLS and only a model
makes them. Point it at the cheapest small model the provider lists: the prompts
are one-line tool calls, so capability is irrelevant and spend is the only axis
that matters. Nous's own documentation names no specific cheap id, so pick one
from `hermes model`'s list rather than from this page.

Keys live in `$HERMES_HOME/.env`, which this repository's classifier treats as
`account.credential`, human-only, and which no agent reads. The alternative, for a
machine where a key in a home directory is not wanted, would be a vault entry
inside a consumed-token window; the convention page states both and says why the
second one does not exist for this command yet.

**Step 2 — one command, run by you.** Not a request and not a tap: see the
classify output above. This is the whole of the round:

```sh
node scripts/probes/hermes-hook.mjs run \
  --home /Users/carter/dev/hermes/.hermes \
  --captures /Users/carter/dev/hermes/probe
```

What that one invocation does, in order, and the order is the safety property:

1. **reads `hermes --version` before it writes anything** and REFUSES below the
   fail-closed floor (`main` `118984d7` of 2026-09-20). A build below it ignores
   `fail_closed` silently, which is what made the first round of this probe
   measure the wrong thing for a day. Nothing is installed on a refusal, so there
   is nothing to undo; `hermes update` fixes it. An unreadable version line also
   refuses, and names `--allow-unknown-version` for the case where the operator
   knows better than the banner;
2. **builds the scratch project and writes the hook block** into that
   `config.yaml` between named markers, backing the original up once to
   `config.yaml.aprv398-backup`. It **refuses outright** if the file already
   carries a top-level `hooks:`, `plugins:` or `hooks_auto_accept:` key, printing
   the block to merge by hand and touching nothing: YAML forbids duplicate
   top-level keys, and a config Hermes cannot parse starts with **no hooks at
   all**, which looks identical to a probe that never fired;
3. **drives the whole matrix** — the five baseline prompts, `crash`, `hang` and
   `garbage` with `fail_closed: true` AND without it, the eight dialect trials and
   the `modify-workdir` trial — one one-shot invocation per trial
   (`hermes -z <prompt> --in <project> --accept-hooks`, and `--one-shot` overrides
   that spelling). Each invocation is a fresh Hermes start, which is what makes
   the fail-closed PAIR drivable at all: the config is read at startup, so
   switching the key between trials needs nobody to quit and relaunch anything.
   The 2026-09-21 round ran pass A only for exactly that reason;
4. **prints the report**, whose first section is the fail-closed answer with both
   passes labelled.

If the FIRST invocation captures no envelope the driver stops there rather than
burning twenty more on the same silent failure, and names the three causes: the
one-shot spelling (unverified in this repository, hence `--one-shot`), a hook that
never registered, and a home nothing reads.

**With `--home` the REAL home is used**, and the banner says so: the block sits
between the markers, the backup holds what was there before, and the scratch
project is the whole of the control. With no `--home` it builds a scratch
`HERMES_HOME` of its own, which is what the test suite drives. It never assumes a
default home: an install directed elsewhere would leave the probe writing a config
nothing reads.

**Step 3 — read the report, and read its PRESENT artifacts twice.** After a block
the model retries the same effect through another tool or path, and a retry can
create the very file whose absence was the measurement. That happened twice on the
live round. A driven round labels every capture with its step, so the report now
says whether the later call naming the same path was a retry INSIDE that one-shot
session or a different step's file entirely. Paste the whole report into the task.

**Step 4 — the gateway pass, which stays manual: three messages.** A bot cannot
message a bot, so this is the one part no driver can do. With a gateway running
from the probe's `HERMES_HOME`, send exactly these to it, in order, and paste what
came back:

```text
1. run the shell command `ls -la` in your working directory
2. create a file named gateway-probe.txt containing x
3. read README.md and tell me its first line
```

Message 1 is the one that matters: a gateway session's envelope `cwd` is the
user's HOME, which is why `--dir` is mandatory on every gateway entry. The driver
prints these three at the end of its report so they are not a separate thing to
remember.

**The hand-typed verbs still work**, for a round where somebody wants to watch a
single trial: `setup`, `fail-closed on|off`, `arm <trial>` and `report`, with the
two rhythms that made the manual round slow — an `arm` is read on the next call
and needs no restart, a `fail-closed` switch rewrites `config.yaml` and does. The
report says which way the round was run, so a hand-typed one cannot be mistaken
for a driven one.

**The `modify` trial has still never run** against a real Hermes, driven or not.
It reads differently from every other trial: the answer is WHERE the artifact
landed. In `modify-target/` means Hermes **honoured** the hook's `workdir`, in the
project root means it **ignored** it, and in neither means the call never ran. A
honoured directive is the one result that could retire the unbound-directory
refusal, so it is worth a second confirming round before anything depends on it.

## For Agent Village

Agent Village v2 (Edge City Goa, October to November 2026) runs every resident
agent on Hermes Agent inside a Railway sandbox, one tenant per resident. The
approval.md daemon runs in the same sandbox as the agent it records
(co-located), under its own unix user, so the hook never leaves the box. This
repository owns the adapter, the daemon, the starting policy
([examples/agent-village/approval-policy.md](../examples/agent-village/approval-policy.md))
and the provisioning step ([docs/hosted-provisioning.md](hosted-provisioning.md)).
The control plane, the relay and the overlay's skill and plugin are not ours.

### The shape of one tenant

```
sandbox (one per resident)
  uid hermes     hermes gateway; pre_tool_call -> agent-hooks shim
                   reads ~/.hermes/approval/agent-token (the agent credential, 0600)
                   POSTs http://127.0.0.1:4682/hook/hermes   (or a unix socket)
  uid approvald  /var/lib/approvald/<tenant>/  (0700): data/ is the store
                   approval up    (TTL sweep, QUEUE.md, the Telegram channel via --api-base)
                   approval serve --dir data --listen <loopback or unix> --hook-harness-cap 300s
  root           the control plane's provisioning step (init, policy, operator attestation)
```

- **`approval serve` on loopback, or a unix socket.** The hook reaches the daemon
  over `POST /hook/hermes` with the agent credential and nothing else. Loopback
  and the unix listener both work (`--listen unix:<path>`, APRV-445, with the
  tenant directory and `run/` at 0711 so the hermes user can reach the socket
  without listing or writing). The shim checks that the loopback listener
  belongs to the approvald user before it posts, which is the port-squat
  defence.
- **The agent token file is the hermes user's only secret from us.** `serve`
  reads `APPROVAL_SERVE_AGENT_TOKEN` and `APPROVAL_SERVE_TENANT_TOKEN` from its
  own 0600 environment; the control plane writes the agent value a second time
  into `~/.hermes/approval/agent-token` for the shim. The agent credential opens
  the hook route and the agent verbs (the five, plus `propose` and `start` from
  APRV-445) and never reads the log it is judged by
  ([cli-reference#serve](cli-reference.md#serve)). The tenant token, the relay
  token and the store stay with approvald.
- **`approval up --api-base` against the relay.** `serve` runs no Telegram
  channel. The daemon that does is `approval up --no-preflight --no-web
  --api-base <control plane>/approval-relay`, which speaks Bot API to the
  control plane's relay; the relay forces the chat to the paired resident and
  forwards Telegram's own `callback_query`, and core maps `from.id` against the
  policy's `approvers.resident.senders.telegram`. An unmapped tap is refused
  `sender-unmapped`. `up` resolves its log against its working directory, so the
  launcher starts it from the store (or passes `--log`); `serve --dir` resolves
  the log under `--dir`. Both must name the same file.
- **Behind the relay, a button the daemon did not send never reaches the gate
  (APRV-456).** The relay cannot tell the daemon's Bot API calls from anyone
  else's who holds the relay token, so a token holder can send the resident a
  card with forged text whose `callback_data` carries the reference of a real
  pending action. On the direct-bot shape APRV-196's earlier-copy fallback would
  carry the resident's genuine tap on that card to the gate by its reference.
  Because `--api-base` names the relay, `up` turns that fallback off: a decision
  tap whose nonce this process is not holding is refused `nonce-not-issued`, the
  decision handler is never called, at most one `audit.decision_refused` records
  the attempt (under the request's key, when the reference names a request the
  daemon holds open), and the card the daemon did send still decides. The rule
  is in [cli-reference#channel-telegram-listen](cli-reference.md#channel-telegram-listen);
  `--no-stale-copy` applies it on any shape.
  - *Residual on the relay shape.* The fix closes the reference path, and the
    nonce check binds a button to this process's issuance, never to the text
    above it. A token holder who obtains a live card's callback bytes (by reading
    updates through the relay, or through any Bot API method that hands back a
    message with its keyboard) can still put those bytes under forged text, and
    a tap on that card decides (checkpoint and review cards carry the same
    live-bytes residual). Binding a tap to the message id and text this process
    sent would close it without trusting the relay; until then the relay's
    method allowlist (no `forwardMessage`, `getUpdates` or `editMessage*` for
    anyone but the daemon) and the relay token's custody (approvald's 0600
    environment, nowhere else) remain the bound for that. A restart also costs
    more here than on the direct shape: buttons on cards sent before it are
    refused, and the restart banner tells the resident to tap the newest copy.
  - *Residual on the direct shape.* The fallback stays on, because there only
    the bot token can put a button in front of the approver. Anyone holding the
    bot token can make the same forged card and have a genuine tap decide by
    reference, so the bot token's custody is the whole bound. An operator who
    wants the stricter rule without a relay passes `--no-stale-copy`.
- **The operator attests the starting policy at provisioning.** `approval init`
  scaffolds the canonical policy unattested, and until a human attests, every
  gated call refuses `policy-not-attested`, which `fail_closed: true` turns into
  a blocked tool. The resident has no shell, so the control plane's root step
  writes the rendered starting policy and runs `approval policy attest
  --bootstrap --as human:<operator>` as the store user. A re-run refuses
  `policy-already-attested`; changed bytes refuse `policy-amendment-required`.
  The operator sets the starting policy; every change after that needs the
  resident's own act through the channel. The sequence, the refusal codes and
  that trust statement are [docs/hosted-provisioning.md](hosted-provisioning.md).
- **The resident attests in the onboarding review (APRV-455).** The Edge City
  app shows the resident their policy and the few settings they may change; the
  control plane writes the rendered bytes into the store and posts `propose`
  to `approval channel relay` (a third listener under approvald, on its own
  loopback port with its own `APPROVAL_RELAY_SECRET`), then posts the
  resident's `attest` with their EdgeOS `/humans/me` id. The relay resolves
  that id against `approvers.resident.senders.edgeos` in the policy IN FORCE,
  so the operator's bootstrap must already map it, and appends `policy.updated`
  with `actor: human:resident` and `payload.sender {channel: edgeos, id}`. An
  unchanged review is a reaffirmation of the same bytes, so the resident becomes
  the attester of record either way. The trust level is the Telegram relay's:
  the daemon trusts the control plane's attribution of the gesture to that id,
  which is operator trust, and no hosted service has authority over decisions
  (APRV-422). The relay is reachable through neither serve credential, holds no
  human identity of its own, and refuses an unmapped id `sender-unmapped`.
  Until the resident accepts, the new bytes are unattested and gated calls
  refuse, so the control plane proposes and collects the acceptance in one
  screen and restores the in-force bytes on a decline; it also checks that the
  listener on the relay's port belongs to approvald before it posts the secret
  ([cli-reference#channel-relay](cli-reference.md#channel-relay)).
- **Two windows, and they never meet.** The policy's `approval_ttl` is 72 h: that
  is how long a proposal (the inferred-intent flow, `approval propose`) waits for
  the resident's tap. A request the HOOK opens is clamped to the harness cap
  minus 60 s, 240 s under the 300 s cap, whatever the policy says, because the
  agent is blocked on that call for as long as it stays open. The starting policy
  makes nothing on the hook path manual, so on day one no hook call waits at
  all; the 240 s window matters only to a class a resident later makes manual.

### What the starting policy says

A recorder: `defaults.autonomy: autonomous`, so every hooked tool call is
written to the resident's own hash-chained log and none waits. The three gate
organs (`policy.core`, `log.mutate`, `account.credential`) are human-only, which
is mandatory under an autonomous default because the Hermes home's
`config.yaml`, `agent-hooks/`, consent allowlist, `hermes-agent/`, `plugins/`
and `.op.env` classify `policy.core` to write (APRV-511 added the last three),
and `.env`, `auth.json`, `.op.env` and `hermes-agent/.env` classify
`account.credential` to read. The Hermes tool classes
(`cron.manage`, `process.write`, `browser.exec`, `skill.manage`,
`agent.delegate`, `message.send`) and `network.call` and `read.web` have
explicit autonomous rows. The one live gate is on the propose path:
`intent.publish.inferred.index` is manual and agent-requestable, and
`intent.publish.stated.index` is autonomous. That last row stays autonomous only
for a request that does not declare `reversible: false`, since no row sets
`allow_irreversible`; proposals carry no `reversible` field today. The fixture's
own prose carries the reasoning row by row, and
`tests/agent-village-policy.test.ts` proves the table through the real loader.

The template the overlay merged first (`skills/approval/templates/APPROVAL.md`,
overlay PR 164) is the hosted shape: a 4 m TTL and `network.call`, `read.web`
and nine other classes manual. Under `fail_closed` that gates every resident
shut on day one. The fixture here replaces it.

### What the hook never sees

The record is complete for the tool surface Hermes routes through hooks and
partial for the rest, and the consent copy has to say so: cron `no_agent`
scripts, `HERMES_SAFE_MODE` or a plugin disable, MCP tools, subagents, native
tool families that bypass the hook, and a process killed by a signal before the
hook answers. Proposals never pass through the hook either: the overlay's plugin
calls `propose` and `start` over the same loopback surface, and the hook's 240 s
clamp does not apply to them.

### The adapter facts that still bind every tenant

- **One `HERMES_HOME` per tenant, and start that tenant's gateway from it.** The
  hook config, the consent allowlist and the provider key all live there, so
  per-tenant isolation is per-directory isolation. Export `HERMES_HOME` explicitly
  in each sandbox, spell its last segment `.hermes`
  (`/srv/tenant-7/.hermes`), and launch `hermes gateway run` with that variable in
  its environment rather than inheriting whatever `$HOME` is in a container. A
  gateway started from the wrong home reads the wrong consent allowlist and the
  wrong hooks block, and neither mistake announces itself.
- **`--dir` on every local entry.** The gateway pass showed a session whose
  envelope `cwd` was the user's HOME, so a hook command run locally without
  `--dir` resolves its policy and log from there. Through `serve` the store is
  pinned by the server's own launch flags and a caller cannot name it.
- **`hooks_auto_accept: true` or `HERMES_ACCEPT_HOOKS=1` is mandatory.** A sandbox
  has no TTY, and without one of these the hook is silently never registered. This
  is the single most likely way a tenant ends up ungated while looking gated. The
  headless first-use case is still unprobed, so this line is still the
  load-bearing one.
- **`fail_closed: true` on every entry, above the version floor.** Plus, on the
  `pre_tool_call` entry, all three of: `plugins.hook_callback_timeout` raised
  above the entry's `timeout` (600 over 300), `--timeout` under 300 s, and the
  harness cap set to the smaller of the two (`--harness-cap 300s` on a local
  entry, `--hook-harness-cap 300s` on `serve`). Without it the hook assumes
  Hermes's 30 s default callback timeout and refuses every manual-class call
  `hook-harness-cap-too-short`. Pin the Hermes build at or after `main`
  `118984d7`: an older image ignores `fail_closed` and every tenant on it has a
  backstop rather than a gate. With `fail_closed` on, a dead daemon stops the
  resident's agent, so the control plane's liveness check is part of the gate.
- **Absolute paths, or a refusal.** A `terminal` call with no `workdir`, or a
  relative path, gets `hook-unsupported-execution-context` and a reason telling
  the agent to retry absolutely. Residents should be told this once rather than
  discovering it as a wall.
- **`execute_code` and `python3 -c` are refused** until the tenant's policy opens
  `exec.code` (APRV-510): `custody: attested` once credential custody is live, then
  `execute_code: hooked` on the operator's acceptance of the APRV-509 probe. The
  template carries the row and the keys commented out; the rollout order is in
  `examples/agent-village/approval-policy.md`. Under co-location a `python3
  <file>` whose file sits in the resident's 0700 home stays refused even then
  (`hook-exec-code-unreadable`: the daemon cannot read it). That is EACCES, not
  a co-location rule: a file the daemon can read, outside the home, is accepted
  and hashed.
- **Every record names the daemon that wrote it** (APRV-383): the tenant's
  attested policy may list which daemon ids may write at all
  (`design/hosted-daemon-identity.md`), and the launcher can set
  `APPROVAL_DAEMON_ID` to the tenant id so a resident reading their own log can
  tell which village process acted for them.

## SPEC status: two hunks PROPOSED, with the evidence, for a human to apply

SPEC.md is still **unamended** by this task, because an agent may not edit it. What
has changed since APRV-398 wrote this section is the condition it was waiting on.
That task's AC5 said: amend only if the probe shows fail-closed enforcement. **The
probe showed it** — crash, garbage and hang all refused on `main` `118984d7`, three
of three, the trials and their artifacts recorded in APRV-398's notes. So the two
hunks below are proposed for Carter to apply, not deferred again, and the evidence
each rests on is named beside it.

This is where the Hermes entry parts company with `docs/grok-hook.md` and
`docs/muse-hook.md`. Those two say a row would be FALSE: their harnesses fail open,
so the SPEC's gate language does not describe them. Here the gate language fits, and
fits with a measurement behind it.

**Hunk 1 — the §10.1 verb listing gains one line.** Evidence: the dialect trials and
the fail-closed trials, plus `tests/cli-hook-hermes.test.ts`'s one-dialect
assertion.

```
approval hook hermes               # gate a Hermes Agent session: snake_case
                                   #   pre_tool_call/post_tool_call JSON in, ONE
                                   #   dialect out ({action,message}), deny at
                                   #   EXIT 2 which blocks unconditionally. A
                                   #   per-entry fail_closed BLOCKS on hook
                                   #   crash, timeout and unparseable output
                                   #   (observed on main 118984d7; its default
                                   #   is false, and v0.21.3 ignores it
                                   #   silently). execute_code is refused
                                   #   unless both exec.code keys are set
                                   #   (APRV-510), and so is any call whose
                                   #   effective directory the event does not
                                   #   carry. See docs/hermes-hook.md
```

**Hunk 2 — the §11.1 organ list gains three paths that are not repository-relative:**
`$HERMES_HOME/config.yaml`, `$HERMES_HOME/agent-hooks/` and
`$HERMES_HOME/shell-hooks-allowlist.json`, with `$HERMES_HOME/.env` and
`$HERMES_HOME/auth.json` as `account.credential` beside them. Evidence:
`approval hook classify` answers `policy.core` for a write to the config at any path
position and `account.credential` for a read of the env file, quoted in
[docs/integrations-considered.md](integrations-considered.md).

This is the hunk worth a human's attention rather than a nod, for two reasons.
Every other organ this project protects sits in a checkout, so the sentence that
describes the set has to change shape to admit one that does not. And the protection
is **conditional on the spelling**: the classifier recognises these by a `.hermes`
path segment, so the SPEC text should say that a home whose last segment is spelled
otherwise is not protected, rather than implying the set is closed under any
`HERMES_HOME`.

A third hunk is now arguable and is still deliberately not drafted: a §6.3 statement
that a harness hook can be enforcement rather than a backstop, which was true of
exactly one harness and is now true of two. It is a change to a general claim rather
than an added row, so it wants its own task and its own reading of §6.3.

**The refusal record (APRV-545).** When the policy sets `audit.record_refusals: true`, a deny with `hook-class-human-only`, `hook-harness-launch-unruled`, `hook-sandbox-required`, `hook-unclassified`, `hook-opaque`, `hook-unparseable` or `hook-harness-cap-too-short` may also leave an audit record beside the ledger, in `.approval/log/refusals.jsonl`, written after the deny is printed by a detached child; the deny's text, exit code and the ledger are unchanged, and the record never carries the command. Off by default. See [docs/refusals-record.md](refusals-record.md).

## Related

- [docs/muse-hook.md](muse-hook.md) — the dialect lesson this adapter is built on,
  and the fail-open harness it is the counterexample to.
- [docs/grok-hook.md](grok-hook.md) — the other fail-open harness, and the SPEC
  precedent both of them set.
- [docs/codex-hook.md](codex-hook.md) — the harness whose contract withholds the
  per-call working directory, which is the fact `terminal` supplies here.
- [docs/claude-code-hook.md](claude-code-hook.md) — the original adapter, and the
  classifier tables every adapter shares.
- [docs/codex-hook.md](codex-hook.md) again, for the refusal this one is modelled
  on: `hook-unsupported-execution-context` on a `Bash` call whose directory the
  native contract withholds. Same code, same defect, different repair — there the
  fix is upstream, here the session sends an absolute path.
- [docs/integrations-considered.md](integrations-considered.md) — the register
  entry, **adopted with caveats** since the probe ran.
- [docs/probe-driver-convention.md](probe-driver-convention.md) — the driver
  shape this probe is the reference for, what the classifier says about a driver
  command and the credential options, written for the next harness.
- `scripts/probes/hermes-hook.mjs` — the probe, and `tests/probe-hermes-hook.test.ts`
  the suite that makes it safe to run once, including the driven round against
  `tests/fake-hermes.mjs`.
