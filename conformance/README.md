# The approval.md conformance suite

SPEC.md §13 reserves a Rust fast-path for the hot loop (policy resolution,
chain-tail verification, gate verdicts) with "conformance defined by the fixture
suite". This directory is that suite: a language-neutral description of what an
approval.md implementation must do, in files that any language can read and no
language can quietly skip.

```
conformance/
  vectors/*.v1.json          the vectors, one file per surface
  conformance-manifest.json  SHA-256 of every vector file and of the runner
  run.mjs                    the reference runner (TypeScript implementation)
  README.md                  this file: the runner contract
```

Run it:

```sh
npm run build && node conformance/run.mjs
```

`npm test` runs the same vectors through `tests/conformance.test.ts`, so the
TypeScript suite and a second implementation are answering the same questions
from the same bytes.

## The file format

Every suite file carries an envelope and a flat list of vectors:

```json
{
  "suite": "policy-resolution",
  "vectors_version": "3.0.0",
  "algorithm": "SPEC.md §5.2 class matching, specificity and unanimous irreversible permission, §7 irreversibility floor",
  "description": "…",
  "provenance": "…",
  "count": 12,
  "vectors": [
    {
      "id": "floor-irreversible-blocks-autonomous",
      "description": "…",
      "control": true,
      "input": { "...": "suite-specific" },
      "expect": { "valid": true, "autonomy": "manual", "floor_applied": true }
    }
  ]
}
```

- **`vectors_version`** is semver and belongs to the file, not to the runtime. A
  new vector is a minor bump; a changed expectation is a major one, because it
  changes what a second implementation is required to do.
- **`count`** must equal `vectors.length`. It exists so a vector cannot go
  missing from a file nobody reads end to end.
- **`expect.valid`** is always present. `false` additionally carries
  **`failure_class`**: the machine-readable code the implementation must
  produce. Expected refusals are vectors, not a separate should-throw channel —
  a refusal for the *wrong reason* is a conformance failure, and a taxonomy is
  the only way to say so.
- **`control: true`** marks a **negative control**: a deliberately broken input
  that MUST be refused. A control that passes is reported in its own field and
  fails the run. Honest vectors passing is not evidence that a checker checks;
  broken ones failing is.
- Comparison is **subset**: every key the vector states must match exactly, and
  keys the implementation reports beyond them are ignored. Adding a reported
  field is not a conformance break; changing a pinned one is.

## The runner contract

A conforming runner — the one in `run.mjs`, or the one a second implementation
writes — MUST:

1. **Take the vectors by path.** It reads `conformance/vectors/*.json` from the
   repository, and every file it finds there is a file it runs. No allowlist, no
   per-language subset.
2. **Run every vector.** A suite id it has no executor for is a **hard failure**,
   not a skip. A vector whose `expect` it does not understand is a hard failure.
   An empty vectors directory is a hard failure. There must be no path through
   the runner that reports success for work it did not do.
3. **Check the manifest.** Every file in `conformance-manifest.json` must match
   its SHA-256, and every vector file on disk must be pinned. Drift in either
   direction fails.
4. **Emit strict JSON on stdout** — exactly one object, nothing else — with per
   suite: `suite`, `vectors_version`, `total`, `passed`, `failed[]`, `controls`,
   `controls_passed_wrongly`; and overall `ok`, `runner`, `totals`. Diagnostics
   go to stderr.
5. **Exit deliberately.**

   | code | meaning |
   |---|---|
   | 0 | every vector passed, every control was refused, the manifest matched |
   | 1 | a conformance failure: a vector's outcome did not satisfy its `expect`, or a control passed |
   | 2 | an INTERNAL failure: no executor for a suite, a malformed vector file, a count mismatch, an empty directory, the runner could not start |

   Exit 2 is distinct from exit 1 on purpose: the difference between "this
   implementation is wrong" and "this run did not happen" is the difference a CI
   log has to make without a human reading it.

## The suites

