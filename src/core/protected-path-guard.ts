/**
 * The protected-path guard (APRV-151): CI asks the log, not the session.
 *
 * ## The hole this closes
 *
 * `approval hook claude-code` classifies a file-tool call before it applies,
 * and when the target is a protected path the answer is `policy.edit` and the
 * phone buzzes. That control is only as good as the wiring: a session whose
 * PreToolUse hook never loaded edits SPEC.md with no prompt, no denial, and —
 * this is the part that hurts — no refused-request record either. Nothing in
 * the log says the edit happened, because the thing that would have written
 * the record is the thing that did not run. Two incidents (2026-08-29 SPEC.md
 * in worktree `aprv-145-land`, 2026-08-30 `.github/workflows/ci.yml` in
 * `agent-a3f5d255372d43ac0`) are the same shape.
 *
 * A detector that asked the session whether it was hooked would be asking the
 * party under oversight to report its own oversight, which SPEC.md §11 rules
 * out on principle. So this one never talks to a session. It takes two commits,
 * asks git which protected paths changed between them, and requires — for each
 * one — exact evidence in the committed hash-chained log that either a human
 * granted that edit or the runtime recorded that policy authorized its
 * execution. A change with no evidence fails the pull request. Session wiring
 * is not an input.
 *
 * ## The unit of judgment: one commit (APRV-375)
 *
 * This file answers about ONE PAIR OF BLOBS, whichever pair the caller hands
 * it, so the caller's choice of pair is where the question is really settled.
 * Both callers choose the same one: for every commit of the range, base is that
 * commit's first parent and head is the commit, because a grant binds one edit
 * and the combined diff of a branch is a change nobody made. `core/commit-guard.ts`
 * enumerates the commits, builds the per-commit inputs, states the argument
 * that nothing goes unjudged, and is shared by the CI script and by
 * `approval doctor`'s dark-session arm A.
 *
 * ## What counts as evidence
 *
 * Evidence is about the CHANGE, not about the path (APRV-202). The guard reads
 * the blob at both commits, reduces the difference to the lines this pull
 * request adds and removes, and requires every one of them to trace back to
 * bound material in an authorization record. A path authorized last Tuesday
 * and edited again today has evidence naming it and none covering today's
 * lines, and that fails. Naming remains necessary; it stopped being sufficient.
 *
 * Four verdicts pass:
 *
 * 1. `attested` — the policy file, and the gate's ORGANS. `approval policy
 *    amend --commit` appends `policy.updated` carrying `{policy_path, sha256}`,
 *    the SHA-256 of the policy bytes a human attested. So for `APPROVAL.md` the
 *    guard does not look for a grant at all: it hashes the file's bytes AT THE
 *    HEAD COMMIT and requires that exact digest in the log. This is the
 *    strongest match in the system — content-level, not path-level — and it is
 *    why amendment PRs pass without a `policy.edit` grant, which they would
 *    never have.
 *
 *    Since APRV-272 the same verdict covers the gate's organs, the harness
 *    files that install the hook (`.claude/settings.json` and kin), on a
 *    `gate.organ.attested` record carrying that path and that digest. They need
 *    it for a stronger reason than the policy file does: an organ is
 *    `policy.core`, `policy.core` is human-only, and the gate mints NOTHING for
 *    a human-only class — so `granted-file` and `granted-command` cannot exist
 *    for one however correctly a human edited it, and before this the guard
 *    could only ever fail such a change (PR #300). The path is part of the
 *    match: a digest attested for one organ is not evidence for another, which
 *    is why the organ record carries a whole relative path where the policy
 *    record carries a basename.
 *
 *    Since APRV-338 the verdict ALSO covers an ordinary `policy.edit` path on a
 *    `gate.path.signed_off` record carrying that path and the digest at head —
 *    and it is reached LAST, after every grant search below has failed. That
 *    ordering is the whole design. A sign-off is whole-file evidence: it says a
 *    human read this file at these bytes, not that they saw a particular line
 *    change. A grant binds the hunk. So a change a grant covers passes on the
 *    grant and prints the grant as its reason, and the sign-off answers only
 *    the case the pending-sign-off suffix was invented for — text a human has
 *    read and agrees with, for which no grant was ever taken. The organ's
 *    verdict stays first because an organ can have no grant at all, so for one
 *    there is nothing weaker to prefer.
 * 2. `policy-authorized-file` — an exact Edit or Write whose verified
 *    `execution.started` is preceded by its unique matching registration and no
 *    approval request. The registration, start and recomputed stored payload
 *    must agree on task, action, class and hash. The start must precede the
 *    change and the recorded class must be the class this path is routed to.
 *    This records authorization to execute, not successful completion; the
 *    exact hunk checks below establish whether those bytes landed.
 *
 *    The payload's `file` is the path the hook bound, and the hook binds an
 *    ABSOLUTE one: `fileToolGate` resolves the declared target against the
 *    session's `cwd`, so an Edit of SPEC.md in a worktree is recorded as
 *    `/Users/carter/dev/approval-md/.claude/worktrees/<name>/SPEC.md`. This
 *    tier accepts that shape and the bare repository-relative path, matching
 *    an absolute one by its trailing segments (see
 *    {@link namesProtectedFile}). Until APRV-337 it accepted only the relative
 *    shape, which no hook has ever written, so every unsampled
 *    supervised-live edit to SPEC.md failed CI (PR #393). Tail matching is
 *    sound HERE because the bytes carry the proof: `before` has to occur in
 *    the blob at base, `after` in the blob at head, and the replay has to
 *    reach HEAD byte-identical, so a scratch copy holding other bytes covers
 *    nothing whatever its path says. Verdict 4 below keeps the stricter
 *    cwd-join rule, because a command payload describes no bytes.
 * 3. `granted-file` — a file-tool edit. The hook binds the CHANGE rather than
 *    the touch (APRV-124), so the bound material carries `file` plus the exact
 *    edit: `{before, after}` for an Edit, `{content}` for a Write. That is
 *    HUNK-level evidence, and it is used as such. The granted `after` bytes
 *    have to occur verbatim in the blob at head before any added line is
 *    credited to them, and the granted `before` bytes have to occur in the blob
 *    at base before any removed line is. A granted edit whose after-state is not
 *    in head is a grant for something that did not land, and covers nothing.
 *    Some payloads carry the `{input}` fallback shape instead, which describes
 *    no bytes; those name the path and cover nothing.
 * 4. `granted-command` — a shell edit. The bound material is `{command, cwd}`
 *    or `{argv, cwd}`, and the guard re-runs the runtime's own
 *    {@link classifyCommand} over it, requiring a segment that classifies as a
 *    granting class BECAUSE of a word naming this path. A mention is not a
 *    grant: `cat SPEC.md` is `read.shell` and proves nothing, and the first
 *    draft of this module, which substring-matched, accepted `hook classify --
 *    vi SPEC.md` as evidence for a later SPEC.md edit.
 *
 *    A command payload cannot describe hunks: `node scripts/apply.mjs` names
 *    the file it will rewrite and says nothing about the bytes. So this kind is
 *    attributed rather than covered, and three things all have to hold:
 *
 *    - The write lands on THIS checkout's copy of the path. The payload's `cwd`
 *      joined with the repository-relative path has to be exactly the word the
 *      classifier matched (see {@link commandTargetsPath}). Three of the grants
 *      that would otherwise have carried PR #187's SPEC.md change were dry runs
 *      into `$SCRATCH/dry/SPEC.md`.
 *    - The grant was SPENT: an `execution.started` for its `action_key`, and
 *      its `execution.completed` when the log has one. A grant nobody spent
 *      authorized a command that never ran.
 *    - That run sits within {@link DEFAULT_COMMAND_ATTRIBUTION_MS} of the
 *      commit AND does not start after it. A command's effect follows its own
 *      `execution.started`, so a run four hours after the commit did not write
 *      it — a real batch, on 2026-09-02, that a symmetric window would have
 *      credited with PR #187's changes.
 *
 *    The finding names the run it attributed the change to, so a reader can
 *    check the attribution rather than take it. It stays weaker than
 *    `granted-file` because time is a weaker link than bytes: everything the
 *    approved run wrote to that path in its window is carried by it.
 *
 * There is deliberately no class-level pass. A `policy.edit` grant that exists
 * in the window but names some other file is not evidence that anybody saw
 * THIS edit, and accepting it would let one approved edit launder every other
 * edit in the same window. Class-level grants appear in the failure detail as
 * diagnosis, never as a verdict.
 *
 * ## Grants go stale
 *
 * Naming the path is necessary and not sufficient, because grants accumulate
 * forever. Run without a recency rule against the real log, this guard passed a
 * SPEC.md edit made on 2026-08-29 on the strength of a `git add SPEC.md`
 * granted on 2026-08-20: once any edit to a path has ever been approved, every
 * later edit to that path would inherit the approval. So evidence must also sit
 * within {@link DEFAULT_LOOKBACK_MS} of the commit that introduced the change,
 * on either side of it. Either side, because both orderings are real: a grant
 * shortly BEFORE the commit is the ordinary case, and a grant shortly after is
 * the grant-follows-write anomaly (APRV-117/150 adjacent) — a defect in its own
 * right, but a complete consent trail all the same, and not this guard's to
 * adjudicate.
 *
 * That bound used to be the guard's weakest joint: a repeat edit to the same
 * path inside the window inherited the earlier grant, and the guard passed
 * PR #187, #196 and #207 on grants that authorized some earlier edit. APRV-202
 * closes it, and the window is now the cheap pre-filter in front of the real
 * question. A grant inside the window still has to cover the lines: an
 * uncovered change fails `uncovered-hunk` however fresh the grants naming its
 * path are. Attestation is exempt from the bound, because it matches CONTENT: bytes that
 * hash to an attested digest are the attested bytes whenever they were signed.
 * And when git cannot date the change at all, no bound is applied rather than a
 * weaker one invented: see `changeTsFor` on {@link GuardInput} for why a bound
 * against the head commit would have been theatre. The finding says which of
 * the two it got, every time.
 *
 * ## Two anchors, because git keeps two dates (APRV-339)
 *
 * A commit carries an author date and a committer date, and they answer
 * different questions. ORDERING — could this record have written these bytes,
 * or does it come after them — is measured against the COMMITTER date, the
 * moment those bytes were committed: an amend or a rebase only ever moves it
 * later, so it cannot turn a genuine earlier start into a post-hoc one.
 * STALENESS — is this evidence about this change or about some edit months ago
 * — is measured against the AUTHOR date, which a rebase does not move, so
 * replaying history does not expire evidence. Measuring both against the author
 * date is what refused PR #393: `git commit --amend` kept the first author date
 * while the bytes were committed 98 seconds later, and the unattended start
 * that wrote them sat between the two and was read as having happened after the
 * change. A caller that has only one date supplies it alone, and it answers
 * both questions, which is where every caller stood before this.
 *
 * ## How a hunk is decided to be covered
 *
 * The unit is a line of text. `added` is the multiset of lines the head blob
 * has and the base blob does not; `removed` is the converse. A line is covered
 * when its exact text appears in the granted material of some in-window grant
 * (in `after`/`content` for an added line, in `before` for a removed one) and
 * that material is anchored to the blob it claims, as described above. Coverage
 * may be assembled from several grants, because one pull request may carry
 * several approved edits to one file; the finding names every contributing
 * grant and puts the strongest and nearest at the head.
 *
 * A bound Edit may describe LESS than a line, because the hook binds exactly
 * what the tool replaced: rewriting part of a long paragraph binds a fragment
 * and covers neither the line it removed nor the line it added. So before the
 * replay below there is a line-local step (APRV-340). A fragment that occurs
 * exactly once in exactly one line of the blob at base has one possible
 * effect — that line, rewritten — and when the line it rewrites is one this
 * change removes and the line it produces is one this change adds, both lines
 * are credited to it. It is a one-step replay that needs no search, and it
 * carries every eligibility condition the replay carries; what it does not
 * carry is the replay's budget, which a 200 KB file with forty naming
 * candidates exhausts before reaching a proof (PR #393).
 *
 * Three properties of that choice are worth stating, because each is a limit:
 *
 * - A blob that differs while its line multiset does not is a REORDERING, and
 *   it is reported as one uncovered hunk rather than as no change. A rule that
 *   compared multisets alone would pass a rewrite that only moved paragraphs.
 * - Blank and whitespace-only lines neither need coverage nor give it. They
 *   carry no content, and treating them as material would let one granted edit
 *   containing an empty line cover every blank line added anywhere.
 * - Coverage is by line text, not by position. An added line whose exact text
 *   appears in some granted edit counts as covered even if it landed somewhere
 *   else in the file. Tightening that to positions would trade a narrow
 *   laundering channel (repeating a line the human already approved) for false
 *   failures on every rebase and re-indent, and the first is the cheaper loss.
 *
 * ## The evidence surface is not a protected write surface
 *
 * `.approval/` is protected wherever it sits, and the daemon appends to it
 * every time anything is approved — so a records / log-advance pull request
 * changes `.approval/log/events.jsonl`, the payload store beside it, and the
 * regenerated `QUEUE.md`. Requiring a grant for those would require a grant for
 * the evidence, which is circular and would make it impossible to land the very
 * commits this guard reads. {@link EXEMPT_PREFIXES} names that surface, and
 * nothing else under `.approval/` is exempt: the vault, the environment map and
 * anything else that lands there is still a protected write.
 *
 * ## The lag, and the ordering rule it implies
 *
 * The log on `main` trails the primary checkout's live log; advances land
 * periodically as records pull requests. A grant made this morning may not be
 * on `main` yet, and this module can only see the records its caller hands it.
 * That is not a bug to paper over, it is an ordering rule, and every failure
 * states it: **the log advance carrying the grant must be pushed to a records
 * branch or merged to main before or with the protected-path pull request.**
 * Each failure also names the window it searched (the seq and timestamp range
 * of the records it was given) so the reader can tell "the grant is not there"
 * from "the grant is newer than this log".
 *
 * A records branch counts because the caller may read further along the same
 * chain than the head commit does (APRV-260): `scripts/protected-path-guard.mjs`
 * takes the freshest committed copy that carries head's own last record at
 * head's index, so an advance that is pushed but not yet merged is already
 * evidence. Nothing here changes: this module still reads only the verified
 * records it was handed, and the window it reports is the window it searched.
 *
 * ## Fail closed
 *
 * A missing log, a log that does not pass chain verification, and a protected
 * path with no evidence are all failures, each with its own code. Records that
 * have not passed verification are never read for evidence (SPEC.md §11.1
 * invariant 1): the caller hands this module the verified records or none.
 * This module appends nothing, reads no clock, and performs no IO of its own —
 * git plumbing and file reads live in the caller.
 */

