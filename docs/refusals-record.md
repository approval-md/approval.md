# The refusal record

When the harness hook refuses an agent's tool call by policy, a hash-chained
record can say so: which code, which harness, which classes and rules, which
policy, and a keyed fingerprint of the call. It never carries the command text,
its arguments, its working directory, a path or a sentence. It is written
BESIDE the ledger, never in it. SPEC.md §8 states the rules (amended APRV-543
to APRV-547, APRV-553 and APRV-555, pending sign-off); this page is the
operator's view.

It is **off by default**, and off is free: the hook spawns nothing, writes
nothing and prints exactly what it printed before the record existed.
`approval log verify` still reports a refusals file whenever one exists,
including one left from a time the switch was on.

## Turning it on

```yaml
audit:
  record_refusals: true
```

Attest the policy as usual, but know that recording does not wait for it. The
hook reads the switch from the policy file it loaded and does not check
attestation before these denies, so an edited policy that nobody has attested
yet turns recording on (or off) as soon as it is saved. Every record says so:
`policy_attested` is null, meaning attestation was not checked.

Before you turn it on for a resident's box or make it a default, read "Before
the switch goes on" below.

### The fingerprint key

`APPROVAL_REFUSAL_HASH_KEY` names the call by an HMAC keyed with 32 random
bytes, written as 64 hex characters. The key is read from the environment the
harness launches the hook with, never from a file the hook finds:
`approval env` resolves it from `.approval/env` (mode 0600) for the shell you
launch from, as it does the sampling secret. The hook never creates a key.
Make one once and leave it alone on reinstall:

```sh
openssl rand -hex 32
```

With no key, both fingerprint fields are null and the rest of the record is
still written. A key that is set and is not 64 hex characters is treated as
absent, and the hook says so in one stderr line that never prints the value.
Fingerprints compare only under one `hmac_key_id`: the same call in two
records under one key id is "asked again after a refusal".

## What is recorded

Only the denies the hook reaches after it classified the call and before it
registered anything: `hook-class-human-only`, `hook-harness-launch-unruled`,
`hook-sandbox-required`, `hook-unclassified`, `hook-opaque`,
`hook-unparseable` and `hook-harness-cap-too-short` (the conformance union
`recorded_refusal_codes`). A rejection, expiry or timeout already has its
request's records in the ledger; plumbing failures and refusals before
classification are not recorded at v1.

The deny goes first. The hook prints its verdict, then starts one detached
child and exits without waiting for it. The child reads the policy again,
only to check that the switch is still on, appends one record to
`.approval/log/refusals.jsonl` under that file's own lock
(`refusals.jsonl.lock`, tried once, never waited on and never taken from
another holder), and exits. The deny's text, its exit code and the ledger
(`events.jsonl`, its lock and its head) are the same whether or not a record
is written.

The record's `policy_sha256` names the policy that decided the refusal: the
SHA-256 of the bytes the hook itself read, which is the digest
`approval policy attest` records for the same file. An edit to the policy
after the hook decided does not change it; the child's own read never reaches
the record.

## A count is a floor

A refusal goes unrecorded when the switch is off, the lock is held, a dead
child left the lock, the file's tail does not verify, the spawn failed, the
home is not writable, or the file is at its cap. The file cannot say how many
were missed. Quote a count from it as "at least". For a core-only
installation the unrecorded share is unknowable.

## Verifying

`approval log verify` checks the ledger exactly as before and, when the
sibling file exists, checks its chain too and reports it as a second line
(`refusals: clean: …`) or a second JSON field (`refusals`). The two chains are
separate: a broken refusals chain never changes the ledger's verdict or exit
code, and order between a refusal and an allow is by timestamp only.

`approval log verify --refusals` checks the sibling file alone, with its own
exit code (clean 0, corrupt 1, torn tail 3).

The chain has no key and no anchor. A clean walk shows that the file is
consistent with itself: no record was changed without every later hash being
recomputed, and none was removed from the middle. It does not show that nobody
with write access to the file rewrote it (anyone who can write the file can
change a record, recompute every hash after it, and the walk is clean), and it
does not show that none is missing from the end: a file with its tail cut off,
or deleted outright, verifies.

## When recording stops: the lock

A child killed while it held the sibling lock leaves `refusals.jsonl.lock`
behind, and every later child gives up at it, so recording stops. Nothing else
is affected. Clear it once you know no hook child is running:

```sh
approval refusals unlock --as human:<you>
```

It removes the lock only when its holder is provably gone (a dead pid on this
machine and boot), refuses a holder that may be alive or a lockfile naming no
holder, and appends nothing anywhere. It is human-only: the hook denies it to
an agent.

It cannot clear a lock taken under another boot, on another host or in another
container: this machine cannot see that holder's processes, so it cannot judge
the holder gone, and it refuses. When no hook child is running, remove the
lock file by hand (`rm .approval/log/refusals.jsonl.lock`). The refusal says
the same.

## A repository that commits its log

A repository that tracks `.approval/log/` in git must ignore the refusals file,
its lock and the unlock's file itself:

```
.approval/log/refusals.jsonl
.approval/log/refusals.jsonl.lock
.approval/log/refusals.jsonl.lock.unlock
```

`approval init` does not add these lines. `approval log advance` never stages
them, but an ordinary `git add` does, and a lock committed by mistake arrives
in every clone: recording stops there at once, and `approval refusals unlock`
refuses it, because the holder it names ran on another machine. Remove a
committed lock from the repository and by hand in each clone.

## When recording stops: the cap

The file holds at most 67,108,864 bytes plus at most one refusal record and
one cap record. The first child to find it at the cap appends one
`audit.refusals_capped` record and later children append nothing. The file is
not rotated. To resume, archive it:

1. Stop: make sure no hook child is running (or set the switch to false: the
   hook reads it from the file as saved, so recording stops at once; attest
   the edit as usual).
2. Move: `mkdir -p <archive>/<date> && mv .approval/log/refusals.jsonl <archive>/<date>/refusals.jsonl`.
3. Start: the next record starts a new chain at `seq` 1 with `prev: null`.

Each file is a chain of its own. `approval log verify --refusals --log
<archive>/<date>/events.jsonl` verifies an archived one alone: the sibling is
found beside the `--log` path, and that path need not exist.

## Before the switch goes on

The default stays off until the switch-on list is measured and ruled on:

- the ledger still appends with the sibling file at its cap, and the hook
  still denies on a full disk;
- a refusal flood: child count, memory, CPU, and the latency of a concurrent
  allow with 100 children running, per adapter;
- how often a child dies holding the lock in that flood;
- the bound on one record's bytes, and what happens when the cap record cannot
  be appended;
- the switch is read without attestation: a policy edited and not yet attested
  turns recording on or off, and records carry `policy_attested: null`;
- every runtime that reads the policy must be upgraded before the key is
  written at all, even as `false`: an older runtime's `audit` object is closed,
  rejects the unknown key, fails the whole policy closed, and every gated call
  is then refused;
- `APPROVAL_REFUSAL_CHILD_STALL_MS` is a test seam in the shipped child: whoever
  controls the environment the hook is launched with can make every child hold
  the lock for that long, and refusals are lost meanwhile.

`scripts/refusals-switch-on.mjs` measures the first four in temporary homes;
its numbers are the gate on the switch, not on the build.