| suite | what it pins |
|---|---|
| `jcs-canonicalization` | RFC 8785 serialization: key ordering at every level, string escaping, and ECMAScript number formatting named by IEEE-754 bit pattern. The digest of every record in SPEC.md §8 is taken over these bytes. |
| `refusal-unions` | The seven closed refusal-code unions of SPEC.md §11.1 invariant 6, in definition order. A caller branches on these strings. |
| `policy-resolution` | SPEC.md §5.2 matching, specificity and unanimous `allow_irreversible` permission, §7's irreversibility floor, and the fail-closed rule for a policy that does not parse. |
| `chain-verification` | SPEC.md §8: mutation, reorder, splice, duplication, truncation (anchored and not), a torn tail, and `alg` tampering, each with the reason a verifier must report. |
| `schema-validation` | Write-boundary validation of every committed schema fixture, with the constraint each refusal violates named — and the APRV-121 read boundary, where a pre-change monetary amount must still validate. |
| `gate-verdicts` | Scripted gate scenarios: a policy, a sequence of operations, and the verdict of the last one, covering the refusal codes intake and decision can produce. |
| `bridge-decisions` | The Codex app-server bridge's reply vocabulary (APRV-367): given what a request advertised and what the client decided, which word goes on the wire and whether it came from the advertisement. The rule it exists for is the negative one: `acceptForSession`, `acceptWithExecpolicyAmendment`, `cancel` and `abort` are never sent, however loudly a server advertises them, and a client matching by prefix would send the first two. |
| `hook-read-scope` | SPEC.md §5.2/§7 (amended, APRV-347): a harness `PreToolUse` envelope for a read inside the scope, outside it, carrying no path, resolving nowhere, and unparseable — per harness. Targets are SYMBOLIC (`inside`, `outside`, `absent`, …) rather than paths, because a vector naming one machine's directories is a fact about that machine; a runner builds a gate root, puts a file in it, and picks something outside every read root for `outside`. |
| `hook-tool-map` | SPEC.md §5.2 (APRV-499, proposed): the policy's `tools` mapping and `defaults.unmapped_tool`, per harness. A call the adapter's own tables leave unclaimed (an MCP tool, `TodoWrite`, a Hermes `web_search`) is judged under the first matching entry's class, else under `harness.tool.unmapped` when the policy says `record` or `ask`, else not at all. Each vector carries its policy text; the expectation pins the permission, the deny code, whether the call was gated, and what the log gained (the class and `harness_tool` of a start, or the class of a request). Precedence is pinned both ways: a catch-all entry reaches neither Claude Code's `Bash` nor a Hermes rule-table tool. |
| `hook-exec-code` | SPEC.md §7 and §5.2 (APRV-510, proposed): the `exec.code` class for opaque agent code, per harness. Each vector carries its policy text and any file the program names, and where it needs them a `symlinks` map (path to link target) and an envelope `cwd` (a string, or `null` for none). Pinned from both sides: a policy that never names `exec.code` refuses `python3 -c`, `node -e`, `deno eval` and kin, `python3 <file>` and Hermes `execute_code` exactly as before; one that names it without `exec.code.custody: attested` refuses `hook-exec-code-custody-unattested`; with custody the call is recorded under `exec.code` and the program text reaches neither the log nor the payload store; `bash -c`, a pipe into an interpreter, a shell-expanded program word and a skill script keep their answers; `execute_code` also needs `exec.code.execute_code: hooked`. |

`hook-read-scope` pins the permission, the deny CODE and whether the call was
gated at all, and deliberately does NOT pin the reason text: that is English
prose a runtime may improve, and a suite that froze it would be testing a
sentence rather than a behaviour.

One suite also states a **boundary** rather than a capability, because an
implementation that claims more than the design gives is the failure mode a
conformance suite exists to catch:

- `chain-verification/truncation-unanchored` — records dropped off the tail with
  no external anchor leave a valid chain. Nothing inside the file contradicts it,
  and an implementation reporting corruption here is wrong.