import { organAttestationOf, pathSignOffOf } from "./attest.js";
import { parseApplyPatch } from "./apply-patch.js";
import {
  classifyCommandInThisReading,
  isGateOrganPath,
  isProtectedPath,
  normalizePathSpelling,
  POLICY_EDIT_SUBCLASS,
  protectedPathClassReadings,
  type ProtectedPathEntry,
} from "./command-class.js";
import { eachNameReading } from "./name-fold.js";
import type { EventRecord } from "./log.js";
import { payloadHash } from "./payload.js";

/**
 * Classes whose grant authorizes a protected-path write.
 *
 * `policy.edit` is what the hook and this repository's policy use.
 * `policy.core` is accepted alongside it because SPEC.md §7's taxonomy admits
 * a stricter sibling and a policy that routed the highest-value edits there
 * should not lose its evidence.
 */
export const GRANTING_CLASSES: readonly string[] = ["policy.edit", "policy.core"];

/**
 * Does a grant of this class authorize a protected-path write? (APRV-266.)
 *
 * The named classes above, plus any `policy.edit` sub-class a policy routes a
 * path to. Both directions of the cross-check matter and both are accepted:
 *
 * - A grant of the ROUTED class is the ordinary case once a policy adopts
 *   routing. `policy.edit.spec` is the class the hook asked about and the class
 *   the human decided, so it is the class the record carries.
 * - A grant of `policy.edit` ITSELF is accepted for a path now routed, because
 *   a routing is a policy edit and the two are not synchronized: a grant taken
 *   under yesterday's string-only policy, or under the daemon's own fallback
 *   when the policy would not load, names `policy.edit` for a path today's
 *   policy routes. Refusing it would make adopting a routing retroactively
 *   invalidate evidence that was correct when it was taken.
 *
 * What this does NOT do is loosen the guard: the class only opens the door, and
 * the naming test — the grant's own material has to name THIS path, and since
 * APRV-202 has to cover the actual hunks — is unchanged and is what decides.
 * A sub-class name is not authority over anything; the namespace is closed to
 * `policy.edit.*` in the classifier, so no grant of `log.mutate` or
 * `policy.core` can be manufactured by naming one (SPEC.md §11.1 invariant 9).
 */
export function isGrantingClass(actionClass: string): boolean {
  return GRANTING_CLASSES.includes(actionClass) || POLICY_EDIT_SUBCLASS.test(actionClass);
}

/**
 * The daemon's own append surface: evidence, not a protected write.
 *
 * Repository-relative, `/`-separated prefixes. A changed path equal to one of
 * these, or under one of the directory ones, is skipped before any evidence is
 * sought. See the module note for why this carve-out is narrow on purpose.
 */
export const EXEMPT_PREFIXES: readonly string[] = [
  ".approval/log/",
  ".approval/payloads/",
  ".approval/QUEUE.md",
];

/** Every way this guard can refuse, as stable codes. */
export const GUARD_FAILURE_CODES = [
  /** The log blob does not exist at the head commit at all. */
  "log-missing",
  /** The log exists and does not pass chain verification. */
  "log-unverified",
  /** A protected path changed and nothing in the log is evidence for it. */
  "no-evidence",
  /**
   * Grants DO name this path, inside the window, and some added or removed line
   * of this change traces to none of their bound material (APRV-202).
   *
   * Distinct from `no-evidence` on purpose, because the two ask different
   * things of the reader. `no-evidence` says nobody approved anything about
   * this file and the question is whether the hook fired at all.
   * `uncovered-hunk` says somebody approved something about this file and it
   * was not this, which is the repeat-edit shape: the grant is real, the
   * consent trail for THESE bytes is missing, and the fix is to take the
   * change to the gate rather than to hunt for a lost record.
   */
  "uncovered-hunk",
  /**
   * The blobs at base and head could not be read for this path (git could not
   * show them, or they are binary), so no coverage could be established.
   * Failing is the fail-closed direction: a change the guard cannot read is not
   * a change it has checked.
   */
  "change-unreadable",
] as const;

export type GuardFailureCode = (typeof GUARD_FAILURE_CODES)[number];

/** How the verified log and bound material authorize this exact path. */
export type EvidenceKind =
  | "attested"
  | "policy-authorized-file"
  | "granted-file"
  | "granted-command";

/**
 * How far from the commit that introduced a change a grant may sit and still be
 * evidence for it: seven days, either side. See the module note.
 */
export const DEFAULT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How far from the change commit a granted command's RUN may sit and still be
 * the run that produced it: six hours, either side.
 *
 * Deliberately much tighter than {@link DEFAULT_LOOKBACK_MS}, because it is
 * carrying much more weight. A file grant is checked against the bytes, so the
 * recency bound is only a sanity rail around a content match. A command grant
 * has no bytes to check, so time is the whole attribution, and a week of it
 * would re-open exactly the hole this closes: every later edit to a path some
 * approved script once wrote would inherit that script's grant. Six hours is
 * about a working session, which is the unit of "this run produced this
 * commit"; a batch that legitimately takes longer than that is asked for a
 * fresh approval, which costs one tap.
 */
export const DEFAULT_COMMAND_ATTRIBUTION_MS = 6 * 60 * 60 * 1000;

/** Fail-closed resource bounds for exact protected-edit reconstruction. */
export const EXACT_REPLAY_MAX_CANDIDATES = 128;
export const EXACT_REPLAY_MAX_STATES = 2_048;
export const EXACT_REPLAY_MAX_EXAMINED_BYTES = 64 * 1024 * 1024;

export interface GuardFinding {
  /** The changed path, repository-relative. */
  path: string;
  ok: boolean;
  /** Present on a pass. */
  evidence?: EvidenceKind;
  /** The log record that is the evidence, on a pass. */
  seq?: number;
  ts?: string;
  actor?: string;
  /**
   * Every grant that covered part of this change, in report order, strongest
   * and nearest first. `seq` is the head of this list.
   */
  coveredBy?: readonly number[];
  /** Present on a failure. */
  code?: GuardFailureCode;
  /**
   * On `uncovered-hunk`, a sample of the lines that traced to no granted
   * material, `+` for added and `-` for removed.
   */
  uncovered?: readonly string[];
  /** Prose a reader can act on, on either outcome. */
  detail: string;
}

/** A protected path's bytes at both ends of the range the guard is checking. */
export interface ChangeBlobs {
  /** The blob at base, or `null` when this pull request adds the file. */
  base: string | null;
  /** The blob at head, or `null` when this pull request deletes it. */
  head: string | null;
}

/**
 * The two dates git carries for the commit that changed a path (APRV-339).
 *
 * They are the same instant on an ordinary commit and they part company on an
 * amended or rebased one, which is why the guard asks its two time questions
 * against different ones. See {@link GuardInput.changeTsFor}.
 */
export interface ChangeTimestamps {
  /** git's author date (`%aI`): when the change was written. */
  author: string | null;
  /** git's committer date (`%cI`): when those bytes were committed. */
  committer: string | null;
}

/** The window of log the guard could see, for the failure messages. */
export interface LogWindow {
  /** Lowest and highest `seq` in the log at head, or `null` for an empty log. */
  firstSeq: number | null;
  lastSeq: number | null;
  firstTs: string | null;
  lastTs: string | null;
  /** The commit range the caller diffed. */
  base: string;
  head: string;
}

