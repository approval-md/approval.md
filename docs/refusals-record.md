# The refusal record

When the harness hook refuses an agent's tool call by policy, a hash-chained
record can say so: which code, which harness, which classes and rules, which
policy, and a keyed fingerprint of the call. It never carries the command text,
its arguments, its working directory, a path or a sentence. It is written
BESIDE the ledger, never in it. SPEC.md §8 states the rules (amended APRV-543
to APRV-547, pending sign-off); this page is the operator's view.

It is **off by default**, and off is free: the hook spawns nothing, writes
nothing and prints exactly what it printed before the record existed.

## Turning it on

```yaml
audit:
  record_refusals: true
```

Attest the policy as usual. Before you turn it on for a resident's box or make
it a default, read "Before the switch goes on" below.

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

A clean chain proves its records were not altered. It does not prove none is
missing: a file with its tail cut off, or deleted outright, verifies.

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

## When recording stops: the cap

The file holds at most 67,108,864 bytes plus at most one refusal record and
one cap record. The first child to find it at the cap appends one
`audit.refusals_capped` record and later children append nothing. The file is
not rotated. To resume, archive it:

1. Stop: make sure no hook child is running (or turn the switch off and
   attest).
2. Move: `mkdir -p <archive>/<date> && mv .approval/log/refusals.jsonl <archive>/<date>/refusals.jsonl`.
3. Start: the next record starts a new chain at `seq` 1 with `prev: null`.

Each file is a chain of its own. `approval log verify --refusals --log
<archive>/<date>/events.jsonl` verifies an archived one alone: the sibling is
found beside the `--log` path, and that path need not exist.

## Before the switch goes on

The default stays off until the switch-on list is measured and ruled on:
the ledger still appends with the sibling file at its cap and the hook still
denies on a full disk; a refusal flood (child count, memory, CPU, the latency
of a concurrent allow with 100 children running, per adapter); how often a
child dies holding the lock in that flood; the bound on one record's bytes and
what happens when the cap record cannot be appended. `scripts/refusals-switch-on.mjs`
measures them in temporary homes; its numbers are the gate on the switch, not
on the build.