`gate-verdicts` carried a second boundary until APRV-147:
`intake-does-not-check-registration` said SPEC.md §7's declaration requirement
was enforced at execution and at harness consumption but not at intake. Intake
enforces it now, so the vector is `intake-checks-registration` and asserts the
refusal, and the suite's `vectors_version` is 2.0.0 — an implementation that
passed 1.0.0 does not pass this.

`refusal-unions` bumps for the same reason whenever a union grows: the vector
pins the whole array in definition order, so a longer union is a changed
expectation rather than a new vector. It reached 2.0.0 when APRV-146 added
`execution-delegated` to the execute union, and it reached 5.0.0 when APRV-145
added `not-delegated` and `already-finished` to the gate union — the two
refusals the SPEC.md §10.2 completion counterpart can produce.

It reached 7.0.0 at APRV-219, which added a sixth union rather than a code:
`anchor_refusal_codes` (`anchor-diverged`), the refusal the log-anchoring check
produces when a working log's prefix contradicts the copy already committed to
a records branch or the trunk. The set of unions is pinned along with each
one's contents, so an implementation that answers five of them covers five
sixths of invariant 6 and does not conform.

It is 8.0.0 since APRV-220, which added a seventh on the same reasoning:
`checkpoint_refusal_codes` (`checkpoint-key-unknown`,
`checkpoint-signature-invalid`, `checkpoint-hash-mismatch`,
`checkpoint-out-of-order`, `checkpoint-malformed`), the refusals a runtime
produces when a `log.checkpoint` record — a human's signature over the chain
head, made with a key no agent process holds — does not validate or names a
head this log does not carry. The anchor and the checkpoint are independent
witnesses against the same forger, and a runtime that implements one of them
has not implemented the other.

`refusal-unions` has no merged 23.0.0, 24.0.0 or 25.0.0, and 26.0.0 is
superseded. APRV-445's branch minted 23.0.0 to 25.0.0 for six new
`gate_refusal_codes` while APRV-455 shipped 26.0.0 on main with a new
`relay_refusal_codes` union, each without the other's change. The merge took
**27.0.0**, which carries both, by the collision rule below: a second
implementation holds itself to 27.0.0, and a run reporting 26.0.0 lacks the six
gate codes.

It is **28.0.0** since APRV-456, which added `nonce-not-issued` to
`channel_decision_refusal_codes`: the refusal a Telegram listener gives a
decision button whose nonce it is not holding when its stale-copy fallback is
off (a relayed channel, or `--no-stale-copy`). It is a surface code because
`decide` is never called for it, which is the property it exists for. If
another branch claims 28.0.0 first, the collision rule below gives this change
the next major at merge.

It is **31.0.0** since APRV-527 (the study record, amended SPEC.md §8), stacked on the
30.0.0 that added `study-reason-not-channel`: a new union,
`study_withdraw_refusal_codes` (`study-mode-off`, `not-pending`,
`action-ref-ambiguous`), the refusals of `approval study withdraw`, the hosted
study operator's deny of one pending request. The control plane that runs the
verb on the box is a second implementation that branches on these strings,
which is why it is registered here as the relay's union is. If another branch
claims 31.0.0 first, the collision rule below gives this change the next major
at merge.

It is **32.0.0** since 0.4.9, for #693: `hook_deny_codes` gained
`hook-deadline`, after `hook-harness-cap-too-short`, the refusal of a call the
hook could not read within its own deadline, given instead of letting the call
run ungated when the harness stops listening. #693 merged with the number
standing at 31.0.0, and the release cut set it.

It is **33.0.0** since APRV-547 (the refusals sibling record, amended SPEC.md
§8): a new union, `recorded_refusal_codes`, the seven hook denies that
`log/refusals.jsonl` records when `audit.record_refusals` is true
(`hook-class-human-only`, `hook-harness-launch-unruled`,
`hook-sandbox-required`, `hook-unclassified`, `hook-opaque`,
`hook-unparseable`, `hook-harness-cap-too-short`). It is a subset of
`hook_deny_codes` and a record vocabulary, never a refusal of its own. No
existing union moves. `schema-validation` is **3.6.0** for the same change:
the record's own schema, `refusal`, joined the suite. If another branch claims
33.0.0 first, the collision rule below gives this change the next major at
merge.