export interface GuardInput {
  /** Repository-relative paths that differ between base and head, deletions included. */
  changedPaths: readonly string[];
  /**
   * Records from the log at HEAD that have passed chain verification.
   * `null` means the log could not be verified or could not be read; pair it
   * with `logStatus` so the guard can say which.
   */
  records: readonly EventRecord[] | null;
  logStatus: "ok" | "missing" | "unverified";
  /** Why the log did not verify, when `logStatus` is not `ok`. */
  logDetail?: string;
  /** `policy.protected_paths` from the policy, widening the built-in set. */
  policyProtectedPaths: readonly ProtectedPathEntry[];
  /**
   * SHA-256 of the policy file's bytes at the head commit, or `null` when the
   * head tree carries no policy file. Only used for the `attested` verdict.
   */
  policySha256AtHead: string | null;
  /** The policy file's repository-relative path, e.g. `APPROVAL.md`. */
  policyPath: string;
  /**
   * SHA-256 of one GATE ORGAN's bytes at the head commit, or `null` when the
   * head tree does not carry that path (APRV-272).
   *
   * The per-path counterpart of {@link policySha256AtHead}, computed the same
   * way and from the same place — the blob at the head COMMIT, never the
   * working tree. Only used for the `attested` verdict on an organ.
   *
   * OPTIONAL, and a caller that omits it gets no organ verdict at all rather
   * than a weaker one: an organ change then falls through to the grant search
   * and fails like any other unevidenced protected path. That is the
   * fail-closed direction, and it is what keeps a caller written before this
   * field existed correct rather than newly permissive.
   *
   * A DELETED organ resolves to `null` here, so removing one cannot pass by
   * attestation: there are no bytes at head for a human to have signed. That is
   * deliberate — the repair for a deletion is a grant or a human's own commit
   * outside a pull request, not a record about bytes that no longer exist.
   */
  organSha256AtHead?: (path: string) => string | null;
  /**
   * SHA-256 of ANY guarded path's bytes at the head commit, or `null` when the
   * head tree does not carry it (APRV-338).
   *
   * The same computation {@link organSha256AtHead} performs and a separate
   * field, because the two answer for different surfaces and a caller wired for
   * one must not silently start answering for the other. Only used for the
   * sign-off half of the `attested` verdict, on `policy.edit` and
   * `policy.edit.*` paths.
   *
   * OPTIONAL and fail-closed in the same direction: a caller that omits it gets
   * no sign-off verdict at all, so a change falls through to the ordinary
   * failure rather than passing on a record nothing was checked against. A
   * DELETED path resolves to `null` here, so removing a protected file cannot
   * pass by sign-off — there are no bytes at head for a human to have read.
   */
  pathSha256AtHead?: (path: string) => string | null;
  /**
   * Resolve bound material from the committed payload store, by hash.
   * Returns `null` when the head tree does not carry that payload.
   */
  payloadFor: (hash: string) => unknown | null;
  /**
   * When the newest commit in `base..head` that touched this path landed, as
   * ISO-8601 instants, or `null` when git could not say.
   *
   * Two dates, because git keeps two and they answer different questions
   * (APRV-339). A {@link ChangeTimestamps} pair carries git's author date
   * (`%aI`) and its committer date (`%cI`); a bare string, or a pair with one
   * side missing or unparseable, means the one date the caller has answers
   * both, which is exactly what every caller written before APRV-339 supplies.
   *
   * - The ORDERING question — could this start have written these bytes, or
   *   does it come after them — is measured against the COMMITTER date, the
   *   moment those bytes were committed. An amend or a rebase only moves it
   *   later, so it never turns a genuine earlier start into a post-hoc one,
   *   while the author date does exactly that: `git commit --amend` keeps the
   *   first author date, so an edit folded into the amend sits AFTER it and was
   *   refused as post-hoc (PR #393, commit c03cbb8).
   * - The STALENESS question — is this evidence about this change or about some
   *   edit months ago — is measured against the AUTHOR date, which a rebase
   *   does not move, so replaying history does not expire evidence.
   *
   * With no anchor — `null`, or values that do not parse — NO recency bound
   * is applied to this path, and the finding says so in its own text rather
   * than reporting a bound it did not enforce.
   *
   * That is stated plainly because it is the accepting direction and it would
   * be easy to dress up. The alternative considered was to bound the grant
   * against the head commit instead, and it was rejected as theatre: every
   * record in the log AT head is already before head by construction, so the
   * rule would pass everything it was asked about while reading like a check.
   * A guard that reports a bound it cannot enforce is worse than one that
   * admits it has none, because only the first kind gets trusted.
   *
   * In practice the anchor is missing only when git cannot date a path it just
   * reported in the diff, which is a broken-git condition rather than an
   * attacker-reachable one; refusing on it would fire only on that breakage.
   * The path-level evidence requirement is unaffected and still holds.
   */
  changeTsFor: (path: string) => string | ChangeTimestamps | null;
  /**
   * The path's bytes at base and at head, or `null` when they could not be
   * read (git could not show them, or the blob is binary).
   *
   * This is what makes the guard's question "was THIS change approved" rather
   * than "was this path approved once" (APRV-202). `null` fails the path with
   * `change-unreadable` rather than falling back to the path-level rule: the
   * fallback is the hole.
   */
  blobsFor: (path: string) => ChangeBlobs | null;
  /** Override {@link DEFAULT_LOOKBACK_MS}. */
  lookbackMs?: number;
  /** Override {@link DEFAULT_COMMAND_ATTRIBUTION_MS}. */
  commandAttributionMs?: number;
  window: LogWindow;
}

export interface GuardReport {
  ok: boolean;
  /** Every protected path that changed, in the order git reported them. */
  findings: readonly GuardFinding[];
  /** Changed paths skipped as the daemon's own append surface. */
  exempt: readonly string[];
  window: LogWindow;
}

/** Split on either separator, dropping empties and `.` noise. */
function segmentsOf(candidate: string): string[] {
  return candidate.split(/[/\\]+/u).filter((part) => part.length > 0 && part !== ".");
}

/** Does `candidate` end with `want`, segment-wise? `a/b/c.md` ends with `b/c.md`. */
function endsWithSegments(candidate: string, want: string): boolean {
  const have = segmentsOf(candidate);
  const tail = segmentsOf(want);
  if (tail.length === 0 || tail.length > have.length) return false;
  const offset = have.length - tail.length;
  return tail.every((segment, index) => segment === have[offset + index]);
}

/**
 * Is this changed path the POLICY FILE, whichever end carries the longer
 * spelling?
 *
 * The guard is handed a repository-relative path from git and a policy location
 * from its caller, and either may be the more qualified of the two, so the test
 * is run both ways. One named predicate rather than the comparison written out
 * at each of the two sites that ask it.
 */
function namesPolicyFile(path: string, policyPath: string): boolean {
  return endsWithSegments(policyPath, path) || endsWithSegments(path, policyPath);
}

/**
 * Does a bound payload's `file` name this checkout's copy of `path`?
 *
 * The hook writes the ABSOLUTE path: `fileToolGate` resolves the declared
 * target against the session's `cwd`, so a real Edit of SPEC.md in a worktree
 * binds `/Users/carter/dev/approval-md/.claude/worktrees/<name>/SPEC.md`. Two
 * shapes pass: the repository-relative path itself, and an absolute path whose
 * TRAILING segments are that path. A relative path carrying extra leading
 * directories (`dry/SPEC.md`) is refused, as is any `..` segment or backslash,
 * either of which would make the tail test claim something it cannot know.
 *
 * Matching an absolute path by its tail is safe for Edit and Write material,
 * and only for that material, because there the bytes are the proof: `before`
 * has to occur in the blob at base, `after` in the blob at head, and the
 * replay has to reach HEAD byte-identical. A payload naming another checkout's
 * copy of SPEC.md carries that copy's bytes, which are not these, so it covers
 * nothing. Command material describes no bytes at all, which is why
 * {@link commandTargetsPath} keeps the stricter cwd-join rule for it.
 */
function namesProtectedFile(file: string, path: string): boolean {
  if (file.includes("\\")) return false;
  const named = segmentsOf(file);
  if (named.includes("..")) return false;
  const wanted = segmentsOf(path);
  if (wanted.length === 0) return false;
  if (file.startsWith("/")) return endsWithSegments(file, path);
  return named.length === wanted.length && named.every((part, index) => part === wanted[index]);
}

/**
 * Does every place a payload's `files` lists name this checkout's copy of
 * `path`? The hook lists them where the file lands anywhere beside `file` (a
 * checkout reached through a link). None is the ordinary payload; a list that
 * names another file, or is no plain list, is evidence for neither.
 */
function landsOnProtectedFile(files: unknown, path: string): boolean {
  return files === undefined || (Array.isArray(files) && files.every((place) => typeof place === "string" && namesProtectedFile(place, path)));
}

/**
 * Does this command line WRITE `path`, as the runtime's own classifier reads it?
 *
 * Substring matching was the first thing tried here and it is wrong: run
 * against the real log it passed `node cli.js hook classify -- vi SPEC.md` and
 * a heredoc whose body happened to contain the words `SPEC.md` as evidence for
 * a later SPEC.md edit. A grant that merely MENTIONS a path authorizes nothing,
 * and a guard that accepted mentions would let any approved command launder
 * every edit to every path it happened to print.
 *
 * So the question is put to `classifyCommand`, the same deterministic
 * classifier the hook gates with: the granted command is evidence for `path`
 * only when one of its segments classifies as a granting class BECAUSE of a
 * word that names this path (`ClassifiedSegment.path`, APRV-143). `cat SPEC.md`
 * is `read.shell` and proves nothing; `cp draft.md /repo/SPEC.md` is
 * `policy.edit` on `/repo/SPEC.md` and proves exactly the thing asked.
 *
 * A command the classifier refuses (opaque, unclassifiable) yields no evidence,
 * which is the fail-closed direction: an unreadable command is not a licence.
 *
 * Evidence is a grant, so it must hold in both name readings (`name-fold.ts`):
 * a fold that makes a segment a protected write does not, on its own, make a
 * granted command evidence for a path it was not evidence for before.
 */
function commandWritesPath(
  command: string,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
  cwd: string | undefined,
): { text: string; named: string } | null {
  const readings = eachNameReading(() => commandWritesPathAsRead(command, path, policyProtectedPaths, cwd));
  return readings.every((found) => found !== null) ? readings[0] : null;
}