## Changing the suite

The vectors are generated, never hand-edited:

```sh
npm run build && node scripts/regen-conformance-vectors.mjs
```

Inputs are authored by hand in that script; every `expect` block is computed by
running the reference implementation. **Review the diff.** A regeneration that
moves an expectation is a behaviour change in the runtime, and the vectors are
what a second implementation is held to.

Skipping the regeneration is a test failure since APRV-231. The script's
generator is importable and writes nothing, and
`tests/conformance-regen.test.ts` calls it and compares the result with what is
committed. A schema fixture added without a regeneration, or a vector file
edited by hand, fails `npm test` with the command above in the message. One
field is deliberately not compared: `vectors_version` is the judgement this
ritual reserves for a person, and a test that guessed it would either force a
bump nobody reviewed or block one somebody made. What the test does say is when
content moved while the version stood still, since that is the shape a
regeneration without the ritual takes.

`policy-resolution` reached **2.0.0** at APRV-266, and the reason is its
`algorithm` line rather than its vector count. 1.0.0 stated the no-rule-matched
rule without qualification: a class no rule matches takes `defaults.autonomy`.
That is now narrowed in one namespace. A `policy.edit` sub-class — the class a
`protected_paths` entry routes a path family to — inherits the `policy.edit`
line when it has no rule of its own, with the provenance `inherited`, a value
1.0.0 does not name. The five new vectors move no existing expectation, and an
implementation that read 1.0.0 and implemented exactly what it said resolves
such a class to the default and does not conform. The suite also gained a
control for the routing floor: a policy whose routing would resolve a built-in
protected path below what the `policy.edit` line resolves to is refused at load
with `protected-route-floor`, and every class then resolves to `manual`.

`policy-resolution` reached **4.0.0** at APRV-499, a major for the reason 2.0.0
was one: no expectation moved, and the no-rule-matched rule is narrowed again,
for one class. `harness.tool.unmapped` takes its default from
`defaults.unmapped_tool` when the policy declares it (`record` is
`autonomous`, `ask` is `manual`), so an implementation that read 3.0.0 and
resolved it by `defaults.autonomy` does not conform. A `classes` rule matching
the class still decides it. Two controls pin the load-time refusals of a
`tools` entry (an undeclared class, and the reserved unmapped class), each
failing the whole policy closed.

`policy-resolution` reached **5.0.0** at APRV-500, a major for the reason 2.0.0
and 4.0.0 were ones: no expectation moved, and the `algorithm` line gained the
reserved `delegation` block. The policy schema is closed, so an implementation
that read 4.0.0 and implemented exactly what it said refuses `delegation: {}`
as `schema-invalid`: it fails `delegation-off-block-changes-nothing` and
`delegation-empty-block-loads`, and it cannot produce the new failure class
`delegation-not-supported`, which a block in any other than its off form must
fail the load with. Two controls pin the block's relationship checks (a listed
class that is not an exact key of `classes`, and the `max_autonomy` pin): each
fails `schema-invalid` even though the block is switched on, because a
relationship failure is checked before the reservation and wins over it. If
another branch claims 5.0.0 first, the collision rule below gives this change
the next major at merge.

`policy-resolution` is **5.1.0** since 0.4.9, a minor: #695 added six vectors
for the `files.write.guarded` class and moved no expectation, and the
`algorithm` line is unchanged. Five pin the class's built-in minimum of
`manual` (clamping a `files.*` wildcard row, an irreversible action and the
default), a `human-only` row standing, and `files.write.out_of_scope`
resolving by its own row; a control pins a `files.write.guarded` row below the
minimum, which fails the whole policy closed as `class-minimum`. #695 merged
with the number standing at 5.0.0, and the release cut set it.