/** {@link commandWritesPath} in the current name reading. */
function commandWritesPathAsRead(
  command: string,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
  cwd: string | undefined,
): { text: string; named: string } | null {
  const classified = classifyCommandInThisReading(command, policyProtectedPaths);
  if (!classified.ok) return null;
  for (const segment of classified.segments) {
    if (!isGrantingClass(segment.class)) continue;
    const named = segment.path;
    if (typeof named === "string" && endsWithSegments(named, path)) {
      return { text: segment.text, named };
    }
    // `ClassifiedSegment.path` holds ONE path, the word that selected the
    // class, and a batch names several: PR #187's granted run is
    // `node apply.mjs <root> SPEC.md .github/workflows/ci.yml tests/…`, which
    // reports SPEC.md and would leave the workflow file unattributed. So the
    // other words of a segment ALREADY classified as a protected write are
    // considered too, and only on the strict test: the word has to resolve,
    // against the recorded `cwd`, to exactly this checkout's copy of this
    // path. A mention cannot pass that, and neither can a segment the
    // classifier did not already call a protected write.
    for (const word of segment.text.split(/[\s;|&()<>]+/u)) {
      const bare = word.replace(/^['"]+|['"]+$/gu, "");
      if (bare.length === 0) continue;
      if (commandTargetsPath(bare, cwd, path)) return { text: segment.text, named: bare };
    }
  }
  return null;
}

/** The payload map of a record, or an empty map. */
function payloadOf(record: EventRecord): Record<string, unknown> {
  const value = record.payload;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Is this changed path the daemon's own evidence surface? */
export function isExemptPath(path: string): boolean {
  const normal = segmentsOf(path).join("/");
  return EXEMPT_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? normal.startsWith(prefix) : normal === prefix,
  );
}

/**
 * Is this changed path one whose edit requires a human decision?
 *
 * The guarded set is exactly the hook's ({@link isProtectedPath}, built-ins
 * plus `policy.protected_paths`) minus the evidence surface. Sharing the
 * predicate is the point: a CI guard whose idea of "protected" drifted from the
 * hook's would fail the changes the hook already gated and pass the ones it
 * would have caught.
 */
export function isGuardedPath(
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): boolean {
  if (isExemptPath(path)) return false;
  return isProtectedPath(path, policyProtectedPaths);
}

/**
 * What a granted payload says about this path.
 *
 * `kind` and `detail` are the old path-level answer, which is still computed
 * because it is what the failure diagnosis reports. The rest is the APRV-202
 * addition: the actual bytes the human approved, so the caller can ask whether
 * THIS change is made of them.
 */
interface NamingMatch {
  kind: EvidenceKind;
  detail: string;
  /** Lines the grant authorizes as ADDED, or `null` when it binds no bytes. */
  after: string[] | null;
  /** Lines it authorizes as REMOVED, or `null`. */
  before: string[] | null;
  /** The material is the whole intended head state (a Write of exactly it). */
  whole: boolean;
  /** A command grant: covers only once its run is attributed (see the note). */
  command: boolean;
  /** The path the classified segment names, for a command grant. */
  target?: string;
  /** The directory the granted command ran in, for a command grant. */
  cwd?: string;
}

interface EvidenceCandidate {
  record: EventRecord;
  match: NamingMatch;
  source: "grant" | "policy";
  material: unknown;
  payloadHash: string;
}

interface ExactEditStep {
  candidate: EvidenceCandidate;
  start: EventRecord;
  before: string;
  after: string;
}

type ExactReplayBound = "candidate-limit" | "state-limit" | "byte-limit";

interface ExactReplayResult {
  steps: ExactEditStep[] | null;
  bound: ExactReplayBound | null;
}

/**
 * Does this granted command write THIS repository's copy of the path?
 *
 * The naming test is a path suffix, which cannot tell two checkouts apart and
 * says so. Coverage cannot afford that, and the real log shows why: three of
 * the grants that would have carried PR #187's SPEC.md change were DRY RUNS
 * that wrote `$SCRATCH/dry/SPEC.md` in a temporary directory. Every one of them
 * classifies `policy.edit` on a path ending in `SPEC.md`, and not one of them
 * touched the file the pull request changed.
 *
 * So attribution anchors the write to the checkout the command ran in: the
 * payload's `cwd` joined with the repository-relative path has to be exactly
 * the path the segment names. A grant that wrote a copy somewhere else covers
 * nothing here, and a command run from a subdirectory of the checkout is not
 * anchored either, which is the fail-closed direction and costs one approval.
 */
function commandTargetsPath(target: string, cwd: string | undefined, path: string): boolean {
  if (cwd === undefined || cwd.length === 0) return false;
  const absolute = target.startsWith("/") || target.startsWith("\\");
  const named = absolute ? segmentsOf(target) : [...segmentsOf(cwd), ...segmentsOf(target)];
  const resolved: string[] = [];
  for (const segment of named) {
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  }
  const want = [...segmentsOf(cwd), ...segmentsOf(path)];
  return resolved.length === want.length && resolved.every((part, index) => part === want[index]);
}

/** The path a granted payload names, with the bytes it bound to it. */
function evidenceFor(
  material: unknown,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): NamingMatch | null {
  if (typeof material !== "object" || material === null || Array.isArray(material)) return null;
  const map = material as Record<string, unknown>;

  // Codex apply_patch is tagged explicitly. Parse it before the generic
  // command fallback so patch text is never mistaken for a shell command and
  // never receives time-based command attribution. Until a patch-to-blob
  // proof exists, this is deliberately naming-only evidence and covers no
  // bytes; it remains useful diagnosis without weakening the guard.
  if (map["tool"] === "apply_patch" && typeof map["command"] === "string") {
    const parsed = parseApplyPatch(map["command"]);
    if (parsed.ok) {
      const operation = parsed.operations.find(
        (candidate) =>
          endsWithSegments(candidate.path, path) ||
          (candidate.kind === "update" &&
            candidate.moveTo !== undefined &&
            endsWithSegments(candidate.moveTo, path)),
      );
      if (operation !== undefined) {
        return {
          kind: "granted-file",
          detail: `the granted material is a Codex apply_patch operation naming ${path}; patch bytes are not yet guard coverage`,
          after: null,
          before: null,
          whole: false,
          command: false,
        };
      }
    }
    return null;
  }

  const file = map["file"];
  if (typeof file === "string" && endsWithSegments(file, path)) {
    const tool = typeof map["tool"] === "string" ? map["tool"] : "a file tool";
    const before = map["before"];
    const after = map["after"];
    const content = map["content"];
    if (typeof before === "string" && typeof after === "string") {
      return {
        kind: "granted-file",
        detail: `the granted material is a ${tool} edit of ${file} binding ${linesOf(before).length} line(s) out and ${linesOf(after).length} line(s) in`,
        after: [after],
        before: [before],
        whole: false,
        command: false,
      };
    }
    if (typeof content === "string") {
      return {
        kind: "granted-file",
        detail: `the granted material is a ${tool} of ${file} binding the whole file (${linesOf(content).length} line(s))`,
        after: [content],
        before: null,
        whole: true,
        command: false,
      };
    }
    // The `{input}` fallback shape (APRV-124): the tool call was recorded, the
    // bytes were not. It names the path and binds nothing, so it is diagnosis.
    return {
      kind: "granted-file",
      detail: `the granted material is a ${tool} call on ${file} recorded in the fallback \`input\` shape, which binds no before/after bytes`,
      after: null,
      before: null,
      whole: false,
      command: false,
    };
  }

  const cwd = typeof map["cwd"] === "string" ? map["cwd"] : undefined;
  const asCommand = (
    found: { text: string; named: string },
    shape: "command" | "argv",
  ): NamingMatch => ({
    kind: "granted-command",
    detail: `the granted ${shape} writes this path, in the segment ${JSON.stringify(oneLine(found.text))}`,
    after: null,
    before: null,
    whole: false,
    command: true,
    target: found.named,
    ...(cwd === undefined ? {} : { cwd }),
  });

  const command = map["command"];
  if (typeof command === "string") {
    const found = commandWritesPath(command, path, policyProtectedPaths, cwd);
    if (found !== null) return asCommand(found, "command");
  }

  const argv = map["argv"];
  if (Array.isArray(argv)) {
    const joined = argv.filter((word) => typeof word === "string").join(" ");
    const found = commandWritesPath(joined, path, policyProtectedPaths, cwd);
    if (found !== null) return asCommand(found, "argv");
  }

  return null;
}

interface RegisteredBinding {
  record: EventRecord;
  task: string | null;
  actionKey: string;
  cls: string | null;
  payloadHash: string | null;
}

/** Every declaration of this action key that existed before the start. */
function precedingBindings(records: readonly EventRecord[], start: EventRecord): RegisteredBinding[] {
  const actionKey = start.action_key;
  if (actionKey === undefined) return [];
  const found: RegisteredBinding[] = [];
  for (const record of records) {
    if (record.seq >= start.seq || record.event !== "task.registered") continue;
    const actions = payloadOf(record)["actions"];
    if (!Array.isArray(actions)) continue;
    for (const raw of actions) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const action = raw as Record<string, unknown>;
      if (action["idempotency_key"] !== actionKey) continue;
      const cls = action["class"];
      const hash = action["payload_hash"];
      // Count malformed declarations too. A malformed entry sharing the key is
      // ambiguity, never something a later well-formed entry can hide.
      found.push({
        record,
        task: record.task ?? null,
        actionKey,
        cls: typeof cls === "string" ? cls : null,
        payloadHash: typeof hash === "string" ? hash : null,
      });
    }
  }
  return found;
}

/** Exact file bytes, excluding fallback, command and apply_patch material. */
function policyFileEvidence(
  material: unknown,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): NamingMatch | null {
  if (typeof material !== "object" || material === null || Array.isArray(material)) return null;
  const map = material as Record<string, unknown>;
  const tool = map["tool"];
  const file = map["file"];
  if (typeof file !== "string" || !namesProtectedFile(file, path) || !landsOnProtectedFile(map["files"], path)) return null;

  const keys = Object.keys(map);
  const hasOnly = (allowed: readonly string[]): boolean => keys.every((key) => allowed.includes(key));
  if (tool === "Edit") {
    if (
      !hasOnly(["tool", "rule", "file", "files", "before", "after", "replace_all"]) ||
      (map["rule"] !== undefined && typeof map["rule"] !== "string") ||
      typeof map["before"] !== "string" ||
      typeof map["after"] !== "string" ||
      (map["replace_all"] !== undefined && typeof map["replace_all"] !== "boolean")
    ) return null;
  } else if (tool === "Write") {
    if (
      !hasOnly(["tool", "rule", "file", "files", "content"]) ||
      (map["rule"] !== undefined && typeof map["rule"] !== "string") ||
      typeof map["content"] !== "string"
    ) return null;
  } else {
    return null;
  }
  const match = evidenceFor(material, path, policyProtectedPaths);
  if (match === null || match.command || (match.after === null && match.before === null)) return null;
  return {
    ...match,
    kind: "policy-authorized-file",
    detail: match.detail.replace(
      /^the granted material is/u,
      "the policy-authorized material is",
    ),
  };
}

/** Differing applicable routes in an unlabeled policy union carry no single class. */
function hasAmbiguousRoute(
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): boolean {
  const candidate = segmentsOf(path);
  const classes = new Set<string>();
  for (const entry of policyProtectedPaths) {
    const raw = typeof entry === "string" ? entry : entry.path;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith("/")) continue;
    const wanted = segmentsOf(trimmed);
    if (wanted.includes("..") || wanted.length === 0 || wanted.length > candidate.length) continue;
    const directory = /[/\\]$/u.test(trimmed);
    const matches = directory
      ? candidate.some((_, start) =>
          start + wanted.length <= candidate.length &&
          wanted.every((segment, offset) => candidate[start + offset] === segment),
        )
      : wanted.every(
          (segment, offset) => candidate[candidate.length - wanted.length + offset] === segment,
        );
    if (matches) classes.add(typeof entry === "string" ? "policy.edit" : entry.class);
  }
  return classes.size > 1;
}

/**
 * One path's change, as the two instants the guard measures time against.
 *
 * `authorMs` and `committerMs` are null TOGETHER or not at all: a pair with one
 * unusable side falls back to the other, so every check downstream asks one
 * question ("is there an anchor at all?") and cannot enforce half a bound.
 */
interface ChangeAnchor {
  /** What git said, for the finding's text. */
  authorTs: string | null;
  committerTs: string | null;
  /** The author date: staleness, and the command-attribution distance. */
  authorMs: number | null;
  /** The committer date: ordering, which an amend may only move later. */
  committerMs: number | null;
}

/** Normalize whatever the caller supplied into one {@link ChangeAnchor}. */
function changeAnchorOf(supplied: string | ChangeTimestamps | null): ChangeAnchor {
  const pair: ChangeTimestamps =
    supplied === null || typeof supplied === "string"
      ? { author: supplied, committer: supplied }
      : supplied;
  const authorTs = pair.author ?? pair.committer;
  const committerTs = pair.committer ?? pair.author;
  const parse = (ts: string | null): number | null => {
    if (ts === null) return null;
    const ms = Date.parse(ts);
    return Number.isNaN(ms) ? null : ms;
  };
  const authorMs = parse(authorTs);
  const committerMs = parse(committerTs);
  return {
    authorTs,
    committerTs,
    authorMs: authorMs ?? committerMs,
    committerMs: committerMs ?? authorMs,
  };
}

/**
 * Exact-file evidence from an unattended execution authorized by policy.
 *
 * The start must reproduce the one declaration that preceded it, and the
 * committed payload must hash back to that declaration. A prior request means
 * the action entered the human-decision path, so this tier cannot carry it.
 */
function policyAuthorizedEvidence(
  records: readonly EventRecord[],
  start: EventRecord,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
  payloadFor: (hash: string) => unknown | null,
  anchor: ChangeAnchor,
  lookbackMs: number,
): NamingMatch | null {
  if (start.event !== "execution.started") return null;
  const task = start.task;
  const actionKey = start.action_key;
  if (task === undefined || actionKey === undefined) return null;
  const started = payloadOf(start);
  const harnessStart = started["execution"] === "harness";
  const coreStart = !Object.hasOwn(started, "execution");
  if (
    (!harnessStart && !coreStart) ||
    Object.hasOwn(started, "grant_seq") ||
    Object.hasOwn(started, "token_sha256")
  ) return null;
  const cls = started["class"];
  const hash = started["payload_hash"];
  if (typeof cls !== "string" || typeof hash !== "string") return null;

  // The exact routed class is authority. Merely living in policy.edit.* is not.
  if (hasAmbiguousRoute(path, policyProtectedPaths)) return null;
  // The routed class in every name reading (`name-fold.ts`): evidence is a
  // grant, so the record's class must be the route in each.
  const routes = protectedPathClassReadings(path, policyProtectedPaths);
  if (routes.some((routed) => routed === null || routed === "policy.core" || routed === "log.mutate" || cls !== routed)) {
    return null;
  }

  const bindings = precedingBindings(records, start);
  if (bindings.length !== 1) return null;
  const binding = bindings[0] as RegisteredBinding;
  if (
    binding.task !== task ||
    binding.actionKey !== actionKey ||
    binding.cls !== cls ||
    binding.payloadHash !== hash
  ) return null;

  if (
    records.some(
      (record) =>
        record.seq < start.seq &&
        record.action_key === actionKey &&
        record.event === "approval.requested",
    )
  ) return null;

  // A start cannot authorize a change that already happened, and a start from
  // months ago is about some earlier edit. Ordering is asked of the COMMITTER
  // date and staleness of the AUTHOR date (APRV-339). This tier also requires a
  // usable commit timestamp; missing temporal evidence fails closed.
  const { authorMs, committerMs } = anchor;
  if (authorMs === null || committerMs === null) return null;
  const at = Date.parse(start.ts);
  if (Number.isNaN(at) || at > committerMs || authorMs - at > lookbackMs) return null;

  const material = payloadFor(hash);
  if (material === null) return null;
  try {
    if (payloadHash(material) !== hash) return null;
  } catch {
    return null;
  }
  return policyFileEvidence(material, path, policyProtectedPaths);
}

/** The closed Edit shape, naming this path, eligible for byte replay. */
function exactReplayEdit(material: unknown, path: string): { before: string; after: string } | null {
  if (typeof material !== "object" || material === null || Array.isArray(material)) return null;
  const map = material as Record<string, unknown>;
  const keys = Object.keys(map);
  const allowed = ["tool", "rule", "file", "files", "before", "after", "replace_all"];
  if (keys.some((key) => !allowed.includes(key))) return null;
  if (
    map["tool"] !== "Edit" ||
    typeof map["file"] !== "string" ||
    !namesProtectedFile(map["file"], path) ||
    !landsOnProtectedFile(map["files"], path) ||
    (map["rule"] !== undefined && typeof map["rule"] !== "string") ||
    typeof map["before"] !== "string" ||
    map["before"].length === 0 ||
    typeof map["after"] !== "string" ||
    map["before"] === map["after"] ||
    (map["replace_all"] !== undefined && map["replace_all"] !== false)
  ) return null;
  return { before: map["before"], after: map["after"] };
}

/** The one token or harness spend that proves this manual grant actually ran. */
function startForReplayGrant(
  candidate: EvidenceCandidate,
  records: readonly EventRecord[],
  anchor: ChangeAnchor,
  lookbackMs: number,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): EventRecord | null {
  const { authorMs, committerMs } = anchor;
  if (authorMs === null || committerMs === null) return null;
  const grant = candidate.record;
  const task = grant.task;
  const actionKey = grant.action_key;
  if (task === undefined || actionKey === undefined) return null;
  const granted = payloadOf(grant);
  const cls = granted["class"];
  const hash = granted["payload_hash"];
  if (typeof cls !== "string" || typeof hash !== "string" || hash !== candidate.payloadHash) return null;
  if (hasAmbiguousRoute(path, policyProtectedPaths)) return null;
  // The routed class in every name reading (`name-fold.ts`): evidence is a
  // grant, so the record's class must be the route in each.
  const routes = protectedPathClassReadings(path, policyProtectedPaths);
  if (routes.some((routed) => routed === null || routed === "policy.core" || routed === "log.mutate" || cls !== routed)) {
    return null;
  }

  try {
    if (payloadHash(candidate.material) !== hash) return null;
  } catch {
    return null;
  }

  const grantToken = granted["token_sha256"];
  const starts = records.filter((record) => {
    if (
      record.event !== "execution.started" ||
      record.seq <= grant.seq ||
      record.task !== task ||
      record.action_key !== actionKey
    ) return false;
    const started = payloadOf(record);
    if (started["class"] !== cls || started["payload_hash"] !== hash) return false;
    if (Object.hasOwn(started, "execution") && started["execution"] !== "harness") return false;
    const hasGrantLink = Object.hasOwn(started, "grant_seq");
    const hasTokenLink = Object.hasOwn(started, "token_sha256");
    if (!hasGrantLink && !hasTokenLink) return false;
    if (hasGrantLink && started["grant_seq"] !== grant.seq) return false;
    if (
      hasTokenLink &&
      (typeof grantToken !== "string" || started["token_sha256"] !== grantToken)
    ) return false;
    // Ordering against the committer date, staleness against the author date
    // (APRV-339), exactly as the policy-authorized tier asks them.
    const at = Date.parse(record.ts);
    return !Number.isNaN(at) && at <= committerMs && authorMs - at <= lookbackMs;
  });
  if (starts.length !== 1) return null;
  const start = starts[0] as EventRecord;

  const bindings = precedingBindings(records, start);
  if (bindings.length !== 1) return null;
  const binding = bindings[0] as RegisteredBinding;
  if (
    binding.record.seq >= grant.seq ||
    binding.task !== task ||
    binding.actionKey !== actionKey ||
    binding.cls !== cls ||
    binding.payloadHash !== hash
  ) return null;
  const requested = records.some((record) => {
    if (
      record.event !== "approval.requested" ||
      record.seq <= binding.record.seq ||
      record.seq >= grant.seq ||
      record.task !== task ||
      record.action_key !== actionKey
    ) return false;
    const payload = payloadOf(record);
    return payload["class"] === cls && payload["payload_hash"] === hash;
  });
  return requested ? start : null;
}

/**
 * Replay authorized exact edits in execution order and demand byte equality.
 *
 * The log may contain older edits whose anchors survive in BASE but which did
 * not produce this change. Search deterministic ordered subsequences: skip a
 * candidate first, and apply it only when its anchor occurs exactly once in the
 * current state. An ambiguous candidate cannot be applied, but it does not make
 * an independent later proof ambiguous. Only a non-empty sequence that turns
 * BASE into HEAD byte for byte is evidence; there is no reordering, substring
 * credit, or partial result.
 *
 * Search is bounded by candidate count, distinct states, and cumulative bytes
 * examined. Crossing any bound refuses the fallback rather than pruning a
 * potentially valid branch and claiming the remaining search was complete.
 */
function exactEditReplay(
  candidates: readonly EvidenceCandidate[],
  records: readonly EventRecord[],
  base: string | null,
  head: string | null,
  anchor: ChangeAnchor,
  lookbackMs: number,
  path: string,
  policyProtectedPaths: readonly ProtectedPathEntry[],
): ExactReplayResult {
  if (
    base === null ||
    head === null ||
    base.includes("\uFFFD") ||
    head.includes("\uFFFD")
  ) return { steps: null, bound: null };
  const gathered: ExactEditStep[] = [];
  for (const candidate of candidates) {
    try {
      if (payloadHash(candidate.material) !== candidate.payloadHash) continue;
    } catch {
      continue;
    }
    const edit = exactReplayEdit(candidate.material, path);
    if (edit === null) continue;
    const start = candidate.source === "policy"
      ? candidate.record
      : startForReplayGrant(
          candidate,
          records,
          anchor,
          lookbackMs,
          path,
          policyProtectedPaths,
        );
    if (start !== null) gathered.push({ candidate, start, ...edit });
  }
  gathered.sort((left, right) => left.start.seq - right.start.seq);

  // A verified execution record can authorize at most one application. Collapse
  // duplicate evidence views of the same binding. If two views give one start
  // conflicting edit bytes, neither representation of that start is usable.
  const byStart = new Map<number, ExactEditStep>();
  const conflictingStarts = new Set<number>();
  for (const step of gathered) {
    const prior = byStart.get(step.start.seq);
    if (prior === undefined) {
      byStart.set(step.start.seq, step);
      continue;
    }
    if (prior.before !== step.before || prior.after !== step.after) {
      conflictingStarts.add(step.start.seq);
    }
  }
  const steps = [...byStart.values()].filter((step) => !conflictingStarts.has(step.start.seq));
  if (steps.length > EXACT_REPLAY_MAX_CANDIDATES) {
    return { steps: null, bound: "candidate-limit" };
  }

  const headBytes = Buffer.byteLength(head, "utf8");
  let examinedBytes = Buffer.byteLength(base, "utf8") + headBytes;
  if (examinedBytes > EXACT_REPLAY_MAX_EXAMINED_BYTES) {
    return { steps: null, bound: "byte-limit" };
  }
  let visitedStates = 0;
  let exceeded: ExactReplayBound | null = null;
  // State equality is exact string equality, not a digest or lossy cache key.
  // Empty/non-empty histories stay distinct because an empty replay is never
  // evidence even when BASE already equals HEAD.
  const visited = Array.from(
    { length: steps.length + 1 },
    () => [new Set<string>(), new Set<string>()] as const,
  );

  const search = (
    index: number,
    replayed: string,
    applied: readonly ExactEditStep[],
  ): ExactEditStep[] | null => {
    if (exceeded !== null) return null;
    const replayedBytes = Buffer.byteLength(replayed, "utf8");
    // Charge exact-state hashing/equality and the HEAD comparison before either
    // can retain or accept this state.
    const stateBytes = replayedBytes + headBytes;
    if (examinedBytes + stateBytes > EXACT_REPLAY_MAX_EXAMINED_BYTES) {
      exceeded = "byte-limit";
      return null;
    }
    examinedBytes += stateBytes;
    const seen = visited[index]?.[applied.length === 0 ? 0 : 1];
    if (seen === undefined || seen.has(replayed)) return null;
    seen.add(replayed);
    visitedStates += 1;
    if (visitedStates > EXACT_REPLAY_MAX_STATES) {
      exceeded = "state-limit";
      return null;
    }
    if (applied.length > 0 && replayed === head) return [...applied];
    if (index === steps.length) return null;

    // Deterministic skip-first DFS finds a late witness quickly and
    // prevents irrelevant historical edits from polluting a valid proof.
    const skipped = search(index + 1, replayed, applied);
    if (skipped !== null || exceeded !== null) return skipped;

    const step = steps[index] as ExactEditStep;
    const scanBytes = replayedBytes * 2 +
      Buffer.byteLength(step.before, "utf8");
    if (examinedBytes + scanBytes > EXACT_REPLAY_MAX_EXAMINED_BYTES) {
      exceeded = "byte-limit";
      return null;
    }
    examinedBytes += scanBytes;
    const first = replayed.indexOf(step.before);
    if (first === -1 || replayed.indexOf(step.before, first + 1) !== -1) return null;
    // Bound the next allocation before constructing it. `replayed + after` is
    // a conservative upper bound because the replacement removes `before`.
    const prospectiveBytes = replayedBytes + Buffer.byteLength(step.after, "utf8");
    if (examinedBytes + prospectiveBytes > EXACT_REPLAY_MAX_EXAMINED_BYTES) {
      exceeded = "byte-limit";
      return null;
    }
    examinedBytes += prospectiveBytes;
    const next = `${replayed.slice(0, first)}${step.after}${replayed.slice(first + step.before.length)}`;
    return search(index + 1, next, [...applied, step]);
  };

  const proof = search(0, base, []);
  return { steps: proof, bound: exceeded };
}