`command-class` reached **2.0.0** at 0.4.9, a major because three
expectations 0.4.8 released under 1.9.0 moved in #686 (a glob in a write
target to a guarded path stays guarded), each to the stricter answer:
`prose-opening-with-a-protected-path-under-cp` (a `cp` destination under
`.github` is `policy.edit`), `cp-dot-slash-glob-is-unmoved` (`cp ./*.md
docs/` is `policy.core`, because the landing `docs/*.md` may be
`docs/APPROVAL.md`) and `a-deeper-match-than-the-head-is-unmoved` (the
`APPROVAL.md` destination also names `policy.edit` on the landing
`.../APPROVAL.md/a.md`). An implementation that passed 1.9.0 does not pass
this. The release's other changes to the file only added vectors: 354 in
0.4.8, 432 now.

`policy-resolution` reached **3.0.0** at APRV-317. A class rule may now
explicitly retain autonomous or supervised behavior for a truthful
`reversible: false` action. Every equally most-specific rule must opt in, and
the capability is inherited by an unlined `policy.edit` child. The algorithm
therefore changed, and each expectation now exposes `allow_irreversible` plus
the `irreversible_patterns` group that governed it. Three vectors cover an
unanimous tie, a tied omission that preserves the floor, and inheritance.

`schema-validation` reached **2.0.0** in the same change, for two vectors and
reluctantly. `protected_paths` gained the routed `{path, class}` entry beside
the bare string, so its `items` is a union, and a `..` path and an absolute path
now report `schema-oneOf` where they reported `schema-pattern`. Both documents
are still refused, at the same instance path, with the `pattern` failure still
in the error list; the union reports itself first. Every alternative spelling
moves the same expectation or a worse one: `if`/`then`/`else` on the entry type
emits an `if` error, and the flat form that JSON Schema's own type-applicability
rules would allow (`pattern` and `minLength` at the item level, ignored for an
object entry) is refused by Ajv's `strictTypes`, which requires a declared type
for those keywords. A suite whose premise is that a refusal for the wrong reason
is a failure cannot call a renamed refusal a minor.

`schema-validation` reached **3.0.0** at APRV-481, a major because existing
expectations move. An `audit.reviewed` record now requires `payload.subject_seq`,
`payload.sampled_subject_hash` and `payload.verdict` at the write boundary, so
the five review fixtures gained those fields and a review without them is
refused (`audit-reviewed-no-subject-hash`). The read boundary is not in the
suite and did not move: historical validation swaps in
`audit_reviewed_record_historical`, so a review written before the change still
verifies. The same release requires an `audit.sampled` record to pin the
attested policy it was taken under (`payload.policy_sha256`, PR #614 refutation
F2), so the sample fixture gained the field and a sample without it is refused
(`audit-sampled-no-policy-hash`); historical validation swaps in
`audit_sampled_record_historical` for the samples already in logs. A review
also requires `payload.verdict_source: "explicit"` (PR #614 refutation F5), so
the review fixtures gained it and `audit-reviewed-no-verdict-source` is
refused. Every `required` error in an expectation now also names the property
that is missing (`missing`, PR #614 refutation F6), which moves every existing
expectation that carries one: before it, a review refused for lacking its
verdict and one refused for lacking its subject hash had the same signature
(`required` at `/payload`), so an implementation refusing for the wrong reason
passed. `audit-reviewed-no-verdict`, `audit-reviewed-no-subject-seq` and
`audit-reviewed-bad-payload-hash` pin the remaining required fields and the
hash shape, each with its own signature. If another
branch claims 3.0.0 first, the collision rule below gives this change the next
major at merge.

`schema-validation` has no 1.5.0. Two branches minted that number without seeing
each other (APRV-220's checkpoint fixtures on main, APRV-235's decision-refusal
fixtures on its own branch), so the same version named two different vector sets
for as long as the branches were apart. Merging them produced **1.6.0**, which
carries both, and both 1.5.0 claims are superseded: a second implementation
holds itself to 1.6.0, and a run reporting 1.5.0 is reporting a set that was
never the suite. The general rule the collision illustrates: a version number is
claimed at merge, not at branch, and two additive changes to one file resolve to
one minor bump above the highest version either side saw.