/** A blob's lines, with the empty tail a trailing newline leaves dropped. */
function linesOf(text: string): string[] {
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * Where a fragment anchors in the blob at base, and what replacing it yields.
 *
 * `null` unless the fragment sits inside ONE line and occurs exactly once in
 * the whole file: a fragment with two homes does not say which occurrence the
 * human approved, and a guess is not evidence. A fragment carrying a newline is
 * not line-local at all and belongs to the global replay.
 *
 * Applying a uniquely-anchored edit to base can only produce base with that one
 * line rewritten, so this is a one-step replay stated as the line it changes —
 * the arithmetic the caller then checks against the hunks (APRV-340).
 */
function lineLocalReplacement(
  baseLines: readonly string[],
  edit: { before: string; after: string },
): { removed: string; added: string } | null {
  if (edit.before.includes("\n")) return null;
  let found: { line: string; at: number } | null = null;
  for (const line of baseLines) {
    const first = line.indexOf(edit.before);
    if (first === -1) continue;
    if (found !== null || line.indexOf(edit.before, first + 1) !== -1) return null;
    found = { line, at: first };
  }
  if (found === null) return null;
  const { line, at } = found;
  return {
    removed: line,
    added: `${line.slice(0, at)}${edit.after}${line.slice(at + edit.before.length)}`,
  };
}

/** A line that carries content. Blank lines neither need coverage nor give it. */
function substantive(line: string): boolean {
  return line.trim().length > 0;
}

/** Multiset difference, `left` minus `right`, keeping multiplicity and order. */
function linesMinus(left: readonly string[], right: readonly string[]): string[] {
  const budget = new Map<string, number>();
  for (const line of right) budget.set(line, (budget.get(line) ?? 0) + 1);
  const out: string[] = [];
  for (const line of left) {
    const remaining = budget.get(line) ?? 0;
    if (remaining > 0) {
      budget.set(line, remaining - 1);
      continue;
    }
    out.push(line);
  }
  return out;
}

/** What this pull request did to a protected path, as lines. */
interface ChangeHunks {
  added: string[];
  removed: string[];
  /** The substantive lines are the same lines in a different order. */
  reordered: boolean;
  /** No substantive line changed: whitespace, mode or metadata only. */
  identical: boolean;
}

/** Reduce a change to the substantive lines it adds and removes. */
function hunksOf(blobs: ChangeBlobs): ChangeHunks {
  const baseText = blobs.base ?? "";
  const headText = blobs.head ?? "";
  const quiet = { added: [], removed: [], reordered: false, identical: true };
  if (baseText === headText) return quiet;
  const baseLines = linesOf(baseText).filter(substantive);
  const headLines = linesOf(headText).filter(substantive);
  // Same substantive lines in the same order: the bytes moved, the content did
  // not. A re-indent or a blank line is not a change a human needs to have seen.
  if (
    baseLines.length === headLines.length &&
    baseLines.every((line, index) => line === headLines[index])
  ) {
    return quiet;
  }
  const added = linesMinus(headLines, baseLines);
  const removed = linesMinus(baseLines, headLines);
  return {
    added,
    removed,
    // Same lines, different order. Reported as an uncovered hunk rather than as
    // no change, so a rewrite that only moves paragraphs cannot pass on a diff
    // that looks empty to a multiset.
    reordered: added.length === 0 && removed.length === 0,
    identical: false,
  };
}

/** The substantive lines of every granted chunk, as a lookup set. */
function materialLines(chunks: readonly string[] | null): Set<string> {
  const set = new Set<string>();
  for (const chunk of chunks ?? []) {
    for (const line of linesOf(chunk)) {
      if (substantive(line)) set.add(line);
    }
  }
  return set;
}

/** One line of a possibly multi-line command segment, for a message. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 157)}…` : flat;
}

/** The window, rendered for a failure message. */
function windowText(window: LogWindow): string {
  if (window.firstSeq === null || window.lastSeq === null) {
    return `the log at ${window.head} is empty`;
  }
  return `the log at ${window.head} covers seq ${window.firstSeq}..${window.lastSeq} (${window.firstTs ?? "?"} .. ${window.lastTs ?? "?"})`;
}

/**
 * How far past the change commit a run may still start and be its cause: five
 * minutes, for clock disagreement between the log and git's committer date. It
 * is a skew allowance, not an ordering allowance.
 */
const SKEW_GRACE_MS = 5 * 60 * 1000;

/** Milliseconds as something a failure message can say out loud. */
function spanText(ms: number): string {
  if (ms < 90 * 60 * 1000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 48 * 60 * 60 * 1000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}

/**
 * Tie a granted command to the RUN that produced this change, or say why not.
 *
 * A command payload names a path and describes no bytes, so this is the only
 * link there is. Two things have to hold: the grant was SPENT (the log carries
 * an `execution.started` for its `action_key`, which is what the hook's
 * `consumeHarnessGrant` and `approval run` append), and that run sits within
 * the attribution window of the commit. A grant nobody spent authorized a
 * command that never ran, and a run a week away from the commit did not write
 * it. `execution.completed`, when the log has one, widens the run to the
 * interval it actually occupied: a batch that started before the commit and
 * finished after it brackets the commit, which is the strongest form of this.
 */
function attributeRun(
  grant: EventRecord,
  runs: Map<string, EventRecord[]>,
  anchor: ChangeAnchor,
  attributionMs: number,
): { ok: true; detail: string } | { ok: false; why: string } {
  // The same split the other two tiers make (APRV-339): "did this run start
  // after the bytes were committed" is asked of the COMMITTER date, which an
  // amend may only move later, and "how far from the change is it" of the
  // AUTHOR date, which a rebase does not move.
  const { authorMs, committerMs } = anchor;
  const key = grant.action_key;
  if (key === undefined) {
    return {
      ok: false,
      why: `the grant at seq ${grant.seq} carries no action_key, so no execution record can be tied to it`,
    };
  }
  const tied = runs.get(key) ?? [];
  const started = tied.filter((record) => record.event === "execution.started");
  if (started.length === 0) {
    return {
      ok: false,
      why: `the grant at seq ${grant.seq} was never spent: the committed log carries no execution.started for ${key}, so nothing says the granted command ever ran`,
    };
  }
  const completed = tied.filter((record) => record.event === "execution.completed");
  const endOf = (record: EventRecord): EventRecord | undefined =>
    completed.find((done) => done.seq > record.seq);

  if (authorMs === null || committerMs === null) {
    const first = started[0] as EventRecord;
    return {
      ok: true,
      detail: `spent at seq ${first.seq} (execution.started ${first.ts}), and with no usable commit timestamp NO attribution bound was applied to that run`,
    };
  }

  // A run that STARTED after the commit did not produce it. Unlike a grant,
  // whose relation to a write can be either order (APRV-200's grant-follows-
  // write), a command's effect strictly follows its own `execution.started`:
  // the record is appended before the process is spawned. The real log shows
  // what the symmetric window costs — a SPEC.md batch run four hours AFTER
  // PR #187's commit would otherwise have carried that commit's changes.
  // `SKEW_GRACE_MS` is for the two clocks (the log's and git's committer date)
  // disagreeing, not for ordering.
  let best: { record: EventRecord; end: EventRecord | undefined; distance: number } | null = null;
  let laterOnly: EventRecord | null = null;
  for (const record of started) {
    const from = Date.parse(record.ts);
    if (Number.isNaN(from)) continue;
    if (from > committerMs + SKEW_GRACE_MS) {
      if (laterOnly === null) laterOnly = record;
      continue;
    }
    const end = endOf(record);
    const to = end === undefined ? from : Date.parse(end.ts);
    const upper = Number.isNaN(to) ? from : to;
    const distance =
      authorMs >= Math.min(from, upper) && authorMs <= Math.max(from, upper)
        ? 0
        : Math.min(Math.abs(from - authorMs), Math.abs(upper - authorMs));
    if (best === null || distance < best.distance) best = { record, end, distance };
  }
  if (best === null && laterOnly !== null) {
    return {
      ok: false,
      why: `the granted command's only run started at ${laterOnly.ts}, AFTER the commit that changed this path; a command's effect follows its own execution.started, so that run did not write this change`,
    };
  }
  if (best === null) {
    return {
      ok: false,
      why: `the execution records for ${key} carry no parseable timestamp, so the run cannot be placed against the commit`,
    };
  }
  const span = best.end === undefined ? "" : `..${best.end.ts} (execution.completed)`;
  if (best.distance > attributionMs) {
    return {
      ok: false,
      why: `the granted command ran at ${best.record.ts}${span}, which is ${spanText(best.distance)} from the commit that changed this path and outside the ${spanText(attributionMs)} attribution window; that run produced some earlier change, not this one`,
    };
  }
  return {
    ok: true,
    detail:
      best.distance === 0 && best.end !== undefined
        ? `the granted run brackets the commit (execution.started ${best.record.ts}${span})`
        : `the granted run sits ${spanText(best.distance)} from the commit (execution.started ${best.record.ts}${span}), within the ${spanText(attributionMs)} attribution window`,
  };
}

/**
 * The organ attestation index's key: the normalized path AND the digest.
 *
 * One key rather than a map of maps. The digest is a fixed 64 hex characters
 * and it comes last, so the split point is unambiguous however the path is
 * spelled: two different (path, digest) pairs cannot collide into one key.
 */
function organKey(organPath: string, sha256: string): string {
  return `${normalizePathSpelling(organPath)}\0${sha256}`;
}

/**
 * May this path be evidenced by a `gate.path.signed_off` record? (APRV-338.)
 *
 * `policy.edit` and its sub-classes, and nothing else. The organs and the
 * approval home are `policy.core` and answered by their own record; the log
 * directory is `log.mutate` and answered by nobody. Asked with the policy's own
 * entries, so a path a project routed to `policy.edit.design` is signable while
 * a path no list protects is not.
 */
function signOffEligible(path: string, extra: readonly ProtectedPathEntry[]): boolean {
  // A grant: eligible in every name reading (`name-fold.ts`).
  return protectedPathClassReadings(path, extra).every(
    (routed) => routed === "policy.edit" || (routed !== null && POLICY_EDIT_SUBCLASS.test(routed)),
  );
}

/**
 * The sentence a failing `policy.edit` path gets about the sign-off route, or
 * nothing at all.
 *
 * Deliberately last in every message it appears in, and deliberately hedged.
 * The first repair for an uncovered change is to take it to the gate, which
 * binds the hunk; a sign-off stands for the whole file and is what the
 * pending-sign-off suffix was invented for — text a human has read at this
 * commit and agrees with. Printing it first would read as an invitation to
 * route around the gate, which is the one thing this guard exists to notice.
 */
function signOffRepair(path: string, digest: string | null): string {
  if (digest === null) return "";
  // The two flags are named because the digest is the thing that has to match,
  // and the bytes under review are on the BRANCH while the log lives in the
  // primary checkout. `--dir` says which bytes to hash and `--log` says where
  // the record goes, so one command can span both without the log ever being
  // written from a worktree.
  return ` If a human has READ this change at this commit and stands behind the file as it now is, they may ratify it with \`approval policy attest --path ${path} --dir <a checkout at this commit> --log <the primary checkout's log> --as human:<id>\`, which must hash to ${digest}, followed by a log advance carrying that record; that is whole-file evidence and weaker than a grant, so prefer the gate wherever the edit can still go through it.`;
}

/** The ordering rule, stated identically on every failure that could be lag. */
const ORDERING_RULE =
  "the committed log trails the primary checkout's live log, so if this edit WAS granted, " +
  "the log advance carrying the grant must be pushed to a records branch or merged to main " +
  "before or with this pull request";

/**
 * Evaluate a candidate against the committed log. Pure: no IO, no clock.
 *
 * @see GuardInput for what the caller has to gather.
 */
export function evaluateProtectedPaths(input: GuardInput): GuardReport {
  const exempt: string[] = [];
  const guarded: string[] = [];
  for (const path of input.changedPaths) {
    if (isExemptPath(path)) {
      if (isProtectedPath(path, input.policyProtectedPaths)) exempt.push(path);
      continue;
    }
    if (isProtectedPath(path, input.policyProtectedPaths)) guarded.push(path);
  }

  if (guarded.length === 0) {
    return { ok: true, findings: [], exempt, window: input.window };
  }

  // Fail closed before any evidence is sought: an unreadable or unverified log
  // is not "no protected paths changed", it is "this guard cannot see".
  if (input.logStatus !== "ok" || input.records === null) {
    const code: GuardFailureCode =
      input.logStatus === "missing" ? "log-missing" : "log-unverified";
    const why =
      code === "log-missing"
        ? `the committed log is absent from the tree at ${input.window.head}`
        : `the committed log at ${input.window.head} does not pass chain verification (${input.logDetail ?? "no detail"})`;
    return {
      ok: false,
      findings: guarded.map((path) => ({
        path,
        ok: false,
        code,
        detail: `${path} is a protected path and ${why}, so no evidence can be read for it. Nothing in this guard reads unverified records.`,
      })),
      exempt,
      window: input.window,
    };
  }

  const records = input.records;

  // The attestation index: every policy digest a human has signed off.
  const attestations = new Map<string, EventRecord>();
  for (const record of records) {
    if (record.event !== "policy.updated") continue;
    const sha = payloadOf(record)["sha256"];
    if (typeof sha === "string") attestations.set(sha, record);
  }

  // The ORGAN attestation index (APRV-272), keyed by PATH AND digest, because
  // a digest attested for one organ is not evidence for another. Kept separate
  // from the policy index above, and fed by a different event type, so that
  // neither can ever answer the other's question.
  const organAttestations = new Map<string, EventRecord>();
  for (const record of records) {
    const fields = organAttestationOf(record);
    if (fields === null) continue;
    organAttestations.set(organKey(fields.organPath, fields.sha256), record);
  }

  // The SIGN-OFF index (APRV-338), keyed the same way and fed by its own event
  // type, so a sign-off can never answer an organ's question or the policy
  // file's and neither can answer a sign-off's. Built here and consulted at the
  // END of each path's evidence search: see the module note on why hunk
  // evidence has to be preferred over whole-file evidence.
  const signOffs = new Map<string, EventRecord>();
  for (const record of records) {
    const fields = pathSignOffOf(record);
    if (fields === null) continue;
    signOffs.set(organKey(fields.path, fields.sha256), record);
  }

  // The grants of a class that can authorize a protected write.
  const grants = records.filter(
    (record) =>
      record.event === "approval.granted" &&
      isGrantingClass(String(payloadOf(record)["class"] ?? "")),
  );

  // The runs, by action key: what a granted COMMAND is attributed through
  // (APRV-202). `execution.started` is appended by the hook when it spends a
  // harness grant and by `approval run` when it spends a token; the completion
  // beside it, where the log has one, widens the run to an interval.
  const runs = new Map<string, EventRecord[]>();
  for (const record of records) {
    if (record.event !== "execution.started" && record.event !== "execution.completed") continue;
    const key = record.action_key;
    if (key === undefined) continue;
    const bucket = runs.get(key);
    if (bucket === undefined) runs.set(key, [record]);
    else bucket.push(record);
  }
  const attributionMs = input.commandAttributionMs ?? DEFAULT_COMMAND_ATTRIBUTION_MS;

  const findings: GuardFinding[] = [];
  for (const path of guarded) {
    // 1. The policy file, by attestation.
    if (namesPolicyFile(path, input.policyPath)) {
      if (input.policySha256AtHead !== null) {
        const attested = attestations.get(input.policySha256AtHead);
        if (attested !== undefined) {
          findings.push({
            path,
            ok: true,
            evidence: "attested",
            seq: attested.seq,
            ts: attested.ts,
            actor: attested.actor,
            detail: `${path} at ${input.window.head} hashes to ${input.policySha256AtHead}, which ${attested.actor} attested at seq ${attested.seq}`,
          });
          continue;
        }
      }
      // Not attested: fall through to the grant search rather than failing
      // here, because an ordinary policy.edit grant on the policy file is also
      // valid evidence and a human amendment is not the only way it changes.
    }

    // 1b. A gate organ, by attestation of THAT path's bytes (APRV-272).
    if (isGateOrganPath(path)) {
      const digest = input.organSha256AtHead?.(path) ?? null;
      if (digest !== null) {
        const attested = organAttestations.get(organKey(path, digest));
        if (attested !== undefined) {
          findings.push({
            path,
            ok: true,
            evidence: "attested",
            seq: attested.seq,
            ts: attested.ts,
            actor: attested.actor,
            detail: `${path} at ${input.window.head} hashes to ${digest}, which ${attested.actor} attested FOR THAT PATH at seq ${attested.seq}. A gate organ is policy.core and policy.core is human-only, so no grant for this edit can exist; content attestation is the evidence`,
          });
          continue;
        }
      }
      // Not attested: fall through, exactly as the policy file does. A policy
      // that does not make policy.core human-only can still produce a grant
      // naming this path, and that grant is evidence like any other.
    }

    // 2 and 3. A grant whose bound material names this path, close enough in
    // time to the commit that introduced the change to be about it.
    const changeTs = input.changeTsFor(path);
    const lookbackMs = input.lookbackMs ?? DEFAULT_LOOKBACK_MS;
    // ONE derivation of the anchor, so the bound that is enforced and the bound
    // that is reported cannot disagree. An unparseable timestamp is no anchor,
    // exactly as a missing one is not: both land in `anchorMs === null`. Two
    // instants since APRV-339, and the one asked here is the AUTHOR date: this
    // is the staleness pre-filter, and ordering belongs to the tiers that can
    // say which record wrote which bytes.
    const anchor = changeAnchorOf(changeTs);
    const anchorMs = anchor.authorMs;
    const inWindow = (ts: string): boolean => {
      if (anchorMs === null) return true;
      const at = Date.parse(ts);
      return !Number.isNaN(at) && Math.abs(at - anchorMs) <= lookbackMs;
    };
    const datedText =
      anchor.committerTs === null || anchor.committerTs === anchor.authorTs
        ? `${anchor.authorTs}`
        : `authored ${anchor.authorTs}, committed ${anchor.committerTs}`;
    const boundText =
      anchorMs === null
        ? `no usable commit timestamp for this path (${anchor.authorTs === null ? "git named none" : `git named ${JSON.stringify(datedText)}, which does not parse`}), so NO recency bound was applied and this evidence rests on the path match alone`
        : `within ${Math.round(lookbackMs / 86_400_000)}d of the commit that changed it (${datedText})`;

    // EVERY qualifying grant is collected and the best one is reported, rather
    // than the first one found. The first-match version passed commit 41d2c9f
    // on a `cp SPEC.md <dir>/` granted four days earlier while the grant that
    // actually authorized it sat 95 seconds before the commit: a true verdict
    // resting on a misleading reason, which is the kind of pass that survives
    // review and then misleads whoever reads the log after an incident. Order:
    // the stronger evidence kind first, then the grant nearest the change.
    const unresolved: string[] = [];
    const stale: EventRecord[] = [];
    const candidates: EvidenceCandidate[] = [];
    for (const grant of grants) {
      const hash = payloadOf(grant)["payload_hash"];
      if (typeof hash !== "string") continue;
      const material = input.payloadFor(hash);
      if (material === null) {
        unresolved.push(hash);
        continue;
      }
      const found = evidenceFor(material, path, input.policyProtectedPaths);
      if (found === null) continue;
      if (!inWindow(grant.ts)) {
        stale.push(grant);
        continue;
      }
      candidates.push({ record: grant, match: found, source: "grant", material, payloadHash: hash });
    }
    for (const start of records) {
      const found = policyAuthorizedEvidence(
        records,
        start,
        path,
        input.policyProtectedPaths,
        input.payloadFor,
        anchor,
        lookbackMs,
      );
      const hash = payloadOf(start)["payload_hash"];
      if (found !== null && typeof hash === "string") {
        const material = input.payloadFor(hash);
        if (material !== null) {
          candidates.push({ record: start, match: found, source: "policy", material, payloadHash: hash });
        }
      }
    }
    const evidenceNoun = candidates.every((candidate) => candidate.source === "grant")
      ? `grant${candidates.length === 1 ? "" : "s"}`
      : `evidence record${candidates.length === 1 ? "" : "s"}`;

    /** Distance from the change commit, or 0 when there is no anchor to measure from. */
    const distance = (grant: EventRecord): number => {
      if (anchorMs === null) return 0;
      const at = Date.parse(grant.ts);
      return Number.isNaN(at) ? Number.POSITIVE_INFINITY : Math.abs(at - anchorMs);
    };
    const rank = (kind: EvidenceKind): number =>
      kind === "granted-file" ? 0 : kind === "policy-authorized-file" ? 1 : 2;
    candidates.sort(
      (left, right) =>
        rank(left.match.kind) - rank(right.match.kind) ||
        distance(left.record) - distance(right.record),
    );

    // The change this pull request makes to the path. Read before any coverage
    // is attempted, and a failure to read it is a failure: a change the guard
    // cannot see is not a change it has checked (APRV-202).
    const blobs = input.blobsFor(path);
    if (blobs === null) {
      findings.push({
        path,
        ok: false,
        code: "change-unreadable",
        detail: `${path} is a protected path and changed between ${input.window.base} and ${input.window.head}, and its bytes could not be read at both commits (git could not show the blob, or it is binary), so no evidence could be checked against the change. ${candidates.length} ${evidenceNoun} name this path in the window, and naming is not coverage. ${ORDERING_RULE}.`,
      });
      continue;
    }
    const hunks = hunksOf(blobs);
    const baseText = blobs.base ?? "";
    const headText = blobs.head ?? "";

    // Which of those grants covers which lines. A pull request may carry
    // several approved edits to one file, so coverage accumulates and the
    // finding names every contributor.
    const contributors: {
      record: EventRecord;
      kind: EvidenceKind;
      why: string;
      whole: boolean;
      source: "grant" | "policy";
    }[] = [];
    const rejected: string[] = [];
    const addedCover = new Set<string>();
    const removedCover = new Set<string>();
    let whole = false;
    for (const candidate of candidates) {
      const { record, match, source } = candidate;
      // An execution start says an exact file action was authorized, not that a
      // mode-only or whitespace-only change happened. Legacy human grants retain
      // their narrow no-substantive-hunk behavior; policy starts do not gain it.
      if (hunks.identical && source === "policy") continue;
      const at =
        source === "grant"
          ? `the grant at seq ${record.seq}`
          : `the policy-authorized execution at seq ${record.seq}`;
      if (match.command) {
        if (!commandTargetsPath(match.target ?? "", match.cwd, path)) {
          rejected.push(
            `${at} writes ${JSON.stringify(match.target ?? "")} from ${JSON.stringify(match.cwd ?? "(no cwd recorded)")}, which is not this checkout's ${path}: a granted write to a copy of the file elsewhere (a dry run into a scratch directory, another worktree) authorizes nothing here`,
          );
          continue;
        }
        const run = attributeRun(record, runs, anchor, attributionMs);
        if (!run.ok) {
          rejected.push(run.why);
          continue;
        }
        // A command payload describes no bytes, so attribution is all or
        // nothing: the run that wrote this file wrote whatever is in it.
        whole = true;
        contributors.push({ record, kind: match.kind, why: `${match.detail}, and ${run.detail}`, whole: true, source });
        continue;
      }
      if (match.after === null && match.before === null) {
        rejected.push(`${at} names this path and binds no bytes (${match.detail}), so it covers nothing`);
        continue;
      }
      const after = match.after?.[0] ?? "";
      const before = match.before?.[0] ?? "";
      let contributed: string | null = null;
      let wholeHere = false;
      if (match.whole) {
        if (after === headText) {
          whole = true;
          wholeHere = true;
          contributed = `${match.detail}, and those bytes ARE the blob at head`;
        } else if (after.length > 0 && headText.includes(after)) {
          for (const line of materialLines([after])) addedCover.add(line);
          contributed = `${match.detail}, and those bytes occur in the blob at head`;
        } else {
          rejected.push(
            `${at} binds a whole-file write whose bytes are neither equal to nor contained in the blob at head, so what landed is not what was approved`,
          );
        }
      } else {
        const parts: string[] = [];
        if (after.length > 0) {
          if (headText.includes(after)) {
            for (const line of materialLines([after])) addedCover.add(line);
            parts.push("its after-state occurs verbatim in the blob at head");
          } else {
            rejected.push(
              `${at} binds an after-state that does not occur in the blob at head, so the edit it approved is not the edit that landed`,
            );
          }
        }
        if (before.length > 0) {
          if (baseText.includes(before)) {
            for (const line of materialLines([before])) removedCover.add(line);
            parts.push("its before-state occurs in the blob at base");
          } else {
            rejected.push(
              `${at} binds a before-state that does not occur in the blob at base`,
            );
          }
        }
        if (parts.length > 0) contributed = `${match.detail}, and ${parts.join(" and ")}`;
      }
      if (contributed !== null) {
        contributors.push({ record, kind: match.kind, why: contributed, whole: wholeHere, source });
      }
    }

    // One fragment inside one line, credited by bytes alone (APRV-340).
    //
    // The hook binds exactly what the Edit tool replaced, so an edit that
    // rewrites part of a long paragraph binds a fragment and whole-line set
    // membership cannot credit either line. That used to leave only the global
    // replay, which on a 200 KB file with forty naming candidates refuses on
    // its byte limit before it can reach a proof (PR #393, the fragment inside
    // SPEC.md line 139). A uniquely-anchored fragment needs no search: applying
    // it to base can only produce base with that ONE line rewritten, so if the
    // line it rewrites is a line this change removes and the line it produces
    // is a line this change adds, the bytes have proved both lines at the cost
    // of one scan. Every eligibility condition is the global replay's own — the
    // material rehashed, the Edit shape naming this path, and the same start
    // resolution, which for a grant is the registration, the request, the
    // class, the spend and the timing. A line-local step substitutes for none
    // of them; it only spends less to ask the same question.
    //
    // Bytes that did not decode are not bytes anyone can prove anything about,
    // so a blob carrying U+FFFD is refused here exactly as the replay refuses
    // it: byte equality against a lossy decoding says nothing.
    if (
      !whole &&
      !hunks.identical &&
      !baseText.includes("\uFFFD") &&
      !headText.includes("\uFFFD")
    ) {
      const baseLines = linesOf(baseText);
      const addsLine = new Set(hunks.added);
      const removesLine = new Set(hunks.removed);
      for (const candidate of candidates) {
        const edit = exactReplayEdit(candidate.material, path);
        if (edit === null) continue;
        try {
          if (payloadHash(candidate.material) !== candidate.payloadHash) continue;
        } catch {
          continue;
        }
        const start = candidate.source === "policy"
          ? candidate.record
          : startForReplayGrant(
              candidate,
              records,
              anchor,
              lookbackMs,
              path,
              input.policyProtectedPaths,
            );
        if (start === null) continue;
        const local = lineLocalReplacement(baseLines, edit);
        if (local === null) continue;
        if (!removesLine.has(local.removed) || !addsLine.has(local.added)) continue;
        addedCover.add(local.added);
        removedCover.add(local.removed);
        const why = `replacing that fragment in the one line of the blob at base that carries it yields a line this change adds, and that base line is one this change removes (line-local replay at execution.started seq ${start.seq})`;
        const already = contributors.find((one) => one.record.seq === candidate.record.seq);
        if (already === undefined) {
          contributors.push({
            record: candidate.record,
            kind: candidate.match.kind,
            why: `${candidate.match.detail}, and ${why}`,
            whole: false,
            source: candidate.source,
          });
          continue;
        }
        already.why = `${already.why}, and ${why}`;
      }
    }

    // Exact Edit payloads may bind fragments within a line, including several
    // independent fragments of the same long line. Whole-line set membership
    // cannot express that safely. Replay is the bounded fallback: genuine
    // starts, execution order, unique anchors, and final byte equality.
    const needsReplay =
      !whole &&
      !hunks.identical &&
      (
        hunks.reordered ||
        hunks.added.some((line) => !addedCover.has(line)) ||
        hunks.removed.some((line) => !removedCover.has(line))
      );
    const replay = needsReplay
      ? exactEditReplay(
          candidates,
          records,
          blobs.base,
          blobs.head,
          anchor,
          lookbackMs,
          path,
          input.policyProtectedPaths,
        )
      : { steps: null, bound: null };
    if (replay.bound !== null) {
      rejected.unshift(
        `exact BASE-to-HEAD replay refused after reaching its ${replay.bound.replace("-", " ")}`,
      );
    }
    if (replay.steps !== null) {
      whole = true;
      contributors.splice(
        0,
        contributors.length,
        ...replay.steps.map((step) => ({
          record: step.candidate.record,
          kind: step.candidate.match.kind,
          why: `${step.candidate.match.detail}, applied at execution.started seq ${step.start.seq} in an exact BASE-to-HEAD replay`,
          whole: true,
          source: step.candidate.source,
        })),
      );
    }

    // What the bytes alone cover, before any whole-file attribution. If this is
    // non-empty the change RESTS on the attribution, and the finding has to
    // lead with the grant carrying it rather than with a file grant that
    // covered a line or two: a true verdict resting on a misleading reason is
    // the failure APRV-151 fixed once already.
    const byBytesAdded = hunks.added.filter((line) => !addedCover.has(line));
    const byBytesRemoved = hunks.removed.filter((line) => !removedCover.has(line));
    const restsOnAttribution =
      whole && (byBytesAdded.length > 0 || byBytesRemoved.length > 0 || hunks.reordered);
    const uncoveredAdded = whole ? [] : byBytesAdded;
    const uncoveredRemoved = whole ? [] : byBytesRemoved;
    const uncovered = [
      ...uncoveredAdded.map((line) => `+${line}`),
      ...uncoveredRemoved.map((line) => `-${line}`),
    ];
    if (hunks.reordered && !whole) {
      uncovered.push("~ the same lines in a different order (a reordering no granted material describes)");
    }

    // The headline. Ordinarily it is the strongest and nearest grant that
    // actually covered something. The one exception is a change with no
    // substantive line difference at all (whitespace, a mode bit): there is no
    // hunk to cover, so the pre-APRV-202 rule stands for it and a naming grant
    // inside the window is the evidence. That is the only surviving path-level
    // pass, and it is narrow by construction: a change that alters no line.
    const lead = restsOnAttribution
      ? (contributors.find((one) => one.whole) ?? contributors[0])
      : contributors[0];
    const quiet = hunks.identical
      ? candidates.find((candidate) => candidate.source === "grant")
      : undefined;
    const passing: { record: EventRecord; kind: EvidenceKind; why: string } | undefined =
      lead !== undefined
        ? { record: lead.record, kind: lead.kind, why: lead.why }
        : quiet !== undefined
          ? {
              record: quiet.record,
              kind: quiet.match.kind,
              why: `${quiet.match.detail}, and this change alters no substantive line (whitespace, mode or metadata only), so there is no hunk to cover`,
            }
          : undefined;
    if (passing !== undefined && uncovered.length === 0) {
      const record = passing.record;
      const kind = passing.kind;
      const why = passing.why;
      findings.push({
        path,
        ok: true,
        evidence: kind,
        seq: record.seq,
        ts: record.ts,
        actor: record.actor,
        coveredBy: contributors.map((one) => one.record.seq),
        detail: replay.steps !== null
          ? `${path}'s full change was reconstructed byte-for-byte from ${contributors.length} replayed authorization record${contributors.length === 1 ? "" : "s"} in execution order, ${boundText}. Evidence records in that order: seq ${contributors.map((one) => one.record.seq).join(", ")}. The first record, ${record.actor} at seq ${record.seq} (${record.ts}), leads the finding: ${why}.`
          : `${path} was ${kind === "policy-authorized-file" ? "authorized by policy for execution" : "granted"} by ${record.actor} at seq ${record.seq} (${record.ts}), ${boundText}: ${why}. ${
              hunks.identical
                ? "there are no substantive hunks to cover"
                : whole
                  ? "the whole change is attributed to that authorization record"
                  : `${hunks.added.length} added and ${hunks.removed.length} removed line(s) all trace to authorized material`
            }${
              contributors.length > 1
                ? ` (assembled from ${contributors.length} ${contributors.every((one) => one.source === "grant") ? "grants" : "evidence records"}: seq ${contributors.map((one) => one.record.seq).join(", ")}; the strongest and nearest leads)`
                : ""
            }`,
      });
      continue;
    }

    // The LAST thing tried for this path, and deliberately last: a human's
    // whole-file sign-off (APRV-338).
    //
    // Everything above is hunk evidence, and everything above has now failed
    // to cover this change. Only here does the guard ask the weaker question —
    // did a human read this file at exactly these bytes and say so — and the
    // finding says in words that this is what it rests on, so a reader can
    // never mistake it for a grant. Running it here rather than beside the
    // organ verdict is what keeps that true: consulted first, a sign-off would
    // have silently answered for every change a grant already covered, and the
    // reasons this guard prints are half its value.
    const signOffDigest = signOffEligible(path, input.policyProtectedPaths)
      ? (input.pathSha256AtHead?.(path) ?? null)
      : null;
    if (signOffDigest !== null) {
      const signed = signOffs.get(organKey(path, signOffDigest));
      if (signed !== undefined) {
        findings.push({
          path,
          ok: true,
          evidence: "attested",
          seq: signed.seq,
          ts: signed.ts,
          actor: signed.actor,
          detail: `${path} at ${input.window.head} hashes to ${signOffDigest}, which ${signed.actor} signed off FOR THAT PATH at seq ${signed.seq}. This is WHOLE-FILE evidence and weaker than a grant: it says a human read this file at these exact bytes, not that they saw this hunk. It was read only because no grant covers this change — ${candidates.length} ${evidenceNoun} name this path ${boundText}${contributors.length > 0 ? `, and ${contributors.length} of them covered part of it (seq ${contributors.map((one) => one.record.seq).join(", ")})` : ""}`,
        });
        continue;
      }
    }

    // Naming grants exist and the change is not made of them: the repeat-edit
    // shape. Its own code, because the reader's next move differs from
    // `no-evidence` — take THIS change to the gate, rather than hunt for a
    // record that was never written.
    if (candidates.length > 0) {
      const sample = uncovered.slice(0, 5).map((line) => oneLine(line));
      findings.push({
        path,
        ok: false,
        code: "uncovered-hunk",
        uncovered: sample,
        detail: `${path} is a protected path and ${uncovered.length} line(s) of this change trace to no authorized material. ${candidates.length} ${evidenceNoun} name this path ${boundText}, and naming is not coverage: evidence authorizes only the bytes it binds, and a later edit to the same file is a different decision. ${
          contributors.length > 0
            ? `${contributors.length} evidence record${contributors.length === 1 ? "" : "s"} covered part of it (seq ${contributors.map((one) => one.record.seq).join(", ")}); `
            : ""
        }${
          rejected.length > 0
            ? `${rejected.slice(0, 6).join("; ")}${rejected.length > 6 ? `; … and ${rejected.length - 6} other naming grants set aside for the same kinds of reason` : ""}. `
            : ""
        }uncovered: ${sample.map((line) => JSON.stringify(line)).join(", ")}${uncovered.length > sample.length ? `, … ${uncovered.length - sample.length} more` : ""}. ${windowText(input.window)}. ${ORDERING_RULE}.${signOffRepair(path, signOffDigest)}`,
      });
      continue;
    }

    const diagnosis: string[] = [
      `${grants.length} grant${grants.length === 1 ? "" : "s"} of class ${GRANTING_CLASSES.join("/")} in this window, none naming this path`,
    ];
    if (stale.length > 0) {
      const oldest = stale[0] as EventRecord;
      diagnosis.push(
        `${stale.length} grant${stale.length === 1 ? "" : "s"} DO name this path but sit outside the recency bound (${boundText}); the oldest is seq ${oldest.seq} at ${oldest.ts}, and a grant that old authorized some earlier edit, not this one`,
      );
    }
    if (unresolved.length > 0) {
      diagnosis.push(
        `${unresolved.length} grant payload${unresolved.length === 1 ? "" : "s"} could not be resolved from the committed payload store (${unresolved.slice(0, 3).join(", ")}${unresolved.length > 3 ? ", …" : ""}), and a grant whose bytes cannot be read is not evidence for any path`,
      );
    }
    if (namesPolicyFile(path, input.policyPath) && input.policySha256AtHead !== null) {
      diagnosis.push(
        `no policy.updated record attests the bytes this pull request would install (${input.policySha256AtHead}); an amendment lands through \`approval policy amend --commit\`, whose attestation record is the evidence`,
      );
    }
    if (signOffDigest !== null) {
      // A protected path that COULD have been signed off and was not. Named
      // second to the grant advice above, not first: taking the edit to the
      // gate binds the hunk, and a sign-off stands for the whole file
      // (APRV-338).
      diagnosis.push(
        `no gate.path.signed_off record signs off ${path} at ${signOffDigest}, and a digest signed for some OTHER path is not evidence for this one`,
      );
    }
    if (isGateOrganPath(path)) {
      // The one failure in this guard whose repair is NOT "take the change to
      // the gate": there is no gate for it. `policy.core` is human-only, the
      // gate mints nothing for a human-only class, so a grant for this edit
      // cannot be obtained by anybody. Naming the verb is the whole point of
      // the message (APRV-272).
      const digest = input.organSha256AtHead?.(path) ?? null;
      diagnosis.push(
        digest === null
          ? `${path} is one of the gate's organs and no bytes for it could be hashed at ${input.window.head} (this change deletes it, or the caller supplied no digest), so no attestation can match it; a deletion is not evidenced by a record about bytes that no longer exist`
          : `no gate.organ.attested record attests ${path} at ${digest}, and a digest attested for some OTHER path is not evidence for this one. A gate organ is policy.core, policy.core is human-only, and the gate mints nothing for a human-only class — so no grant for this edit can exist and content attestation is the only evidence there is. The human route, in the PRIMARY checkout: \`approval policy attest --organ ${path} --as human:<id>\`, then a log advance carrying that record`,
      );
    }

    findings.push({
      path,
      ok: false,
      code: "no-evidence",
      detail: `${path} is a protected path (edits classify policy.edit) and changed between ${input.window.base} and ${input.window.head}, and the committed log carries no evidence that a human decided it. ${windowText(input.window)}. ${diagnosis.join("; ")}. ${ORDERING_RULE}.${signOffRepair(path, signOffDigest)}`,
    });
  }

  return {
    ok: findings.every((finding) => finding.ok),
    findings,
    exempt,
    window: input.window,
  };
}

/** The report as the lines CI prints. Pure. */
export function renderGuardReport(report: GuardReport): string {
  const lines: string[] = [];
  lines.push(
    `protected-path guard: ${report.window.base}..${report.window.head}`,
  );
  if (report.exempt.length > 0) {
    lines.push(
      `  exempt (the daemon's own append surface, evidence rather than a protected write): ${report.exempt.join(", ")}`,
    );
  }
  if (report.findings.length === 0) {
    lines.push("  no protected paths changed");
    return `${lines.join("\n")}\n`;
  }
  for (const finding of report.findings) {
    const head = finding.ok ? `  PASS ${finding.path} [${finding.evidence}]` : `  FAIL ${finding.path} [${finding.code}]`;
    lines.push(head);
    lines.push(`       ${finding.detail}`);
  }
  return `${lines.join("\n")}\n`;
}
