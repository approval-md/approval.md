/**
 * `approval hook` — harness adapters that put the gate in front of the commands
 * an agent's harness runs directly (APRV-82 Claude Code, APRV-133 Cursor).
 *
 * The problem it closes. Until this verb, the runtime gated what went through
 * `approval run`. Everything the harness executed on its own — `git push`, `gh
 * pr create`, `npm install`, `curl` — bypassed APPROVAL.md entirely, so the
 * enforcement of those classes was the prose in CLAUDE.md and an agent's
 * willingness to read it. That is exactly the AGENTS.md failure SPEC.md §2
 * critiques, reproduced inside the repository that critiques it.
 *
 * As everywhere else in this CLI, **no logic lives here.** Classification is
 * `core/command-class.ts` (pure, fixture-tested); registration, policy
 * resolution and intake are `core/gate.ts`; the decision is derived from the
 * verified log by `core/state.ts`. This file reads one JSON object from stdin,
 * calls those, and prints one JSON object back.
 *
 * Four choices are load-bearing enough to state plainly.
 *
 * **It exits 0 with a verdict, or 2 with nothing.** Claude Code reads a hook's
 * stdout as a decision only on exit 0; a hook that exits 2 is a *block* with the
 * stderr text as the reason, and any other non-zero code is a non-blocking
 * error. So every classified or decided outcome — allow and deny alike — is an
 * exit 0 with `hookSpecificOutput` on stdout, and the only exit 2 is a
 * misconfigured hook (an unknown flag, a bad identity), where blocking is the
 * correct failure mode. No new exit code is added to the frozen table.
 *
 * **Never `ask`.** The permission decision vocabulary includes `ask`, which
 * hands the question to the harness's own prompt. Using it would answer an
 * approval question outside the log: no request, no record, no audit trail, and
 * a human deciding in a UI the policy never named. The hook allows or denies,
 * and every deny carries a machine-readable code.
 *
 * **Fail closed on every axis.** An unreadable policy, an unreachable log, a
 * command the classifier cannot read, a wait that times out: all deny. A hook
 * that fell back to allow when it could not reach the gate would be worst
 * precisely when it mattered. Since APRV-139 that includes an unattested
 * policy: a verdict nobody is asked about is checked against the verified log
 * first, exactly as `core/execute.ts` checks one (see `unattendedGuard`).
 *
 * **The harness executes, not the runtime.** The hook decides *before* the tool
 * runs and never spawns anything, so it never writes an `execution.completed`
 * or `execution.failed`: the runtime does not run the command and never learns
 * how it went. It does write one `execution.started`, and only where a verdict
 * of `allow` rests on a human's grant — that record is the *consumption* of the
 * grant (APRV-117), which a harness request needs because it mints no token
 * that could be spent instead. `core/gate.ts`'s `consumeHarnessGrant` is where
 * that lives and why. What the log records is otherwise the approval lifecycle:
 * `task.registered`, `approval.requested`, and the human's decision.
 *
 * **A decision outlives the invocation that asked for it (APRV-117).** Requests
 * are matched by the payload hash of `{command, cwd}`, so the answer to "may I
 * run these bytes, here" belongs to the bytes rather than to one tool-use id.
 * A retry while the question is pending adopts it instead of asking twice; a
 * retry after a grant lands proceeds on it, once, inside the TTL. That is why
 * the wait no longer ends in an immediate withdrawal: a late tap authorizes
 * something. It ends in one once the RETRY GRACE has run out (APRV-287): past
 * that window nothing is coming back to adopt the question, and a request left
 * standing is one more dead message a restarted listener re-delivers.
 *
 * **An allow follows its record, and says which window it sits in (APRV-200).**
 * The harness executes and never sees this process's return value, so what
 * authorizes the tool call is the record and not the verdict. Every allow that
 * rests on a grant therefore spends it, RE-READS the verified log to establish
 * that the `execution.started` is in the chain, and only then prints — a
 * `hook-grant-unverified` deny where it cannot. The record itself carries
 * `grant_origin`: `direct` where the tool call that spent the grant is the tool
 * call that asked for it, `carried` where a later one spent it under the
 * carryover above. Only `direct` states an ordering this runtime observed;
 * `carried` is the window in which a grant can be a ratification of a write the
 * harness already applied, and naming it is what makes that visible to an
 * auditor holding the log alone. See `docs/claude-code-hook.md`.
 */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeSync,
  type Dirent,
  type Stats,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve as resolvePathSegments,
  sep,
} from "node:path";

import { attestationRefusal, checkAttestation, checkAttestationOfBytes } from "../core/attest.js";
import { childEnvironment } from "../core/child-env.js";
import { runUnderDeadline } from "../core/deadline.js";
import {
  braceCandidates,
  braceExpansions,
  copyArgvUnknown,
  classifyCommandInThisReading,
  classifyCommandInThisReadingWithMainRules,
  collapseBracedVariables,
  commandSegmentShapes,
  copyTargetDirectories,
  fetchOutputs,
  FIND_WRITE_PRIMARIES,
  gitWriteTargets,
  guardedNameCandidates,
  guardedNameFilePaths,
  guardedNameFilePieces,
  lineCarriesGuardedName,
  ownWriteTargets,
  pieceNames,
  PIECE_NAME_LETTERS,
  readWriteTargets,
  commandSegmentWords,
  CODE_EXECUTING_RULES,
  CONTRIBUTOR_SUFFIX,
  credentialReadWords,
  eachDollarQuoteReading,
  GATE_SELF_CLASS,
  gitVerbIndex,
  isCredentialPath,
  mayNameGitDirectory,
  NO_RULE_CLASS,
  NODE_SKILL_SCRIPT_RULE,
  protectedPathClass,
  processEnvironment,
  protectedPathClassReadings,
  protectedPathClasses,
  sedEditsInPlace,
  sedFileOperands,
  SKILL_SCRIPT_RULE,
  SUBSTITUTION_SENTINEL,
  unionNameReadings,
  type ClassifiedSegment,
  type CommandClassification,
  type CommandSegmentShape,
  type ProtectedPathEntry,
} from "../core/command-class.js";
import {
  consumeHarnessGrant,
  findHarnessCarry,
  finishHarnessExecution,
  isProposalTask,
  register,
  request,
  startHarnessExecution,
  withdraw,
  type GateOptions,
} from "../core/gate.js";
import {
  openGateWindow,
  recordGateBypass,
  type OpenWindow,
} from "../core/gate-window.js";
import {
  harnessProvenance,
  isHarnessKind,
  type HarnessKind,
  type HarnessProvenance,
} from "../core/harness-version.js";
import {
  abandonedAfterMs,
  HARNESS_CAP_MARGIN_MS,
  harnessCapFitsMargin,
  harnessCappedTtlMs,
  HOOK_DEFAULT_WAIT,
  HOOK_RETRY_GRACE_MS,
} from "../core/harness-wait.js";
import {
  harnessLoopFloor,
  isLoopEscalated,
  isSideEffectingClass,
  loopClearance,
  UNKNOWN_SESSION,
  type HarnessLoopState,
} from "../core/loop.js";
import { drawSocketPathFor, drawSocketUsable } from "../core/live-draw.js";
import type { HeadRetryable } from "../core/head-retry.js";
import {
  appendLockHeld,
  DEFAULT_LOCK_RETRY_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  type AppendOptions,
  type EventRecord,
} from "../core/log.js";
import { settleTerminationGuards } from "../core/log-lock.js";
import { ANY_NAME, type GlobPattern, globPattern as compiledGlobPattern, zshOptionReading } from "../core/glob-match.js";
import { eachNameReading, foldFileName, foldNameExact, foldNameLower, inEachEqualTurn, inEveryReading, withLocalReadingsSettled } from "../core/name-fold.js";
import { payloadHash } from "../core/payload.js";
import { classifyApplyPatch, parseApplyPatch } from "../core/apply-patch.js";
import { PATCH_NAMES_MAX, patchTextPaths } from "../core/patch-paths.js";
import { AGENT_STORES, agentStoreClasses, type AgentStoreClass, type KnownStores } from "../core/agent-stores.js";
import {
  closedExecCodeGate,
  EXEC_CODE_CUSTODY_KEY,
  EXEC_CODE_EXECUTE_KEY,
  execCodeGate,
  type ExecCodeGate,
} from "../core/exec-code.js";
import {
  loadPolicy,
  loadPolicyText,
  parseDuration,
  POLICY_FILENAMES,
  type Policy,
  type PolicyLoadResult,
} from "../core/policy-load.js";
import {
  isRecordableToolName,
  toolMapVerdict,
  UNMAPPED_TOOL_CLASS,
  type ToolMapVerdict,
} from "../core/tool-map.js";
import {
  READ_OUT_OF_SCOPE_CLASS,
  effectiveReadRoots,
  isInReadScope,
  readTargetsOf,
  renderReadRoots,
} from "../core/read-scope.js";
import {
  DECISION_B_UNREADABLE_CLASS,
  DECISION_D_OVERWRITE_IS_GUARDED,
  DECISION_E_WINDOW,
  effectiveWriteRoots,
  TREE_AT_A_CHECKOUT_IS_GUARDED,
  guardedEntryBelow,
  guardedEntryOf,
  GUARDED_ABSOLUTE_ENTRIES,
  HOOK_SCRIPT_ENTRY,
  isInWriteScope,
  WRITE_GUARDED_CLASS,
  WRITE_OUT_OF_SCOPE_CLASS,
  writeScopeOptedIn,
} from "../core/write-scope.js";
import {
  harnessLaunchNeedsRule,
  harnessLaunchUnruledRefusal,
  humanOnlyRefusal,
  resolve as resolvePolicy,
  type Resolution,
} from "../core/policy-match.js";
import {
  payloadOf,
  readVerifiedRecords,
  requestExpiresAt,
  requestState,
  useVerifiedSnapshots,
  type ReadRecordsResult,
  type WithdrawReason,
} from "../core/state.js";
import { boolFlag, parseFlags, stringFlag, type FlagKind } from "./args.js";
import { EXIT_OK, EXIT_USAGE } from "./exit-codes.js";
import { primaryRoot as resolvePrimaryRoot } from "./git-scope.js";
import { expandOnDisk, listDirectory, readPathEntry, refineGitDirWrites, unspellable, type GitDirLanding, type PathEntry } from "./git-dir-writes.js";
import { refinePushRepo } from "./push-repo.js";
import { lineChanges, searchArgv, type SearchArgv } from "./search-argv.js";
import { jsonStringLeaves, readJsonDocument } from "./settings-json.js";
import { HOOK_GROK_HELP, HOOK_HELP, HOOK_HERMES_HELP, HOOK_MUSE_HELP } from "./help.js";
import type { Streams } from "./main.js";
import { DEFAULT_LOG_PATH } from "./paths.js";
import { refusal as renderRefusal, style, table, type Style } from "./style.js";
import { usageErrorText } from "./usage.js";
import {
  checkCodexHookInput,
  codexArgvDisagrees,
  codexBinding,
  CODEX_POST_TOOL_EVENT,
  readCodexReportedOutcome,
} from "./hook-codex.js";
import { bindExecCodeCommand, bindExecuteCode, describeProgram } from "./hook-exec-code.js";
import { handOffRefusal, newRefusalNote, type RefusalNote } from "./refusal-handoff.js";
import type { CallKind } from "../core/refusal-record.js";
import { globDiskFor, GlobListingDeadline, listGlobWriteDirsFor, type GlobListing } from "./glob-listing.js";

/** Identity accepted for the proposing side: a person or an agent. */
const PRINCIPAL_ACTOR = /^(human|agent):.+/u;

/**
 * Default wait, chosen to sit inside Claude Code's own 60s hook default.
 *
 * Spelled in `core/harness-wait.ts` since APRV-287, where the Telegram
 * listener reads the same duration to decide which pending requests nobody is
 * waiting on any more.
 */
const DEFAULT_TIMEOUT = HOOK_DEFAULT_WAIT;

/** Poll interval for the decision wait. */
const DEFAULT_INTERVAL_MS = 1_000;

/**
 * How many CONSECUTIVE torn-tail reads the decision wait reads past before it
 * treats the log as unreadable (APRV-427 review).
 *
 * The poll reads the log while other writers append to it: the daemon beside
 * a CLI hook, and every other hook call beside one run by `approval serve`. An
 * append is one write on an O_APPEND handle, but a reader on a filesystem that
 * grows a file a page at a time can see the front of a line before its end, and
 * the verified read calls that a torn tail. It is a moment in someone else's
 * write, and the next tick reads the whole line. Treating it as terminal
 * withdrew a live question and denied `hook-io` because a DIFFERENT call was
 * mid-append. So a torn read is read again next tick, like a view that lags;
 * only a tail that stays torn for this many ticks in a row (a crashed write,
 * which nobody is going to finish) takes the old withdraw-and-deny path.
 */
export const TORN_TAIL_RETRIES = 5;

/**
 * How much of the command line goes in the (claimed) summary field.
 *
 * A HEADLINE, and only that (APRV-124). What the approver is bound to is the
 * payload, which carries the whole command (or the whole change) and is never
 * shortened; this is the one-line label above it. Exported because the tests
 * pin the distinction.
 */
export const SUMMARY_LIMIT = 160;

/**
 * The closed set of hook denial codes, frozen in the sense
 * `GATE_REFUSAL_CODES` is: the reason string a human reads and an agent
 * branches on starts with one of these.
 *
 * `hook-gate-refused` is a family: the emitted code is
 * `hook-gate-refused:<gate refusal code>`, so the gate's own frozen vocabulary
 * reaches the caller unflattened.
 */
export const HOOK_DENY_CODES = [
  /** No rule covers some segment of the command line. */
  "hook-unclassified",
  /**
   * Some class of the command resolves to `human-only` (APRV-185, amended
   * SPEC.md §5.2): the policy reserves it to human hands, so the command is
   * denied outright and no gate lifecycle is opened for it.
   *
   * This union's spelling of the gate's `class-human-only`, which the detail
   * names in full. It wears the `hook-` prefix every other member wears rather
   * than borrowing the gate's bare code, because a caller branching on this
   * vocabulary branches on one shape; `hook-gate-refused:<c>` is the form
   * reserved for a code the gate itself produced, and the gate is not asked
   * here.
   *
   * Distinct from `hook-unclassified`, and the repairs are opposites. That one
   * says the policy has nothing to say about this command, so the fix is to
   * declare a class for it. This one says the policy has spoken as clearly as
   * it can, and the fix is for a person to run the command themselves. Distinct
   * from `hook-rejected` for the reason the gate's code is distinct from a
   * rejection: nobody decided anything, so there is nothing to ask again.
   */
  "hook-class-human-only",
  /**
   * A `harness.launch.*` class that no rule of this policy names (APRV-354).
   *
   * SPEC.md §7 says the family is never inferred autonomous; this is the
   * stronger reading the family needs, which is that it is never inferred at
   * all. A launch resolves only under a rule an operator wrote, and a policy
   * that names neither `harness.launch.*` nor the specific member refuses.
   *
   * It exists because of the window the softer reading opens. Before the family
   * existed, `codex …` and `muse …` were `hook-unclassified`: refused outright.
   * Letting the new class fall to `defaults.autonomy` would have made every
   * harness launch grantable by one approval in every project whose defaults
   * are manual, the moment they upgraded — a capability arriving by upgrade
   * rather than by decision. What that approval would cover is a whole second
   * agent whose own actions this gate never sees.
   *
   * Distinct from `hook-unclassified`, which says the CLASSIFIER has nothing to
   * say about the command; here the classifier was clear and the POLICY is
   * silent. Distinct from `hook-class-human-only`, which is a policy that has
   * spoken and reserved the class: the repair there is for a person to run the
   * command, and the repair here is to write a line.
   */
  "hook-harness-launch-unruled",
  /** A construct whose effect cannot be read off the text (`bash -c`, `eval`). */
  "hook-opaque",
  /** The command line could not be tokenized at all. */
  "hook-unparseable",
  /** A human rejected the request. */
  "hook-rejected",
  /** A previously granted request was withdrawn. */
  "hook-revoked",
  /** The request's TTL lapsed before a decision. */
  "hook-expired",
  /**
   * The request was withdrawn before a decision landed (APRV-106). Since
   * APRV-117 the timeout no longer produces this: what does is a session that
   * ended mid-wait (signal or failure) and an operator's `approval withdraw`.
   * Terminal, and not a refusal by anyone.
   */
  "hook-withdrawn",
  /**
   * The wait elapsed with the request still undecided. The request stays open
   * for the RETRY GRACE (APRV-117, bounded by APRV-287): a decision inside that
   * window authorizes a retry of the identical command in the identical
   * directory, once. Past the grace the hook withdraws it (reason `timeout`),
   * because a question nothing will adopt is a message on a phone that decides
   * nothing.
   *
   * **Who withdraws, stated because the deny text used to imply a scheduler
   * that does not exist (APRV-410).** This process is over when it denies, so
   * the withdrawal is made by the NEXT gated tool call this actor makes, from
   * the sweep at the top of every gated invocation. It cannot be anyone else: a
   * withdrawal is the requester's own (APRV-106 rule 1, `not-requester`), the
   * gate refuses a `system:` withdrawal outright, and the event schema binds
   * the one `system:` withdrawal that exists to `policy-drift` and to nothing
   * else (APRV-235). So a session that denies here and then makes no further
   * gated call leaves the question pending until the TTL, and a decision on it
   * lands as an ordinary grant. What stops that grant authorizing anything is
   * the other half of APRV-410: a retry past the grace does not carry it
   * (`findHarnessCarry`), so it asks again.
   */
  "hook-timeout",
  /**
   * The harness ceiling this hook was told it runs under leaves no window a
   * human could answer in (APRV-423).
   *
   * `--harness-cap` (or the harness's own documented maximum) at or below
   * `HARNESS_CAP_MARGIN_MS` means the question would lapse at the instant it
   * was asked: the request must end a margin before the harness kills the
   * process that opened it, and there is no room left for the asking. Nothing
   * is registered, nothing is requested and nobody's phone lights up. The
   * repair is a configuration change — raise the harness entry's timeout, or
   * state the real one — and it is a refusal rather than a silent widening
   * because a hook that quietly ignored its own ceiling would be back to
   * recording grants on calls nobody holds.
   */
  "hook-harness-cap-too-short",
  /**
   * Describing the tool call (classifying it, landing its paths on the disk)
   * outlasted this hook's own deadline ({@link DESCRIBE_DEADLINE_MS}).
   *
   * A hook the harness kills at its timeout is a tool call that proceeds, so
   * a call this hook cannot describe in time is refused while the hook can
   * still say so. Nothing is registered and nothing is requested. The repair
   * is the caller's: a shorter command, or the same work in several calls.
   */
  "hook-deadline",
  /** The gate refused intake; the gate's own code follows a colon. */
  "hook-gate-refused",
  /**
   * The grant was spent and the VERIFIED log does not show it (APRV-200).
   *
   * Distinct from `hook-gate-refused:append-failed`, which says the write was
   * refused and nothing landed. This one says the write reported success and the
   * chain cannot be seen to carry it, which is a different fact with a different
   * repair: nothing here is retried, the log is checked (`approval log verify`).
   *
   * On this surface the record IS the authorization — the harness executes and
   * never sees the gate's return value — so a verdict is not printed until the
   * verified chain carries the execution the harness is about to perform. The
   * grant is spent by the time this fires, which is the fail-closed direction:
   * one more prompt on the retry, and nothing authorized meanwhile.
   */
  "hook-grant-unverified",
  /**
   * `APPROVAL_HOOK_REQUIRE_SANDBOX=1` is set and this command runs code the
   * runtime did not author, unwrapped (APRV-193).
   *
   * The one deny in this union that names a spelling that would work rather
   * than a decision or a fault: re-run it as `approval sandbox -- <cmd>` and it
   * proceeds, classified exactly as it is now, with no way out to the network.
   *
   * It exists because the hook DECIDES and the harness EXECUTES. A verdict
   * cannot rewrite a command into a wrapper, so the only way for this runtime
   * to insist on the room is to refuse the spelling that does not ask for it.
   * Off by default, and turning it on can only ever refuse more — which is why
   * an environment variable is an acceptable home for it, and why nothing in
   * the other direction is readable from one.
   */
  "hook-sandbox-required",
  /** The policy could not be loaded, so no class can be resolved. */
  "hook-policy-unavailable",
  /**
   * No log exists where the hook was pointed. The hook is a WRITER to an
   * existing log, never an initializer: creating one where it happens to stand
   * (an agent worktree, say) forks a chain off the real log's tail, and git
   * merges do not reconcile hash chains (APRV-101).
   */
  "hook-log-unreachable",
  /**
   * The harness does not tell this hook where the call will run, so no verdict
   * over the visible bytes can bind the action (APRV-311, native evidence in
   * APRV-310 v6/v7).
   *
   * Native Codex 0.152.1 honours a per-call Bash working directory that appears
   * in no field of the event: `tool_input` carries `command` alone, and the
   * event cwd and the hook process cwd both stay at the session root. A
   * decision over `{command, session root}` would therefore authorize different
   * bytes from the `{command, effective directory}` the harness executes, and a
   * relative path in an approved command can name a protected organ in a
   * directory the classifier never saw.
   *
   * Distinct from `hook-io`, which this used to borrow, and the distinction is
   * the repair. `hook-io` says THIS event was malformed and a well-formed one
   * would be answered; this says every event of this shape is refused on this
   * harness version, and the fix is a harness contract that exposes the
   * effective execution directory, not a retry, a policy edit, or an open
   * window. Nothing appends on this path and no gate lifecycle opens.
   */
  "hook-unsupported-execution-context",
  /**
   * The session names a Contributor-tier model, so every tool call is refused
   * (APRV-350).
   *
   * Meta sells a Contributor variant of the Muse Spark family that "trades a
   * lower price for permission to train on your prompts and completions". A
   * session on one discloses every byte it reads, so the refusal is above the
   * policy: no class resolution and no grant widens it, and an absent or
   * unrecognised `model` is refused for the same reason an unparseable event is.
   *
   * Distinct from `hook-class-human-only`, which says a HUMAN must do this
   * action; this says nothing may do it in this session, and the repair is to
   * change the model in Muse's picker rather than to ask anybody. Distinct from
   * `hook-io` because the event was perfectly well formed.
   *
   * What it cannot do is stated wherever it is documented: it stops tool calls,
   * and it cannot recall a prompt the model has already been sent.
   */
  "hook-muse-contributor-model",
  /**
   * A Hermes Agent `execute_code` call, refused before anything else looks at
   * it (APRV-398).
   *
   * The tool takes a `code` string and runs it in-process. There is no path, no
   * argv and no working directory: nothing the classifier reads exists in the
   * call, so no class can be resolved and no payload can bind what will happen.
   * A verdict over `{code}` would authorize a program this runtime never
   * parsed, which is the same hole `hook-opaque` closes for `bash -c` and the
   * same one `hook-unsupported-execution-context` closes for a command whose
   * directory is invisible. SPEC.md §11.1 says ambiguity resolves to the
   * stricter path, and the strictest honest answer to "may I run this arbitrary
   * program" is no.
   *
   * Distinct from `hook-opaque`, and the distinction is the repair. That one
   * says a command line carried a construct the classifier could not read, and
   * the fix is to write the command differently. This one says the TOOL has no
   * readable surface at all on this harness, so there is no spelling of an
   * `execute_code` call that would be answered differently: the repair is to do
   * the work through the shell tool, where the words are visible and the
   * classifier can price them, or through `approval run` with a granted token.
   *
   * Distinct from `hook-unclassified`, which says the classifier had nothing to
   * say about bytes it could see. Here there are no bytes to see.
   */
  "hook-hermes-execute-code-unbound",
  /**
   * An opaque program (`python3 -c`, `node -e` and kin, an interpreter running a
   * file that is not a skill script, or a Hermes `execute_code` call with
   * `exec.code.execute_code: hooked`) under a policy that NAMES the `exec.code`
   * class but does not declare `exec.code.custody: attested` (APRV-510).
   *
   * Distinct from `hook-opaque`, and the distinction is the repair: that one
   * says rewrite the command, this one says the operator has asked for the
   * class and the one line that opens it is missing. A policy that does not
   * name `exec.code` at all keeps today's refusal byte for byte, so this code
   * is never a surprise to an operator who has not opted in. Nothing appends.
   */
  "hook-exec-code-custody-unattested",
  /**
   * An `exec.code` file program this hook cannot read and hash (APRV-510): it
   * is absent, unreadable by this process (EACCES under co-location), not a
   * regular file, too large, or relative after a `cd` the hook cannot place.
   * A record of an opaque program binds its hash, and a program whose bytes
   * cannot be read is one nothing could bind, so it is refused rather than
   * recorded without one. Nothing appends.
   */
  "hook-exec-code-unreadable",
  /** Malformed hook input, or a log/filesystem fact that stopped the check. */
  "hook-io",
] as const;

export type HookDenyCode = (typeof HOOK_DENY_CODES)[number];

const COMMON_FLAGS: Record<string, FlagKind> = {
  "--help": "boolean",
  "-h": "boolean",
};

const POLICY_FLAGS: Record<string, FlagKind> = {
  "--policy": "string",
  "--dir": "string",
};

function absolute(value: string, cwd: string): string {
  return isAbsolute(value) ? value : resolvePathSegments(cwd, value);
}

function usageError(streams: Streams, message: string): number {
  streams.err(usageErrorText(message, HOOK_HELP));
  return EXIT_USAGE;
}

/**
 * The primary checkout containing `cwd`, or `null` when git cannot say.
 *
 * `git rev-parse --git-common-dir` names the SHARED git directory: in a linked
 * worktree it is the primary checkout's `.git`, in a plain checkout it is this
 * checkout's own (printed as bare `.git` at the top level, absolute from a
 * subdirectory). Either way the primary root is its parent, so a plain checkout
 * resolves to itself.
 *
 * Run exactly as `amend.ts` runs git: `spawnSync`, no shell, and every failure
 * is a value. When git is absent, or `cwd` is not a repository at all, this
 * returns `null` and the caller falls back to `cwd` — today's behaviour, which
 * is what a non-git deployment of the hook has always relied on.
 *
 * APRV-125 gave the resolution two more callers (`log sync` and `log advance`,
 * which refuse outside the primary rather than falling back), so the
 * implementation moved to `cli/git-scope.ts`. This alias keeps the hook reading
 * the same answer they read.
 */
const primaryRoot = resolvePrimaryRoot;

/** Where the hook reads policy from and appends to, resolved together. */
export interface HookScope {
  logPath: string;
  /** The directory `logPath` sits under, named in the unreachable-log detail. */
  root: string;
  options: GateOptions;
}

/**
 * Policy and log, resolved from the same root (APRV-101).
 *
 * Before this, `--dir` scoped only the policy and the log was resolved from the
 * process cwd, so a hook invoked with `--dir <primary>` from an agent worktree
 * read the primary's policy and wrote the worktree's copy of the log: a
 * dead-end chain that forks from the real one. Explicit flags still win
 * (`--policy` for the policy, `--log` for the log); otherwise both follow
 * `--dir`, and with no flags at all both follow the primary checkout.
 */
export function hookScope(flags: Record<string, string | boolean>, cwd: string): HookScope {
  const policyFlag = stringFlag(flags, "--policy");
  const logFlag = stringFlag(flags, "--log");
  const dirFlag = stringFlag(flags, "--dir");

  const root =
    dirFlag !== null ? absolute(dirFlag, cwd) : (primaryRoot(cwd) ?? cwd);
  const options: GateOptions =
    policyFlag === null
      ? { policy: { dir: root } }
      : { policy: { file: absolute(policyFlag, cwd) } };
  const logPath = logFlag === null ? join(root, DEFAULT_LOG_PATH) : absolute(logFlag, cwd);
  return { logPath, root, options };
}

/**
 * The GATE ROOT: the directory holding the policy file that was actually read
 * (APRV-347).
 *
 * This is the anchor of the read scope, and it is deliberately the loaded
 * policy's own directory rather than the hook's cwd or the harness's `cwd`
 * field. A muse session started in `~/dev/muse` with its own `APPROVAL.md` gets
 * `~/dev/muse`, and every sibling under `~/dev` is outside the scope with no
 * extra grammar anywhere. A policy that did not load falls back to the scope
 * root, which is the same directory the loader was pointed at.
 */
function policyRootOf(load: ReturnType<typeof loadPolicy>, fallback: string): string {
  return load.ok ? dirname(load.source.path) : fallback;
}

// ===========================================================================
// Hook output
// ===========================================================================

type Permission = "allow" | "deny";

/**
 * Which harness JSON envelope to print. Never `ask`.
 *
 * One definition since APRV-227, in `core/harness-version.ts`: the set of
 * harnesses this runtime speaks a protocol for is the same set it knows a
 * binary name for, and two copies of it would be two lists to drift.
 */

/**
 * What a harness's own non-shell, non-file tool asks for (APRV-445).
 *
 * `gated` names the class the call is judged under and the headline the
 * approver reads; the payload is always the WHOLE call (`{tool, input}`), so a
 * grant binds every argument the harness will act on. `read` is a call that
 * touches nothing and is allowed without a record, exactly as an in-scope read
 * tool is. A rule returns `null` for a tool it does not know, and that tool
 * keeps the not-a-gated-tool allow every unknown tool has.
 */
type ToolRuleVerdict = { kind: "gated"; cls: string; headline: string } | { kind: "read"; reason: string };

/**
 * The ceiling a harness puts on its hook process, in milliseconds, or `null`
 * (APRV-423): the operator's stated `--harness-cap` clamped to the adapter's
 * contractual maximum, or, with nothing stated, the adapter's documented
 * default, falling back to that maximum.
 *
 * Exported so `approval serve` computes the same number the hook will before
 * it hands the call to a thread (APRV-427 review): the budget a queued call
 * has left is this less the time it has waited.
 */
export function effectiveHarnessCapMs(
  adapter: Pick<HarnessAdapter, "capCeilingMs" | "capDefaultMs">,
  statedCapMs: number | null,
): number | null {
  const ceilingMs = adapter.capCeilingMs ?? null;
  if (statedCapMs === null) return adapter.capDefaultMs ?? ceilingMs;
  return ceilingMs === null ? statedCapMs : Math.min(statedCapMs, ceilingMs);
}

interface HarnessAdapter {
  kind: HarnessKind;
  originApp: string;
  defaultActor: string;
  shellTool: string;
  fileTools: readonly string[];
  /**
   * The harness's own tools that carry a side effect of their own, by name and
   * arguments (APRV-445). Consulted after the shell, file and read tools, for
   * the calls none of those owns.
   */
  toolRules?: (toolName: string, toolInput: Record<string, unknown>) => ToolRuleVerdict | null;
  /**
   * Tools that READ a named path (APRV-347).
   *
   * Parallel to `fileTools` and answered by a parallel gate. The two lists
   * differ in what an empty entry means: a file tool with no path is a tool
   * call this runtime does not understand, while a read tool with no path is
   * the ordinary spelling of "read the workspace" and keeps the
   * not-a-gated-tool `allow` it has always had.
   */
  readTools: readonly string[];
  /** Include the native tool name in the bytes a grant binds. */
  bindToolName?: boolean;
  /**
   * Read `toolName`/`toolInput`/`sessionId` as well as the snake_case
   * spellings (APRV-243).
   *
   * Grok Build's PreToolUse envelope is Claude Code's with camelCase keys.
   * Opt-in per adapter rather than tolerated everywhere: a Claude Code event
   * that arrived with the wrong spelling is a malformed event, and the strict
   * answer to a malformed event is the deny that `parseHookInput` already
   * produces.
   */
  camelCaseEnvelope?: boolean;
  /**
   * Tools the harness fires for its OWN bookkeeping, answered and never gated
   * (APRV-350).
   *
   * Muse Code fires `PreToolUse` and `PostToolUse` for `submit_reminder_decision`
   * continuously: 100 of the 139 events in the live capture were that one tool.
   * It records a self-assessment and touches nothing, so gating it would put a
   * hundred questions a turn on an approver's phone to authorize the harness
   * thinking. It is listed rather than inferred, because a tool this runtime
   * does not recognise must keep falling through to the ordinary path.
   */
  passThroughTools?: readonly string[];
  /**
   * The `tool_input` key carrying the PER-CALL working directory, when the
   * harness sends one (APRV-350).
   *
   * Muse's `bash` tool carries `workdir`, and it is the directory the command
   * will actually run in, which is the fact the classifier needs. The top-level
   * `cwd` is the session's root and can differ. Codex has neither, which is why
   * its shell arm refuses outright; Claude Code has only the top-level one.
   */
  shellCwdKey?: string;
  /**
   * The hard ceiling this harness's own contract puts on one hook process, in
   * milliseconds, or absent when it documents none (APRV-423).
   *
   * A CEILING, not a configuration. Hermes states that a `hooks:` entry's
   * `timeout` may not exceed 300 s, so no Hermes entry can outlive that however
   * it is written, and this runtime may rely on it. Claude Code, Cursor, Grok,
   * Muse and Codex document a DEFAULT hook timeout and no maximum, so they
   * carry none: an adapter that guessed a ceiling would either invent a
   * deadline the harness never imposed, or — worse, and the direction that
   * actually costs something — guess high and leave the gap APRV-410 falls
   * through. The operator states the entry they configured with
   * `--harness-cap`, and the effective cap is the smaller of the two.
   */
  capCeilingMs?: number;
  /**
   * The ceiling this harness imposes on a hook process when the operator has
   * stated none, in milliseconds, or absent when the harness's defaults leave
   * the process unbounded (APRV-423, second review pass).
   *
   * Read ONLY when `--harness-cap` is absent, and then it stands in for the
   * flag: the operator has said nothing, so the runtime assumes the harness is
   * running as shipped. It is the STRICTEST bound the harness's own defaults
   * put on the process, because assuming a looser one is APRV-410 with a
   * fictional deadline: a request judged against a window the harness will not
   * keep open. On Hermes that is `plugins.hook_callback_timeout`, which bounds
   * the whole hook dispatch and defaults to 30 s, well under the margin, so a
   * Hermes hook with no flag is refused `hook-harness-cap-too-short` until the
   * operator raises that setting and says so. A stated flag replaces this
   * value (the operator knows what they configured) and is still clamped by
   * {@link capCeilingMs}, so a stated cap can only shorten the contractual
   * maximum, never exceed it.
   */
  capDefaultMs?: number;
  /**
   * How an operator lifts a `hook-harness-cap-too-short` refusal on this
   * harness, in the harness's own vocabulary (APRV-423, second review pass).
   * Appended to the deny so the repair names the setting to change rather than
   * a generic "raise the timeout". Absent adapters get the generic sentence.
   */
  capRepair?: string;
  /**
   * Refuse every tool call when the envelope names a Contributor-tier model
   * (APRV-350).
   *
   * Meta sells a Contributor variant that "trades a lower price for permission
   * to train on your prompts and completions". A session on one is a session
   * whose every read is disclosed, so the adapter refuses regardless of what
   * the policy would otherwise allow. See {@link contributorModelRefusal}.
   */
  contributorModelGuard?: boolean;
}

const CLAUDE_ADAPTER: HarnessAdapter = {
  kind: "claude-code",
  originApp: "claude-code-hook",
  defaultActor: "agent:claude-code",
  shellTool: "Bash",
  fileTools: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
  // Claude Code's three path-carrying readers. `Read` names the file in
  // `file_path` (or `notebook_path`), `Glob` and `Grep` name the directory they
  // search in `path` and default to the workspace when it is absent.
  readTools: ["Read", "Glob", "Grep"],
};

const CURSOR_ADAPTER: HarnessAdapter = {
  kind: "cursor",
  originApp: "cursor-hook",
  defaultActor: "agent:cursor",
  shellTool: "Shell",
  fileTools: ["Write", "Delete"],
  // Cursor's own hook documentation names `Shell`, `Write` and `Delete` as the
  // matchable tools, and no read tool among them; `Read` is the name its agent
  // surface uses. It is listed here because an entry that Cursor never sends is
  // INERT — an unmatched tool takes the path it took before this task — while
  // an entry missing for a tool Cursor does send would be an unscoped read. If
  // Cursor names it otherwise, `cat` through `Shell` is still scoped by the
  // classifier, which is the floor. See docs/cursor-hook.md.
  readTools: ["Read"],
};

const CODEX_ADAPTER: HarnessAdapter = {
  kind: "codex",
  originApp: "codex-hook",
  defaultActor: "agent:codex",
  shellTool: "Bash",
  fileTools: ["apply_patch"],
  // Empty, and not an oversight. The Codex native hook contract exposes exactly
  // two tools, `Bash` and `apply_patch` (docs/codex-hook.md); it has no
  // separate read tool to gate. Codex `Bash` is refused outright today because
  // the contract does not expose the per-call working directory (APRV-310), so
  // a Codex read arrives as a shell command and is scoped by the classifier or
  // it does not arrive at all.
  readTools: [],
  bindToolName: true,
};

/**
 * Grok Build (APRV-243).
 *
 * Its PreToolUse hook is modelled on Claude Code's, with three differences
 * that matter here: the envelope keys are camelCase, the verdict is
 * `{decision, reason}` rather than the nested `hookSpecificOutput`, and a deny
 * is EXIT 2 rather than exit 0 with a JSON body. The tool names are Claude
 * Code's, which is what its documentation says and what the compatibility read
 * of `.claude/settings.json` implies; `docs/grok-hook.md` records that this
 * half is unverified until the live probe runs.
 *
 * The reason this adapter exists at all is a hazard rather than a feature.
 * Grok Build states that it reads `.claude/settings.json` for compatibility.
 * If that read fires this repository's committed claude-code entry under a
 * Grok session, the claude-code adapter answers a deny by printing the nested
 * Claude envelope and exiting 0, and Grok reads exit 0 as ALLOW. Every command
 * would look gated and none would be.
 */
const GROK_ADAPTER: HarnessAdapter = {
  kind: "grok",
  originApp: "grok-hook",
  defaultActor: "agent:grok",
  shellTool: "Bash",
  fileTools: ["Edit", "Write", "MultiEdit", "NotebookEdit"],
  // Claude Code's three path-carrying readers, for the same reason the file
  // tools are Claude Code's: Grok Build's tool vocabulary follows Claude
  // Code's, and it READS `.claude/settings.json` for compatibility, so the
  // names a Grok session sends are the names that file matches on. The
  // asymmetry with Cursor is deliberate — Cursor documents its own smaller set,
  // Grok documents Claude's.
  //
  // Both directions of the guess are safe in the way APRV-347 makes them safe.
  // A read tool listed here that Grok never sends is INERT: an unmatched tool
  // takes the path it took before. A read tool Grok sends that is NOT listed
  // would be an unscoped read, which is the direction that matters, so the
  // wider Claude set is the fail-closed guess. And a Grok read that arrives as
  // a shell command through `Bash` is scoped by the classifier regardless,
  // which is the floor under all of this.
  //
  // UNVERIFIED, like the file-tool list beside it, and `docs/grok-hook.md`
  // says so: the live probe of APRV-243 AC1 records the tool names an actual
  // session sends, and both lists are corrected to match before the register
  // entry moves from parked.
  readTools: ["Read", "Glob", "Grep"],
  camelCaseEnvelope: true,
};

/**
 * Meta Muse Code (APRV-350).
 *
 * Every field here is OBSERVED, from a live run on `muse-bin-1.3.0-R3233.1`
 * whose 139 captured envelopes are the evidence. Nothing in this entry is a
 * guess, which is the difference between it and the Grok entry above.
 *
 * The envelope is snake_case, so no `camelCaseEnvelope`. It carries
 * `hook_event_name`, `tool_name`, `tool_input`, `tool_use_id`, `session_id`,
 * `turn_id`, `cwd`, `transcript_path`, `model`, `permission_mode` and
 * `model_provider`; `PostToolUse` adds `tool_response`. So Muse sends BOTH
 * facts Codex lacks: a per-call working directory and a real outcome.
 *
 * ## What it cannot do, and why this adapter still ships
 *
 * Muse FAILS OPEN. A hook that crashes, hangs past its timeout, or prints
 * anything Muse cannot parse is a hook Muse ignores, and the tool call
 * proceeds. Worse, an output mixing verdict dialects is itself unparseable, so
 * the belt-and-braces answer that satisfies every harness at once satisfies
 * this one not at all: the probe's `deny` trial printed every dialect AND
 * exited 2, and the write completed in under 80 ms.
 *
 * Therefore this adapter emits EXACTLY ONE dialect and nothing else: the nested
 * `hookSpecificOutput` form at exit 0, which the default arm of
 * {@link decision} already produces. Three forms were measured to block
 * (nested at exit 0; `{decision:"block"}` at exit 0; empty stdout at exit 2)
 * and the nested one is chosen because it is the only one that carries a REASON
 * the model is shown, so a refused agent learns why instead of retrying blind.
 * The probe watched an agent respond to an unexplained deny by shelling out to
 * inspect the hook's own state file, which is the behaviour a silent refusal
 * buys. `docs/muse-hook.md` records the choice and the two rejected forms.
 */
const MUSE_ADAPTER: HarnessAdapter = {
  kind: "muse",
  originApp: "muse-hook",
  defaultActor: "agent:muse",
  shellTool: "bash",
  fileTools: ["write_file"],
  // `read_file` names one path (relative to the session cwd, or absolute);
  // `search` names an ARRAY under `paths`, and the live capture caught it
  // reaching outside the workspace entirely — Muse applies no workspace
  // confinement in `permission_mode: "default"`, so this is the read jail's
  // whole reason for existing here.
  readTools: ["read_file", "search"],
  passThroughTools: ["submit_reminder_decision"],
  shellCwdKey: "workdir",
  contributorModelGuard: true,
};

/**
 * Hermes Agent's event names, which are its own and not Claude Code's
 * (APRV-398).
 *
 * snake_case, and the VERBS differ too: `pre_tool_call` where every other
 * harness in this table says `PreToolUse`. That is why they are constants
 * rather than two more entries in {@link POST_TOOL_EVENTS} — a harness whose
 * post-event name appeared in that shared list would also accept
 * `PostToolUse` from an event nobody sent, and the dispatch would answer a
 * name this harness never uses.
 */
export const HERMES_PRE_TOOL_EVENT = "pre_tool_call";
export const HERMES_POST_TOOL_EVENT = "post_tool_call";

/**
 * Hermes Agent's read tools, read off its own tool registrations (APRV-398).
 *
 * `read_file` names one `path` (with `offset` and `limit`). `search_files` is
 * BOTH of the readers another harness would ship as two: its `target` enum
 * selects `content` (a grep) or `files` (a name search), and either way the
 * directory it works in is one `path`. So there is no `glob`, no `grep` and no
 * `list_files` here — not because they were left out, but because this harness
 * does not have them.
 *
 * NO TOOL ON THIS HARNESS TAKES A LIST OF PATHS, which is the one thing worth
 * saying out loud: Muse's `search` names an ARRAY under `paths` and needed
 * `firstOutOfScope` to answer a list, and `readToolGate`'s single-path arm
 * answers everything here. A `paths` array arriving from a future release would
 * fall to that same list handling with no change, because the gate reads both.
 *
 * OBSERVED (APRV-415, the live probe of APRV-398): a running session sent
 * `read_file` with `path` and `limit`, and the tools it sent in total were
 * `terminal`, `write_file`, `patch`, `read_file` and `execute_code`.
 * `search_files` was not exercised by the five prompts, so it stays on this list
 * as the registration says, in the direction APRV-347 made safe: a listed tool
 * Hermes never sends is INERT, an unlisted tool it does send would be an
 * unscoped read. A read arriving through `terminal` as `cat` is scoped by the
 * classifier regardless, which is the floor under all of it.
 */
const HERMES_READ_TOOLS: readonly string[] = ["read_file", "search_files"];

/**
 * The classes Hermes's own side-effecting tools are judged under (APRV-445,
 * from the Agent Village DATA-234 survey of Hermes v2026.9.24).
 *
 * Before this table every one of these reached the not-a-gated-tool allow,
 * because the adapter knew `terminal`, `write_file`, `patch` and the two read
 * tools and nothing else, so a policy line for `cron.manage` or `message.send`
 * was a line no Hermes call could ever reach. They are code, not policy: the
 * classifier decides what a call IS and the policy decides what happens to it,
 * so an operator prices these classes with ordinary `classes:` lines.
 *
 * - `cronjob_manage` (legacy alias `cronjob`): every action that changes the
 *   schedule or runs a job is `cron.manage`; `list` is a read. A scheduled job
 *   runs later with no `pre_tool_call` at all, so the schedule is the one place
 *   a human can see it.
 * - `process_manage` (legacy alias `process`): `write`, `submit`, `kill`,
 *   `close` and `handoff` act on a running process and are `process.write`;
 *   `list`, `poll`, `log` and `wait` are reads.
 * - `browser_exec`, `browser_cdp` and every other `browser_*`: `browser.exec`.
 * - `skill_manage`: `skill.manage`. `delegate_task`: `agent.delegate`.
 *   `send_message`: `message.send` (not agent-callable at v2026.9.24; the rule
 *   stands so the day it is, it is already gated).
 *
 * An action this table does not recognise on a tool it does know is judged
 * under the tool's side-effecting class rather than allowed: a new verb on a
 * tool that schedules or drives processes is a new way to do that, and the
 * strict reading is the safe one.
 */
const HERMES_CRON_READ_ACTIONS: ReadonlySet<string> = new Set(["list"]);
const HERMES_PROCESS_READ_ACTIONS: ReadonlySet<string> = new Set(["list", "poll", "log", "wait"]);

function hermesToolRule(toolName: string, toolInput: Record<string, unknown>): ToolRuleVerdict | null {
  const action = readString(toolInput, "action");
  const headline = (cls: string): string =>
    `${toolName}${action === null ? "" : ` ${action}`} (${cls})`;
  if (toolName === "cronjob_manage" || toolName === "cronjob") {
    if (action !== null && HERMES_CRON_READ_ACTIONS.has(action)) {
      return { kind: "read", reason: `${toolName} ${action} reads the schedule and changes nothing` };
    }
    return { kind: "gated", cls: "cron.manage", headline: headline("cron.manage") };
  }
  if (toolName === "process_manage" || toolName === "process") {
    if (action !== null && HERMES_PROCESS_READ_ACTIONS.has(action)) {
      return { kind: "read", reason: `${toolName} ${action} reads a process and changes nothing` };
    }
    return { kind: "gated", cls: "process.write", headline: headline("process.write") };
  }
  if (toolName.startsWith("browser_")) {
    return { kind: "gated", cls: "browser.exec", headline: headline("browser.exec") };
  }
  if (toolName === "skill_manage") {
    return { kind: "gated", cls: "skill.manage", headline: headline("skill.manage") };
  }
  if (toolName === "delegate_task") {
    return { kind: "gated", cls: "agent.delegate", headline: headline("agent.delegate") };
  }
  if (toolName === "send_message") {
    return { kind: "gated", cls: "message.send", headline: headline("message.send") };
  }
  // APRV-510. Claimed here so no `tools` entry can name it and the post half
  // closes the start it wrote. It reaches the gated path only through the
  // pre-dispatch refusal in `runHarnessHook`, which lets it by only when the
  // policy declares both `exec.code` keys; `describeToolCall` binds it.
  if (toolName === HERMES_EXECUTE_CODE_TOOL) {
    return { kind: "gated", cls: "exec.code", headline: headline("exec.code") };
  }
  return null;
}

/**
 * Hermes Agent by Nous Research (APRV-398).
 *
 * The harness Agent Village v2 runs every resident agent on, one per tenant in
 * a Railway sandbox, which is why this adapter exists at all. Its hook is a
 * shell hook like every other entry in this table, configured under `hooks:` in
 * `$HERMES_HOME/config.yaml` rather than in the repository: Hermes documents no
 * project-local configuration directory, so the organ lives in the user home
 * and `core/command-class.ts` matches it there.
 *
 * ## The dialect: exactly one form, and the form is Hermes's own
 *
 * Hermes's shell-hook parser accepts two block dialects, checked in this order:
 * its own `{action:"block", message}` and a Claude-compatible
 * `{decision:"block", reason}`. This adapter emits the NATIVE one and never
 * both.
 *
 * The live probe (APRV-415) measured every dialect one at a time and then all of
 * them at once: `{action:"block"}` at exit 2, `{action:"block"}` at exit 0,
 * `{decision:"block"}`, a bare exit 2, and the mixed payload ALL BLOCKED. So
 * HERMES TOLERATES A SUPERSET, which is exactly where it differs from Muse — a
 * payload carrying several dialects there was unparseable, an unparseable hook
 * was a failed hook, and a failed hook failed OPEN, so being more explicit made
 * the refusal weaker (`docs/muse-hook.md`). One dialect is still what this
 * adapter emits, and the reason is now the smaller one rather than the load-
 * bearing one: the native form is the shape the parser tries first and the one
 * least likely to be dropped by a release that tidies up a compatibility layer,
 * and a verdict whose meaning does not depend on how much of it the harness
 * understood is a verdict a reader can check. The tolerance is a fact about this
 * release, not a licence to hedge in the next one.
 *
 * THE ALLOW IS `{}`, and that is not a placeholder. Hermes has no
 * `{"action":"allow"}`: its parser returns "no directive" for an empty stdout,
 * for `{}`, and for any JSON object naming no directive key, and no directive
 * means the call proceeds. The probe confirmed it: the `allow-empty-object`
 * trial CREATED its file under `fail_closed: true`. `{}` is chosen over an empty
 * stdout because the two are distinguishable to a human reading a log and only
 * one of them says a hook ran and decided; it is chosen over an invented
 * `{"action":"allow"}` because that spelling is an allow only by falling through
 * the parser's unrecognised-directive path — which the probe also measured, and
 * which did fall through on the old build — and a verdict that works by not being
 * understood is a verdict one release could turn into a block. The reason text
 * rides on stderr, where Hermes reads it only as a block message at the blocking
 * exit code, which an allow never uses.
 *
 * ## The first real gate since Claude Code, measured
 *
 * A per-entry `fail_closed: true` turns three hook failures into a BLOCK: a
 * spawn error, a timeout, and stdout that is non-empty and not a JSON object.
 * Grok Build and Muse Code both fail open on all three with no setting to change
 * it, so both adapters are enforcement only while healthy.
 *
 * OBSERVED, 3 OF 3, on Hermes `main` at `118984d7` (APRV-415): the armed crash
 * was refused, the armed garbage was refused, and the armed hang was refused at
 * exactly 300s, the per-entry cap. So this adapter is a gate on a current Hermes
 * rather than a backstop, which no adapter since Claude Code could say.
 *
 * THREE LIMITS RIDE WITH IT, and `docs/hermes-hook.md` states all three rather
 * than selling the headline. The default is `false`, so an entry without the key
 * fails open. The key does not cover a hook that exits non-zero having printed
 * NOTHING, which is left to {@link HERMES_DENY_EXIT}'s unconditional block. And
 * there is a VERSION FLOOR: `v0.21.3` (build `2026.9.14`) does not know the key
 * at all and ignores it silently, with `hermes hooks list` rendering no
 * `fail_closed` flag on either build, so the listing cannot be used to check it.
 * {@link HERMES_FAIL_CLOSED_FLOOR} in `core/harness-version.ts` carries the floor
 * and `approval doctor`'s harness-version row reports a build below it.
 *
 * ## `execute_code` has no readable surface, and may not even be hooked
 *
 * The tool takes a `code` string and no path, no argv and no directory, so
 * nothing a verdict could bind exists in the call. It is refused before the
 * event dispatch with {@link HERMES_EXECUTE_CODE_REFUSAL}.
 *
 * There is a second reason, and it is the stronger one. `execute_code` runs in
 * a persistent kernel whose scripts can call Hermes's other tools IN-PROCESS.
 * Whether those inner calls re-fire `pre_tool_call` is STILL not established and
 * cannot be established from here: the probe refused every `execute_code` call
 * before it ran, twice, which is the refusal working and is also the reason no
 * inner call was ever observed. If they do not re-fire, one `execute_code` call
 * is an unbounded bypass of this entire adapter. Refusing the tool is the only
 * answer available to a hook that cannot see inside it, and it is the
 * fail-closed one.
 */
const HERMES_ADAPTER: HarnessAdapter = {
  kind: "hermes",
  originApp: "hermes-hook",
  defaultActor: "agent:hermes",
  // Two numbers, because Hermes bounds the hook twice and the shorter wins.
  //
  // The CEILING is 300 s, OBSERVED rather than read off a page: APRV-415's probe
  // armed a hang and Hermes refused it at exactly 300 s, the per-entry cap. No
  // entry can outlive it however it is written, so a stated `--harness-cap` is
  // clamped to it.
  //
  // The DEFAULT is 30 s: `plugins.hook_callback_timeout`, which bounds the whole
  // hook dispatch, fails closed on `pre_tool_call` by itself, and is what a
  // Hermes install runs with until an operator raises it. The first pass of
  // APRV-423 assumed the 300 s ceiling whenever the flag was absent, which on a
  // default install asserted a T+240 s deadline for a hook Hermes kills at 30 s:
  // APRV-410 again, with a fictional deadline. So with no flag the runtime
  // assumes the stricter number, which does not clear the margin, and refuses
  // `hook-harness-cap-too-short` with the repair below. An operator who has
  // raised `hook_callback_timeout` states the smaller of it and the entry's
  // `timeout` with `--harness-cap`, and that statement replaces the default.
  capCeilingMs: 300_000,
  capDefaultMs: 30_000,
  capRepair:
    "On Hermes: raise `plugins.hook_callback_timeout` above the per-entry `timeout` in the harness's config, then pass `--harness-cap <the smaller of the two>` on the hook command, or start `approval serve` with `--hook-harness-cap <the smaller of the two>` for a hosted tenant (for the documented `hook_callback_timeout: 600` with `timeout: 300`, that is 300s). Without the flag this runtime assumes Hermes's 30s default callback timeout, which leaves no room for a human.",
  // `terminal`, carrying `command` and a PER-CALL `workdir`. Hermes's contract
  // has the field Codex's withholds (APRV-310), and the live probe found that
  // having it is not the same as being sent it: the model passed no `workdir` at
  // all, and the directory the command would have run in is reported nowhere
  // else. So the field makes enforcement POSSIBLE and
  // {@link hermesUnboundDirectory} is what makes it actual, by refusing the call
  // that leaves the field out instead of guessing a directory for it.
  shellTool: "terminal",
  // `write_file` names `path` and `content`; `patch` names `path`,
  // `old_string` and `new_string`. Both shapes are already what
  // `fileToolGate` reads, so neither needed a new key. Both were observed on the
  // live run, `patch` with `new_string`, `old_string` and `path` exactly.
  fileTools: ["write_file", "patch"],
  readTools: HERMES_READ_TOOLS,
  shellCwdKey: "workdir",
  toolRules: hermesToolRule,
};

/** The adapter's rule-table verdict for this call, or `null` (APRV-445). */
function toolRuleOf(adapter: HarnessAdapter, input: HookInput): ToolRuleVerdict | null {
  if (adapter.toolRules === undefined) return null;
  if (input.toolName === adapter.shellTool) return null;
  if (adapter.fileTools.includes(input.toolName) || adapter.readTools.includes(input.toolName)) {
    return null;
  }
  return adapter.toolRules(input.toolName, input.toolInput);
}

/**
 * Is this call one the adapter's own tables leave unclaimed? (APRV-499.)
 *
 * Unclaimed means: not the shell tool, not a file or read tool, not a
 * pass-through tool, and not a tool the hard-coded rule table answers (gated OR
 * read). Exactly these calls reach the policy's `tools` mapping and its
 * unmapped-tool default, and before APRV-499 exactly these were answered "not a
 * gated tool". The adapter's tables keep precedence because they read the
 * call's arguments, and a `tools` entry reads only its name.
 */
function unclaimedTool(adapter: HarnessAdapter, input: HookInput): boolean {
  if (input.toolName === adapter.shellTool) return false;
  if (adapter.fileTools.includes(input.toolName)) return false;
  if (adapter.readTools.includes(input.toolName)) return false;
  if (adapter.passThroughTools?.includes(input.toolName) === true) return false;
  return toolRuleOf(adapter, input) === null;
}

/**
 * The policy file's bytes, found the way `loadPolicy` finds them: `--policy`
 * when given, else the first of {@link POLICY_FILENAMES} in the policy
 * directory, else in `cwd`. `null` when there is none to read.
 *
 * Read ONCE and handed to both the parse and the attestation hash (APRV-142's
 * rule, applied to this hook's unclaimed-tool answer), so no file swap between
 * the two can attest one policy and decide by another.
 */
function readHookPolicyBytes(
  options: ReturnType<typeof hookScope>["options"],
  cwd: string,
): { path: string; bytes: Buffer } | null {
  const candidates =
    options.policy?.file === undefined
      ? POLICY_FILENAMES.map((filename) => join(options.policy?.dir ?? cwd, filename))
      : [options.policy.file];
  for (const candidate of candidates) {
    try {
      return { path: candidate, bytes: readFileSync(candidate) };
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Where an unclaimed call stands under the policy IN FORCE (APRV-499; fix
 * round 1, refutation B1).
 *
 * - `ungated`: the policy loads, neither maps the tool nor declares
 *   `defaults.unmapped_tool`, AND those exact bytes are the ones a human last
 *   attested. Only this answer lets a call through as "not a gated tool".
 * - `decide`: the policy maps the tool, declares an unmapped default, or does
 *   not load. The gated path below decides it, and refuses it where it must.
 * - `unattested`: the on-disk policy would leave the tool ungated, but it is
 *   not the attested policy (edited since, never attested, or the log that
 *   would say so cannot be read and verified). Refused with the gate's own
 *   `policy-not-attested`, the answer Bash gets under the same file.
 *
 * Why the attestation is checked here at all. Before APRV-499 the not-gated
 * answer did not depend on the policy, so there was nothing to attest. Now it
 * does: an attested `tools` entry, or `unmapped_tool: ask`, gates a call, and
 * deleting that line on disk would loosen the call at once if the on-disk file
 * were believed. SPEC.md §5.2: an edited policy is inoperative until a human
 * re-attests it. The check runs only on the not-gated branch; every other
 * branch already reaches an attestation check on the gated path.
 *
 * `records` is the VERIFIED log, or `null` when it could not be read or did
 * not verify, which is not evidence of an attestation and answers
 * `unattested`.
 */
type UnclaimedStanding =
  | { kind: "ungated" }
  | { kind: "decide" }
  | { kind: "unattested"; code: string; detail: string };

function unclaimedStanding(
  options: ReturnType<typeof hookScope>["options"],
  cwd: string,
  toolName: string,
  records: EventRecord[] | null,
): UnclaimedStanding {
  const read = readHookPolicyBytes(options, cwd);
  if (read === null) return { kind: "decide" };
  const load = loadPolicyText(read.path, read.bytes.toString("utf8"));
  if (!load.ok) return { kind: "decide" };
  if (toolMapVerdict(load.policy, toolName).kind !== "not-gated") return { kind: "decide" };
  if (records === null) {
    return {
      kind: "unattested",
      code: "hook-io",
      detail: `${toolName} is outside the gate only under an attested policy, and the log that would show the attestation could not be read and verified; nothing was appended`,
    };
  }
  const refusal = attestationRefusal(checkAttestationOfBytes(records, read.bytes));
  if (refusal === null) return { kind: "ungated" };
  return {
    kind: "unattested",
    code: `hook-gate-refused:${refusal.code}`,
    detail: `${refusal.message}. ${toolName} is a tool this adapter does not classify, and whether the policy gates it (a \`tools\` entry, \`defaults.unmapped_tool\`) is a question only the attested policy answers, so the on-disk file is not read as "not a gated tool" until a human attests it. Nothing was appended.`,
  };
}

/**
 * {@link unclaimedStanding} for a caller that has not read the log: the fast
 * path and the post-execution half. One verified read, resumed behind the
 * daemon's snapshot (APRV-188) where there is one.
 */
function unclaimedUngated(flags: Record<string, string | boolean>, cwd: string, toolName: string): boolean {
  const { logPath, options } = hookScope(flags, cwd);
  useVerifiedSnapshots(true);
  const read = readVerifiedRecords(logPath);
  return unclaimedStanding(options, cwd, toolName, read.ok ? read.records : null).kind === "ungated";
}

/**
 * The `hook-policy-unavailable` detail (APRV-499, refutation S2): the load's
 * own code and message, the first per-entry errors it computed, and the
 * repair, so the human reading the refusal is told what to change.
 */
function policyUnavailableDetail(load: Extract<PolicyLoadResult, { ok: false }>): string {
  const errors = load.errors ?? [];
  const shown = errors
    .slice(0, 5)
    .map((error) => `${error.path.length === 0 ? "(root)" : error.path}: ${error.message}`);
  const more = errors.length > shown.length ? `; and ${String(errors.length - shown.length)} more` : "";
  const listed = shown.length === 0 ? "" : ` (${shown.join("; ")}${more})`;
  return `${load.code}: ${load.message}${listed}; every class resolves to manual and the hook cannot verify a decision. Repair: correct ${shown.length === 0 ? "the policy file" : "each entry named above"}, then have a human attest the result (\`approval policy attest\`); an edited policy is inoperative until then`;
}

/**
 * Every harness this runtime speaks a hook protocol for, by kind (APRV-358).
 *
 * The table is `Record<HarnessKind, HarnessAdapter>` rather than a list of
 * consts and a switch, and the type is the point: a kind added to
 * `HARNESS_KINDS` with no adapter beside it fails to compile, so the two lists
 * cannot drift by forgetting. The subcommand dispatch below reads this map, so
 * `approval hook <kind>` is answerable for exactly the kinds named here.
 *
 * The kinds that are enumerated OUTSIDE this module — the schema's
 * `payload.harness` enum, the verb registry's `hook` subcommands, the MCP
 * exclusions, the help — are pinned set-equal to `HARNESS_KINDS` by
 * `tests/harness-enum.test.ts`, which exists because `grok` shipped an adapter
 * in APRV-243 and reached none of them. A Grok session's manual-class
 * registration was refused at the write boundary for eleven days and nothing
 * failed.
 */
export const HARNESS_ADAPTERS: Readonly<Record<HarnessKind, HarnessAdapter>> = {
  "claude-code": CLAUDE_ADAPTER,
  cursor: CURSOR_ADAPTER,
  codex: CODEX_ADAPTER,
  grok: GROK_ADAPTER,
  muse: MUSE_ADAPTER,
  hermes: HERMES_ADAPTER,
};

/**
 * Is `name` this adapter's post-execution event?
 *
 * One reading of the question, so the three places that used to spell it
 * themselves cannot come apart (APRV-398). Codex names one event, Hermes names
 * its own snake_case pair, and everything else uses Claude Code's two; a
 * harness whose names appeared in another harness's list would answer an event
 * nobody sent it.
 */
function isPostToolEvent(adapter: HarnessAdapter, name: string | null): boolean {
  if (name === null) return false;
  if (adapter.kind === "codex") return name === CODEX_POST_TOOL_EVENT;
  if (adapter.kind === "hermes") return name === HERMES_POST_TOOL_EVENT;
  return POST_TOOL_EVENTS.includes(name);
}

/**
 * The decision object the harness reads from stdout.
 *
 * Claude Code wants the nested PreToolUse envelope. Cursor native hooks want
 * `{permission, user_message, agent_message}`. Grok Build wants
 * `{decision, reason}`. One construction site per harness, still never `ask`.
 */
function decision(
  permission: Permission,
  reason: string,
  harness: HarnessKind,
  codexCommand?: string,
): string {
  if (harness === "cursor") {
    return `${JSON.stringify({
      permission,
      user_message: reason,
      agent_message: reason,
    })}\n`;
  }
  if (harness === "grok") {
    return `${JSON.stringify({ decision: permission, reason })}\n`;
  }
  if (harness === "hermes") {
    // APRV-398. Hermes's OWN block form and exactly one form:
    // `{action:"block", message}`. It emits neither the Claude-compatible
    // `{decision:"block", reason}` beside it nor any other key, and the test
    // asserts the top-level keys precisely so a later edit cannot quietly add
    // one — on Muse a verdict carrying an unsupported key was a FAILED hook and
    // a failed hook failed open, which made the more explicit refusal the weaker
    // one. APRV-415 measured Hermes on the same question and it is NOT Muse: the
    // mixed payload blocked, so this harness tolerates a superset. One dialect is
    // kept anyway, because the tolerance is a property of one release and a
    // verdict whose meaning depends on how much of it the harness parsed is not a
    // verdict a reader can check.
    //
    // THE ALLOW IS `{}` AND CARRIES NO REASON, which is the harness's own
    // vocabulary rather than a shrug: Hermes has no allow directive, and a
    // parser that finds no directive lets the call proceed. `{}` over an empty
    // stdout because a human reading a log can tell a hook that decided from a
    // hook that printed nothing; `{}` over an invented `{"action":"allow"}`
    // because that would be an allow only by falling through the parser's
    // unrecognised path, and a verdict that works by not being understood is one
    // release away from being a block. The reason reaches stderr instead (see
    // {@link allow}), where it is read as a block message at the blocking exit
    // code and nowhere else.
    return permission === "deny"
      ? `${JSON.stringify({ action: "block", message: reason })}\n`
      : "{}\n";
  }
  const hookSpecificOutput: Record<string, unknown> = {
    hookEventName: "PreToolUse",
    permissionDecision: permission,
    permissionDecisionReason: reason,
  };
  if (harness === "codex" && permission === "allow") {
    if (codexCommand !== undefined) hookSpecificOutput["updatedInput"] = { command: codexCommand };
  }
  return `${JSON.stringify({ hookSpecificOutput })}\n`;
}

function allow(
  streams: Streams,
  reason: string,
  harness: HarnessKind,
  codexCommand?: string,
): number {
  if (harness === "codex" && codexCommand === undefined) {
    return deny(
      streams,
      "hook-io",
      "the Codex allow lost its exact bound tool_input.command",
      harness,
    );
  }
  // APRV-398. Hermes's allow is `{}` and has nowhere to put a reason, so the
  // reason goes to stderr rather than being dropped: it names the classes the
  // verdict authorized and carries the loop floor's own words when one stood,
  // which is the line an operator reads back off a session. Hermes reads stderr
  // only as a block message at the blocking exit code, and an allow never uses
  // that exit code, so this cannot become part of a verdict.
  if (harness === "hermes") streams.err(`approval hook hermes: allow — ${reason}\n`);
  streams.out(decision("allow", reason, harness, codexCommand));
  return EXIT_OK;
}

/**
 * The exit code a DENY carries.
 *
 * Claude Code, Cursor and Codex read the verdict out of stdout and treat a
 * non-zero exit as a broken hook, so a deny there exits 0 with a JSON body.
 * Grok Build reads exit 2 as the deny (APRV-243), and reads exit 0 as ALLOW
 * whatever stdout said. Printing the body AND exiting 2 satisfies both halves
 * of its documented contract and leaves the reason where a person can read it.
 */
const GROK_DENY_EXIT = 2;

/**
 * The exit code a HERMES deny carries, and why it IS 2 (APRV-398).
 *
 * This is the one place the Muse reasoning does not carry over, and the
 * difference is in Hermes's own code rather than in a preference. Hermes defines
 * a blocking exit code, applies it to `pre_tool_call` and to no other event, and
 * treats it as UNCONDITIONAL: the call is blocked whatever stdout said, and the
 * block message is taken from the stdout directive first, from stderr second,
 * and from a default third. So the body and the exit code are not two accounts
 * of one answer that the harness has to reconcile — the harness states the
 * precedence itself, and the two agree by its own rule.
 *
 * That makes 2 strictly stronger than 0 here, and it closes the one gap
 * `fail_closed` leaves open. `fail_closed: true` blocks on a spawn error, a
 * timeout, and stdout that is non-empty and not a JSON object; it does NOT block
 * a hook that exits non-zero having printed nothing, because its condition
 * requires a non-empty stdout. Exiting 2 means every refusal this adapter
 * reaches blocks on the exit code alone, including the ones where the body never
 * made it out.
 *
 * Grok's 2 and this 2 are therefore the same number for opposite reasons, and it
 * is worth not conflating them: there, exit 2 is the ONLY signal Grok reads and
 * the body is decoration. Here the body is the message and the exit code is the
 * floor under it.
 */
const HERMES_DENY_EXIT = 2;

function deny(streams: Streams, code: string, detail: string, harness: HarnessKind): number {
  streams.out(decision("deny", `${code}: ${detail}`, harness));
  if (harness === "grok") return GROK_DENY_EXIT;
  if (harness === "hermes") return HERMES_DENY_EXIT;
  return EXIT_OK;
}

/** {@link deny} under a second name, for a scope that wraps it (APRV-545). */
const denyVerdict = deny;

/**
 * The block directive a harness reads, as bytes, for a refusal raised OUTSIDE
 * the hook (APRV-421).
 *
 * `approval serve` can refuse a hook request before `commandHook` is reached
 * at all: an oversized body, a credential at the wrong door, a method it does
 * not answer. Each of those is a refusal by the transport, and a transport
 * refusal a harness reads as "no verdict" is a harness that runs the command.
 * So the refusal has to be spoken in the harness's own dialect, and the only
 * correct source of that dialect is the function that prints it here.
 *
 * It renders through {@link deny} for that reason: one construction site per
 * harness, still never `ask`. The exit code returned is the one the verb would
 * have carried; a caller may impose a stricter one, and the transport does.
 */
export function harnessBlockDirective(
  code: string,
  detail: string,
  harness: HarnessKind,
): { stdout: string; exitCode: number } {
  const out: string[] = [];
  const exitCode = deny(
    { out: (text) => out.push(text), err: () => undefined },
    code,
    detail,
    harness,
  );
  return { stdout: out.join(""), exitCode };
}

/**
 * Raised on `globalThis` while the runtime's own Hermes signal guards are
 * registered (APRV-466). The `approval` bin reads the same registry symbol and
 * steps aside while it is `true`, so the bin and the runtime never both print.
 * An explicit flag rather than a listener count: an unrelated listener that
 * does not exit must not switch the bin's guard off.
 */
export const HERMES_SIGNAL_OWNER: unique symbol = Symbol.for("approval-md.hermes-signal-owner");

/**
 * The block directive a Hermes hook prints when a signal arrives before it
 * reached a verdict (APRV-445, APRV-466), as bytes.
 *
 * Two places print it: `hermesFailClosed`'s guard below, and the `approval` bin
 * (`cli.js`), which has to answer a signal that lands while this module is
 * still loading and so cannot import it. The bin spells the same bytes by hand,
 * and `tests/hermes-bin-signal-guard.test.ts` pins the two equal, so the
 * early-signal answer is one code with one spelling (SPEC.md §11.1 invariant
 * 6). The wait's own handler words its message differently ("while waiting for
 * a decision") under the same code.
 *
 * On the CLI the runtime's guard prints it for a signal held through the
 * synchronous stretch before the first spend (the stdin read, the
 * classification), at the pause `BEFORE_SPEND` (APRV-473); the bin prints it
 * for a signal during the load (docs/hermes-hook.md, "Two layers against a
 * signal").
 */
export function hermesInterruptedDirective(signal: NodeJS.Signals): string {
  return harnessBlockDirective(
    "hook-interrupted",
    `the hook received ${signal} before it reached a verdict; nothing authorizes this call`,
    "hermes",
  ).stdout;
}

/**
 * The block directive a harness wait answers when a SIGTERM or SIGINT ends it
 * (APRV-473 for Hermes, APRV-475 for every harness), as bytes and exit code.
 *
 * It is the harness's ORDINARY deny, built by {@link harnessBlockDirective}
 * and so by {@link deny}, under the `hook-interrupted` code: the nested
 * `hookSpecificOutput` deny at exit 0 for Claude Code, Codex and Muse,
 * `{permission:"deny"}` at exit 0 for Cursor, `{decision:"deny"}` at exit 2
 * for Grok, `{action:"block"}` at exit 2 for Hermes. One construction site per
 * harness, so the answer to an interruption is spelled exactly as every other
 * refusal that harness receives from this hook, and a harness that blocks on
 * those blocks on this. `tests/harness-wait-interrupt.test.ts` pins the bytes
 * per harness.
 */
export function interruptedWaitDirective(
  signal: NodeJS.Signals,
  harness: HarnessKind,
): { stdout: string; exitCode: number } {
  return harnessBlockDirective(
    "hook-interrupted",
    `the hook received ${signal} while waiting for a decision; nothing authorizes this call`,
    harness,
  );
}

/**
 * The exit code an interrupted wait leaves with when stdout would not take its
 * directive whole (APRV-475): a closed pipe, or a short write.
 *
 * 2, because with an empty or torn stdout the exit code is the whole verdict,
 * and 2 is the one code these harnesses read as a block on its own: Claude Code
 * documents it as a blocking error, Grok as its deny, Hermes blocks on it
 * unconditionally, Muse's live probe blocked on it with an empty stdout, and a
 * Cursor entry with `failClosed` blocks on any non-zero exit. Exiting 0 there
 * would be the one wrong answer on the harnesses whose deny is exit 0 with a
 * body: an exit 0 with no body is no verdict, and those harnesses run the call.
 */
const INTERRUPTED_BARE_EXIT = 2;

/**
 * Answer an interrupted wait (APRV-475), and return the code to exit with.
 *
 * Writes {@link interruptedWaitDirective} synchronously to fd 1, because the
 * `process.exit` that follows does not wait for a stream to drain. Returns the
 * directive's own exit code, or {@link INTERRUPTED_BARE_EXIT} when the write
 * threw or came up short. Called by the wait's signal handler only, BEFORE its
 * withdrawal, so the block is on stdout however long the withdrawal waits for
 * the log's lock.
 */
function writeInterruptedWait(signal: NodeJS.Signals, harness: HarnessKind): number {
  const directive = interruptedWaitDirective(signal, harness);
  let whole = false;
  try {
    whole = writeSync(1, directive.stdout) === Buffer.byteLength(directive.stdout);
  } catch {
    // stdout is gone; the exit code is the whole verdict.
  }
  return whole ? directive.exitCode : INTERRUPTED_BARE_EXIT;
}

/** The machine-readable code a Hermes `execute_code` call is refused with. */
export const HERMES_EXECUTE_CODE_REFUSAL = "hook-hermes-execute-code-unbound";

/** The tool that carries a program and no path, no argv and no directory. */
const HERMES_EXECUTE_CODE_TOOL = "execute_code";

/**
 * The words of a `hook-hermes-execute-code-unbound` refusal (APRV-398, APRV-510).
 *
 * `unhooked` is the refusal as it stood before APRV-510, byte for byte, and it
 * is what a policy that says nothing about `exec.code` still gets.
 * `unhooked-attested` adds one sentence for a policy that attests custody and
 * has not declared the second key. `window` is the open window's.
 */
function executeCodeRefusal(
  why: "unhooked" | "unhooked-attested" | "window",
  shellTool = "terminal",
): string {
  const base = `Hermes ${HERMES_EXECUTE_CODE_TOOL} is refused because the call carries a program and nothing else: no path, no argv and no working directory, so no class can be resolved and no payload can bind what it would do. Run the work through the \`${shellTool}\` tool, where the words are visible to the classifier, or through \`approval run\` with a granted token. No policy or open window authorizes bytes the hook cannot read`;
  if (why === "unhooked") return base;
  if (why === "window") {
    return `${base}. exec.code is not reached through an open window: opening it is a policy statement, and the window suspends the policy`;
  }
  return `${base}. This policy attests credential custody (\`${EXEC_CODE_CUSTODY_KEY}\`) and does not declare \`${EXEC_CODE_EXECUTE_KEY}\`, which the operator sets only once a probe has shown that a tool call made inside the ${HERMES_EXECUTE_CODE_TOOL} kernel re-fires this hook`;
}

/**
 * What `policy` opens of `exec.code` on this adapter (APRV-510).
 *
 * Codex is closed whatever the policy says: its allow carries the native
 * command bytes back (`codexBinding`), and the `exec.code` payload replaces
 * the program text with its hash, so the two bindings would disagree. The
 * class stays refused there until a task reconciles them.
 */
function execGateOf(adapter: HarnessAdapter, policy: Policy | null): ExecCodeGate {
  if (adapter.bindToolName === true) return closedExecCodeGate("harness");
  return execCodeGate(policy);
}

/**
 * The retry a Hermes session makes after one of these refusals, in one place.
 *
 * It is the whole point of refusing rather than falling back: a session that is
 * told what to send next stays usable, and the live probe watched the model
 * answer a block by trying the SAME effect through another tool and another
 * directory. A refusal that did not name the repair would get that behaviour
 * again, one tool along.
 */
const HERMES_ABSOLUTE_RETRY =
  "spell the directory in full from `/` and send the call again; the classifier then reads the same path the harness will write";

/**
 * A Hermes call whose effective directory this hook cannot see, as the reason it
 * is refused, or `null` when the call binds its own directory (APRV-415).
 *
 * ## The fact, observed rather than reasoned
 *
 * The live probe of APRV-398 (Hermes `main` at `118984d7`, 60 envelopes) settled
 * three things that together make this refusal necessary:
 *
 * 1. the envelope's `cwd` is the Hermes PROCESS directory (`Path.cwd()` in its
 *    payload builder), which is not where the work happens. A session launched in
 *    the scratch project wrote into `$HERMES_HOME/cache/scratch`, and a Telegram
 *    gateway session's `cwd` was the USER HOME;
 * 2. `terminal` keeps a PER-SESSION recorded working directory that a `cd` in an
 *    earlier call moves, and no field of the event reports it. The model passed
 *    no `workdir` at all on the probe's shell call;
 * 3. all four file tools resolve a RELATIVE path against that same unreported
 *    directory (`tools/file_tools_paths.py`, `_resolve_path_for_task`).
 *
 * So a call that does not state an absolute directory is the APRV-310 shape
 * across every tool on this harness: the verdict would bind bytes in one
 * directory and the harness would act in another. That is not a narrower answer
 * this runtime may reach by guessing, and `describeToolCall`'s fallback to the
 * event `cwd` — correct on Muse, where `cwd` IS the session root — would bind a
 * directory that does not even contain the work here.
 *
 * ## Why a refusal rather than a fallback, and why it is usable
 *
 * SPEC.md §11.1: ambiguity resolves to the stricter path, and a self-reported
 * field never reduces scrutiny. A relative `workdir` cannot widen anything, and
 * on this harness it cannot be narrowed into either, because there is no
 * trustworthy directory to fall back TO. The refusal carries
 * `hook-unsupported-execution-context`, the same code the Codex `Bash` refusal
 * carries, because it is the same defect — the harness did not say WHERE — and
 * the repair differs only in being available: a Hermes session repairs it
 * itself, in the next call, by naming an absolute path. That is why the reason
 * names the retry rather than describing the contract.
 *
 * The probe also watched what a blocked model does next: it retries the same
 * effect through another tool or another path. Refusing the shell tool alone
 * would have moved the work into `write_file`, which is exactly why every gated
 * tool is covered here and why an ABSENT path is refused beside a relative one.
 * A missing `path` on this harness does not mean "the workspace" the way Claude
 * Code's `Glob` does; it means that same unreported recorded directory.
 */
function hermesUnboundDirectory(input: HookInput, adapter: HarnessAdapter): string | null {
  const tool = input.toolName;
  if (tool === adapter.shellTool) {
    const key = adapter.shellCwdKey ?? "workdir";
    const declared = readString(input.toolInput, key);
    if (declared !== null && isAbsolute(declared)) return null;
    return `Hermes \`${tool}\` is refused because the call ${
      declared === null
        ? `states no \`${key}\``
        : `states a relative \`${key}\` (${JSON.stringify(declared)})`
    }, and this harness reports the effective directory nowhere else: its \`cwd\` is the Hermes process directory, while the command runs in a per-session directory that an earlier \`cd\` moves and no field of this event carries. A verdict over the command alone would bind bytes in a directory the hook cannot see. Set \`${key}\` to an absolute path — ${HERMES_ABSOLUTE_RETRY}. No policy or open window authorizes bytes whose directory the hook cannot bind`;
  }
  if (!adapter.fileTools.includes(tool) && !adapter.readTools.includes(tool)) return null;
  // Every path key the call carries, plus the `paths` array neither Hermes tool
  // sends today: a later release that added one would otherwise arrive as an
  // unbound call that reads as bound.
  const candidates = declaredPaths(input.toolInput);
  if (candidates.length === 0) {
    return `Hermes \`${tool}\` is refused because the call names no path at all. On this harness an unnamed target is not the workspace: it is the per-session recorded directory that an earlier \`cd\` moves and that no field of this event carries, and a live session's was \`$HERMES_HOME/cache/scratch\` while a gateway session's was the user's home. Name the directory or file with an absolute \`path\` — ${HERMES_ABSOLUTE_RETRY}`;
  }
  // The files a patch text names are placed the same way, both sides of a move
  // included. A unified diff's `a/x` and `b/x` are relative names too: whatever
  // strips the prefix is left with `x`. They are asked after the keys, because
  // a text does not stand in for an absolute `path`.
  const relative = [...candidates, ...patchedPaths(input.toolInput)].find((candidate) => !isAbsolute(candidate));
  if (relative === undefined) return null;
  return `Hermes \`${tool}\` is refused because the path it names is relative (${JSON.stringify(relative)}), and Hermes resolves a relative path against the per-session recorded directory that an earlier \`cd\` moves, which this event does not carry: its \`cwd\` is the Hermes process directory. The verdict and the write would name different files. Send the same call with an absolute path — ${HERMES_ABSOLUTE_RETRY}. No policy or open window authorizes a path the hook cannot place`;
}

/** The machine-readable code a Contributor-tier session is refused with. */
export const MUSE_CONTRIBUTOR_REFUSAL = "hook-muse-contributor-model";

/**
 * Refuse every tool call on a Contributor-tier model, whatever the policy says.
 *
 * Meta sells two tiers of the Muse Spark family and marks the difference in the
 * model id: a Contributor variant "trades a lower price for permission to train
 * on your prompts and completions", against a Standard variant documented as
 * never trained on. So a Contributor session discloses every file it reads, and
 * a policy that would autonomously allow a read of the workspace was not
 * written with that in mind.
 *
 * ## Why this is not a policy line
 *
 * A policy grants and withholds authority over CLASSES. This is not about the
 * class of the action; the same `read.file` is fine on one model and a
 * disclosure on another. Encoding it as policy would mean every operator's
 * `APPROVAL.md` had to name Meta's tiering to be safe, and one that did not
 * would be silently unsafe. So the adapter refuses, above the policy, and no
 * policy can widen it. That is a strictness increase only, which is the one
 * direction a hook may move a verdict on its own (SPEC §11.1 invariant 4).
 *
 * ## The self-reported field
 *
 * `model` is the harness's claim about itself, and SPEC §11.1 says a
 * self-reported field never REDUCES scrutiny. This only ever raises it: the
 * string can refuse a call, never authorize one. An absent, empty or
 * unparseable `model` is refused too, because a session that will not say what
 * it is running is exactly the one not to trust with a read.
 *
 * ## What it cannot do
 *
 * It stops tool calls. It cannot recall the prompt that was already sent — a
 * hook fires after the model has seen it — and it cannot know what the harness
 * attached as context before the first tool call. `docs/muse-hook.md` opens
 * with this, because a guard people over-trust is worse than no guard.
 */
function contributorModelRefusal(model: string | null): string | null {
  if (model === null || model.trim() === "") {
    return "the envelope names no model, and a session that will not say what it is running cannot be recognised as non-contributor";
  }
  if (model.trim().toLowerCase().includes(CONTRIBUTOR_SUFFIX.replace(/^-/u, ""))) {
    return `${model.trim()} is a Contributor-tier model: Meta trains on this tier's prompts and completions, so every file this session reads is disclosed. Refused regardless of policy; no grant widens it.`;
  }
  return null;
}

// ===========================================================================
// Hook input
// ===========================================================================

export interface HookInput {
  sessionId: string;
  /** Whether the event supplied the session id, distinct from the strict unknown bucket. */
  sessionIdPresent: boolean;
  cwd: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string | null;
  /**
   * `hook_event_name`, verbatim, or `null` when the event carries none
   * (APRV-145).
   *
   * Read at last. Until this, nothing in this module looked at it and
   * `runHarnessHook` assumed a pre-execution event unconditionally, so an
   * operator who registered this same command for the post-execution event would
   * have gated every command a second time and doubled every prompt on the
   * approver's phone.
   */
  hookEventName: string | null;
  /**
   * The model the session reports running, or `null` (APRV-350).
   *
   * Muse sends it on every event. Read for one purpose only, the contributor
   * guard, and that guard can only ever refuse: a self-reported field raises
   * scrutiny and never lowers it (SPEC §11.1). It is never logged, because it
   * is untrusted third-party text and §11.1 invariant 3 has no provenance
   * exception.
   */
  model: string | null;
  /**
   * `tool_response`, when the event carries one as an object.
   *
   * Present only on a post-execution event; the pre-execution path never reads
   * it, because the tool has not run. Its SHAPE is all that is ever read (see
   * {@link readReportedOutcome}) — never the text inside it.
   */
  toolResponse: Record<string, unknown> | null;
  /** `tool_response` verbatim, including strings, for harness-specific readers. */
  toolResponseRaw: unknown;
  /**
   * `is_interrupt`, the post-execution events' own word for "a person stopped
   * this" (APRV-303).
   *
   * `PostToolUseFailure` carries it beside `error`; `PostToolUse` carries the
   * same fact as `tool_response.interrupted`. Read only to make an outcome
   * UNREADABLE, never to establish one, so nothing about it can lower scrutiny.
   */
  interrupted: boolean;
  /**
   * `version`, when the harness states its own (APRV-227).
   *
   * Claude Code's event may carry it; Cursor's does not, and neither did any
   * Claude Code release before it. So this is a preference and never a
   * requirement: `core/harness-version.ts` falls back to `<binary> --version`
   * and then to absence, and a hook that can establish nothing records nothing.
   *
   * SELF-REPORTED, and read at all only because it cannot buy the reporter
   * anything. Nothing in this module branches on it; it reaches exactly one
   * payload field whose one reader is a doctor row that can only ADD a red
   * line, so §11.1 invariant 4 holds by construction rather than by care. A
   * harness that states a false version defeats a check that would have asked a
   * human to look, and gains no verdict it did not already have.
   */
  harnessVersion: string | null;
}

function readString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The snake_case key, or the camelCase one when the adapter speaks that
 * dialect (APRV-243).
 *
 * snake_case is read FIRST in both dialects, so an envelope carrying both
 * spellings resolves the same way for every harness and cannot be used to show
 * one command to the classifier and another to the harness.
 */
function readDialect(
  source: Record<string, unknown>,
  snake: string,
  camel: string,
  camelCase: boolean,
): unknown {
  const value = source[snake];
  if (value !== undefined) return value;
  return camelCase ? source[camel] : undefined;
}

function readDialectString(
  source: Record<string, unknown>,
  snake: string,
  camel: string,
  camelCase: boolean,
): string | null {
  const value = readDialect(source, snake, camel, camelCase);
  return typeof value === "string" && value.length > 0 ? value : null;
}

type ParsedInput = { ok: true; input: HookInput } | { ok: false; detail: string };

/**
 * Parse the PreToolUse JSON.
 *
 * Deliberately tolerant about fields the decision does not depend on and strict
 * about the two it does (`tool_name`, and `tool_input.command` for Bash). The
 * `description` field is NEVER read: it is authored by the agent being gated,
 * and a gate that read the subject's own account of its intent would be letting
 * a self-reported field reduce scrutiny (SPEC.md §11.1).
 */
function parseHookInput(raw: string, camelCase = false): ParsedInput {
  if (raw.trim().length === 0) return { ok: false, detail: "hook stdin was empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    return {
      ok: false,
      detail: `hook stdin is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, detail: "hook stdin is not a JSON object" };
  }
  const fields = parsed as Record<string, unknown>;
  const toolName = readDialectString(fields, "tool_name", "toolName", camelCase);
  if (toolName === null) {
    return {
      ok: false,
      detail: camelCase ? "hook input has no tool_name or toolName" : "hook input has no tool_name",
    };
  }
  const toolInputValue = readDialect(fields, "tool_input", "toolInput", camelCase);
  const toolInput =
    typeof toolInputValue === "object" && toolInputValue !== null && !Array.isArray(toolInputValue)
      ? (toolInputValue as Record<string, unknown>)
      : {};
  const responseValue = readDialect(fields, "tool_response", "toolResponse", camelCase);
  const sessionId = readDialectString(fields, "session_id", "sessionId", camelCase);
  return {
    ok: true,
    input: {
      // The ONE shared bucket for an unreadable session (`core/loop.ts`'s
      // `UNKNOWN_SESSION`): absence accrues faster than a readable id and never
      // slower, which is the fail-closed direction.
      sessionId: sessionId ?? UNKNOWN_SESSION,
      sessionIdPresent: sessionId !== null,
      // Grok Build sends `workspaceRoot` beside `cwd`. Only `cwd` is read:
      // the classifier resolves paths against the directory the command will
      // actually run in, and a workspace root is a different fact.
      cwd: readString(fields, "cwd") ?? "",
      toolName,
      toolInput,
      toolUseId: readDialectString(fields, "tool_use_id", "toolUseId", camelCase),
      hookEventName: readDialectString(fields, "hook_event_name", "hookEventName", camelCase),
      model: readDialectString(fields, "model", "model", camelCase),
      harnessVersion: readString(fields, "version"),
      interrupted:
        fields["is_interrupt"] === true || (camelCase && fields["isInterrupt"] === true),
      toolResponse:
        typeof responseValue === "object" && responseValue !== null && !Array.isArray(responseValue)
          ? (responseValue as Record<string, unknown>)
          : null,
      toolResponseRaw: responseValue,
    },
  };
}

// ===========================================================================
// History-rewrite refinement (APRV-108)
// ===========================================================================

/*
 * Rewriting history nobody else holds is a commit.
 *
 * `vcs.history.rewrite` exists to guard SHARED history: a force push, a rebase
 * of a branch other people have pulled, an amend of a commit that is already on
 * the remote. An agent amending its own unpublished worktree branch destroys
 * nothing anyone can observe, and pricing that at a human's attention spends the
 * audit budget SPEC.md §11 asks to protect on a non-event.
 *
 * The classifier cannot answer this, and deliberately does not try: it is pure,
 * and "is this branch published" is a fact about a checkout, not about a string.
 * So the refinement lives HERE, in the impure layer that already runs git
 * (`primaryRoot`, APRV-101), and is applied to the classifier's output rather
 * than folded into it. `classifyCommand` keeps returning `vcs.history.rewrite`
 * for these verbs, its fixture table keeps meaning what it says, and everything
 * environment-dependent is in one named step a reader can audit.
 *
 * What downgrades, and only this:
 *
 *  - the branch has NO upstream at all — nothing was ever published from it, so
 *    no rewrite of it can reach anyone else; or
 *  - the command is `git commit --amend` and HEAD is not reachable from the
 *    upstream — the one commit an amend rewrites has not been pushed.
 *
 * What never downgrades: anything push-side (`git push --force` and friends),
 * a detached HEAD, the repository's default branch, a rebase or reset whose
 * target the text does not name (a `git reset --hard HEAD~5` on a branch with an
 * upstream may well be rewriting published commits, and the text cannot say), and
 * every case where git declines to answer. Fail closed on each: a wrong
 * downgrade removes a human from a decision that needed one, and a wrong
 * `rewrite` costs one approval prompt.
 */

/**
 * Classifier rules whose rewrite is LOCAL, and so can be refined.
 *
 * `git-push-force` is deliberately absent: a push is a rewrite of the remote by
 * construction, whatever this checkout's branch state is.
 */
const LOCAL_REWRITE_RULES: readonly string[] = [
  /** `git commit --amend`. */
  "git-commit-amend",
  /** `git reset --hard`. */
  "git-reset-hard",
  /** `git rebase` / `filter-branch` / `filter-repo` (the table row's own id). */
  "git-rewrite",
];

/** The one rule whose rewritten commit is exactly HEAD. */
const AMEND_RULE = "git-commit-amend";

/** The rule name a refined segment reports, in `hook classify` and in tests. */
const REWRITE_UNPUBLISHED_RULE = "rewrite-unpublished";

const REWRITE_CLASS = "vcs.history.rewrite";
const UNPUBLISHED_CLASS = "vcs.commit.branch";

/**
 * The environment every git child of this verb receives (APRV-205).
 *
 * The hook spawns no granted command — it answers allow or deny and the harness
 * runs the command itself — so nothing here is the task's load-bearing case.
 * These git children are still children of a process holding the session's
 * credentials, and `git rev-parse` has no use for a Telegram token. Built
 * through the one helper so there is one list.
 */
function gitEnvironment(): Record<string, string> {
  return childEnvironment().env;
}

/** Trimmed stdout of a successful git command, or `null` for any failure. */
function gitOutput(cwd: string, args: readonly string[]): string | null {
  const result = spawnSync("git", [...args], { cwd, encoding: "utf8", env: gitEnvironment() });
  if (result.error !== undefined || result.status !== 0) return null;
  return result.stdout.trim();
}

/**
 * `git merge-base --is-ancestor` as three values, not two.
 *
 * Exit 0 is yes and exit 1 is no; every other exit (a missing ref, a broken
 * repository, no git at all) is `null`, which the caller reads as "stay a
 * rewrite" rather than as "no".
 */
function isAncestor(cwd: string, ancestor: string, descendant: string): boolean | null {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
    cwd,
    encoding: "utf8",
    env: gitEnvironment(),
  });
  if (result.error !== undefined) return null;
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  return null;
}

/**
 * Is this the branch a rewrite must never be quiet about?
 *
 * `main` and `master` always count, whatever the remote says, so a local-only
 * repository (and a branch someone named `main` in a scratch checkout) is
 * covered. `refs/remotes/origin/HEAD` adds the remote's own answer when it is
 * set, which is how a repository whose trunk is `develop` or `trunk` is read.
 */
function isDefaultBranch(cwd: string, branch: string): boolean {
  if (branch === "main" || branch === "master") return true;
  const head = gitOutput(cwd, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (head === null || head.length === 0) return false;
  return head.replace(/^refs\/remotes\/origin\//u, "") === branch;
}

/** How far the current branch has been published. */
type RewriteReach =
  /** Published, unreadable, default, or detached: no refinement. */
  | { kind: "shared" }
  /** The branch tracks nothing; nothing on it was ever published. */
  | { kind: "no-upstream"; branch: string }
  /** The branch tracks `upstream`, but HEAD has not reached it. */
  | { kind: "head-unpushed"; branch: string; upstream: string };

/**
 * Ask git how far the checkout at `cwd` has been published.
 *
 * Every step that cannot be answered returns `shared`, which refines nothing.
 * `for-each-ref` rather than `@{u}` on purpose: `rev-parse @{u}` exits non-zero
 * both when there is no upstream and when the repository cannot be read, and
 * those two must not collapse — one downgrades, the other must not.
 */
function rewriteReach(cwd: string): RewriteReach {
  const branch = gitOutput(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  // No git, not a repository, or a detached HEAD (which prints `HEAD`): a
  // detached rewrite has no branch whose publication could be checked.
  if (branch === null || branch.length === 0 || branch === "HEAD") return { kind: "shared" };
  if (isDefaultBranch(cwd, branch)) return { kind: "shared" };

  // Exits 0 and prints an empty line when the branch tracks nothing, so an
  // empty result is a real answer and a failure is not.
  const upstream = gitOutput(cwd, [
    "for-each-ref",
    "--format=%(upstream:short)",
    `refs/heads/${branch}`,
  ]);
  if (upstream === null) return { kind: "shared" };
  if (upstream.length === 0) return { kind: "no-upstream", branch };

  // An upstream is configured. HEAD reachable from it (or unanswerable, e.g. a
  // tracking ref that was never fetched) stays a rewrite.
  return isAncestor(cwd, "HEAD", upstream) === false
    ? { kind: "head-unpushed", branch, upstream }
    : { kind: "shared" };
}

/** A classification plus a human-readable note for every segment refined. */
export interface RefinedClassification {
  result: CommandClassification;
  /** One line per downgraded segment; empty when nothing was refined. */
  notes: string[];
}

/**
 * Downgrade local rewrites of unpublished history to `vcs.commit.branch`.
 *
 * IMPURE by design and by contract: it runs git in `cwd`. Both callers pass the
 * same directory the hook itself resolves from, so what `hook classify` prints
 * is what `hook claude-code` decides.
 */
export function refineRewrite(result: CommandClassification, cwd: string): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  const refinable = result.segments.some(
    (segment) => segment.class === REWRITE_CLASS && LOCAL_REWRITE_RULES.includes(segment.rule),
  );
  if (!refinable) return { result, notes: [] };

  const reach = rewriteReach(cwd);
  if (reach.kind === "shared") return { result, notes: [] };

  const notes: string[] = [];
  const segments = result.segments.map((segment) => {
    if (segment.class !== REWRITE_CLASS || !LOCAL_REWRITE_RULES.includes(segment.rule)) {
      return segment;
    }
    // With an upstream, only an amend is narrow enough to be sure: it rewrites
    // HEAD and nothing else. A rebase or reset names a base the text cannot
    // resolve, so it may reach commits that ARE on the upstream.
    if (reach.kind === "head-unpushed" && segment.rule !== AMEND_RULE) return segment;
    notes.push(
      reach.kind === "no-upstream"
        ? `${REWRITE_UNPUBLISHED_RULE}: branch ${reach.branch} has no upstream, so \`${segment.text}\` rewrites only unpublished history`
        : `${REWRITE_UNPUBLISHED_RULE}: HEAD is not yet on ${reach.upstream}, so \`${segment.text}\` amends only unpublished history`,
    );
    return { ...segment, class: UNPUBLISHED_CLASS, rule: REWRITE_UNPUBLISHED_RULE };
  });
  if (notes.length === 0) return { result, notes };

  const classes: string[] = [];
  for (const segment of segments) {
    if (!classes.includes(segment.class)) classes.push(segment.class);
  }
  return { result: { ok: true, segments, classes }, notes };
}

// ===========================================================================
// Scratch-delete refinement (APRV-267)
// ===========================================================================

/*
 * Where the agent's own scratch space is, and whether a delete really stays
 * inside it.
 *
 * The classifier cannot answer either question. It is pure over command text,
 * and "is this path under the scratchpad this process was allotted" is a fact
 * about a machine. So the work splits the way APRV-108's rewrite refinement
 * split: `command-class.ts` compares path segments against roots it is HANDED
 * (`ClassifierContext.scratchRoots`), and everything that needs a disk or an
 * environment lives here, in the impure layer that already runs git.
 *
 * ## What the roots are read from
 *
 * No harness exports the session scratchpad as an environment variable today.
 * Claude Code names it in the system prompt and nowhere else, and this process
 * inherits no `CLAUDE_SCRATCHPAD*` and no `TMPDIR` from it. So the roots are
 * built from what a process CAN observe:
 *
 *  - `CLAUDE_SCRATCHPAD_DIR` and `CLAUDE_CODE_SCRATCHPAD_DIR`, read if a
 *    harness ever starts exporting them, so that the day it does the rule is
 *    already narrow enough to name one session's own directory;
 *  - `os.tmpdir()`, which is where every observed scratchpad actually lives
 *    (`/private/tmp/claude-501/<project>/<session>/scratchpad` on this Mac);
 *  - the fixed platform temp roots `/tmp` and `/var/tmp`, plus `/private/tmp`
 *    on macOS, where `/tmp` is a symlink to it.
 *
 * ## Why nothing an agent controls widens the class
 *
 * SPEC.md §11.1: self-reported fields never reduce scrutiny. `os.tmpdir()`
 * reads `TMPDIR`, so a poisoned value could in principle nominate `/` and turn
 * every absolute delete into a scratch delete. Three guards close that, and
 * none of them trusts the value: a root must resolve to a real directory, must
 * clear the depth floor, and must not contain the directory the hook was
 * invoked in. A checkout is never inside its own scratch root.
 *
 * The depth floor is two path segments, so `/` and one-segment directories like
 * `/etc` are out, with the three compiled-in temp roots (`/tmp`, `/private/tmp`,
 * `/var/tmp`) exempt from it because on Linux `os.tmpdir()` IS `/tmp`, a single
 * segment. See {@link scratchRootDepthAccepted} for why that exemption cannot
 * be reached by a poisoned value.
 *
 * ## Why the second pass exists at all
 *
 * A path can be textually under a root and physically somewhere else (a symlink
 * in the middle of it), and a git checkout can live inside the temp root
 * (`/tmp/probe-clone`), where a delete destroys work rather than tidying up.
 * Neither is visible in the argv. So this pass re-reads each target, resolves
 * the nearest ancestor that exists, and TIGHTENS back to
 * `files.delete.out_of_scope` on any doubt: a target it cannot resolve, a
 * resolution that leaves the root, a `.git` at or above the target.
 */

/** The class the classifier hands over, and the one this pass falls back to. */
const OUT_OF_SCOPE_CLASS = "files.delete.out_of_scope";

/** The classifier rule whose segments this pass re-reads. */
const SCRATCH_RULE = "rm-scratch";

/** The rule a tightened segment reports. */
const SCRATCH_REJECTED_RULE = "rm-scratch-rejected";

/**
 * Environment variables a HARNESS may use to name the session scratchpad.
 *
 * None is set by any harness this runtime has seen; they are read so the rule
 * narrows the day one starts exporting it, rather than staying pinned to the
 * whole temp root forever. A value that fails any of the guards (absolute, a
 * real directory, deep enough, clear of the cwd) is ignored like any other
 * candidate.
 */
const SCRATCHPAD_ENV_NAMES: readonly string[] = [
  "CLAUDE_SCRATCHPAD_DIR",
  "CLAUDE_CODE_SCRATCHPAD_DIR",
];

/**
 * Fixed temp roots, beyond whatever `os.tmpdir()` reports.
 *
 * These are the well-known system temp directories, and the depth rule below
 * exempts them: they are compiled-in constants, not anything a caller reports.
 */
const FIXED_TEMP_ROOTS: readonly string[] = ["/tmp", "/private/tmp", "/var/tmp"];

/** Segments a root must have when it is not one of {@link FIXED_TEMP_ROOTS}. */
const MIN_ROOT_SEGMENTS = 2;

/** Non-empty path segments in `path`. */
function segmentDepth(path: string): number {
  return path.split(sep).filter((segment) => segment.length > 0).length;
}

/**
 * Is a candidate deep enough, once resolved, to stand as a scratch root?
 *
 * The depth floor is the anti-poisoning guard (SPEC.md §11.1: self-reported
 * fields never reduce scrutiny). A `TMPDIR` naming `/` resolves and exists, and
 * a root of `/` would turn every absolute delete into a scratch delete, so a
 * resolved root is refused below {@link MIN_ROOT_SEGMENTS}.
 *
 * The well-known system temp roots are the one exception, and they are one on
 * every platform: on Linux `os.tmpdir()` is `/tmp`, a single segment, and
 * refusing it would mean `files.delete.scratch` could never fire there, while
 * on macOS the same directory resolves through the `/tmp` symlink to
 * `/private/tmp` and clears the floor by accident of layout. The exemption is
 * keyed on the RESOLVED value being one of the three compiled-in names, so
 * nothing a caller reports widens it: a poisoned `TMPDIR` still has to resolve
 * to `/tmp`, `/private/tmp` or `/var/tmp` to get in, and those are roots
 * already. `/` is not among them, and every other one-segment directory
 * (`/etc`, `/home`, `/usr`) stays refused.
 */
export function scratchRootDepthAccepted(resolved: string): boolean {
  if (FIXED_TEMP_ROOTS.includes(resolved)) return true;
  return segmentDepth(resolved) >= MIN_ROOT_SEGMENTS;
}

/** `realpathSync`, or `null` for anything that does not resolve. */
function resolvedPath(candidate: string): string | null {
  try {
    return realpathSync(candidate);
  } catch {
    return null;
  }
}

/**
 * The path as the volume itself stores it (`realpathSync.native`, the
 * kernel's `realpath(3)`), or `null` where it does not resolve. The gate test
 * compares paths the way the volume does. The volume is asked, path by path,
 * not guessed from the platform: where it folds letter case or Unicode form
 * (APFS and HFS+ by default) it answers `/Users/carter/private/x` and
 * `/users/CARTER/Private/x` with the one name it holds; where it does not
 * (ext4, a case-sensitive APFS) another spelling is another entry, or none,
 * and nothing is folded.
 */
function diskPath(candidate: string): string | null {
  try {
    return realpathSync.native(candidate);
  } catch {
    return null;
  }
}

/** `path` as the volume stores its deepest existing ancestor ({@link diskPath}), the rest joined back on; `null` where nothing resolves. */
function diskLanding(path: string): string | null {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    const real = diskPath(current);
    if (real !== null) return tail.length === 0 ? real : join(real, ...tail);
    const parent = dirname(current);
    if (parent === current) return null;
    tail.unshift(basename(current));
    current = parent;
  }
}

/** A path's spellings: as given, by its real path, and as the volume stores it ({@link diskPath}). */
function pathForms(candidate: string): string[] {
  return [...new Set([candidate, resolvedPath(candidate) ?? candidate, diskPath(candidate) ?? candidate])];
}

/** Is `candidate` a strict descendant of `root`, by path segment? */
function isBelow(candidate: string, root: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(prefix) && candidate.length > prefix.length;
}

// ---------------------------------------------------------------------------
// A command word holding a slash
// ---------------------------------------------------------------------------

/**
 * The directories a command word holding a slash may name a listed program
 * from: main's own system-bin list ({@link SYSTEM_BIN_DIRS} in
 * `core/command-class.ts`: `/bin`, `/sbin`, `/usr/bin`, `/usr/sbin`,
 * `/usr/local/bin`) and Homebrew's `/opt/homebrew/bin`. ONE constant: naming
 * another set is an edit here.
 *
 * Homebrew's prefix is writable by the user who installed it on a Mac, so a
 * session running as that user can place a file there; the rule trusts it
 * anyway because a bare `rg` already runs whatever sits there through PATH,
 * and the write that would place it lands outside the workspace, where the
 * write scope judges it. HOME, the workspace, the gate root, the write roots,
 * scratch and temp are never system directories, even when one of these
 * contains them ({@link programExcludedRoots}).
 */
const SYSTEM_PROGRAM_DIRS: readonly string[] = ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/local/bin", "/opt/homebrew/bin"];

/**
 * Homebrew's Cellars, under each prefix {@link SYSTEM_PROGRAM_DIRS} names. A
 * link in `/opt/homebrew/bin` leads to `<Cellar>/<formula>/<version>/bin/
 * <name>` (`rg`, `gh`, `node`, `uv`, `pip3` on the Mac this was built on), and
 * only that shape is a program here: never an arbitrary file under `lib/`,
 * `lib/node_modules`, `share/` or `opt/` (security review 3).
 */
const SYSTEM_PROGRAM_CELLARS: readonly string[] = ["/opt/homebrew/Cellar", "/usr/local/Cellar"];

/**
 * Homebrew's keg links, under each prefix {@link SYSTEM_PROGRAM_DIRS} names:
 * `/opt/homebrew/opt/<formula>` is Homebrew's own link to
 * `../Cellar/<formula>/<version>`, so `/opt/homebrew/opt/node/bin/node` is the
 * same file `/opt/homebrew/bin/node` reaches. A word spelled exactly
 * `<keg dir>/<formula>/bin/<name>` takes the same real-file test as a word in
 * `/opt/homebrew/bin`: a regular file of the same name (or the alias row) in a
 * Cellar `<formula>/<version>/bin/`, never one under `lib/`,
 * `lib/node_modules` or `share/`. The spelled directory is
 * reached through a link in the user-writable prefix, the same trust as
 * `/opt/homebrew/bin`'s own links.
 */
const SYSTEM_PROGRAM_KEGS: readonly string[] = ["/opt/homebrew/opt", "/usr/local/opt"];

/**
 * The root's own program directories. A word spelled directly in one of them
 * is also its program when its real file lies anywhere ONLY root can write:
 * the file and every directory above it owned by uid 0 and writable by no
 * group and no other user, and so is every link and directory on the way
 * there ({@link rootHeldChain}). That is how Linux installs
 * programs a same-name file in a bin does not cover: Ubuntu 26.04's uutils
 * (`/usr/bin/cat` leads to `/usr/lib/cargo/bin/coreutils/cat`), Debian's
 * alternatives (`awk` to `/usr/bin/mawk`, `sh` to `dash`), busybox (`/bin/cat`
 * to `/bin/busybox`). The tables read the SPELLED name, as main does and as a
 * bare name reaching the same link through PATH does. Security review 3 is
 * kept: a session that is not root can place neither the link nor its file,
 * and `/usr/local/bin` and `/opt/homebrew/bin` are absent, because a user may
 * write there (Homebrew).
 */
const ROOT_PROGRAM_DIRS: readonly string[] = ["/bin", "/sbin", "/usr/bin", "/usr/sbin"];

/** The group- and other-write bits. */
const WRITABLE_BY_OTHERS = 0o022;

/** Links followed before {@link rootHeldChain} gives up (the kernel's own bound is 40). */
const ROOT_CHAIN_HOPS = 40;

/** Is this entry root's alone: owned by uid 0, and (unless a link) writable by no group or other user? */
function rootOnly(_path: string, stat: Stats): boolean {
  return stat.uid === 0 && (stat.isSymbolicLink() || (stat.mode & WRITABLE_BY_OTHERS) === 0);
}

/**
 * The file `word` runs, found by walking its spelling component by component
 * from `/` the way the kernel does, when EVERY entry crossed is root's alone
 * ({@link rootOnly}): each directory entered, each link followed (and so the
 * directory holding it), and the final regular file; and none is the agent's
 * own (`own`). Otherwise `null`. Security review of 1684cdbb (finding 7): an
 * end-only test let a root-installed link reach its file through a link or
 * directory a user could retarget. Any error answers `null`.
 */
function rootHeldChain(
  word: string,
  own: (path: string) => boolean,
  isRootOnly: (path: string, stat: Stats) => boolean = rootOnly,
): string | null {
  try {
    if (!isRootOnly("/", lstatSync("/"))) return null;
    const pending = word.split("/").filter((part) => part.length > 0);
    let at = "/";
    let hops = 0;
    while (pending.length > 0) {
      const part = pending.shift() as string;
      if (part === ".") continue;
      if (part === "..") {
        at = dirname(at);
        continue;
      }
      const next = at === "/" ? `/${part}` : `${at}/${part}`;
      if (own(next)) return null;
      const stat = lstatSync(next);
      if (!isRootOnly(next, stat)) return null;
      if (stat.isSymbolicLink()) {
        hops += 1;
        if (hops > ROOT_CHAIN_HOPS) return null;
        const target = readlinkSync(next);
        if (target.startsWith("/")) at = "/";
        pending.unshift(...target.split("/").filter((piece) => piece.length > 0));
        continue;
      }
      if (stat.isDirectory()) {
        at = next;
        continue;
      }
      return stat.isFile() && pending.length === 0 ? next : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A spelled name whose installed link leads to a file of another name, and the
 * real shapes allowed for it (security review 3: one explicit row per alias).
 * `python3`: Homebrew's `/opt/homebrew/bin/python3` leads to
 * `Cellar/python@3.N/<version>/Frameworks/Python.framework/Versions/3.N/bin/
 * python3.N`, and Debian's `/usr/bin/python3` to `/usr/bin/python3.N`.
 */
const SYSTEM_PROGRAM_ALIASES: Readonly<Record<string, { name: RegExp; inCellar: RegExp }>> = {
  python3: {
    name: /^python3\.\d+$/u,
    inCellar: /^python@3\.\d+\/[^/]+\/Frameworks\/Python\.framework\/Versions\/3\.\d+\/bin\/python3\.\d+$/u,
  },
};

/** {@link SYSTEM_PROGRAM_DIRS}, each by its real path, those that exist, once per process. */
let systemProgramDirs: readonly string[] | null = null;

/** Each of `dirs` by its real path, those that exist (`/` never). */
function realProgramDirs(dirs: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    const real = physicalPath(dir);
    if (real !== null && real !== "/" && !out.includes(real)) out.push(real);
  }
  return out;
}

/**
 * The real path the KERNEL reaches for `path`, or `null` when nothing is there.
 * Physical, unlike {@link resolvedPath}: Node's own `realpathSync` folds a `..`
 * away before it reads a link, while the kernel reads `x/..` through `x`.
 */
function physicalPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

const atOrBelow = (candidate: string, root: string): boolean => candidate === root || isBelow(candidate, root);

/**
 * Where the agent's own files live: no file there is a system program, even
 * under a system directory (a workspace placed inside `/usr/local` or
 * `/opt/homebrew` stays the workspace). Every directory the shell may start in
 * and its scratch and temp roots, the gate root, the declared write roots,
 * HOME and the process temp folder, each as spelled and by its real path. `/`
 * is never one: a shell starting at `/` would otherwise exclude every program.
 */
function programExcludedRoots(cwds: readonly string[], also: readonly string[]): string[] {
  const roots: string[] = [];
  const add = (candidate: string | undefined): void => {
    if (typeof candidate !== "string" || !isAbsolute(candidate)) return;
    for (const each of [resolvePathSegments(candidate), physicalPath(candidate), resolvedPath(candidate)]) {
      if (each !== null && each !== "/" && !roots.includes(each)) roots.push(each);
    }
  };
  for (const cwd of cwds) for (const root of resolveWriteRoots(cwd)) add(root);
  for (const cwd of cwds) add(cwd);
  for (const each of also) add(each);
  add(process.env["HOME"]);
  add(tmpdir());
  return roots;
}

/** What {@link systemProgramAt} reads beside the shell's starting directories; tests hand their own. */
export interface SystemProgramOptions {
  /** Further roots that hold the agent's own files: the gate root, the declared write roots. */
  excluded?: readonly string[];
  /** The system program directories; {@link SYSTEM_PROGRAM_DIRS} when unset. */
  dirs?: readonly string[];
  /** Homebrew's Cellars; {@link SYSTEM_PROGRAM_CELLARS} when unset. */
  cellars?: readonly string[];
  /** Homebrew's keg-link directories ({@link SYSTEM_PROGRAM_KEGS}); none when `dirs` is handed in and this is not. */
  kegs?: readonly string[];
  /**
   * The root's program directories ({@link ROOT_PROGRAM_DIRS}); none when
   * `dirs` is handed in and this is not.
   */
  rootDirs?: readonly string[];
  /**
   * Tests only: whether an entry is root's alone, in place of {@link rootOnly}
   * (a scratch tree cannot hold root's files; the real test runs on a real system).
   */
  rootOnly?: (path: string, stat: Stats) => boolean;
  /**
   * Tests only: the excluded roots, in place of {@link programExcludedRoots}
   * (which always holds HOME and the temp folder, where every scratch tree a
   * test can make lives). The hook never passes it.
   */
  ownRoots?: readonly string[];
}

/**
 * Is the command word `word` the system program its last path part names
 * (closed by four security reviews of this branch)? Only when all of these
 * hold:
 *
 * 1. It is absolute and already in normal form (`word === resolve(word)`: no
 *    `.` or `..` part, no repeated or trailing slash), so every directory the
 *    kernel walks to reach it is the spelled one (review 4). The classifier
 *    hands over only a plain literal word.
 * 2. Its directory is exactly one of {@link SYSTEM_PROGRAM_DIRS}.
 * 3. The file the kernel reaches is a regular file directly in one of those
 *    directories (by its real path), or at `<Cellar>/<formula>/<version>/bin/`
 *    ({@link SYSTEM_PROGRAM_CELLARS}), with the SAME name as spelled, or a
 *    name {@link SYSTEM_PROGRAM_ALIASES} allows for it (review 3).
 * 4. Neither the spelling nor the real path lies in {@link
 *    programExcludedRoots}: HOME, the shell's starting directories, their
 *    write and scratch roots, the gate root, the declared write roots, temp.
 *
 * A relative word is never one (reviews 1 and 2): where the shell stands when
 * it runs is not read, and no workspace link is trusted. The disk is read
 * twice, both inside the system directories: the real path of the word and
 * the kind of file there. `cwds` is read only for the excluded roots.
 */
/**
 * The real paths of this installation's own CLI entry points: the package's
 * `cli.js` and `dist/src/cli/main.js`. Read once, lazily. The native realpath
 * on both sides, so a case-insensitive volume compares one spelling.
 */
let ownGateEntries: ReadonlySet<string> | null = null;
function gateEntryPaths(): ReadonlySet<string> {
  if (ownGateEntries !== null) return ownGateEntries;
  const found = new Set<string>();
  for (const relative of ["../../../cli.js", "./main.js"]) {
    try {
      found.add(realpathSync.native(fileURLToPath(new URL(relative, import.meta.url))));
    } catch {
      // An entry point that is not on disk is not one a script can be.
    }
  }
  ownGateEntries = found;
  return found;
}

/**
 * Is a `node` script word this installation's own CLI entry point, resolved
 * by real path from EVERY directory the shell may stand in? A relative
 * directory, or one where the word reaches nothing, answers no.
 */
export function gateEntryAt(cwds: readonly string[]): (script: string) => boolean {
  return (script) => {
    if (cwds.length === 0 || /[$`*?{}\\~]/u.test(script)) return false;
    const own = gateEntryPaths();
    return cwds.every((dir) => {
      if (!isAbsolute(dir)) return false;
      try {
        return own.has(realpathSync.native(resolvePathSegments(dir, script)));
      } catch {
        return false;
      }
    });
  };
}

export function systemProgramAt(cwds: readonly string[], options: SystemProgramOptions = {}): (word: string) => boolean {
  const memo = new Map<string, boolean>();
  let excluded: string[] | null = null;
  let spelledDirs: readonly string[] | null = null;
  let realDirs: readonly string[] | null = null;
  let cellars: readonly string[] | null = null;
  let rootDirs: readonly string[] | null = null;
  let kegs: readonly string[] | null = null;
  const own = (path: string): boolean => {
    excluded ??=
      options.ownRoots === undefined
        ? programExcludedRoots(cwds, options.excluded ?? [])
        : options.ownRoots.flatMap((root) => [resolvePathSegments(root), physicalPath(root) ?? root]);
    return excluded.some((root) => atOrBelow(path, root));
  };
  /** Is `real` a file of the spelled `name` (or an allowed alias) directly in a system bin, or in a Cellar formula's bin? */
  const isProgram = (real: string, name: string): boolean => {
    realDirs ??= options.dirs === undefined ? (systemProgramDirs ??= realProgramDirs(SYSTEM_PROGRAM_DIRS)) : realProgramDirs(options.dirs);
    cellars ??= realProgramDirs(options.cellars ?? SYSTEM_PROGRAM_CELLARS);
    const realName = basename(real);
    const alias = SYSTEM_PROGRAM_ALIASES[name];
    const named = realName === name || (alias !== undefined && alias.name.test(realName));
    if (!named) return false;
    if (realDirs.includes(dirname(real))) return true;
    for (const cellar of cellars) {
      if (!isBelow(real, cellar)) continue;
      const inside = real.slice(cellar.length + 1);
      if (/^[^/]+\/[^/]+\/bin\/[^/]+$/u.test(inside)) return true;
      if (alias !== undefined && alias.inCellar.test(inside)) return true;
    }
    return false;
  };
  return (word) => {
    if (!isAbsolute(word) || word !== resolvePathSegments(word)) return false;
    // A pattern or an expansion the shell would still make: never looked up.
    if (/[$`*?{}\\~]/u.test(word) || /\[.*\]/u.test(word)) return false;
    const known = memo.get(word);
    if (known !== undefined) return known;
    let answer = false;
    spelledDirs ??= [...new Set((options.dirs ?? SYSTEM_PROGRAM_DIRS).map((dir) => resolvePathSegments(dir)))];
    rootDirs ??= (options.rootDirs ?? (options.dirs === undefined ? ROOT_PROGRAM_DIRS : [])).map((dir) => resolvePathSegments(dir));
    kegs ??= (options.kegs ?? (options.dirs === undefined ? SYSTEM_PROGRAM_KEGS : [])).map((dir) => resolvePathSegments(dir));
    // `<keg dir>/<formula>/bin/<name>`: exactly one formula part (rule 1 already refused `.`, `..` and patterns).
    const inKeg = basename(dirname(word)) === "bin" && kegs.includes(dirname(dirname(dirname(word))));
    if ((spelledDirs.includes(dirname(word)) || inKeg) && !own(word)) {
      const real = physicalPath(word);
      const rootHeld = (): boolean => rootHeldChain(word, own, options.rootOnly ?? rootOnly) === real;
      if (real !== null && !own(real) && (isProgram(real, basename(word)) || (rootDirs.includes(dirname(word)) && rootHeld()))) {
        try {
          answer = statSync(real).isFile();
        } catch {
          answer = false;
        }
      }
    }
    memo.set(word, answer);
    return answer;
  };
}

/**
 * The scratch roots this process may vouch for, resolved and guarded.
 *
 * `cwd` is the directory the hook itself resolved from; a candidate containing
 * it is discarded, because a root that swallowed the checkout would make every
 * delete in the repository a scratch delete.
 */
export function resolveScratchRoots(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const resolvedCwd = resolvedPath(cwd) ?? cwd;
  const candidates: string[] = [];
  for (const name of SCRATCHPAD_ENV_NAMES) {
    const value = env[name];
    if (typeof value === "string" && value.length > 0) candidates.push(value);
  }
  candidates.push(tmpdir(), ...FIXED_TEMP_ROOTS);

  const roots: string[] = [];
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue;
    const resolved = resolvedPath(candidate);
    if (resolved === null) continue;
    if (!scratchRootDepthAccepted(resolved)) continue;
    if (resolved === resolvedCwd || isBelow(resolvedCwd, resolved)) continue;
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

/**
 * Is there a `.git` at `target` or above it, stopping at `root`?
 *
 * `root` itself is checked too: a checkout whose top IS a scratch root would
 * otherwise hide from the walk. Any filesystem error answers `true`, because an
 * unreadable directory is not one this pass may vouch for.
 */
function insideCheckout(target: string, root: string): boolean {
  let at = target;
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      if (existsSync(join(at, ".git"))) return true;
    } catch {
      return true;
    }
    if (at === root) return false;
    const up = dirname(at);
    if (up === at) return true;
    at = up;
  }
  return true;
}

/**
 * Does this one target survive the physical checks?
 *
 * The target itself may or may not exist, so the nearest EXISTING ancestor is
 * resolved and the unresolved tail re-appended. A symlink anywhere in that
 * ancestor chain therefore cannot smuggle the path out of the root, which is
 * the escape the pure half cannot see.
 */
function targetStaysInScratch(target: string, roots: readonly string[]): boolean {
  let existing = target;
  const tail: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(existing)) break;
    const up = dirname(existing);
    if (up === existing) return false;
    tail.unshift(basename(existing));
    existing = up;
  }
  const resolved = resolvedPath(existing);
  if (resolved === null) return false;
  const full = tail.length === 0 ? resolved : join(resolved, ...tail);
  const root = roots.find((candidate) => isBelow(full, candidate));
  if (root === undefined) return false;
  return !insideCheckout(full, root);
}

/**
 * Tighten `files.delete.scratch` back to `files.delete.out_of_scope` wherever
 * the disk disagrees with the text.
 *
 * IMPURE by design and by contract, exactly as {@link refineRewrite} is: it
 * stats paths. It only ever moves a segment toward the stricter class, so a
 * caller that skipped it would never be MORE permissive than one that runs it,
 * which is what lets `hook classify` and `hook claude-code` share it without
 * either becoming the authority.
 */
export function refineScratchDelete(
  result: CommandClassification,
  roots: readonly string[],
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  if (!result.segments.some((segment) => segment.rule === SCRATCH_RULE)) {
    return { result, notes: [] };
  }

  const notes: string[] = [];
  const segments = result.segments.map((segment) => {
    if (segment.rule !== SCRATCH_RULE) return segment;
    const reject = (detail: string): ClassifiedSegment => {
      notes.push(`${SCRATCH_REJECTED_RULE}: ${detail}`);
      return { ...segment, class: OUT_OF_SCOPE_CLASS, rule: SCRATCH_REJECTED_RULE };
    };
    const words = commandSegmentWords(segment.text);
    const parsed = words === null ? undefined : words[0];
    // The classifier read this segment a moment ago, so a parse that disagrees
    // here is two reads of the same bytes disagreeing. Fail closed.
    if (parsed === undefined) {
      return reject(`\`${segment.text}\` could not be re-read, so it stays ${OUT_OF_SCOPE_CLASS}`);
    }
    const targets = parsed.args.filter((arg) => !arg.startsWith("-") || arg === "-");
    if (targets.length === 0) {
      return reject(`\`${segment.text}\` names no target, so it stays ${OUT_OF_SCOPE_CLASS}`);
    }
    const escaped = targets.find((target) => !targetStaysInScratch(target, roots));
    if (escaped === undefined) return segment;
    return reject(
      `${escaped} does not resolve to a path inside a scratch root clear of any git checkout, so \`${segment.text}\` stays ${OUT_OF_SCOPE_CLASS}`,
    );
  });
  if (notes.length === 0) return { result, notes };

  const classes: string[] = [];
  for (const segment of segments) {
    if (!classes.includes(segment.class)) classes.push(segment.class);
  }
  return { result: { ok: true, segments, classes }, notes };
}

// ===========================================================================
// Read scope, the disk half (APRV-347)
// ===========================================================================

/**
 * ## Why reads need a second pass too
 *
 * The pure classifier can settle an ABSOLUTE read target against the roots and
 * nothing else. `cat ../other/secrets`, `grep -r needle ./link-to-elsewhere`
 * and a bare `ls` all mean something only once a working directory and the
 * filesystem's own links are in hand, and those are exactly the spellings an
 * agent reaches for. So the read rule has the same two-part shape the delete
 * rule has: the text decides what text can decide, and this pass — which
 * resolves against the hook's OWN directory, follows links, and answers `null`
 * for anything it cannot resolve — tightens `read.shell` back to
 * `read.file.out_of_scope`.
 *
 * It only ever moves a segment toward the stricter class. A caller that skipped
 * it would be no more permissive than one that runs it, which is what lets
 * `hook classify` and `hook <harness>` share it without either becoming the
 * authority.
 */

/** The rule a read tightened by this pass reports. */
const READ_SCOPE_REJECTED_RULE = "read-out-of-scope-resolved";

/**
 * The read roots this process may vouch for, resolved.
 *
 * The gate root is the directory the hook resolved its POLICY from, never the
 * harness-supplied `cwd`: a scope the subject of the gate could choose is not a
 * scope (SPEC.md §11.1, self-reported fields never reduce scrutiny). The
 * scratchpad and temp roots are the ones `resolveScratchRoots` already computes
 * and already guards, so the two rules cannot disagree about where the agent's
 * own scratch is. `declared` is `read_scope.roots` out of the loaded policy,
 * which may only widen this set.
 */
export function resolveReadRoots(
  cwd: string,
  gateRoot: string,
  declared?: readonly string[],
): string[] {
  const roots = effectiveReadRoots({
    gateRoot: resolvedPath(gateRoot) ?? gateRoot,
    systemRoots: resolveScratchRoots(cwd),
    ...(declared === undefined ? {} : { declared }),
  });
  const out: string[] = [];
  for (const root of roots) {
    const resolved = resolvedPath(root) ?? root;
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

/**
 * Where this target really is, or `null` when nothing can say.
 *
 * The same walk `targetStaysInScratch` does, and for the same reason: the file
 * may not exist yet (or at all), so the nearest EXISTING ancestor is resolved
 * and the unresolved tail re-appended. A symlink anywhere in that chain
 * therefore cannot smuggle a read out of the root, which is the escape the pure
 * half cannot see.
 */
function resolvedReadTarget(target: string, cwd: string): string | null {
  let existing = isAbsolute(target) ? target : resolvePathSegments(cwd, target);
  const tail: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(existing)) break;
    const up = dirname(existing);
    if (up === existing) return null;
    tail.unshift(basename(existing));
    existing = up;
  }
  const resolved = resolvedPath(existing);
  if (resolved === null) return null;
  return tail.length === 0 ? resolved : join(resolved, ...tail);
}

/**
 * Tighten a `read.shell` segment to `read.file.out_of_scope` wherever the disk
 * disagrees with the text.
 *
 * IMPURE by design and by contract. `roots` empty means the caller asked for no
 * read scoping at all, and every segment is returned untouched — the same
 * "absent yields today's answer" the classifier context promises.
 */
export function refineReadScope(
  result: CommandClassification,
  roots: readonly string[],
  cwd: string,
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  if (roots.length === 0) return { result, notes: [] };
  if (!result.segments.some((segment) => segment.class === "read.shell")) {
    return { result, notes: [] };
  }

  const notes: string[] = [];
  const segments = result.segments.map((segment) => {
    if (segment.class !== "read.shell") return segment;
    const words = commandSegmentWords(segment.text);
    const parsed = words === null ? undefined : words[0];
    // APRV-522 (S2): the paths the segment opens through `<`, which are reads
    // whatever the binary is, and the only reads of a bare `< file` segment.
    const redirected = commandSegmentShapes(segment.text)?.[0]?.reads ?? [];
    if (parsed === undefined && redirected.length === 0) return segment;
    const positionals =
      parsed === undefined ? [] : parsed.args.filter((arg) => !arg.startsWith("-") || arg === "-");
    const declaredTargets =
      parsed === undefined ? null : readTargetsOf(parsed.bin, positionals, parsed.args);
    if (declaredTargets === null && redirected.length === 0) return segment;
    // No operand is not "no read": `ls`, `find` and a piped `grep needle` all
    // read the working directory, so the working directory is what is checked.
    const targets = [
      ...(declaredTargets === null ? [] : declaredTargets.length === 0 ? ["."] : declaredTargets),
      ...redirected,
    ];

    const reject = (path: string, detail: string): ClassifiedSegment => {
      notes.push(`${READ_SCOPE_REJECTED_RULE}: ${detail}`);
      return {
        ...segment,
        class: READ_OUT_OF_SCOPE_CLASS,
        rule: READ_SCOPE_REJECTED_RULE,
        path,
      };
    };

    for (const target of targets) {
      const resolved = resolvedReadTarget(target, cwd);
      if (resolved === null) {
        return reject(
          target,
          `${target} does not resolve to any path this hook can see, so \`${segment.text}\` is ${READ_OUT_OF_SCOPE_CLASS}`,
        );
      }
      if (!isInReadScope(resolved, roots)) {
        return reject(
          resolved,
          `${target} resolves to ${resolved}, which is outside the read scope (${renderReadRoots(roots)}), so \`${segment.text}\` is ${READ_OUT_OF_SCOPE_CLASS}`,
        );
      }
    }
    return segment;
  });
  if (notes.length === 0) return { result, notes };

  const classes: string[] = [];
  for (const segment of segments) {
    if (!classes.includes(segment.class)) classes.push(segment.class);
  }
  return { result: { ok: true, segments, classes }, notes };
}

// ===========================================================================
// Credential reads, the disk half (APRV-522)
// ===========================================================================

/** The rule a credential read found by resolving its path reports. */
export const CREDENTIAL_RESOLVED_RULE = "credential-path-resolved";

/**
 * A shell word with the variables this hook can know expanded (APRV-445
 * refutation B2; shared since APRV-522 by the Hermes pass and the credential
 * pass, so the two expand alike).
 *
 * `$HERMES_HOME` / `${HERMES_HOME}` expand to `APPROVAL_HERMES_HOME`, else
 * `HERMES_HOME`, from this process's environment; `~`, `$HOME` and `${HOME}`
 * to `HOME`. `unresolved` is set while any `$` or backtick is left.
 *
 * `landingUnknown` (APRV-522 fix round 1, M-C) is set when the word opens with
 * a tilde prefix this hook does not expand (`~+`, `~-`, `~name`, or a bare `~`
 * with no `HOME`). Where such a word lands is unknown, so callers fail closed
 * on it rather than judge its text. Fix round 2 adds the variable spellings of
 * the same directories: `$OLDPWD` (what `~-` names) and the directory stack
 * (`$DIRSTACK`, zsh's `$dirstack`). An earlier `cd` or `pushd` in the same
 * command sets them, so they are as unknown as `~-` and must not be judged by
 * their unexpanded text.
 */
function expandHookWord(
  word: string,
  env: NodeJS.ProcessEnv,
): { text: string; hermesUnknown: boolean; unresolved: boolean; landingUnknown: boolean } {
  const hermesHome = env["APPROVAL_HERMES_HOME"] ?? env["HERMES_HOME"] ?? null;
  const home = env["HOME"] ?? null;
  let text = word;
  let hermesUnknown = false;
  let landingUnknown = false;
  const hermesRef = /^\$(?:\{HERMES_HOME\}|HERMES_HOME)(?=\/|$)/u;
  if (hermesRef.test(text)) {
    if (hermesHome !== null && hermesHome.length > 0) text = text.replace(hermesRef, hermesHome);
    else hermesUnknown = true;
  }
  const homeRef = /^(?:~|\$\{HOME\}|\$HOME)(?=\/|$)/u;
  if (homeRef.test(text)) {
    if (home !== null && home.length > 0) text = text.replace(homeRef, home);
    else landingUnknown = true;
  }
  if (text.startsWith("~")) landingUnknown = true;
  if (/^\$\{?(?:OLDPWD|DIRSTACK|dirstack)(?![A-Za-z0-9_])/u.test(text)) landingUnknown = true;
  return {
    text,
    hermesUnknown,
    unresolved: hermesUnknown || landingUnknown || /[$`]/u.test(text),
    landingUnknown,
  };
}

/**
 * Is a `cd`/`pushd` operand one whose landing the hook can name? (APRV-522 fix
 * round 1, M-B.) A relative operand that does not open with `.` or `..` is
 * looked up through `CDPATH` first, and the shell's `CDPATH` (set in its
 * profile, inherited, or assigned on the line) is not visible here, so only an
 * absolute operand, `.`, `..`, `./…` and `../…` land where they are spelled.
 * POSIX `cd` and bash both skip `CDPATH` for those.
 */
function cdOperandLandsAsSpelled(text: string): boolean {
  return (
    isAbsolute(text) || text === "." || text === ".." || text.startsWith("./") || text.startsWith("../")
  );
}

/** What a `cd` or `pushd` names; see {@link cdTarget}. */
type CdTarget = { kind: "home" } | { kind: "unknown" } | { kind: "dir"; word: string };

/**
 * What a `cd` or `pushd` names, read the way bash and zsh read its argv
 * (APRV-522 fix round 2, the path-parser differential). Shared by the
 * credential pass and the Hermes pass.
 *
 * Only the options that leave the landing where the operand says (`-L`, `-P`,
 * bash's `-e`, zsh's `-q` and `-s`) may come before the operand, and `--`
 * ends them. Everything else leaves the landing unknown:
 *
 * - any other option: zsh's `-N` directory-stack form, bash's `-@` (a file's
 *   extended-attribute view), and options this hook does not know;
 * - an operand opening with `-` or `+` (after `--` as well), `-` itself, and
 *   an empty operand. Before this round `cd -- -x` was read as a bare `cd`
 *   (the home directory), and zsh's `+N` as a relative directory name;
 * - two or more operands: zsh's `cd OLD NEW` substitutes NEW for OLD in the
 *   current directory's path, which can name any directory at all;
 * - an assignment prefix (`CDPATH=`, `HOME=` or any other; fix round 1, M-B).
 *
 * No operand is the home directory for `cd`, and unknown for `pushd`, which
 * swaps the top of a stack this hook never saw.
 */
function cdTarget(bin: string, args: readonly string[], assignments: readonly string[]): CdTarget {
  if (assignments.length > 0) return { kind: "unknown" };
  let at = 0;
  for (; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      at += 1;
      break;
    }
    if (arg === "-" || !arg.startsWith("-")) break;
    if (!/^-[LPeqs]+$/u.test(arg)) return { kind: "unknown" };
  }
  const operands = args.slice(at);
  if (operands.length === 0) return bin === "cd" ? { kind: "home" } : { kind: "unknown" };
  const word = operands[0] as string;
  if (operands.length > 1 || word.length === 0 || /^[-+]/u.test(word)) return { kind: "unknown" };
  return { kind: "dir", word };
}

/**
 * The segments of a relative word, case folded, once per way the word may
 * split (APRV-522 fix round 2): on `/` and `\` both, which is how the
 * credential rows split, and on `/` alone when the word holds a backslash,
 * which is how the kernel splits on macOS and Linux. `null` when any
 * splitting holds a `..`: under a directory a `CDPATH` lookup may have chosen,
 * a `..` cannot be resolved, lexically or physically, since the kernel climbs
 * from wherever a symlink inside that unknown directory points.
 */
function steeredSegments(text: string): string[][] | null {
  const splittings = [text.split(/[/\\]+/u)];
  if (text.includes("\\")) splittings.push(text.split(/\/+/u));
  const out: string[][] = [];
  for (const raw of splittings) {
    const segments = raw.filter((segment) => segment.length > 0 && segment !== ".").map(foldNameLower);
    if (segments.includes("..")) return null;
    out.push(segments);
  }
  return out;
}

/**
 * A name the credential rows treat as credential material directly below a
 * home: `keys`, `vault*`, `env` and `env.*` below the approval home, `.env`,
 * `.env.*` and `auth.json` below a Hermes or profile home ({@link isCredentialPath}).
 */
function credentialHomeChild(segment: string): boolean {
  return (
    segment === "keys" ||
    segment.startsWith("vault") ||
    segment === "env" ||
    segment.startsWith("env.") ||
    segment === ".env" ||
    segment.startsWith(".env.") ||
    segment === "auth.json"
  );
}

/** The most directories a `CDPATH` lookup may have chosen that the pass tracks before it fails closed. */
const STEERED_TAIL_CAP = 64;
/** The most glob segments a word under such a directory may carry before it fails closed. */
const STEERED_GLOB_CAP = 3;

/** The basenames of the Hermes home this process is configured with, case folded. */
function configuredHermesNames(env: NodeJS.ProcessEnv): string[] {
  const names: string[] = [];
  for (const value of [env["APPROVAL_HERMES_HOME"], env["HERMES_HOME"]]) {
    if (value === undefined || value.length === 0) continue;
    const name = foldNameLower(basename(value));
    if (name.length > 0 && name !== "." && name !== ".." && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Could `<unknown prefix>/<tail>/<word>` name credential material or a gate
 * home? (APRV-522 fix round 2: the narrowed M-B rule.)
 *
 * `tail` is the operand of a `cd` a `CDPATH` lookup may have steered (and of
 * any `cd` after it), so the directory the word is read from ends in `tail`
 * below a prefix this hook cannot know. The word is a credential read when:
 *
 * - the operand carries a name the credential rows give to credential
 *   material below a home (`keys`, `vault*`, `env*`, `.env*`, `auth.json`):
 *   the unknown prefix may be that home;
 * - the joined path matches a credential row as written, or once the unknown
 *   prefix is taken to be an approval home, a Hermes home or a profiles
 *   directory (so the operand's first segment is a profile name);
 * - the word, read from the operand's directory taken as a Hermes or profile
 *   home of any name, reaches a credential file there (`.env*`, `auth.json`,
 *   or `profiles/<name>/` followed by one);
 * - the path ends in a gate home's name (`.approval`, `.hermes`, the
 *   configured Hermes home's basename) or in `profiles/<name>`.
 *
 * A configured Hermes home's basename is also judged as `.hermes`. A glob
 * segment is judged as every representative name it matches, the way
 * {@link globCouldNameCredential} judges a pattern whose directory is unknown;
 * past {@link STEERED_GLOB_CAP} glob segments, or for a recursive `**`, the
 * answer is yes. Everything else keeps its normal class: a file below a home
 * that is not credential material (`.hermes/skills/…`) is ordinary work, as
 * it is when the directory is known.
 */
function steeredReadCouldNameCredential(
  tail: readonly string[],
  word: readonly string[],
  hermesNames: readonly string[],
): boolean {
  if (tail.some((segment) => credentialHomeChild(segment))) return true;
  const homeNames = [".approval", ".hermes", ...hermesNames];
  const representatives = [
    ".env", ".env.local", "auth.json", "env", "env.local", "vault", "vault.enc", "keys", "profiles", "p", ...homeNames,
  ];
  let spellings: string[][] = [[]];
  let globs = 0;
  for (const segment of word) {
    let alternatives = [segment];
    if (hasGlobChars(segment)) {
      globs += 1;
      if (globs > STEERED_GLOB_CAP || segment.includes("**")) return true;
      const pattern = globPattern(segment);
      const matched = representatives.filter((name) => pattern.test(name));
      if (matched.length > 0) alternatives = matched;
    }
    spellings = spellings.flatMap((head) => alternatives.map((alternative) => [...head, alternative]));
  }
  for (const spelled of spellings) {
    const written = [...tail, ...spelled];
    const mapped = written.map((segment) => (hermesNames.includes(segment) ? ".hermes" : segment));
    for (const segments of [written, mapped]) {
      const joined = segments.join("/");
      for (const prefix of ["", ".approval/", ".hermes/", ".hermes/profiles/"]) {
        if (isCredentialPath(`${prefix}${joined}`)) return true;
      }
      const below = segments.slice(tail.length).join("/");
      if (below.length > 0 && isCredentialPath(`.hermes/${below}`)) return true;
      const last = segments[segments.length - 1];
      if (last !== undefined && homeNames.includes(last)) return true;
      if (segments.length >= 2 && segments[segments.length - 2] === "profiles") return true;
    }
  }
  return false;
}

/**
 * Where the KERNEL lands `text` opened from `from` (APRV-522): each component
 * in turn, a symlink followed as soon as it is met, so a `..` after a
 * symlinked directory climbs from where the link points, not from the link's
 * own parent. {@link canonicalPath}
 * resolves `..` lexically first, which is the reading a shell's own `cd`
 * takes; both readings are judged.
 */
export function physicalLanding(from: string, text: string): string {
  return remembered(diskMemo?.physical, `${from}\u0000${text}`, () => physicalLandingOnDisk(from, text));
}

function physicalLandingOnDisk(from: string, text: string): string {
  let current = isAbsolute(text) ? sep : from;
  // An ancestor that does not exist stays as spelled.
  current = realpathOrNull(current) ?? current;
  // The components below the first one that does not resolve, as names.
  // Nothing under a path that does not resolve can resolve, so they are not
  // looked up: each lookup joined and resolved the whole path so far, which
  // made a word of n components cost n squared (a 100 KB word of `b/` took
  // over a minute, past the harness's own limit on this hook).
  const below: string[] = [];
  // Fix round 2 (path-parser differential): the kernel's separator. On macOS
  // and Linux a backslash is a character of a name, never a place to climb a
  // `..` from; the credential rows still split on both (stricter).
  for (const component of text.split(KERNEL_SEPARATORS)) {
    if (component.length === 0 || component === ".") continue;
    if (component === "..") {
      if (below.length > 1) below.pop();
      // The last name below `current`: its parent is `current`, spelled the
      // way joining and climbing spells it.
      else if (below.length === 1) current = dirname(join(current, below.pop() as string));
      else current = dirname(current);
      continue;
    }
    if (below.length > 0) {
      below.push(component);
      continue;
    }
    const real = realpathOrNull(join(current, component));
    if (real === null) below.push(component);
    else current = real;
  }
  return below.length === 0 ? current : join(current, below.join(sep));
}

/**
 * `realpathSync`, or `null` where it throws: through the call's
 * {@link DiskMemo} while one is live, so each directory is resolved once for
 * all its entries (the cp/mv cost line: a copy FROM a 2,000-character `[` run
 * reads every entry of the directory, and {@link physicalLanding} resolved
 * each entry's every ancestor again, about 2,000 `realpathSync` calls a
 * call). The memo's answer is `realpathSync`'s ({@link memoDiskReads}).
 */
function realpathOrNull(path: string): string | null {
  return memoReadsFor(path, DIRECT_DISK).realpath(path);
}

/**
 * The call's memo for `path` while one is live, else `disk`. Only for a path
 * no longer than {@link MAX_LANDING_BYTES}, the bound the write pass puts on
 * every path it hands the memo: the memo resolves a path through its parent's
 * answer, one call a component, so a longer word (100 KB of `b/`) would
 * overflow the stack. Such a path asks the disk as before.
 */
function memoReadsFor(path: string, disk: DiskReads): DiskReads {
  return diskMemo !== null && path.length <= MAX_LANDING_BYTES ? diskMemo.reads : disk;
}

/**
 * The words of a `{a,b}` brace list, expanded the way bash expands one before
 * anything else sees the word (APRV-522), or `[text]` when it carries none.
 * Bounded: past {@link BRACE_WORD_CAP} words it answers `null`, and the caller
 * fails closed (APRV-522 fix round 1, M-D): the unexpanded spelling never
 * matches a credential row, so a dropped word would be a read never judged.
 */
function braceWords(text: string): string[] | null {
  const open = text.indexOf("{");
  if (open === -1) return [text];
  let depth = 0;
  const commas: number[] = [];
  let close = -1;
  for (let at = open; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        close = at;
        break;
      }
    } else if (ch === "," && depth === 1) commas.push(at);
  }
  if (close === -1) return [text];
  const head = text.slice(0, open);
  const tail = text.slice(close + 1);
  const body = text.slice(open + 1, close);
  let parts: string[];
  if (commas.length > 0) {
    parts = [];
    let start = open + 1;
    for (const comma of [...commas, close]) {
      parts.push(text.slice(start, comma));
      start = comma + 1;
    }
  } else {
    const sequence = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])$/u.exec(body);
    if (sequence === null) {
      const rests = braceWords(tail);
      if (rests === null || rests.length > BRACE_WORD_CAP) return null;
      return rests.map((rest) => `${head}{${body}}${rest}`);
    }
    const [from, to] = [sequence[1] as string, sequence[2] as string];
    const numeric = /^-?\d+$/u.test(from) && /^-?\d+$/u.test(to);
    const a = numeric ? Number(from) : from.charCodeAt(0);
    const b = numeric ? Number(to) : to.charCodeAt(0);
    parts = [];
    for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? 1 : -1) {
      parts.push(numeric ? String(v) : String.fromCharCode(v));
      if (parts.length > BRACE_WORD_CAP) return null;
    }
  }
  const out: string[] = [];
  for (const part of parts) {
    const rests = braceWords(`${part}${tail}`);
    if (rests === null) return null;
    for (const rest of rests) {
      out.push(`${head}${rest}`);
      if (out.length > BRACE_WORD_CAP) return null;
    }
  }
  return out;
}

/** The separators the kernel splits a path on: `/`, and `\` on Windows only. */
const KERNEL_SEPARATORS: RegExp = process.platform === "win32" ? /[/\\]+/u : /\/+/u;

/** The most words {@link braceWords} expands before it fails closed. */
const BRACE_WORD_CAP = 64;
/** The deepest `$(…)` or shell-script nesting the credential pass walks. */
const SUBSTITUTION_DEPTH_CAP = 8;

/**
 * A word opening with `${NAME:-default}` (or `-`, `:=`, `=`) for a variable
 * this hook expands, as both words it may become (APRV-522): the variable,
 * which wins when it is set in the shell that runs the command, and the
 * default, which wins when it is not. The hook cannot see that shell's
 * environment, so both are judged.
 */
function parameterSpellings(word: string): string[] {
  const match = /^\$\{(HERMES_HOME|HOME|PWD):?[-=]([^}]*)\}/u.exec(word);
  if (match === null) return [word];
  const rest = word.slice(match[0].length);
  return [word, `$${match[1] as string}${rest}`, `${match[2] as string}${rest}`];
}

/**
 * Builtins and utilities whose words are never opened as files (APRV-522), so
 * the credential pass does not resolve them: printing a credential file's NAME
 * into a note opens nothing (the L-e rule of the Hermes pass). The pure classifier still
 * judges their words as written, which is the stricter text answer.
 */
const NON_OPENING_BINS: ReadonlySet<string> = new Set([
  "echo", "printf", "test", "[", "[[", "true", "false", "type", "which", "pwd",
  "basename", "dirname", "realpath", "readlink", "export", "unset", "alias",
  "sleep", "read", "local", "declare", "typeset", "readonly", "shift", "exit", "return",
]);
/** Of those, the ones whose words reach a pipe's next command as text. */
const PRINTING_BINS: ReadonlySet<string> = new Set(["echo", "printf"]);

/**
 * A first character the shell may still expand into something else (a
 * parameter, a substitution, a tilde, an escape, a glob or extended glob, a
 * brace list, zsh's `=cmd`, `^`, `<N-M>` and `(a|b)` patterns, a process
 * substitution), so the value curl finally receives may open with `@`. A
 * leading `-` is here too: a word this walk takes for a value may be an option
 * curl reads instead (`-K.env`), because the walk does not know every option
 * that takes a value.
 */
const CURL_VALUE_UNKNOWN_OPENING = /^[\s\-$`~\\*?[\]{}()!+^<>=#%|&;'"]/u;

/** Is this option value one curl (or wget) sends as written and never opens? */
function curlValueSentAsWritten(value: string, opensFileWithAt: boolean): boolean {
  if (value.length === 0) return false;
  // curl reads `-H @FILE` as a file of headers and `--url @FILE` (8.13+) as a
  // file of URLs. wget has no such spelling; the rule is the same anyway.
  if (opensFileWithAt && value.startsWith("@")) return false;
  if (CURL_VALUE_UNKNOWN_OPENING.test(value)) return false;
  // A `file:` URL opens a local file. Which file it reads is the network
  // classifier's to say, never this pass's; such a value keeps the judgement
  // it had, and a header that opens `file:` is judged with it, since the walk
  // may have taken a positional URL for a header value.
  return !/^file:/iu.test(value);
}

/**
 * The curl and wget option values that are not file reads (EDGEOS-BLOCK,
 * APRV-533), taken out of the argv the credential pass judges.
 *
 * Every resident box runs its terminal in `$HERMES_HOME`, which holds
 * credential material, and the pass reads a word with an unexpanded `$` as a
 * read of the directory it may land in. So a header carrying `$EDGEOS_API_KEY`
 * and a `--url "${EDGEOS_API_BASE:-…}/…"` were each a credential read there.
 * curl opens neither: it reads a header from a file only for `-H @FILE`, and a
 * URL from a file only for `--url @FILE`. What is taken out:
 *
 * - curl's `-H`/`--header` value (separate, or attached as `-HVALUE`) and
 *   wget's `--header` value (separate, or `--header=VALUE`), when it opens
 *   with neither `@` nor a character the shell may still expand
 *   ({@link CURL_VALUE_UNKNOWN_OPENING}). `-H "$X"` and `-H @"$F"` are judged
 *   as before: the expansion may open with `@`.
 * - curl's `--url` value under the same rule, and additionally only when it
 *   holds no unexpanded span, or names a literal scheme other than `file:`
 *   before its first one (`https://h/${P}`).
 * - curl's `--url` value opening with an unexpanded span moves to
 *   `spannedUrls`, which the caller judges as the path an `@` or `file:`
 *   expansion would read; a value whose last component is the span (`"$U"`)
 *   stays a read of the working directory, as before.
 *
 * Everything else stays: every other option (`-d`, `--data*`, `-F`, `-T`,
 * `-K`, `-o`, `-b`, `-c`, `--cacert`, `--cert`, `--key`, `-E`,
 * `--netrc-file`, `--proxy-header`, `--variable`, …), a short-option cluster
 * ending in `H` (`-sH`), curl's `--header=…` (curl takes no `=` spelling), and
 * every word after `--`. The pure classifier's text rule
 * ({@link credentialReadWords}) still reads every one of these words.
 */
function curlValuesNotRead(
  bin: string,
  args: readonly string[],
): { args: readonly string[]; spannedUrls: string[] } {
  if (bin !== "curl" && bin !== "wget") return { args, spannedUrls: [] };
  const curl = bin === "curl";
  const kept: string[] = [];
  const spannedUrls: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      kept.push(...args.slice(at));
      break;
    }
    const next = args[at + 1];
    if ((curl ? arg === "-H" || arg === "--header" : arg === "--header") && next !== undefined) {
      kept.push(arg);
      if (curlValueSentAsWritten(next, true)) at += 1;
      continue;
    }
    if (curl && arg.startsWith("-H") && arg.length > 2) {
      if (!curlValueSentAsWritten(arg.slice(2), true)) kept.push(arg);
      continue;
    }
    if (!curl && arg.startsWith("--header=")) {
      if (!curlValueSentAsWritten(arg.slice("--header=".length), true)) kept.push(arg);
      continue;
    }
    if (curl && arg === "--url" && next !== undefined) {
      kept.push(arg);
      const span = next.search(/[$`]/u);
      const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/u.exec(next);
      if (span === 0) {
        spannedUrls.push(next);
        at += 1;
      } else if (curlValueSentAsWritten(next, true) && (span === -1 || (scheme !== null && scheme[0].length <= span))) {
        at += 1;
      }
      continue;
    }
    kept.push(arg);
  }
  return { args: kept, spannedUrls };
}

/**
 * Every existing path a glob matches, any component of it a pattern
 * (APRV-522), or `null` when a directory on the way cannot be listed or the
 * matches run past 256, so the caller falls back to asking whether the
 * pattern could name a credential at all. Over-matches rather than under:
 * `*` matches a leading dot here, which the shell's glob does not.
 * `"unspellable"` when a pattern matches a directory or link no path the hook
 * can spell reaches ({@link unspellable}): what the word reads is unknown.
 */
function expandGlobPath(path: string): readonly string[] | "unspellable" | null {
  return remembered(diskMemo?.globs, `${shellOptionsSet ? 1 : 0}\u0000${path}`, () => expandGlobPathOnDisk(path));
}

function expandGlobPathOnDisk(path: string): string[] | "unspellable" | null {
  // Fix round 2 (path-parser differential): the shell's glob splits on `/`
  // alone and reads a backslash as an escape, so a pattern holding one is not
  // listed here (the caller judges whether it could name a credential).
  if (process.platform !== "win32" && path.includes("\\")) return null;
  const components = path.split(KERNEL_SEPARATORS).filter((component) => component.length > 0);
  let current: string[] = [sep];
  for (const component of components) {
    const next: string[] = [];
    // Compiled once for every base it is listed in (a big class compiled once
    // per base, up to 256 of them).
    const pattern = hasGlobChars(component) ? globPattern(component) : null;
    for (const base of current) {
      if (component === "..") {
        next.push(dirname(base));
        continue;
      }
      if (pattern === null) {
        next.push(join(base, component));
        continue;
      }
      let names: string[];
      try {
        names = readdirSync(base);
      } catch {
        if (!existsSync(base)) continue;
        return null;
      }
      if (names.some((name) => name.includes("\ufffd")) && matchesUnspellable(base, pattern)) return "unspellable";
      for (const name of names) if (pattern.test(name)) next.push(join(base, name));
    }
    if (next.length > 256) return null;
    current = next;
  }
  return current.filter((candidate) => candidate.includes("\ufffd") || existsSync(candidate) || throughProcessDirectory(candidate));
}

/** Does `pattern` match an {@link unspellable} entry of `base`, or can that not be read? */
function matchesUnspellable(base: string, pattern: GlobPattern): boolean {
  try {
    return readdirSync(base, { withFileTypes: true, encoding: "buffer" }).some((entry) => {
      const name = entry.name.toString();
      return unspellable({ name, isFile: () => entry.isFile() }) && (pattern.test(name) || pattern.testBytes(entry.name.toString("latin1")));
    });
  } catch {
    return true;
  }
}

/** The most directories, and entries, {@link directoryReaches} lists before it answers yes. */
const REACH_DIRECTORY_CAP = 4_000;
const REACH_ENTRY_CAP = 100_000;
/** Credential files by name, anywhere under a gate home (the env files and the token store). */
const NESTED_CREDENTIAL_NAMES: ReadonlySet<string> = new Set([".env", ".op.env", "auth.json"]);

/**
 * The homes a recursive read is measured against: the configured Hermes home
 * and the agent's home, as given and resolved. Empty where neither is
 * configured, and then {@link directoryReaches} is not asked: a directory is
 * judged by what it holds directly ({@link holdsCredentials}).
 */
function searchedHomes(env: NodeJS.ProcessEnv): string[] {
  const configured = env["APPROVAL_HERMES_HOME"] || env["HERMES_HOME"];
  if (!configured || !isAbsolute(configured)) return [];
  const agent = env[AGENT_HOME_NAME];
  const homes = [configured, ...(agent !== undefined && isAbsolute(agent) ? [agent] : [])];
  return [...new Set(homes.flatMap((home) => [resolvePathSegments(home), canonicalPath(home)]))];
}

/** A path's folded segments, for an at-or-above comparison on any volume. */
function foldedSegments(path: string): string[] {
  return path.split(KERNEL_SEPARATORS).filter((segment) => segment.length > 0).map(foldNameLower);
}

/** Is `directory` one of `homes` or a directory above one, by name or by the directory it is on disk? */
function isAtOrAboveHome(directory: string, homes: readonly string[]): boolean {
  const own = foldedSegments(directory);
  if (homes.some((home) => {
    const segments = foldedSegments(home);
    return own.length <= segments.length && own.every((segment, at) => segment === segments[at]);
  })) return true;
  const identity = directoryIdentity(directory);
  if (identity === null) return false;
  for (const home of homes) {
    for (let at = home; ; at = dirname(at)) {
      if (directoryIdentity(at) === identity) return true;
      if (dirname(at) === at) break;
    }
  }
  return false;
}

/** A directory's device and inode (another spelling of a mount has the same), or `null`. */
function directoryIdentity(path: string): string | null {
  return remembered(diskMemo?.identities, path, () => {
    try {
      const stat = statSync(path, { bigint: true });
      return stat.isDirectory() ? `${String(stat.dev)}:${String(stat.ino)}` : null;
    } catch {
      return null;
    }
  });
}

/**
 * Does a recursive read of `path` reach credential material? True for a
 * directory at or above one of `homes`, and for one that holds a credential
 * file or a gate home at any depth. A link inside is followed, since some
 * readers follow one. What cannot be listed, and a tree past the caps, is
 * answered yes: ambiguity takes the stricter path. A file is not a directory
 * to walk, and a path that does not exist holds nothing.
 */
function directoryReaches(path: string, homes: readonly string[]): boolean {
  if (homes.length === 0) return false;
  return remembered(diskMemo?.reaches, path, () =>
    // Both name readings, so the kept answer is the same whichever asked first.
    eachNameReading(() => directoryReachesOnDisk(path, homes)).some((reaches) => reaches !== false),
  );
}

/**
 * What the walks for one call have listed so far. The caps count over all of
 * them, so a call that names many directories costs no more than one, and a
 * directory an earlier walk read whole and found nothing in is not read again.
 */
interface ReachWalk {
  directories: number;
  entries: number;
  clean: Set<string>;
}

const newReachWalk = (): ReachWalk => ({ directories: 0, entries: 0, clean: new Set() });

/** Has a walk listed more than the caps allow? What is left to walk is then answered yes. */
const pastReachCaps = (walk: ReachWalk): boolean => walk.directories > REACH_DIRECTORY_CAP || walk.entries > REACH_ENTRY_CAP;

/** Which of `paths` {@link directoryReaches}, in either name reading, walked under one pair of caps: those a walk says so of, and those answered yes past the caps. */
function reachingPaths(paths: readonly string[], homes: readonly string[]): { reaching: ReadonlySet<string>; capped: ReadonlySet<string> } {
  const [reaching, capped] = [new Set<string>(), new Set<string>()];
  if (homes.length === 0) return { reaching, capped };
  const answers = eachNameReading(() => {
    const walk = newReachWalk();
    return paths.map((path) => ({ path, reaches: directoryReachesOnDisk(path, homes, walk) }));
  });
  for (const { path, reaches } of answers.flat()) if (reaches !== false) (reaches === "capped" ? capped : reaching).add(path);
  return { reaching, capped };
}

/** {@link directoryReaches} in the current name reading: `"capped"` is a yes because the walk ran past its caps. */
function directoryReachesOnDisk(path: string, homes: readonly string[], walk: ReachWalk = newReachWalk()): boolean | "capped" {
  const seen = new Set<string>();
  const queue = [path];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (isAtOrAboveHome(next, homes)) return true;
    let stat: Stats;
    try {
      stat = statSync(next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return true;
    }
    if (!stat.isDirectory()) continue;
    const landing = landingPaths(next);
    if (landing.unknown) return true;
    const directory = canonicalPath(next);
    if (seen.has(directory) || walk.clean.has(directory)) continue;
    seen.add(directory);
    walk.directories += 1;
    if (pastReachCaps(walk)) return "capped";
    const kind = gateRootKind(directory);
    if (isAtOrAboveHome(directory, homes) || (kind !== null && kind !== "scripts")) return true;
    const listed = listDirectory(directory);
    if (typeof listed === "string") return true;
    walk.entries += listed.length;
    if (pastReachCaps(walk)) return "capped";
    const underHome = foldedSegments(directory).some((segment) => segment === ".hermes" || segment === ".approval");
    for (const entry of listed) {
      const child = join(directory, entry.name);
      if (isCredentialPath(child) || (underHome && NESTED_CREDENTIAL_NAMES.has(foldNameLower(entry.name)))) return true;
      if (entry.isDirectory()) queue.push(child);
      else if (entry.isSymbolicLink()) {
        const target = canonicalPath(child);
        if (isCredentialPath(target) || landingPaths(child).unknown) return true;
        queue.push(child);
      }
    }
  }
  for (const directory of seen) walk.clean.add(directory);
  return false;
}

/**
 * Does the command take the paths it reads from a file (`tar -T`, `rsync
 * --files-from`, `du --files0-from`)? The words then do not say what is read.
 * A long option counts by any prefix of three characters or more.
 */
function takesPathsFromFile(bin: string, args: readonly string[]): boolean {
  const long = (arg: string, name: string): boolean => {
    const spelled = arg.split("=", 1)[0] as string;
    return arg.startsWith("--") && spelled.length >= 5 && name.startsWith(spelled);
  };
  switch (bin) {
    case "tar":
      return args.some((arg, at) => long(arg, "--files-from") || /^-[A-Za-z]*[TI]/u.test(arg) || (at === 0 && /^[A-Za-z]*[TI]/u.test(arg)));
    case "rsync":
      return args.some((arg) => long(arg, "--files-from"));
    case "zip":
      return args.some((arg) => /^-[A-Za-z]*@/u.test(arg) || arg === "--names-stdin");
    case "find":
      return args.some((arg) => arg.startsWith("-files0-from"));
    case "du":
    case "wc":
    case "sort":
      return args.some((arg) => long(arg, "--files0-from"));
    default:
      return false;
  }
}

/** Binaries that copy a directory they are handed, contents and all. */
const DIRECTORY_COPIERS: ReadonlySet<string> = new Set(["cp", "rsync", "scp"]);

/**
 * Every credential file a command reads once its paths are resolved the way
 * the shell and the filesystem will resolve them (APRV-522, M4 and M5).
 *
 * The pure classifier judges the words as written. A word written relative
 * after a `cd`, through a symlinked parent, as a glob, or inside a `$(…)` does
 * not carry the segments the credential rule matches, so it was `read.shell`
 * through the Claude Code hook (a relative read after a `cd` into the approval
 * home, a read through a symlinked alias of it, a glob or `<` target naming a
 * file in it), and through the Hermes hook too when the reader's segment also
 * wrote, or the reader sat inside a substitution.
 *
 * Every adapter and `hook classify` reach this through {@link classifyForHook}.
 * What is judged, per segment, whatever class the segment took:
 *
 * - the words {@link credentialReadWords} says the binary reads (the pure
 *   rule's own list: positionals, option-embedded values, git `<rev>:<path>`),
 *   and every `<` target;
 * - each word expanded ({@link expandHookWord}, brace lists included), then
 *   landed from every directory the command may be in: lexically
 *   ({@link canonicalPath}) and physically ({@link physicalLanding}), a glob
 *   expanded against its directory (or, where that is unknown, judged by
 *   whether its pattern could name a credential);
 * - a directory handed to a recursive reader or a directory copier, when it
 *   {@link holdsCredentials}. git and diff count as recursive readers here
 *   (fix round 1, S): git's no-index grep and diff walk a directory, and diff
 *   compares a directory's files. A recursive search also reads the working
 *   directory (fix round 1, M-E), whether or not it names a path, because
 *   which of its words are option values cannot be known for every reader;
 * - a one-operand link or copy keeps its only operand as a read, because the
 *   destination is the working directory (fix round 1, M-F);
 * - `cd` and `pushd` move the directory for later segments, the directories
 *   before and after both kept (a `cd` may fail, or sit behind `||`), each as
 *   spelled and with its symlinks resolved (fix round 2). After a `cd` this
 *   hook cannot resolve, every later RELATIVE read word is a credential read:
 *   where it lands is unknown, and it may be the vault. A `cd` is
 *   unresolvable when its operand is a variable, `-`, a glob or a brace list,
 *   or a tilde prefix this hook does not expand; when it carries an
 *   assignment prefix; and in the argv shapes {@link cdTarget} lists. `popd`
 *   is always unresolvable. (A segment that reassigns `HOME` or `CDPATH` on
 *   its own, `export`, `unset` or `read` of either included, is refused by the
 *   classifier before this pass runs.)
 * - a relative operand that does not open with `./` or `../` may be found
 *   through a `CDPATH` this hook cannot see (fix round 1, M-B). Since fix
 *   round 2 that does not make the directory wholly unknown: the `cd` also
 *   lands at `<unknown prefix>/<operand>`, and each later relative word is a
 *   credential read there only when {@link steeredReadCouldNameCredential}
 *   says that path could name credential material or a gate home. A
 *   recursive reader, a word holding `..` and a `**` glob are credential
 *   reads there, since what they reach below an unknown directory cannot be
 *   bounded.
 * - the body of every `$(…)`, and the script of every login-shell wrapper the
 *   classifier unwraps (fix round 1, M-A), walked the same way from the
 *   directory it runs in. A known shell handed an inline script in any other
 *   shape is a credential read, since what it reads cannot be judged;
 * - past {@link BRACE_WORD_CAP} brace words, or {@link SUBSTITUTION_DEPTH_CAP}
 *   levels of nesting, a credential read (fix round 1, M-D).
 *
 * A word opening with a tilde prefix this hook does not expand (`~+`, `~-`,
 * `~name`) is a credential read (fix round 1, M-C). A relative word read after an
 * unresolvable `cd` is a credential read even when it holds a `$` this hook
 * cannot expand (fix round 1, S-2). Otherwise a word left with such a `$` (a
 * variable, or the substitution sentinel a `$(…)` leaves) is judged here for
 * every adapter (APRV-524): by its text, by its literal prefix landed from
 * each working directory, and, when its last component is the unresolved
 * one, as a read of whatever that prefix holds, so a home or a directory that
 * holds credentials makes it a credential read. A word holding the sentinel is
 * judged once more with every sentinel removed, as a resolved path (the
 * reading before APRV-511), so an empty substitution is judged too. The Hermes
 * disk pass also fails closed on every recursive reader of such a word; this
 * pass does not. Beyond that, a path held in a variable (which may be empty)
 * or produced by a substitution's output is the accepted limit.
 *
 * `cwd` may name several directories (fix round 1, S-1): every one is a place
 * the command may start in, and each is judged.
 */
export function credentialReadLandings(
  command: string,
  cwd: string | readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Array<{ segment: string; path: string }> {
  const found: Array<{ segment: string; path: string }> = [];
  // Whether a path is a credential read, by path and recursion, for this
  // call: one name reading, one set of shell options.
  const landed = new Map<string, boolean>();
  // What is recorded, by segment and then by path. A key joining the two built
  // and hashed the segment's whole text for every path recorded: the square of
  // a segment of thousands of words after a cd (`cd src && cp f0 … f7999 d/`
  // took a minute). The segment's own string is the map's key, hashed once.
  const recorded = new Map<string, Set<string>>();
  const record = (segment: string, path: string): void => {
    let paths = recorded.get(segment);
    if (paths === undefined) {
      paths = new Set<string>();
      recorded.set(segment, paths);
    }
    if (!paths.has(path)) {
      paths.add(path);
      found.push({ segment, path });
    }
  };

  // `substituted`: the text is a `$(…)` body, whose output becomes words of the
  // command around it, so a printed word is as good as a piped one.
  // Fix round 2: the basenames of a configured Hermes home, for the steered rule.
  const hermesNames = configuredHermesNames(env);
  // APRV-524: the configured home, for an unresolved word whose prefix lands in
  // a home not named `.hermes` (as {@link resolvedPathClasses} computes it).
  const configuredHermesHome = env["APPROVAL_HERMES_HOME"] ?? env["HERMES_HOME"] ?? null;
  const configuredHome =
    configuredHermesHome !== null && configuredHermesHome.length > 0 ? canonicalPath(configuredHermesHome) : null;
  const homes = searchedHomes(env);
  const walk = (
    text: string,
    startCwds: readonly string[],
    startUnknown: boolean,
    startSteered: readonly (readonly string[])[],
    depth: number,
    substituted: boolean,
  ): void => {
    // M-D: past the cap the body is not walked, so what it reads is unknown.
    if (depth > SUBSTITUTION_DEPTH_CAP) {
      record(text, text);
      return;
    }
    const shapes = commandSegmentShapes(text);
    if (shapes === null) {
      // The whole line is refused before this pass runs; a nested body the
      // lexer cannot read is a read this pass cannot judge.
      if (depth > 0) record(text, text);
      return;
    }
    let cwds = [...startCwds];
    let cwdUnknown = startUnknown;
    // Fix round 2 (the narrowed M-B rule): the directories a `CDPATH` lookup
    // may have chosen, each as the segments known below an unknown prefix.
    let steered: (readonly string[])[] = [...startSteered];
    const searches = depth === 0 ? searchesOf(shapes) : null;
    for (const [index, shape] of shapes.entries()) {
      const feedsPipe = shapes[index + 1]?.stdinFed === true;
      for (const inner of shape.substitutions) walk(inner, cwds, cwdUnknown, steered, depth + 1, true);
      // M-A: a login-shell wrapper runs its script in a child shell, from the
      // directory the wrapper runs in; its `cd`s stay inside it.
      if (shape.script !== null) {
        walk(shape.script, cwds, cwdUnknown, steered, depth + 1, substituted || feedsPipe);
        continue;
      }
      if (shape.opaqueShell) {
        record(shape.text, shape.text);
        continue;
      }
      const bin = shape.bin === null ? null : basename(shape.bin);
      if (bin === "cd" || bin === "pushd") {
        // Fix round 2: the argv read as bash and zsh read it ({@link cdTarget});
        // an assignment prefix (M-B) is one of its unknown shapes.
        const target = cdTarget(bin, shape.args, shape.assignments);
        const home = env["HOME"] ?? null;
        if (target.kind === "unknown") {
          cwdUnknown = true;
        } else if (target.kind === "home") {
          if (home !== null && home.length > 0) {
            cwds = [...new Set([...cwds, home, canonicalPath(home)])];
          } else {
            cwdUnknown = true;
          }
        } else {
          const expanded = expandHookWord(target.word, env);
          if (expanded.unresolved || hasGlobChars(expanded.text) || expanded.text.includes("{")) {
            cwdUnknown = true;
          } else {
            // The shell's logical landing (`..` against the directory as
            // spelled, fix round 2), the same with symlinks resolved after it,
            // and the kernel's physical landing: all three are judged.
            const next = cwds.flatMap((from) => {
              const lexical = resolvePathSegments(from, expanded.text);
              return [lexical, canonicalPath(lexical), physicalLanding(from, expanded.text)];
            });
            cwds = [...new Set([...cwds, ...next])];
            // M-B, narrowed in fix round 2: a relative operand not opening with
            // `./` or `../` may be found through a `CDPATH` this hook cannot
            // see, so it may also land at `<unknown prefix>/<operand>`; later
            // relative words are judged there by {@link steeredReadCouldNameCredential}.
            // A `cd` below such a directory extends it. A `..` under an
            // unknown prefix, or more such directories than the cap, leaves
            // the directory wholly unknown.
            const steerable = !cdOperandLandsAsSpelled(expanded.text);
            if (!isAbsolute(expanded.text) && (steerable || steered.length > 0)) {
              const operand = steeredSegments(expanded.text);
              if (operand === null) {
                cwdUnknown = true;
              } else {
                const next: (readonly string[])[] = [...steered];
                for (const segments of operand) {
                  for (const tail of steered) next.push([...tail, ...segments]);
                  if (steerable) next.push(segments);
                }
                const seen = new Set<string>();
                steered = next.filter((tail) => {
                  const key = tail.join("/");
                  if (seen.has(key)) return false;
                  seen.add(key);
                  return true;
                });
                if (steered.length > STEERED_TAIL_CAP) cwdUnknown = true;
              }
            }
          }
        }
        continue;
      }
      if (bin === "popd") {
        cwdUnknown = true;
        continue;
      }
      const hit = (path: string): void => record(shape.text, path);
      const lands = (path: string, recursive: boolean): boolean =>
        remembered(landed, `${recursive ? 1 : 0}${path}`, () => {
          const canonical = canonicalPath(path);
          return (
            isCredentialPath(path) ||
            isCredentialPath(canonical) ||
            throughProcessDirectory(path) ||
            (recursive &&
              (holdsCredentials(canonical) || holdsCredentials(path) || directoryReaches(path, homes)))
          );
        });
      // A word this segment already judged, with the same flags, from the same
      // directories, records what it recorded then, so it is judged once
      // (`grep -r ^import ^import …`).
      const judgedHere = new Set<string>();
      // Fix round 2 (the narrowed M-B rule): is a relative word read under a
      // directory a `CDPATH` lookup may have chosen a credential read? Every
      // recursive reader is (a recursive read of an unknown directory could
      // reach anything), and so is a word holding `..` or a recursive `**`.
      const steeredRead = (text: string, recursive: boolean): boolean => {
        if (recursive || text.includes("**")) return true;
        const words = steeredSegments(text);
        if (words === null) return true;
        return steered.some((tail) => words.some((segments) => steeredReadCouldNameCredential(tail, segments, hermesNames)));
      };
      // `steeredToo` is false only for git's verb word, which git never opens.
      // `homeSpelled` is false only for a curl `--url` value that opens with an
      // unexpanded span ({@link curlValuesNotRead}); see its use below.
      const judgeOne = (word: string, recursive: boolean, steeredToo = true, homeSpelled = true): void => {
        // `$PWD` is the directory the segment runs in, which is each of `cwds`.
        const pwdRef = /^\$(?:\{PWD\}|PWD)(?=\/|$)/u;
        if (pwdRef.test(word)) {
          if (cwdUnknown) {
            hit(word);
            return;
          }
          for (const from of cwds) judgeOne(word.replace(pwdRef, from), recursive, steeredToo, homeSpelled);
          if (steeredToo && steered.length > 0 && steeredRead(word.replace(pwdRef, "."), recursive)) hit(word);
          return;
        }
        const target = expandHookWord(word, env);
        if (target.hermesUnknown) {
          // A Hermes home this process cannot name is judged as the home it
          // spells: its credential files, and the home itself to a recursive
          // reader.
          const spelled = target.text.replace(/^\$(?:\{HERMES_HOME\}|HERMES_HOME)/u, "/.hermes");
          const kind = gateRootKind(spelled);
          if (isCredentialPath(spelled) || (recursive && kind !== null && kind !== "scripts")) {
            hit(word);
            return;
          }
          // APRV-524, the same judgement as an unresolved word below: the
          // unknown home is one more unknown segment to the text rule, and an
          // unresolved LAST component directly in the home, the approval home
          // or a home's `approval/` reads whatever that directory holds.
          const { prefix, rest } = unresolvedPrefix(spelled);
          const holder = gateRootKind(prefix);
          if (
            unresolvedReadCouldNameCredential(target.text) ||
            (lastComponentUnresolved(rest) && holder !== null && holder !== "scripts")
          ) {
            hit(word);
          }
          return;
        }
        // M-C: a tilde prefix this hook does not expand lands somewhere unknown.
        if (target.landingUnknown) {
          hit(word);
          return;
        }
        // S-2: the unknown directory first, so an unexpandable relative word
        // after an unresolvable `cd` fails closed, as the Hermes pass does.
        if (!isAbsolute(target.text) && cwdUnknown) {
          hit(word);
          return;
        }
        if (steeredToo && steered.length > 0 && !isAbsolute(target.text) && steeredRead(target.text, recursive)) {
          hit(word);
          return;
        }
        if (target.unresolved) {
          // APRV-524. Since APRV-511 a `$(…)` stays in the word as the
          // substitution sentinel, so a word whose last component is a
          // substitution is unresolved here, where before it was read as the
          // directory the substitution sits in (and a directory reader of a
          // home took this class from that). The Hermes disk pass judges such
          // a word again, but only for an adapter that states a per-call
          // directory; this pass runs for every adapter, so the judgement is
          // made here too. It fails closed: the word is a credential read when
          // its text could name one ({@link unresolvedReadCouldNameCredential}),
          // when its literal prefix, landed from each working directory in all
          // three readings, makes it one, or when its LAST component is the
          // unresolved one and that prefix lands on a credential path or a
          // directory that holds credentials ({@link holdsCredentials}).
          if (unresolvedReadCouldNameCredential(target.text)) {
            hit(word);
            return;
          }
          const { prefix, rest } = unresolvedPrefix(target.text);
          const lastComponent = lastComponentUnresolved(rest);
          for (const from of cwds) {
            const lexical = resolvePathSegments(from, prefix);
            for (const landed of new Set([lexical, canonicalPath(lexical), physicalLanding(from, prefix)])) {
              if (
                (lastComponent && lands(landed, true)) ||
                landedSpellings(landed, rest, homeSpelled ? configuredHome : null).some(unresolvedReadCouldNameCredential)
              ) {
                hit(word);
                return;
              }
            }
          }
          return;
        }
        for (const from of cwds) {
          const lexical = resolvePathSegments(from, target.text);
          if (hasGlobChars(target.text)) {
            // Fix round 2 (path-parser differential): zsh's `**/` (and bash's
            // under globstar) matches any depth, which the one-level listing
            // below does not, so the directory it starts from is judged as a
            // recursive read. A file whose name holds the pattern characters
            // literally (a quoted word, which the shell does not expand) is
            // judged as well.
            const deep = recursiveGlobBase(lexical);
            if (deep !== null && lands(deep, true)) hit(deep);
            if (lands(lexical, recursive)) hit(lexical);
            const literal = physicalLanding(from, target.text);
            if (lands(literal, recursive)) hit(literal);
            const candidates = expandGlobPath(lexical);
            if (candidates === null) {
              if (globCouldNameCredential(lexical)) hit(lexical);
            } else if (candidates === "unspellable") {
              hit(lexical);
            } else {
              for (const candidate of candidates) {
                if (lands(candidate, recursive)) hit(candidate);
                const physical = physicalLanding(sep, candidate);
                if (lands(physical, recursive)) hit(physical);
              }
            }
            continue;
          }
          // The path reported is the resolved one: a start or `cd` kept as
          // spelled (fix round 2) may hold a symlinked alias.
          if (lands(lexical, recursive)) hit(canonicalPath(lexical));
          const physical = physicalLanding(from, target.text);
          if (lands(physical, recursive)) hit(physical);
        }
      };
      const judge = (word: string, recursive: boolean, steeredToo = true, homeSpelled = true): void => {
        const key = `${recursive ? 1 : 0}${steeredToo ? 1 : 0}${homeSpelled ? 1 : 0}${word}`;
        if (judgedHere.has(key)) return;
        judgedHere.add(key);
        // APRV-524: a word holding the substitution sentinel is
        // judged a second time with every sentinel removed. That is how the
        // release before APRV-511 read it, its lexer adding nothing for a
        // `$(…)`: the literal text left, landed, its globs expanded on disk,
        // and a directory reader of a directory that holds credentials a
        // credential read. The unresolved branch below models a substitution
        // as one segment of any name; this reading covers the empty one, so a
        // substitution in a middle component, one glued to a directory's own
        // name, and one after a glob that matches such a directory on disk are
        // judged too. Both judgements only record, so the stricter stands.
        if (word.includes(SUBSTITUTION_SENTINEL)) {
          judge(word.split(SUBSTITUTION_SENTINEL).join(""), recursive, steeredToo, homeSpelled);
        }
        const spellings = new Set<string>();
        for (const parameter of parameterSpellings(word)) {
          spellings.add(parameter);
          const braced = braceWords(parameter);
          // M-D: a brace list past the cap is a read this pass cannot list.
          if (braced === null) {
            hit(word);
            continue;
          }
          for (const spelling of braced) spellings.add(spelling);
        }
        for (const spelling of spellings) judgeOne(spelling, recursive, steeredToo, homeSpelled);
      };
      // A directory opened with `<` is handed to the command whole, to read
      // through the descriptor, so it is judged as a recursive reader's too.
      // Only where the line can be placed: a file under a directory a `CDPATH`
      // lookup may have chosen is judged by the first reading alone.
      for (const target of shape.reads) {
        judge(target, false);
        judge(target, true, false);
      }
      if (bin === null) continue;
      // A builtin that never opens its words, unless what it prints becomes
      // another command's input or words (a pipe into a reader, or the output
      // of a substitution); see {@link NON_OPENING_BINS}.
      if (NON_OPENING_BINS.has(bin) && !(PRINTING_BINS.has(bin) && (feedsPipe || substituted))) continue;
      // A search whose argv proves the paths it reads is judged by them: its
      // patterns are not paths, and it walks only when it says so.
      const search = searches === null || cwdUnknown ? null : provenSearch(searches, index, shape, cwds, env);
      const recursive =
        search === null
          ? RECURSIVE_READERS.has(bin) || DIRECTORY_COPIERS.has(bin) || DIRECTORY_READING_BINS.has(bin)
          : search.walks;
      // EDGEOS-BLOCK (APRV-533): the curl and wget option values the tool sends
      // and never opens are not read words ({@link curlValuesNotRead}).
      const sent = curlValuesNotRead(bin, shape.args);
      const words = credentialReadWords(bin, search === null ? sent.args : withoutPatterns(shape.args, search));
      // A copy's destination is WRITTEN, and the write half (the protected
      // scan, the Hermes organ pass) prices it; judged as a read it would make
      // `cp /tmp/x .` in a home a credential read of the home.
      if (WRITE_LAST_OPERAND.has(bin)) {
        const operands = shape.args.filter((arg) => !arg.startsWith("-"));
        // `-t` names the target directory for the GNU copiers; for rsync it
        // preserves times and names nothing.
        const targetDir = bin === "rsync" ? null : flagValue(shape.args, "-t", "--target-directory");
        // M-F: with one operand and no `-t`, that operand is the SOURCE (a
        // one-operand `ln` links it into the working directory), so it stays.
        if (targetDir !== null || operands.length > 1) {
          const destination = targetDir ?? operands[operands.length - 1];
          const at = destination === undefined ? -1 : words.indexOf(destination);
          if (at !== -1) words.splice(at, 1);
        }
      }
      // Fix round 2: git's verb is never a path, so it is not judged under a
      // directory a `CDPATH` lookup may have chosen (it is still judged from
      // every known directory, as before).
      const verbAt = bin === "git" ? gitVerbIndex(shape.args) : null;
      const verb = verbAt === null ? undefined : shape.args[verbAt];
      if (search !== null) for (const word of patternsNamingEntries(shape.args, search, cwds)) judge(word, true);
      for (const [at, word] of words.entries()) judge(word, recursive, !(at === 0 && verb !== undefined && word === verb));
      // A `--url` value opening with an unexpanded span may expand to `@FILE`
      // (curl 8.13+ reads a URL list from FILE) or to a `file:` URL, and either
      // reads the path the rest of the word spells. It is judged as that path
      // from every working directory, the configured home not re-spelled as
      // `$HERMES_HOME`: that spelling makes the known home one more unknown
      // segment, and two unknowns in a row then read as an approval home's
      // `vault*`, which the literal landing already rules in or out.
      for (const word of sent.spannedUrls) judge(word, false, true, false);
      if (homes.length > 0 && takesPathsFromFile(bin, shape.args)) hit(shape.text);
      // M-E: a recursive search reads the working directory, unless its argv
      // proves the paths it reads.
      if (search === null && readsWorkingDirectory(bin, shape.args, words)) judge(".", true);
    }
  };
  const starts = typeof cwd === "string" ? [cwd] : [...cwd];
  // Fix round 2 (path-parser differential): each start as given AND with its
  // symlinks resolved. The shell's `cd ..` climbs the directory as spelled; a
  // start resolved first would climb from the link's target instead.
  walk(
    command,
    [...new Set(starts.flatMap((start) => (isAbsolute(start) ? [start, canonicalPath(start)] : [canonicalPath(start)])))],
    false,
    [],
    0,
    false,
  );
  return found;
}

/**
 * The directory a recursive `**` glob component starts from (APRV-522 fix
 * round 2), or `null` when the path holds none.
 */
function recursiveGlobBase(path: string): string | null {
  const components = path.split(KERNEL_SEPARATORS);
  const at = components.findIndex((component) => component.includes("**"));
  if (at === -1) return null;
  const base = components.slice(0, at).join(sep);
  return base.length === 0 ? sep : base;
}

/**
 * Binaries the credential passes read as recursive although
 * {@link RECURSIVE_READERS} does not list them (APRV-522 fix round 1, S): git
 * (its no-index grep and diff modes walk a directory they are handed; every
 * verb that reads at all is read this way, the closed reading) and diff (a
 * directory operand compares the directory's files, and `-r` walks it).
 */
const DIRECTORY_READING_BINS: ReadonlySet<string> = new Set(["git", "diff"]);

/**
 * What each segment's argv proves a search reads ({@link searchArgv}), by
 * segment, `null` where it proves nothing. Nothing is proven on a line that
 * may change the shell's reading of the words, and no named path on one that
 * may change the disk after this pass has looked ({@link lineChanges}).
 */
function searchesOf(shapes: readonly CommandSegmentShape[]): (SearchArgv | null)[] {
  const changes = lineChanges(shapes);
  if (changes.shell) return shapes.map(() => null);
  return shapes.map((shape) => {
    if (shape.script !== null || shape.opaqueShell) return null;
    const search = searchArgv(shape);
    return search !== null && changes.disk && search.paths.length > 0 ? null : search;
  });
}

/**
 * Segment `index`'s proven search, or `null`: a named path the disk cannot
 * place, or one through a name of the process that opens it
 * ({@link throughOwnNames}), proves nothing.
 */
function provenSearch(
  searches: readonly (SearchArgv | null)[],
  index: number,
  shape: CommandSegmentShape,
  cwds: readonly string[],
  env: NodeJS.ProcessEnv,
): SearchArgv | null {
  const search = searches[index] ?? null;
  if (search === null) return null;
  for (const at of search.paths) {
    const target = expandHookWord(shape.args[at] as string, env);
    if (target.unresolved || target.landingUnknown) return null;
    for (const from of cwds) {
      const spelled = spelledAbsolute(from, target.text);
      if (landingPaths(spelled).unknown || [spelled, resolvePathSegments(spelled)].some(throughOwnNames)) return null;
    }
  }
  return search;
}

/**
 * Does `spelled`, or a link met on the way, pass under `/proc` or `/dev`?
 * `/dev/fd/3` and `/proc/self/cwd` are one place to the process that opens
 * them and another to this hook, wherever the hook's own lead.
 */
function throughOwnNames(spelled: string): boolean {
  return passes(spelled, /^\/(?:proc|dev)(?:\/|$)/u);
}

/**
 * Does `path`, or a link met on the way, pass through a process's `cwd` or
 * `root` under `/proc`? That directory is the reading process's, which a `cd`
 * may have moved, so what is read below it is unknown.
 */
function throughProcessDirectory(path: string): boolean {
  return process.platform === "linux" && passes(path, /^\/proc\/[^/]+\/(?:task\/[^/]+\/)?(?:cwd|root)(?:\/|$)/u);
}

/** Does `spelled`, or a name on the kernel's way to it, match `at`? */
function passes(spelled: string, at: RegExp): boolean {
  let passed = at.test(spelled);
  if (!passed) kernelLandingWalk(spelled, null, memoReadsFor(spelled, DIRECT_DISK), (name) => (passed ||= at.test(name)));
  return passed;
}

/** `args` without the words a proven search only matches with. */
function withoutPatterns(args: readonly string[], search: SearchArgv): string[] {
  return args.filter((_, at) => !search.patterns.includes(at));
}

/**
 * The patterns of a proven search that are also an entry's name, which are
 * judged as paths a recursive reader is handed: zsh's extended glob makes `^x`
 * the entries it matches, and which of them comes first, and so is the
 * pattern, is not this pass's to say. `.` and `..` are no entry's name.
 */
function patternsNamingEntries(args: readonly string[], search: SearchArgv, cwds: readonly string[]): string[] {
  return search.patterns
    .map((at) => args[at] as string)
    .filter((word) => !/^\.\.?$/u.test(word) && cwds.some((from) => mayExist(spelledAbsolute(from, word))));
}

/** Is there an entry at `path`, or one the hook may not look up? */
function mayExist(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR" && code !== "ENAMETOOLONG" && code !== "ERR_INVALID_ARG_VALUE";
  }
}

/** Searches that read the working directory when they name no path (M-E). */
const WORKING_DIRECTORY_SEARCHERS: ReadonlySet<string> = new Set([
  "grep", "egrep", "fgrep", "rg", "ag", "ack", "find", "tree", "du",
]);

/**
 * Does this reader read the working directory? (APRV-522 fix round 1, M-E.)
 * A recursive search with no path operand searches the working directory, and
 * which of its words are option values is not known for every reader, so the
 * closed reading is that every search does; `git grep` too, which reads the
 * repository (or, outside one, the directory) it runs in. `words` is what the
 * credential rule reads of the argv: empty for a git verb that only writes.
 */
function readsWorkingDirectory(bin: string, args: readonly string[], words: readonly string[]): boolean {
  if (WORKING_DIRECTORY_SEARCHERS.has(bin)) return true;
  return bin === "git" && words.length > 0 && args.includes("grep");
}

/**
 * Add an `account.credential` segment for every credential read
 * {@link credentialReadLandings} finds that the text did not already name
 * (APRV-522). Only ever adds: the segment's own class stays, and the
 * credential read rides beside it in the shape the classifier's `also` has.
 */
export function refineCredentialReads(
  result: CommandClassification,
  command: string,
  cwd: string | readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  const landings = credentialReadLandings(command, cwd, env);
  // The daemon's HOME may be its own store while the shell that runs the
  // command has the agent's: `~` is judged as each.
  const agentHome = env[AGENT_HOME_NAME];
  if (agentHome !== undefined && isAbsolute(agentHome) && agentHome !== env[HOME_NAME] && searchedHomes(env).length > 0) {
    landings.push(...credentialReadLandings(command, cwd, { ...env, [HOME_NAME]: agentHome }));
  }
  if (landings.length === 0) return { result, notes: [] };
  const segments = [...result.segments];
  const notes: string[] = [];
  for (const landing of landings) {
    if (segments.some((segment) => segment.text === landing.segment && segment.class === "account.credential")) {
      continue;
    }
    segments.push({
      text: landing.segment,
      class: "account.credential",
      rule: CREDENTIAL_RESOLVED_RULE,
      path: landing.path,
    });
    notes.push(
      `${CREDENTIAL_RESOLVED_RULE}: \`${landing.segment}\` reads ${landing.path}, which is credential material once its path is resolved`,
    );
  }
  if (notes.length === 0) return { result, notes };
  const classes = [...result.classes];
  if (!classes.includes("account.credential")) classes.push("account.credential");
  return { result: { ok: true, segments, classes }, notes };
}

// ===========================================================================
// Write scope, the disk half (APRV-402)
// ===========================================================================

/**
 * ## Why writes need a second pass too
 *
 * Deletes and reads each had one and writes did not, which left the oldest of
 * the three rules the loosest. `files.write.workspace` was decided on the text
 * alone: a relative destination is the workspace, said the classifier, and a
 * relative destination is the workspace only while nothing on the way to it is
 * a symlink out. `cp x build/y`, `tee build/y`, `mkdir build/y`, and since
 * APRV-397 `tar -x -C build` and `npm pack --pack-destination build`, were all
 * autonomous with `build` pointing anywhere at all.
 *
 * Not a regression and not new with the packaging rows (APRV-402): the hole is
 * as old as the workspace-write row, and before APRV-397 every packaging
 * command was denied as unclassified, so nothing that was refused became
 * allowed by a symlink. What changed is that the rows now say `workspace` often
 * enough for the gap to be worth the disk.
 *
 * ## The shape is the other two passes' shape
 *
 * Resolve the nearest EXISTING ancestor of each destination, re-append the
 * unresolved tail, and TIGHTEN when the result is outside every root. It can
 * only ever move a segment toward the stricter class, so a caller that skipped
 * it is no more permissive than one that runs it, which is what lets
 * `hook classify` and `hook <harness>` share it without either becoming the
 * authority.
 *
 * ## What it costs, measured before it was written (APRV-402 AC1)
 *
 * The walk is 0.10 ms to 0.13 ms per destination on a warm cache (0.07 ms for
 * an absolute one), over 20k iterations of each shape. A write segment names
 * one or two destinations, so a write command pays about a fifth of a
 * millisecond. APRV-209 measured a cold gated invocation at about 371 ms, of
 * which 116 ms is the module graph and 51 ms is `hook.js` alone; this is under
 * half a percent of that last term and it is paid only by segments the
 * classifier already called a workspace write. The delete and read passes pay
 * the same price per target and have since APRV-267 and APRV-347.
 */

/** The class an out-of-scope write tightens to, as `core/command-class.ts` spells it. */
const OUT_OF_SCOPE_WRITE_CLASS = "files.delete.out_of_scope";

/** The rule a write tightened by this pass reports. */
const WRITE_SCOPE_REJECTED_RULE = "write-out-of-scope-resolved";

/** The class this pass re-reads, and the only one it will touch. */
const WORKSPACE_WRITE = "files.write.workspace";

/**
 * The classifier rules whose destinations this pass re-reads.
 *
 * Exactly the rows APRV-402 names: the workspace-write row (`mkdir`, `cp`,
 * `mv`, `touch`, `tee`, `ln`, `chmod`, `truncate`, `rmdir`) and the six
 * packaging answers APRV-397 added. `rm-workspace` and `redirect-write` reach
 * the same class by the same text-only reasoning and are deliberately NOT here:
 * they are the same hole in two more rules and they are their own decision, not
 * one to take inside this task's diff.
 */
const WRITE_SCOPE_RULES: readonly string[] = [
  "workspace-write",
  "tar-extract",
  "tar-create",
  "gunzip-write",
  "base64-write",
  "openssl-digest-out",
  "npm-pack",
];

/**
 * The roots a write may land in, resolved.
 *
 * The scratch roots are the ones `resolveScratchRoots` already computes and
 * already guards, so this rule and the delete rule cannot disagree about where
 * the agent's own scratch is. The working directory is the other one, and it is
 * the root the classifier's own text rule already implies: "a relative
 * destination is the workspace" means the workspace is wherever the command
 * runs.
 *
 * `cwd` is harness-supplied, and reading a root out of it does not offend
 * SPEC.md §11.1 invariant 4, because this pass only ever narrows. The baseline
 * it narrows from is no check at all, so a poisoned `cwd` buys back exactly
 * today's answer and never a looser one. Compare the read pass, which checks
 * containment against the GATE root: that pass decides whether a read is in
 * scope at all, so the scope has to be one the subject cannot choose. This one
 * only takes an allowance away.
 */
export function resolveWriteRoots(cwd: string): string[] {
  const roots = resolveScratchRoots(cwd);
  const here = resolvedPath(cwd);
  if (here !== null && !roots.includes(here)) roots.unshift(here);
  return roots;
}

/**
 * Where this destination really is, or `null` when nothing can say.
 *
 * The same walk `targetStaysInScratch` and `resolvedReadTarget` do, for the
 * same reason: the destination usually does NOT exist yet, so the nearest
 * existing ancestor is resolved and the unresolved tail re-appended. A symlink
 * anywhere in that chain therefore cannot smuggle a write out of the roots,
 * which is the escape the pure half cannot see.
 */
function resolvedWriteTarget(target: string, cwd: string): string | null {
  let existing = isAbsolute(target) ? target : resolvePathSegments(cwd, target);
  const tail: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(existing)) break;
    const up = dirname(existing);
    if (up === existing) return null;
    tail.unshift(basename(existing));
    existing = up;
  }
  const resolved = resolvedPath(existing);
  if (resolved === null) return null;
  return tail.length === 0 ? resolved : join(resolved, ...tail);
}

/**
 * The words of a write segment that could name a path on disk.
 *
 * Every argument that is not spelled as a flag, plus the value half of
 * `--opt=value`. This is the delete pass's own filter, and it is deliberately
 * coarser than the classifier's flag table: it reaches `-C dir`, `-o file` and
 * `--pack-destination dir` without this file holding a second copy of that
 * table to drift against. It over-includes (a `tar` archive being READ is a
 * candidate too, and so is `chmod`'s mode), and over-including can only tighten
 * a segment that would otherwise have been waved through.
 *
 * A bare `-` is not a path: it is stdin or stdout, and every binary in these
 * rows that accepts it means the stream.
 */
function writeCandidates(args: readonly string[]): string[] {
  const candidates: string[] = [];
  for (const arg of args) {
    if (arg === "-") continue;
    if (!arg.startsWith("-")) {
      candidates.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    if (equals === -1) continue;
    const value = arg.slice(equals + 1);
    if (value.length > 0) candidates.push(value);
  }
  return candidates;
}

/**
 * Tighten a `files.write.workspace` segment to the out-of-scope write class
 * wherever the disk disagrees with the text.
 *
 * IMPURE by design and by contract, exactly as the other two passes are. The
 * class it tightens to is the one `core/command-class.ts` already answers for
 * an out-of-scope packaging destination rather than a new name: a class no
 * policy mentions resolves by `defaults.autonomy` (SPEC.md §7), so minting
 * `files.write.out_of_scope` here would arrive AUTONOMOUS in every deployment
 * with permissive defaults, which is the one way a tightening pass could
 * loosen something.
 *
 * `roots` empty means the caller asked for no write scoping, and every segment
 * comes back untouched: the same "absent yields today's answer" the read pass
 * promises.
 */
export function refineWriteScope(
  result: CommandClassification,
  roots: readonly string[],
  cwd: string,
  /**
   * Where a destination really is ({@link resolvedWriteTarget}), from the
   * disk alone: the hook's call passes one that keeps each answer for the
   * call ({@link WriteLandingMemo}), so every name reading asks the disk once.
   */
  resolveTarget: (target: string, cwd: string) => string | null = resolvedWriteTarget,
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  if (roots.length === 0) return { result, notes: [] };
  if (
    !result.segments.some(
      (segment) => segment.class === WORKSPACE_WRITE && WRITE_SCOPE_RULES.includes(segment.rule),
    )
  ) {
    return { result, notes: [] };
  }

  const notes: string[] = [];
  const segments = result.segments.map((segment) => {
    if (segment.class !== WORKSPACE_WRITE) return segment;
    if (!WRITE_SCOPE_RULES.includes(segment.rule)) return segment;
    const words = commandSegmentWords(segment.text);
    const parsed = words === null ? undefined : words[0];
    // The classifier read this segment a moment ago, so a parse that disagrees
    // here is two reads of the same bytes disagreeing. Fail closed.
    if (parsed === undefined) {
      notes.push(
        `${WRITE_SCOPE_REJECTED_RULE}: \`${segment.text}\` could not be re-read, so it is ${OUT_OF_SCOPE_WRITE_CLASS}`,
      );
      return { ...segment, class: OUT_OF_SCOPE_WRITE_CLASS, rule: WRITE_SCOPE_REJECTED_RULE };
    }

    const reject = (path: string, detail: string): ClassifiedSegment => {
      notes.push(`${WRITE_SCOPE_REJECTED_RULE}: ${detail}`);
      return {
        ...segment,
        class: OUT_OF_SCOPE_WRITE_CLASS,
        rule: WRITE_SCOPE_REJECTED_RULE,
        path,
      };
    };

    for (const candidate of writeCandidates(parsed.args)) {
      const resolved = resolveTarget(candidate, cwd);
      if (resolved === null) {
        return reject(
          candidate,
          `${candidate} does not resolve to any path this hook can see, so \`${segment.text}\` is ${OUT_OF_SCOPE_WRITE_CLASS}`,
        );
      }
      if (!roots.some((root) => resolved === root || isBelow(resolved, root))) {
        return reject(
          resolved,
          `${candidate} resolves to ${resolved}, which is outside the workspace and every scratch root (${roots.join(", ")}), so \`${segment.text}\` is ${OUT_OF_SCOPE_WRITE_CLASS}`,
        );
      }
    }
    return segment;
  });
  if (notes.length === 0) return { result, notes };

  const classes: string[] = [];
  for (const segment of segments) {
    if (!classes.includes(segment.class)) classes.push(segment.class);
  }
  return { result: { ok: true, segments, classes }, notes };
}

// ===========================================================================
// Write landings: the guarded list, unreadable targets, and the opt-in
// out-of-scope class (design v4, writes outside the workspace)
// ===========================================================================

/**
 * ## What this pass adds, and to whom
 *
 * Every write a line makes (redirects, the workspace-write row, `sed -i`, the
 * packaging rows, `curl -o`, `wget -O`, `dd of=`) is judged where it LANDS by
 * ONE function, {@link judgeWriteLanding}, which the file tools call too
 * ({@link fileToolGate}). It answers, strictest first:
 *
 * 1. `files.write.guarded` when any landing, or the word as spelled, is on the
 *    guarded list (`core/write-scope.ts`), tested BEFORE any root; and when
 *    the target cannot be read after resolution (decision B): a variable the
 *    line does not set, a command substitution, a landing the kernel cannot
 *    place, a glob this hook could not read from the disk, or a path an
 *    earlier segment of the same line may have changed under it.
 * 2. `files.write.out_of_scope` when a landing is outside every write root,
 *    ONLY for a policy that opts in (point 8). Every other policy keeps the
 *    answer it had before the class existed.
 *
 * ## Only ever stricter, under every policy
 *
 * The class is ADDED beside the segment's own, as an entry over the same
 * segment text (the shape `also` already has), never put in its place: the
 * gate resolves every class of a command and the strictest decides, so no
 * answer can get lighter through this pass, whatever the policy says of the
 * segment's own class. Decision A is not built: a row main already tightens to
 * `files.delete.*` keeps exactly that class, and takes no
 * `files.write.out_of_scope` entry beside it (a guarded one still, point 5).
 *
 * Last in {@link classifyForHook}'s chain, after every pass that may raise a
 * segment, so nothing re-reads an entry it added.
 */

/** What the write pass needs of the policy: the opt-in and the roots (point 8, point 2). */
export interface WriteScopeContext {
  /** Does the policy name `files.write.out_of_scope` or carry `write_scope`? */
  optedIn: boolean;
  /** The effective write roots, resolved. Read only when `optedIn`. */
  roots: readonly string[];
  /**
   * The gate root (the loaded policy's own directory), whatever the opt-in:
   * where `<gate root>/.claude/settings*.json` is read for the hook scripts it
   * names, and what `$CLAUDE_PROJECT_DIR` in a hook command means (S2).
   */
  gateRoot?: string | undefined;
  /**
   * Why the directory the SHELL stands in cannot be placed, where the harness
   * should have said and did not (shell-cwd): Claude Code's event
   * `cwd` absent or relative. A relative write then lands
   * where this hook cannot see, so it is the guarded write; an absolute one
   * is placed as before. Absent: the shell's directory is known.
   */
  shellCwdUnknown?: string | undefined;
  /**
   * The shell's directory is the event's `cwd`, which may lie in a folder of
   * the gate (shell-cwd): a relative word is spelled again from
   * {@link gateRoot}, as an on-line `cd` is. Absent (a harness that names the
   * directory per call, `hook classify`, a direct caller): the directories
   * the pass is given are its starts, as before.
   */
  spellFromGateRoot?: boolean | undefined;
}

/** A policy that does not opt in, or no policy at all: the list and unreadable targets only. */
export const WRITE_SCOPE_OFF: WriteScopeContext = { optedIn: false, roots: [] };

/**
 * The write scope a loaded policy asks for, resolved from the gate root (the
 * loaded policy's own directory), the scratch and temp roots, and
 * `write_scope.roots`, exactly as the read roots are (point 2).
 */
export function resolveWriteScope(
  cwd: string,
  gateRoot: string,
  policy: Policy | null,
): WriteScopeContext {
  if (policy === null || !writeScopeOptedIn(policy)) return { ...WRITE_SCOPE_OFF, gateRoot };
  const roots = effectiveWriteRoots({
    gateRoot: resolvedPath(gateRoot) ?? gateRoot,
    systemRoots: resolveScratchRoots(cwd),
    ...(policy.write_scope?.roots === undefined ? {} : { declared: policy.write_scope.roots }),
  });
  const out: string[] = [];
  for (const root of roots) {
    for (const each of [root, resolvedPath(root) ?? root]) if (!out.includes(each)) out.push(each);
  }
  return { optedIn: true, roots: out, gateRoot };
}

/** The rule an entry for a write onto the guarded list reports. */
export const WRITE_GUARDED_RULE = "write-guarded";
/** The rule an entry for a write whose target cannot be read reports (decision B). */
export const WRITE_UNREADABLE_RULE = "write-unreadable";
/** The rule an entry for a write outside every root reports (opt-in). */
export const WRITE_OUT_OF_SCOPE_RULE = "write-out-of-scope";
/** The rule an entry for a resolved spelling's own class reports. */
export const WRITE_RESOLVED_RULE = "write-resolved-landing";
/** A delete, move or lock of the gate root, or of a folder that holds a guarded path. */
export const WRITE_GATE_ANCESTOR_RULE = "write-gate-ancestor";
/** A relative path from a shell outside the gate, judged as its absolute spelling too. */
export const WRITE_OUTSIDE_TWIN_RULE = "write-outside-twin";
/** The rule an entry for a write into a Hermes home's `cron/` or `skills/` reports (`core/agent-stores.ts`). */
export const AGENT_STORE_RULE = "agent-store-write";

/** Every rule this pass writes, so a caller can tell its entries from the classifier's. */
export const WRITE_LANDING_RULES: readonly string[] = [
  WRITE_GUARDED_RULE,
  WRITE_UNREADABLE_RULE,
  WRITE_OUT_OF_SCOPE_RULE,
  WRITE_RESOLVED_RULE,
  AGENT_STORE_RULE,
];

/**
 * The names of this hook's own location variables, in ONE place: the home
 * (`currentHomes`), the Claude Code config folder (`currentConfigDirs`) and
 * the project folder (`currentProjectDirs`). A chmod operand reading one is
 * never relaxed.
 */
const HOME_NAME = "HOME";
/**
 * The home of the agent this hook gates where the hook runs as another user (a
 * hosted daemon whose `HOME` is its store), set by the operator as
 * `APPROVAL_HERMES_HOME` is. Without it, every path in the agent's home is
 * "another user's home", so even its own skill script is `files.write.guarded`.
 * It lifts that only where this hook can search and read the agent's home.
 */
const AGENT_HOME_NAME = "APPROVAL_AGENT_HOME";
const CONFIG_DIR_NAME = "CLAUDE_CONFIG_DIR";
const PROJECT_DIR_NAME = "CLAUDE_PROJECT_DIR";
const HOOK_LOCATION_NAMES: readonly string[] = [HOME_NAME, AGENT_HOME_NAME, CONFIG_DIR_NAME, PROJECT_DIR_NAME];

/**
 * The homes the guarded list is anchored on, as given and resolved: `HOME`, and
 * the agent's ({@link agentHomes}), a home in full: its `~/.ssh` and the rest stay guarded.
 */
export function currentHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...givenAndResolved(env[HOME_NAME]), ...agentHomes(env)];
}

/** What {@link guardedEntryOf} answers for a path under a home that is not this hook's own. */
const ANOTHER_USERS_HOME = "another user's home";

/**
 * The agent's home ({@link AGENT_HOME_NAME}) as given and resolved, each
 * spelling kept only where it is one user's home: a path the guarded list,
 * knowing no home, calls another user's home while its parent is not
 * (`/home/<name>`, `/Users/<name>`, `/root`). A folder that holds homes
 * (`/`, `/home`, `/var`) or lies inside one (`/home/<name>/.ssh`) names no
 * home, so the name can lift that answer for one home only, never more.
 */
function agentHomes(env: NodeJS.ProcessEnv): string[] {
  return givenAndResolved(env[AGENT_HOME_NAME]).filter(
    (spelling) => guardedEntryOf(spelling, []) === ANOTHER_USERS_HOME && guardedEntryOf(dirname(spelling), []) !== ANOTHER_USERS_HOME,
  );
}

/**
 * Where this hook knows a Hermes home's stores to be, beside any `.hermes`
 * folder a path is read for by its text: the home the operator names
 * (`APPROVAL_HERMES_HOME`, `HERMES_HOME`, whatever the folder is called), the
 * `.hermes` of this hook's `HOME` and of the agent's (`APPROVAL_AGENT_HOME`),
 * each as given and resolved, and where each store itself resolves to (a
 * `skills/` that is a link to a folder elsewhere).
 */
function knownAgentStores(env: NodeJS.ProcessEnv = process.env): KnownStores {
  const homes = new Set<string>();
  for (const name of ["APPROVAL_HERMES_HOME", "HERMES_HOME"]) for (const home of givenAndResolved(env[name])) homes.add(home);
  for (const name of [HOME_NAME, AGENT_HOME_NAME]) {
    const home = env[name];
    if (home !== undefined && isAbsolute(home)) for (const each of givenAndResolved(join(home, ".hermes"))) homes.add(each);
  }
  const folders: { path: string; cls: AgentStoreClass }[] = [];
  for (const home of homes) {
    for (const [folder, cls] of Object.entries(AGENT_STORES)) {
      const real = resolvedPath(join(home, folder));
      if (real !== null && !folders.some((each) => each.path === real && each.cls === cls)) folders.push({ path: real, cls });
    }
  }
  return { homes: [...homes], folders };
}

/** A store a write reaches, and the path that reached it. */
type StoreLanding = { cls: AgentStoreClass; path: string };

/** The stores a file tool's declared paths reach: as spelled, where each lands, and with a leading `~` read as this hook's `HOME`. */
function declaredStoreLandings(declared: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): StoreLanding[] {
  const known = knownAgentStores(env);
  const out: StoreLanding[] = [];
  for (const each of declared) {
    const home = env[HOME_NAME];
    const spelled = [spelledAbsolute(cwd, each)];
    if (/^~(?=\/|$)/u.test(each) && home !== undefined && isAbsolute(home)) spelled.push(`${home}${each.slice(1)}`);
    for (const path of spelled.flatMap((word) => [word, ...landingPaths(word).paths])) {
      for (const cls of agentStoreClasses(path, false, known)) if (!out.some((found) => found.cls === cls)) out.push({ cls, path });
    }
  }
  return out;
}

/** The keys a file or read tool names a path under, over every harness's tools. */
const PATH_KEYS = ["file_path", "notebook_path", "path"] as const;

/** The call's own input, and each member of its `edits` that is an object: whatever may carry a path key. */
function namingInputs(toolInput: Record<string, unknown>): Record<string, unknown>[] {
  const edits = [toolInput["edits"]].flat().filter((edit): edit is Record<string, unknown> => typeof edit === "object" && edit !== null && !Array.isArray(edit));
  return [toolInput, ...edits];
}

/** Every path a call's own keys name: each of {@link PATH_KEYS}, the entries of `paths`, then the same of each edit in `edits`, each once. */
function declaredPaths(toolInput: Record<string, unknown>): string[] {
  return [...new Set(namingInputs(toolInput).flatMap((input) => {
    const keyed = PATH_KEYS.map((key) => readString(input, key)).filter((path) => path !== null);
    const listed = [input["paths"]].flat().filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
    return [...keyed, ...listed];
  }))];
}

/** The files a call's patch text names ({@link patchTextPaths}): none without one, or when it is not read ({@link pathsPastCap}). */
function patchedPaths(toolInput: Record<string, unknown>): string[] {
  const names = patchTextPaths(readString(toolInput, "patch") ?? "");
  return names.ok ? names.paths : [];
}

/** Why a file or read tool's call names more than this hook reads, or a name it cannot read, or `null`: such a call is refused, and nothing in it is judged. */
function pathsPastCap(toolInput: Record<string, unknown>): string | null {
  const names = patchTextPaths(readString(toolInput, "patch") ?? "");
  if (!names.ok) return `its patch text is not read: ${names.why}`;
  return declaredPaths(toolInput).length > PATCH_NAMES_MAX ? `it names more than ${String(PATCH_NAMES_MAX)} files` : null;
}

/**
 * Why a file or read tool's call names what this hook cannot read as a path, or
 * `null`: such a call is refused as one past a cap is. A list or an object in
 * the place of a name may name something; a number, `null` or an empty text
 * names nothing. A patch that is no text counts on a read tool; on a file tool
 * it is a guarded write ({@link unreadPatch}).
 */
function unreadName(toolInput: Record<string, unknown>, reads: boolean): string | null {
  const inputs = namingInputs(toolInput);
  const key = [...PATH_KEYS, ...(reads ? ["patch"] : [])].find((each) => inputs.some((input) => typeof (input[each] ?? "") === "object"));
  if (key !== undefined) return `its \`${key}\` is no text (name each path as plain text)`;
  return inputs.some((input) => [input["paths"]].flat().some((entry) => typeof (entry ?? "") === "object")) ? "an entry of its `paths` is no text (name each path as plain text)" : null;
}

/** Every path a file or read tool's call names, by a key or in its patch text, each once. */
function namedPaths(toolInput: Record<string, unknown>): string[] {
  return [...new Set([...declaredPaths(toolInput), ...patchedPaths(toolInput)])];
}

/** One name of a call: the place its payload states for it already, and every place it lands ({@link landingPaths}). */
interface BoundName {
  stated: string;
  places: readonly string[];
}

/**
 * What a payload adds so that a grant holds for where the call's files land and
 * for no other place: `files`, in the order named, or nothing when each name
 * lands at the place the payload states and nowhere else. A name that lands in
 * two places gives both, as a list of its own when the call has other names, so
 * two calls whose names land apart never read alike.
 *
 * The places are read once, when the call is judged.
 */
function boundFiles(names: readonly BoundName[]): { files?: (string | readonly string[])[] } {
  if (names.every(({ stated, places }) => places.length === 1 && places[0] === stated)) return {};
  const [only] = names;
  if (only !== undefined && names.length === 1) return { files: [...only.places] };
  return { files: names.map(({ places }) => (places.length === 1 ? (places[0] as string) : places)) };
}

/**
 * Every path a file tool's call names that may be the one written, for the
 * store classes: {@link namedPaths}, and a relative name in a patch text read
 * from a home as well (the event does not say where the tool reads it from).
 */
function storeTargets(toolInput: Record<string, unknown>): string[] {
  const relative = patchedPaths(toolInput).filter((path) => !isAbsolute(path));
  return [...namedPaths(toolInput), ...relative.map((path) => `/.hermes/${path}`)].filter((path) => !path.includes("\0"));
}

/**
 * The Claude Code config folder `CLAUDE_CONFIG_DIR` names in this hook's own
 * environment. Read where `HOME` is read: the operator sets it, and nothing
 * the agent writes reaches this process's environment. Absent or empty: none.
 * A relative value is joined to this hook process's cwd, as Claude Code
 * (started from that directory) would read it; every value has its `..`
 * collapsed lexically, and the folder is taken both that way and through
 * `realpath`. A leading `~` is not expanded: nothing expands it in an
 * environment variable, so `~/x` is a folder named `~` under the cwd.
 */
function currentConfigDirs(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string[] {
  const value = env[CONFIG_DIR_NAME];
  if (value === undefined || value.length === 0) return [];
  const lexical = isAbsolute(value) ? resolvePathSegments(value) : resolvePathSegments(cwd, value);
  if (!isAbsolute(lexical)) return [];
  const resolved = resolvedPath(lexical);
  return resolved === null || resolved === lexical ? [lexical] : [lexical, resolved];
}

/** An absolute path as given and, when it differs, as `realpath` resolves it; `[]` for anything else. */
function givenAndResolved(path: string | undefined): string[] {
  if (path === undefined || path.length === 0 || !isAbsolute(path)) return [];
  const resolved = resolvedPath(path);
  return resolved === null || resolved === path ? [path] : [path, resolved];
}

/**
 * What the guarded list is anchored on, for one judgement: the homes, the
 * config folders the hook knows, and (S2) the files a settings file names as
 * hook commands, read lazily.
 */
export interface LandingGuard {
  homes: readonly string[];
  configDirs: readonly string[];
  /** The hook scripts the settings name, folded path keys ({@link foldedPathKey}); read on first call. */
  hookScripts: () => ReadonlySet<string>;
  /** {@link guardedEntryOf} with this guard's homes and folders, kept per form while the guard is (absent: asked each time). */
  entryOf?: (form: string) => string | null;
  /** {@link guardedEntryBelow} likewise. */
  entryBelow?: (form: string) => string | null;
  /** The agent's home where it lifts anything ({@link landingGuardOf}), and main's guard, kept for a path under it this hook cannot read. */
  agent?: { homes: readonly string[]; main: LandingGuard };
}

/** The guard this hook's own environment gives, with the gate root the policy was loaded from. */
function currentGuard(env: NodeJS.ProcessEnv = process.env, gateRoot?: string): LandingGuard {
  return landingGuardOf(currentHomes(env), agentHomes(env), currentConfigDirs(env), currentProjectDirs(env, gateRoot));
}

/**
 * The guard for `homes` ({@link currentHomes}), which end with the agent's spellings `agent` ({@link agentHomes}).
 * The agent's home lifts anything only where this hook can read it: a settings
 * file there it cannot read (any error but "not there") keeps main's guard for
 * the whole home, and {@link judgeWriteLanding} keeps main's answer for a path
 * under it whose lookups fail ({@link agentHomeUnread}).
 */
export function landingGuardOf(homes: readonly string[], agent: readonly string[], configDirs: readonly string[], projectDirs: readonly string[]): LandingGuard {
  const home = homes.slice(0, homes.length - agent.length);
  const main = guardOf(home, [home[0] ?? null], configDirs, projectDirs);
  const first = agent[0];
  if (first === undefined || !HOOK_SETTINGS_FILES.every((name) => readableOrAbsent(join(first, ".claude", name)))) return main;
  return { ...guardOf(homes, [home[0] ?? null, first], configDirs, projectDirs), agent: { homes: agent, main } };
}

/** Can this process read `path`, or is nothing there? */
function readableOrAbsent(path: string): boolean {
  try {
    accessSync(path, fsConstants.R_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

function guardOf(homes: readonly string[], settingsHomes: readonly (string | null)[], configDirs: readonly string[], projectDirs: readonly string[]): LandingGuard {
  // Both answers read the form, the homes and the folders alone: kept per
  // form for as long as this guard is (one write pass), so a form landed in
  // several tree modes is tested once.
  const of = new Map<string, string | null>();
  const below = new Map<string, string | null>();
  let scripts: ReadonlySet<string> | undefined;
  return {
    homes,
    configDirs,
    hookScripts: () => (scripts ??= new Set(settingsHomes.flatMap((home) => [...namedHookScripts(home, configDirs, projectDirs)]))),
    entryOf: (form) => remembered(of, form, () => guardedEntryOf(form, homes, configDirs)),
    entryBelow: (form) => remembered(below, form, () => guardedEntryBelow(form, homes, configDirs)),
  };
}

/**
 * Is `form` under the agent's home with a lookup on the way this hook cannot
 * make (an lstat or readlink failing but for "not there"), or, for a tree, a
 * listing of it it cannot make? The landing walk reads such a lookup as "no
 * link", so only main's answer is sound there.
 */
function agentHomeUnread(form: string, homes: readonly string[], disk: DiskReads, tree: boolean): boolean {
  const parts = form.split("/").filter((part) => part.length > 0 && part !== ".");
  const key = foldedPathKey(form);
  for (const home of homes) {
    const anchor = foldedPathKey(home);
    if (key !== anchor && !key.startsWith(`${anchor}/`)) continue;
    for (let index = anchor.split("/").length - 1; index <= parts.length; index += 1) {
      const path = `/${parts.slice(0, index).join("/")}`;
      const entry = disk.entry(path);
      if ("unreadableLink" in entry) return true;
      if ("error" in entry) {
        if (entry.error === "ENOENT" || entry.error === "ENOTDIR") break;
        return true;
      }
      if (entry.link !== null) break;
      const listed = index === parts.length && tree ? disk.list(path) : [];
      if (typeof listed === "string" && listed !== "ENOTDIR" && listed !== "ENOENT") return true;
    }
  }
  return false;
}

/**
 * The project folders whose `.claude/settings*.json` are read, and what
 * `$CLAUDE_PROJECT_DIR` (and a relative word) in a hook command is read
 * against: the gate root, and `CLAUDE_PROJECT_DIR` from this hook's
 * environment when it is set and absolute (Claude Code sets it for hooks).
 * `..` collapsed lexically.
 */
function currentProjectDirs(env: NodeJS.ProcessEnv, gateRoot: string | undefined): string[] {
  const out: string[] = [];
  for (const each of [gateRoot, env[PROJECT_DIR_NAME]]) {
    if (each === undefined || each.length === 0 || !isAbsolute(each)) continue;
    const normal = resolvePathSegments(each);
    if (!out.includes(normal)) out.push(normal);
  }
  return out;
}

/** A path as one key, each segment folded ({@link foldFileName}): how two spellings of one file compare. */
function foldedPathKey(path: string): string {
  return `/${path.split("/").filter((part) => part.length > 0 && part !== ".").map(foldFileName).join("/")}`;
}

/**
 * Is a named hook script at `path`, or anywhere under it? Compared by folded
 * segments, so `/a/hooks2` is not above `/a/hooks/x.sh`.
 */
function hookScriptAtOrUnder(path: string, scripts: ReadonlySet<string>): boolean {
  if (scripts.size === 0) return false;
  const key = foldedPathKey(path);
  if (scripts.has(key)) return true;
  const prefix = key === "/" ? "/" : `${key}/`;
  for (const script of scripts) if (script.startsWith(prefix)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// S2: the hook scripts the settings name
// ---------------------------------------------------------------------------

/** The settings files read in each folder (Claude Code's user and local ones). */
const HOOK_SETTINGS_FILES: readonly string[] = ["settings.json", "settings.local.json"];

/** A settings file larger than this is not read (S2): the landing keeps the answer it had. */
export const HOOK_SETTINGS_MAX_BYTES = 1024 * 1024;

/**
 * The top-level keys whose string leaves are commands Claude Code runs later
 * without being asked: every hook command, and the status line. The helper
 * keys beside them run a command too (an API key, AWS or OpenTelemetry
 * header helper), so a script they name is guarded the same way.
 */
const HOOK_SETTINGS_COMMAND_KEYS: readonly string[] = ["hooks", "statusLine", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "otelHeadersHelper"];

/** Once per hook process for each set of folders: the settings do not change under one judgement. */
const namedHookScriptsMemo = new Map<string, ReadonlySet<string>>();

/** How many settings files {@link namedHookScripts} has tried to read in this process (read by the tests: the read is lazy and once). */
export const hookSettingsReads = { count: 0 };

/**
 * Every file a settings file names as a hook command, as folded path keys, as
 * given and as resolved. The settings read are `settings.json` and
 * `settings.local.json` in `~/.claude`, in the folder `CLAUDE_CONFIG_DIR`
 * names, and in `<project>/.claude` for each project folder (the gate root,
 * and `CLAUDE_PROJECT_DIR` when the hook has it absolute). Lazy: called only
 * when a landing is judged and is not guarded already, and read at most once
 * per hook process for the same folders. A file over
 * {@link HOOK_SETTINGS_MAX_BYTES}, not a regular file, or not JSON is
 * skipped, and that is not an error. No directory is walked. Nothing read is
 * logged or printed.
 *
 * A word of a command is a path when it starts with `/`, `~/`, `$HOME/`,
 * `${HOME}/` or `$CLAUDE_PROJECT_DIR/` (`${CLAUDE_PROJECT_DIR}/`), quotes
 * removed: `~` and `$HOME` are this hook's HOME, `$CLAUDE_PROJECT_DIR` each
 * project folder. A RELATIVE word that holds a `/` and no `$`, backtick, glob
 * character, brace or `=` (`./scripts/h.sh`, `tools/hooks/x.py`) is read
 * against each project folder too. A word that reads any other variable is
 * skipped: its value cannot be known here. The file itself is guarded, not
 * its folder (a tree written, moved or removed above it is, see
 * {@link hookScriptAtOrUnder}). A path under `/dev` is not taken.
 */
export function namedHookScripts(home: string | null, configDirs: readonly string[], projectDirs: readonly string[]): ReadonlySet<string> {
  const folders: string[] = [];
  if (home !== null) folders.push(join(home, ".claude"));
  for (const dir of configDirs) folders.push(dir);
  for (const dir of projectDirs) folders.push(join(dir, ".claude"));
  const unique = [...new Set(folders)];
  const key = JSON.stringify([home, projectDirs, unique]);
  const known = namedHookScriptsMemo.get(key);
  if (known !== undefined) return known;
  const scripts = new Set<string>();
  for (const folder of unique) {
    for (const name of HOOK_SETTINGS_FILES) {
      hookSettingsReads.count += 1;
      const document = readJsonDocument(join(folder, name), { maxBytes: HOOK_SETTINGS_MAX_BYTES });
      if (document === null || typeof document.value !== "object" || document.value === null || Array.isArray(document.value)) continue;
      const settings = document.value as Record<string, unknown>;
      for (const commandKey of HOOK_SETTINGS_COMMAND_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(settings, commandKey)) continue;
        for (const command of jsonStringLeaves(settings[commandKey])) {
          for (const path of hookCommandPaths(command, home, projectDirs)) {
            scripts.add(foldedPathKey(path));
            const resolved = resolvedPath(path);
            if (resolved !== null) scripts.add(foldedPathKey(resolved));
          }
        }
      }
    }
  }
  namedHookScriptsMemo.set(key, scripts);
  return scripts;
}

/** The words of one hook command that are paths, expanded and `..`-collapsed (see {@link namedHookScripts}). */
function hookCommandPaths(command: string, home: string | null, projectDirs: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of command.split(/[\s;&|()<>`]+/u)) {
    const word = raw.replace(/["']/gu, "");
    const paths: string[] = [];
    if (word.startsWith("/")) paths.push(word);
    else if (word.startsWith("~/")) {
      if (home !== null) paths.push(`${home}${word.slice(1)}`);
    } else if (word.startsWith("$HOME/")) {
      if (home !== null) paths.push(`${home}${word.slice("$HOME".length)}`);
    } else if (word.startsWith("${HOME}/")) {
      if (home !== null) paths.push(`${home}${word.slice("${HOME}".length)}`);
    } else if (word.startsWith("$CLAUDE_PROJECT_DIR/")) {
      for (const dir of projectDirs) paths.push(`${dir}${word.slice("$CLAUDE_PROJECT_DIR".length)}`);
    } else if (word.startsWith("${CLAUDE_PROJECT_DIR}/")) {
      for (const dir of projectDirs) paths.push(`${dir}${word.slice("${CLAUDE_PROJECT_DIR}".length)}`);
    } else if (word.includes("/") && !/[$`*?[\]{}=~]/u.test(word)) {
      // A relative word naming a file under the project (`./scripts/h.sh`).
      for (const dir of projectDirs) paths.push(`${dir}/${word}`);
    }
    for (const path of paths) {
      if (!isAbsolute(path)) continue;
      const normal = resolvePathSegments(path);
      // A device (`2>/dev/null`, `>/dev/stderr`) is no script, and guarding it
      // would make `tee /dev/null` a card. In this extraction only: a landing
      // under /dev is judged as before.
      if (normal === "/dev" || normal.startsWith("/dev/")) continue;
      out.push(normal);
    }
  }
  return out;
}

/** Where one write lands, as {@link judgeWriteLanding} reads it. */
export type WriteLanding =
  | { kind: "guarded"; rule: string; path: string; why: string }
  | { kind: "out"; path: string }
  | { kind: "in" };

/**
 * THE scope test (point 3), for the shell pass and the file tools alike.
 *
 * `spelled` is one absolute spelling with every `..` kept
 * ({@link spelledAbsolute}). The list is tested first, on the word as spelled
 * (`..` collapsed by text) and on every landing: the lexical one, the kernel's
 * (each symlink resolved before the `..` after it, {@link landingPaths}), and,
 * where the last component is an existing symlink, the link itself as well as
 * its target. Only then the roots, and only for a policy that opts in.
 */
export function judgeWriteLanding(
  spelled: string,
  scope: WriteScopeContext,
  guard: LandingGuard = currentGuard(process.env, scope.gateRoot),
  tree: boolean | "listed" = false,
  /** The disk lookups one hook call shares ({@link memoDiskReads}); each asks the disk when absent. */
  disk: DiskReads = DIRECT_DISK,
): WriteLanding {
  const { homes, configDirs } = guard;
  // Longer than any path the kernel opens (PATH_MAX is 1024 on macOS and 4096
  // on Linux): it cannot land anywhere this hook can name, and walking it one
  // component at a time is the cost a 1 MiB word must not buy. Guarded.
  if (spelled.length > MAX_LANDING_BYTES) {
    return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: spelled.slice(0, 80), why: `a path of ${String(spelled.length)} bytes is longer than any the kernel opens, so where it lands cannot be placed` };
  }
  const { text, landing, distinct } = landingFormsOf(spelled, disk);
  const agent = guard.agent;
  if (agent !== undefined && distinct.some((form) => agentHomeUnread(form, agent.homes, disk, tree !== false))) {
    return judgeWriteLanding(spelled, scope, agent.main, tree, disk);
  }
  for (const form of distinct) {
    const entry = guard.entryOf === undefined ? guardedEntryOf(form, homes, configDirs) : guard.entryOf(form);
    if (entry !== null) {
      return { kind: "guarded", rule: WRITE_GUARDED_RULE, path: form, why: `${form} is on the guarded list (${entry})` };
    }
  }
  // S2: a file a settings file names as a hook command, read only now, when
  // nothing above has guarded the landing.
  const scripts = guard.hookScripts();
  if (scripts.size > 0) {
    for (const form of distinct) {
      if (scripts.has(foldedPathKey(form))) {
        return { kind: "guarded", rule: WRITE_GUARDED_RULE, path: form, why: `${form} is on the guarded list (${HOOK_SCRIPT_ENTRY})` };
      }
    }
  }
  // A TREE written at the landing (a recursive copy, a move, a link, an
  // archive, a clone) holds names this hook never reads: an entry under it is
  // within reach.
  if (tree !== false) {
    for (const form of distinct) {
      const entry = guard.entryBelow === undefined ? guardedEntryBelow(form, homes, configDirs) : guard.entryBelow(form);
      if (entry !== null) {
        return { kind: "guarded", rule: WRITE_GUARDED_RULE, path: form, why: `a tree written at ${form} can hold ${entry}, which is on the guarded list` };
      }
    }
    // S2: a tree written at a folder above a named hook script replaces it.
    // Only a real tree writer (`tree === true`), not rule A's list words:
    // `git add .` at a project root whose settings name a script under it
    // stays as it was.
    if (tree === true) {
      for (const form of distinct) {
        if (hookScriptAtOrUnder(form, scripts)) {
          return { kind: "guarded", rule: WRITE_GUARDED_RULE, path: form, why: `a tree written at ${form} can replace ${HOOK_SCRIPT_ENTRY}, which is on the guarded list` };
        }
      }
    }
    // A directory holding `.git` (a folder, or a worktree's file) holds a
    // hooks folder: a tree written there can lay one down. A landing that does
    // not exist yet holds none today (what the tree itself carries is not
    // read: see the hand-back).
    if (TREE_AT_A_CHECKOUT_IS_GUARDED && tree === true) {
      for (const form of new Set([...landing.paths, ...distinct])) {
        // `lstat`, through the call's disk reads: nothing there is an error.
        if ("error" in disk.entry(join(form, ".git"))) continue;
        return { kind: "guarded", rule: WRITE_GUARDED_RULE, path: form, why: `a tree written at ${form} can reach ${join(form, ".git", "hooks")}, a git hooks folder on the guarded list` };
      }
    }
  }
  if (landing.unknown) {
    return {
      kind: "guarded",
      rule: WRITE_UNREADABLE_RULE,
      path: text,
      why: `where ${spelled} lands cannot be placed (a link loop or a process handle), so it cannot be tested against the guarded list`,
    };
  }
  if (!scope.optedIn) return { kind: "in" };
  for (const path of landing.paths) {
    if (isInWriteScope(path, scope.roots)) continue;
    if (DECISION_D_OVERWRITE_IS_GUARDED && existsSync(path)) {
      return { kind: "guarded", rule: WRITE_GUARDED_RULE, path, why: `${path} is an existing file outside every write root (decision D)` };
    }
    return { kind: "out", path };
  }
  return { kind: "in" };
}

/** The forms {@link judgeWriteLanding} tests a spelling by: its text, where the disk lands it, and its parent's landings with its name. */
interface LandingForms {
  text: string;
  landing: { paths: string[]; unknown: boolean };
  /** Each form once, in order. */
  distinct: string[];
}

/**
 * {@link LandingForms} of a spelling: the disk's answer alone, so kept for
 * the call where the disk reads are ({@link DiskReads.landingForms}). A
 * spelling is landed once in each tree mode (a copy into a pattern of every
 * entry lands each entry as a write, a listed word and a tree, and its
 * source's name under each): one reading of the disk serves them all.
 */
function landingFormsOf(spelled: string, disk: DiskReads): LandingForms {
  const known = disk.landingForms?.get(spelled);
  if (known !== undefined) return known;
  const text = resolvePathSegments(spelled);
  const landing = landingPaths(spelled, null, disk);
  const forms = [text, ...landing.paths];
  const name = basename(text);
  if (name.length > 0) forms.push(join(canonicalPath(dirname(text), disk), name));
  const tail = basename(spelled);
  if (tail !== ".." && tail !== "." && tail.length > 0) {
    const parent = kernelLanding(dirname(spelled), null, disk);
    if (parent !== null) forms.push(join(parent, tail));
  }
  // Each form once, in order: the readings of a plain path are often the same
  // path, and every test below answers by the form alone (cost: a pattern
  // matching every entry of a directory lands each entry).
  const found: LandingForms = { text, landing, distinct: [...new Set(forms)] };
  disk.landingForms?.set(spelled, found);
  return found;
}

/** Bins whose every operand is a path they write (deletes are not writes here: point 7). */
const LANDING_WRITE_EVERY: ReadonlySet<string> = new Set(["touch", "truncate", "mkdir", "tee"]);
/** The deletes: never judged as writes, but each changes the paths after it. */
const LANDING_DELETE_EVERY: ReadonlySet<string> = new Set(["rm", "rmdir", "shred", "unlink"]);

/** chmod's long options that do not recurse (GNU's; BSD chmod has none). */
const CHMOD_PLAIN_LONG_OPTIONS: ReadonlySet<string> = new Set(["--changes", "--silent", "--quiet", "--verbose", "--reference", "--preserve-root", "--no-preserve-root", "--help", "--version"]);

/**
 * Names the shell sets or gives a meaning, and names that locate a guarded
 * place by convention: a chmod operand that reads one is never relaxed. The
 * hook's own location names ({@link HOOK_LOCATION_NAMES}) and the names this
 * pass reads from its environment ({@link STEERING_NAMES}) come from their own
 * lists; every `BASH*`, `ZSH*`, `COMP*`, `XDG_*` and `GIT_*` name too.
 */
const SHELL_SPECIAL_NAMES: ReadonlySet<string> = new Set([
  "_", "REPLY", "BASH_REMATCH", "PWD", "OLDPWD", "OPTARG", "OPTIND", "IFS", "PATH", "CDPATH",
  "INIT_CWD", "MAPFILE", "PIPESTATUS", "FUNCNAME", "LINENO", "RANDOM", "SECONDS", "PPID", "SHLVL",
  "UID", "EUID", "HOSTNAME", "COPROC", "argv", "status", "path", "cdpath", "fpath", "psvar", "match", "MATCH", "MBEGIN", "MEND", "mbegin", "mend",
  "ZDOTDIR", "GNUPGHOME",
]);

/** Is this a name the shell, the hook or the harness gives a meaning? */
function shellSpecialName(name: string): boolean {
  return SHELL_SPECIAL_NAMES.has(name) || HOOK_LOCATION_NAMES.includes(name) || STEERING_NAMES.includes(name) || /^(?:BASH|ZSH|COMP|XDG_|GIT_)/u.test(name);
}

/** One plain parameter and nothing else (`$X`, `${X}`, `$1`): its name, or `null`. */
function plainParameterName(word: string): string | null {
  const match = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\}|([1-9]))$/u.exec(word);
  return match === null ? null : ((match[1] ?? match[2] ?? match[3]) as string);
}

/** A word with no expansion character at all: no `$`, backtick, substitution, brace, glob or `=name` head. */
function plainLiteralWord(word: string): boolean {
  return !/[$`{}*?[\]]/u.test(word) && !word.includes(SUBSTITUTION_SENTINEL) && !word.startsWith("=");
}

/**
 * The two relaxed shapes of an unread chmod operand, read from the text
 * alone, or `null`: (a) the whole word one plain parameter (`$SCRIPT`,
 * `"$f"`, `$1`); (b) a literal prefix with no expansion
 * character (no `~` either), `/`, and a final segment that is one plain
 * parameter (`scripts/$NAME`, `./$NAME`). Whether it is relaxed is decided
 * in {@link refineWriteLandings} (the line must not set the name; the prefix
 * is judged as a tree).
 */
export function chmodRelaxedShape(word: string): { name: string; prefix: string | null } | null {
  const whole = plainParameterName(word);
  if (whole !== null) return { name: whole, prefix: null };
  const slash = word.lastIndexOf("/");
  if (slash <= 0) return null;
  const name = plainParameterName(word.slice(slash + 1));
  const prefix = word.slice(0, slash);
  if (name === null || !plainLiteralWord(prefix) || prefix.startsWith("~")) return null;
  return { name, prefix };
}

/**
 * May a chmod take the plain chmod path (it is not, and cannot become,
 * recursive)? Every word before `--` up to and including the
 * mode is a plain literal (so `chmod $R 755 $D`, `R=-R; chmod $R 755 $D`,
 * `chmod {-R,-v} 755 $D`, `chmod "$@"` and `chmod -$F x` are not); the
 * options are chmod's own (`-[RcfvhHLP]+`, main's `chmodFiles`) without `R`
 * and long ones known not to recurse; after the mode, every word is a plain
 * literal that is no recursing option, or one of the two relaxed shapes.
 */
export function chmodPlainArgv(args: readonly string[]): boolean {
  let modeSeen = false;
  for (const arg of args) {
    if (arg === "--") return modeSeen;
    if (modeSeen && chmodRelaxedShape(arg) !== null) continue;
    if (!plainLiteralWord(arg)) return false;
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      if (!CHMOD_PLAIN_LONG_OPTIONS.has(equals === -1 ? arg : arg.slice(0, equals))) return false;
      continue;
    }
    if (arg.startsWith("-") && arg.slice(1).includes("R")) return false;
    if (!modeSeen && /^-[cfvhHLP]+$/u.test(arg)) continue;
    modeSeen = true;
  }
  return true;
}

/** The packaging rows APRV-402 re-reads, whose candidates over-include on purpose. */
const LANDING_PACKAGING_RULES: ReadonlySet<string> = new Set([
  "tar-extract",
  "tar-create",
  "gunzip-write",
  "base64-write",
  "openssl-digest-out",
  "npm-pack",
]);
/** The binaries of those rows, for a segment the classifier will not answer on its own text. */
const LANDING_PACKAGING_BINS: ReadonlySet<string> = new Set(["tar", "gunzip", "base64", "openssl", "npm"]);

/**
 * The snapshot rule, in ONE place: which earlier segments make a later write's
 * landing unreadable when their target is a prefix of, or equal to, that
 * write's path. A landing read from the disk is a snapshot taken before the
 * line runs, so it is not trusted once the same line may have changed a
 * component of the path: `ln -s ~/.ssh ws/link; echo x >
 * ws/link/authorized_keys`, `mv a.d b.d && echo x > b.d/y`. Keys are the kinds
 * of change; a kind set to `false` stops counting.
 */
export const SNAPSHOT_CHANGERS: Record<"write" | "move" | "link" | "remove" | "mkdir", boolean> = {
  /**
   * A redirect, `tee`, `touch`, `truncate`, `chmod`, `sed -i`, `dd`, a
   * download. OFF, deliberately, against the letter of the brief's addition:
   * none of them can make a path component a symlink (a redirect follows a
   * link and never makes one), so none can move where a later write lands, and
   * counting them made `echo a > f && echo b >> f` a card. Measured on the
   * design's last-day corpus: 195 of 246 guarded Bash calls came from this
   * rule with `write` and `mkdir` on, 24 with them off. Turn on to follow the
   * brief's list literally.
   */
  write: false,
  /** `mv`, its destination and its sources. */
  move: true,
  /** `ln`, and `cp`, `install`, `rsync` and the packaging rows, which can make or copy a link. */
  link: true,
  /** `rm`, `rmdir`, `shred`, `unlink`, and any other `files.delete.*` segment. */
  remove: true,
  /**
   * `mkdir`. OFF for the reason `write` is: it makes a real directory where
   * none was, which is where the hook already lands a path not yet there
   * (`mkdir -p build && echo x > build/out.txt` is APRV-511's own "ordinary
   * work" control). Turn on to follow the brief's list literally.
   */
  mkdir: false,
};

/** One judged write, before it is attached to a segment. */
interface WriteFinding {
  text: string;
  cls: string;
  rule: string;
  path: string;
  note: string;
}

/**
 * The names read from this hook's own environment (or, for `PWD`, its working
 * directory) unless the line sets them. `HERMES_HOME` is read as the Hermes
 * pass reads it (`APPROVAL_HERMES_HOME`, else `HERMES_HOME`): the operator sets
 * it, and nothing the agent writes reaches this process's environment.
 */
const STEERING_NAMES: readonly string[] = ["HOME", "PWD", "TMPDIR", "HERMES_HOME"];

/** Bins that set a shell variable by name (beside a bare `NAME=value`). */
const VARIABLE_SETTERS: ReadonlySet<string> = new Set([
  "read", "export", "declare", "typeset", "local", "readonly", "unset", "getopts", "mapfile", "readarray",
  "for", "select", "let", "printf", "eval", "source", ".", "set",
]);

/** What a line tells this pass about one variable. */
interface LineVariable {
  /** The shape index of its one bare assignment, or -1 when it has none. */
  at: number;
  value: string;
  /** Set twice, conditionally, by `read` or another setter, or as a prefix: never resolved. */
  tainted: boolean;
  /**
   * Every bare, unconditional assignment, in line order (S1 of #709, the
   * two-step form): read only by {@link resolveWriteWord}'s `asAssigned`
   * reading of a {@link STEERING_NAMES} name, and only while `unsure` is
   * unset. An ordinary name set twice stays unresolved, as before.
   */
  sets: { at: number; value: string }[];
  /** Tainted for any reason but a second bare assignment (a setter, a condition, a prefix, two in one segment). */
  unsure: boolean;
}

/**
 * Why a target word is zsh's equals expansion (S2, N1), or `null`: an
 * unquoted, unescaped `=` opening it and anything but `=` after it, which zsh
 * replaces by the path of a program on PATH (unless `NO_EQUALS`). The ONE
 * check, read wherever this pass places a word. A spelling that only begins
 * with `=` after a variable is resolved is not this form: zsh does not
 * equals-expand the result of a parameter expansion (read in a lab).
 */
function equalsExpansionOf(shape: CommandSegmentShape | undefined, word: string): string | null {
  if (!word.startsWith("=") || !(shape?.equalsWords?.includes(word) ?? false)) return null;
  return `${word} is zsh's equals expansion, the path of a program found on PATH, which this hook does not read`;
}

/** The variables a line's own words assign, and how far each may be trusted. */
function lineVariables(shapes: readonly CommandSegmentShape[]): Map<string, LineVariable> {
  const vars = new Map<string, LineVariable>();
  const taint = (name: string): void => {
    const known = vars.get(name);
    vars.set(name, { at: known?.at ?? -1, value: known?.value ?? "", tainted: true, sets: known?.sets ?? [], unsure: true });
  };
  for (const [index, shape] of shapes.entries()) {
    for (const assignment of shape.assignments) {
      const equals = assignment.indexOf("=");
      const name = assignment.slice(0, equals).replace(/\+$/u, "").replace(/\[.*$/su, "");
      // An assignment zsh equals-expands (`X==tool`) holds a program's path, not its text (S2, N1).
      if (shape.bin !== null || shape.conditional || assignment.slice(0, equals).endsWith("+") || (shape.equalsAssignments?.includes(assignment) ?? false)) {
        taint(name);
        continue;
      }
      const value = assignment.slice(equals + 1);
      const known = vars.get(name);
      if (known !== undefined) {
        // Set again: never resolved as an ordinary name. The steering names'
        // second reading follows the sets in order, unless two share a segment.
        // (Appended in place, and only the last set compared: the sets are in
        // line order, so a line of many assignments stays linear.)
        const again = known.sets.length > 0 && (known.sets[known.sets.length - 1] as { at: number }).at === index;
        known.sets.push({ at: index, value });
        vars.set(name, { ...known, tainted: true, unsure: known.unsure || again });
        continue;
      }
      vars.set(name, { at: index, value, tainted: false, sets: [{ at: index, value }], unsure: false });
    }
    if (shape.bin !== null && VARIABLE_SETTERS.has(basename(shape.bin))) {
      for (const arg of shape.args) {
        const word = arg.replace(/^-[A-Za-z]*v/u, "");
        const match = /^([A-Za-z_][A-Za-z0-9_]*)/u.exec(word);
        if (match !== null) taint(match[1] as string);
      }
    }
    // A `$(…)` assigns in its own subshell: whatever it sets is never the line's.
    for (const inner of shape.substitutions) {
      for (const each of commandSegmentShapes(inner) ?? []) {
        for (const assignment of each.assignments) taint(assignment.slice(0, Math.max(0, assignment.indexOf("="))).replace(/\+$/u, ""));
      }
    }
  }
  return vars;
}

/** The last of `sets` (in line order) before shape `at`, by bisection, or `null`. */
function lastSetBefore(sets: readonly { at: number; value: string }[], at: number): { at: number; value: string } | null {
  let low = 0;
  let high = sets.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sets[middle] as { at: number }).at < at) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? null : (sets[low - 1] as { at: number; value: string });
}

/** A word, resolved the way the shell would, or why it cannot be. */
type ResolvedWord = { unreadable: string } | { spellings: string[] };

/**
 * Resolve one target word in the shell's own order (point 1): brace groups,
 * then a leading `~`, then `$NAME` / `${NAME}`, the line's own assignments
 * recursively. It gives up rather than guessing: a command substitution, a
 * name the line does not set (or sets twice, conditionally, by `read`, as a
 * prefix), a parameter expansion with an operator (`${X:-a}`, `${#X}`), a
 * special parameter, or `~`, `$HOME`, `$PWD` or `$TMPDIR` on a line that sets
 * that name (a `cd` sets `PWD`).
 *
 * `asAssigned` is the second reading of #709's owed row (S1): a
 * {@link STEERING_NAMES} name the line itself sets (`HERMES_HOME=.approval/log;
 * echo x >> $HERMES_HOME/events.jsonl`) is read with the value the line gives
 * it, under exactly the rules an ordinary name is (`D=`): set once, with no
 * setter, unconditionally, before the word. Never in place of the reading
 * above: a caller that judges where a word lands keeps "unreadable" (the
 * guarded class), and only the callers that ADD the classes a resolved
 * spelling earns ask for this one too ({@link resolvedOrAssigned}). A `cd`
 * before the word leaves `$PWD` unread here as well. `~` is not read this
 * way: a line that assigns `HOME` is refused by the classifier before this
 * pass runs.
 */
function resolveWriteWord(
  word: string,
  at: number,
  line: {
    shapes: readonly CommandSegmentShape[];
    vars: Map<string, LineVariable>;
    cwd: string;
    env: NodeJS.ProcessEnv;
    /** The shell may stand in more than one directory (an event `cwd` beside the hook's): `$PWD` is not one value. */
    pwdUnknown?: boolean;
  },
  depth = 0,
  asAssigned = false,
): ResolvedWord {
  if (depth > 8) return { unreadable: `${word} expands through more than eight variables` };
  if (word.includes(SUBSTITUTION_SENTINEL) || word.includes("`")) {
    return { unreadable: `${word} holds a command substitution` };
  }
  const candidates = braceCandidates(word);
  if (candidates === null) return { unreadable: `${word} expands to more brace alternatives than this hook reads` };
  const changesDirectoryBefore = (): boolean =>
    line.shapes.slice(0, at).some((shape) => shape.bin !== null && ["cd", "pushd", "popd"].includes(basename(shape.bin)));
  const steered = (name: string): boolean => line.vars.has(name) || (name === "PWD" && changesDirectoryBefore());
  const spellings: string[] = [];
  for (const candidate of candidates) {
    let text = candidate;
    const tilde = /^~([^/]*)(?=\/|$)/u.exec(text);
    if (tilde !== null) {
      const prefix = tilde[1] as string;
      if (prefix === "") {
        const home = line.env["HOME"];
        if (steered("HOME") || home === undefined || home.length === 0) return { unreadable: `${word} names ~ on a line that sets HOME, or with no HOME` };
        text = `${home}${text.slice(1)}`;
      } else if (prefix === "+") {
        text = `.${text.slice(2)}`;
      } else {
        return { unreadable: `${word} opens with a tilde prefix this hook does not expand` };
      }
    }
    let failed = null as string | null;
    // `[^{}$]*` stops at the next `$` or brace, so an unclosed `${` costs the
    // distance to the next one, not the rest of the word (linear, not
    // quadratic, in a word of 250,000 `${`). A `${` it does not close is a
    // form this hook does not read.
    text = text.replace(/\$\{([^{}$]*)\}|\$\{|\$([A-Za-z_][A-Za-z0-9_]*)|\$(.?)/gu, (match, braced?: string, bare?: string) => {
      if (failed !== null) return match;
      const name = braced ?? bare;
      if (name === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
        failed = `${word} holds ${match}, a parameter expansion this hook does not read (a default, a length, a substitution or a special parameter)`;
        return match;
      }
      if (STEERING_NAMES.includes(name)) {
        if (steered(name)) {
          // The second reading (S1 of #709): the value the line assigns, read
          // below as an ordinary name's is. A `cd` before the word sets `PWD`.
          if (!asAssigned || (name === "PWD" && changesDirectoryBefore())) {
            failed = `${word} reads $${name} on a line that sets it`;
            return match;
          }
        } else {
          const value =
            name === "PWD"
              ? line.pwdUnknown === true
                ? undefined
                : line.cwd
              : name === "HERMES_HOME"
                ? (line.env["APPROVAL_HERMES_HOME"] ?? line.env["HERMES_HOME"])
                : line.env[name];
          if (value === undefined || value.length === 0) {
            failed = `${word} reads $${name}, which this hook does not have`;
            return match;
          }
          return value;
        }
      }
      const known = line.vars.get(name);
      // The two-step form (S1 of #709): in the second reading a steering name
      // set several times, each time bare and unconditionally, takes its last
      // value before the word, which reads the one before it in turn
      // (`HERMES_HOME=.approval; HERMES_HOME=$HERMES_HOME/log`). Bounded by
      // the depth above: past eight steps the word is unreadable.
      const set = asAssigned && STEERING_NAMES.includes(name) && known !== undefined && !known.unsure ? lastSetBefore(known.sets, at) : null;
      if (set === null && (known === undefined || known.tainted || known.at < 0 || known.at >= at)) {
        failed = `${word} reads $${name}, which the line does not set once, unconditionally and before it`;
        return match;
      }
      const from = set ?? (known as LineVariable);
      const inner = resolveWriteWord(from.value, from.at, line, depth + 1, asAssigned);
      if ("unreadable" in inner) {
        failed = inner.unreadable;
        return match;
      }
      if (inner.spellings.length !== 1 || /\s/u.test(inner.spellings[0] as string)) {
        failed = `${word} reads $${name}, whose value the shell would split or expand into several words`;
        return match;
      }
      return inner.spellings[0] as string;
    });
    if (failed !== null) return { unreadable: failed };
    if (text.includes("$")) return { unreadable: `${word} still holds a $ after resolution` };
    spellings.push(text);
  }
  return { spellings };
}

/** The literal directory a pattern word starts from: every segment before the first pattern one. */
function staticPrefix(text: string): string {
  const parts = text.split("/");
  const kept: string[] = [];
  for (const part of parts) {
    if (/[*?[{]/u.test(part)) break;
    kept.push(part);
  }
  return kept.join("/") || (text.startsWith("/") ? "/" : ".");
}

/** A copy, move or link INTO a directory, as the write pass reads it. */
interface IntoDir {
  dir: string;
  sources: string[];
  /** Does the binary write a tree (a move, a link, an rsync, a recursive copy)? */
  tree: boolean;
  /** Do its contents land at `dir` itself (`src/`, `.`, `ln -n`)? */
  contents: boolean;
}

/**
 * THE tar reader (rule B): one strict table, used for both questions, what
 * the segment does and where an extract lands.
 *
 * Modes: `-x` / `--extract` / `--get` (extract), `-c` / `--create` (create),
 * `-t` / `--list` (list); exactly one. Short flags without a value: `v z j J
 * k m o p O`; with a value (attached, or the next word): `f`, `C`. Long
 * options, spelled exactly (no abbreviation): `--verbose --gzip --gunzip
 * --ungzip --bzip2 --xz --keep-old-files --touch --no-same-owner
 * --preserve-permissions --same-permissions --to-stdout`, and with a value
 * (`=` or the next word): `--file --directory --exclude --strip-components`.
 * An old bundled first word (`tar xzf a.tar`) is read letter by letter by the
 * same table, each value letter taking the next word. At most one `-C` /
 * `--directory`. Anything else (another flag, a prefix of a long option, a
 * second `-C`, no mode or two, an assignment on the segment, `TAR_OPTIONS` or
 * `TAR_READER_OPTIONS` in the hook's environment) is unreadable.
 */
const TAR_MODES: Readonly<Record<string, "extract" | "create" | "list">> = { x: "extract", c: "create", t: "list" };
const TAR_LONG_MODES: Readonly<Record<string, "extract" | "create" | "list">> = { "--extract": "extract", "--get": "extract", "--create": "create", "--list": "list" };
const TAR_SHORT = "vzjJkmopO";
const TAR_SHORT_VALUE = "fC";
const TAR_LONG: readonly string[] = [
  "--verbose", "--gzip", "--gunzip", "--ungzip", "--bzip2", "--xz",
  "--keep-old-files", "--touch", "--no-same-owner", "--preserve-permissions", "--same-permissions", "--to-stdout",
];
const TAR_LONG_VALUE: readonly string[] = ["--file", "--directory", "--exclude", "--strip-components"];
/** The tar names read as tar (the two others are refused upstream today: no rule). */
const TAR_BINS: ReadonlySet<string> = new Set(["tar", "gtar", "bsdtar"]);

/** What a tar segment does and its one `-C`, or why that cannot be read. */
export function readTar(
  args: readonly string[],
  assignments: readonly string[],
  env: NodeJS.ProcessEnv,
): { mode: "extract" | "create" | "list"; directory: string | null } | { unreadable: string } {
  if (assignments.length > 0) return { unreadable: `an assignment on the tar segment (${assignments[0] as string}) may set its options` };
  for (const name of ["TAR_OPTIONS", "TAR_READER_OPTIONS"]) {
    const value = env[name];
    if (value !== undefined && value.length > 0) return { unreadable: `${name} is set in the environment, adding flags the line does not show` };
  }
  const modes = new Set<"extract" | "create" | "list">();
  const directories: string[] = [];
  /** One letter, read by the table; a value letter takes `value`. */
  const letter = (each: string, value: () => string | undefined): string | null => {
    const mode = TAR_MODES[each];
    if (mode !== undefined) {
      modes.add(mode);
      return null;
    }
    if (TAR_SHORT_VALUE.includes(each)) {
      const taken = value();
      if (taken === undefined) return `-${each} has no value`;
      if (each === "C") directories.push(taken);
      return null;
    }
    if (TAR_SHORT.includes(each)) return null;
    return `-${each} is not a flag this hook reads for tar`;
  };
  let operandsOnly = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (operandsOnly) continue;
    if (arg === "--") {
      operandsOnly = true;
      continue;
    }
    if (at === 0 && /^[A-Za-z]+$/u.test(arg)) {
      let next = at + 1;
      for (const each of arg) {
        const failed = letter(each, () => args[next++]);
        if (failed !== null) return { unreadable: `the bundled first word ${arg}: ${failed}` };
      }
      at = next - 1;
      continue;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      const mode = TAR_LONG_MODES[name];
      if (mode !== undefined && equals === -1) {
        modes.add(mode);
        continue;
      }
      if (TAR_LONG_VALUE.includes(name)) {
        const value = equals === -1 ? args[(at += 1)] : arg.slice(equals + 1);
        if (value === undefined) return { unreadable: `${name} has no value` };
        if (name === "--directory") directories.push(value);
        continue;
      }
      if (equals === -1 && TAR_LONG.includes(name)) continue;
      return { unreadable: `${arg} is not an option this hook reads for tar (an exact spelling only)` };
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let index = 1; index < arg.length; index += 1) {
        const each = arg[index] as string;
        const rest = arg.slice(index + 1);
        let consumed = false;
        const failed = letter(each, () => {
          consumed = true;
          return rest.length > 0 ? rest : args[(at += 1)];
        });
        if (failed !== null) return { unreadable: failed };
        if (consumed) break;
      }
    }
  }
  if (modes.size !== 1) return { unreadable: modes.size === 0 ? "no mode is read" : "more than one mode is read" };
  if (directories.length > 1) return { unreadable: `${String(directories.length)} directories are named with -C, and each one moves the next` };
  return { mode: [...modes][0] as "extract" | "create" | "list", directory: directories[0] ?? null };
}

/** The value half of a `key=value` operand (`dd of=FILE`), or `null`. */
function operandValue(arg: string): string | null {
  if (arg.startsWith("-")) return null;
  const match = /^[A-Za-z_][A-Za-z0-9_.-]*=(.+)$/su.exec(arg);
  return match === null ? null : (match[1] as string);
}

/** Main's write candidates, plus the value of each `key=value` operand. */
function writeCandidatesWithValues(args: readonly string[]): string[] {
  const out = writeCandidates(args);
  for (const arg of args) {
    const value = operandValue(arg);
    if (value !== null && !out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * The programs known to write TREES that main does not class as a workspace
 * write (rule A): their words are judged against the list with the whole tree
 * test, the checkout on the disk included. A name, not a flag table.
 */
const TREE_PROGRAMS: ReadonlySet<string> = new Set(["rsync", "scp", "sftp", "install", "ditto", "unzip", "cpio", "pax", "7z", "7za", "7zz", "jar", "rclone"]);

/**
 * Rule A's words: every word of the segment but the program's name, the value
 * half of each `--opt=value`, and each tail of a short cluster (`-oDIR` gives
 * `oDIR`'s tail `DIR`; every tail of a cluster up to 64 bytes, the first tail
 * only past that). Over-included on purpose: it can only add a card.
 */
function listWords(shape: CommandSegmentShape): string[] {
  const words: string[] = [];
  for (const arg of shape.args) {
    if (arg.length === 0) continue;
    words.push(arg);
    const value = operandValue(arg);
    if (value !== null) words.push(value);
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      if (equals !== -1 && equals + 1 < arg.length) words.push(arg.slice(equals + 1));
    } else if (arg.startsWith("-") && arg.length > 2) {
      const last = arg.length <= 64 ? arg.length - 1 : 2;
      for (let at = 2; at <= last; at += 1) words.push(arg.slice(at));
    }
  }
  return [...new Set(words)];
}

/** Does a chmod, chown or chgrp reach below its operands? */
function recursiveMode(args: readonly string[]): boolean {
  return args.some((arg) => /^-[A-Za-z]*R/u.test(arg) || (arg.length > 3 && "--recursive".startsWith(arg)));
}

/** Does a cp make links (`-l`, `-s`, `--link`, `--symbolic-link`) to its sources? */
function copyMakesLinks(args: readonly string[]): boolean {
  return args.some((arg) => /^-[A-Za-z]*[ls]/u.test(arg) || (arg.length > 3 && ("--link".startsWith(arg) || "--symbolic-link".startsWith(arg))));
}

/**
 * What the write pass has read of the disk during ONE `classifyForHook` call,
 * kept for every name reading of that call (cost: the chain, this pass with
 * it, runs once per reading, and #686's pattern reading makes a pattern line
 * run two or three of them).
 *
 * Only answers that cannot depend on the reading are kept:
 * - `landings`: `judgeWriteLanding`'s answer per landing and tree mode. It
 *   reads names through `foldFileName` (`write-scope.ts`, `foldedPathKey`),
 *   which folds the same way in both readings, and none of the reading's
 *   helpers (`foldNameExact`, `foldNameLower`, `nameListIncludes`,
 *   `takeAmongEqual`); its other inputs (the scope, the guard from the
 *   environment and the gate root) are the call's own.
 * - `disk`: each path's realpath and lstat ({@link memoDiskReads}).
 *
 * The classifier's answers this pass asks for (`ownAnswer`, the synthetic
 * lines) and `expandOnDisk` (whose entry test lowers or folds by the reading)
 * are NOT kept: they are asked again in each reading. One exception: a
 * synthetic line of plain names, judged once for the call, and its answer and
 * whether that answer holds in every reading (`plainLines`,
 * {@link inEveryReading}); where it is not known to, each reading judges the
 * whole line, as before. Made by
 * {@link classifyForHook} for one call and dropped with it, so nothing here
 * reaches another command, directory, home or policy.
 */
export interface WriteLandingMemo {
  readonly landings: Map<string, WriteLanding>;
  /** `landingPaths` per spelling: the lexical and the kernel landing, from the disk alone. */
  readonly paths: Map<string, { paths: string[]; unknown: boolean }>;
  readonly disk: DiskReads;
  /** {@link resolvedWriteTarget} per directory and destination: the disk alone answers it. */
  readonly writeTarget: (target: string, cwd: string) => string | null;
  /**
   * Per directory state and synthetic line of plain names: the classes it
   * earns, and whether they are its classes in every reading. Judged once for
   * the call, in the first reading that asks ({@link inEveryReading}; the
   * pattern pass's `redirectMatchClasses`).
   */
  readonly plainLines: Map<string, { readonly value: readonly PlainLineClass[]; readonly invariant: boolean }>;
}

/** A class a synthetic line earns, as the write pass attaches it ({@link WriteLandingMemo.plainLines}). */
export type PlainLineClass = { cls: string; rule: string; path: string; why?: string };

/** A fresh {@link WriteLandingMemo}, for one `classifyForHook` call. */
export function writeLandingMemo(): WriteLandingMemo {
  const targets = new Map<string, string | null>();
  const writeTarget = (target: string, cwd: string): string | null => {
    const key = `${cwd}\u0000${target}`;
    if (targets.has(key)) return targets.get(key) as string | null;
    const resolved = resolvedWriteTarget(target, cwd);
    targets.set(key, resolved);
    return resolved;
  };
  return { landings: new Map(), paths: new Map(), disk: memoDiskReads(), writeTarget, plainLines: new Map() };
}

/** How many landings the write pass has judged in this process (not answered from a memo): for tests. */
let landingJudgements = 0;

/** {@link landingJudgements}, for tests: one count per distinct landing and tree mode in a call. */
export function writeLandingJudgements(): number {
  return landingJudgements;
}

/**
 * Judge every write a command line makes, and attach what it finds.
 *
 * ## No second option parser
 *
 * This pass reads a program's flags ONLY where main's classifier already read
 * them to give its class, and never adds a flag table of its own, because a
 * second, looser reader beside main's is a parser differential. Three rules:
 *
 * - A. A segment main classes as anything but a workspace write or a read
 *   (`network.call`, `deps.*`, `vcs.*`, `exec.*`, a copy row main tightens
 *   to a delete class; a refusal stands as refused): no parsing. Every word but the program's name, each
 *   `--opt=value`'s value and each tail of a short cluster is judged as a
 *   tree root against the list only ({@link listWords}). So `scp`, `rsync`
 *   and the rest are never parsed here.
 * - B. `tar`, `gtar`, `bsdtar`: one strict reader ({@link readTar}) answers
 *   both what the segment does and where an extract lands; anything it cannot
 *   read is unreadable.
 * - C. Everything else main classes as a workspace write: main's own
 *   candidates (the workspace-write row's operands and `copyTargetDirectories`,
 *   `writeCandidates`, `fetchOutputs`, `readWriteTargets`, `gitWriteTargets`),
 *   each judged as a tree root wherever the program may write below it.
 *
 * Do not add a flag table here: widen what main reads instead.
 *
 * `cwds` are the directories the line may start in (the hook's own, and the
 * envelope's where the harness sends one). A literal `cd` adds where it lands
 * and keeps the directories before it (a `cd` may fail); one this hook cannot
 * follow makes every later relative write unreadable.
 */
export function refineWriteLandings(
  result: CommandClassification,
  command: string,
  cwds: readonly string[],
  scope: WriteScopeContext,
  env: NodeJS.ProcessEnv = process.env,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  /**
   * What the calling `classifyForHook` call has already judged in another
   * name reading ({@link writeLandingMemo}); a fresh one when absent.
   */
  memo: WriteLandingMemo = writeLandingMemo(),
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  const top = commandSegmentShapes(command);
  if (top === null) {
    // The classifier read the line and this reader cannot: two reads of the
    // same bytes disagree. Nothing it writes can be judged: guarded.
    const note = `${WRITE_UNREADABLE_RULE}: \`${command.slice(0, 80)}\` could not be re-read, so where it writes cannot be judged and it is also ${WRITE_GUARDED_CLASS}`;
    const segments = [...result.segments, { text: command, class: WRITE_GUARDED_CLASS, rule: WRITE_UNREADABLE_RULE }];
    const classes = result.classes.includes(WRITE_GUARDED_CLASS) ? result.classes : [...result.classes, WRITE_GUARDED_CLASS];
    return { result: { ok: true, segments, classes }, notes: [note] };
  }
  // A login-shell wrapper is classified by the segments of its script. Every
  // `$(…)` runs before its segment and writes like any other: its segments
  // are judged in place, ahead of the segment that expands them (their
  // assignments never reach the line: `lineVariables` taints them). Each unit
  // carries the segment it is attached to by POSITION (its host among the
  // line's own segments), never by matching text, so a line that repeats a
  // segment's text cannot attach a verdict to the wrong one.
  interface Unit {
    shape: CommandSegmentShape;
    /** The line-level segment this unit's entries are written beside. */
    host: CommandSegmentShape;
    /** That segment's position among the line's segments ({@link primary}), fixed before any substitution is added. */
    hostIndex: number;
    /** Why what this unit writes cannot be read at all (fails to guarded), or `null`. */
    unreadable: string | null;
    /** Does this unit come from a script the line runs (`sh -c '…'`), read in its place? */
    scripted?: boolean;
  }
  const withSubstitutions = (shape: CommandSegmentShape, host: CommandSegmentShape, hostIndex: number, depth: number, unreadable: string | null): Unit[] => {
    if (depth > 4 && shape.substitutions.length > 0) {
      return [{ shape, host, hostIndex, unreadable: `\`${shape.text.slice(0, 80)}\` nests command substitutions deeper than this hook reads` }];
    }
    const inner = shape.substitutions.flatMap((text) => {
      const parsed = commandSegmentShapes(text);
      if (parsed === null) return [{ shape, host, hostIndex, unreadable: `the substitution \`$(${text.slice(0, 80)})\` could not be read` }];
      return parsed.flatMap((each) => withSubstitutions(each, host, hostIndex, depth + 1, null));
    });
    return [...inner, { shape, host, hostIndex, unreadable }];
  };
  type Primary = { shape: CommandSegmentShape; unreadable: string | null; scripted?: boolean };
  const primary: Primary[] = top.flatMap((shape): Primary[] => {
    if (shape.opaqueShell) return [{ shape, unreadable: `\`${shape.text.slice(0, 80)}\` runs an inline script in a shape this hook does not unwrap` }];
    if (shape.script === null) return [{ shape, unreadable: null }];
    const inner = commandSegmentShapes(shape.script);
    if (inner === null) return [{ shape, unreadable: `the script of \`${shape.text.slice(0, 80)}\` could not be read` }];
    return inner.map((each) => ({ shape: each, unreadable: null, scripted: true }));
  });
  const units: Unit[] = primary.flatMap(({ shape, unreadable, scripted }, hostIndex) =>
    withSubstitutions(shape, shape, hostIndex, 0, unreadable).map((unit) => (scripted === true ? { ...unit, scripted } : unit)),
  );
  const shapes = units.map((unit) => unit.shape);
  const guard = currentGuard(env, scope.gateRoot);
  // Where the guarded list's places start in a text, for #729's name rule:
  // the home (`~`, `$HOME`, each spelling this guard knows), each config
  // folder, and the first folder of each absolute entry (`/etc`, `/usr` ...).
  // `.git` and `.claude` are the classifier's own names.
  const guardNames = [
    "~",
    "$home",
    "${home}",
    ...guard.homes,
    ...guard.configDirs,
    ...new Set(GUARDED_ABSOLUTE_ENTRIES.map((entry) => `/${entry.segments[0] ?? ""}`)),
  ];
  // One disk reading per spelling per line (a cost bound: the disk does not
  // change within the pass, and a line names the same target many times).
  const landingMemo = memo.paths;
  const landingPathsOnce = (spelled: string): { paths: string[]; unknown: boolean } => {
    const known = landingMemo.get(spelled);
    if (known !== undefined) return known;
    const landing = landingPaths(spelled, null, memo.disk);
    landingMemo.set(spelled, landing);
    return landing;
  };
  const hookCwd = cwds.find((each) => isAbsolute(each)) ?? "/";

  /**
   * What main answers for ONE segment, judged on its own text: the classifier
   * and the APRV-402 pass, from the hook's own directory (as main's APRV-402
   * pass reads every segment, `cd` or not). Read for the
   * packaging rows (whose candidates over-include) and to leave a row main
   * already tightens to `files.delete.*` exactly as main has it. Never read by
   * matching text against the line's segments.
   *
   * Read with main's rules alone (#686's GLOB-WRITE rules off): the row the
   * segment's words are read by. #686 puts the class a write pattern may
   * reach ahead of the row (`sed -i s/a/b/ *.md` is policy.core first, with
   * or without the hook's listing), which would send the segment to rule A:
   * its operands would leave the judged writes, and the out-of-scope test
   * with them, and a pattern's matches would be landed twice. Where main's
   * rules refuse the text (a zsh clobber form, which #686 reads), the full
   * reading answers.
   */
  const ownAnswers = new Map<string, ClassifiedSegment | null>();
  const ownAnswer = (shape: CommandSegmentShape): ClassifiedSegment | null => {
    const known = ownAnswers.get(shape.text);
    if (known !== undefined) return known;
    const context = { scratchRoots: resolveScratchRoots(hookCwd) };
    const asMain = classifyCommandInThisReadingWithMainRules(shape.text, protectedPaths, context);
    const pure = asMain.ok ? asMain : classifyCommandInThisReading(shape.text, protectedPaths, context);
    const raised = refineWriteScope(pure, resolveWriteRoots(hookCwd), hookCwd, memo.writeTarget).result;
    const answer = raised.ok ? (raised.segments[0] ?? null) : null;
    ownAnswers.set(shape.text, answer);
    return answer;
  };
  const start = cwds.find((each) => isAbsolute(each)) ?? cwds[0] ?? "/";
  // shell-cwd: where the event names the shell's directory beside the hook's
  // own, `$PWD` is the shell's, not the hook's, and this resolver holds one
  // value: unread, so a write through it is the unreadable one (never lighter
  // than reading the hook's directory).
  const pwdUnknown = scope.spellFromGateRoot === true && new Set(cwds.filter((each) => isAbsolute(each))).size > 1;
  const line = { shapes, vars: lineVariables(shapes), cwd: start, env, pwdUnknown };
  /**
   * A word resolved for the classes its spellings earn (S1 of #709): as
   * {@link resolveWriteWord} reads it, and where that is unreadable, with the
   * value the line assigns a {@link STEERING_NAMES} name it sets, as `D=` is
   * read. Only the passes that ADD classes read it this way; where the word
   * lands is still judged by the first reading alone, so the guarded class it
   * gives stays beside whatever the assigned value adds (a union, never a swap).
   */
  const resolvedOrAssigned = (word: string, at: number): ResolvedWord => {
    const resolved = resolveWriteWord(word, at, line);
    if (!("unreadable" in resolved) || !STEERING_NAMES.some((name) => line.vars.has(name))) return resolved;
    const assigned = resolveWriteWord(word, at, line, 0, true);
    return "unreadable" in assigned ? resolved : assigned;
  };

  let here = [...new Set(cwds.filter((each) => isAbsolute(each)))];
  // shell-cwd: where the harness should have said where the shell
  // stands and did not, a relative word lands nowhere this pass can name.
  let cwdUnknown = here.length === 0 || scope.shellCwdUnknown !== undefined;
  /** What earlier segments changed: each path and everything under it. */
  const changed: string[] = [];
  /** `changed`, each path folded segment by segment, mapped to its spelling. */
  const changedFolded = new Map<string, string>();
  const noteChanged = (path: string): void => {
    changed.push(path);
    const key = `/${path.split("/").filter((part) => part.length > 0).map(foldFileName).join("/")}`;
    if (key !== "/" && !changedFolded.has(key)) changedFolded.set(key, path);
  };
  let changedUnknown: string | null = null;
  /**
   * Every change an earlier segment makes, whatever SNAPSHOT_CHANGERS says
   * (a write and a mkdir included), folded: a TREE landing with any of them
   * under it, or a move, link or remove AT it, is not read from the disk
   * (`mkdir -p d/.git; tar -xf a -C d`). A write or mkdir AT the landing puts
   * nothing inside it (`mkdir -p out && cp -r src/. out` is read as usual).
   */
  const treeChanged = new Map<string, { raw: string; at: boolean }>();
  let treeChangedUnknown: string | null = null;
  const foldedKey = (path: string): string => `/${path.split("/").filter((part) => part.length > 0).map(foldFileName).join("/")}`;
  const treeTouched = (spelled: string): string | null => {
    if (treeChangedUnknown !== null) return treeChangedUnknown;
    if (treeChanged.size === 0) return null;
    for (const form of [resolvePathSegments(spelled), ...landingPathsOnce(spelled).paths]) {
      const key = foldedKey(form);
      for (const [changedKey, { raw, at }] of treeChanged) {
        if ((at && changedKey === key) || changedKey.startsWith(key === "/" ? "/" : `${key}/`)) {
          return `a tree written at ${spelled} lands where an earlier segment of this line changes ${raw}, so what is there is not read from the disk`;
        }
      }
    }
    return null;
  };

  const findings: Array<WriteFinding & { unit: number }> = [];

  const stricter = (a: WriteLanding | undefined, b: WriteLanding): WriteLanding => {
    const rank = (v: WriteLanding | undefined): number => (v === undefined ? 3 : v.kind === "guarded" ? 0 : v.kind === "out" ? 1 : 2);
    return rank(b) < rank(a) ? b : (a as WriteLanding);
  };

  /** Every absolute spelling of a resolved word from each directory. */
  const spellingsOf = (resolved: { spellings: string[] }): string[] | null => {
    const out: string[] = [];
    for (const spelling of resolved.spellings) {
      // An empty spelling is no landing. The brace reader also hands over a
      // word with its stray braces removed, so `{}` (a JSON body: `curl -d
      // '{}'`) comes as `{}` and as nothing, and "nothing" joined to the
      // directory is the directory itself: at `~` that read as a tree written
      // over the whole home. The shell makes no word of it either: an empty
      // alternative (`{,x}`) is dropped, and `{}` stays as written.
      if (spelling.length === 0) continue;
      if (isAbsolute(spelling)) {
        out.push(spelling);
        continue;
      }
      if (cwdUnknown) return null;
      for (const from of here) out.push(spelledAbsolute(from, spelling));
    }
    return out;
  };

  /** The snapshot rule: has an earlier segment changed this path or a component of it? */
  const volatileOf = (spelled: string): string | null => {
    if (changedUnknown !== null) return changedUnknown;
    if (changed.length === 0) return null;
    const forms = [resolvePathSegments(spelled), ...landingPathsOnce(spelled).paths];
    // Each form folded once, and every prefix of it looked up in the set of
    // changed paths (folded once as they were recorded): linear in the
    // segments of the path, not in the number of earlier changes.
    for (const form of forms) {
      const parts = form.split("/").filter((part) => part.length > 0).map(foldFileName);
      let prefix = "";
      for (const part of parts) {
        prefix = `${prefix}/${part}`;
        const raw = changedFolded.get(prefix);
        if (raw !== undefined) {
          return `${spelled} runs through ${raw}, which an earlier segment of this line changes, so its landing on the disk is not trusted`;
        }
      }
    }
    return null;
  };

  /**
   * The snapshot rule for a pattern (third review of 2b83468a, point 2): an
   * expansion read from the disk is not trusted when an earlier segment
   * changed its literal prefix, a component of it, or anything under it.
   */
  const volatilePattern = (spelled: string): string | null => {
    if (changedUnknown !== null) return changedUnknown;
    const prefix = staticPrefix(spelled);
    const through = volatileOf(prefix);
    if (through !== null) return through;
    const key = `/${prefix.split("/").filter((part) => part.length > 0).map(foldFileName).join("/")}`;
    for (const [changedKey, raw] of changedFolded) {
      if (changedKey.startsWith(key === "/" ? "/" : `${key}/`)) {
        return `${spelled} is a pattern over ${prefix}, under which an earlier segment of this line changes ${raw}, so its listing on the disk is not trusted`;
      }
    }
    return null;
  };

  /** A class one resolved word earns, before it is attached to its segment. */
  type ResolvedClass = { cls: string; rule: string; path: string; why?: string };

  /**
   * The classes a synthetic line earns: the classifier's own answer, then the
   * git-directory pass from every directory the segment may run in. It fails
   * to guarded, never to nothing: a line the classifier refuses, a directory
   * that is unknown (the git-directory pass cannot run) and a pass that is not
   * ok each add `files.write.guarded` with the unreadable rule (review of
   * bd1bddc6, point 1).
   */
  const synthetic = new Map<string, ResolvedClass[]>();
  /** The directory state a synthetic line is judged from, as a memo key's head. */
  const fromKey = (): string => (cwdUnknown ? "?" : here.join("\0"));
  const classesOfSynthetic = (text: string, path: string): ResolvedClass[] => {
    // The same synthetic line from the same directories answers the same way:
    // judged once per line (a cost bound). The key carries the directory state.
    const key = `${fromKey()}\0${text}`;
    const known = synthetic.get(key);
    if (known !== undefined) return known;
    const out = judgeSynthetic(text, path);
    synthetic.set(key, out);
    return out;
  };
  /** {@link classesOfSynthetic}'s answer, judged now (no memo). */
  const judgeSynthetic = (text: string, path: string): ResolvedClass[] => {
    const out: ResolvedClass[] = [];
    const take = (segments: readonly ClassifiedSegment[]): void => {
      for (const segment of segments) {
        if (segment.class.startsWith("read.") || segment.class === "files.write.workspace" || segment.class === GATE_SELF_CLASS) continue;
        if (out.some((each) => each.cls === segment.class)) continue;
        out.push({ cls: segment.class, rule: WRITE_RESOLVED_RULE, path });
      }
    };
    const unreadable = (): void => {
      if (!out.some((each) => each.cls === WRITE_GUARDED_CLASS)) out.push({ cls: WRITE_GUARDED_CLASS, rule: WRITE_UNREADABLE_RULE, path });
    };
    const plain = classifyCommandInThisReading(text, protectedPaths);
    if (!plain.ok) {
      unreadable();
      return out;
    }
    take(plain.segments);
    if (cwdUnknown || here.length === 0) {
      unreadable();
      return out;
    }
    for (const from of here) {
      const raised = refineGitDirWrites(plain, from, memo.disk.entry, memo.disk.gitDirLandings, memo.disk.gitTrees).result;
      if (!raised.ok) {
        unreadable();
        continue;
      }
      take(raised.segments);
    }
    return out;
  };

  /** A word as the shell would hand it over, single-quoted for a synthetic line. */
  const quote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

  /** `true >> 'M1' >> 'M2' …`: a redirection to each name. */
  const redirectLine = (names: readonly string[]): string => `true ${names.map((name) => `>> ${quote(name)}`).join(" ")}`;

  /**
   * The classes `true >> M1 >> M2 …` earns, for the names a redirect target's
   * pattern matches on the disk ({@link patternWordClasses}).
   *
   * Cost (the unclosed-`[` line: past 1,024 glob characters a segment matches
   * every entry, so `echo x >` and 2,000 `[` writes out the whole directory):
   * the line was judged in full in each name reading, and the names of a
   * directory are mostly plain ones that earn nothing. So where at least
   * {@link PLAIN_BATCH_NAMES} names end in a plain lower-case name, those
   * names are judged first, as a line of their own, once for the call
   * ({@link inEveryReading}). When that line is the same in every reading (no
   * name compare in it diverged, or each one that did left its tier's answer
   * the same, judged {@link withLocalReadingsSettled}; no compare offered two
   * equal claims): where it is every name, its answer is the answer in each
   * reading; where it earns no class, the other names' line answers alone, in
   * each reading, and once per equal claim of its own ({@link inEachEqualTurn}).
   * Otherwise the whole line is judged as before. The plain test only chooses
   * the names; the classifier and the git-directory pass decide.
   *
   * Why the split answers as the whole line does: every word of a synthetic
   * line is single-quoted text after `true`, so no word is a pattern, a
   * variable or a substitution, and the line's own options (`dotglob` and the
   * like, which make only unquoted words patterns) reach none of them. Each
   * redirection's class is its word's: the strictest protected target and the
   * classes beside it, the git-directory walk of each word in turn. A name
   * that earns nothing on its own adds nothing beside the others, and leaves
   * the first git-directory hit where it was.
   */
  const redirectMatchClasses = (names: readonly string[], path: string): ResolvedClass[] => {
    const plain = names.filter(plainTail);
    if (plain.length < PLAIN_BATCH_NAMES) return classesOfSynthetic(redirectLine(names), path);
    const plainText = redirectLine(plain);
    const plainKey = `${fromKey()}\0${plainText}`;
    let judged = memo.plainLines.get(plainKey);
    if (judged === undefined) {
      judged = inEveryReading(() => withLocalReadingsSettled(() => judgeSynthetic(plainText, path)));
      memo.plainLines.set(plainKey, judged);
      // Every name is plain: that line was the whole line, judged in this reading.
      if (plain.length === names.length) synthetic.set(plainKey, judged.value as ResolvedClass[]);
    }
    // Every name is plain and the line answers the same in every reading:
    // that answer, in each reading (the classes of `~/.hermes/` and a `[` run,
    // every entry under a home whose path folds).
    if (judged.invariant && plain.length === names.length) return judged.value as ResolvedClass[];
    if (!judged.invariant || judged.value.length > 0) return classesOfSynthetic(redirectLine(names), path);
    const rest = names.filter((name) => !plainTail(name));
    if (rest.length === 0) return [];
    const restText = redirectLine(rest);
    const restKey = `\u0001${fromKey()}\0${restText}`;
    const known = synthetic.get(restKey);
    if (known !== undefined) return known;
    const out: ResolvedClass[] = [];
    for (const turn of inEachEqualTurn(() => judgeSynthetic(restText, path))) {
      for (const each of turn) if (!out.some((known) => known.cls === each.cls)) out.push(each);
    }
    synthetic.set(restKey, out);
    return out;
  };

  /**
   * Classes the RESOLVED spellings of a segment's words earn as plain ones
   * would: `x=; echo x >> .appro${x}val/env` writes `.approval/env`, so it
   * takes the class `echo x >> .approval/env` takes.
   * Every word the resolver reads to a different spelling, not only the write
   * targets (review of bd1bddc6, point 2): a redirect target as `true >> W`, a
   * `<` source as `true < W`, and an argv word in the binary's own argv with
   * that word replaced (`cp W y`, `ln W x`, `cp -t W a`), so a copy FROM a
   * credential is a credential read and a link TO an organ is what the
   * classifier says a link to it is. Returned, never shared: the caller
   * attaches them once the segment is wholly judged.
   */
  const resolvedWordClasses = (shape: CommandSegmentShape, at: number): ResolvedClass[] => {
    const out: ResolvedClass[] = [];
    const add = (found: readonly ResolvedClass[]): void => {
      for (const each of found) if (!out.some((known) => known.cls === each.cls)) out.push(each);
    };
    const spellingsOf1 = (word: string): string[] | null => {
      // A variable or a tilde only: a brace group is the classifier's own
      // reading already (it expands `.g{i,}t` itself), and the over-including
      // brace reader would hand it spellings the shell never makes
      // (`query=mutation{addComment{id}}` read as `query=mutationaddCommentid`).
      if (!/[$~]/u.test(word)) return null;
      const resolved = resolvedOrAssigned(word, at);
      if ("unreadable" in resolved) return null;
      return resolved.spellings.every((spelling) => spelling === word) ? null : resolved.spellings;
    };
    for (const word of shape.writes) for (const spelling of spellingsOf1(word) ?? []) add(classesOfSynthetic(`true >> ${quote(spelling)}`, spelling));
    for (const word of shape.reads) for (const spelling of spellingsOf1(word) ?? []) add(classesOfSynthetic(`true < ${quote(spelling)}`, spelling));
    if (shape.bin !== null) {
      const bin = /^[A-Za-z0-9_./+-]+$/u.test(shape.bin) ? shape.bin : quote(shape.bin);
      const words = shape.args;
      const read = words.map((word) => spellingsOf1(word));
      const settled = words.map((word, index) => {
        const spellings = read[index] ?? null;
        return spellings !== null && spellings.length === 1 ? (spellings[0] as string) : word;
      });
      const lineOf = (argv: readonly string[]): string => [bin, ...argv.map(quote)].join(" ");
      // Every word read to ONE other spelling is in `settled` already, so one
      // line answers for all of them. (It was one line per such word, each
      // the same text: a line of n words built n times, the square of a
      // `cat` of thousands of `~` paths.)
      const first = read.find((spellings) => spellings !== null && spellings.length === 1);
      if (first !== undefined && first !== null) add(classesOfSynthetic(lineOf(settled), first[0] as string));
      // A word with several spellings (a brace group beside a variable): each
      // spelling in the word's own place, for the first few such words. Past
      // that, all of them at once, each alternative a word of its own, which
      // is the argv the shell builds.
      let several = 0;
      const rest = new Set<number>();
      for (const [index, spellings] of read.entries()) {
        if (spellings === null || spellings.length < 2) continue;
        if ((several += 1) > RESOLVED_ARGV_LINES) {
          rest.add(index);
          continue;
        }
        for (const spelling of spellings) {
          const argv = [...settled];
          argv[index] = spelling;
          add(classesOfSynthetic(lineOf(argv), spelling));
        }
      }
      if (rest.size > 0) {
        const argv = settled.flatMap((word, index) => (rest.has(index) ? (read[index] as string[]) : [word]));
        add(classesOfSynthetic(lineOf(argv), (read[[...rest][0] as number] as string[])[0] as string));
      }
    }
    return out;
  };

  /**
   * Classes the files a PATTERN word matches on the disk earn as plain
   * spellings. In a directory that holds `APPROVAL.md`, `echo x > *.md` writes
   * it and `sed -i s/a/b/ *.md` edits it, so each takes the class the line
   * takes with the names written out. No table of names
   * here: the directory is listed, and the classifier answers for the argv the
   * shell would build.
   *
   * - A redirect target: every match, as `true >> M1 >> M2` (bash refuses more
   *   than one match; zsh writes them all).
   * - The argv: every unquoted pattern word (`argFlags.expands`) replaced by
   *   its matches at once, in the binary's own argv.
   *
   * A word that matches nothing stays as written, as the shell leaves it. `**`
   * is read as one level and as none (`**` + `/*.md` finds `APPROVAL.md` beside
   * it); deeper levels are not walked (see the hand-back).
   *
   * A segment main reads as a read is not looked at: it writes nothing, and
   * listing for it would cost every `ls *` a directory read.
   *
   * Bounded by {@link PATTERN_LISTINGS}, {@link PATTERN_MATCH_NAMES} and
   * {@link PATTERN_LINE_BYTES}, and by the listing's own bounds. A directory of
   * thousands of entries is read whole and moves nothing by its size (`rm
   * logs/*.log` over 5,000 files is what main says it is). Past a bound, or
   * where the listing gives up, the segment is unreadable: guarded. A delete
   * too: a bound that is passed is never "nothing found", or a directory
   * padded with files would hide the policy file from `rm *.md`. (Main also
   * gives a copy row a `files.delete.*` class, so the class says nothing
   * about what the segment does.)
   */
  const patternWordClasses = (shape: CommandSegmentShape, at: number, segment: ClassifiedSegment | null): ResolvedClass[] => {
    const out: ResolvedClass[] = [];
    /**
     * A word the shell may still turn into names: an unquoted pattern, or an
     * unquoted variable, whose value it globs (`x='*.md'; touch $x`).
     */
    const openPattern = (word: string, index: number): boolean => {
      const flags = shape.argFlags[index];
      return ((flags?.expands ?? true) && /[*?[]/u.test(word)) || ((flags?.splits ?? true) && word.includes("$"));
    };
    const openTarget = (word: string): boolean => /[*?[$]/u.test(word);
    const targets = shape.writes.some(openTarget);
    const argv = shape.bin !== null && shape.args.some(openPattern);
    if (!targets && !argv) return out;
    if (!targets && segment !== null && segment.class.startsWith("read.")) return out;
    const tooWide = (pattern: string, why: string): ResolvedClass[] =>
      [{ cls: DECISION_B_UNREADABLE_CLASS, rule: WRITE_UNREADABLE_RULE, path: pattern, why: `${pattern} ${why}, so what \`${shape.text.slice(0, 80)}\` writes cannot be read from the disk` }];
    const add = (found: readonly ResolvedClass[], pattern: string, count: number): void => {
      for (const each of found) {
        if (out.some((known) => known.cls === each.cls)) continue;
        out.push({ ...each, path: pattern, why: `${pattern} matches ${String(count)} name${count === 1 ? "" : "s"} on the disk, and with them written out the line is ${each.cls}` });
      }
    };
    for (const from of cwdUnknown ? [null] : here) {
      let matches = 0;
      let bytes = 0;
      let listings = 0;
      /** The words the shell hands over for one word: `null`, as written; a string, why it cannot be read. */
      const matchesOf = (word: string): string[] | string | null => {
        const resolved = resolvedOrAssigned(word, at);
        if ("unreadable" in resolved) return null;
        const placed: string[] = [];
        let matched = false;
        for (const spelling of resolved.spellings) {
          if (!/[*?[]/u.test(spelling)) {
            placed.push(spelling);
            continue;
          }
          const absolute = isAbsolute(spelling);
          if (!absolute && from === null) return null;
          const kept = absolute ? 0 : (from as string).split("/").filter((part) => part.length > 0).length;
          const levels = spelling.split("/");
          const forms = levels.includes("**") ? [spelling, levels.filter((part) => part !== "**").join("/")] : [spelling];
          const names: string[] = [];
          const seen = new Set<string>();
          for (const form of forms) {
            if (form.length === 0) continue;
            const spelled = absolute ? form : spelledAbsolute(from as string, form);
            if (spelled.length > MAX_LANDING_BYTES) return "is longer than any path the kernel opens";
            if (volatilePattern(spelled) !== null) return null;
            // Each pattern is a listing of its own: a segment of very many
            // patterns is not read one by one (a cost bound).
            if ((listings += 1) > PATTERN_LISTINGS) return "is one of more patterns than this hook reads in one segment";
            const expanded = expandOnDisk("/", spelled, { keepFiles: true, deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list });
            if ("giveUp" in expanded) return `could not be read from the disk (${expanded.giveUp})`;
            for (const each of expanded.paths) {
              if (each.from !== "match") continue;
              // A literal segment after a pattern one is joined unseen: only a
              // name that is there is a word the shell makes.
              if ("error" in memo.disk.entry(each.path)) continue;
              const name = absolute ? each.path : each.path.split("/").filter((part) => part.length > 0).slice(kept).join("/");
              if (name.length === 0 || seen.has(name)) continue;
              seen.add(name);
              names.push(name);
              bytes += name.length + 4;
              if ((matches += 1) > PATTERN_MATCH_NAMES || bytes > PATTERN_LINE_BYTES) return "matches more names than this hook reads";
            }
          }
          if (names.length === 0) {
            placed.push(spelling);
            continue;
          }
          matched = true;
          placed.push(...names);
        }
        return matched ? placed : null;
      };
      let wide = false;
      for (const word of shape.writes) {
        if (!openTarget(word)) continue;
        const names = matchesOf(word);
        if (names === null) continue;
        if (typeof names === "string") {
          for (const each of tooWide(word, names)) if (!out.some((known) => known.cls === each.cls)) out.push(each);
          wide = true;
          break;
        }
        add(redirectMatchClasses(names, word), word, names.length);
      }
      if (wide || !argv || shape.bin === null) continue;
      const bin = /^[A-Za-z0-9_./+-]+$/u.test(shape.bin) ? shape.bin : quote(shape.bin);
      const built: string[] = [];
      let pattern: string | null = null;
      let count = 0;
      for (const [index, word] of shape.args.entries()) {
        const names = openPattern(word, index) ? matchesOf(word) : null;
        if (typeof names === "string") {
          for (const each of tooWide(word, names)) if (!out.some((known) => known.cls === each.cls)) out.push(each);
          wide = true;
          break;
        }
        if (names === null) {
          built.push(word);
          continue;
        }
        pattern ??= word;
        count += names.length;
        built.push(...names);
      }
      if (wide || pattern === null) continue;
      add(classesOfSynthetic([bin, ...built.map(quote)].join(" "), pattern), pattern, count);
    }
    return out;
  };

  // One landing per spelling per call: the disk is read once for a target the
  // line names many times, and once for all the name readings of the call (a
  // cost bound; the disk does not change within it). `judgeWriteLanding`
  // compares names through `foldFileName` alone, which folds the same way in
  // both readings, so its answer is the same in each (see `WriteLandingMemo`).
  const landed = memo.landings;
  const landOnce = (spelled: string, tree: boolean | "listed"): WriteLanding => {
    const key = `${tree === true ? "T" : tree === false ? "F" : "L"}${spelled}`;
    const known = landed.get(key);
    if (known !== undefined) return known;
    landingJudgements += 1;
    const judged = judgeWriteLanding(spelled, scope, guard, tree, memo.disk);
    landed.set(key, judged);
    return judged;
  };

  const judgeWord = (word: string, at: number, tree: boolean | "listed" = false): WriteLanding => {
    if (word.length === 0) return { kind: "in" };
    // S2 (N1): zsh reads an unquoted `=name` as the path of the program
    // `name` on PATH (unless NO_EQUALS is set): where it lands is not read.
    const equals = equalsExpansionOf(shapes[at], word);
    if (equals !== null) return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: word, why: equals };
    const resolved = resolveWriteWord(word, at, line);
    if ("unreadable" in resolved) {
      const unread: WriteLanding = { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: word, why: resolved.unreadable };
      // S1 of #709: where the value a line gives a name it sets lands on the
      // guarded list, that landing is the verdict (the same kind, named as
      // `D=`'s is); anywhere else the word stays unreadable, so guarded.
      const assigned = resolvedOrAssigned(word, at);
      if ("unreadable" in assigned) return unread;
      const landed = judgeSpellings(word, assigned, tree);
      return landed.kind === "guarded" && landed.rule === WRITE_GUARDED_RULE ? landed : unread;
    }
    return judgeSpellings(word, resolved, tree);
  };

  /** {@link judgeWord} for a word read to its spellings. */
  const judgeSpellings = (word: string, resolved: { spellings: string[] }, tree: boolean | "listed"): WriteLanding => {
    const spelled = spellingsOf(resolved);
    if (spelled === null) {
      return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: word, why: `${word} is relative, after a cd this hook cannot follow` };
    }
    let verdict: WriteLanding = { kind: "in" };
    for (const each of spelled) {
      if (each.length > MAX_LANDING_BYTES) return judgeWriteLanding(each, scope, guard, tree);
      const moved = volatileOf(each) ?? (tree === true ? treeTouched(staticPrefix(each)) : null);
      if (moved !== null) return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: each, why: moved };
      if (/[*?[]/u.test(each)) {
        // Point 6: a glob is read from the disk, bounded by entries and time;
        // a match is judged as a landing, the pattern standing for the files
        // it did not keep, and the word as written for no match at all.
        const unsure = volatilePattern(each);
        if (unsure !== null) return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: each, why: unsure };
        const expanded = expandOnDisk("/", each, { keepFiles: true, deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list });
        if ("giveUp" in expanded) {
          return { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: each, why: `${each} could not be read from the disk: ${expanded.giveUp}` };
        }
        for (const placed of expanded.paths) {
          verdict = stricter(verdict, landOnce(placed.path, tree));
          if (verdict.kind === "guarded") return verdict;
        }
        continue;
      }
      verdict = stricter(verdict, landOnce(each, tree));
      if (verdict.kind === "guarded") return verdict;
    }
    return verdict;
  };

  /**
   * The whole line is exactly one plain chmod segment (no `;`, `&&`, `||`,
   * pipe, subshell, loop, function, other segment, env prefix, redirect or
   * substitution), so no part of the line sets a name the operand reads
   * (`read X`, `for X in`, `cd` for OLDPWD, `[[ =~ ]]`, `getopts` ... set
   * names with no assignment, so a list of setters cannot be trusted).
   */
  const singlePlainChmod = ((): boolean => {
    if (top.length !== 1 || units.length !== 1) return false;
    const only = top[0] as CommandSegmentShape;
    return (
      only.bin !== null &&
      basename(only.bin) === "chmod" &&
      only.assignments.length === 0 &&
      only.writes.length === 0 &&
      (only.clobberBashWrites?.length ?? 0) === 0 &&
      only.substitutions.length === 0 &&
      only.script === null &&
      !only.opaqueShell &&
      only.text.trim() === command.trim() &&
      // No redirect (`2>/dev/null` included), pipe, list, background, group
      // or newline anywhere in the text: kept simple, fails closed on a
      // quoted one too.
      !/[<>|&;()\n\r`]/u.test(command)
    );
  })();

  /**
   * Is this plain chmod operand one the pass cannot read that keeps main's
   * class? Only on a line that is one plain chmod segment, and only (a) one
   * plain parameter (`$SCRIPT`, `"$f"`, `$1`), or (b) a literal prefix with no
   * expansion character, `/`, and one such parameter (`scripts/$NAME`,
   * `./$NAME`), whose prefix,
   * judged as a TREE, is not at, under or above a guarded entry nor a pair's
   * first half (`.git`, `.claude`, a config folder), and is read from the
   * disk. The parameter is a positional or an ordinary name, never one the
   * shell or this hook gives a meaning ({@link SHELL_SPECIAL_NAMES}). Every
   * other unread word stays guarded.
   */
  const metadataRelaxed = (word: string, at: number): boolean => {
    if (!singlePlainChmod) return false;
    const shape = chmodRelaxedShape(word);
    if (shape === null || shellSpecialName(shape.name)) return false;
    if (shape.prefix !== null && judgeWord(shape.prefix, at, true).kind === "guarded") return false;
    // A name set in this hook's own environment is read, as HOME is. Its
    // value split as the shell splits an unquoted word: more than one word, a
    // word that may be an option (`-R ~/.ssh`), or a character the shell would
    // still glob (or this pass would expand) keeps the operand strict; one
    // plain word is judged where it lands, and a guarded landing keeps it
    // strict too.
    const value = env[shape.name];
    if (value === undefined) return true;
    const words = value.split(/[ \t\n]+/u).filter((each) => each.length > 0);
    if (words.length === 0) return true;
    if (words.length > 1 || words.some((each) => each.startsWith("-") || /[$`~{}*?[\]\\]/u.test(each))) return false;
    const landing = shape.prefix === null ? (words[0] as string) : `${shape.prefix}/${words[0] as string}`;
    return judgeWord(landing, at).kind !== "guarded";
  };

  /** A move or delete at (or above) a named hook script, as a guarded landing, or `null` (S2). */
  const hookScriptMovedOrRemoved = (word: string, at: number): (WriteLanding & { kind: "guarded" }) | null => {
    // A word this pass cannot place keeps the answer it had (parity ruling).
    if (word.length === 0 || equalsExpansionOf(shapes[at], word) !== null) return null;
    const resolved = resolveWriteWord(word, at, line);
    if ("unreadable" in resolved) return null;
    const spelled = spellingsOf({ spellings: resolved.spellings.map(staticPrefix) });
    if (spelled === null) return null;
    const scripts = guard.hookScripts();
    if (scripts.size === 0) return null;
    for (const each of spelled) {
      if (each.length > MAX_LANDING_BYTES) continue;
      for (const path of [resolvePathSegments(each), ...landingPathsOnce(each).paths]) {
        if (hookScriptAtOrUnder(path, scripts)) {
          return { kind: "guarded", rule: WRITE_GUARDED_RULE, path, why: `moving or removing ${path} reaches ${HOOK_SCRIPT_ENTRY}, which is on the guarded list` };
        }
      }
    }
    return null;
  };

  /** Is this word, resolved, an existing directory on every reading? Unreadable is `false`. */
  const existingDirectory = (word: string, at: number): boolean => {
    const resolved = resolveWriteWord(word, at, line);
    if ("unreadable" in resolved) return false;
    const spelled = spellingsOf(resolved);
    if (spelled === null || spelled.length === 0) return false;
    return spelled.every((each) => {
      if (each.length > MAX_LANDING_BYTES || /[*?[]/u.test(each)) return false;
      const landing = landingPathsOnce(each);
      if (landing.unknown || landing.paths.length === 0) return false;
      return landing.paths.every((path) => {
        try {
          return statSync(path).isDirectory();
        } catch {
          return false;
        }
      });
    });
  };

  /** What this shape writes (judged) and what it changes (for the snapshot rule). */
  const targetsOf = (shape: CommandSegmentShape, segment: ClassifiedSegment | null): {
    writes: string[];
    /**
     * A plain (not recursive) chmod's operands: judged as writes when
     * readable; an operand this pass cannot read keeps main's class only in the
     * shapes {@link chmodRelaxedShape} reads.
     */
    metadata: string[];
    intoDirs: IntoDir[];
    trees: string[];
    unreadable: string | null;
    changes: { word: string; kind: keyof typeof SNAPSHOT_CHANGERS }[];
  } => {
    // A zsh clobber redirect (`>!`) writes zsh's target, in `shape.writes`,
    // and in bash a file named `!` in the segment's directory: both are judged.
    const writes: string[] = [...shape.writes, ...(shape.clobberBashWrites ?? [])];
    const intoDirs: IntoDir[] = [];
    /** Words a tree is written at (judged with {@link guardedEntryBelow} too). */
    const trees: string[] = [];
    const metadata: string[] = [];
    let unreadable: string | null = null;
    const changes: { word: string; kind: keyof typeof SNAPSHOT_CHANGERS }[] = writes.map((word) => ({ word, kind: "write" as const }));
    const bin = shape.bin === null ? null : basename(shape.bin);
    if (bin === null) return { writes, metadata, intoDirs, trees, unreadable, changes };
    // Every word not spelled as a flag, and every word after `--` (`touch --
    // -x` writes `-x`).
    const ended = shape.args.indexOf("--");
    const operands = shape.args.filter((arg, at) => arg.length > 0 && ((ended !== -1 && at > ended) || (!arg.startsWith("-") && arg !== "--")));
    if (LANDING_WRITE_EVERY.has(bin)) {
      writes.push(...operands);
      for (const word of operands) changes.push({ word, kind: bin === "mkdir" ? "mkdir" : "write" });
    } else if (LANDING_DELETE_EVERY.has(bin)) {
      for (const word of operands) changes.push({ word, kind: "remove" });
    } else if (bin === "cp" || bin === "mv" || bin === "ln") {
      const targetDirs = copyTargetDirectories(shape.args);
      const targetDir = targetDirs[0] ?? null;
      const single = targetDir === null && operands.length === 1;
      const sources = single ? operands : targetDir === null ? operands.slice(0, -1) : operands.filter((operand) => operand !== targetDir);
      const destination = single ? "." : (targetDir ?? operands[operands.length - 1]);
      const kind = bin === "mv" ? "move" : "link";
      // Each writes a tree (rule C, no flag read: a copy is judged as the
      // recursive one it may be). `src/`, `src/.` and `.` put the CONTENTS at
      // the destination itself, and a link may replace what is there.
      const tree = true;
      const contents = bin === "ln" || sources.some((source) => source === "." || source === ".." || source.endsWith("/") || source.endsWith("/."));
      // A word the shell may still turn into an option (`ln -s "$T" l`) may
      // name the destination: what this segment changes is unknown.
      if (copyArgvUnknown(shape.args, shape.argFlags) !== null) {
        changes.push({ word: "$__APPROVAL_UNKNOWN_DESTINATION__", kind });
      }
      if (destination !== undefined) {
        writes.push(destination);
        changes.push({ word: destination, kind });
        intoDirs.push({ dir: destination, sources, tree, contents });
      }
      for (const extra of targetDirs.slice(1)) {
        writes.push(extra);
        changes.push({ word: extra, kind });
        intoDirs.push({ dir: extra, sources, tree, contents });
      }
      if (bin === "mv") for (const source of sources) changes.push({ word: source, kind: "move" });
    } else if (bin === "chmod" && chmodPlainArgv(shape.args)) {
      // A plain chmod changes metadata only (it makes no entry and no link),
      // so an operand this pass cannot read keeps main's class in the two
      // shapes `metadataRelaxed` allows (`chmod +x $SCRIPT`,
      // `chmod +x scripts/$NAME`); a readable one is judged as before
      // (`chmod 600 ~/.ssh/config` is guarded). Every operand, the mode
      // included (over-included).
      metadata.push(...operands);
      for (const word of operands) changes.push({ word, kind: "write" });
    } else if (
      bin === "chmod" ||
      bin === "chown" ||
      bin === "chgrp" ||
      // Main's rules read BSD's `-I` and a cluster as a read: the in-place
      // reading the classifier now gives lands them too.
      (bin === "sed" && (segment === null || segment.rule === "sed-in-place" || (segment.rule === "sed-read" && sedEditsInPlace(shape.args))))
    ) {
      // Every operand, the mode and the script included (over-included). A
      // recursive chmod of a word this pass cannot read stays guarded. Sed's
      // are the classifier's file words ({@link sedFileOperands}): BSD's `-`
      // words after its options end too.
      const written = bin === "sed" ? [...new Set([...operands, ...sedFileOperands(shape.args)])] : operands;
      writes.push(...written);
      for (const word of written) changes.push({ word, kind: "write" });
    } else if (bin === "curl" || bin === "wget") {
      // Main's own reader of the output words (`fetchOutputs`), no new table.
      const outputs = fetchOutputs(bin, shape.args, shape.argFlags);
      for (const word of [...outputs.files, ...outputs.directories]) {
        writes.push(word);
        changes.push({ word, kind: "write" });
      }
    } else if (TAR_BINS.has(bin)) {
      // Rule B: every tar segment through the one reader.
      const read = readTar(shape.args, shape.assignments, env);
      const candidates = writeCandidates(shape.args);
      writes.push(...candidates);
      for (const word of candidates) changes.push({ word, kind: "link" });
      if ("unreadable" in read) {
        unreadable = `\`${shape.text}\` runs tar, and ${read.unreadable}, so what it writes and where is not read`;
      } else if (read.mode === "extract") {
        trees.push(read.directory ?? ".");
      }
    } else if (
      segment === null
        ? LANDING_PACKAGING_BINS.has(bin)
        : LANDING_PACKAGING_RULES.has(segment.rule) ||
          segment.rule === "packaging-write-out-of-scope" ||
          segment.rule === "write-out-of-scope-resolved"
    ) {
      // A segment the classifier will not answer on its own text (a heredoc
      // body elsewhere, say) is read as a packaging row by its binary: the
      // candidates over-include, which only ever adds.
      const candidates = writeCandidates(shape.args);
      writes.push(...candidates);
      for (const word of candidates) changes.push({ word, kind: "link" });
    } else if (bin === "find") {
      // EVERY find segment, whatever rule main gave it (`find . -delete
      // -fprint F` is main's delete row and still writes F): main's own table
      // (FIND_WRITE_PRIMARIES), the word after each is a write. A delete's
      // start points are what it may remove (point 7: no write entry).
      if (segment !== null && segment.class.startsWith("files.delete")) for (const word of operands) changes.push({ word, kind: "remove" });
      for (const [at, arg] of shape.args.entries()) {
        const file = FIND_WRITE_PRIMARIES.includes(arg) ? shape.args[at + 1] : undefined;
        if (file === undefined) continue;
        writes.push(file);
        changes.push({ word: file, kind: "write" });
      }
    } else if (segment !== null && segment.class.startsWith("files.")) {
      // A write or delete this pass does not model by name: each operand is a
      // path it may change. A program main classes as a write (`npx prettier
      // --write`, `make`, a node script, `npm run`) may write any word it is
      // handed, and below it: each candidate (a `key=value` operand's value
      // included) is a judged write and a tree root, against the roots and
      // the list alike.
      for (const word of operands) changes.push({ word, kind: segment.class.startsWith("files.delete") ? "remove" : "write" });
      // Not a redirect's row: its class is the redirect's (judged above), and
      // the binary's own words (`echo`'s, `cat`'s) are data, not targets.
      if (segment.class.startsWith("files.write.") && segment.rule !== "redirect-write") trees.push(...writeCandidatesWithValues(shape.args));
    }
    // A reader that writes through one of its own words (`sort -o`, `uniq in
    // out`, sed's `w`) and git's own write words (`git clone URL DIR`).
    // A set beside the list: a line of many outputs (`sed -l 5 w0 … wN` makes
    // every word a script) was a linear search per word.
    const written = new Set(writes);
    for (const word of [...readWriteTargets(bin, shape.args), ...(bin === "git" ? gitWriteTargets(shape.args) : [])]) {
      if (word.length === 0 || written.has(word)) continue;
      written.add(word);
      writes.push(word);
      changes.push({ word, kind: bin === "git" ? "link" : "write" });
    }
    // What git writes is a checkout: a tree.
    if (bin === "git") trees.push(...gitWriteTargets(shape.args).filter((word) => word.length > 0));
    return { writes, metadata, intoDirs, trees, unreadable, changes };
  };

  /**
   * The names a source lands under when copied or moved INTO a directory:
   * its resolved basename, or each match's for a pattern read from the disk.
   * `null` stands for a name that cannot be read (fails to guarded).
   */
  const intoNames = (source: string, at: number): Array<string | null> => {
    const resolved = resolveWriteWord(source, at, line);
    if ("unreadable" in resolved) return [null];
    const names: Array<string | null> = [];
    for (const spelling of resolved.spellings) {
      if (!/[*?[]/u.test(basename(spelling))) {
        names.push(basename(spelling));
        continue;
      }
      const spelled = spellingsOf({ spellings: [spelling] });
      if (spelled === null) return [null];
      for (const each of spelled) {
        if (volatilePattern(each) !== null) return [null];
        const expanded = expandOnDisk("/", each, { keepFiles: true, deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list });
        if ("giveUp" in expanded) return [null];
        for (const placed of expanded.paths) names.push(basename(placed.path));
      }
    }
    return names;
  };

  // -------------------------------------------------------------------------
  // agent-store-write: a write that lands in a Hermes home's `cron/` or
  // `skills/` takes the class of the tool that writes it, beside every class
  // the segment has (`core/agent-stores.ts`). Nothing here is ever taken away,
  // and a word it cannot place at all is guarded by the write landings above.
  // -------------------------------------------------------------------------
  let storesKnown: KnownStores | null = null;
  const storesAt = new Map<string, AgentStoreClass[]>();
  /** The stores one word reaches; `above` as {@link agentStoreClasses} has it. */
  const storeLandings = (word: string, at: number, above: boolean): StoreLanding[] => {
    if (word.length === 0 || equalsExpansionOf(shapes[at], word) !== null) return [];
    const known = (storesKnown ??= knownAgentStores(env));
    const resolved = resolvedOrAssigned(word, at);
    let spelled: string[];
    if ("unreadable" in resolved) {
      // The part before the first unread character is still a place, and what
      // follows may be any name there (`~/.hermes/$D/x` may be either store).
      const text = expandHookWord(word, env).text;
      // The word's own text is read too: a default holds the path whole (`${D:-~/.hermes/cron/x}`).
      const unread = text.search(/[$`]/u);
      const readable = unread === -1 ? text : `${text.slice(0, unread)}*`;
      spelled = [text, readable, ...here.map((from) => spelledAbsolute(from, readable))];
    } else {
      // After a cd this hook cannot follow, a relative word is its own text,
      // and may still be in any directory the line was seen to stand in.
      spelled = spellingsOf(resolved) ?? resolved.spellings.flatMap((each) => [each, ...here.map((from) => spelledAbsolute(from, each))]);
    }
    const out: StoreLanding[] = [];
    const take = (path: string): void => {
      const key = `${above ? "a" : "u"}\0${path}`;
      let classes = storesAt.get(key);
      if (classes === undefined) {
        classes = agentStoreClasses(path, above, known);
        storesAt.set(key, classes);
      }
      for (const cls of classes) if (!out.some((each) => each.cls === cls)) out.push({ cls, path });
    };
    for (const each of spelled) {
      take(each);
      if (!isAbsolute(each) || each.length > MAX_LANDING_BYTES) continue;
      for (const path of landingPathsOnce(each).paths) take(path);
      if (!/[*?[]/u.test(each) || volatilePattern(each) !== null) continue;
      // A pattern may match a link into a store.
      const expanded = expandOnDisk("/", each, { keepFiles: true, deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list });
      if (!("giveUp" in expanded)) for (const placed of expanded.paths) for (const path of landingPathsOnce(placed.path).paths) take(path);
    }
    return out;
  };

  /** Every store this segment's writes, moves, links and deletes reach. */
  const storeClassesOf = (shape: CommandSegmentShape, index: number, segment: ClassifiedSegment | null, targets: ReturnType<typeof targetsOf>): StoreLanding[] => {
    const { writes, metadata, intoDirs, trees, changes } = targets;
    const bin = shape.bin === null ? "" : basename(shape.bin);
    const out = new Map<AgentStoreClass, StoreLanding>();
    const every = Object.keys(AGENT_STORES).length;
    const judge = (word: string, above = false): void => {
      if (out.size === every) return;
      for (const each of storeLandings(word, index, above)) if (!out.has(each.cls)) out.set(each.cls, each);
    };
    const recursive = ["chmod", "chown", "chgrp"].includes(bin) && recursiveMode(shape.args);
    for (const word of [...writes, ...metadata]) judge(word, recursive);
    for (const word of trees) if (bin !== "node") judge(word, true);
    // The other kinds are the writes above, a move's or link's source (below),
    // or a word that is only read (`cat F > G` lists F too).
    for (const change of changes) if (change.kind === "remove") judge(change.word, true);
    // `find DIR -delete` removes below each start point, whatever class it has.
    if (bin === "find" && shape.args.includes("-delete")) for (const word of shape.args) if (!word.startsWith("-")) judge(word, true);
    let landings = 0;
    for (const { dir, sources, contents } of intoDirs) {
      // Past the write landings' own bound the segment is guarded there.
      if (landings > INTO_EXTRA_LANDINGS_CAP) break;
      if (dir !== intoDirs[0]?.dir) landings += sources.length;
      // What the destination becomes, or takes the contents of.
      if (!existingDirectory(dir, index) || (contents && bin !== "ln")) judge(dir, true);
      for (const source of sources) {
        if (out.size === every) break;
        for (const name of intoNames(source, index)) {
          if (name !== null && name.length > 0 && name !== "." && name !== "..") judge(`${dir.replace(/\/+$/u, "")}/${name}`, true);
        }
        // A move takes its source away. A link is a second name for its
        // source, which a later write reaches without naming the store.
        if (bin === "mv") judge(source, true);
        else if (bin === "ln" || (bin === "cp" && copyMakesLinks(shape.args))) {
          judge(source, bin === "cp");
        }
      }
    }
    // A read writes only what is judged above, and a write or delete the pass
    // models names its targets there. Any other program (`rsync`, `npm`, `gh`,
    // git, a script) may write any word it is handed: each is judged, as a tree.
    const cls = segment?.class ?? "";
    if (cls.startsWith("read.") || (cls.startsWith("files.") && bin !== "node")) return [...out.values()];
    // The one word left out is the script a program runs, which it reads: the
    // skill script the classifier bound, or node's first word.
    const ran = cls.startsWith("exec.") ? shape.args.indexOf(segment?.path ?? "") : bin === "node" && !(shape.args[0] ?? "-").startsWith("-") ? 0 : -1;
    for (const word of listWords({ ...shape, args: shape.args.filter((_, at) => at !== ran) })) judge(word, true);
    // A package manager writes where it stands, and git may write anything below.
    if (bin === "git" || cls.startsWith("deps.")) judge(".", bin === "git");
    return [...out.values()];
  };

  // -------------------------------------------------------------------------
  // cd-guarded-write: a relative word judged where a followed cd lands it, as
  // its direct spelling is.
  //
  // `here` above holds every directory an earlier cd may have left the shell
  // in, and a landing is judged from each against the guarded list and the
  // write roots; but no class was taken from where it lands, so
  // `cd .approval && echo x >> log/events.jsonl` was a workspace write where
  // `echo x >> .approval/log/events.jsonl` is `log.mutate`. This pass keeps
  // its own record of where the shell may stand (`standing`), read in the
  // shell's order: after `cd d`, a segment joined by `&&` runs only where the
  // cd succeeded, one joined by `||` only where it failed, and any other
  // separator (`;`, a newline, `|`, `&`) takes both; a path skipped by an
  // and-or step comes back at the step that runs it (`a || b && c` is
  // `(a || b) && c`). A subshell's cds end with it. Each relative word a
  // segment writes is then spelled from the line's start (or absolute, where
  // it lands outside every start), and where that spelling is guarded (a
  // protected path, a credential path, or a git directory, read as text) the
  // segment is classified with it, as written in its own argv; that line's
  // classes are added (a union: nothing the line had is taken away). A word
  // whose spelling from the start is not guarded moves nothing, so a cd into
  // an ordinary folder then a build or a write keeps its answer. A cd this
  // pass cannot follow (an unread word, `cd -`, `popd`) stops it: the line
  // keeps today's answer, a relative write after it guarded as unreadable.
  // -------------------------------------------------------------------------
  /**
   * The directories the classifier's text reads a relative word from: a word
   * that lands at one of them was judged as written. shell-cwd: the gate root
   * where the caller knows it, never the shell's own directory. The shell may
   * stand elsewhere (Claude Code's event `cwd` after a `cd` in an earlier call,
   * or the hook's own directory in a folder of the gate), and a guarded name is
   * matched by its text, so a word written from there is spelled again from the
   * root, as a `cd` on the line is: after `cd .claude` in an earlier call,
   * `echo x > settings.json` is `.claude/settings.json`. The hook's directory
   * stays a start where it is not inside the gate root (a linked worktree's
   * session, whose policy is the primary checkout's). Otherwise every directory
   * given, as before.
   */
  const gateRoot = scope.spellFromGateRoot === true && scope.gateRoot !== undefined && isAbsolute(scope.gateRoot) ? scope.gateRoot : null;
  // Each side in every spelling, the volume's own among them (`--dir` typed `private` where the disk holds `Private`).
  const gateRootForms = gateRoot === null ? [] : pathForms(gateRoot);
  const insideGate = (path: string): boolean =>
    gateRoot !== null && pathForms(path).some((form) => gateRootForms.some((root) => form === root || form.startsWith(root.endsWith("/") ? root : `${root}/`)));
  /**
   * S1: the worktree under the gate's `.claude/worktrees/<name>/` that holds
   * `path`, as main and {@link tierOf} read it, or `null`. Read by the volume's
   * own path, so a link named like a worktree is the folder it points at, and
   * the worktrees folder itself is no worktree. (The spelling from the gate
   * root already reads `.claude/worktrees/<name>/x` as that worktree's own
   * file, its `.claude` and `APPROVAL.md` guarded; the absolute twin below is
   * what did not.)
   */
  const worktreeOf = (path: string): string | null => {
    if (gateRoot === null) return null;
    const trees = diskPath(join(gateRoot, ...WORKTREE_DIR));
    const real = diskLanding(path);
    if (trees === null || real === null || !real.startsWith(`${trees}${sep}`)) return null;
    const name = real.slice(trees.length + 1).split(sep)[0];
    return name === undefined || name.length === 0 ? null : join(trees, name);
  };
  const starts = gateRoot === null ? [...here] : [gateRoot, ...(insideGate(hookCwd) ? [] : [hookCwd])];
  const startForms = [...new Set(starts.flatMap((each) => pathForms(each)))];
  /** A set of directories, or `null` where the shell may stand somewhere this pass cannot name. */
  type Standing = string[] | null;
  // Past 64 directories the set is unknown, as `here` is: a line of many cds
  // is not followed one directory at a time (a cost bound), and the hook's own
  // `here`, a superset, is unknown by then too, so a relative write after it
  // is already guarded as unreadable.
  const joinStanding = (a: Standing, b: Standing): Standing => {
    if (a === null || b === null) return null;
    if (b.length === 0) return a;
    if (a.length === 0) return b;
    const joined = [...new Set([...a, ...b])];
    return joined.length > 64 ? null : joined;
  };
  // Each start by its real path too (shell-cwd): a shell standing in a symlink
  // to `.claude` writes into `.claude`, as a followed `cd lnk` does.
  let standing: Standing = here.length === 0 || scope.shellCwdUnknown !== undefined ? null : [...new Set(here.flatMap((each) => pathForms(each)))];
  /** Paths an `&&` step skipped (resume at the next `||` or separator) and an `||` step skipped (at the next `&&` or separator). */
  let skippedFailed: Standing = [];
  let skippedSucceeded: Standing = [];
  /** The previous segment's outcome: where it leaves the shell when it succeeds and when it fails. */
  let outcome: { ok: Standing; failed: Standing; sure: boolean } | null = null;
  /**
   * S1: may a unit before this one on the line change the disk? The hook reads
   * the disk once, before the line runs, so a folder that exists now may be
   * gone, renamed or unsearchable when a later cd runs if an earlier unit
   * writes, deletes, moves, links or changes modes anywhere
   * (`rmdir d; cd d`, `mv d e; cd d`, `chmod 000 d; cd d`, `npm test; cd d`).
   * Only a plain cd (see {@link followCd}) leaves it false: any other unit,
   * a builtin included, may write, run code (`sort --compress-program`, `rg
   * --pre`, sed's `e`) or assign where a later cd lands (`printf -v CDPATH`,
   * `: ${CDPATH:=/tmp}`, `[ a -eq 1 ]` evaluates names), and a cd that is not
   * plain may expand or assign in its own words.
   */
  let earlierMayChange = false;
  /** Did the last {@link cdLanding} find every landing an existing folder the shell may search, read from the word as written? */
  let landedSurely = false;
  /** An existing directory this process may search (`x`), walked by the kernel as spelled. */
  const searchableDirectory = (path: string): boolean => {
    try {
      if (!statSync(path).isDirectory()) return false;
      accessSync(path, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  /** The state as a subshell opened, restored at its end. */
  let subshellFrame: { standing: Standing; skippedFailed: Standing; skippedSucceeded: Standing; group: number } | null = null;
  /** The state as a `$(…)` opened, restored at the segment that expands it. */
  let substitutionFrame: { standing: Standing; skippedFailed: Standing; skippedSucceeded: Standing } | null = null;
  let lastHost = -1;
  /**
   * S3's security review: a line whose parentheses the lexer cannot pair for
   * sure (every segment's group is -1: a stray `)`, a `(` never closed, a
   * nested subshell) restores no frame as a replacement. Where a subshell
   * would end, the shell is taken to stand where it stood before OR where the
   * subshell's cds went (a union), no cd on it is sure (S1), and, where the
   * line holds a cd, pushd, popd or chdir, a relative write on it is guarded
   * as unreadable: never lighter than the pass gave before S3.
   */
  const parensUnsure = units.some((unit) => unit.host.subshellGroup === -1);
  // Only where a cd may move the shell: with no cd-family unit on the line
  // there is no landing to get wrong (`(echo x > notes.md` keeps its answer).
  const movesDirectory = units.some((unit) => unit.shape.bin !== null && ["cd", "pushd", "popd", "chdir"].includes(basename(unit.shape.bin)));
  if (parensUnsure && movesDirectory) cwdUnknown = true;
  /** Where a frame ends: its state again, or on a line whose parentheses are not sure, its state joined with this one. */
  const restoreFrame = (frame: { standing: Standing; skippedFailed: Standing; skippedSucceeded: Standing }): void => {
    if (!parensUnsure) {
      ({ standing, skippedFailed, skippedSucceeded } = frame);
      return;
    }
    standing = joinStanding(frame.standing, standing);
    skippedFailed = joinStanding(frame.skippedFailed, skippedFailed);
    skippedSucceeded = joinStanding(frame.skippedSucceeded, skippedSucceeded);
  };
  /** Move `standing` to where the segment at `index` runs. */
  const enterSegment = (index: number): void => {
    const unit = units[index] as Unit;
    const substitution = unit.shape !== unit.host;
    if (subshellFrame !== null && (unit.host.subshell !== true || unit.host.subshellGroup !== subshellFrame.group)) {
      // The subshell leaves the shell where it was, whatever it ran; so does
      // each of two back-to-back ones (`(cd d) && (w)`).
      restoreFrame(subshellFrame);
      outcome = null;
      subshellFrame = null;
    }
    if (!substitution && substitutionFrame !== null) {
      // A `$(…)` runs in a subshell of its own, ahead of the segment that
      // expands it: that segment runs where the shell stood as the first one
      // opened, and its operator was taken then.
      ({ standing, skippedFailed, skippedSucceeded } = substitutionFrame);
      outcome = null;
      substitutionFrame = null;
      lastHost = unit.hostIndex;
      return;
    }
    // A substitution runs as its host's step: the first of its segments takes the host's operator.
    const entering = substitution && unit.hostIndex !== lastHost;
    const op = entering ? unit.host.listOp : unit.shape.listOp;
    lastHost = unit.hostIndex;
    const ok = outcome === null ? standing : outcome.ok;
    // S1: a cd that cannot fail keeps no failed branch, but only where the
    // next step runs in the same shell after it: `&&`, `||`, or `;` and a new
    // line (no `&`, which runs the cd in a process of its own, and no `(`).
    // After `&` the segment is conditional with no and-or operator.
    const conditional = entering ? unit.host.conditional : unit.shape.conditional;
    const sameShell = op === "&&" || op === "||" || (op === null && !conditional);
    const failed = outcome === null ? standing : outcome.sure && sameShell ? [] : outcome.failed;
    outcome = null;
    if (op === "|") {
      // A later stage of a pipeline runs in the step its first stage opened,
      // where the shell stood: a cd in an earlier stage ran in a subshell.
    } else if (op === "&&") {
      standing = joinStanding(ok, skippedSucceeded);
      skippedSucceeded = [];
      skippedFailed = joinStanding(skippedFailed, failed);
    } else if (op === "||") {
      standing = joinStanding(failed, skippedFailed);
      skippedFailed = [];
      skippedSucceeded = joinStanding(skippedSucceeded, ok);
    } else {
      standing = joinStanding(joinStanding(joinStanding(ok, failed), skippedFailed), skippedSucceeded);
      skippedFailed = [];
      skippedSucceeded = [];
    }
    if (unit.host.subshell === true && subshellFrame === null) subshellFrame = { standing, skippedFailed, skippedSucceeded, group: unit.host.subshellGroup };
    if (entering) substitutionFrame = { standing, skippedFailed, skippedSucceeded };
  };
  /** Where a `cd`, `chdir` or `pushd` at `index` lands from `from`, or `null` where it cannot be named. */
  const cdLanding = (shape: CommandSegmentShape, index: number, bin: string, from: readonly string[]): Standing => {
    landedSurely = false;
    const target = bin === "popd" ? ({ kind: "unknown" } as const) : cdTarget(bin === "chdir" ? "cd" : bin, shape.args, shape.assignments);
    if (target.kind === "unknown") return null;
    // As the resolved pass reads a word: the line's own value of a name it sets (`D=.approval; cd $D`).
    const resolved = resolvedOrAssigned(target.kind === "home" ? "~" : target.word, index);
    if ("unreadable" in resolved) return null;
    // `cd -P` lands where the kernel resolves the word; any other cd at the
    // logical landing, or at the kernel's where the shell chases links
    // (zsh's CHASE_LINKS, bash's `set -P`): both are kept. The last of `-L`
    // and `-P` before the operand wins, as {@link cdTarget} reads the flags.
    const flags = shape.args.slice(0, target.kind === "home" ? shape.args.length : Math.max(0, shape.args.indexOf(target.word))).join("");
    const physical = flags.lastIndexOf("P") > flags.lastIndexOf("L");
    // An empty alternative of a brace (`cd {,.claude}`) is no landing: bash
    // and sh drop the empty word and change to the other one, so it is
    // skipped. A word that is empty in every alternative (`cd {,}`) is bash's
    // bare cd (the home) and zsh's `cd '' ''` (where it stands): not followed,
    // and the main loop below marks the directory unknown for it, as it does
    // for zsh's reading of any word a brace splits.
    if (resolved.spellings.every((spelling) => spelling.length === 0)) return null;
    // zsh's `-s` refuses a path through a link, bash's `-e` fails a `-P` cd
    // whose directory cannot be read back: either may fail on a folder that
    // exists, so neither is sure (S1).
    let sure = (bin === "cd" || bin === "chdir") && !/[se]/u.test(flags);
    const out = new Set<string>();
    for (const spelling of resolved.spellings) {
      if (spelling.length === 0) continue;
      for (const each of isAbsolute(spelling) ? [spelling] : from.map((dir) => spelledAbsolute(dir, spelling))) {
        let placed = [each];
        if (/[*?[]/u.test(each)) {
          // A pattern is read from the disk, as the cd above reads it.
          const expanded = volatilePattern(each) === null ? expandOnDisk("/", each, { deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list }) : null;
          if (expanded === null || "giveUp" in expanded) return null;
          placed = expanded.paths.filter((path) => path.from !== "parent").map((path) => path.path);
          sure = false;
        }
        for (const dir of placed) {
          if (dir.length > MAX_LANDING_BYTES || volatileOf(dir) !== null) return null;
          const landing = landingPathsOnce(dir);
          if (landing.unknown) return null;
          // S1: `dir` keeps every `..` as written, so the kernel walks each
          // component (`cd nonexist/..` fails in bash, sh and zsh).
          if (sure && !(searchableDirectory(dir) && searchableDirectory(resolvePathSegments(dir)) && landing.paths.every(searchableDirectory))) sure = false;
          // `paths` is the lexical landing, then the kernel's where it differs.
          if (physical) {
            out.add(landing.paths[landing.paths.length - 1] as string);
            continue;
          }
          out.add(resolvePathSegments(dir));
          for (const path of landing.paths) out.add(path);
        }
      }
    }
    if (out.size > 64) return null;
    landedSurely = sure;
    return [...out];
  };
  /**
   * Record the outcome of a `cd` at `index`; its landing, `null` where it
   * cannot be named. S1: a cd cannot fail, so it keeps no failed branch, when
   * it is plain, every landing is an existing folder the shell may search, and
   * no unit before it on the line is anything but a plain cd. Plain: no
   * redirection of any kind (one that fails to open does not run the cd,
   * `cd d > /nonexistent/x`; a dup or a close is not kept in the shape, so the
   * segment's own text is read for `<` and `>`), no assignment prefix, and
   * every word a {@link PLAIN_CD_WORD} that the lexer did not mark as split or
   * expanded. A cd that is not plain is never sure, and no cd after it is
   * either: its words may assign or expand.
   */
  const followCd = (shape: CommandSegmentShape, index: number, bin: string): Standing => {
    const ok = standing === null ? null : cdLanding(shape, index, bin, standing);
    const plain =
      (bin === "cd" || bin === "chdir") &&
      shape.reads.length === 0 &&
      shape.writes.length === 0 &&
      (shape.clobberBashWrites?.length ?? 0) === 0 &&
      shape.assignments.length === 0 &&
      !/[<>]/u.test(shape.text) &&
      shape.args.every((word, at) => PLAIN_CD_WORD.test(word) && !(shape.argFlags[at]?.splits ?? true) && !(shape.argFlags[at]?.expands ?? true));
    // A later stage of a pipeline may run in a subshell (bash): never sure.
    // Nor a cd inside a script the line runs (`sh -c 'cd ..'`): this pass
    // reads the script's segments in its place, so its cd seems to reach the
    // segments after it, and only the failed branch kept the shell where the
    // script left it.
    const sure = ok !== null && plain && landedSurely && !earlierMayChange && !parensUnsure && shape.listOp !== "|" && (units[index] as Unit).scripted !== true;
    if (!plain) earlierMayChange = true;
    outcome = { ok, failed: standing, sure };
    return ok;
  };
  /** A relative word's spellings from the line's start, after the cds this pass follows (only those that differ). */
  const fromStart = (word: string, at: number): string[] => {
    if (standing === null || word.length === 0) return [];
    const moved = standing.filter((dir) => !startForms.includes(dir));
    if (moved.length === 0) return [];
    let spellings = [word];
    if (/[$`~]/u.test(word)) {
      const resolved = resolvedOrAssigned(word, at);
      if ("unreadable" in resolved) return [];
      spellings = resolved.spellings;
    }
    const out: string[] = [];
    for (const spelling of spellings) {
      if (spelling.length === 0 || isAbsolute(spelling) || spelling.startsWith("~") || /[$`]/u.test(spelling)) continue;
      for (const dir of moved) {
        const landed = resolvePathSegments(dir, spelling);
        const start = startForms.find((each) => landed === each || landed.startsWith(each.endsWith("/") ? each : `${each}/`));
        const text = start === undefined ? landed : landed === start ? "." : landed.slice(start.length + (start.endsWith("/") ? 0 : 1));
        if (text !== spelling && !out.includes(text)) out.push(text);
      }
    }
    return out;
  };
  /**
   * A spelling as one shell word: quoted whole, or, where it holds a pattern
   * character, quoted around each one so the pattern stays one (shell-cwd:
   * `s*.json` written from `.claude` is the pattern
   * `.claude/s*.json`, as a quoted `"s*.json"` would be a literal name; read
   * as the pattern, the stricter).
   */
  const shellWord = (text: string): string =>
    /[*?[]/u.test(text) ? text.split(/([*?[\]])/u).map((part, at) => (at % 2 === 1 ? part : part.length === 0 ? "" : quote(part))).join("") : quote(text);
  /**
   * Is this spelling one whose direct write the classifier may class above a
   * workspace write? Text, and, where words are spelled from the gate root
   * (the shell's own directory a folder of it), a pattern by the classifier's
   * own reading of it.
   */
  const guardedSpelling = (text: string): boolean =>
    protectedPathClass(text, protectedPaths) !== null ||
    isCredentialPath(text) ||
    mayNameGitDirectory(text) ||
    (gateRoot !== null && /[*?[]/u.test(text) && (movedLineClasses(`true >> ${shellWord(text)}`, text)?.length ?? 1) > 0);
  const movedLines = new Map<string, ResolvedClass[] | null>();
  /** A synthetic line's classes, its words spelled from the line's start; `null` where the classifier refuses it. */
  const movedLineClasses = (text: string, path: string): ResolvedClass[] | null => {
    const key = `${text}\0${path}`;
    const known = movedLines.get(key);
    if (known !== undefined) return known;
    const plain = classifyCommandInThisReading(text, protectedPaths);
    let out: ResolvedClass[] | null = null;
    if (plain.ok) {
      out = [];
      const found = out;
      const take = (segments: readonly ClassifiedSegment[]): void => {
        for (const segment of segments) {
          if (segment.class.startsWith("read.") || segment.class === "files.write.workspace" || segment.class === GATE_SELF_CLASS) continue;
          if (!found.some((each) => each.cls === segment.class)) found.push({ cls: segment.class, rule: WRITE_RESOLVED_RULE, path });
        }
      };
      // The classifier's answer alone: where the disk lands a word in a git
      // directory is the git-directory pass's own (it follows the line's cds,
      // `refineGitDirWrites` in the chain), and a spelling reaches this line
      // only when its text is guarded already.
      take(plain.segments);
    }
    movedLines.set(key, out);
    return out;
  };
  /** A redirection's synthetic line: its classes, or the guarded class where the classifier refuses it. */
  const redirectClasses = (text: string, path: string): ResolvedClass[] =>
    movedLineClasses(text, path) ?? [{ cls: WRITE_GUARDED_CLASS, rule: WRITE_UNREADABLE_RULE, path }];
  /**
   * The classes a segment's relative words earn where the cds this pass
   * follows land them. `candidates` are the words the write pass reads as
   * written ({@link targetsOf}); only those are spelled again in the argv.
   */
  const movedWordClasses = (shape: CommandSegmentShape, at: number, candidates: ReadonlySet<string>): ResolvedClass[] => {
    const out: ResolvedClass[] = [];
    if (standing === null) return out;
    const add = (found: readonly ResolvedClass[]): void => {
      for (const each of found) if (!out.some((known) => known.cls === each.cls)) out.push(each);
    };
    const guarded = (word: string): string[] => fromStart(word, at).filter(guardedSpelling);
    for (const word of shape.writes) for (const spelling of guarded(word)) add(redirectClasses(`true >> ${shellWord(spelling)}`, spelling));
    for (const word of shape.reads) for (const spelling of guarded(word)) add(redirectClasses(`true < ${shellWord(spelling)}`, spelling));
    if (shape.bin === null) return out;
    // Each argv word the pass reads as written, spelled from the start where
    // that is guarded; a `key=value` word (`of=`, `--output=`) by its value.
    const alternatives = shape.args.map((arg): string[] => {
      if (candidates.has(arg)) return guarded(arg);
      const keyed = /^(-{0,2}[A-Za-z][A-Za-z0-9_-]*=)(.+)$/u.exec(arg);
      if (keyed !== null && candidates.has(keyed[2] as string)) return guarded(keyed[2] as string).map((spelling) => `${keyed[1] as string}${spelling}`);
      return [];
    });
    // An output the program names from its words without spelling it as one
    // (`gunzip F.gz`'s `F`, `file -C`'s `.mgc`, a sed backup): no argv word
    // carries it, so it is judged as the redirection onto it would be. Only
    // {@link readWriteTargets}' outputs: a download's folder and a tree are
    // main's own pass.
    const spelledWords = new Set([...shape.writes, ...shape.args.flatMap((arg) => [arg, arg.slice(arg.indexOf("=") + 1)])]);
    for (const word of ownWriteTargets(basename(shape.bin), shape.args)) {
      if (spelledWords.has(word) || !candidates.has(word)) continue;
      for (const spelling of guarded(word)) add(redirectClasses(`true >> ${quote(spelling)}`, spelling));
    }
    // A fold, not `Math.max(...)`: a line may hold more argv words than a call takes arguments (a spread over
    // 160,000 words overflowed the stack, and the hook answered hook-io for a line main reads).
    const most = alternatives.reduce((longest, each) => Math.max(longest, each.length), 0);
    const lines = Math.min(RESOLVED_ARGV_LINES, most);
    const bin = /^[A-Za-z0-9_./+-]+$/u.test(shape.bin) ? shape.bin : quote(shape.bin);
    for (let turn = 0; turn < lines; turn += 1) {
      const argv = shape.args.map((arg, index) => {
        const spellings = alternatives[index] as string[];
        return spellings[turn] ?? spellings[0] ?? arg;
      });
      const replaced = argv.filter((word, index) => word !== shape.args[index]);
      const text = [bin, ...argv.map(quote)].join(" ");
      const classes = movedLineClasses(text, replaced[0] as string);
      if (classes !== null) {
        add(classes);
        continue;
      }
      // The program's line with the word in place is refused (a word that is
      // no path to it, a mode or a script): each such word is judged as a
      // write, the strictest reading of a path the program may be handed.
      for (const word of replaced) add(redirectClasses(`true >> ${quote(word.replace(/^-{0,2}[A-Za-z][A-Za-z0-9_-]*=/u, ""))}`, word));
    }
    return out;
  };

  /**
   * The gate root is a folder like any other to the classifier's text, so a
   * delete, a move or a lock of it, or of a folder above it, from wherever the
   * shell stands (`rm -rf gate` from its parent, `rm -rf ..` from `.claude`,
   * `mv /abs/gate x`) named no guarded path and was a workspace write, though
   * it removes the policy and the log at once.
   * Such a word takes the classes of the guarded paths it holds: the gate's
   * organs (`APPROVAL.md`, the log, and those of `.approval`, `.claude` and
   * `.github/workflows` the disk shows), and the policy's own protected paths.
   * A word inside the gate takes those under it (`.approval` holds the log).
   */
  const knownGateRoot = scope.gateRoot !== undefined && isAbsolute(scope.gateRoot) ? scope.gateRoot : null;
  const gateForms = knownGateRoot === null ? [] : pathForms(knownGateRoot);
  let gateOrgans: { path: string; cls: string }[] | null = null;
  const organsOfGate = (): { path: string; cls: string }[] => {
    if (gateOrgans !== null) return gateOrgans;
    gateOrgans = [];
    if (knownGateRoot === null) return gateOrgans;
    const always = ["APPROVAL.md", ".approval/log/events.jsonl"];
    const seen = [".approval/env", ".approval/QUEUE.md", ".approval/attestation.json", ".claude/settings.json", ".claude/settings.local.json", ".github/workflows"];
    const declared = protectedPaths.map((entry) => (typeof entry === "string" ? entry : entry.path).replace(/\/+$/u, "")).filter((path) => path.length > 0 && !isAbsolute(path) && !path.startsWith("~"));
    for (const path of [...always, ...seen.filter((each) => existsSync(join(knownGateRoot, each))), ...declared]) {
      const cls = protectedPathClass(path, protectedPaths) ?? (isCredentialPath(path) ? "account.credential" : null);
      if (cls !== null && !gateOrgans.some((each) => each.path === path)) gateOrgans.push({ path, cls });
    }
    return gateOrgans;
  };
  /** One glob segment as a regular expression: `*`, `?` and a bracket within one name; a leading `.` only by name. */
  const segmentPattern = (segment: string): RegExp => {
    let out = "";
    for (let at = 0; at < segment.length; at += 1) {
      const char = segment[at] as string;
      if (char === "*") out += "[^/]*";
      else if (char === "?") out += "[^/]";
      else if (char === "[") {
        const close = segment.indexOf("]", at + 2);
        if (close === -1) out += "\\[";
        else {
          const body = segment.slice(at + 1, close).replace(/^[!^]/u, "^").replace(/\\/gu, "\\\\");
          out += `[${body}]`;
          at = close;
        }
      } else out += char.replace(/[.+^${}()|\\]/gu, "\\$&");
    }
    return new RegExp(`^${segment.startsWith(".") ? "" : "(?!\\.)"}${out}$`, "u");
  };
  /** Does the absolute spelling `landed` name `path` (by text, or as a pattern the shell expands to it)? */
  const namesPath = (landed: string, path: string): boolean => {
    if (!/[*?[]/u.test(landed)) return landed === path;
    const want = landed.split("/");
    const have = path.split("/");
    return want.length === have.length && want.every((segment, at) => (/[*?[]/u.test(segment) ? segmentPattern(segment).test(have[at] as string) : segment === have[at]));
  };
  /** The gate's organs a landing removes, moves or locks: all of them at the gate root or above it, those under it inside. */
  const organsUnder = (landed: string): { path: string; cls: string }[] => {
    const forms = [...new Set([landed.replace(/\/+$/u, "") || "/", ...(/[*?[]/u.test(landed) ? [] : pathForms(landed))])];
    const found: { path: string; cls: string }[] = [];
    for (const gate of gateForms) {
      const ancestors: string[] = [];
      for (let up = gate; ; up = dirname(up)) {
        ancestors.push(up);
        if (dirname(up) === up) break;
      }
      for (const form of forms) {
        if (ancestors.some((each) => namesPath(form, each))) return organsOfGate();
        const prefix = gate.endsWith("/") ? gate : `${gate}/`;
        if (!form.startsWith(prefix)) continue;
        const inside = form.slice(prefix.length);
        for (const organ of organsOfGate()) {
          const parts = organ.path.split("/");
          for (let depth = 1; depth < parts.length; depth += 1) {
            if (namesPath(inside, parts.slice(0, depth).join("/")) && !found.includes(organ)) found.push(organ);
          }
        }
      }
    }
    return found;
  };
  /** Every absolute spelling of a word from where the shell stands: `$PWD` as each stand, a relative word from each. */
  const landingsFrom = (word: string, at: number): string[] => {
    if (word.length === 0 || standing === null) return [];
    const stands = standing;
    let spellings = [word];
    const pwd = /^\$(?:\{PWD\}|PWD)(?=\/|$)/u.exec(word);
    if (pwd !== null) spellings = stands.map((stand) => `${stand}${word.slice(pwd[0].length)}`);
    else if (/[$`~]/u.test(word)) {
      const resolved = resolvedOrAssigned(word, at);
      if ("unreadable" in resolved) return [];
      spellings = resolved.spellings;
    }
    const out: string[] = [];
    for (const spelling of spellings) {
      if (spelling.length === 0 || /[$`]/u.test(spelling)) continue;
      const absolute = isAbsolute(spelling) ? [resolvePathSegments(spelling)] : spelling.startsWith("~") ? [] : stands.map((stand) => resolvePathSegments(stand, spelling));
      for (const each of absolute) if (!out.includes(each)) out.push(each);
    }
    return out;
  };
  const gateAncestorClasses = (shape: CommandSegmentShape, at: number, segment: ClassifiedSegment | null, changes: readonly { word: string; kind: string }[], intoDirs: readonly IntoDir[]): ResolvedClass[] => {
    if (knownGateRoot === null || shape.bin === null) return [];
    const bin = basename(shape.bin);
    const words: string[] = [];
    // find's own start points are read below: its other words are tests and their values.
    for (const change of bin === "find" ? [] : changes) {
      if (change.kind === "remove") words.push(change.word);
      else if (change.kind === "move" && !intoDirs.some((each) => each.dir === change.word)) words.push(change.word);
    }
    const ended = shape.args.indexOf("--");
    const operands = shape.args.filter((arg, index) => arg.length > 0 && ((ended !== -1 && index > ended) || (!arg.startsWith("-") && arg !== "--")));
    if (bin === "chmod" || bin === "chown" || bin === "chgrp") words.push(...operands);
    if (bin === "rsync" && shape.args.some((arg) => arg.startsWith("--delete") || arg === "--remove-source-files")) words.push(...operands);
    // A find that deletes everything under its start points (no test narrows it: `find gate -delete`).
    if (bin === "find" && segment !== null && segment.class.startsWith("files.delete")) {
      const firstTest = shape.args.findIndex((arg) => arg.startsWith("-") || arg === "(" || arg === "!");
      const starts = firstTest === -1 ? shape.args : shape.args.slice(0, firstTest);
      if (shape.args.slice(starts.length).every((arg) => ["-delete", "-depth", "-xdev", "-mount"].includes(arg))) words.push(...starts);
    }
    const out: ResolvedClass[] = [];
    for (const word of new Set(words)) {
      for (const landed of landingsFrom(word, at)) {
        for (const organ of organsUnder(landed)) {
          if (!out.some((each) => each.cls === organ.cls)) out.push({ cls: organ.cls, rule: WRITE_GATE_ANCESTOR_RULE, path: landed, why: `${word} lands at ${landed}, which holds ${organ.path}` });
        }
      }
    }
    return out;
  };
  /**
   * From a shell outside the gate, a relative delete, move, copy or lock
   * answers as its absolute spelling does (`rm -rf src` in another project is
   * `rm -rf /abs/other/src`, out of scope; `cp id_ed25519 k` in `~/.ssh` copies
   * the key). The segment is classified again with each relative operand
   * spelled absolutely, the scratch roots known; a line the classifier refuses
   * so adds nothing (the word may be no path to it).
   *
   * Each place the shell stands is read twice when a link makes two of it, and
   * the strictest reading stands: from its real path, as the kernel walks a
   * relative operand (`..` through a link is the physical parent), and from its
   * lexical spelling. The scope (out of scope, scratch) is judged from the real
   * path alone and only outside the gate: a lexical spelling lands nowhere
   * (`/var/tmp/a` lands in the scratch root `/private/var/tmp`), and inside the
   * gate a delete's absolute spelling is out of scope by rm's own rule while the
   * relative one is the workspace delete it is. Every other class a reading
   * finds (the policy, the log, a credential, the guarded list) counts from
   * every reading, inside the gate or out.
   *
   * The guarded list is judged per landing, from every reading, and never
   * skipped: each operand's absolute spelling, and each target directory the
   * classifier's own parser reads (`copyTargetDirectories`: `-tDIR`, `-vt DIR`,
   * `--targ DIR`). The write pass judges its own words from the gate root,
   * which is not always this reading's landing (`cp --targ ../gate/.claude x`
   * from a project beside the gate), so no word is taken as judged there. A
   * copy's source and a word that climbs out of the gate
   * (`../../.ssh/id_ed25519`) are judged here too. A target directory is also
   * judged as a tree written there. A delete stays off the list, as point 7
   * rules for the write pass and for the absolute twin alike: its absolute
   * spelling answers by scope (`files.delete.out_of_scope`), counted above.
   */
  const TWIN_BINS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "mv", "cp", "ln", "install", "chmod", "chown", "chgrp", "rsync", "touch", "truncate"]);
  const twinContext = { scratchRoots: resolveScratchRoots(hookCwd, env) };
  const twinLines = new Map<string, readonly string[] | null>();
  const scopeClass = (cls: string): boolean => /^files\.(?:write|delete)\.(?:out_of_scope|scratch)$/u.test(cls);
  const inGateForm = (form: string): boolean => gateForms.some((gate) => form === gate || form.startsWith(gate.endsWith("/") ? gate : `${gate}/`));
  const outsideTwinClasses = (shape: CommandSegmentShape, at: number): ResolvedClass[] => {
    if (knownGateRoot === null || shape.bin === null || standing === null) return [];
    const bin = basename(shape.bin);
    if (!TWIN_BINS.has(bin)) return [];
    // Each stand's real path (its scope judged when outside the gate) and its lexical spelling.
    const readings: { from: string; physical: boolean; stand: string }[] = [];
    for (const stand of standing) {
      // The volume's own spelling: a stand typed in another letter case is the same folder.
      const real = diskPath(stand) ?? resolvedPath(stand) ?? stand;
      for (const [from, physical] of [[real, true], [stand, false]] as const) {
        const known = readings.find((each) => each.from === from);
        if (known === undefined) readings.push({ from, physical, stand });
        else if (physical) known.physical = true;
      }
    }
    const out: ResolvedClass[] = [];
    const ended = shape.args.indexOf("--");
    // The target directories as the classifier reads them (every spelling of `-t` and `--target-directory`).
    const targetWords = bin === "cp" || bin === "mv" || bin === "ln" || bin === "install" ? copyTargetDirectories(shape.args) : [];
    for (const { from, physical, stand } of readings.slice(0, 16)) {
      const inside = inGateForm(from);
      const scoped = physical && !inside;
      let changed: string | null = null;
      let operandSeen = false;
      const landings: { word: string; absolute: string; tree: boolean }[] = [];
      // S1: from inside a worktree under the gate's `.claude/worktrees`, a relative word that lands in the same
      // worktree is its own workspace, as written; one that climbs out is spelled absolutely like any other.
      const worktree = worktreeOf(from);
      const staysInWorktree = (word: string, absolute: string): boolean => {
        if (worktree === null || isAbsolute(word) || /[$`~]/u.test(word)) return false;
        const landed = diskLanding(absolute.replace(/\/+$/u, "") || "/");
        return landed !== null && (landed === worktree || landed.startsWith(`${worktree}${sep}`));
      };
      const spell = (word: string): string | null => {
        let spelling = word;
        if (/[$`~]/u.test(word)) {
          const resolved = resolvedOrAssigned(word, at);
          if ("unreadable" in resolved || resolved.spellings.length !== 1) return null;
          spelling = resolved.spellings[0] as string;
        }
        if (spelling.length === 0 || spelling.startsWith("~") || /[$`]/u.test(spelling)) return null;
        return isAbsolute(spelling) ? spelling : resolvePathSegments(from, spelling) + (spelling.endsWith("/") ? "/" : "");
      };
      const argv = shape.args.map((arg, index) => {
        const operand = arg.length > 0 && ((ended !== -1 && index > ended) || (!arg.startsWith("-") && arg !== "--"));
        if (!operand) return arg;
        const first = !operandSeen;
        operandSeen = true;
        if (first && (bin === "chmod" || bin === "chown" || bin === "chgrp")) return arg;
        const absolute = spell(arg);
        if (absolute === null) return arg;
        landings.push({ word: arg, absolute, tree: targetWords.includes(arg) });
        if (staysInWorktree(arg, absolute)) return arg;
        if (absolute !== arg) {
          changed ??= absolute;
        }
        return absolute;
      });
      for (const word of targetWords) {
        const absolute = spell(word);
        if (absolute !== null && !landings.some((each) => each.word === word)) landings.push({ word, absolute, tree: true });
      }
      // The guarded list, as each absolute spelling's own landing judges it (`~/.ssh/id_ed25519`); a delete stays off it (point 7).
      for (const { absolute, tree } of LANDING_DELETE_EVERY.has(bin) ? [] : landings) {
        if (/[*?[]/u.test(absolute)) continue;
        for (const mode of tree ? [false, true] : [false]) {
          const landing = judgeWriteLanding(absolute, scope, guard, mode);
          if (landing.kind !== "guarded") continue;
          const cls = landing.rule === WRITE_UNREADABLE_RULE ? DECISION_B_UNREADABLE_CLASS : WRITE_GUARDED_CLASS;
          if (!out.some((known) => known.cls === cls)) out.push({ cls, rule: WRITE_OUTSIDE_TWIN_RULE, path: absolute, why: `from ${from}, ${landing.why}` });
          break;
        }
      }
      if (changed === null) continue;
      const text = [quote(shape.bin), ...argv.map(quote)].join(" ");
      let found = twinLines.get(text);
      if (found === undefined) {
        // As the segment's own answer is read ({@link ownAnswer}): the classifier, then the write scope.
        const plain = refineWriteScope(classifyCommandInThisReading(text, protectedPaths, twinContext), resolveWriteRoots(knownGateRoot), knownGateRoot, memo.writeTarget).result;
        found = plain.ok ? plain.segments.map((each) => each.class).filter((cls) => !cls.startsWith("read.") && cls !== "files.write.workspace" && cls !== GATE_SELF_CLASS) : null;
        twinLines.set(text, found);
      }
      const how = `from ${stand}${from === stand ? "" : ` (${physical ? "its real path" : "as spelled"} ${from})`} it is \`${text.slice(0, 160)}\``;
      for (const cls of found ?? []) {
        if (!scoped && scopeClass(cls)) continue;
        if (!out.some((known) => known.cls === cls)) out.push({ cls, rule: WRITE_OUTSIDE_TWIN_RULE, path: changed, why: how });
      }
    }
    return out;
  };

  for (const [index, shape] of shapes.entries()) {
    const bin = shape.bin === null ? null : basename(shape.bin);
    enterSegment(index);
    if (bin === "cd" || bin === "pushd" || bin === "popd" || bin === "chdir") {
      // A cd {@link cdLanding} cannot land is one the `here` list cannot
      // trust either: a relative write after it is guarded as unreadable
      // (`cd {,.claude}` lost both the landing and this answer).
      if (followCd(shape, index, bin) === null) cwdUnknown = true;
      const target = bin === "popd" ? ({ kind: "unknown" } as const) : cdTarget(bin === "chdir" ? "cd" : bin, shape.args, shape.assignments);
      if (target.kind === "unknown") {
        cwdUnknown = true;
        continue;
      }
      const word = target.kind === "home" ? "~" : target.word;
      // zsh hands cd every word a brace makes, the empty one included
      // (`cd {,.claude}` is `cd '' .claude`, `cd {a,b}` is `cd a b`), and reads
      // two operands as its substitution in the current path: a landing not
      // read, as {@link cdTarget} reads two operands written out. bash's
      // landing is still followed above; this only adds the unknown.
      const words = target.kind === "dir" ? braceExpansions(word) : [word];
      if (words === null || words.length > 1) cwdUnknown = true;
      const resolved = resolveWriteWord(word, index, line);
      let spelled = "unreadable" in resolved ? null : spellingsOf(resolved);
      // A pattern is read from the disk, as a write target's is (point 6):
      // every directory it matches, and the word as written.
      if (spelled !== null && spelled.some((each) => /[*?[]/u.test(each))) {
        const placed: string[] = [];
        for (const each of spelled) {
          if (!/[*?[]/u.test(each)) {
            placed.push(each);
            continue;
          }
          const expanded = volatilePattern(each) === null ? expandOnDisk("/", each, { deadline: Date.now() + GLOB_TIME_LIMIT_MS, list: memo.disk.list }) : null;
          if (expanded === null || "giveUp" in expanded) {
            spelled = null;
            break;
          }
          const matched = expanded.paths.filter((path) => path.from !== "parent");
          // Several folders matched are several words: zsh's two-word form, as
          // a brace's (the word as written is kept beside them as `literal`).
          if (matched.filter((path) => path.from === "match").length > 1) cwdUnknown = true;
          for (const path of matched) placed.push(path.path);
        }
        if (spelled !== null) spelled = placed;
      }
      if (spelled === null) {
        cwdUnknown = true;
        continue;
      }
      const next = new Set(here);
      for (const each of spelled) {
        if (each.length > MAX_LANDING_BYTES || volatileOf(each) !== null) {
          cwdUnknown = true;
          break;
        }
        const landing = landingPathsOnce(each);
        if (landing.unknown) cwdUnknown = true;
        next.add(resolvePathSegments(each));
        for (const path of landing.paths) next.add(path);
      }
      here = [...next];
      if (here.length > 64) cwdUnknown = true;
      continue;
    }

    const unit = units[index] as Unit;
    const host = unit.host.text;
    // S1: every unit but a cd may change the disk, or the shell's state, for a later cd. No exceptions.
    earlierMayChange = true;
    if (unit.unreadable !== null) {
      // Nothing this unit writes can be read: guarded, and nothing after it
      // can trust the disk either.
      findings.push({ unit: index, text: host, cls: DECISION_B_UNREADABLE_CLASS, rule: WRITE_UNREADABLE_RULE, path: shape.text.slice(0, 80), note: `${WRITE_UNREADABLE_RULE}: ${unit.unreadable}, so \`${host}\` is also ${DECISION_B_UNREADABLE_CLASS}` });
      changedUnknown ??= `${unit.unreadable}, so no later landing on the disk is trusted`;
      continue;
    }
    const segment = ownAnswer(shape);
    const targets = targetsOf(shape, segment);
    const { writes, metadata, intoDirs, trees, unreadable, changes } = targets;
    // Both verdicts are kept (self-review of dbb980b7): a guarded landing does
    // not hide an out-of-scope one on the same segment, so a policy that sets
    // `files.write.out_of_scope` stricter than manual still decides. Judging
    // stops early only once nothing more can be added.
    let guarded: (WriteLanding & { kind: "guarded" }) | undefined =
      unreadable === null ? undefined : { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: shape.text.slice(0, 80), why: unreadable };
    let out: (WriteLanding & { kind: "out"; why?: string }) | undefined;
    const take = (judged: WriteLanding): void => {
      if (judged.kind === "guarded") guarded ??= judged;
      else if (judged.kind === "out") out ??= judged;
    };
    const settled = (): boolean => guarded !== undefined && (out !== undefined || !scope.optedIn);
    for (const word of writes) {
      if (settled()) break;
      take(judgeWord(word, index));
    }
    // A plain chmod's operand in a relaxed shape keeps main's class; every
    // other one is judged as any write is.
    for (const word of metadata) {
      if (settled()) break;
      if (!metadataRelaxed(word, index)) take(judgeWord(word, index));
    }
    for (const word of trees) {
      if (settled()) break;
      take(judgeWord(word, index, true));
    }
    // Rule A: a segment main does not class as a workspace write or a read
    // (`network.call`, `deps.*`, `vcs.*`, `exec.*` ...) is not parsed. Every
    // word but the program's name, each `--opt=value`'s value and each tail
    // of a short cluster (`-oDIR` gives `DIR`), is judged as a tree root
    // against the list only: on it, inside it, or above a listed place.
    // A delete (`rm`, `find -delete` ...) stays out, as point 7 rules. Only a
    // guarded verdict counts here (the words are not known targets).
    const deletes = LANDING_DELETE_EVERY.has(bin ?? "") || (segment !== null && (segment.rule.startsWith("rm-") || segment.rule === "find-delete"));
    if (guarded === undefined && !deletes && (segment === null || (!segment.class.startsWith("read.") && segment.class !== WORKSPACE_WRITE))) {
      // The list test first, for every word. A program known to write trees
      // then takes the whole tree test as an EXTRA (a checkout on the disk
      // included), and fails closed there: an unreadable word of a tree
      // copier (`rsync -a src/ "$DEST"`) is guarded too. So tree mode never
      // yields less than list mode for the same word. For any other program an
      // unreadable word names no write this hook knows of (see the hand-back).
      const treeProgram = TREE_PROGRAMS.has(bin ?? "");
      for (const word of listWords(shape)) {
        const listed = judgeWord(word, index, "listed");
        if (listed.kind === "guarded" && (listed.rule === WRITE_GUARDED_RULE || treeProgram)) {
          guarded = listed;
          break;
        }
        if (!treeProgram) continue;
        const asTree = judgeWord(word, index, true);
        if (asTree.kind === "guarded") {
          guarded = asTree;
          break;
        }
      }
    }
    // #729's name rule: a sed or git-output segment's words that name a place
    // on the guarded list (`sed -i '' 'w ~/.ssh/authorized_keys' f`, `w
    // .git/hooks/x`, `cd .git && sed -i '' 'w config' f`) are judged where they
    // land, as written and from where the line's cds leave the shell. Only a
    // landing on the list counts: the words are not known targets.
    if (guarded === undefined && (bin === "sed" || bin === "git")) {
      const names = guardedNameCandidates(bin, shape.args, guardNames, protectedPaths);
      if (names.over) {
        guarded = { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: shape.text.slice(0, 80), why: "it names more guarded places than this hook reads" };
      }
      // A relative piece lands where the shell stands only if its word may
      // name a file ({@link guardedNameFilePaths}: `cd $D && sed -n 10,20p f`
      // names none); an absolute or `~` one is read from any word.
      const fileNames = new Set(guardedNameFilePaths(bin, shape.args, guardNames, protectedPaths));
      for (const word of names.paths) {
        if (guarded !== undefined) break;
        if (!/^[/~$]/u.test(word) && !fileNames.has(word)) continue;
        const named = judgeWord(word, index);
        if (named.kind === "guarded" && named.rule === WRITE_GUARDED_RULE) guarded = named;
      }
    }
    // A tree at the destination itself: contents copied there, or a
    // destination that is not an existing directory (it becomes the tree).
    for (const { dir, tree, contents } of intoDirs) {
      if (settled()) break;
      if (!tree || !(contents || !existingDirectory(dir, index))) continue;
      take(judgeWord(dir, index, true));
    }
    // A copy or move INTO a directory writes `<dir>/<source name>` too. A
    // source's names do not depend on the directory: read once per segment.
    // Each `-t` after the first is a further directory every source is judged
    // in, so those landings are directories times names: past
    // INTO_EXTRA_LANDINGS_CAP of them the rest are not judged and the segment
    // is guarded as unreadable (a cost bound: GNU cp, mv and ln refuse a
    // second `-t`, and a line of many of them reached the hook's deadline).
    // Under a write_scope it is out of scope as well: a landing not judged may
    // be outside every root, and a policy that sets `files.write.out_of_scope`
    // stricter than guarded still decides.
    const namesOf = new Map<string, Array<string | null>>();
    let extraLandings = 0;
    into: for (const [dirAt, { dir, sources, tree }] of intoDirs.entries()) {
      for (const source of sources) {
        if (settled()) continue;
        let names = namesOf.get(source);
        if (names === undefined) {
          names = intoNames(source, index);
          namesOf.set(source, names);
        }
        for (const name of names) {
          if (name === null) {
            guarded ??= { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: source, why: `${source}'s name cannot be read, so where it lands in ${dir} cannot be tested against the guarded list` };
            continue;
          }
          if (name.length === 0 || name === "." || name === "..") continue;
          if (dirAt > 0) {
            extraLandings += 1;
            if (extraLandings > INTO_EXTRA_LANDINGS_CAP) {
              const why = `\`${host.slice(0, 80)}\` names ${String(intoDirs.length)} target directories, each with every source, more landings than this hook judges`;
              guarded ??= { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: dir, why };
              if (scope.optedIn) out ??= { kind: "out", path: dir, why: `${why}, so whether each lands within a write root (${scope.roots.join(", ")}) is not known` };
              break into;
            }
          }
          take(judgeWord(`${dir.replace(/\/+$/u, "")}/${name}`, index, tree));
        }
      }
    }
    // A delete, or a move's source, named relative after a cd this hook cannot
    // follow (`cd - && rm -f env`) removes a name whose folder is not known, so
    // guarded as a relative write there is. Point 7 keeps a delete off the list
    // where the folder is known; a word this pass cannot read at all keeps the
    // answer it had (parity ruling).
    if (guarded === undefined && cwdUnknown) {
      for (const change of changes) {
        if (change.kind !== "remove" && change.kind !== "move") continue;
        const resolved = resolveWriteWord(change.word, index, line);
        if ("unreadable" in resolved || spellingsOf(resolved) !== null) continue;
        guarded = { kind: "guarded", rule: WRITE_UNREADABLE_RULE, path: change.word, why: `${change.word} is relative, after a cd this hook cannot follow, so where it is removed from cannot be read` };
        break;
      }
    }
    // S2: a move or a delete of a named hook script, or of a folder above
    // one, removes the hook's code or puts other code there. Only this rule
    // reads a delete (point 7 keeps deletes off the list); a word it cannot
    // read adds nothing here.
    if (guarded === undefined) {
      for (const change of changes) {
        if (change.kind !== "move" && change.kind !== "remove") continue;
        const found = hookScriptMovedOrRemoved(change.word, index);
        if (found !== null) {
          guarded = found;
          break;
        }
      }
    }
    if (guarded !== undefined) {
      // Every write, whatever class main gave it: the guarded minimum is the
      // one no policy setting may lift (point 5).
      const cls = guarded.rule === WRITE_UNREADABLE_RULE ? DECISION_B_UNREADABLE_CLASS : WRITE_GUARDED_CLASS;
      findings.push({ unit: index, text: host, cls, rule: guarded.rule, path: guarded.path, note: `${guarded.rule}: ${guarded.why}, so \`${host}\` is also ${cls}` });
    }
    if (out !== undefined && scope.optedIn && !(segment?.class.startsWith("files.delete.") ?? false)) {
      // A row main already tightens to `files.delete.*` stays exactly as main
      // has it (decision A is not built).
      const where = out.why ?? `\`${host}\` lands at ${out.path}, outside every write root (${scope.roots.join(", ")})`;
      findings.push({ unit: index, text: host, cls: WRITE_OUT_OF_SCOPE_CLASS, rule: WRITE_OUT_OF_SCOPE_RULE, path: out.path, note: `${WRITE_OUT_OF_SCOPE_RULE}: ${where}, so it is also ${WRITE_OUT_OF_SCOPE_CLASS}` });
    }

    for (const found of resolvedWordClasses(shape, index)) {
      // A class the command already carries changes no answer: no second entry.
      if (result.classes.includes(found.cls)) continue;
      findings.push({
        unit: index,
        text: host,
        cls: found.cls,
        rule: found.rule,
        path: found.path,
        note: `${found.rule}: a word of \`${host}\` resolves to ${found.path}, which is ${found.cls} as a plain spelling, so the segment is also ${found.cls}`,
      });
    }

    // cd-guarded-write: the words this pass reads as written, where a followed cd lands them.
    const candidates = new Set<string>([...writes, ...metadata, ...trees, ...intoDirs.map((each) => each.dir), ...changes.map((each) => each.word)]);
    for (const found of movedWordClasses(shape, index, candidates)) {
      if (result.classes.includes(found.cls)) continue;
      findings.push({
        unit: index,
        text: host,
        cls: found.cls,
        rule: found.rule,
        path: found.path,
        note: `${found.rule}: after a cd this hook follows, a word of \`${host}\` lands at ${found.path}, which is ${found.cls} as a plain spelling, so the segment is also ${found.cls}`,
      });
    }

    // The gate root or a folder above it, and the absolute twin from outside the gate.
    for (const found of [...gateAncestorClasses(shape, index, segment, changes, intoDirs), ...outsideTwinClasses(shape, index)]) {
      if (result.classes.includes(found.cls) || findings.some((each) => each.unit === index && each.cls === found.cls)) continue;
      findings.push({ unit: index, text: host, cls: found.cls, rule: found.rule, path: found.path, note: `${found.rule}: ${found.why ?? found.path}, so \`${host}\` is also ${found.cls}` });
    }

    for (const found of patternWordClasses(shape, index, segment)) {
      if (result.classes.includes(found.cls)) continue;
      findings.push({
        unit: index,
        text: host,
        cls: found.cls,
        rule: found.rule,
        path: found.path,
        note: `${found.rule}: ${found.why ?? found.path}, so \`${host}\` is also ${found.cls}`,
      });
    }

    for (const { cls, path } of storeClassesOf(shape, index, segment, targets)) {
      if (result.classes.includes(cls)) continue;
      findings.push({ unit: index, text: host, cls, rule: AGENT_STORE_RULE, path, note: `${AGENT_STORE_RULE}: \`${host}\` reaches ${path}, which the agent's own ${cls} tool writes, so it is also ${cls}` });
    }

    // What this segment changes is in place before the next one runs.
    for (const change of changes) {
      // Every change counts for a tree landing; only SNAPSHOT_CHANGERS' kinds
      // for any other.
      const counted = SNAPSHOT_CHANGERS[change.kind];
      const unknown = (why: string): void => {
        treeChangedUnknown ??= why;
        if (counted) changedUnknown ??= why;
      };
      const resolved = resolveWriteWord(change.word, index, line);
      if ("unreadable" in resolved) {
        unknown(`an earlier segment (\`${shape.text}\`) changes ${change.word}, which cannot be read, so no later landing on the disk is trusted`);
        continue;
      }
      const spelled = spellingsOf({ spellings: resolved.spellings.map(staticPrefix) });
      if (spelled === null) {
        unknown(`an earlier segment (\`${shape.text}\`) changes ${change.word} after a cd this hook cannot follow, so no later landing on the disk is trusted`);
        continue;
      }
      for (const each of spelled) {
        if (each.length > MAX_LANDING_BYTES) {
          unknown(`an earlier segment (\`${shape.text}\`) changes a path longer than any the kernel opens, so no later landing on the disk is trusted`);
          continue;
        }
        for (const path of [resolvePathSegments(each), ...landingPathsOnce(each).paths]) {
          const key = foldedKey(path);
          const at = change.kind === "move" || change.kind === "link" || change.kind === "remove";
          if (key !== "/" && !(treeChanged.get(key)?.at ?? false)) treeChanged.set(key, { raw: path, at });
          if (counted) noteChanged(path);
        }
      }
    }
  }

  if (findings.length === 0) return { result, notes: [] };

  const notes: string[] = [];
  const appended: ClassifiedSegment[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    // One entry per class per line-level segment, keyed by position.
    const key = `${String((units[finding.unit] as Unit).hostIndex)}\0${finding.cls}`;
    if (seen.has(key)) continue;
    seen.add(key);
    appended.push({ text: finding.text, class: finding.cls, rule: finding.rule, path: finding.path });
    notes.push(finding.note);
  }
  const all = [...result.segments, ...appended];
  const classes: string[] = [];
  for (const segment of all) if (!classes.includes(segment.class)) classes.push(segment.class);
  return { result: { ok: true, segments: all, classes }, notes };
}

/** The most name-and-directory pairs of one line the link pass looks at ({@link refineNameLinks}); past it, the line is guarded. */
const NAME_LINK_PIECES = 256;

/** The most links of one chain the link pass reads ({@link refineNameLinks}); past it, guarded. */
const NAME_LINK_HOPS = 8;

/**
 * #729's link close: a name in a sed or git-output segment's name-rule words
 * through which the kernel reaches another file than its spelling names takes
 * that file's protected class (`ln -s APPROVAL.md lnk; sed -n 'w lnk' f`).
 * - The names: each piece of the words ({@link guardedNameCandidates}: split
 *   at blanks and semicolons) and, without a parse, the text after every `w`
 *   or `W` in it ({@link pieceNames}: `wx`, `s/a/b/gwx`, `1!wx`); past
 *   {@link PIECE_NAME_LETTERS} letters in one piece, the line is guarded.
 * - A name that exists: its real path where that differs from its spelling
 *   (the name, or a folder in it, is a link). A name that is itself a link:
 *   also each hop of its chain, read with `readlink` and joined to the hop's
 *   folder by that folder's real path, whether or not it exists (a dangling
 *   link to `.claude/settings.local.json`): a hop that does not exist is
 *   judged as spelled and from its folder's real path, and a hop whose folder
 *   cannot be resolved, a link that cannot be read, or a chain longer than
 *   {@link NAME_LINK_HOPS} makes the line guarded too. A `..` that passes
 *   a linked folder is walked by the real path alone; where that does not
 *   resolve, the line is guarded.
 * - A name that does not exist: the folder it would be made in, by its real
 *   path.
 * - From each directory the shell may stand in (the hook's, then each
 *   literal `cd`'s). Past a `cd` the pass cannot follow, a segment with any
 *   relative name is guarded (unchecked is never the answer).
 * Every name is judged to the caps: a guarded ask does not stop the pass, so
 * a stricter class later on the line is found, and every class is listed.
 * Symbolic links only: a hard link has no spelling of its own to read. A
 * name holding an expansion or a pattern is not read (N6). At most
 * {@link NAME_LINK_PIECES} name-directory pairs a line: past it the line is
 * also `files.write.guarded`, never the lighter answer. It only adds.
 */
export function refineNameLinks(
  result: CommandClassification,
  command: string,
  cwds: readonly string[],
  protectedPaths: readonly ProtectedPathEntry[] = [],
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  const top = commandSegmentShapes(command);
  if (top === null) return { result, notes: [] };
  const shapes: CommandSegmentShape[] = [];
  const visit = (shape: CommandSegmentShape, depth: number): void => {
    if (depth <= 4) {
      for (const text of [...shape.substitutions, ...(shape.script === null ? [] : [shape.script])]) {
        for (const inner of commandSegmentShapes(text) ?? []) visit(inner, depth + 1);
      }
    }
    shapes.push(shape);
  };
  for (const shape of top) visit(shape, 0);
  const home = process.env["HOME"] ?? null;
  const realOf = (path: string): string | null => {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  };
  const lstatOf = (path: string): { isSymbolicLink(): boolean } | null => {
    try {
      return lstatSync(path) ?? null;
    } catch {
      return null;
    }
  };
  const found: ClassifiedSegment[] = [];
  const notes: string[] = [];
  const guardedWhy: string[] = [];
  const take = (shape: CommandSegmentShape, name: string, reached: string): void => {
    // A landing inside a git directory takes main's class for that spelling (`.git/config` written directly).
    const git = reached.split("/").some((part) => foldNameLower(part) === ".git") ? ["vcs.history.rewrite"] : [];
    for (const cls of [...protectedPathClasses(reached, protectedPaths), ...git]) {
      // A class the line already carries (the git-dir pass's `.git` write, say) is not added twice.
      if (result.classes.includes(cls) || found.some((each) => each.class === cls)) continue;
      found.push({ text: shape.text, class: cls, rule: WRITE_RESOLVED_RULE, path: name });
      notes.push(`${WRITE_RESOLVED_RULE}: \`${name}\` in \`${shape.text.slice(0, 80)}\` reaches ${reached}, which is ${cls}`);
    }
  };
  /**
   * `text` placed from the folder `base` as the kernel walks it. Without a
   * `..` part the text's own normal form. With one, where a folder before the
   * `..` is reached through a link (the kernel's parent then differs from the
   * text's), only the real path counts: the real path of the folder the name
   * is made in, and `null` (the guarded ask) where that does not resolve.
   */
  let diverged = false;
  const place = (base: string, text: string): string | null => {
    diverged = false;
    const parts = text.split("/");
    if (!parts.includes("..")) return resolvePathSegments(base, text);
    let walked = text.startsWith("/") ? "" : base;
    let diverges = false;
    for (const part of parts) {
      if (part === "..") {
        const prefix = walked.length === 0 ? "/" : walked;
        const real = realOf(prefix);
        if (real !== null && real !== resolvePathSegments(prefix)) diverges = true;
      }
      if (part.length > 0) walked = `${walked}/${part}`;
    }
    if (!diverges) return resolvePathSegments(base, text);
    diverged = true;
    // The kernel's walk, one part at a time from a real folder (`realpath`
    // would cancel each `..` by text first): a `..` is the real parent, a
    // folder on the way must exist (a link in it followed), the last part
    // may not exist yet.
    const kept = parts.filter((part) => part.length > 0 && part !== ".");
    let at = text.startsWith("/") ? "/" : realOf(base);
    for (const [index, part] of kept.entries()) {
      if (at === null) return null;
      if (part === "..") {
        at = dirname(at);
        continue;
      }
      const next = join(at, part);
      const real = realOf(next);
      if (real === null) return index === kept.length - 1 ? next : null;
      at = real;
    }
    return at;
  };
  /** Each hop of a link chain from `start` (a link), judged; false where the chain cannot be read soundly. */
  const chain = (shape: CommandSegmentShape, name: string, start: string): void => {
    let at = start;
    for (let hop = 0; ; hop += 1) {
      if (hop >= NAME_LINK_HOPS) {
        guardedWhy.push(`\`${name}\` is a chain of more than ${String(NAME_LINK_HOPS)} links`);
        return;
      }
      let target: string;
      try {
        target = readlinkSync(at);
      } catch {
        guardedWhy.push(`the link \`${name}\` could not be read`);
        return;
      }
      const folder = realOf(dirname(at));
      if (folder === null) {
        guardedWhy.push(`the folder of the link \`${at}\` could not be resolved`);
        return;
      }
      const placed = place(folder, target);
      if (placed === null) {
        guardedWhy.push(`the link \`${name}\` reaches \`${target}\`, whose \`..\` passes a link and does not resolve`);
        return;
      }
      at = placed;
      take(shape, name, at);
      const stat = lstatOf(at);
      if (stat === null) {
        // A hop that does not exist: as spelled (judged above) and from its folder's real path.
        const parent = realOf(dirname(at));
        if (parent === null) guardedWhy.push(`\`${name}\` reaches ${at}, whose folder cannot be resolved`);
        else take(shape, name, join(parent, basename(at)));
        return;
      }
      if (!stat.isSymbolicLink()) return;
    }
  };
  let dirs: string[] | null = [...new Set(cwds.filter((each) => isAbsolute(each)))];
  // Only a line that holds a guarded name asks for a relative name past a cd
  // this pass cannot follow (elsewhere main's answer stands).
  const carriesName = lineCarriesGuardedName(command, protectedPaths);
  let pairs = 0;
  let capped = false;
  for (const shape of shapes) {
    if (capped) break;
    const bin = shape.bin === null ? null : basename(shape.bin);
    if (bin === null) continue;
    if (bin === "cd" || bin === "pushd" || bin === "chdir") {
      const target = shape.args.length === 1 ? (shape.args[0] as string) : null;
      if (dirs === null || target === null || /[$`*?[{\\]/u.test(target) || target.startsWith("-") || target.includes(SUBSTITUTION_SENTINEL)) {
        dirs = null;
        continue;
      }
      const spelled = target === "~" || target.startsWith("~/") ? (home === null ? null : join(home, target.slice(1))) : target;
      if (spelled === null || spelled.startsWith("~")) {
        dirs = null;
        continue;
      }
      // The cd may fail (`;` goes on): every directory before it stays.
      const from: readonly string[] = dirs;
      const moved: string[] = [...new Set([...from, ...from.map((dir) => resolvePathSegments(dir, spelled))])];
      dirs = moved.length > 16 ? null : moved;
      continue;
    }
    if (bin !== "sed" && bin !== "git") continue;
    const names = new Set<string>();
    for (const piece of guardedNameFilePieces(bin, shape.args)) {
      if (/[$`*?[]/u.test(piece) || piece.includes(SUBSTITUTION_SENTINEL)) continue;
      const each = pieceNames(piece);
      if (each.over) guardedWhy.push(`\`${piece.slice(0, 80)}\` holds more than ${String(PIECE_NAME_LETTERS)} letters a file name may follow`);
      for (const name of each.names) names.add(name);
    }
    for (const name of names) {
      if (capped) break;
      const spelled = name === "~" || name.startsWith("~/") ? (home === null ? null : join(home, name.slice(1))) : name;
      if (spelled === null || spelled.startsWith("~")) continue;
      // An absolute or `~` name does not depend on where the shell stands: read
      // once, wherever that is. A relative one past a cd this pass cannot
      // follow is guarded (never unchecked).
      const absolute = isAbsolute(spelled);
      if (!absolute && dirs === null) {
        if (carriesName && /[^-]/u.test(name)) guardedWhy.push(`\`${name}\` in \`${shape.text.slice(0, 80)}\` is relative, after a cd this hook cannot follow`);
        continue;
      }
      for (const dir of absolute ? ["/"] : (dirs ?? [])) {
        pairs += 1;
        if (pairs > NAME_LINK_PIECES) {
          guardedWhy.push(`\`${command.slice(0, 80)}\` names more than ${String(NAME_LINK_PIECES)} words this hook would look up as links`);
          capped = true;
          break;
        }
        const realDir = realOf(dir) ?? dir;
        const lexical = place(realDir, spelled);
        if (lexical === null) {
          guardedWhy.push(`\`${name}\` holds a \`..\` that passes a link and does not resolve`);
          continue;
        }
        // Walked by the real path (a `..` after a linked folder), or the folder
        // the line stands in is itself reached through a link (`cd cl` with
        // `cl -> .claude`: the text lands in `cl/`, the kernel in `.claude/`):
        // the real landing is judged, whatever it is.
        if (diverged || lexical !== resolvePathSegments(dir, spelled)) take(shape, name, lexical);
        const stat = lstatOf(lexical);
        if (stat === null) {
          const parent = realOf(dirname(lexical));
          if (parent !== null && (diverged || parent !== dirname(lexical))) take(shape, name, join(parent, basename(lexical)));
          continue;
        }
        const real = realOf(lexical);
        if (real !== null && real !== lexical) take(shape, name, real);
        if (stat.isSymbolicLink()) chain(shape, name, lexical);
      }
    }
  }
  if (guardedWhy.length > 0) {
    found.push({ text: command, class: WRITE_GUARDED_CLASS, rule: WRITE_UNREADABLE_RULE });
    notes.push(`${WRITE_UNREADABLE_RULE}: ${guardedWhy[0] as string}, so the line is also ${WRITE_GUARDED_CLASS}`);
  }
  if (found.length === 0) return { result, notes: [] };
  const all = [...result.segments, ...found];
  const classes: string[] = [];
  for (const segment of all) if (!classes.includes(segment.class)) classes.push(segment.class);
  return { result: { ok: true, segments: all, classes }, notes };
}

/** The longest spelling this pass lands on the disk; longer is guarded (cost bound). */
const MAX_LANDING_BYTES = 4096;

/**
 * A word of a plain cd: letters, digits and `_ . , / + @ : -`, not opening with
 * `-` or `+`; or `~`, `~/…`; or one of the flags `-L`, `-P`, `--`. Read on the
 * word after quote removal, beside the lexer's own flags for an unquoted
 * variable, substitution, brace or glob ({@link ArgExpansion}: `splits`,
 * `expands`), which a quoted `$`, a backtick or `~+` does not raise.
 */
const PLAIN_CD_WORD = /^(?:-L|-P|--|~|~\/[A-Za-z0-9_.,/+@:-]*|[A-Za-z0-9_.,/@:][A-Za-z0-9_.,/+@:-]*)$/u;

/**
 * The most `<dir>/<source name>` landings one copy, move or link segment is
 * judged at in its target directories after the first (each further `-t`); past
 * it the segment is guarded as unreadable (a cost bound: those landings are
 * directories times sources, so they grow as the square of the line).
 */
const INTO_EXTRA_LANDINGS_CAP = 1024;

/** Milliseconds one glob expansion may take before the write is guarded (point 6). */
const GLOB_TIME_LIMIT_MS = 250;

/** The most words of one segment, each with several spellings, re-read one spelling at a time (a cost bound). */
const RESOLVED_ARGV_LINES = 16;

/** The most patterns of one segment listed on the disk (a cost bound: each is a directory read). */
const PATTERN_LISTINGS = 64;

/**
 * The most names a segment's patterns may match and still be read with them
 * written out (a cost bound on the line re-read: about 40 microseconds a
 * name, so a third of a second at the bound).
 */
const PATTERN_MATCH_NAMES = 8192;

/** The longest those names may be together, in bytes (the same bound, for long names). */
const PATTERN_LINE_BYTES = 1_048_576;

/**
 * How many of a redirect target's matches must end in a plain name before
 * they are judged as a line of their own (the pattern pass's
 * `redirectMatchClasses`): below it the whole line is judged as before.
 */
const PLAIN_BATCH_NAMES = 16;

/**
 * Does `name`'s last component read as a plain lower-case file name (no dot
 * first, no upper case, no character a guard or the shell reads)? Only
 * chooses which matches are judged together; it decides no class.
 */
function plainTail(name: string): boolean {
  return /^[a-z0-9_-][a-z0-9._-]*$/u.test(name.slice(name.lastIndexOf("/") + 1));
}

// ===========================================================================
// Skill scripts, the disk half (APRV-502)
// ===========================================================================

/**
 * The rules whose segments this pass judges: an interpreter running
 * `skills/<skill>/scripts/<file>`, which the pure classifier answers
 * `exec.local` from the TEXT alone.
 */
const SKILL_SCRIPT_RULES: readonly string[] = [SKILL_SCRIPT_RULE, NODE_SKILL_SCRIPT_RULE];

/** What the disk says about one skill script, read from one directory. */
type SkillScriptJudgement =
  /** The real file sits under the real directory it was spelled in. */
  | { kind: "inside" }
  /** The disk could not be read, or the file is not there: the text stands. */
  | { kind: "unseen"; why: string }
  /**
   * The real file is somewhere else (a credential or protected path, outside
   * the real root, or under a symlinked component of the root), or the disk
   * answered in a way this pass cannot vouch for.
   */
  | { kind: "refused"; detail: string };

/** The `code` of a filesystem error, or `null`. */
function fsErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : null;
}

/**
 * Judge one skill script from one working directory (APRV-502).
 *
 * `script` is the path the classifier bound, `skills/<skill>/scripts/<file>`
 * or an absolute `.hermes` spelling of it, so its parent is the spelled root
 * `<base>/skills/<skill>/scripts` and nothing needs re-parsing. `<base>` is
 * the directory the shape was spelled from: the working directory for the
 * relative shape, the `.hermes` or `.hermes/profiles/<p>` directory for the
 * absolute one. Both shapes put exactly three segments between base and root.
 *
 * ## Why an unreadable or absent script lets the text answer stand
 *
 * This pass can only tighten, like {@link resolvedPathClasses}, and where the
 * disk cannot be read it has nothing to tighten WITH. That case is not
 * hypothetical; it is the production shape. Under co-location the daemon that
 * answers `approval hook hermes` runs as the `approvald` user and the resident's
 * Hermes home (`/home/hermes/.hermes`) is mode 0700 owned by `hermes`, so
 * `realpath` of the script fails with EACCES on every live box (checked
 * read-only on one 2026-10-07). Refusing there would deny every skill script
 * fleet-wide, which is the outage APRV-502 exists to end, so the answer is the
 * text's and a note says the disk pass could not look. `resolvedPathClasses`
 * has exactly the same property for the same reason. An absent file
 * (ENOENT, ENOTDIR) is treated the same way: there is nothing on disk to run,
 * and the interpreter will fail on its own. What the text already guarantees
 * in both cases is the shape: no `..`, no variable, no glob, and every
 * protected and credential tier ahead of the rule.
 *
 * ## Where the disk CAN be read, everything off the plain shape refuses
 *
 * - A real path landing on a credential or protected path refuses, naming the
 *   landing. It does not take the landing's class: for `bun` and `python3` the
 *   direct spelling of a protected path is refused by the classifier (the
 *   protected scan runs only after a table row matches), so taking the class
 *   would answer a symlinked spelling MORE loosely than the direct one under a
 *   policy where that class is looser than a refusal (the A502 refutation's
 *   S2: `cron.manage` autonomous in the village template).
 * - No component of `skills/<skill>/scripts` may be a symlink: the real root
 *   must equal `realpath(base)/skills/<skill>/scripts`. A symlinked base or
 *   working directory is fine, because both sides are resolved.
 * - The real path of the script must sit strictly under that real root, so a
 *   file symlink out of `skills/<skill>/scripts/` refuses. A dangling symlink
 *   is judged by where it points, resolved through the deepest existing
 *   ancestor of its target, so a link whose target does not exist YET cannot
 *   be placed now and filled later.
 */
function judgeSkillScript(
  script: string,
  cwd: string,
  protectedPaths: readonly ProtectedPathEntry[],
): SkillScriptJudgement {
  const spelled = resolvePathSegments(cwd, script);
  const root = dirname(spelled);
  let real: string;
  try {
    real = realpathSync(spelled);
  } catch (error) {
    const code = fsErrorCode(error);
    if (code === "EACCES" || code === "EPERM") {
      return { kind: "unseen", why: `${spelled} cannot be read by this process (${code})` };
    }
    if (code === "ELOOP") {
      return { kind: "refused", detail: `${spelled} is a symlink loop (ELOOP)` };
    }
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return { kind: "refused", detail: `${spelled} could not be resolved (${code ?? "unknown error"})` };
    }
    // Absent, or a dangling symlink. Only the second has anything to judge.
    let target: string | null = null;
    try {
      if (lstatSync(spelled).isSymbolicLink()) target = readlinkSync(spelled);
    } catch (inner) {
      const innerCode = fsErrorCode(inner);
      if (innerCode === "EACCES" || innerCode === "EPERM") {
        return { kind: "unseen", why: `${spelled} cannot be read by this process (${innerCode})` };
      }
      target = null;
    }
    if (target === null) {
      return { kind: "unseen", why: `${spelled} does not exist (${code})` };
    }
    real = canonicalPath(resolvePathSegments(dirname(spelled), target));
  }

  if (isCredentialPath(real)) {
    return {
      kind: "refused",
      detail: `${script} resolves to ${real}, a credential path (account.credential)`,
    };
  }
  const protectedClass = protectedPathClass(real, protectedPaths);
  if (protectedClass !== null) {
    return {
      kind: "refused",
      detail: `${script} resolves to ${real}, a protected path (${protectedClass})`,
    };
  }

  // `<base>/skills/<skill>/scripts`: three segments up from the root is base.
  const skill = basename(dirname(root));
  const base = dirname(dirname(dirname(root)));
  let realRoot: string;
  let realBase: string;
  try {
    realRoot = realpathSync(root);
    realBase = realpathSync(base);
  } catch (error) {
    // The script resolved and a directory above it did not: two reads of one
    // disk disagreeing. Nothing here can vouch for that.
    return {
      kind: "refused",
      detail: `${root} could not be resolved (${fsErrorCode(error) ?? "unknown error"}) although the script inside it did`,
    };
  }
  const expectedRoot = join(realBase, "skills", skill, "scripts");
  if (realRoot !== expectedRoot) {
    return {
      kind: "refused",
      detail: `${root} resolves to ${realRoot}, not ${expectedRoot}: a component of skills/${skill}/scripts is a symlink`,
    };
  }
  if (!isBelow(real, realRoot)) {
    return {
      kind: "refused",
      detail: `${script} resolves to ${real}, outside the directory it was spelled in (${realRoot})`,
    };
  }
  return { kind: "inside" };
}

/**
 * The directories a segment of a command line may run in: the hook's `cwd`,
 * plus every directory an earlier literal `cd` or `pushd` could have moved to
 * (a `cd` may or may not have run, `||` and a failing `cd` included, so both
 * sides are kept, as {@link resolvedPathClasses} keeps them). `null` when an
 * earlier segment moves to a directory the text cannot name: `cd $X`, `cd ~`,
 * a bare `cd`, `cd -`, `popd`, or a `cd` carrying flags.
 */
function skillScriptCwds(
  segments: readonly ClassifiedSegment[],
  index: number,
  cwd: string,
): string[] | null {
  let cwds = [cwd];
  for (const earlier of segments.slice(0, index)) {
    const parsed = commandSegmentWords(earlier.text)?.[0];
    if (parsed === undefined) continue;
    const bin = basename(parsed.bin);
    if (bin === "popd") return null;
    if (bin !== "cd" && bin !== "pushd") continue;
    const target = parsed.args[0];
    if (parsed.args.length !== 1 || target === undefined || target.startsWith("-")) return null;
    if (/[$`*?[{~]/u.test(target)) return null;
    cwds = [...new Set([...cwds, ...cwds.map((from) => resolvePathSegments(from, target))])];
    if (cwds.length > 64) return null;
  }
  return cwds;
}

/**
 * Check every skill-script segment against the disk (APRV-502).
 *
 * IMPURE by design and by contract, like the other passes: it resolves paths.
 * It only ever TIGHTENS. A segment whose script resolves anywhere but a file
 * under the real `skills/<skill>/scripts/` directory it was spelled in (a
 * credential or protected landing, a path outside the real root, a symlinked
 * component of the root) turns the whole classification into an
 * `unclassified` failure naming the landing, which the hook denies as
 * `hook-unclassified`; and one the disk cannot show (unreadable, absent, or
 * after a `cd` the text cannot name) keeps the text's `exec.local` with a note
 * saying the pass could not look. See {@link judgeSkillScript} for why that
 * last case is deliberate, and why a protected landing refuses rather than
 * taking the landing's class.
 *
 * `cwd` is the directory the command runs in: the per-call Hermes `workdir`
 * when the harness states one (absolute only), the hook's own directory
 * elsewhere. It is used only to tighten, so a working directory the party under
 * oversight reported cannot loosen anything here (SPEC.md §11.1 invariant 4).
 * Nothing here reads `HERMES_HOME`: the daemon under `approval serve` does not
 * carry it.
 */
export function refineSkillScripts(
  result: CommandClassification,
  cwd: string,
  protectedPaths: readonly ProtectedPathEntry[],
): RefinedClassification {
  if (!result.ok) return { result, notes: [] };
  if (!result.segments.some((segment) => SKILL_SCRIPT_RULES.includes(segment.rule))) {
    return { result, notes: [] };
  }

  const notes: string[] = [];
  for (const [index, segment] of result.segments.entries()) {
    if (!SKILL_SCRIPT_RULES.includes(segment.rule) || segment.class !== "exec.local") continue;
    const script = segment.path;
    if (script === undefined) {
      // The classifier binds the script on every segment of these rules, so
      // a segment without one is two reads of the same bytes disagreeing.
      return {
        result: {
          ok: false,
          code: "unclassified",
          segment: segment.text,
          detail: `skill-script segment carries no script path, so it cannot be checked against the disk`,
        },
        notes,
      };
    }
    const cwds = skillScriptCwds(result.segments, index, cwd);
    if (cwds === null) {
      notes.push(
        `skill-script-unverified: an earlier cd moves to a directory the text cannot name, so ${script} was not checked against the disk and stays exec.local`,
      );
      continue;
    }
    for (const from of cwds) {
      const judged = judgeSkillScript(script, from, protectedPaths);
      if (judged.kind === "refused") {
        return {
          result: {
            ok: false,
            code: "unclassified",
            segment: segment.text,
            detail: `skill script escapes its directory: ${judged.detail}. A skill script must be a file under the real skills/<skill>/scripts/ directory it is spelled in, with no symlink in that directory's own path`,
          },
          notes,
        };
      }
      if (judged.kind === "unseen") {
        notes.push(
          `skill-script-unverified: ${judged.why}, so the disk pass could not look and ${script} stays exec.local`,
        );
      }
    }
  }
  return { result, notes };
}

/**
 * The classifier, its context, and all eight impure refinements, in the one
 * order every caller must use: git-directory writes (APRV-518), the push
 * repository (APRV-518), the history rewrite, scratch deletes, the read scope, the
 * write scope, skill scripts and credential reads.
 *
 * `hook classify` printing a different class from the one `hook claude-code`
 * decides would make the explainer a different program (APRV-108's note), and
 * that stays true now there are eight refinements in the chain.
 *
 * `readRoots` is the one argument whose ABSENCE is the loose answer rather than
 * the strict one (APRV-347), so it is passed explicitly at every call site: an
 * empty list means "do not scope reads", which is what every caller outside a
 * resolved gate scope wants and what this classifier did before the field
 * existed.
 *
 * The whole chain runs in both name readings (`name-fold.ts`), the classifier
 * and every disk pass with it, and the two answers are joined as
 * `classifyCommand` joins its own: the folded answer, plus each class the
 * as-spelled chain gives a segment that the folded answer lacks for that
 * segment text; a refusal in either refuses. The as-spelled chain is the chain
 * as it read names before they folded, so the classes this returns contain
 * the classes that chain returns, whatever the passes do with a folded name.
 */
export function classifyForHook(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  readRoots: readonly string[] = [],
  execCode = false,
  credentialCwds: readonly string[] = [],
  noRuleSegments = false,
  /** The write scope the loaded policy asks for ({@link classifyForHookOnce}). */
  writeScope: WriteScopeContext = WRITE_SCOPE_OFF,
  /**
   * GLOB-WRITE: the directories a write-target pattern globs in, listed BEFORE
   * classification ({@link listGlobWriteDirsFor}). `null` (every synchronous
   * caller) keeps the strict, over-approximated answer; with it a pattern is
   * matched against what is there. Every reading below is classified with the
   * same listings.
   */
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): RefinedClassification {
  // The shell removes each `\`+newline before it reads anything else, so every
  // reader below reads the text with them removed too (`a\<newline>(u)th.json`
  // is `a(u)th.json`), with that reading's refusal standing; and the text with
  // every `\`+newline removed, quoted or in a comment, where
  // {@link joinContinuations} keeps one (a refusal of that reading adds
  // nothing). The joined text is the answer's base, so its segments are the
  // ones bound and recorded, as the shell runs them; the other reading adds
  // only the classes it has that the answer lacks.
  //
  // The command is classified ONCE, on the text after the shell's continuations
  // are removed, never also as written (a word with a continuation was
  // classified twice, doubling a fan-out's cost). Only where a `\`+newline sits
  // in quotes or a comment, which the shell keeps, is the text with every one
  // removed read as well.
  const joined = joinContinuations(command);
  // Security review of ec416318: joinContinuations knows quotes and comments,
  // not a heredoc's body (where a quoted delimiter keeps every `\`+newline, so
  // `x\<newline>EOF` still ends it) nor a nested `$(…)` or backquote. Where
  // the text holds one of those, the text as written is read too, with its
  // refusal standing, as before the S1 fold; elsewhere it is not (the cost).
  const shellMayKeep = joined !== command && /<<|\$\(|`/u.test(command);
  const bases = [...new Set([joined, command.replaceAll("\\\n", ""), ...(shellMayKeep ? [command] : [])])];
  const outer = shellOptionsSet;
  shellOptionsSet = outer || bases.some(setsShellOption);
  // Every reading below lands its words on the disk again, so each landing is
  // kept for the length of this call.
  const outerMemo = diskMemo;
  diskMemo ??= newDiskMemo();
  // The write pass's landings and disk lookups (#695, the COST686 lines),
  // made once for this call: every reading below lands the same spellings,
  // and a landing's answer depends on neither the text's reading nor the
  // name reading ({@link WriteLandingMemo}).
  const landings = writeLandingMemo();
  try {
    const once = (text: string): RefinedClassification =>
      classifyForHookOnce(text, protectedPaths, cwd, readRoots, execCode, credentialCwds, noRuleSegments, writeScope, globListings, landings);
    let judged = once(joined);
    for (const base of bases) {
      if (base !== joined) judged = togetherIfNew(judged, once(base), base === command);
      // Other readings of the same text, the stricter together: zsh's numeric
      // glob where bash reads a redirect (a refusal of that reading stands),
      // and a group a word carries, which zsh globs with no option set
      // (`a(u)th.json` opens auth.json; security review of d0288514) and
      // bash's extglob or zsh's extended glob read under an option (a refusal
      // of that reading alone adds nothing, so `f() { …; }` keeps its
      // verdict). The two compose (`p<->/a(u)th.json`): the group reading is
      // taken of the numeric reading too.
      // The text as zsh reads it under `extendedglob` and `braceccl`, which the
      // user's zshrc may set; a reading that adds no class leaves the answer as
      // it was.
      const option = zshOptionCommandReading(base, isAbsolute(cwd) ? [cwd, ...credentialCwds.filter((each) => isAbsolute(each))] : null);
      if (option !== null) {
        judged = togetherIfNew(judged, once(option), false);
        const grouped = optionGroupReading(option);
        if (grouped !== null) judged = togetherIfNew(judged, once(grouped), false);
      }
      const zsh = zshNumericGlobReading(base);
      if (zsh !== null) judged = together(judged, once(zsh), true);
      for (const reading of new Set([optionGroupReading(base), zsh === null ? null : optionGroupReading(zsh)])) {
        if (reading === null) continue;
        judged = together(judged, once(reading), false);
      }
    }
    return judged;
  } finally {
    shellOptionsSet = outer;
    diskMemo = outerMemo;
  }
}

/**
 * What the disk answered during one {@link classifyForHook} call, by the
 * path asked: the same word in the base text, the zsh option reading, the group
 * readings and both name readings, or repeated n times in one command, costs
 * one landing, not one per reading per word. Only answers the disk alone gives
 * are kept, never one a name reading or a shell option changes; nothing writes
 * to the disk while a command is judged, before it runs. `null` outside a call:
 * every caller then asks the disk each time, as before.
 */
interface DiskMemo {
  canonical: Map<string, string>;
  physical: Map<string, string>;
  directory: Map<string, boolean>;
  /** {@link directoryIdentity}'s answers. */
  identities: Map<string, string | null>;
  /** {@link directoryReaches}'s answers. */
  reaches: Map<string, boolean>;
  /** {@link expandGlobPath}'s answers, keyed by whether a shell option is set as well. */
  globs: Map<string, readonly string[] | "unspellable" | null>;
  /** Each path's realpath and lstat, asked once ({@link memoDiskReads}): {@link realpathOrNull} and {@link canonicalPath}. */
  reads: DiskReads;
}

let diskMemo: DiskMemo | null = null;

function newDiskMemo(): DiskMemo {
  return { canonical: new Map(), physical: new Map(), directory: new Map(), identities: new Map(), reaches: new Map(), globs: new Map(), reads: memoDiskReads() };
}

/** `compute(key)`, kept in `map` while a {@link DiskMemo} is live. */
function remembered<K, V>(map: Map<K, V> | undefined, key: K, compute: () => V): V {
  if (map === undefined) return compute();
  if (map.has(key)) return map.get(key) as V;
  const value = compute();
  map.set(key, value);
  return value;
}

/**
 * The command with each line continuation (`\` and a newline) removed, as the
 * shell removes it before it reads the line: outside quotes and inside double
 * quotes, never inside single quotes, ANSI-C quotes (`$'…'`) or a comment. An
 * escaped backslash (`\\`) is not a continuation. One pass over the text.
 */
export function joinContinuations(text: string): string {
  if (!text.includes("\\\n")) return text;
  let out = "";
  let quote: "'" | '"' | "$'" | null = null;
  let comment = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (comment) {
      out += char;
      if (char === "\n") comment = false;
      continue;
    }
    if (quote === "'") {
      out += char;
      if (char === "'") quote = null;
      continue;
    }
    if (char === "\\") {
      if (quote !== "$'" && text[at + 1] === "\n") {
        at += 1;
        continue;
      }
      out += text.slice(at, at + 2);
      at += 1;
      continue;
    }
    out += char;
    if (quote === "$'") {
      if (char === "'") quote = null;
    } else if (quote === '"') {
      if (char === '"') quote = null;
    } else if (char === "'") {
      quote = out.length >= 2 && out[out.length - 2] === "$" ? "$'" : "'";
    } else if (char === '"') {
      quote = '"';
    } else if (char === "#" && (out.length === 1 || /[\s;&|()<>]/u.test(out[out.length - 2] as string))) {
      comment = true;
    }
  }
  return out;
}

/**
 * Two readings of one command as one answer: every segment and class of
 * both. A refusal of the first stands; a refusal of the second stands when
 * `refusalStands`, else that reading adds nothing.
 */
function together(first: RefinedClassification, second: RefinedClassification, refusalStands: boolean): RefinedClassification {
  if (!first.result.ok) return first;
  if (!second.result.ok) return refusalStands ? second : first;
  return {
    result: {
      ...first.result,
      segments: [...first.result.segments, ...second.result.segments],
      classes: [...new Set([...first.result.classes, ...second.result.classes])],
    },
    notes: [...first.notes, ...second.notes],
  };
}

/**
 * {@link together}, except that a reading which adds no class leaves the
 * answer as it was, so a command whose continuations change nothing keeps its
 * one set of segments.
 */
function togetherIfNew(first: RefinedClassification, second: RefinedClassification, refusalStands: boolean): RefinedClassification {
  if (first.result.ok && second.result.ok) {
    const known = new Set(first.result.classes);
    if (second.result.classes.every((cls) => known.has(cls))) return first;
  }
  return together(first, second, refusalStands);
}

/** {@link classifyForHook} for one reading of the command. */
function classifyForHookOnce(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  readRoots: readonly string[] = [],
  /**
   * May an opaque program classify `exec.code`? (APRV-510.) `true` only when
   * the loaded policy opens the class ({@link execCodeGate}); the default is
   * today's answer, a refusal.
   */
  execCode = false,
  /**
   * Further directories the command may start in, judged by the credential
   * pass only (APRV-522 fix round 1, S-1): the envelope's `cwd` where the
   * harness sends no per-call directory. It only ever adds reads, so a stale
   * or absent directory costs nothing.
   */
  credentialCwds: readonly string[] = [],
  /** A no-rule segment becomes a {@link NO_RULE_CLASS} stand-in (`defaults.unclassified_command: abstain`). */
  noRuleSegments = false,
  /**
   * The write scope the loaded policy asks for (design v4). The default is a
   * policy that does not opt in: the guarded list and unreadable targets are
   * judged for every caller, the out-of-scope class only for one that opts in.
   */
  writeScope: WriteScopeContext = WRITE_SCOPE_OFF,
  /**
   * GLOB-WRITE: the directories a write-target pattern globs in, listed BEFORE
   * classification ({@link listGlobWriteDirsFor}). `null` (every synchronous
   * caller) keeps the strict, over-approximated answer; with it a pattern is
   * matched against what is there. Read by the classifier only: the write pass
   * below lists a write pattern's matches itself, with its own bounds, whether
   * this is given or not.
   */
  globListings: ReadonlyMap<string, GlobListing> | null = null,
  /**
   * The write pass's landings and disk lookups, shared by this call's name
   * readings and by nothing else (cost: the COST686 lines): made by
   * {@link classifyForHook} once for all its readings of the text.
   */
  landings: WriteLandingMemo = writeLandingMemo(),
): RefinedClassification {
  // Every pass below reads words from the classifier's lexer, which reads a
  // dollar-quoted word as the shell does (`$'\x41PPROVAL.md'` is the policy
  // file). Where it read one, the whole chain runs again with dollar quotes
  // kept as main kept them, and the two join as the name readings do, so no
  // pass that narrows a class answers lighter than main did.
  // The write pass's landings and disk lookups are shared by one dollar-quote
  // reading's name readings (cost: the COST686 lines): the first reading
  // takes the call's own (`landings`, shared with the call's other readings
  // of the text), and a kept-quote or zsh reading a memo of its own.
  let dollarReading = 0;
  const [first, ...others] = eachDollarQuoteReading(() => {
    const memo = dollarReading === 0 ? landings : writeLandingMemo();
    dollarReading += 1;
    return eachNameReading(() =>
      classifyForHookAsRead(command, protectedPaths, cwd, readRoots, execCode, credentialCwds, noRuleSegments, writeScope, globListings, memo),
    );
  }).flat() as [RefinedClassification, ...RefinedClassification[]];
  if (others.length === 0) return first;
  const notes = [...first.notes];
  const seen = new Set(notes);
  for (const other of others) {
    for (const note of other.notes) {
      if (seen.has(note)) continue;
      seen.add(note);
      notes.push(note);
    }
  }
  return { result: unionNameReadings([first.result, ...others.map((other) => other.result)]), notes };
}

/** {@link classifyForHook} in the current name reading. */
function classifyForHookAsRead(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  readRoots: readonly string[],
  execCode: boolean,
  credentialCwds: readonly string[],
  noRuleSegments: boolean,
  writeScope: WriteScopeContext,
  globListings: ReadonlyMap<string, GlobListing> | null,
  landings: WriteLandingMemo,
): RefinedClassification {
  const roots = resolveScratchRoots(cwd);
  const classified = classifyCommandInThisReading(command, protectedPaths, {
    // Review of 6e3cbc9e (H1): a relative pattern is placed against `cwd` only
    // when no other directory may be the shell's (`credentialCwds` empty).
    ...(globListings === null
      ? {}
      : {
          globDisk: {
            ...globDiskFor(cwd, globListings),
            relativeOk: credentialCwds.length === 0,
            // The parents rule places a word from the session directory too,
            // rather than failing closed.
            ...(credentialCwds.length === 0 ? {} : { sessionCwds: credentialCwds }),
          },
        }),
    scratchRoots: roots,
    ...(readRoots.length === 0 ? {} : { readRoots }),
    ...(execCode ? { execCode: true } : {}),
    ...(noRuleSegments ? { noRuleSegments: true, noRuleCwds: [cwd, ...credentialCwds] } : {}),
    // `./cat` is cat only when it is the system's, read from every directory
    // the shell may stand in.
    programAt: systemProgramAt([cwd, ...credentialCwds], {
      excluded: [...(writeScope.gateRoot === undefined ? [] : [writeScope.gateRoot]), ...writeScope.roots],
    }),
    // `node <entry>` is pass-through only where the entry is this
    // installation's own CLI, from every directory the shell may stand in.
    gateEntry: gateEntryAt([cwd, ...credentialCwds]),
  });
  // APRV-518. A `git push` whose refs its remote configuration or its current
  // branch decides is answered from the checkout it runs in. First, because it
  // reads only push segments, which no pass below changes. It runs on the
  // classification `noRuleSegments` shaped: a no-rule stand-in
  // (`NO_RULE_CLASS`, `defaults.unclassified_command: abstain`) is not a
  // `read.*` class, so the pass counts it as a segment that may change what
  // git reads, and a push on the same line is answered as unreadable.
  // APRV-518 review fold (S1). A write judged where the disk lands it: the
  // hook's own directory, each literal `cd` before it, symlinks, and a git
  // directory not named `.git`. First, so the push pass below sees a segment
  // it raises as the write it is, and the history-rewrite and write-scope
  // passes do not lower or narrow it again.
  const gitWrites = refineGitDirWrites(classified, cwd, landings.disk.entry, landings.disk.gitDirLandings, landings.disk.gitTrees);
  // shell-cwd: a push is re-read in every directory the shell may stand in
  // (each one's facts, the strictest), and a rewrite is lowered to a local
  // commit only where every such directory lowers it, and never where the
  // shell's directory is not known: from another checkout the hook's own
  // unpushed branch says nothing.
  const shellRepoDirs = credentialCwds.filter((each) => isAbsolute(each));
  const pushed = refinePushRepo(gitWrites.result, [cwd, ...shellRepoDirs], command);
  let rewritten = refineRewrite(pushed.result, cwd);
  if (
    rewritten.notes.length > 0 &&
    (writeScope.shellCwdUnknown !== undefined || shellRepoDirs.some((each) => JSON.stringify(refineRewrite(pushed.result, each).result) !== JSON.stringify(rewritten.result)))
  ) {
    rewritten = { result: pushed.result, notes: [] };
  }
  const scratched = refineScratchDelete(rewritten.result, roots);
  // shell-cwd: a relative read is scoped from each directory the shell may
  // stand in (the envelope's `cwd` beside the hook's, where it is a directory:
  // one that is not is the write pass's unknown directory, and a read there
  // cannot run); a segment a pass already raised is not read again, so the
  // strictest stands.
  const shellDirs = credentialCwds.filter((each) => isAbsolute(each) && isDirectoryHere(each));
  const scoped = shellDirs.reduce(
    (acc, from) => {
      const next = refineReadScope(acc.result, readRoots, from);
      return { result: next.result, notes: [...acc.notes, ...next.notes] };
    },
    refineReadScope(scratched.result, readRoots, cwd),
  );
  // APRV-402. Its roots are not `readRoots`: a read scope is a read notion and
  // must not become a write authorization, so this pass asks its own question
  // of the working directory and the scratch roots. Last in the chain because
  // it is the narrowest, and because nothing after it would re-read a segment
  // it has already tightened.
  // The write scope from where the shell stands is the write-landing pass's:
  // a relative write is spelled again from the gate root there and judged
  // against the write roots (shell-cwd).
  const written = refineWriteScope(scoped.result, resolveWriteRoots(cwd), cwd, landings.writeTarget);
  // APRV-502. Touches only the two skill-script rules, which no pass above
  // reads, so its place in the chain changes nothing for any other segment.
  const scripted = refineSkillScripts(written.result, cwd, protectedPaths);
  // APRV-522. Last, and it only ever adds: every path a segment reads, judged
  // where the disk lands it, against the same credential rule the text was.
  const credentialed = refineCredentialReads(scripted.result, command, [cwd, ...credentialCwds]);
  // Design v4. Last of all, and it only ever adds an entry beside a segment:
  // every write judged where it lands, from the hook's directory and the
  // envelope's.
  const landed = refineWriteLandings(credentialed.result, command, [cwd, ...credentialCwds], writeScope, process.env, protectedPaths, landings);
  // #729: a piece of a sed or git-output line that is a link takes the class of
  // the file it reaches. It only adds.
  const linked = refineNameLinks(landed.result, command, [cwd, ...credentialCwds], protectedPaths);
  return {
    result: linked.result,
    notes: [
      ...gitWrites.notes,
      ...pushed.notes,
      ...rewritten.notes,
      ...scratched.notes,
      ...scoped.notes,
      ...written.notes,
      ...scripted.notes,
      ...credentialed.notes,
      ...landed.notes,
      ...linked.notes,
    ],
  };
}

// ===========================================================================
// hook classify
// ===========================================================================

/**
 * What the classifier made of a command (APRV-91 #9).
 *
 * Human output is an aligned three-column table under a `key` header row; the
 * command text and the rule name are copyable and stay undressed. `--json`
 * emits the classification object unchanged, and asks for the style FIRST so
 * that the `json` veto on colour is the answer this process memoizes.
 */
export function renderClassification(
  result: CommandClassification,
  json: boolean,
  st: Style = style({ json }),
): string {
  if (json) return `${JSON.stringify(result)}\n`;
  if (!result.ok) {
    // APRV-102: the shared refusal shape rather than a second copy of it. The
    // segment is a copyable value on its own line, which is what `refusal`'s
    // optional second line is for.
    return `${renderRefusal(st, result.code, result.detail)}\n  ${st.key("segment:")} ${result.segment}\n`;
  }

  const rows = result.segments.map((segment) => [segment.class, segment.rule, segment.text]);
  return `${table(st, rows, { header: ["class", "rule", "command"] })}\n\n${st.key(
    "classes:",
  )} ${result.classes.join(", ")}\n`;
}

/**
 * `approval hook classify <command…>` — what the classifier makes of a command.
 *
 * Everything after `--` is the command verbatim, which is how a command with
 * its own flags is passed without this parser claiming them.
 *
 * It reads the policy for the same reason `hook claude-code` does (APRV-107):
 * `policy.protected_paths` widens the protected surface, and an explainer
 * that answered from the built-ins alone would tell an agent a gated file is
 * ungated. `--dir` / `--policy` scope it exactly as they scope the hook. This
 * verb decides nothing and writes nothing, so an unreadable policy is not a
 * refusal here: it classifies against the built-ins and says on stderr that the
 * answer is the narrow one.
 */
/** The command text `hook classify` classifies, or `null` when the argv names none. */
function classifyArgvCommand(argv: string[]): string | null {
  const separator = argv.indexOf("--");
  const head = separator === -1 ? argv : argv.slice(0, separator);
  const tail = separator === -1 ? [] : argv.slice(separator + 1);
  const parsed = parseFlags(head, { ...COMMON_FLAGS, ...POLICY_FLAGS, "--json": "boolean" });
  if (!parsed.ok) return null;
  const command = [...parsed.positionals, ...tail].join(" ").trim();
  return command.length === 0 ? null : command;
}

function commandClassify(
  argv: string[],
  streams: Streams,
  cwd: string,
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): number {
  const separator = argv.indexOf("--");
  const head = separator === -1 ? argv : argv.slice(0, separator);
  const tail = separator === -1 ? [] : argv.slice(separator + 1);

  const parsed = parseFlags(head, { ...COMMON_FLAGS, ...POLICY_FLAGS, "--json": "boolean" });
  if (!parsed.ok) {
    return usageError(
      streams,
      `${parsed.message}; flags belonging to the command being classified must follow \`--\``,
    );
  }
  if (boolFlag(parsed.flags, "--help") || boolFlag(parsed.flags, "-h")) {
    streams.out(`${HOOK_HELP}\n`);
    return EXIT_OK;
  }

  const command = [...parsed.positionals, ...tail].join(" ").trim();
  if (command.length === 0) {
    return usageError(streams, "missing <command> argument for `approval hook classify`");
  }

  const { root, options } = hookScope(parsed.flags, cwd);
  const load = loadPolicy(
    options.policy?.file === undefined
      ? { dir: options.policy?.dir ?? cwd }
      : { file: options.policy.file },
  );
  if (!load.ok) {
    streams.err(
      `note: no policy read (${load.code}: ${load.message}); classifying against the built-in protected paths only\n`,
    );
  }
  const protectedPaths = load.ok ? (load.policy.protected_paths ?? []) : [];

  // The same impure refinements `hook claude-code` applies (APRV-108,
  // APRV-267, APRV-347), run against the same directory and the same roots: an
  // explainer that printed the pure class where the hook decides a refined one
  // would be explaining a different program. A policy that did not load
  // contributes no `read_scope`, so the scope is the built-in roots alone,
  // which is the narrower answer and is what the hook itself would refuse on.
  const readRoots = resolveReadRoots(
    cwd,
    policyRootOf(load, root),
    load.ok ? load.policy.read_scope?.roots : undefined,
  );
  streams.out(
    renderClassification(
      classifyForHook(
        command,
        protectedPaths,
        cwd,
        readRoots,
        // APRV-510: the class the policy opens is the class the hook decides.
        execCodeGate(load.ok ? load.policy : null).shell,
        [],
        false,
        // Design v4: the write scope the loaded policy asks for.
        resolveWriteScope(cwd, policyRootOf(load, root), load.ok ? load.policy : null),
        // GLOB-WRITE: the same listings the harness route takes.
        globListings,
      ).result,
      boolFlag(parsed.flags, "--json"),
    ),
  );
  return EXIT_OK;
}

// ===========================================================================
// hook claude-code
// ===========================================================================

/**
 * What the gate was asked about: one class, one action key, and where that
 * key's authorization comes from (APRV-117).
 */
interface GatedAction {
  cls: string;
  actionKey: string;
  /**
   * `new` — this invocation opened the request.
   * `adopted` — an earlier invocation asked the same question about the same
   * bytes and it is still pending; this one waits out the remainder.
   * `carried` — an earlier invocation's question was answered `grant`, inside
   * the TTL, and nothing has spent it yet.
   */
  origin: "new" | "adopted" | "carried";
}

function sleepSync(ms: number): void {
  // A synchronous wait never runs with termination signals held by the log
  // lock's guard (APRV-479 round 2, RS2: `approval codex bridge` waits for a
  // human here through `driveSync`).
  settleTerminationGuards();
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The gate path from the event to a verdict, as steps (APRV-473).
 *
 * Each value the generator yields is a pause in milliseconds: the wait's poll
 * interval, or `0` for one turn of the event loop and nothing longer. The
 * return value is the verdict. ONE implementation of classify, register,
 * request, wait and spend, run by one of two drivers:
 *
 * - {@link driveSync} sleeps each pause with `Atomics.wait`. Every caller that
 *   needs a synchronous answer keeps one: `commandHook` for the in-process
 *   callers and the serve worker, `decideHarnessCall` for the Codex bridge. A
 *   zero pause is no pause, so their behaviour is what it was.
 * - {@link driveYielding} sleeps each pause on a timer, so the event loop turns
 *   while the hook waits and a JS signal listener runs then. Every
 *   `approval hook <harness>` CLI route runs through it: Hermes first
 *   (APRV-473), which sends SIGTERM on its hook timeout and on gateway
 *   shutdown, then Claude Code, Cursor, Codex, Grok and Muse (APRV-475). A
 *   signal held through a synchronous wait let a grant that landed afterwards
 *   record `execution.started` for a call the harness had already abandoned.
 *   The harness makes no difference to the steps: the pause before a spend
 *   ({@link BEFORE_SPEND}) and the wait's withdrawing handler are the same code
 *   for all six, and only the directive the handler prints is the harness's
 *   own ({@link interruptedWaitDirective}).
 *
 * The pauses are the same durations under either driver, so the deadline
 * arithmetic and the poll cadence do not depend on which one runs them.
 *
 * Each `next()` also tells the steps which driver is running them (APRV-478):
 * `true` from {@link driveYielding}, a pause that turns the event loop, and
 * `false` or nothing from {@link driveSync}. The one step that reads it is
 * {@link spendUnderLock}, which waits for the log's lock on the event loop
 * only when there is an event loop to wait on, and otherwise runs the writer's
 * own synchronous wait exactly as before.
 */
type GateSteps<T> = Generator<number, T, boolean | undefined>;

/** The longest delay `setTimeout` honours (2^31 - 1 ms). */
const MAX_TIMER_MS = 2_147_483_647;

/** Run `steps` to its verdict, sleeping each pause synchronously. */
function driveSync<T>(steps: GateSteps<T>): T {
  for (;;) {
    const next = steps.next(false);
    if (next.done === true) return next.value;
    if (next.value > 0) sleepSync(next.value);
  }
}

/**
 * Run `steps` to its verdict, sleeping each pause on the event loop.
 *
 * A zero pause is TWO `setImmediate` hops, and the second is what guarantees a
 * poll phase in between. libuv hands a signal to its JS listeners only when the
 * poll phase reads the signal pipe. A single immediate scheduled from a
 * poll-phase callback runs in the same iteration's check phase, before any
 * further poll, so a signal that arrived during the synchronous stretch would
 * still be sitting in the pipe when the spend ran. That is the case whenever
 * the run is still inside the continuation of the bin's `import()` of `dist/`
 * on a Node whose module load turns the loop (24, and likely 22; APRV-473
 * refuter, reproduced on 24). A second immediate scheduled from the check phase
 * runs in the NEXT iteration's check phase, after that iteration's poll, from
 * whichever phase the first was scheduled.
 */
async function driveYielding<T>(steps: GateSteps<T>): Promise<T> {
  for (;;) {
    const next = steps.next(true);
    if (next.done === true) return next.value;
    // Clamped to the largest delay a timer holds: past it Node fires the timer
    // at once, and a pause would become a busy poll. The wait re-reads its
    // deadline after every pause, so a shorter pause changes nothing it judges.
    const ms = Math.min(next.value, MAX_TIMER_MS);
    await new Promise<void>((settle) => {
      if (ms <= 0) setImmediate(() => setImmediate(settle));
      else setTimeout(settle, ms);
    });
  }
}

/**
 * The pause before anything appends `execution.started` or `gate.bypassed`
 * (APRV-473): a poll phase of the event loop under {@link driveYielding},
 * nothing under {@link driveSync}.
 *
 * Everything between two pauses runs synchronously, so a signal that lands
 * during the stdin read, the classification, or the poll read that found the
 * grant is held until the next pause. Without this one, the next point it
 * could be dispatched is after the spend, and a hook interrupted before its
 * verdict would record the execution of a call its harness had already given
 * up on. With it, the listener in force runs first: the wait's handler
 * withdraws the question and blocks, the early guard (`hermesFailClosed`)
 * blocks, and either one exits the process before the spend is reached.
 *
 * Shared by every harness (APRV-475): it is a yield inside the one gate chain,
 * so there is no per-harness copy to drift. A signal is HELD only while some
 * JS listener for it is registered. Outside the wait, the harnesses other than
 * Hermes register none, so there a signal takes its default disposition the
 * moment it arrives (the process dies with nothing printed and nothing spent),
 * and this pause matters for them at the post-wait spend, where the wait's
 * handler is registered.
 *
 * Taken inside {@link spendUnderLock} since APRV-478, immediately before the
 * spend's one attempt and after any wait for the log's lock, so nothing that can
 * wait sits between the last pause and the append.
 */
const BEFORE_SPEND = 0;

/**
 * Did this attempt lose a race for the log's lock, writing nothing?
 *
 * Two shapes: the spend's own append refused `append-failed` with the writer's
 * `lock-timeout`, and a budget refusal whose `budget.exceeded` evidence lost the
 * race (`startHarnessExecution` carries the writer's error on that refusal for
 * this, APRV-478). In both nothing was appended, so re-running the whole
 * attempt is safe and gives the record the chance a synchronous lock wait gave
 * it.
 */
function lockTimedOut(result: HeadRetryable): boolean {
  return (
    !result.ok &&
    (result.code === "append-failed" || result.code === "budget-exceeded") &&
    result.append?.code === "lock-timeout"
  );
}

/**
 * Run one spend (an append that authorizes a harness call) without ever waiting
 * for the log's lock synchronously (APRV-478).
 *
 * ## The hole
 *
 * Every writer waits for `<log>.lock` inside `core/log.ts`, retrying with an
 * `Atomics.wait` sleep for up to {@link DEFAULT_LOCK_TIMEOUT_MS}. On the gate
 * path that wait came AFTER the last pause ({@link BEFORE_SPEND}), so a signal
 * that arrived while another writer (the daemon, routinely) held the lock was
 * held by the wait's listener through the whole stretch, the spend appended
 * `execution.started` and the allow went out, and the wait's `finally` then
 * removed the listener and the held signal was discarded with it: a start
 * recorded after the harness had abandoned the call, on every harness.
 *
 * ## What this does instead
 *
 * The wait for the lock becomes yields of the same generator chain, under ONE
 * deadline for the whole spend (the writer's own `lockTimeoutMs`, default
 * {@link DEFAULT_LOCK_TIMEOUT_MS}, taken once when the spend begins):
 *
 * 1. While the lockfile is present ({@link appendLockHeld}, advisory) and the
 *    deadline has not passed, yield the retry interval (`lockRetryMs`, default
 *    {@link DEFAULT_LOCK_RETRY_MS}).
 * 2. {@link BEFORE_SPEND}: the zero pause, taken when the spend begins and again
 *    after any wait, so it always comes immediately before the attempt (with at
 *    most the probe in between). This
 *    is the pause the guarantee rests on: two `setImmediate` hops cross a poll
 *    phase from any phase, so a signal that arrived during the wait or the
 *    probe is dispatched here at the latest (a retry timer usually dispatches
 *    it sooner, but a timer scheduled outside a timer callback can fire before
 *    the next poll). The listener in force then blocks, withdraws what it can
 *    and exits, and nothing below runs.
 * 3. One attempt with `lockTimeoutMs: 0`: the whole spend (a fresh verified read,
 *    every check, compare-and-append against the head that read saw), whose
 *    append tries the lock exactly ONCE and never sleeps. The lock protocol is
 *    `core/log.ts`'s, untouched: atomic create-or-fail, never stolen, the head
 *    compared under it, so this changes when a writer tries and never what a
 *    try may do.
 *
 * An attempt that lost the race (another writer took the lock between the probe
 * and the try, a window as long as the attempt's own read) yields the retry
 * interval and goes back to 1, until the deadline: the same number of tries
 * inside the same bound as `acquireLock`'s synchronous retry, each one a whole
 * fresh attempt. An attempt that loses at or after the deadline is final,
 * exactly as a writer's own `lock-timeout` is: the caller denies, and nothing
 * was appended (fail closed, §11.1 invariant 8). See {@link lockTimedOut} for
 * the two refusals that count as a lost race.
 *
 * What is left between the last pause and the append is the spend's own read
 * of the log (milliseconds on a small log, longer on a large one) and its
 * single try at the lock, never a wait on another process. A signal there is
 * answered by the verdict the spend reaches.
 *
 * **The trade, on the yielding path only.** The writer's synchronous wait read
 * the log first and then spun on the lock itself, so it caught a gap of a
 * millisecond. Here the spend's read sits between the probe that saw the lock
 * free and the try, so a lock that is only ever free for gaps shorter than that
 * read (a writer holding it at a duty cycle near 100%) can run the spend out of
 * its bound where the synchronous wait got through. That ends in the deny
 * above, the grant left standing for a retry: fail closed. Holding the lock
 * across a yield to close it is not an option, because a handler that exits at
 * that yield would leave a lockfile that is never stolen.
 *
 * **Under {@link driveSync} nothing changes.** `commandHook` in process and in
 * the serve worker, and `decideHarnessCall` for the Codex bridge, have no event
 * loop that a signal could be dispatched on, so a yielded wait buys them
 * nothing. The driver says so at the first pause (see {@link GateSteps}), and
 * the spend is then exactly what it was: that zero pause (no pause under this
 * driver) and one call with the caller's own options, whose writer waits for
 * the lock synchronously, per head-moved attempt, as it always did.
 *
 * `attempt` receives the append options to use (the caller's own, with
 * `lockTimeoutMs: 0` on the yielding path), and the attempt number (1-based),
 * for a caller whose first attempt may reuse a read it already holds and whose
 * later ones may not.
 */
function* spendUnderLock<R extends HeadRetryable>(
  logPath: string,
  append: AppendOptions | undefined,
  attempt: (once: AppendOptions, round: number) => R,
): GateSteps<R> {
  // The shared pause, and the driver's answer to whether it turns the loop.
  const yielding = (yield BEFORE_SPEND) === true;
  if (!yielding) return attempt(append ?? {}, 1);

  const askedBudget = append?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const budgetMs = Number.isFinite(askedBudget) ? Math.max(0, askedBudget) : DEFAULT_LOCK_TIMEOUT_MS;
  // Never a zero (or non-finite) retry: under `driveSync` a zero pause is no
  // pause, and the probe loop would spin.
  const askedRetry = append?.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
  const retryMs = Number.isFinite(askedRetry) ? Math.max(1, askedRetry) : DEFAULT_LOCK_RETRY_MS;
  const once: AppendOptions = { ...append, lockTimeoutMs: 0 };
  const deadline = Date.now() + budgetMs;
  for (let tries = 1; ; tries += 1) {
    let waited = tries > 1;
    for (;;) {
      if (!appendLockHeld(logPath)) break;
      const left = deadline - Date.now();
      if (left <= 0) break;
      waited = true;
      yield Math.min(retryMs, left);
    }
    // Uncontended first try: the pause above was taken a probe ago, and the
    // probe is the only thing that ran since. Otherwise the pause again, now
    // immediately before the attempt.
    if (waited) yield BEFORE_SPEND;
    const result = attempt(once, tries);
    if (!lockTimedOut(result)) return result;
    const left = deadline - Date.now();
    if (left > 0) {
      yield Math.min(retryMs, left);
      continue;
    }
    // A copy, as `core/head-retry.ts` makes its own: only the message changes.
    return {
      ...result,
      message: `${result.message ?? "lock-timeout"}; the spend waited for the log's lock on the event loop for its whole ${String(budgetMs)} ms bound, trying every ${String(retryMs)} ms, and another writer held it at each of its ${String(tries)} attempt${tries === 1 ? "" : "s"} (APRV-478). Nothing was appended.`,
    } as R;
  }
}

function truncate(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 1)}…`;
}

// ===========================================================================
// File tools: the change, and which checkout it lands in (APRV-124)
// ===========================================================================

/**
 * The rule a protected-path file touch reports, on the SAME class.
 *
 * Three tiers, and the class is whichever protected class the path selects
 * (APRV-198: `policy.edit`, `policy.core` or `log.mutate`); the tier never
 * changes it. A protected touch inside an agent worktree is a branch
 * PROPOSAL: the file it writes is a copy on a branch, and the merge that makes
 * it real is separately gated (`vcs.push.main`, `gh pr merge`). The same touch
 * in the live checkout is the file itself. A protected name that resolves
 * OUTSIDE the gated checkout altogether (a scratchpad `APPROVAL.md`, a demo
 * fixture) is neither: the match is on the name, and the name is all it shares
 * with the live policy (APRV-161). The approver was being told the same thing
 * about all three, which is the "truthful label" half of this task.
 *
 * The distinction is deliberately NOT a class and NOT an autonomy: policy
 * semantics are untouched here, every tier resolves exactly as the path's own
 * protected class resolves, and APRV-127 is where sampling may hang off it.
 * What changes is what the human reads.
 */
const PROTECTED_PATH_RULE = "protected-path";
const PROTECTED_PATH_PROPOSAL_RULE = "protected-path-proposal";
const PROTECTED_NAME_ELSEWHERE_RULE = "protected-name-elsewhere";

/** Where agent worktrees live, relative to the primary root. */
const WORKTREE_DIR = [".claude", "worktrees"] as const;

/** `realpathSync`, as a value. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * `path` with every existing ancestor resolved through its symlinks.
 *
 * A `Write` names a file that need not exist yet, and a comparison of an
 * unresolved path against a resolved root answers "no" for the wrong reason on
 * any machine where the checkout sits under a symlink (`/tmp` on macOS, every
 * home directory behind an automounter). So the deepest existing ancestor is
 * resolved and the remainder is joined back on.
 */
function resolveExisting(path: string): string | null {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    const real = realOrNull(current);
    if (real !== null) return tail.length === 0 ? real : join(real, ...tail);
    const parent = dirname(current);
    if (parent === current) return null;
    tail.unshift(basename(current));
    current = parent;
  }
}

/** Which of the three tiers a protected file-tool target sits in. */
interface FileTier {
  rule: string;
  /** The agent worktree a proposal lands in; `null` for the other two tiers. */
  worktree: string | null;
  /** The gated checkout the tier was decided against, `null` when git could not say. */
  root: string | null;
}

/**
 * The tier `target` sits in, against the primary `root` the caller resolved
 * once, from the hook's own directory.
 *
 * FAIL CLOSED, on every axis: anything not *provably* inside
 * `<primary>/.claude/worktrees/<name>/…` and not *provably* outside the primary
 * root is live-tier. A wrong "proposal" tells a human their APPROVAL.md edit is
 * a branch copy when it is the live file; a wrong "elsewhere" tells them a
 * scratch file is being edited when the live policy is; a wrong "live" costs
 * nothing but a sterner sentence.
 *
 * Order matters. The proposal test runs first and against the worktrees
 * directory's own resolved path, so a worktrees directory reached through a
 * symlink stays a proposal rather than falling out of the root comparison.
 *
 * The primary root comes from `primaryRoot`, i.e. from git run in the hook's
 * OWN process directory (APRV-108's discipline). The harness-supplied `cwd`
 * field is never consulted: it is authored by the party under oversight, and a
 * tier that could be chosen by the subject of the gate is not a tier.
 */
function tierOf(target: string, root: string | null): FileTier {
  const live = (root: string | null): FileTier => ({
    rule: PROTECTED_PATH_RULE,
    worktree: null,
    root,
  });

  if (root === null) return live(null);
  const file = resolveExisting(target);
  if (file === null) return live(root);

  const base = resolveExisting(join(root, ...WORKTREE_DIR));
  if (base !== null && file.startsWith(`${base}${sep}`)) {
    const rest = file.slice(base.length + 1).split(sep);
    // `rest[0]` is the worktree; a target that IS the worktrees directory or a
    // worktree root names no file inside one and stays live-tier.
    const name = rest[0];
    if (name !== undefined && name.length > 0 && rest.length >= 2) {
      return { rule: PROTECTED_PATH_PROPOSAL_RULE, worktree: name, root };
    }
  }

  const realRoot = resolveExisting(root);
  if (realRoot === null) return live(root);
  if (file === realRoot || file.startsWith(`${realRoot}${sep}`)) return live(realRoot);
  return { rule: PROTECTED_NAME_ELSEWHERE_RULE, worktree: null, root: realRoot };
}

/**
 * The class an ordinary file edit is (APRV-303).
 *
 * The same string `core/command-class.ts` gives a shell redirect into the
 * workspace, and spelled here because the file tools reach the same class by a
 * different road. Until APRV-303 the file path produced no class at all for a
 * non-protected target, which is why the loop floor could not see an Edit.
 */
const WORKSPACE_WRITE_CLASS = "files.write.workspace";

/**
 * The Codex app-server's change set, when a call carries one (APRV-363,
 * APRV-379).
 *
 * TWO SHAPES, because the protocol has two. The LEGACY `applyPatchApproval`
 * carries `fileChanges`, a map of path to change, inline on the request. The
 * ITEM-BASED API puts the same material on an earlier `item/started` frame as
 * an ARRAY of `{path, kind, diff}`, and the bridge correlates that frame to the
 * approval request by item id before handing it here (APRV-379). Both arrive as
 * the server sent them and neither is re-rendered into the other.
 *
 * `null` for every other `apply_patch` call, which keeps the envelope path
 * exactly as it was: the native hook's `apply_patch` tool sends a command
 * string and reaches this function's `null` on the first test.
 */
function codexFileChanges(
  toolInput: Record<string, unknown>,
): Record<string, unknown> | readonly unknown[] | null {
  const value = toolInput["file_changes"] ?? toolInput["fileChanges"];
  if (value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) return value.length === 0 ? null : (value as readonly unknown[]);
  const map = value as Record<string, unknown>;
  return Object.keys(map).length === 0 ? null : map;
}

/**
 * The paths a change set names, in the order this runtime will classify them,
 * or `null` when an entry names none (APRV-379).
 *
 * The map's keys ARE its paths, sorted so one change set is one description
 * whatever key order the server used. The array's entries each carry a `path`
 * string, and the order is the server's own: an array is a sequence and
 * reordering it would be this runtime describing a change set nobody sent. An
 * entry that is not an object, or whose `path` is not a string, yields `null`
 * and the caller refuses the whole set, because a change set with one
 * unreadable member is a change set this runtime cannot say the extent of.
 */
function codexChangePaths(changes: Record<string, unknown> | readonly unknown[]): string[] | null {
  if (!Array.isArray(changes)) return Object.keys(changes as Record<string, unknown>).sort();
  const paths: string[] = [];
  for (const entry of changes) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return null;
    const declared = (entry as Record<string, unknown>)["path"];
    if (typeof declared !== "string") return null;
    paths.push(declared);
  }
  return paths;
}

/**
 * What a change SET asks for: one class per path it names, and the change bound
 * whole (APRV-363, APRV-379).
 *
 * The class rule is the file tools' rule and not a second one: a protected
 * target takes its derived protected class, every other target is
 * `files.write.workspace`, and the policy decides the autonomy of either. The
 * payload is the change rather than the touch, for the reason
 * {@link fileToolGate} states at length, plus `content_sha256` over the set as
 * it ARRIVED, so a human's grant binds the bytes the server sent and a later
 * reader can check that it did, and where its files land when that is not where
 * they are named ({@link boundFiles}). The set goes into the payload in the shape it
 * arrived in, map or array; nothing here reads `diff`, `kind` or any other
 * member, because one observed `add` is not a licence to parse Codex patch
 * semantics in this repository.
 *
 * Fails closed on a path this runtime cannot place: one that lands outside the
 * directory the server named, or one carrying a NUL. A change whose target
 * cannot be resolved cannot be classified, and a classification against the
 * wrong tree is the failure this whole file exists to avoid.
 *
 * An ABSOLUTE path is accepted when it resolves INSIDE that directory, which
 * APRV-379 changed: the observed item frame names absolute paths
 * (`docs/codex-app-server-bridge.md`, question 1), and an absolute path inside
 * the directory is exactly as placeable as a relative one. Containment is what
 * was ever doing the work here, and it still decides: a path outside is refused
 * whichever way it was spelled.
 */
function describeCodexFileChanges(
  changes: Record<string, unknown> | readonly unknown[],
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
): ToolDescription {
  const classes: string[] = [];
  const notes: string[] = [];
  const paths: string[] = [];
  const names: BoundName[] = [];
  const declaredPaths = codexChangePaths(changes);
  if (declaredPaths === null) {
    return {
      kind: "deny",
      code: "hook-io",
      detail:
        "the file change set carries an entry that names no path string, so the extent of the change cannot be stated; nothing was classified",
    };
  }
  for (const declared of declaredPaths) {
    if (declared.length === 0 || declared.includes("\0")) {
      return {
        kind: "deny",
        code: "hook-io",
        detail: `the file change names ${JSON.stringify(declared)}, which is not a path this runtime can place; a change whose target cannot be placed cannot be classified`,
      };
    }
    const resolved = resolvePathSegments(cwd, declared);
    if (resolved !== cwd && !resolved.startsWith(`${cwd}${sep}`)) {
      return {
        kind: "deny",
        code: "hook-io",
        detail: `the file change names ${JSON.stringify(declared)}, which resolves outside ${cwd}`,
      };
    }
    paths.push(declared);
    const landing = landingPaths(spelledAbsolute(cwd, declared));
    names.push({ stated: resolved, places: landing.paths });
    // The class EACH name reading gives it (`name-fold.ts`), each judged. A
    // reading that protects nothing answers the workspace class, and that
    // answer is kept beside the other reading's: `Design/x` under a protected
    // `design/` is `policy.edit` folded and a workspace write as spelled, and
    // a policy may hold the workspace class the stricter of the two.
    const each: string[] = [];
    for (const reading of protectedPathClassReadings(resolved, protectedPaths)) {
      const cls = reading ?? WORKSPACE_WRITE_CLASS;
      if (!each.includes(cls)) each.push(cls);
    }
    // And the class of the place a link leads it to, beside the ones above.
    const led = landing.paths.flatMap((path) => (path === resolved ? [] : protectedPathClassReadings(path, protectedPaths)));
    for (const cls of landing.unknown ? [...led, "policy.core"] : led) if (cls !== null && !each.includes(cls)) each.push(cls);
    for (const { cls } of declaredStoreLandings([resolved], cwd)) if (!each.includes(cls)) each.push(cls);
    for (const cls of each) if (!classes.includes(cls)) classes.push(cls);
    notes.push(`change ${declared} (${each.join(", ")})`);
  }
  return {
    kind: "gated",
    classes,
    payload: {
      tool: "apply_patch",
      rule: "codex app-server file change",
      cwd,
      paths,
      ...boundFiles(names),
      content_sha256: payloadHash(changes),
      changes,
    },
    headline: `apply_patch ${String(paths.length)} file change(s)`,
    notes,
  };
}

/** One file a file tool's call names, and what naming it asks for. */
interface FileTarget extends FileTier {
  /** The target, absolute and resolved from the hook's own directory. */
  file: string;
  /** Every place the target lands, one list for each way its name is read ({@link judgeFileTarget}). */
  landings: (readonly string[])[];
  /**
   * Every class the target takes in either name reading (`name-fold.ts`), the
   * folded reading's first, and then the write-scope classes (design v4): the
   * guarded write class, or the out-of-scope one for a policy that opts in.
   */
  classes: string[];
  /** What the write-scope test found, for the verdict's notes. */
  landingNotes: string[];
  /** Is this file one the policy protects? (APRV-303.) */
  protectedPath: boolean;
}

/** What a gated file tool call asks for: its classes, its bytes, its headline. */
interface FileGate {
  /**
   * The classes of every file the call names, each once. The gate judges each,
   * as it judges a shell line's classes, so the strictest file decides.
   */
  classes: string[];
  /** The tier of each protected file, then what the write-scope and store tests found. */
  notes: string[];
  /** The binding bytes: the change, not the touch. */
  payload: Record<string, unknown>;
  summary: string;
}

/**
 * What a non-Bash tool call asks for, or `null` when it names no file at all.
 *
 * Every file edit is a gate question. Protected targets take their derived
 * protected class; every other target is `files.write.workspace`. The policy
 * decides the autonomy of either class, so changing the ordinary-file rule to
 * manual, supervised or human-only changes the hook verdict too (APRV-304).
 *
 * ## Every file the call names is judged
 *
 * A call can name several: more than one path key, a `paths` list, and the
 * files of a patch text ({@link namedPaths}). Which of them the tool acts on is
 * the tool's own business, so {@link judgeFileTarget} answers for each and the
 * call takes every class any of them does. The headline and the payload's
 * `file` are the one in the sternest tier ({@link leadTarget}).
 *
 * ## The ordinary edit gets a class and follows it (APRV-303, APRV-304)
 *
 * It used to get none: an unprotected target returned `null` here, and
 * `describeToolCall` answered `allow` from a branch that sits ABOVE the loop
 * floor, above `recordUnattended`, and above everything that appends. So a
 * session three failed writes deep had its Bash calls routed to a human and its
 * Edit calls waved through, which is the disagreement APRV-303 was filed on:
 * eight edits to the same file, under a standing floor, none of them routed and
 * none of them counted.
 *
 * APRV-303 made the floor predicate one predicate over one class for every tool
 * kind. APRV-304 carries the same class through the rest of the shared path:
 * policy resolution, human-only refusal, budgets, registration and execution
 * accounting. An open window records the bypass before allowing the edit.
 *
 * ## The payload is the change (APRV-124)
 *
 * It used to be `{command: "Edit <path>", cwd}` — the *touch*. A human reading
 * that was asked to approve "an edit to CI config", with no way to tell a typo
 * fix from a disabled test job; the observed complaint (2026-08-20) is exactly
 * "I don't know what the actual CI edit is". The PreToolUse event carries the
 * whole change, so the payload does too:
 *
 * - `Edit` → `{tool, rule, file, before, after}` (plus `replace_all` when the
 *   call sets it, because "replace every occurrence" is part of what is being
 *   approved and two calls differing only in it are two different questions);
 * - `Write` → `{tool, rule, file, content}`;
 * - every other call → the same head plus its `tool_input` verbatim under
 *   `input`, which renders as JSON rather than as a diff but hides nothing. A
 *   call of the two above that names more than one file, or has any key its
 *   form does not show (a patch text, a mode), is one of these as well
 *   ({@link compactChange}).
 *
 * A call that names several files, or one that can land anywhere beside `file`,
 * carries `files` as well: every place, in the order named ({@link boundFiles}).
 *
 * Those bytes are what `payload_hash` binds, so the grant binds to the edit.
 * They are also what APRV-117's carryover keys on: an identical retry of the
 * identical edit hashes identically and adopts or carries the same question, a
 * changed edit is a new question, and a proposal-tier grant cannot be spent on
 * the live file because the absolute `file` differs.
 *
 * `description` is dropped on the way in: it is the agent's account of its own
 * intent, and it has no business in the bytes a human is bound to.
 */
function fileToolGate(
  toolName: string,
  toolInput: Record<string, unknown>,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  writeScope: WriteScopeContext = WRITE_SCOPE_OFF,
): FileGate | null {
  const named = namedPaths(toolInput);
  const unread = unreadPatch(toolInput);
  if (named.length === 0 && !unread) return null;
  const root = primaryRoot(cwd);
  // A patch text whose files cannot be read is a write to a file unknown: the
  // directory it runs from stands for it when no key names another.
  const targets = (named.length === 0 ? [cwd] : named).map((declared) => judgeFileTarget(toolName, declared, protectedPaths, cwd, root, writeScope));
  const classes = [...new Set(targets.flatMap((target) => target.classes))];
  const notes = [...targets.filter((target) => target.protectedPath).map(fileTierNote), ...targets.flatMap((target) => target.landingNotes)];
  if (unread) {
    if (!classes.includes(DECISION_B_UNREADABLE_CLASS)) classes.push(DECISION_B_UNREADABLE_CLASS);
    notes.push(`${WRITE_UNREADABLE_RULE}: the patch text of this ${toolName} call names no file this hook can read, so it is also ${DECISION_B_UNREADABLE_CLASS}`);
  }
  for (const { cls, path } of declaredStoreLandings(storeTargets(toolInput), cwd)) {
    if (!classes.includes(cls)) classes.push(cls);
    notes.push(`${AGENT_STORE_RULE}: ${toolName} reaches ${path}, which the agent's own ${cls} tool writes, so it is also ${cls}`);
  }
  const lead = leadTarget(targets);
  const { file, rule } = lead;
  const files = new Set(targets.map((target) => target.file)).size;
  const compact = files === 1 ? compactChange(toolName, toolInput) : null;
  const { description: _, ...input } = toolInput;
  const stated = resolvePathSegments(file);
  const places = boundFiles(targets.flatMap((target) => target.landings.map((paths) => ({ stated, places: paths }))));
  const payload = { tool: toolName, rule, file, ...places, ...(compact ?? { input }) };

  return {
    classes,
    notes,
    payload,
    // The tier leads the headline rather than trailing it: a summary is
    // truncated from the right, and the qualifier is the last thing that may
    // be ellipsized away (a long path is not — the payload carries it whole).
    summary: summaryFor(lead, files === 1 ? toolName : `${toolName} (${String(files)} files named)`, file),
  };
}

/** What each file tool with a short payload form does: replaces text in a file, or writes the file whole. */
const SHORT_FORMS: ReadonlyMap<string, "edit" | "write"> = new Map([
  ["Edit", "edit"],
  ["patch", "edit"],
  ["Write", "write"],
  ["write_file", "write"],
]);

/** The keys that say where a call writes, or why, and nothing of what: the payload's `file` answers for the paths. */
const NON_CHANGE_KEYS: readonly string[] = [...PATH_KEYS, "paths", "description"];

/** The keys a short form shows or could show, each absent when it is `null`. */
const CHANGE_KEYS: readonly string[] = ["old_string", "new_string", "replace_all", "content", "contents", "patch"];

/**
 * The change as a before and after (a tool that edits) or as a whole content (a
 * tool that writes), or `null` when that is not all the call says. What is
 * bound is what an approver is shown, so the short form stands only when every
 * key of the input is one it shows or one of {@link NON_CHANGE_KEYS}. A tool
 * this table does not name and a key it does not know (a notebook's cell, a
 * mode) are bound whole, and so is a change key that is there and empty: only
 * the tool knows what an empty text does.
 */
function compactChange(toolName: string, toolInput: Record<string, unknown>): Record<string, unknown> | null {
  const isAll = (...shown: readonly string[]): boolean =>
    Object.entries(toolInput).every(([key, value]) => shown.includes(key) || NON_CHANGE_KEYS.includes(key) || (value === null && CHANGE_KEYS.includes(key)));
  const form = SHORT_FORMS.get(toolName);
  if (form === "edit") {
    const { old_string: before, new_string: after, replace_all: replaceAll } = toolInput;
    if (typeof before !== "string" || typeof after !== "string") return null;
    if (typeof replaceAll === "boolean") return isAll("old_string", "new_string", "replace_all") ? { replace_all: replaceAll, before, after } : null;
    return isAll("old_string", "new_string") ? { before, after } : null;
  }
  if (form === "write") {
    const key = (toolInput["content"] ?? null) === null ? "contents" : "content";
    const content = toolInput[key];
    return typeof content === "string" && isAll(key) ? { content } : null;
  }
  return null;
}

/** Does the call carry a patch whose files this hook cannot read: no text, or a text that names none? */
function unreadPatch(toolInput: Record<string, unknown>): boolean {
  const patch = toolInput["patch"] ?? "";
  return (typeof patch !== "string" || patch.trim() !== "") && patchedPaths(toolInput).length === 0;
}

/**
 * The file a call's headline and payload lead with: the sternest tier first
 * (the live checkout, then a file outside it, then a worktree proposal), a
 * protected file before an ordinary one, and otherwise the first named. A call
 * that reaches the live checkout is never introduced as a proposal.
 */
function leadTarget(targets: readonly FileTarget[]): FileTarget {
  const rank = (target: FileTarget): number =>
    (target.worktree !== null ? 4 : target.rule === PROTECTED_NAME_ELSEWHERE_RULE ? 2 : 0) + (target.protectedPath ? 0 : 1);
  return targets.reduce((lead, target) => (rank(target) < rank(lead) ? target : lead));
}

/** One named file's classes, tier and notes: the protected-path, landing and write-scope tests. */
function judgeFileTarget(
  toolName: string,
  declared: string,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  root: string | null,
  writeScope: WriteScopeContext,
): FileTarget {
  // The SAME split the shell classifier applies (APRV-198): a file tool aimed
  // at APPROVAL.md or the approval home is `policy.core`, one aimed at
  // `.approval/log/` is `log.mutate`, and only the prose-and-configuration
  // surface stays `policy.edit`. Editing through the Edit tool must not be a
  // cheaper way to touch the gate than editing through a shell redirect.
  const file = absolute(declared, cwd);
  // APRV-511: judged where the write LANDS as well as where it is spelled, the
  // way the read tools and the shell pass already judge a path: through `..`
  // and the realpath of the deepest existing ancestor, so a symlink from the
  // workspace into the Hermes home (`ws/p -> ~/.hermes/plugins`) or a climb out
  // of a directory under it (`~/.hermes/workspace/../plugins/x`) cannot launder
  // an organ write into a workspace write. Only ever stricter: the landing
  // path's class replaces the spelled one when it is `log.mutate` or
  // `policy.core` and outranks it. Fix round 3 (M(L5c-1)): the landing is
  // taken in both readings, lexical and kernel (`<ws>/p/../plugins/x` with `p`
  // a symlink lands beside `p`'s TARGET), and an unknowable one is
  // `policy.core`.
  const landing = landingPaths(spelledAbsolute(cwd, declared));
  // S2 (N2): a `file_path` of `~` or `~/...` is read both ways, joined to the
  // cwd as before and with `~` expanded from this hook's HOME, and the
  // stricter answer stands (whether a harness expands it is not known here).
  const tildeHome = process.env["HOME"];
  const tildeSpelled =
    (declared === "~" || declared.startsWith("~/")) && tildeHome !== undefined && tildeHome.length > 0 && isAbsolute(tildeHome)
      ? `${tildeHome.replace(/\/+$/u, "")}${declared.slice(1)}`
      : null;
  const tildeLanding = tildeSpelled === null ? null : landingPaths(tildeSpelled);
  // In both name readings (`name-fold.ts`): a fold can change which class the
  // target takes (`.approval/LOG/x` is `policy.core` as spelled, `log.mutate`
  // folded), so each reading's class is reported and the gate judges every
  // one, as it judges the classes of a shell line. Never picked by rank.
  const surfaces = eachNameReading(() => {
    const spelled = protectedPathClass(declared, protectedPaths);
    let surface = landing.unknown || tildeLanding?.unknown === true ? stricterOrganSurface(spelled, "policy.core") : spelled;
    for (const path of [...landing.paths, ...(tildeLanding?.paths ?? [])]) surface = stricterOrganSurface(surface, protectedPathClass(path, protectedPaths));
    return surface;
  });
  const classes: string[] = [];
  for (const surface of surfaces) {
    const cls = surface ?? WORKSPACE_WRITE_CLASS;
    if (!classes.includes(cls)) classes.push(cls);
  }
  const protectedPath = surfaces.some((surface) => surface !== null);
  // Design v4 (point 3): the same scope test the shell pass runs, on the same
  // spelling. Its class is carried BESIDE the ones above, never in their
  // place. It compares through `foldFileName` itself, so it answers the same
  // in both name readings and runs once.
  const asJoined = judgeWriteLanding(spelledAbsolute(cwd, declared), writeScope);
  const asExpanded = tildeSpelled === null ? null : judgeWriteLanding(tildeSpelled, writeScope);
  const rank = (verdict: WriteLanding): number => (verdict.kind === "guarded" ? 0 : verdict.kind === "out" ? 1 : 2);
  const judged = asExpanded !== null && rank(asExpanded) < rank(asJoined) ? asExpanded : asJoined;
  const landingNotes: string[] = [];
  if (judged.kind === "guarded") {
    const cls = judged.rule === WRITE_UNREADABLE_RULE ? DECISION_B_UNREADABLE_CLASS : WRITE_GUARDED_CLASS;
    if (!classes.includes(cls)) classes.push(cls);
    landingNotes.push(`${judged.rule}: ${judged.why}, so ${toolName} ${declared} is also ${cls}`);
  } else if (judged.kind === "out" && writeScope.optedIn) {
    if (!classes.includes(WRITE_OUT_OF_SCOPE_CLASS)) classes.push(WRITE_OUT_OF_SCOPE_CLASS);
    landingNotes.push(`${WRITE_OUT_OF_SCOPE_RULE}: ${toolName} ${declared} lands at ${judged.path}, outside every write root (${writeScope.roots.join(", ")}), so it is also ${WRITE_OUT_OF_SCOPE_CLASS}`);
  }
  return { ...tierOf(file, root), file, landings: [landing.paths, ...(tildeLanding === null ? [] : [tildeLanding.paths])], classes, landingNotes, protectedPath };
}

/**
 * The stricter of a file tool's spelled and landing classes (APRV-511): the
 * landing class wins only when it is a gate organ (`log.mutate`, then
 * `policy.core`) that outranks the spelled one, so resolving a path can move a
 * write to a stricter class and never to a looser one.
 */
function stricterOrganSurface(spelled: string | null, landed: string | null): string | null {
  const rank = (surface: string | null): number =>
    surface === "log.mutate" ? 0 : surface === "policy.core" ? 1 : surface === null ? 3 : 2;
  return rank(landed) <= 1 && rank(landed) < rank(spelled) ? landed : spelled;
}

/** One path a read tool's call names, and where it leads. */
interface ReadTarget {
  /** The target, absolute and resolved from the hook's own directory. */
  file: string;
  /** The target exactly as the harness spelled it, for the reason text. */
  declared: string;
}

/** What a gated read tool call asks for: its classes, its bytes, its headline. */
interface ReadGate {
  /** The class of every path the call names that takes one, each once: the strictest decides. */
  classes: string[];
  /** What the read-scope test found for each path outside the scope. */
  notes: string[];
  payload: Record<string, unknown>;
  summary: string;
}

/**
 * What a read tool asks for, or `null` when it is not a question at all
 * (APRV-347).
 *
 * `null` twice over, and the two cases are different:
 *
 * - the tool names NO path. `Glob` and `Grep` default to the workspace, which
 *   is inside the gate root by construction, so the call keeps the
 *   not-a-gated-tool `allow` it has always been answered with. A path the
 *   harness did not send is not a path this runtime may invent;
 * - EVERY path the tool names is an ordinary one INSIDE the scope. An ordinary
 *   read of the workspace is the most common tool call a session makes, and
 *   routing it anywhere near the log would make the transparency log a database
 *   (SPEC.md §2).
 *
 * Everything else is one gated question with the RESOLVED path bound, because
 * the resolved path is the fact: a harness-supplied `~/dev/muse/../other/x`, or
 * a symlink inside the root pointing out of it, must not be able to describe
 * itself as in scope (SPEC.md §11.1, self-reported fields never reduce
 * scrutiny).
 *
 * ## Every path the call names is judged
 *
 * A call can name several ({@link namedPaths}), and which of them the tool
 * reads is the tool's own business. Each is judged as it is alone: a credential
 * read ({@link credentialReads}) is `account.credential`, inside the scope
 * included, and any other path outside the scope is
 * `read.file.out_of_scope`. The call takes every class any of them does. The
 * headline and the payload's `file` are the first credential's, else the first
 * path's outside the scope, so an approver is asked about the path that raised
 * the question. A directory answered yes because the walks ran past their caps
 * leads only when no path is a credential for certain.
 *
 * A call binds where each path it names lands ({@link boundFiles}), so a grant
 * holds for those places and no others. A call whose every path lands at `file`
 * alone needs no list.
 */
function readToolGate(
  toolName: string,
  toolInput: Record<string, unknown>,
  roots: readonly string[],
  cwd: string,
): ReadGate | null {
  const named = namedPaths(toolInput);
  const landed = named.map((declared) => ({ declared, landing: landingPaths(spelledAbsolute(cwd, declared)) }));
  const credentials = credentialReads(landed, cwd);
  // A credential read is that class alone. A directory answered so because the
  // call's walks ran past their caps answers for the scope as well.
  const secret = new Set(credentials.filter(({ capped }) => !capped).map(({ declared }) => declared));
  const outside = roots.length === 0 ? [] : named.filter((declared) => !secret.has(declared)).flatMap((declared) => outOfScopeRead(declared, roots, cwd) ?? []);
  const lead = credentials.find(({ capped }) => !capped) ?? credentials[0] ?? outside[0];
  if (lead === undefined) return null;
  const credential = credentials.length > 0;
  const { file } = lead;
  const files = new Set(named.map((declared) => absolute(declared, cwd))).size;
  const { description: _, ...input } = toolInput;
  return {
    classes: [...(credential ? ["account.credential"] : []), ...(outside.length > 0 ? [READ_OUT_OF_SCOPE_CLASS] : [])],
    notes: outside.map((target) => readScopeNote(target, roots)),
    // The binding bytes name the RESOLVED path as well as the tool's own input,
    // so an approver reads where the data actually comes from and a grant over
    // one spelling cannot be spent on another.
    payload: {
      tool: toolName,
      rule: credential ? "credential" : "read-scope",
      file,
      ...boundFiles(landed.map(({ landing }) => ({ stated: file, places: landing.paths }))),
      input,
    },
    summary: `${files === 1 ? toolName : `${toolName} (${String(files)} files named)`} ${file} (${credential ? "credential" : "outside the read scope"})`,
  };
}

/** The target, when it is outside the read scope; `null` when it is inside. */
function outOfScopeRead(declared: string, roots: readonly string[], cwd: string): ReadTarget | null {
  // FAIL CLOSED on an unresolvable path (the task's AC1, and SPEC.md §11.1):
  // a target nothing on this disk can place is a target nothing can say is
  // inside the scope, so it is out of it.
  const resolved = resolvedReadTarget(declared, cwd);
  if (resolved !== null && isInReadScope(resolved, roots)) return null;
  return { file: resolved ?? absolute(declared, cwd), declared };
}

/** A path a call names, and where it lands ({@link landingPaths}). */
interface LandedName {
  declared: string;
  landing: { paths: string[]; unknown: boolean };
}

/**
 * The paths among `landed` that a read tool reads a credential through
 * (APRV-445 refutation, B2), in the order named: the Hermes home's `.env` and
 * `auth.json`, and the approval home's vault, keys and environment map.
 */
function credentialReads(landed: readonly LandedName[], cwd: string): (ReadTarget & { capped: boolean })[] {
  // APRV-445 recheck SF2(e, f): judged through realpath, so a symlinked
  // parent cannot launder the path, and a directory of credentials handed to a
  // read tool (a search, a glob, a grep) is gated as the credentials are.
  // APRV-511 fix round 3 (M(L5c-1)): in both readings, lexical and kernel, so
  // `<ws>/p/../.op.env` with `p` a symlink into the home is judged where the
  // read lands; an unknowable landing (`/proc/self/cwd/…`) is a credential read.
  // Recheck 3 (SF1a): only a directory that holds credentials (a home root, an
  // approval home, a home's `approval/`, or a directory under a home holding a
  // credential file); `skills/`, `workspace/` and the like are ordinary.
  // A guard: either name reading (`name-fold.ts`) makes it a credential read.
  const paths = [...new Set(landed.flatMap(({ landing }) => landing.paths))];
  const plain = new Set(paths.filter((path) => eachNameReading(() => isCredentialPath(path) || holdsCredentials(path)).some((credential) => credential)));
  const { reaching, capped } = reachingPaths(paths.filter((path) => !plain.has(path)), searchedHomes(process.env));
  return landed.flatMap(({ declared, landing }) => {
    const file = landing.paths.find((path) => plain.has(path) || reaching.has(path)) ?? (landing.unknown ? absolute(declared, cwd) : null);
    if (file !== null) return [{ file, declared, capped: false }];
    const past = landing.paths.find((path) => capped.has(path));
    return past === undefined ? [] : [{ file: past, declared, capped: landed.length > 1 }];
  });
}

/** The verdict note for a gated read: what was asked for, and against what. */
function readScopeNote(gated: ReadTarget, roots: readonly string[]): string {
  return `read-scope: ${gated.declared} resolves to ${gated.file}, which is outside the read scope (${renderReadRoots(roots)})`;
}

/** The headline for a tier: the qualifier first, the touch after it. */
function summaryFor(tier: FileTier, toolName: string, file: string): string {
  if (tier.worktree !== null) {
    return `branch proposal (worktree ${tier.worktree}): ${toolName} ${file}`;
  }
  if (tier.rule === PROTECTED_NAME_ELSEWHERE_RULE) {
    return `file named like a policy file, outside this gated checkout: ${toolName} ${file}`;
  }
  return `${toolName} ${file}`;
}

/**
 * The tier, in the verdict's note, so an `allow` says what it authorized.
 *
 * The elsewhere arm names the root it was decided against, because "outside the
 * gated checkout" is only readable next to which checkout that is.
 */
function fileTierNote(gated: FileTarget): string {
  if (gated.worktree !== null) {
    return `${gated.rule}: ${gated.file} is inside agent worktree ${gated.worktree}, so this is a branch proposal and the merge to the live checkout is gated separately`;
  }
  if (gated.rule === PROTECTED_NAME_ELSEWHERE_RULE) {
    return `${gated.rule}: ${gated.file} is NAMED like a policy file but sits outside the gated checkout ${gated.root ?? "(unresolved)"}, so it is not this repository's live policy; it is gated because a protected name is protected wherever it sits`;
  }
  return `${gated.rule}: ${gated.file} is the LIVE checkout's copy`;
}

/**
 * Where a hook invocation stops appending and starts waiting, for a caller that
 * shares one store with other work in the same process (APRV-427).
 *
 * `approval serve` runs many hook calls, verbs and log reads against one store
 * from one process. Its per-store lock has to cover every stretch in which a
 * hook call APPENDS (intake, the abandoned-question sweep, register, request,
 * the spend, the withdrawals) so that no other in-process writer lands between
 * a check and its append; and it must NOT cover the poll loop, where the hook
 * only reads the verified log and sleeps, or one question waiting on a human
 * holds the tenant's whole facade for as long as the human takes.
 *
 * So the loop says where it begins and ends. `enterWait` is called once, right
 * before the first poll, and after it nothing is appended until `leaveWait`
 * returns. `leaveWait` is called before every append the loop can reach (the
 * spend on a grant, a withdrawal on a failed read, at the deadline, on a throw
 * or a signal) and once more when the loop is left by any route, and it may
 * BLOCK until the caller's lock is held again. Both are idempotent pairs: the
 * hook never calls `leaveWait` without a matching `enterWait` before it.
 *
 * Absent (the CLI, the Codex bridge), both are no-ops and the invocation is
 * byte-for-byte what it was. The seam decides nothing: no verdict, record or
 * line depends on it, and the appends it brackets are compare-and-append
 * either way (SPEC.md §11.1 invariant 5). It only tells an embedding caller
 * which stretch of the call is safe to run beside other writers.
 */
export interface HookWaitSeam {
  /** The poll loop is about to start: nothing is appended until {@link leaveWait}. */
  enterWait(): void;
  /** An append follows, or the loop is over. May block until the caller's lock is held. */
  leaveWait(): void;
  /**
   * The read each poll tick makes. Omitted by every real caller, which gets
   * `readVerifiedRecords`; it exists so a test can put a torn read in front of
   * the loop without writing a torn line into a log.
   */
  pollRead?: (logPath: string) => ReadRecordsResult;
  /**
   * The clock the read of the call is timed by ({@link waitAfterRead}).
   * Omitted by every real caller, which gets `Date.now`; it exists so a test
   * can make a read slow without an input that takes seconds to read.
   */
  readClock?: () => number;
  /**
   * Whether the party this invocation answers has gone away (APRV-427 review).
   *
   * `approval serve` sets it when the HTTP client that asked disconnects. Read
   * on every poll tick, and once more after the lock is re-taken and before a
   * grant is spent: while it is set, the invocation stops waiting WITHOUT
   * spending and WITHOUT withdrawing, so the question (or its grant) is left
   * exactly as a hook-timeout inside the retry grace leaves it, for the
   * harness's retry to adopt. A grant already spent is not affected: the check
   * precedes the spend, and nothing after it looks again.
   */
  cancelled?: () => boolean;
  /**
   * What is LEFT of the harness's ceiling when this invocation begins, in
   * milliseconds, as the embedding caller measured it (APRV-427 review).
   *
   * The harness's ceiling runs from the moment the harness sent the call, not
   * from the moment this invocation began. `approval serve` may hold a call in
   * line for a thread, and for the store lock, before the hook's first line
   * runs; that time is spent out of the same budget. The caller computes the
   * remainder ONCE, admits the call on it, and hands the same number here, so
   * the hook judges, waits by and records on the request exactly what the
   * caller admitted: a call the caller let through never meets
   * `hook-harness-cap-too-short` a few milliseconds later. It can only
   * shorten the ceiling the flags give (never lengthen it), and it is omitted
   * by the CLI, where the process starts when the harness calls.
   */
  remainingCapMs?: number;
}

interface HookRun {
  /** APRV-427: the embedding caller's wait seam, or `null` from the CLI. */
  waitSeam: HookWaitSeam | null;
  logPath: string;
  options: GateOptions;
  actor: string;
  timeoutMs: number;
  intervalMs: number;
  /**
   * How long a request outlives the wait before this hook takes it back
   * (APRV-287, `--retry-grace`).
   *
   * `core/harness-wait.ts` holds the default and the reasoning. Zero withdraws
   * at the moment the wait expires, which is what the tests drive.
   */
  graceMs: number;
  /** `defaults.approval_ttl`, or `null` when the policy declares none. */
  ttlMs: number | null;
  /**
   * The ceiling this harness puts on this process, in milliseconds, or `null`
   * (APRV-423).
   *
   * The entry timeout the operator stated with `--harness-cap`, clamped to the
   * harness's own documented maximum ({@link HarnessAdapter.capCeilingMs}); or,
   * when no flag was passed, the harness's default bound
   * ({@link HarnessAdapter.capDefaultMs}, falling back to the ceiling). It is
   * written onto every request this invocation opens and read back by the gate,
   * which judges the question against the shorter of it (minus the margin) and
   * the policy's TTL — so the request ends while this process is still alive to
   * be told, and the daemon's `approval.expired` lands before the harness gives
   * up.
   */
  harnessCapMs: number | null;
  /**
   * Whether {@link harnessCapMs} came from the operator's own `--harness-cap`
   * (`true`) or was assumed from the adapter's documented defaults (`false`).
   * A refusal for a cap with no room in it says which, because the repair
   * differs: a stated cap is a real configuration to raise, an assumed one is
   * a flag the operator has not passed yet.
   */
  harnessCapStated: boolean;
  /**
   * The ceiling {@link harnessCapMs} was charged down from, or `null` where
   * nothing was charged (APRV-427 review). Wording only.
   */
  harnessCapCeilingMs: number | null;
  /** {@link HarnessAdapter.capRepair}, or `null` for the generic sentence. */
  harnessCapRepair: string | null;
  /**
   * How long THIS invocation actually waits, in milliseconds (APRV-423, third
   * review pass): `timeoutMs`, clamped to what the harness ceiling leaves after
   * the margin (`harnessCapMs - HARNESS_CAP_MARGIN_MS`) when there is one, and
   * never below zero.
   *
   * The clamp is what closes the adopted-question gap. The too-short refusal
   * fires only for a question this invocation would OPEN; an invocation whose
   * every key is adopted (a retry of bytes an earlier, correctly-capped run
   * asked about) opens nothing, so under a ceiling with no room in it (a Hermes
   * hook with no `--harness-cap`, assumed 30 s) it would have sat in its poll
   * loop for the configured wait, been killed at the ceiling, and let the call
   * proceed on any harness without `fail_closed`. Bounding the wait itself means
   * the hook always answers before the harness stops listening: a zero wait
   * reads the verified log once (so a decision already recorded is still
   * honoured) and then denies `hook-timeout`, leaving the adopted question open
   * for the retry grace exactly as a wait that ran out would. The adopted
   * question's OWN deadline is whatever was recorded when it was opened; this
   * changes nothing about it.
   */
  waitMs: number;
  /**
   * How long reading and describing this call took, in milliseconds. A read
   * slower than {@link READ_FREE_MS} shortens the wait by the rest
   * ({@link waitAfterRead}): the harness's timer started before the read did.
   */
  readMs: number;
  harness: HarnessKind;
  originApp: string;
  /** Exact native command bytes required in a Codex allow's identity update. */
  codexCommand?: string;
  /**
   * The version the hook event stated, or `null` (APRV-227).
   *
   * Carried rather than resolved here: resolving it means a `spawnSync` of
   * `<binary> --version`, and a hook process exists per gated tool call. The
   * resolution happens at the one place that is about to WRITE a record and
   * nowhere else, so the pass-through verdict and the autonomous verdict pay
   * nothing for it. See {@link registrationProvenance}.
   */
  eventVersion: string | null;
  /**
   * The channel names this policy configures, sorted (APRV-281).
   *
   * Read off the policy the caller already loaded, and used for ONE thing: the
   * line this hook prints when it appends a request, so the agent and the
   * operator watching its error stream are told where the question went. It
   * resolves nothing and reaches no verdict. An empty list is a fact worth
   * printing rather than a default to fill in: a request under a policy that
   * configures no channel is a question nothing is delivering.
   */
  channels: readonly string[];
  /**
   * The harness tool name, when the call's class came from the policy's tool
   * mapping (APRV-499). Every `execution.started` this invocation writes, the
   * policy-authorized start and the spend of a human's grant alike, carries it
   * as `harness_tool` (refutation S3).
   */
  harnessTool?: string;
}

/**
 * The provenance pair to stamp on a record this invocation is about to write,
 * or `null` when this process cannot establish one (APRV-227).
 *
 * Called at the write site and not before. `installedHarnessVersion` memoizes,
 * so a multi-class command that registers once and a session that reaches this
 * twice both pay at most one probe per process.
 */
function registrationProvenance(run: HookRun): HarnessProvenance | null {
  return harnessProvenance(run.harness, run.eventVersion);
}

/**
 * Withdraw every still-pending key this invocation OPENED (APRV-106, narrowed
 * by APRV-117).
 *
 * BEST EFFORT, always. The caller has already decided what verdict it is
 * printing; this only decides whether a human is still going to be asked about
 * it. A withdrawal that refuses is reported on stderr and changes nothing —
 * including the case that matters most, `already-decided`, which means a human
 * answered while this was running and their answer must not be touched.
 *
 * Two things narrowed under APRV-117, and both are load-bearing.
 *
 * **The timeout no longer calls this immediately.** A request keyed by payload
 * hash can be adopted by the retry, so an answer that lands after this process
 * gave up still authorizes something; retracting it at once would be throwing
 * away the very decision the human is about to make. What still calls this is
 * every path where nothing will retry: a signal, a thrown failure, an intake
 * refusal that dooms the whole command, and — since APRV-287 — a wait whose
 * retry grace has run out (see {@link withdrawAbandoned}).
 *
 * **Only keys this invocation opened.** An ADOPTED key was requested by another
 * process, and `withdraw` is requester-only by design (APRV-106 rule 1): taking
 * back a question somebody else asked is exactly the queue-clearing the gate
 * refuses. So adopted keys are never passed here.
 *
 * Returns the keys actually withdrawn, for the deny reason.
 */
function withdrawPending(
  run: HookRun,
  streams: Streams,
  keys: readonly string[],
  why: string,
  reason: WithdrawReason = "cancelled",
): string[] {
  const withdrawn: string[] = [];
  for (const key of keys) {
    const result = withdraw(run.logPath, key, run.actor, {
      ...run.options,
      reason,
      note: why,
    });
    if (result.ok) {
      withdrawn.push(key);
      continue;
    }
    if (result.code === "already-decided" || result.code === "request-withdrawn") continue;
    streams.err(
      `approval: the hook could not withdraw ${key} (${result.code}): ${result.message}\n`,
    );
  }
  return withdrawn;
}

/**
 * Pending harness requests this actor opened that nothing will ever adopt
 * (APRV-287).
 *
 * ## The state this names
 *
 * A wait that expires leaves its question open, because a decision inside the
 * policy's TTL still authorizes an identical retry (APRV-117). That is right
 * for as long as a retry is plausible and wrong afterwards: on 2026-09-06 three
 * waits expired behind a dead daemon, nothing retried them, and the requests sat
 * live until the TTL — so the daemon's restart re-delivered a dozen dead
 * questions to a phone, one message each. The grace window
 * (`core/harness-wait.ts`) is where the two readings meet: inside it the
 * question is live for the retry, past it the asker is gone.
 *
 * ## What it will not name
 *
 *  - **A request another actor opened.** `withdraw` is requester-only by design
 *    (APRV-106 rule 1), so the filter is the same fact stated before the call:
 *    taking back somebody else's question is the queue-clearing the gate
 *    refuses.
 *  - **The bytes this invocation is asking about.** `keepHash` is this
 *    invocation's payload hash, and a request carrying it is the question this
 *    process is adopting or waiting on. Sweeping it would be a hook withdrawing
 *    its own live question.
 *  - **Anything but a live `approval.requested`.** The state is derived through
 *    `requestState` from the verified records the caller already read, so a
 *    decided, expired or already withdrawn request is never touched.
 *  - **A request younger than the wait plus the grace**, measured from the
 *    `approval.requested` record's own runtime-assigned timestamp.
 *
 * Nothing here appends: the caller decides what to do with the list, and the
 * append happens through {@link withdrawPending} like every other withdrawal on
 * this surface.
 */
function abandonedRequests(
  run: HookRun,
  records: EventRecord[],
  now: string,
  keepHash: string | null,
): { actionKey: string; cls: string; ageMs: number }[] {
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) return [];
  const limit = abandonedAfterMs(run.timeoutMs, run.graceMs);
  const found = new Map<string, { actionKey: string; cls: string; ageMs: number }>();
  for (const record of records) {
    if (record.event !== "approval.requested") continue;
    if (record.actor !== run.actor) continue;
    // APRV-445. Under `approval serve` the hook and `propose` act as ONE actor,
    // and a proposal's request is harness-executed too, so without this every
    // proposal pending past the hook's wait plus grace (minutes) would be swept
    // as abandoned by the next gated tool call, days before its TTL.
    if (isProposalTask(record.task)) continue;
    const key = record.action_key;
    if (typeof key !== "string" || key.length === 0) continue;
    const payload = payloadOf(record);
    if (payload["execution"] !== "harness") continue;
    if (keepHash !== null && payload["payload_hash"] === keepHash) continue;
    const at = Date.parse(record.ts);
    if (Number.isNaN(at) || nowMs - at < limit) continue;
    if (requestState(records, key, now, run.ttlMs).state !== "requested") continue;
    const cls = payload["class"];
    found.set(key, {
      actionKey: key,
      cls: typeof cls === "string" ? cls : "(no class)",
      ageMs: nowMs - at,
    });
  }
  return [...found.values()];
}

/** Minutes, for a sentence a human reads. */
function minutesText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 1) return `${String(minutes)}m`;
  return `${String(Math.max(1, Math.round(ms / 1000)))}s`;
}

/**
 * Take back every question this actor opened that the grace window has run out
 * on (APRV-287).
 *
 * Best effort, exactly as {@link withdrawPending} is: a withdrawal that refuses
 * changes nothing, and `already-decided` — a human answering while this ran —
 * is passed over in silence there. Returns the keys actually withdrawn.
 */
function withdrawAbandoned(
  run: HookRun,
  streams: Streams,
  records: EventRecord[],
  now: string,
  keepHash: string | null,
  only: readonly string[] | null = null,
): string[] {
  const abandoned = abandonedRequests(run, records, now, keepHash).filter(
    (entry) => only === null || only.includes(entry.actionKey),
  );
  if (abandoned.length === 0) return [];
  return withdrawPending(
    run,
    streams,
    abandoned.map((entry) => entry.actionKey),
    `no retry adopted this question within ${minutesText(abandonedAfterMs(run.timeoutMs, run.graceMs))} of the hook's wait opening it (APRV-287); the asking tool call is gone, so the request is taken back rather than left for a listener to re-deliver`,
    "timeout",
  );
}

/**
 * Spend every grant this verdict rests on, once each (APRV-117).
 *
 * A harness grant mints no token, so the record that it was used has to be
 * written deliberately: `consumeHarnessGrant` appends one `execution.started`
 * per key, through compare-and-append, and refuses `already-executed` if
 * anything spent it first. Called ONLY immediately before an `allow`, so a
 * verdict of deny spends nothing.
 *
 * Returns `null` on success, or the refusal that stopped it. A multi-class
 * command can consume its first key and fail on its second; the result is a
 * DENY with the first grant spent, which costs one extra prompt on the retry
 * and authorizes nothing. The reverse ordering — allow first, record later —
 * would trade that for a grant the harness used and the log never saw, so the
 * cheap failure is the correct one.
 *
 * `hash` is the binding the caller already computed over the bytes this verdict
 * is about (APRV-146). The gate requires it and compares it against what the
 * human answered: the same value keyed the carryover that found these grants, so
 * presenting it states, at the spend, the fact the match was made on.
 *
 * Steps since APRV-478: each key is spent through {@link spendUnderLock}, so a
 * wait for the log's lock is a yield and the shared pause before the spend
 * ({@link BEFORE_SPEND}) is taken there, immediately before each append.
 *
 * **A multi-key spend pauses before every key, deliberately.** A signal that
 * lands after the first key is spent and before the second is dispatched at the
 * second key's pause: the call blocks with the first key's `execution.started`
 * already recorded (before the signal) and the rest unspent. That is the same
 * outcome as a spend that fails on a later key, above: a recorded start for a
 * call the harness does not run, a grant that costs one more prompt, and
 * nothing authorized. The alternative, spending the later keys with no pause,
 * would make each later key's lock wait synchronous again, and a signal there
 * would be held through starts recorded AFTER it and answered with an allow.
 * Recording nothing after the signal and blocking is the stricter of the two.
 * An atomic spend of every key at once needs a gate operation that does not
 * exist; this is the residue the SPEC hunk names for a multi-class call.
 */
function* consumeGrants(
  run: HookRun,
  keys: readonly string[],
  hash: string,
  /**
   * This invocation's own task id (APRV-200). The gate compares it against the
   * task the request record carries and records `grant_origin: "direct"` only
   * when they are the same tool call; anything else records `carried`.
   */
  task: string,
): GateSteps<{ code: string; message: string } | null> {
  for (const key of keys) {
    const spent = yield* spendUnderLock(run.logPath, run.options.append, (append) =>
      consumeHarnessGrant(run.logPath, key, run.actor, {
        ...run.options,
        append,
        presentedPayloadHash: hash,
        spendingTask: task,
        // APRV-499 (refutation S3): a mapped or unmapped spend names its tool.
        ...(run.harnessTool === undefined ? {} : { harnessTool: run.harnessTool }),
      }),
    );
    if (!spent.ok) return { code: spent.code, message: `${key}: ${spent.message}` };
  }
  return null;
}

/**
 * Establish, from the VERIFIED log, that every grant this verdict rests on is
 * spent and recorded — before the allow is printed (APRV-200).
 *
 * ## Why a second read
 *
 * {@link consumeGrants} appends through compare-and-append and reports what the
 * gate returned, which is the write side of §11.1 invariant 8. This is the read
 * side, and on this surface it is not redundant. Everywhere else in the runtime
 * the process that appends `execution.started` is the process that then performs
 * the side effect, so an append that returned success is an append the same
 * process is about to act on. Here the executor is the HARNESS: the hook prints
 * `allow` and a different program does the thing. What that program is authorized
 * by is not the gate's return value, which it never sees; it is the record. So
 * the record is what the hook checks, through the same verified path every
 * enforcement read in this module uses (§11.1 invariant 1), and a verdict is
 * printed only once the chain carries it.
 *
 * A failure here denies with the grant already spent. That is the fail-closed
 * direction and the same trade `consumeGrants` documents: the retry costs one
 * more prompt and authorizes nothing, where the reverse ordering would hand the
 * harness a permission the log cannot show.
 */
function verifySpent(
  run: HookRun,
  keys: readonly string[],
): { code: string; detail: string } | null {
  const read = readVerifiedRecords(run.logPath);
  if (!read.ok) {
    return {
      code: "hook-grant-unverified",
      detail: `the grant(s) for ${keys.join(", ")} were spent, but the log could not be re-read verified afterwards (${read.message}), so this hook cannot show that the record authorizing the tool call is in the chain. Nothing is allowed on an authorization the log cannot be seen to carry.`,
    };
  }
  const missing = keys.filter(
    (key) =>
      !read.records.some(
        (record) => record.event === "execution.started" && record.action_key === key,
      ),
  );
  if (missing.length === 0) return null;
  return {
    code: "hook-grant-unverified",
    detail: `the spend of ${missing.join(", ")} reported success and the verified log does not carry its execution.started; the tool call is denied rather than allowed on a record that is not there.`,
  };
}

/** A refusal the unattended guard raises, shaped like every other hook deny. */
interface UnattendedRefusal {
  code: string;
  detail: string;
}

/**
 * What the runtime must establish from the VERIFIED log before the hook lets a
 * command run with no human anywhere in the loop (APRV-139).
 *
 * The hole this closes. Until this check the hook's autonomous verdict was
 * computed from the on-disk policy alone: `loadPolicy`, `resolve`, allow. No
 * attestation, no loop-escalation, nothing appended, nothing read. Because the
 * harness — not this runtime — executes the tool call on an allow,
 * `core/execute.ts`'s own guards were never reached either, so whoever could
 * write APPROVAL.md (a merge, a second agent, a branch checkout) could
 * reclassify any class to `autonomous` and the hook would let the command
 * through. SPEC.md §11.1 says the opposite: an edited policy is inoperative
 * until a human re-attests it, and the hook is an enforcement surface like any
 * other.
 *
 * The two facts checked here are exactly the two `core/execute.ts`'s
 * supervised/autonomous branch checks before it starts one, and they are
 * checked in the same order, against a log read the same way:
 *
 *  1. the live policy bytes match the latest attestation (`core/attest.ts`);
 *  2. the task is not loop-escalated (SPEC.md §10.2, `core/loop.ts`).
 *
 * **Where a failure lands.** Both refusals are the gate's own frozen codes,
 * emitted through the `hook-gate-refused:` family, and they are the verdict the
 * gated path would have printed for these classes anyway: `core/gate.ts`'s
 * `request` checks attestation before it resolves anything, and refuses a
 * non-manual class for an escalated task. Checking here rather than there means
 * the deny costs no `task.registered` — under an unattested policy every
 * autonomous command an agent runs would otherwise append one, which is a log
 * full of registrations written under rules nobody is enforcing.
 *
 * **Only where nobody is asked.** The caller runs this when EVERY class resolves
 * non-manual. A command with a manual class keeps its existing path: escalation
 * escalates *to* manual rather than closing the task (`core/loop.ts`), and
 * refusing the human's question too would leave an escalated task with no way
 * back.
 */
function unattendedGuard(
  logPath: string,
  policyPath: string,
  task: string,
  /**
   * Records this invocation has ALREADY read and verified (APRV-214). The
   * window lookup near the top of `runHarnessHook` performs a verified read
   * before the policy is loaded, and handing its result down means the closed
   * path still costs one verified read rather than gaining a third (APRV-209).
   * `null` where that read did not happen or did not verify, and then this does
   * its own, exactly as it always did.
   */
  known: EventRecord[] | null = null,
): UnattendedRefusal | null {
  // The VERIFIED log, as every enforcement path reads it (SPEC.md §11.1): an
  // attestation or a failure streak read off unverified bytes is whatever the
  // last writer of the file wanted it to be.
  const read = known === null ? readVerifiedRecords(logPath) : { ok: true as const, records: known };
  if (!read.ok) return { code: "hook-io", detail: read.message };

  const refusal = attestationRefusal(checkAttestation(read.records, policyPath));
  if (refusal !== null) {
    return {
      code: `hook-gate-refused:${refusal.code}`,
      detail: `${refusal.message}. Until then the hook decides nothing unattended: this command would have run with no human in the loop under rules no human has vouched for.`,
    };
  }

  if (isLoopEscalated(read.records, task)) {
    return {
      code: "hook-gate-refused:loop-escalated",
      detail: `loop-escalated: task ${task} has three consecutive failed side-effecting executions and is escalated to manual (amended SPEC.md §10.2), so its unattended classes may not run. ${loopClearance("task", task)}.`,
    };
  }

  return null;
}

/** The harness loop floor for this invocation, or the read that failed. */
type FloorLookup =
  | { ok: true; floor: HarnessLoopState | null }
  | { ok: false; detail: string };

/**
 * Is this tool call floored to manual by a harness streak (APRV-145)?
 *
 * The VERIFIED log, like every other enforcement read in this module: a failure
 * streak computed off unverified bytes is whatever the last writer of the file
 * wanted it to be (§11.1 invariant 1). A log this hook cannot read fails closed
 * as a deny at the call site rather than as "no floor", because "we could not
 * establish the streak" is not "there is no streak".
 *
 * Both scopes are derived inside `core/loop.ts` from the task id this runtime
 * minted and the identity this process runs as. Nothing on the event names the
 * bucket it is counted in, which is what stops an agent shedding a streak by
 * rotating a string.
 */
function harnessFloor(
  logPath: string,
  task: string,
  actor: string,
  /** Already-verified records from this invocation's window lookup (APRV-214). */
  known: EventRecord[] | null = null,
): FloorLookup {
  if (known !== null) return { ok: true, floor: harnessLoopFloor(known, task, actor) };
  const read = readVerifiedRecords(logPath);
  if (!read.ok) return { ok: false, detail: read.message };
  return { ok: true, floor: harnessLoopFloor(read.records, task, actor) };
}

/**
 * Charge and record every class of an unattended allow (APRV-141).
 *
 * One `execution.started` per class, through `core/gate.ts`, before the allow
 * is printed. Until this, a supervised or autonomous harness verdict appended
 * nothing at all, so `core/budgets.ts` charged it nothing (`daily_actions`
 * included) and `core/audit.ts` could never sample it — under Claude Code, on
 * the path that carries most of the traffic. The comment that path used to
 * carry was right that a record per agent action fills the log; APRV-141's
 * recorded decision is that an uncharged, unsampleable majority is the worse
 * of the two, and the record is kept as small as the contract allows.
 *
 * **The order is record-then-allow, and the failure is a deny.** A verdict
 * printed before the charge landed is a command that ran outside every budget,
 * which is the hole this closes. A refusal here (a budget ceiling, a head that
 * moved) therefore denies, and reaches the caller as the gate's own code.
 *
 * The autonomous classes are recorded with no `task.registered` behind them,
 * deliberately: `core/audit.ts` samples supervised executions only, so a
 * declaration would buy no oversight and would double the volume of exactly the
 * traffic this is trying not to drown the log in. The supervised classes are
 * registered already, by the caller, which is what makes them sampleable.
 *
 * Steps since APRV-478, for the reason {@link consumeGrants} gives: each class
 * is recorded through {@link spendUnderLock}, which takes the shared pause.
 */
function* recordUnattended(
  run: HookRun,
  task: string,
  classes: readonly string[],
  hash: string,
): GateSteps<{ code: string; message: string } | null> {
  const harnessTool = run.harnessTool;
  for (const cls of classes) {
    const started = yield* spendUnderLock(run.logPath, run.options.append, (append) =>
      startHarnessExecution(
        run.logPath,
        {
          task,
          actionKey: `${task}:${cls}`,
          cls,
          payload_hash: hash,
          ...(harnessTool === undefined ? {} : { harness_tool: harnessTool }),
        },
        run.actor,
        { ...run.options, append },
      ),
    );
    if (!started.ok) return { code: started.code, message: `${cls}: ${started.message}` };
  }
  return null;
}

/**
 * Say, on STDERR, that a question is now on a human's queue and where it went
 * (APRV-281).
 *
 * The behaviour this replaces: a gated tool call appended its request and then
 * blocked for the whole wait in complete silence, ending in a `hook-timeout` the
 * agent read as a refusal and the operator never saw coming. Nine minutes of a
 * session's clock, with no way to tell "nobody has answered yet" from "nothing
 * is even delivering this".
 *
 * **STDERR, and never stdout.** Stdout carries the verdict object the harness
 * parses (see this file's header); a second object, or any prose at all, on that
 * stream is a hook the harness cannot read. Claude Code shows stderr to the
 * operator, which is exactly the audience for this.
 *
 * **It decides nothing.** No verdict, no timeout, no record, no refusal code
 * turns on any of it. Both lines are printed after the request is appended and
 * before the poll loop starts, so the state they describe is the state that
 * exists; a probe that reported nothing (an unreadable directory, a platform
 * with no euid) simply stays quiet rather than changing what this process does.
 *
 * **The listener line names a socket, and claims only what a socket can tell
 * you.** `drawSocketUsable` is the same predicate an asker consults, and this
 * connects to nothing: a usable-looking socket therefore prints NOTHING here,
 * because a `stat` cannot establish that the far side answers. What an absent
 * or untrustworthy socket does establish is that `approval up` is not running
 * against this log in this checkout, and `approval up` is the one process that
 * both serves the channels and consumes the taps. That is worth saying: on
 * 2026-09-05 taps piled up unconsumed while hooks waited out their windows.
 */
function announceWait(
  streams: Streams,
  run: HookRun,
  waiting: readonly GatedAction[],
  expiryOf: ReadonlyMap<string, string>,
): void {
  const where =
    run.channels.length === 0
      ? "no channel (this policy configures none, so nothing is delivering the question)"
      : `channel ${run.channels.join(", ")}`;
  for (const action of waiting) {
    const adopted =
      action.origin === "adopted"
        ? " The question was already open for these exact bytes, so this tool call adopts it rather than asking a second time."
        : "";
    const at = expiryOf.get(action.actionKey);
    // Second review pass (F7): which of the two ends first decides the sentence.
    // "Open for a 5m grace" beside "expires at T+240s" was two claims about one
    // question that could not both hold; the shorter one is the one stated.
    const holdsOpen =
      at !== undefined && windowEndsBeforeGrace(run)
        ? `. The request expires at ${at}, which comes before the ${minutesText(run.graceMs)} retry grace would run out, so that is how long it stays open for a retry; a decision after it is refused rather than granted.`
        : ` and leaving the request open for a ${minutesText(run.graceMs)} retry grace.${expiryClause(at)}`;
    streams.err(
      `approval: ${action.actionKey} (${action.cls}) is waiting for a human on ${where}; a decision on the phone releases it, and this hook blocks for up to ${waitText(run)} before denying with hook-timeout${holdsOpen}${adopted}\n`,
    );
  }

  // APRV-423, third review pass. The wait is CLAMPED to what the ceiling
  // leaves (see `HookRun.waitMs`), so the runtime acts rather than warns: a
  // wait the harness would have cut short is shortened here, and the operator
  // is told once so the configured --timeout is not mistaken for the wait.
  if (run.harnessCapMs !== null && run.waitMs < run.timeoutMs) {
    streams.err(
      `approval: this hook's ${String(run.timeoutMs)}ms --timeout is longer than the ${String(run.harnessCapMs)}ms harness ceiling leaves after the ${String(HARNESS_CAP_MARGIN_MS)}ms margin, so it waits ${String(run.waitMs)}ms instead and answers before the harness stops listening. Lower --timeout, or state the real ceiling with --harness-cap.\n`,
    );
  }

  const socket = drawSocketPathFor(run.logPath);
  const listener = drawSocketUsable(socket);
  if (listener.ok) return;
  streams.err(
    `approval: no listener is running for this log (${listener.reason}: ${socket}), so the request above may sit undelivered and a decision may go unconsumed. Start the gate's ambient runtime in the checkout that owns this log: \`eval "$(approval env)" && approval up\`, which runs the daemon loop and every configured channel in one process.\n`,
  );
}

/**
 * ` The request expires at <instant> ...`, or `""` when nothing bounds it
 * (APRV-423).
 *
 * One phrasing for the three places that state the deadline — the announce
 * line, the timeout deny and the expiry deny — so an agent reading two of them
 * in one session is reading the same sentence about the same moment.
 */
function expiryClause(at: string | undefined): string {
  if (at === undefined) return "";
  return ` The request expires at ${at}, after which a decision on it is refused rather than granted.`;
}

/**
 * Does the window a capped request is judged by close before the retry grace
 * this invocation would hold the question open for? (APRV-423, second review
 * pass.)
 *
 * Both are durations measured from the `approval.requested` record's own `ts`
 * (`harnessCappedTtlMs` for the window, `abandonedAfterMs` for the grace), so
 * the comparison needs no clock. `false` for an uncapped run whatever the
 * policy's TTL: the uncapped sentences are left byte-for-byte as APRV-287 wrote
 * them, which `tests/cli-hook.test.ts`'s snapshot case depends on. Computed from
 * this invocation's own flags, so for an ADOPTED question opened under other
 * flags it is the current invocation's reading of the two windows.
 */
/**
 * `55000ms wait`, or `0ms wait (a 240000ms --timeout clamped to what the 30000ms
 * harness ceiling leaves)` when the ceiling shortened it (APRV-423, third
 * review pass). One spelling for the announce line, the lagging note and the
 * `hook-timeout` denies, so a reader is never told a wait this process did not
 * make.
 */
function waitText(run: HookRun): string {
  if (run.waitMs === run.timeoutMs || run.harnessCapMs === null) {
    return `${String(run.waitMs)}ms wait`;
  }
  return `${String(run.waitMs)}ms wait (a ${String(run.timeoutMs)}ms --timeout clamped to what the ${String(run.harnessCapMs)}ms harness ceiling leaves)`;
}

function windowEndsBeforeGrace(run: HookRun): boolean {
  if (run.harnessCapMs === null) return false;
  const window = harnessCappedTtlMs(run.ttlMs, run.harnessCapMs);
  return window !== null && window <= abandonedAfterMs(run.timeoutMs, run.graceMs);
}

/** ` (expired at <instant>)`, or `""`. The parenthetical form of the above. */
function expiryAt(at: string | undefined): string {
  return at === undefined ? "" : ` (expired at ${at})`;
}

/**
 * The gated half: find what is already open for these bytes, request whatever
 * is not, wait for the decisions, spend the grants. Returns the exit code of
 * whatever verdict it printed.
 *
 * ## Requests are keyed by bytes, not by invocation (APRV-117)
 *
 * The action key is still `hook:<session>:<tool-use id>:<class>` and is still
 * unique per invocation — what changed is that intake LOOKS for an earlier
 * request about the same `{command, cwd}` before opening a new one, matching on
 * the `payload_hash` recorded on `approval.requested`. Three outcomes per class,
 * decided by `core/gate.ts`'s `findHarnessCarry`:
 *
 *  - nothing to carry: register and request, exactly as before;
 *  - a pending request: **adopt** it — wait out the remainder of this
 *    invocation's window on somebody else's key, opening nothing. The approver's
 *    phone never shows two prompts for one command, because there is only ever
 *    one question;
 *  - an unspent grant inside the TTL: **carry** it — no wait, no prompt, and
 *    the grant is spent (once) before the allow is printed.
 *
 * ## Why the wait no longer ends in a withdrawal (APRV-106, revised)
 *
 * APRV-106 retracted the request when the wait elapsed, because a retried tool
 * call was a new request with a new key and a late tap therefore authorized
 * nothing: the human spent attention on a question whose asker had left. The
 * carryover above removes the premise. A late tap now authorizes the retry, so
 * the request stays open for the policy's TTL and the timeout says so.
 *
 * What still withdraws is every path where nothing can adopt the question: a
 * SIGTERM or SIGINT (the session is going away), a thrown failure, and an intake
 * refusal partway through a multi-class command (the command cannot proceed on
 * any retry, so the classes already opened are noise in a human's queue). The
 * signal handlers are installed for the duration of the wait ONLY, and removed
 * in `finally`: a hook process is short-lived and borrowing the harness's
 * signal disposition for longer than the loop would be a side effect nobody
 * asked for.
 */
/**
 * What the gate decided about one harness tool call, before anything is printed
 * (APRV-361).
 *
 * {@link gateHarnessCall} produces it and {@link gateAndWait} renders it in the
 * harness's own dialect. The split exists because a second caller answers in a
 * protocol rather than on stdout: `cli/codex-bridge.ts` replies
 * `{id, result: {decision}}` over the app-server's JSON-RPC connection, and it
 * has to reach that decision through the SAME classify, register, request and
 * wait this function runs. Two implementations of that sequence would be two
 * gates, and the second one would be the one nobody reviewed.
 *
 * `code` and `detail` are kept apart rather than pre-joined, because the bridge
 * records the code as a code (§11.1 invariant 7) where the hook prints the pair
 * as one reason string.
 */
export type HarnessVerdict =
  | { permission: "allow"; reason: string }
  | { permission: "deny"; code: string; detail: string }
  /**
   * No verdict (`defaults.unclassified_command: abstain`): Claude Code's own
   * permission flow decides. `code` and `detail` are the deny any other
   * renderer gives in its place.
   */
  | { permission: "abstain"; code: string; detail: string };

/**
 * The hook's own rendering of a verdict: one decision object on stdout, in the
 * dialect of the harness that asked.
 *
 * The one place a verdict becomes bytes, so the Codex guard inside
 * {@link allow} — an allow that lost its exact bound `tool_input.command` is an
 * I/O failure rather than a permission — still stands over every path.
 */
function renderVerdict(
  streams: Streams,
  adapter: HarnessAdapter,
  codexCommand: string | undefined,
  verdict: HarnessVerdict,
): number {
  // The no-verdict arm: empty stdout at exit 0 is Claude Code's "no decision".
  if (verdict.permission === "abstain" && adapter.kind === "claude-code") return EXIT_OK;
  return verdict.permission === "allow"
    ? allow(streams, verdict.reason, adapter.kind, codexCommand)
    : deny(streams, verdict.code, verdict.detail, adapter.kind);
}

export function gateHarnessCall(
  ...args: Parameters<typeof gateHarnessSteps>
): HarnessVerdict {
  return driveSync(gateHarnessSteps(...args));
}

/** {@link gateHarnessCall} as steps, for a driver that yields (APRV-473). */
function* gateHarnessSteps(
  streams: Streams,
  run: HookRun,
  classes: string[],
  /**
   * The bytes the grant binds to: `{command, cwd}` for a Bash call, the change
   * itself for a file tool (APRV-124). Whatever this is, it is what reaches the
   * approver's FULL PAYLOAD block, complete — the summary below is a headline
   * and is the only thing here that may be shortened.
   */
  payload: unknown,
  headline: string,
  /**
   * The task id this invocation acts under, minted once by the caller
   * (APRV-139) so the loop-escalation check and the registration it may lead to
   * name the same task. Deriving it twice would mint two ids whenever
   * `tool_use_id` is absent and the random fallback runs.
   */
  task: string,
  /** The history-rewrite refinement's own words, or `""` (APRV-108). */
  note = "",
  /**
   * The harness streak that floors the SIDE-EFFECTING classes of this
   * invocation to `manual` (APRV-145, narrowed by APRV-297), or `null` where
   * policy alone sent it here.
   *
   * Passed into `request` as a boolean rather than acted on here, so the floored
   * action takes the identical path a manual class takes — same records, same
   * order, same wait — and nothing below knows how it got there. What the STATE
   * adds (APRV-280) is the deny text: an agent whose commands are all suddenly
   * on the phone is owed the reason and the way out in the same breath, and
   * before APRV-280 the nine-minute wait ended in a bare `hook-timeout` that
   * said neither.
   *
   * Since APRV-297 the caller passes `null` for a command whose classes are all
   * reads, and {@link floorApplies} below carves the read classes out of a mixed
   * one, so a floor never puts a question about looking on a human's phone.
   */
  floor: HarnessLoopState | null = null,
): GateSteps<HarnessVerdict> {
  /**
   * Does the floor route THIS class to a human? (APRV-297.)
   *
   * Per class rather than per command, because a MIXED tool call is one question
   * about its side effects and no question at all about its looking. Under a
   * floor, `ls -la && mkdir build` raises the write and leaves the read to the
   * policy, so the approver sees one prompt for what the command DOES. Before
   * this the read class was raised too, and a floored session put two prompts on
   * a phone for one command, one of which nobody needed to answer.
   *
   * The command is still routed as a whole: the verdict waits on the classes
   * that were raised, and an allow covers the command.
   */
  const floorApplies = (cls: string): boolean => floor !== null && isSideEffectingClass(cls);
  const hash = payloadHash(payload);
  const summary = truncate(headline, SUMMARY_LIMIT);
  const sayAllow = (reason: string): HarnessVerdict => ({ permission: "allow", reason });
  /**
   * Every deny this function can reach, with the floor's own sentence appended
   * when a floor is what routed the command here (APRV-280). One wrapper rather
   * than a sentence bolted onto the timeout alone: a floored invocation that
   * ends in a rejection, a lapse or an I/O fault leaves the agent in exactly the
   * same place, and the operator reading the harness's error stream needs the
   * scope key either way.
   */
  const sayDeny = (code: string, detail: string): HarnessVerdict => ({
    permission: "deny",
    code,
    detail:
      floor === null
        ? detail
        : `${detail} This tool call was routed to a human by loop safety rather than by policy — loop-escalated: ${floor.scope} ${floor.key} has ${String(floor.consecutiveFailures)} consecutive failed side-effecting harness tool calls (amended SPEC.md §10.2). ${loopClearance(floor.scope, floor.key)}`,
  });

  // Intake reads the VERIFIED log, once, before anything is written: an
  // enforcement path reads nothing else (SPEC.md §11.1), and a carry decided
  // from unverified bytes would be a grant invented by whoever could write the
  // file.
  const intake = readVerifiedRecords(run.logPath);
  if (!intake.ok) return sayDeny("hook-io", intake.message);
  const intakeTs = new Date().toISOString();

  // APRV-287. Before this invocation adds a question of its own, the questions
  // earlier invocations of this actor left behind are taken back — every one
  // whose grace window has run out, and never the bytes this one is about to
  // ask about. The hook is the only writer that can do this: `withdraw` is
  // requester-only, and the requester of a harness request is this actor.
  const swept = withdrawAbandoned(run, streams, intake.records, intakeTs, hash);
  if (swept.length > 0) {
    streams.err(
      `approval: withdrew ${String(swept.length)} abandoned harness request(s) nothing retried (${swept.join(", ")}); a tap on one of them now authorizes nothing and the channel says so\n`,
    );
  }

  const actions: GatedAction[] = classes.map((cls) => {
    // APRV-410: the window this invocation is configured for bounds which
    // GRANT it may carry, so an answer that landed after the asking process
    // was gone is not adopted by a later one. The sweep above takes back the
    // pending questions; this refuses the grants that were written on questions
    // nobody was holding. The two halves are the same fact from both sides.
    const carry = findHarnessCarry(
      intake.records,
      hash,
      cls,
      intakeTs,
      run.ttlMs,
      abandonedAfterMs(run.timeoutMs, run.graceMs),
    );
    if (carry === null) return { cls, actionKey: `${task}:${cls}`, origin: "new" as const };
    return {
      cls,
      actionKey: carry.actionKey,
      origin: carry.kind === "granted" ? ("carried" as const) : ("adopted" as const),
    };
  });

  const fresh = actions.filter((action) => action.origin === "new");
  const adopted = actions.filter((action) => action.origin === "adopted");
  const carried = actions.filter((action) => action.origin === "carried");

  /**
   * The window every request this invocation opens will be judged by
   * (APRV-423): the policy's TTL, narrowed by the harness ceiling this process
   * runs under. `null` means nothing bounds it, which is a policy with no
   * `approval_ttl` under a harness that documents no maximum and an operator
   * who stated none.
   */
  const ownTtlMs = harnessCappedTtlMs(run.ttlMs, run.harnessCapMs);

  /**
   * When each waited-on key lapses, ISO-8601, for the lines this invocation
   * prints. Filled from the runtime's OWN write-boundary timestamps — the `ts`
   * on the record `request` returned, and the request record intake already
   * read for an adopted key — so a deny that names a deadline names the one the
   * gate will judge by, and no second read of the log pays for the sentence.
   *
   * CAPPED REQUESTS ONLY (APRV-423). The sentence exists to state a deadline
   * its reader cannot work out from the policy: under a harness ceiling the
   * window is neither `approval_ttl` nor the harness's own timeout, and an
   * agent told "it lapsed" with no instant has no way to tell a four-minute
   * window from the hour its policy declares. A request the policy alone bounds
   * already has its deadline stated where its reader can see it (the approver's
   * own card, `approval status`, the queue), so the hook's lines are left
   * exactly as APRV-281 and APRV-287 wrote them — which also keeps every
   * uncapped deny byte-for-byte reproducible across two invocations, the
   * property `tests/cli-hook.test.ts` pins when it compares a cold read's
   * verdict with a snapshot-resumed one.
   */
  const expiryOf = new Map<string, string>();

  // APRV-423, and the last thing checked before this invocation opens a
  // question. A ceiling at or below the margin leaves no window: the request
  // would have to lapse before the harness kills this process, and there is no
  // "before" left. Refused rather than widened, because a hook that ignored its
  // own ceiling is a hook whose question outlives its asker, which is the whole
  // failure this cap exists to end (APRV-410). Placed here rather than at the
  // top of the function so it refuses exactly the act it is about: an ADOPTED
  // question was opened by a process that cleared this check, and a CARRIED
  // grant is a human's answer that already exists.
  if (fresh.length > 0 && run.harnessCapMs !== null && !harnessCapFitsMargin(run.harnessCapMs)) {
    // Second review pass: the deny names the actions it refused for (so a reader
    // can still see which class routed this call to a human), says whether the
    // ceiling was stated or assumed, and ends with the harness's own repair
    // where the adapter has one.
    const needing = fresh.map((action) => `${action.actionKey} (${action.cls})`).join(", ");
    const origin = run.harnessCapStated
      ? "stated with --harness-cap"
      : "assumed from the harness's documented defaults because no --harness-cap was passed";
    // APRV-427 review: where time spent before this invocation was charged,
    // the operator's number is named as theirs and the remainder as what is
    // left of it, rather than reporting the remainder as what they stated.
    const source =
      run.harnessCapCeilingMs === null
        ? origin
        : `~${String(run.harnessCapMs)}ms left of the ${String(run.harnessCapCeilingMs)}ms ceiling ${origin}; the rest was spent before this hook began, waiting in approval serve's queue or for its store lock`;
    const repair =
      run.harnessCapRepair ??
      `Raise the harness entry's timeout past ${String(HARNESS_CAP_MARGIN_MS)}ms and state the real one with --harness-cap, or route this class somewhere a human is not on the critical path.`;
    return sayDeny(
      "hook-harness-cap-too-short",
      `${needing} would need a human, but this hook runs under a ${String(run.harnessCapMs)}ms harness ceiling (${source}), and a request must lapse at least ${String(HARNESS_CAP_MARGIN_MS)}ms before that ceiling so the runtime records the expiry while the harness is still listening. That leaves no window in which a human could answer, so nothing was registered, nothing was requested and no question reached a phone. ${repair}`,
    );
  }

  // Only the classes that need a new question are registered. A retry whose
  // every class carries or adopts registers no task at all — the envelope it
  // would declare already exists, under the key it is about to wait on.
  if (fresh.length > 0) {
    const envelope = {
      origin: { app: run.originApp, created_by: run.actor },
      state: "proposed",
      actions: fresh.map((action) => ({
        class: action.cls,
        summary,
        idempotency_key: action.actionKey,
        payload_hash: hash,
      })),
    };

    // APRV-227: which harness binary wrote this registration. A CALL option,
    // never a field of the envelope above — an envelope is authored by the
    // party under oversight, and this is a statement about the binary doing
    // the overseeing.
    const provenance = registrationProvenance(run);
    const registered = register(run.logPath, { task, envelope }, run.actor, {
      ...run.options,
      ...(provenance === null ? {} : { harness: provenance }),
      // APRV-499: the hook is the one caller that may declare the reserved
      // harness.tool.unmapped class.
      toolMapHook: true,
    });
    if (!registered.ok) {
      return sayDeny(`hook-gate-refused:${registered.code}`, registered.message);
    }
  }

  // `execution: "harness"` says a grant here mints no execution token. The hook
  // answers allow/deny and Claude Code runs the command; nothing ever calls
  // `approval run`, so a minted token would be a live credential with no
  // spender. It removes capability from the requester and grants none.
  //
  // APRV-106's companion field, `wait_until`, is deliberately NOT declared any
  // more. It rendered as "requester waits until 09:23 UTC" on the approver's
  // phone, and under carryover that sentence is false: an answer after this
  // invocation stops waiting authorizes the retry. With no `wait_until` the
  // channel's own line falls back to the deadline that does govern — "expires
  // HH:MM UTC", the policy's TTL — which is now exactly the truth.
  const ownKeys: string[] = [];
  for (const action of fresh) {
    const result = request(
      run.logPath,
      {
        task,
        actionKey: action.actionKey,
        cls: action.cls,
        summary,
        payload_hash: hash,
        payload: { value: payload },
        execution: "harness",
        // APRV-423. The ceiling this process runs under, recorded so the gate,
        // the daemon's sweep and every channel judge the question by a window
        // that ends before the harness kills the asker. Omitted entirely when
        // there is no ceiling to state: an absent field is the pre-APRV-423
        // shape, and the policy's TTL governs alone.
        ...(run.harnessCapMs === null ? {} : { harnessCapMs: run.harnessCapMs }),
        ...(floorApplies(action.cls) ? { loopFloor: true } : {}),
      },
      run.actor,
      run.options,
    );
    if (!result.ok) {
      // Whatever this invocation opened is retracted before the deny: a refusal
      // on the third class dooms the command on every retry too, so the first
      // two must not stand in a queue that nothing will ever adopt.
      withdrawPending(
        run,
        streams,
        ownKeys,
        `intake refused ${action.actionKey}; this command cannot proceed, so the classes already opened for it are questions nobody needs to answer`,
      );
      return sayDeny(`hook-gate-refused:${result.code}`, result.message);
    }
    if (result.record !== null) {
      ownKeys.push(action.actionKey);
      // The deadline in words, from the `ts` the runtime stamped on the record
      // it just wrote. Never from this process's own clock: a gate-typed event
      // carries the write boundary's instant (SPEC.md §11.1 invariant 2), and a
      // deny that named a deadline measured from anything else would be naming
      // a moment the gate does not judge by.
      if (ownTtlMs !== null && run.harnessCapMs !== null) {
        const lapses = Date.parse(result.record.ts);
        if (!Number.isNaN(lapses)) {
          expiryOf.set(action.actionKey, new Date(lapses + ownTtlMs).toISOString());
        }
      }
    }
  }

  // An adopted question was opened by an earlier invocation, under whatever
  // ceiling THAT one ran under, so its deadline is read off the request record
  // intake already verified rather than recomputed from this process's flags.
  for (const action of adopted) {
    const derivation = requestState(intake.records, action.actionKey, intakeTs, run.ttlMs);
    if (derivation.declared.harness_cap_ms === null) continue;
    const at = requestExpiresAt(derivation);
    if (at !== null) expiryOf.set(action.actionKey, at);
  }

  /** Every key that must be granted before this hook says yes. */
  const waitKeys = [...adopted.map((action) => action.actionKey), ...ownKeys];
  /** Every key whose grant this verdict would spend. */
  const spendKeys = [...carried.map((action) => action.actionKey), ...waitKeys];

  /** How the allow line describes where its authorization came from. */
  const provenance =
    carried.length === 0
      ? ""
      : ` (carried: ${carried.map((action) => action.actionKey).join(", ")})`;

  if (waitKeys.length === 0) {
    if (spendKeys.length === 0) {
      // Every class resolved supervised: intake recorded no request (amended
      // SPEC.md §6.3), so there is nothing to wait for and nothing to spend.
      // What there is, since APRV-141, is something to charge: the start event
      // is this execution's authorization, and the registration `fresh` just
      // wrote is what makes it a sampleable one. The shared pause before the
      // spend is taken inside (APRV-473, APRV-478).
      const charged = yield* recordUnattended(run, task, classes, hash);
      if (charged !== null) {
        return sayDeny(`hook-gate-refused:${charged.code}`, charged.message);
      }
      return sayAllow(
        `granted: ${classes.join(", ")} needs no approval under this policy${note}`,
      );
    }
    // Every gated class carried an unspent grant: a human already answered this
    // exact question about these exact bytes, and nobody is asked again.
    const failed = yield* consumeGrants(run, spendKeys, hash, task);
    if (failed !== null) {
      return sayDeny(`hook-gate-refused:${failed.code}`, failed.message);
    }
    const unverified = verifySpent(run, spendKeys);
    if (unverified !== null) return sayDeny(unverified.code, unverified.detail);
    return sayAllow(`granted: ${classes.join(", ")}${provenance}${note}`);
  }

  // Past every early return, so this is reached only where this process is
  // genuinely about to block on a human (APRV-281). The set it names is the set
  // it waits on: the keys this invocation opened, plus the ones it adopted from
  // an earlier tool call, which wait in the same silence and were the case the
  // announce would most easily have missed. A carried grant is not here because
  // nothing is waiting on it.
  announceWait(
    streams,
    run,
    actions.filter((action) => waitKeys.includes(action.actionKey)),
    expiryOf,
  );

  // A slow read has used up part of the time the harness allows this process.
  const waitLeftMs = waitAfterRead(run.waitMs, run.readMs);
  if (waitLeftMs < run.waitMs) {
    streams.err(
      `approval: reading this call took ${String(run.readMs)}ms, so the wait for a decision is ${String(waitLeftMs)}ms of its ${String(run.waitMs)}ms: the hook answers before the harness stops listening.\n`,
    );
  }
  const deadline = Date.now() + waitLeftMs;

  // APRV-427. From the first poll to the last this invocation only READS the
  // verified log and sleeps, so an embedding caller (`approval serve`) may let
  // other work on the same store run meanwhile. `leaveWait` hands the stretch
  // back before anything below appends, and once more whichever way the loop
  // is left; it is a no-op from the CLI, where there is no seam.
  let waiting = false;
  const leaveWait = (): void => {
    if (!waiting) return;
    waiting = false;
    run.waitSeam?.leaveWait();
  };

  // A signal arriving mid-wait means the session is going away: nothing will
  // retry this command, so the question this invocation opened is retracted.
  // `process.exit` is deliberate and immediate: the default disposition for
  // these signals is to die, and a handler that only withdrew would leave the
  // hook wedged in its poll loop with the harness waiting on it.
  //
  // APRV-473, APRV-475. On every `approval hook <harness>` CLI route this
  // handler gets its turn: the wait yields to the event loop between polls
  // (`driveYielding`), so a signal is dispatched within one pause of its
  // arrival instead of being held until the wait returns. It exits, so nothing
  // after it in this function runs: no poll reads the grant a human gives
  // afterwards, and nothing spends it. The synchronous callers (`commandHook`
  // in process, the Codex bridge's `decideHarnessCall`, a serve worker thread)
  // drive these steps with `driveSync`, under which this listener is
  // registered and removed without the loop ever turning, so it never runs
  // there and never writes into a stdout that is not a hook's (the bridge's is
  // a JSON-RPC channel). A serve thread's caller departing is `callerGone`.
  const onSignal = (signal: NodeJS.Signals): void => {
    leaveWait();
    // APRV-445, APRV-475. A harness tearing down may still read the verdict,
    // and on several harnesses an exit with nothing on stdout is not a block
    // (Hermes reads it as an ALLOW unless the exit is 2; Claude Code, Codex
    // and Muse read most such exits as a failed hook and run the call). So the
    // harness's own block directive goes out FIRST, in its own dialect,
    // written synchronously, before the withdrawal: the withdrawal is a
    // compare-and-append that can wait up to the lock timeout behind another
    // writer, and a harness that escalates SIGTERM to SIGKILL inside that wait
    // must already be holding the block (APRV-475 refuter). The directive does
    // not depend on the withdrawal's outcome, and a withdrawal that never lands
    // leaves the question open as a timed-out one is.
    const exitCode = writeInterruptedWait(signal, run.harness);
    try {
      withdrawPending(
        run,
        streams,
        ownKeys,
        `the requesting hook process received ${signal} while waiting; the session is ending, so no retry will adopt this request`,
      );
    } catch (cause) {
      // The withdrawal failed outright (an I/O fault inside the append). The
      // block is already on stdout: a block with the question left standing
      // is the stricter of the two outcomes this handler can still reach.
      streams.err(
        `approval: the hook could not withdraw its request after ${signal}: ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
    }
    process.exit(exitCode);
  };
  const onTerm = (): void => onSignal("SIGTERM");
  const onInt = (): void => onSignal("SIGINT");
  // Prepended: under Hermes an earlier guard (`hermesFailClosed`) listens for
  // the same signals, and this handler, which also withdraws, must answer first.
  process.prependListener("SIGTERM", onTerm);
  process.prependListener("SIGINT", onInt);

  /**
   * Has this invocation already said, on stderr, that the verified view lags
   * the requests it is waiting on (APRV-294)? Said once per invocation: the
   * poll runs every second, and a line per poll would bury the one line that
   * matters under sixty copies of itself.
   */
  let saidLagging = false;
  /** Consecutive torn-tail reads, for {@link TORN_TAIL_RETRIES}. */
  let tornReads = 0;
  /** The last whole verified view this wait read, for a torn read at the deadline. */
  let lastClean: Extract<ReadRecordsResult, { ok: true }> | null = null;
  const callerGone = (): boolean => run.waitSeam?.cancelled?.() === true;
  /** The verdict for a caller that went away: nothing spent, nothing withdrawn. */
  const sayGone = (): HarnessVerdict =>
    sayDeny(
      "hook-timeout",
      `the caller that asked went away before ${waitKeys.join(", ")} could be answered to it. NOTHING WAS SPENT AND NOTHING WAS WITHDRAWN: the question, or a grant already recorded on it, is left for a retry of this exact command in this exact directory to adopt within the ${minutesText(run.graceMs)} retry grace.`,
    );
  const pollRead =
    run.waitSeam?.pollRead ?? ((path: string): ReadRecordsResult => readVerifiedRecords(path));

  /**
   * The deny for a wait that ran out with the question left OPEN, after
   * `lead` (APRV-427 review: one builder, so every route to it says the same
   * thing). Two forms, as the second review pass (F7) fixed them: where the
   * capped window closes before the retry grace would, the sentence names the
   * expiry as what bounds the question; otherwise it names the grace and adds
   * the expiry where there is one.
   */
  const keptOpen = (lead: string, stillLagging: string): HarnessVerdict => {
    // APRV-423. The deadline the still-open question is under, named in the
    // same breath as the wait that ran out: the two are different numbers and
    // the second one is the one that decides whether a retry can still adopt
    // this question. Under a harness ceiling it is also the instant the runtime
    // will append `approval.expired` at, which is what keeps this deny and that
    // record from disagreeing about one request.
    const deadlines = waitKeys
      .map((key) => expiryOf.get(key))
      .filter((at): at is string => at !== undefined);
    const expiresAt = [...new Set(deadlines)].sort().join(", ");
    if (deadlines.length > 0 && windowEndsBeforeGrace(run)) {
      return sayDeny(
        "hook-timeout",
        `${lead} This tool call is denied and NOTHING WAS WITHDRAWN: the harness ceiling this hook runs under bounds the question, and the request(s) expire at ${expiresAt}, which comes before the ${minutesText(run.graceMs)} retry grace would run out, so that is how long they stay open. A decision inside that window authorizes a retry of this exact command in this exact directory, once; retry it after the approver answers, and the retry adopts the same question rather than asking a second one. A decision after ${expiresAt} is refused rather than granted, the runtime records the lapse as approval.expired, and a retry then asks the question fresh.${stillLagging}`,
      );
    }
    const expiresText =
      deadlines.length === 0
        ? ""
        : ` The harness ceiling this hook runs under bounds the question too: the request(s) expire at ${expiresAt}, and a decision after that is refused rather than granted — the runtime records the lapse as approval.expired.`;
    return sayDeny(
      "hook-timeout",
      `${lead} This tool call is denied and NOTHING WAS WITHDRAWN: the request(s) stay open for the ${minutesText(run.graceMs)} retry grace, and a decision inside that window authorizes a retry of this exact command in this exact directory, once.${expiresText} Retry it after the approver answers; the retry adopts the same question rather than asking a second one. Past the grace the question is taken back (approval.withdrawn, reason timeout) BY THE NEXT GATED TOOL CALL THIS ACTOR (${run.actor}) MAKES, which is the only process that may: a withdrawal is the requester's own (APRV-106), so no daemon and no channel can do it for you. Until that next call the request stays pending, and a decision that lands past the grace is recorded as a grant — it authorizes nothing, because a retry past the grace asks again rather than carrying a grant nobody was holding (APRV-410).${stillLagging}`,
    );
  };

  run.waitSeam?.enterWait();
  waiting = true;
  try {
    for (;;) {
      if (callerGone()) return sayGone();
      let read = pollRead(run.logPath);
      if (!read.ok && read.code === "log-torn-tail" && tornReads < TORN_TAIL_RETRIES) {
        if (Date.now() < deadline) {
          // Another writer's line, caught half-landed. Read again next tick;
          // see TORN_TAIL_RETRIES. Said once, like the lagging view below.
          if (tornReads === 0) {
            streams.err(
              `approval: the log's last line was incomplete when this hook read it (another writer mid-append); reading again rather than giving up on ${task}\n`,
            );
          }
          tornReads += 1;
          yield Math.min(run.intervalMs, Math.max(0, deadline - Date.now()));
          continue;
        }
        // AT the deadline (APRV-427 review). A clean read at this tick would
        // take the timeout path and leave the question open for the retry
        // grace; someone else's half-written line must not turn that into a
        // withdrawal. So the tick is judged by the last whole view this wait
        // read, and the timeout path below runs on it. Only a tail that stays
        // torn past the retries, a write nobody is going to finish, still
        // withdraws and denies.
        if (lastClean === null) {
          return keptOpen(
            `no decision on ${waitKeys.join(", ")} within the hook's ${waitText(run)}, and the log's last line was incomplete when the wait ended (another writer mid-append).`,
            "",
          );
        }
        read = lastClean;
      }
      if (!read.ok) {
        leaveWait();
        withdrawPending(
          run,
          streams,
          ownKeys,
          `the hook could not read the log while waiting on ${task}`,
        );
        return sayDeny("hook-io", read.message);
      }
      tornReads = 0;
      lastClean = read;

      const ts = new Date().toISOString();
      // Only the keys this invocation is waiting on count. Deriving the set
      // from the log again would let an empty or foreign result read as
      // "nothing pending" and fall through to allow; the verified log must show
      // every one of these keys granted before the hook says yes.
      const derived = waitKeys.map((key) => {
        const derivation = requestState(read.records, key, ts, run.ttlMs);
        // APRV-423: the deadline this read judged by, kept beside the state so
        // the verdict and the sentence that explains it come from one
        // derivation. A key whose record this view does not carry yet answers
        // `null`, and the lagging branch below is what handles that.
        if (derivation.declared.harness_cap_ms !== null) {
          const at = requestExpiresAt(derivation);
          if (at !== null) expiryOf.set(key, at);
        }
        return { key, state: derivation.state };
      });
      const states = derived.map((entry) => entry.state);

      /**
       * Keys this process ESTABLISHED exist, that this read does not carry
       * (APRV-294).
       *
       * Every key in `waitKeys` was seen in a verified read by this process:
       * `ownKeys` because `request` appended it and returned the record,
       * `adopted` because intake's verified read found the pending request it
       * is adopting. So `none` here is never the terminal fact "there is no
       * such request". A log is append-only; a request that existed does not
       * stop existing. What `none` says is that the view this read produced
       * does not yet carry a record this process holds, which is a fact about
       * the view and not about the request.
       *
       * On 2026-09-07 02:00Z, minutes after `approval log sync` replaced the
       * committed baseline and the daemon restarted, a hook read exactly this
       * and denied at once: `hook-io: the verified log does not show every
       * request as granted (states: none, none, none)`. The requests were real
       * and reached the approver's phone; the view had not caught up. Treating
       * that as terminal spends the human's answer on nothing and, since it is
       * a deny, hands the agent a refusal for a question still open.
       *
       * So a lagging key waits, exactly as `requested` waits, bounded by the
       * same timeout — and nothing here reads unverified bytes as verified,
       * which is the only response to a lag that §11.1 invariant 1 leaves open.
       * The APRV-287 withdrawal still applies at expiry, over the keys whose
       * requests the view does carry.
       */
      const lagging = derived
        .filter((entry) => entry.state === "none")
        .map((entry) => entry.key);
      if (lagging.length > 0 && !saidLagging) {
        saidLagging = true;
        streams.err(
          `approval: the verified log does not yet carry ${lagging.join(", ")} (verified head: ${
            read.head === null ? "empty" : `seq ${String(read.head.seq)}`
          }). The request(s) were appended by this hook, so this is a view that lags rather than a decision; the hook keeps waiting for the verification to catch up, up to its ${waitText(run)}. A sync or a daemon restart in the last minute is the usual cause (docs/claude-code-hook.md).\n`,
        );
      }

      if (!states.includes("requested") && lagging.length === 0) {
        // Precedence, as `approval wait` fixes it: a human's "no" outranks a
        // lapse, and both outrank "everything was granted". A withdrawal sits
        // with the refusals: it is not a decision, but it is terminal, and it
        // means this key will never be granted.
        if (states.includes("rejected")) {
          return sayDeny("hook-rejected", `a human rejected ${task}`);
        }
        if (states.includes("revoked")) {
          return sayDeny("hook-revoked", `approval for ${task} was withdrawn`);
        }
        if (states.includes("withdrawn")) {
          return sayDeny(
            "hook-withdrawn",
            `the request for ${task} was withdrawn before a decision; nothing is pending and nothing was authorized`,
          );
        }
        if (states.includes("expired")) {
          // APRV-423. WHICH deadline it lapsed at, because under a harness
          // ceiling that is not the policy's TTL and an agent told only "it
          // lapsed" would read a four-minute window as an hour-long one that
          // somehow failed. The runtime, not this hook, appends the
          // `approval.expired` record: `decide` materialises it the moment a
          // late tap is refused, and the daemon's sweep materialises it on its
          // own cadence. A hook never writes one.
          const lapsed = derived
            .filter((entry) => entry.state === "expired")
            .map((entry) => `${entry.key}${expiryAt(expiryOf.get(entry.key))}`);
          return sayDeny(
            "hook-expired",
            `the request for ${task} lapsed before a decision (${lapsed.join(", ")}). A decision arriving now is refused rather than granted, and the runtime records the lapse as approval.expired; run the command again to ask the question fresh.`,
          );
        }
        if (states.every((state) => state === "granted")) {
          // The grants are spent before the allow is printed, so this exact
          // command cannot ride the same authorization twice.
          //
          // APRV-473, APRV-478. `consumeGrants` turns the event loop before it
          // spends: once per retry while another writer holds the log's lock,
          // and once more (`BEFORE_SPEND`) immediately before each append. A
          // signal that arrived while this read ran, or while the spend waited
          // for the lock, is dispatched there, to the handler above, which
          // blocks, withdraws (a no-op now the request is decided, refused
          // `already-decided`) and exits. The grant is then left unspent rather
          // than recorded as the start of a call the harness gave up on.
          leaveWait();
          // Looked at again now the lock is held: re-taking it may have waited,
          // and a caller that left meanwhile must not have its grant spent on a
          // verdict nobody will receive. The retry is who spends it.
          if (callerGone()) return sayGone();
          const failed = yield* consumeGrants(run, spendKeys, hash, task);
          if (failed !== null) {
            return sayDeny(`hook-gate-refused:${failed.code}`, failed.message);
          }
          const unverified = verifySpent(run, spendKeys);
          if (unverified !== null) return sayDeny(unverified.code, unverified.detail);
          return sayAllow(`granted: ${task} (${classes.join(", ")})${provenance}${note}`);
        }
        // Not a wait outcome: the log disagrees with itself about keys this
        // process is waiting on. Nothing is retracted, because the state that
        // would justify retracting is the state that could not be established.
        //
        // A BACKSTOP since APRV-294, and deliberately kept. `none` no longer
        // reaches here (it waits, above) and every remaining state is either
        // terminal and answered above or `granted`, so this is unreachable
        // through today's `RequestState`. It stands for the state a later
        // member of that union would arrive as: an outcome this function has no
        // reading for denies rather than allows.
        return sayDeny(
          "hook-io",
          `the verified log does not show every request for ${task} as granted (states: ${states.join(", ")})`,
        );
      }

      if (Date.now() >= deadline) {
        // APRV-117, narrowed by APRV-287. The request stays open for the RETRY
        // GRACE: a decision inside that window authorizes the retry of this
        // exact command in this exact directory, once, and withdrawing at the
        // first expiry would discard the answer the human is about to give.
        // Past the grace nobody is coming back for it, and a question nothing
        // will adopt is taken back rather than left for a restarted listener to
        // re-deliver.
        leaveWait();
        const withdrawn = withdrawAbandoned(run, streams, read.records, ts, null, ownKeys);
        // APRV-294: a wait that ends with the view still short of its own
        // requests says so. The deny is the same deny — the wait ran out — and
        // the repair is different from a queue nobody answered: the log this
        // hook reads is behind the log it wrote to, and `approval log verify`
        // in the checkout that owns it is where that is established.
        const stillLagging =
          lagging.length === 0
            ? ""
            : ` The verified view still does not carry ${lagging.join(", ")}, which this hook appended: the request(s) exist and the view is behind, so check the log that owns them (\`approval log verify\`, \`approval status\`) rather than reading this as an unanswered question.`;
        if (withdrawn.length > 0) {
          return sayDeny(
            "hook-timeout",
            `no decision on ${waitKeys.join(", ")} within the hook's ${waitText(run)}, and the ${minutesText(run.graceMs)} retry grace has run out: ${withdrawn.join(", ")} WAS WITHDRAWN (reason timeout). A tap on it now authorizes nothing and the channel says so. Run the command again to ask the question fresh.${stillLagging}`,
          );
        }
        return keptOpen(
          `no decision on ${waitKeys.join(", ")} within the hook's ${waitText(run)}.`,
          stillLagging,
        );
      }
      yield Math.min(run.intervalMs, Math.max(0, deadline - Date.now()));
    }
  } catch (cause) {
    // The thrown path. `commandHarnessHook` turns this into an ordinary
    // deny. Unlike the timeout, this process cannot say what state it left
    // behind, so the question it opened is retracted rather than left standing
    // on a failure nobody diagnosed.
    leaveWait();
    withdrawPending(
      run,
      streams,
      ownKeys,
      `the requesting hook process failed while waiting (${cause instanceof Error ? cause.message : String(cause)})`,
    );
    throw cause;
  } finally {
    leaveWait();
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
  }
}

// ===========================================================================
// The completion counterpart (APRV-145)
// ===========================================================================

/**
 * The hook event names that report a tool call's OUTCOME rather than ask about
 * it, from `docs/claude-code-hook.md`'s pinned contract.
 *
 * `PostToolUseFailure` is listed because Claude Code splits the report in two:
 * a tool call that failed outright fires it instead of `PostToolUse`, and a
 * counterpart that only knew the success event would record the completions and
 * silently drop every failure, which is the one direction §11.1 invariant 4
 * forbids.
 */
const POST_TOOL_EVENTS: readonly string[] = ["PostToolUse", "PostToolUseFailure"];

/**
 * Every line the counterpart can print, closed and machine-readable (§11.1
 * invariant 7).
 *
 * A post-execution hook cannot deny anything — the tool has already run — so
 * none of these is a verdict, and every one of them prints an EMPTY STDOUT: a
 * decision object on that stream would be a second answer about a command the
 * harness already ran. The line goes to stderr instead.
 *
 * ## The exit code decides whether anybody reads that line (APRV-303)
 *
 * Claude Code's hooks reference states it plainly: stderr from a hook that
 * exits 0 "goes to the debug log only, never the transcript, and Claude never
 * sees it", and a post-execution hook that exits 2 has its stderr shown, since
 * there is nothing left to block. So a refusal reported at exit 0 is a refusal
 * nobody receives, which is how 22052 unreported starts accumulated on this
 * project's own log without a single visible complaint.
 *
 * Therefore: {@link POST_TOOL_REPORTED} exits 0, because a counterpart that
 * landed is not news; every other code exits {@link POST_TOOL_SURFACE_EXIT},
 * because every other code means the outcome of a tool call was not recorded
 * and somebody has to know. Neither exit is a verdict, and neither blocks
 * anything.
 */
export const POST_TOOL_CODES = [
  /** One or more counterparts were appended. */
  "post-tool-reported",
  /** The event names no tool-use id, so no task id can be reconstructed. */
  "post-tool-unidentified",
  /** The tool is not one this hook gates, so no start exists to close. */
  "post-tool-not-gated",
  /**
   * The outcome could not be read from the event by the pinned set of readings,
   * so NOTHING was appended. Recording a failure nobody observed trips an
   * escalation on noise, and recording a completion nobody observed clears one
   * on nothing.
   */
  "post-tool-unreadable-outcome",
  /** No log where the hook was pointed; the hook is a writer, never an initializer. */
  "post-tool-log-unreachable",
  /** The gate refused the append; its own frozen code follows a colon. */
  "post-tool-gate-refused",
  /** Malformed input, or a filesystem fact that stopped the report. */
  "post-tool-io",
] as const;

export type PostToolCode = (typeof POST_TOOL_CODES)[number];

/** The one code that means the counterpart landed, and the one that exits 0. */
const POST_TOOL_REPORTED = "post-tool-reported";

/**
 * The exit code that makes a post-execution hook's stderr visible (APRV-303).
 *
 * It is the number Claude Code's hook protocol reserves for "show this line",
 * and on this one path it means exactly that. It is NOT `EXIT_USAGE`, whose
 * meaning in `cli/exit-codes.ts` is a malformed invocation: the harness hooks
 * speak the harness's protocol on both streams already (stdout carries a
 * decision object no other verb prints), and the exit code is the third field
 * of that same protocol. Nothing branches on it inside this runtime.
 */
const POST_TOOL_SURFACE_EXIT = 2;

/**
 * One machine-readable line on stderr. Never a verdict, and never blocking.
 *
 * Exit 0 for the report that landed, {@link POST_TOOL_SURFACE_EXIT} for every
 * other code, so that a report which did NOT land is seen rather than written
 * to a debug log nobody opens (see {@link POST_TOOL_CODES}).
 */
function report(
  streams: Streams,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
): number {
  streams.err(
    `${JSON.stringify({ approval: { hook: "post-tool-use", code, detail, ...extra } })}\n`,
  );
  return code === POST_TOOL_REPORTED ? EXIT_OK : POST_TOOL_SURFACE_EXIT;
}

type OutcomeReading =
  | { ok: true; outcome: "completed" | "failed" }
  | { ok: false; detail: string };

/**
 * Read a tool call's outcome off the reporting event, by a CLOSED set of
 * readings.
 *
 * ## THE EVENT NAME IS THE OUTCOME (APRV-303)
 *
 * The reading this replaces was written against a payload Claude Code does not
 * send. It asked for `tool_response.type` and accepted `text`, `base64` or
 * `error`, which is the shape of an API content block. What the event actually
 * carries under `tool_response` is the TOOL'S OWN structured output, verbatim,
 * and the hooks reference says so in as many words. From the shipped
 * declarations in `@anthropic-ai/claude-code/sdk-tools.d.ts`:
 *
 * - `BashOutput` has `stdout`, `stderr`, `interrupted`, `isImage` and no `type`;
 * - `FileEditOutput` (Edit, MultiEdit) has `filePath`, `oldString`,
 *   `newString`, `structuredPatch` and no `type`;
 * - `FileWriteOutput` (Write) does have `type`, whose values are `create` and
 *   `update`;
 * - `NotebookEditOutput` has no `type` and an optional `error` string.
 *
 * So the old reading matched NOTHING a Claude Code session emits, and every
 * successful tool call was reported unreadable and appended nothing. Measured
 * on this project's own log on 2026-09-07: 22062 harness starts, 10 reports,
 * and of the reports the `agent:claude-code` actor filed, nine were failures
 * and none was a completion. The §10.2 streak became a ratchet that only ever
 * counts up, so every long session escalated itself to manual and stayed there.
 *
 * The contract that IS true is the one the reference states about the events
 * themselves. `PostToolUse` "runs immediately after a tool completes
 * successfully". `PostToolUseFailure` runs "when a tool that started executing
 * fails". Claude Code fires exactly one of the two, neither of them when a
 * permission decision stopped the call before it ran. The event name is
 * therefore the whole reading, and it is the reading with the best provenance
 * available here: it is the harness saying which of its own two code paths ran,
 * rather than this process inferring an outcome out of a body of text.
 *
 * ## The refinements, and their direction
 *
 * Two readings of `tool_response` sit on top, and BOTH of them only ever move
 * the answer away from "completed" (§11.1 invariant 4: a field the reporting
 * side authors may raise scrutiny and never lower it):
 *
 * - `interrupted: true` (`BashOutput`) is UNREADABLE. A command a person
 *   interrupted neither completed nor failed on its own terms; counting it a
 *   failure trips an escalation on somebody's ctrl-C, and counting it a
 *   completion clears a streak on a command that never finished.
 * - `type: "error"`, or a non-empty `error` string (`NotebookEditOutput`, and
 *   the MCP error result the reference names) is a FAILURE, whatever the event
 *   name claimed.
 *
 * Unreadable means append nothing, and that is the safe answer in both
 * directions at once. A failure nobody observed would trip an escalation on
 * noise, and a control that trips on noise is one operators learn to silence
 * (§8 makes this argument about timestamp anomalies). A completion nobody
 * observed would clear a streak on nothing. Appending nothing leaves the path
 * exactly as vacuous as it was before this verb existed, for that tool, and
 * manufactures neither. Since APRV-303 the unreadable arm also SAYS SO on a
 * stream somebody reads (see {@link report}).
 *
 * NOTHING OF THE TOOL'S OUTPUT IS READ. Only the shape: the event name, and
 * whether two enumerated fields are present and what kind of value they hold.
 * No text from any of them reaches the log or this function's return.
 */
/**
 * Muse's outcome, which it actually sends (APRV-350).
 *
 * The shell tool's `tool_response` is a JSON STRING, not an object, carrying
 * `exit_code`, `terminal_status`, `output` and `truncated`. The generic reader
 * above would see a string, find neither `interrupted` nor `error` on it, and
 * call every command completed — including the ones that failed. So Muse gets
 * its own reading, and it is the richer one: this harness sends both facts
 * Codex lacks.
 *
 * `terminal_status` leads because it distinguishes a command that ran from one
 * that was killed or timed out; `exit_code` decides the rest. Anything this
 * cannot read is UNREADABLE rather than assumed complete, which appends nothing
 * and leaves the path as vacuous as it was — the same choice the generic reader
 * makes, for the same reason. Nothing of `output` is read.
 */
function readMuseReportedOutcome(input: HookInput): OutcomeReading {
  const raw = input.toolResponseRaw;
  // The file tools answer with an object (`filePath`, `structuredPatch`) and
  // the read tools with a plain string of file content. Neither carries an
  // outcome, and the event name is the only fact available for them.
  if (typeof raw !== "string") {
    return { ok: true, outcome: "completed" };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    // A non-JSON string is a read tool's content. It says nothing about
    // success, and the event fired at all, so the event name stands.
    return { ok: true, outcome: "completed" };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: true, outcome: "completed" };
  }
  const fields = body as Record<string, unknown>;
  const status = fields["terminal_status"];
  if (typeof status === "string" && status !== "completed") {
    // `aborted`, `timed_out`, and whatever else Meta adds: a command that did
    // not finish on its own terms neither completed nor failed, exactly as an
    // interrupt does not.
    return {
      ok: false,
      detail: `terminal_status is ${JSON.stringify(status)}, so the command neither completed nor failed on its own terms`,
    };
  }
  const exitCode = fields["exit_code"];
  if (typeof exitCode === "number") {
    return { ok: true, outcome: exitCode === 0 ? "completed" : "failed" };
  }
  return { ok: true, outcome: "completed" };
}

/**
 * Hermes's outcome, read off `post_tool_call` where the event carries one
 * (APRV-398).
 *
 * The envelope's result field is read for its SHAPE only, exactly as the generic
 * reader reads Claude Code's: an `exit_code` decides a shell call, an `error`
 * string or an `error` flag decides anything, and a result this cannot read is
 * UNREADABLE rather than assumed complete. Nothing of the tool's output text is
 * read, and nothing from it reaches the log.
 *
 * Unreadable is the safe answer in both directions at once and the reasoning is
 * the generic reader's own: a failure nobody observed trips an escalation on
 * noise, and a completion nobody observed clears a streak on nothing. Appending
 * neither leaves the path as vacuous as it was before this adapter existed, for
 * that call.
 *
 * A POST EVENT ON THIS HARNESS IS NOT EVIDENCE THE TOOL RAN, which APRV-415's
 * probe established and which changes what the missing-result case may conclude.
 * `post_tool_call` fired 29ms after an exit-2 deny, and it fired again after the
 * armed hang was refused at the 300s cap: Hermes reports the end of its own
 * dispatch, not the end of an execution. So an envelope this reader cannot read
 * is UNREADABLE rather than complete. The event name is Hermes saying its
 * `post_tool_call` code path ran and nothing more, and crediting a completion on
 * that alone would clear a failure streak (amended SPEC.md §10.2) on a call that
 * may have been blocked. A blocked call usually has no `execution.started` to
 * close, because the pre half appended nothing; the case this protects is the one
 * where the pre half ALLOWED and something later in Hermes's own executor —
 * `approvals.mode`, a guardrail, a tool-scope check — stopped the call anyway.
 */
function readHermesReportedOutcome(input: HookInput): OutcomeReading {
  // A shell result arrives as an object on this harness (`tool_input` is an
  // object throughout its contract), so the generic object reader is the right
  // shape; a string result says nothing about success and says so below.
  const response = input.toolResponse;
  if (response === null) {
    return {
      ok: false,
      detail:
        "the post_tool_call event carries no readable result, and on this harness a post event is not evidence the tool ran: it fires for a blocked call and after a refused timeout, so nothing here says the execution completed or failed",
    };
  }
  if (response["interrupted"] === true || input.interrupted) {
    return {
      ok: false,
      detail:
        "the tool call was interrupted, so it neither completed nor failed on its own terms; an interruption is somebody stopping the session rather than a loop to escalate or a recovery to credit",
    };
  }
  const exitCode = response["exit_code"] ?? response["exitCode"] ?? response["returncode"];
  if (typeof exitCode === "number") {
    return { ok: true, outcome: exitCode === 0 ? "completed" : "failed" };
  }
  const errorText = response["error"];
  if (
    response["error"] === true ||
    response["status"] === "error" ||
    (typeof errorText === "string" && errorText.length > 0)
  ) {
    return { ok: true, outcome: "failed" };
  }
  // A result object the harness DID attach, naming neither an exit code nor an
  // error: read as a completion, which is the generic reader's own precedent. The
  // residual is stated rather than hidden — if a blocked call turns out to carry a
  // result object of this shape, this line credits a completion that did not
  // happen, and the repair is one more key here once a capture names it.
  return { ok: true, outcome: "completed" };
}

function readReportedOutcome(input: HookInput, adapter: HarnessAdapter): OutcomeReading {
  if (adapter.kind === "codex") return readCodexReportedOutcome(input);
  if (adapter.kind === "hermes") {
    if (input.hookEventName !== HERMES_POST_TOOL_EVENT) {
      return {
        ok: false,
        detail: `hook_event_name is ${
          input.hookEventName === null ? "absent" : JSON.stringify(input.hookEventName)
        }, which is not the event this adapter reports an outcome for (${HERMES_POST_TOOL_EVENT})`,
      };
    }
    return readHermesReportedOutcome(input);
  }
  if (adapter.kind === "muse") {
    if (input.hookEventName !== "PostToolUse") {
      return {
        ok: false,
        detail: `hook_event_name is ${
          input.hookEventName === null ? "absent" : JSON.stringify(input.hookEventName)
        }, which is not the event this adapter reports an outcome for (PostToolUse)`,
      };
    }
    return readMuseReportedOutcome(input);
  }
  const event = input.hookEventName;
  if (event !== "PostToolUse" && event !== "PostToolUseFailure") {
    return {
      ok: false,
      detail: `hook_event_name is ${
        event === null ? "absent" : JSON.stringify(event)
      }, which is neither of the two events this adapter reports an outcome for (PostToolUse, PostToolUseFailure)`,
    };
  }
  const response = input.toolResponse;
  // The one thing that unreads an event of either name. `PostToolUseFailure`
  // carries `is_interrupt` for the same fact and no `tool_response` at all, so
  // both spellings are checked and neither is trusted to say anything else.
  if (response?.["interrupted"] === true || input.interrupted === true) {
    return {
      ok: false,
      detail:
        "the tool call was interrupted, so it neither completed nor failed on its own terms; an interruption is somebody stopping the session rather than a loop to escalate or a recovery to credit",
    };
  }
  if (event === "PostToolUseFailure") return { ok: true, outcome: "failed" };
  const errorText = response?.["error"];
  if (
    response?.["type"] === "error" ||
    (typeof errorText === "string" && errorText.length > 0)
  ) {
    return { ok: true, outcome: "failed" };
  }
  return { ok: true, outcome: "completed" };
}

/**
 * The abstain is believed only of the ATTESTED policy, read ONCE
 * (`defaults.unclassified_command: abstain`). `read` is the policy file's bytes
 * read for this check; the attestation is checked on those bytes, and they must
 * parse to exactly the policy the decision was made under (`loaded`), so a file
 * swapped between the two reads refuses rather than abstaining under rules
 * nobody attested. `null` means the abstain stands.
 */
export function abstainPolicyRefusal(
  loaded: Extract<ReturnType<typeof loadPolicyText>, { ok: true }>,
  read: { path: string; bytes: Buffer } | null,
  records: EventRecord[],
): { code: string; detail: string } | null {
  const changed = {
    code: "hook-policy-unavailable",
    detail: "the policy file changed while this call was being decided, so the policy that abstains cannot be shown to be the attested one; nothing was appended, and a retry is decided against the file as it then stands",
  };
  if (read === null || read.path !== loaded.source.path) return changed;
  const again = loadPolicyText(read.path, read.bytes.toString("utf8"));
  if (!again.ok || JSON.stringify(again.policy) !== JSON.stringify(loaded.policy)) return changed;
  const refusal = attestationRefusal(checkAttestationOfBytes(records, read.bytes));
  if (refusal === null) return null;
  return {
    code: `hook-gate-refused:${refusal.code}`,
    detail: `${refusal.message}. Until then the hook does not abstain: \`defaults.unclassified_command\` is read only from the attested policy.`,
  };
}

/**
 * Whether the pre-execution half ABSTAINED on this call
 * (`defaults.unclassified_command: abstain`), asked again of the same inputs:
 * a Claude Code Bash command with a no-rule segment beside reads only, every
 * class autonomous, under the attested policy read once. Any other answer is
 * false, so the missing start is reported as it always was.
 */
function abstainedEarlier(
  flags: Record<string, string | boolean>,
  cwd: string,
  input: HookInput,
  adapter: HarnessAdapter,
  logPath: string,
): boolean {
  if (adapter.kind !== "claude-code" || input.toolName !== adapter.shellTool) return false;
  const { root, options } = hookScope(flags, cwd);
  const read = readHookPolicyBytes(options, cwd);
  if (read === null) return false;
  const load = loadPolicyText(read.path, read.bytes.toString("utf8"));
  if (!load.ok || load.policy.defaults?.unclassified_command !== "abstain") return false;
  const described = describeToolCall(
    // A report after the tool has run: no call waits on this read, so no
    // harness ceiling shortens its deadline.
    describeDeadlineMs(),
    input,
    adapter,
    load.policy.protected_paths ?? [],
    cwd,
    resolveReadRoots(cwd, policyRootOf(load, root), load.policy.read_scope?.roots),
    load.policy,
    true,
    execGateOf(adapter, load.policy),
    resolveWriteScope(cwd, policyRootOf(load, root), load.policy),
  );
  if (described.kind !== "gated" || described.abstain === undefined) return false;
  if (!described.classes.every((cls) => resolvePolicy(load, cls).autonomy === "autonomous")) return false;
  const records = readVerifiedRecords(logPath);
  return records.ok && abstainPolicyRefusal(load, read, records.records) === null;
}

/**
 * The post-execution half of `approval hook <harness>` (APRV-145).
 *
 * It closes the delegated `execution.started` records the pre-execution half
 * wrote for this same tool call, so that the harness scopes of amended
 * SPEC.md §10.2 have a failure signal to accrue at all. Everything that makes
 * that safe lives in `core/gate.ts`'s `finishHarnessExecution`; what lives here
 * is the reading of the event and nothing else.
 */
function runPostToolUse(
  flags: Record<string, string | boolean>,
  streams: Streams,
  cwd: string,
  input: HookInput,
  actor: string,
  adapter: HarnessAdapter,
): number {
  if (
    input.toolName !== adapter.shellTool &&
    !adapter.fileTools.includes(input.toolName) &&
    // APRV-347: a read tool MAY have had a start written for it (one outside
    // the scope), so it belongs in this set. A read inside the scope wrote
    // nothing, and the close below finds no start and says so in its own words.
    !adapter.readTools.includes(input.toolName) &&
    // APRV-445: a tool the rule table gated wrote a start like any other.
    toolRuleOf(adapter, input)?.kind !== "gated" &&
    // APRV-499: an unclaimed tool the policy maps, or one it records or asks
    // about as unmapped, wrote a start too. So did any unclaimed tool whose
    // policy no longer loads or is not the attested one, as far as this half
    // can tell, so that one goes on to the close, which finds the start or says
    // there is none. Only an ATTESTED policy that loads and leaves the tool
    // outside the gate keeps this answer (fix round 1, refutation B1).
    (!unclaimedTool(adapter, input) || unclaimedUngated(flags, cwd, input.toolName))
  ) {
    return report(
      streams,
      "post-tool-not-gated",
      `${input.toolName} is not a gated tool, so no execution.started was ever written for it`,
    );
  }
  if (input.toolUseId === null) {
    // The pre-execution half falls back to random bytes when the harness names
    // no tool-use id, and those bytes are not recoverable from this event. The
    // start stands, unclosed, and is counted in the coverage row of
    // `approval status` rather than closed against a guess.
    return report(
      streams,
      "post-tool-unidentified",
      "the event carries no tool_use_id, so the task id the pre-execution hook minted cannot be reconstructed; nothing was appended",
    );
  }

  // APRV-311. The id the pre-execution half minted for this same call, derived
  // here from the same two native fields it derived it from. It rides the
  // unreadable arm so that the line naming a start nobody closed also names
  // WHICH start: on Codex that arm is the only arm, and a diagnostic that
  // cannot be joined to an `execution.started` leaves an operator grepping a
  // log for a record they cannot identify. It is the correlation and nothing
  // more — no outcome is read, inferred, or appended on this path.
  const task =
    adapter.kind === "codex"
      ? codexBinding(input, cwd).task
      : `hook:${input.sessionId}:${input.toolUseId}`;

  const reading = readReportedOutcome(input, adapter);
  if (!reading.ok) {
    return report(
      streams,
      "post-tool-unreadable-outcome",
      `${reading.detail}; nothing was appended`,
      { task },
    );
  }

  const { logPath, root } = hookScope(flags, cwd);
  if (!existsSync(logPath) && !existsSync(dirname(logPath))) {
    return report(
      streams,
      "post-tool-log-unreachable",
      `no log at ${logPath}; the hook writes to an existing log and never creates one. Run \`approval init\` in ${root}`,
    );
  }

  const finished = finishHarnessExecution(
    logPath,
    {
      sessionId:
        adapter.kind === "codex" ? codexBinding(input, cwd).finishSessionId : input.sessionId,
      toolUseId:
        adapter.kind === "codex" ? codexBinding(input, cwd).finishToolUseId : input.toolUseId,
      outcome: reading.outcome,
      // The one member of the closed set at v0.1. It names the untrusted
      // reporter and reduces nothing.
      reportedBy: "post-tool-use",
    },
    actor,
  );
  if (!finished.ok) {
    // `defaults.unclassified_command: abstain`: the pre-execution half gave no
    // verdict and wrote no start, so this report has nothing to close and says
    // nothing, exactly as that half did.
    if (finished.code === "not-delegated" && abstainedEarlier(flags, cwd, input, adapter, logPath)) {
      return EXIT_OK;
    }
    return report(
      streams,
      `post-tool-gate-refused:${finished.code}`,
      finished.message,
      { task },
    );
  }
  return report(
    streams,
    POST_TOOL_REPORTED,
    `recorded ${reading.outcome} for ${String(finished.records.length)} delegated execution(s) of ${finished.task}`,
    { task: finished.task, outcome: reading.outcome, appended: finished.records.length },
  );
}

/** The verb body, wrapped by {@link commandHarnessHook}'s try/catch. */
// ===========================================================================
// The open window (APRV-214)
// ===========================================================================

/**
 * What this tool call is asking for: the classes, the binding bytes, the
 * headline, and whatever the refinements had to say.
 *
 * One site, shared by the gated path and the bypass path (APRV-214). The window
 * suspends the POLICY, never the classification, so both paths must answer
 * "what is this command" identically; two copies of this block would be two
 * answers waiting to diverge.
 */
type ToolDescription =
  | {
      kind: "gated";
      classes: string[];
      payload: unknown;
      headline: string;
      notes: string[];
      /**
       * The classified segments, on the shell path only (APRV-193). A file edit
       * has none, and needs none: the sandbox requirement is about commands
       * that RUN, and an edit runs nothing.
       */
      segments?: readonly ClassifiedSegment[];
      /**
       * The harness tool name, when the class came from the policy's tool
       * mapping (APRV-499), so the start record can say which tool ran.
       */
      harnessTool?: string;
      /**
       * `defaults.unclassified_command: abstain` on Claude Code: a Bash command
       * with a no-rule segment whose every OTHER segment is a read. `classes`
       * are those reads; the call goes through every check the autonomous path
       * runs, and gives NO verdict where that path would allow and record.
       * `code` and `detail` are the deny it gives anywhere else, today's.
       */
      abstain?: { code: string; detail: string };
      /**
       * What kind of call this is, for the refusal record (APRV-545), where it
       * is not what the tool name says: a program bound by its hash
       * (`exec_code`) or a Codex patch (`patch`). Absent means `shell` for the
       * adapter's shell tool and `native_tool` for any other.
       */
      callKind?: CallKind;
    }
  /**
   * A tool call this hook does not gate at all. `unclaimed` marks the
   * not-a-gated-tool answer for a call the adapter's tables leave to the
   * policy (APRV-499), which a caller may let through only under an attested
   * policy (see {@link unclaimedStanding}).
   */
  | { kind: "allow"; reason: string; unclaimed?: true }
  /**
   * The classifier could not read it, or the input was malformed. `bound`
   * (APRV-545) is what the call was, where the classifier got that far: the
   * value the hook binds for it, its kind, and the segments and classes it
   * had. Read by the refusal record only; no verdict reads it.
   */
  | {
      kind: "deny";
      code: string;
      detail: string;
      bound?: { value: unknown; callKind: CallKind; segments: readonly ClassifiedSegment[]; classes: readonly string[] };
    };

/**
 * The longest this hook spends describing one tool call before it refuses it
 * (`hook-deadline`). Well under the shortest harness limit it runs under
 * (Claude Code's default is 60 s), because a hook that is killed there is a
 * call that proceeds. Describing an ordinary call takes milliseconds.
 */
export const DESCRIBE_DEADLINE_MS = 15_000;

/**
 * An environment variable that SHORTENS {@link DESCRIBE_DEADLINE_MS}, in
 * whole milliseconds. It can never lengthen it: a longer deadline is the
 * unsafe direction, and the environment is not the place to choose it.
 */
export const DESCRIBE_DEADLINE_ENV = "APPROVAL_HOOK_DESCRIBE_DEADLINE_MS";

/**
 * What a known harness ceiling must still leave after the read: the time this
 * process spends outside it (starting, reading the policy and the log, writing
 * the answer), measured at about 0.4 s on a busy machine.
 */
export const DESCRIBE_CAP_MARGIN_MS = 2_000;

/**
 * The deadline for describing one call: {@link DESCRIBE_DEADLINE_MS}; under a
 * known harness ceiling, the ceiling less {@link DESCRIBE_CAP_MARGIN_MS} where
 * that is shorter (a quarter of the ceiling when even the margin does not
 * fit); and {@link DESCRIBE_DEADLINE_ENV} where it is shorter still.
 *
 * The ceiling is the harness's own hook timeout, not a number chosen here. For
 * Hermes it is `plugins.hook_callback_timeout`, 30 s unless the operator states
 * another with `--harness-cap` (`docs/hermes-hook.md`, "Two timeouts bound the
 * wait"; the Hermes adapter's `capDefaultMs` and `capCeilingMs`). So a Hermes
 * read has 15 s by default, as on every other harness, and 8 s under a stated
 * 10 s. It was a quarter of the ceiling, 7.5 s on Hermes, which refused a read
 * of ordinary size (review of 259711a6).
 *
 * The wait needs no share of the ceiling kept back here: a read slower than
 * {@link READ_FREE_MS} is taken out of the wait ({@link waitAfterRead}).
 */
export function describeDeadlineMs(harnessCapMs: number | null = null, env: NodeJS.ProcessEnv = process.env): number {
  let deadline = DESCRIBE_DEADLINE_MS;
  if (harnessCapMs !== null) {
    deadline = Math.min(deadline, Math.max(Math.floor(harnessCapMs / 4), harnessCapMs - DESCRIBE_CAP_MARGIN_MS));
  }
  const stated = env[DESCRIBE_DEADLINE_ENV];
  if (stated !== undefined && /^\d{1,9}$/u.test(stated)) deadline = Math.min(deadline, Number(stated));
  return Math.max(1, deadline);
}

/**
 * Set once a description has hit its deadline in this process. Termination
 * runs no `finally` (`core/deadline.ts`), so the classifier's own state may be
 * half written; nothing is described again here, every later call is refused
 * the same way.
 */
let describeDeadlinePassed = false;

/** A read of a call that takes no longer than this costs the wait nothing. */
export const READ_FREE_MS = 1_000;

/**
 * The wait left for a decision after a read that took `readMs`.
 *
 * The harness's own timer started when it spawned this process, and a hook it
 * kills is a call that proceeds. An operator sets `--timeout` a little under
 * the harness's timeout; a read of several seconds on top of the whole wait
 * would end after it. So a read slower than {@link READ_FREE_MS} shortens the
 * wait by the rest, down to none: the log is still read once, and the question
 * stays open for the retry grace as after any wait that ran out.
 *
 * An ordinary read takes milliseconds and changes nothing: the wait, the
 * grace and the age at which a question counts as abandoned are judged as
 * they always were.
 */
export function waitAfterRead(waitMs: number, readMs: number): number {
  return Math.max(0, waitMs - Math.max(0, readMs - READ_FREE_MS));
}

/**
 * Has a description hit its deadline in this process (or this thread: a
 * worker has its own copy of this module)? A caller that answers many calls
 * asks after each one, and stops handing calls to a thread that says yes
 * (`serve/hook-worker.ts`).
 */
export function describeDeadlineHit(): boolean {
  return describeDeadlinePassed;
}

/**
 * {@link describeToolCallNow} under this hook's own deadline: the description,
 * or a `hook-deadline` deny when it could not be made in `deadlineMs`.
 */
function describeToolCall(
  deadlineMs: number,
  ...described: Parameters<typeof describeToolCallNow>
): ToolDescription {
  // GLOB-WRITE: the listing pass ran first, under the same deadline, and
  // spent part of it. (`globListings` is the tenth argument, after the
  // write scope.)
  const listing = listingCostOf(described[9] ?? null);
  if (listing.overran) {
    describeDeadlinePassed = true;
    return {
      kind: "deny",
      code: "hook-deadline",
      detail: `this hook could not read the ${described[0].toolName} call within its own ${String(deadlineMs)}ms limit (finding the directories its write patterns glob in ran past it), so the call is refused rather than left to the harness's timeout, where a hook that is killed is a call that runs. Nothing was registered or requested. Make the call shorter, or do the same work in several calls.`,
    };
  }
  if (describeDeadlinePassed) {
    // A process that answers many calls (the Codex bridge): say what happened,
    // not that THIS call was too long.
    return {
      kind: "deny",
      code: "hook-deadline",
      detail: `an earlier call in this process outlasted the hook's own limit and was stopped part way through being read, so this process reads no further call and the ${described[0].toolName} call is refused. Nothing was registered or requested. Start the process again.`,
    };
  }
  const ran = runUnderDeadline(Math.max(1, deadlineMs - listing.spentMs), () => describeToolCallNow(...described));
  if (ran.ok) return ran.value;
  describeDeadlinePassed = true;
  return {
    kind: "deny",
    code: "hook-deadline",
    detail: `this hook could not read the ${described[0].toolName} call within its own ${String(deadlineMs)}ms limit, so the call is refused rather than left to the harness's timeout, where a hook that is killed is a call that runs. Nothing was registered or requested. Make the call shorter, or do the same work in several calls.`,
  };
}

function describeToolCallNow(
  input: HookInput,
  adapter: HarnessAdapter,
  protectedPaths: readonly ProtectedPathEntry[],
  cwd: string,
  readRoots: readonly string[] = [],
  /**
   * The loaded policy whose `tools` mapping and `defaults.unmapped_tool` an
   * unclaimed call is answered by (APRV-499), or `null` when there is none to
   * read (the open window over a policy that did not load).
   */
  toolPolicy: Policy | null = null,
  /**
   * May an unclaimed call the policy leaves outside the gate be described as
   * "not a gated tool"? (APRV-499 fix round 1, refutations B1 and S1.) The
   * closed path passes `true` and checks the attestation on the allow it gets
   * back. The open window passes `true` only for an attested policy that
   * loads; otherwise an unclaimed call is described under
   * `harness.tool.unmapped`, so the bypass RECORDS it rather than letting it
   * run unrecorded on the word of a file nobody vouched for.
   */
  ungatedAllowed = true,
  /**
   * What the policy opens of `exec.code` (APRV-510). Closed by default, which
   * is every answer this function gave before the class existed. The closed
   * path passes {@link execGateOf} the loaded policy; the open window passes
   * it closed, because opening the class is a policy statement and a window
   * suspends the policy.
   */
  execGate: ExecCodeGate = closedExecCodeGate("silent"),
  /**
   * The write scope the loaded policy asks for (design v4). The open window
   * passes the loaded policy's too: a window suspends the policy's ANSWER,
   * not what a write is, so the bypass record names the class it bypassed.
   */
  writeScope: WriteScopeContext = WRITE_SCOPE_OFF,
  /**
   * GLOB-WRITE: the hook's directory listings, or `null` (strict).
   * The tenth argument: {@link describeToolCall} reads its cost there.
   */
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): ToolDescription {
  // APRV-510. A Hermes `execute_code` call, first, because it is claimed by the
  // rule table below and must never be described by it: the rule table binds
  // the whole `tool_input`, and this call's input is a program.
  if (adapter.kind === "hermes" && input.toolName === HERMES_EXECUTE_CODE_TOOL) {
    if (!execGate.executeCode) {
      return {
        kind: "deny",
        code: HERMES_EXECUTE_CODE_REFUSAL,
        detail: executeCodeRefusal(execGate.closed === "window" ? "window" : "unhooked"),
      };
    }
    const bound = bindExecuteCode(input.toolInput, payloadHash(input.toolInput));
    if (!bound.ok) return { kind: "deny", code: bound.code, detail: bound.detail };
    return {
      kind: "gated",
      classes: ["exec.code"],
      payload: bound.payload,
      headline: bound.headline,
      notes: bound.notes,
      callKind: "exec_code",
    };
  }
  if (adapter.kind === "codex" && input.toolName === "apply_patch") {
    // APRV-363. The app-server's LEGACY `applyPatchApproval` carries its change
    // as a MAP of path to change, inline on the request, and never as an
    // `apply_patch` envelope. Rendering the map into an envelope so the parser
    // below could read it would classify bytes this runtime wrote rather than
    // bytes the server sent, which is the hazard APRV-362 exists for on the
    // command side, so the map is classified as a map: by the paths it names,
    // through the same protected-path rules every other file tool uses, with
    // the change itself bound verbatim. It is described HERE rather than by the
    // caller because one describer answers "what is this call", and a caller
    // that could hand this module its own classes would be the party under
    // oversight choosing its own scrutiny (SPEC §11.1 invariant 4).
    //
    // APRV-379 widened the material this branch reads and changed nothing about
    // the reading. The ITEM-BASED API delivers the same change set as an ARRAY
    // on an earlier `item/started` frame, and the bridge correlates that frame
    // to the approval request by item id before calling in here. One describer
    // still answers the question for both APIs, which is the point: two
    // describers would be two answers to "what is this call", and the second
    // one would be the one nobody reviewed.
    const changes = codexFileChanges(input.toolInput);
    if (changes !== null) {
      const described = describeCodexFileChanges(changes, protectedPaths, cwd);
      return described.kind === "gated" ? { ...described, callKind: "patch" } : described;
    }
    const raw = readString(input.toolInput, "command");
    if (raw === null) {
      return { kind: "deny", code: "hook-io", detail: "apply_patch tool_input carries no command string" };
    }
    const parsed = parseApplyPatch(raw);
    if (!parsed.ok) return { kind: "deny", code: "hook-io", detail: parsed.detail };
    const classified = classifyApplyPatch(parsed, cwd, protectedPaths);
    if (!classified.ok) return { kind: "deny", code: "hook-io", detail: classified.detail };
    const stores = declaredStoreLandings(classified.targets.flatMap((target) => [target.absolute, target.resolved]), cwd);
    return {
      kind: "gated",
      classes: [...new Set([...classified.classes, ...stores.map((each) => each.cls)])],
      payload: { ...codexBinding(input, cwd).payload, ...boundFiles(classified.targets.map((target) => ({ stated: target.absolute, places: [target.resolved] }))) },
      headline: `apply_patch ${classified.operations.length} operation(s)`,
      notes: [
        ...classified.targets.map((target) => `${target.role} ${target.path} (${target.classes.join(", ")})`),
        ...stores.map(({ cls, path }) => `${AGENT_STORE_RULE}: the patch reaches ${path}, so it is also ${cls}`),
      ],
      callKind: "patch",
    };
  }
  if (input.toolName === adapter.shellTool) {
    const raw = readString(input.toolInput, "command");
    if (raw === null) {
      return {
        kind: "deny",
        code: "hook-io",
        detail: `${adapter.shellTool} tool_input carries no command string`,
      };
    }
    // APRV-362. A call may state the argv its command renders, and the app-server
    // bridge does, so the payload can name the words the kernel receives rather
    // than a string somebody still has to parse. Two accounts of one call that
    // disagree describe no call at all, so the disagreement is refused here
    // instead of being resolved in favour of either. `codexArgv` accepts an
    // argv only when the command splits to exactly it, which is why the only
    // reachable outcomes are "absent", "agrees" and this.
    if (adapter.kind === "codex" && codexArgvDisagrees(input.toolInput, raw)) {
      return {
        kind: "deny",
        code: "hook-io",
        detail:
          "the call states an argv that its own command string does not split to; a payload cannot bind two readings of one command, so nothing was classified",
      };
    }
    // APRV-350: the PER-CALL working directory, where the harness sends one.
    //
    // Muse's `bash` carries `workdir`, and it is the directory the command will
    // actually run in; the top-level `cwd` is the session root and the two can
    // differ. The classifier resolves relative paths against this, so binding
    // the session root instead would classify `rm -rf docs` against the wrong
    // tree. Only an ABSOLUTE value is taken: a relative `workdir` is the
    // harness describing a location this runtime cannot place, and a
    // self-reported field may not talk its way into a narrower answer
    // (SPEC §11.1), so the fallback is the value that was already trusted.
    // `null` for every adapter that declares no key, which leaves both the
    // payload and the classification EXACTLY as they were. That is not
    // defensiveness: `input.cwd` and the hook's own `cwd` are different values,
    // and a first version of this that used the envelope's `cwd` for every
    // adapter re-classified Grok's commands against a directory that does not
    // exist on disk and denied them all.
    const perCallCwd =
      adapter.shellCwdKey === undefined
        ? null
        : readString(input.toolInput, adapter.shellCwdKey);
    const shellCwd = perCallCwd !== null && isAbsolute(perCallCwd) ? perCallCwd : null;
    // Unchanged since APRV-117, deliberately: the payload is the WHOLE command
    // and the directory it runs in, so the FULL PAYLOAD block on the phone
    // carries every byte the harness will execute. Only `summary` is shortened.
    const payload = adapter.bindToolName
      ? codexBinding(input, cwd).payload
      : { command: raw, cwd: shellCwd ?? input.cwd };
    // APRV-108: a local rewrite of history this checkout never published is a
    // commit. APRV-267: a delete confined to the agent's own scratch is not a
    // decision. Both run in the hook's own cwd, after classification and never
    // inside it, and neither claims anything it cannot establish from the disk.
    // Classified against the directory the command will RUN in, not the
    // hook's own, so a relative path in the command resolves the way the shell
    // will resolve it. For every adapter without a per-call working directory
    // this is `input.cwd` or the hook's own cwd exactly as before.
    // Refuter S3. A Hermes `terminal` call with `background` or `pty` set keeps
    // a process whose stdin a later `process` call writes, outside any hash, so
    // the call is not the `exec.code` shape: any value of either key but
    // absent or `false` closes the class for it, and it keeps today's answer.
    const laterStdin =
      adapter.kind === "hermes" &&
      [input.toolInput["background"], input.toolInput["pty"]].some(
        (value) => value !== undefined && value !== false,
      );
    const callGate = laterStdin ? closedExecCodeGate("silent") : execGate;
    // APRV-522 fix round 1 (S-1). Where the harness sends no per-call
    // directory (Claude Code), the classification stays on the hook process's
    // own cwd as above, and the credential pass ALSO judges from the
    // envelope's `cwd`: a `cd` made in an earlier Bash call can leave the
    // session's directory somewhere the hook process is not. It only adds.
    const credentialCwds =
      shellCwd === null && isAbsolute(input.cwd) && input.cwd !== cwd ? [input.cwd] : [];
    // shell-cwd: that `cwd` is where the shell stands, so every relative word
    // is judged from it too (the write pass spells it again from the gate
    // root). Where the harness should have said and did not, the shell's
    // directory is unknown: fail closed.
    const shellUnknown = shellCwd === null ? unplacedShellCwd(adapter, input) : null;
    const callScope: WriteScopeContext = {
      ...writeScope,
      ...(shellUnknown === null ? {} : { shellCwdUnknown: shellUnknown }),
      ...(shellCwd === null && adapter.kind !== "codex" && adapter.kind !== "hermes" ? { spellFromGateRoot: true } : {}),
    };
    const refined = classifyForHook(
      raw,
      protectedPaths,
      shellCwd ?? cwd,
      readRoots,
      callGate.shell,
      credentialCwds,
      adapter.kind === "claude-code" && toolPolicy?.defaults?.unclassified_command === "abstain",
      callScope,
      globListings,
    );
    const classified = refined.result;
    if (!classified.ok) {
      // APRV-510. A policy that NAMES `exec.code` without attesting custody is
      // told which line is missing, where the same command would have been an
      // `exec.code` segment with it. Every other policy keeps today's refusal,
      // byte for byte.
      if (callGate.closed === "unattested" && classified.code !== "unparseable") {
        const opened = classifyForHook(raw, protectedPaths, shellCwd ?? cwd, readRoots, true, credentialCwds, false, WRITE_SCOPE_OFF, globListings).result;
        const program = opened.ok
          ? opened.segments.find((segment) => segment.execCode !== undefined)
          : undefined;
        if (program !== undefined) {
          return {
            kind: "deny",
            code: "hook-exec-code-custody-unattested",
            detail: `${program.execCode === undefined ? "the command" : describeProgram(program.execCode)} runs a program (exec.code), and this policy names exec.code without declaring \`${EXEC_CODE_CUSTODY_KEY}\`. Opaque code is not run before the operator attests that credential custody is in place; the operator adds that line to the policy and attests it. Nothing was appended.`,
          };
        }
      }
      return {
        kind: "deny",
        code: `hook-${classified.code}`,
        detail: `${classified.detail} (segment: ${classified.segment}). Rewrite it as a command the classifier can read, or run the effect through \`approval run\` with a granted token.`,
        bound: { value: payload, callKind: "shell", segments: [], classes: [] },
      };
    }
    // `defaults.unclassified_command: abstain`. The rule: abstain ONLY when
    // every segment other than the no-rule one(s) is a read (`read`,
    // `read.*`); any other segment keeps today's deny.
    const noRule = classified.segments.find((segment) => segment.noRule !== undefined);
    const abstain =
      noRule === undefined
        ? undefined
        : {
            code: "hook-unclassified",
            detail: `${noRule.noRule ?? ""} (segment: ${noRule.text}). Rewrite it as a command the classifier can read, or run the effect through \`approval run\` with a granted token.`,
          };
    if (
      abstain !== undefined &&
      classified.classes.some((cls) => cls !== NO_RULE_CLASS && isSideEffectingClass(cls))
    ) {
      return {
        kind: "deny",
        ...abstain,
        bound: { value: payload, callKind: "shell", segments: classified.segments, classes: classified.classes },
      };
    }
    // APRV-510: a program segment is bound by its hash and length, never its
    // text, so the payload is the exec.code shape rather than `{command, cwd}`.
    // A FILE program is resolved against the directory the harness states
    // (the per-call key, else the envelope's `cwd`), never the hook process's
    // own cwd, and gets no file mode when the harness states none (fix round
    // 2, refuter N8: Claude Code declares no per-call key, and the hook's cwd
    // is a guess at where its Bash tool runs). Where the adapter declares a
    // per-call key and the call CARRIES it, that value is the only statement:
    // a relative or non-string value gets no file mode at all, never the
    // envelope's `cwd` (fix round 3, refuter S1: Muse runs `workdir: "a"` in
    // `<cwd>/a`, and the fallback hashed `<cwd>/x.py` while bash ran
    // `<cwd>/a/x.py`). The envelope's `cwd` stands only when the key is absent.
    const perCallKeyCarried =
      adapter.shellCwdKey !== undefined && Object.hasOwn(input.toolInput, adapter.shellCwdKey);
    const fileWorkdir =
      shellCwd ?? (perCallKeyCarried ? null : isAbsolute(input.cwd) ? input.cwd : null);
    const execBound = bindExecCodeCommand(
      raw,
      classified.segments,
      shellCwd ?? cwd,
      shellCwd ?? input.cwd,
      protectedPaths,
      fileWorkdir,
    );
    if (execBound !== null && !execBound.ok) {
      return { kind: "deny", code: execBound.code, detail: execBound.detail };
    }
    const classes = classified.classes.filter((cls) => cls !== GATE_SELF_CLASS && cls !== NO_RULE_CLASS);
    // APRV-445 refutation (B2, L10). The classifier matches protected paths by
    // their SEGMENTS, and a relative word carries only the segments it was
    // written with: `echo X >> .env` run in `$HERMES_HOME` names `.env`, not
    // `.hermes/.env`, and classified as a workspace write. Where the harness
    // states the per-call directory the command runs in, every relative word
    // and every write target is ALSO judged resolved against it: a write that
    // lands on an organ takes the organ's class, and a read that lands on a
    // credential takes `account.credential`. It only ever adds a class.
    if (shellCwd !== null) {
      // The write pass's own entries (design v4) are left out, so the shapes
      // line up with the classifier's segments as they did before it.
      const own = classified.segments.filter((segment) => !WRITE_LANDING_RULES.includes(segment.rule));
      for (const cls of resolvedPathClasses(raw, own, shellCwd, protectedPaths, readRoots)) {
        if (!classes.includes(cls)) classes.push(cls);
      }
    }
    if (adapter.kind === "codex") {
      // The pure shell classifier sees each segment independently. Preserve
      // Codex hook organs when an earlier simple `cd` changes the directory or
      // when the hook itself runs inside an organ directory by resolving every
      // later side-effecting segment's words from the effective directory.
      const possibleCwds = new Set([cwd]);
      for (const segment of classified.segments) {
        const parsedWords = commandSegmentWords(segment.text)?.[0];
        if (parsedWords?.bin === "cd" && parsedWords.args.length !== 1) {
          return {
            kind: "deny",
            code: "hook-io",
            detail: "Codex Bash cwd changes must use exact `cd <directory>` with no additional words",
          };
        }
        if (
          parsedWords?.bin === "cd" &&
          (parsedWords.args[0] === "-" ||
            (!isAbsolute(parsedWords.args[0] ?? "") &&
              parsedWords.args[0] !== "." &&
              parsedWords.args[0] !== ".." &&
              !(parsedWords.args[0] ?? "").startsWith("./") &&
              !(parsedWords.args[0] ?? "").startsWith("../")))
        ) {
          return {
            kind: "deny",
            code: "hook-io",
            detail: "Codex Bash cwd changes must name an absolute path, `.`, `..`, `./...`, or `../...`; OLDPWD and CDPATH-dependent operands are unsupported",
          };
        }
        if (isSideEffectingClass(segment.class)) {
          for (const possibleCwd of possibleCwds) {
            const cwdSegments = possibleCwd.split(/[/\\]+/u);
            // Both name readings (`name-fold.ts`), each class judged.
            const cwdClasses = eachNameReading(() =>
              cwdSegments.map(foldNameExact).includes(".codex")
                ? "policy.core"
                : protectedPathClass(possibleCwd, protectedPaths),
            );
            for (const cwdClass of cwdClasses) if (cwdClass !== null && !classes.includes(cwdClass)) classes.push(cwdClass);
            for (const word of parsedWords === undefined ? [] : [parsedWords.bin, ...parsedWords.args]) {
              for (const cls of protectedPathClasses(resolvePathSegments(possibleCwd, word), protectedPaths)) {
                if (!classes.includes(cls)) classes.push(cls);
              }
            }
          }
        }
        if (parsedWords?.bin === "cd" && parsedWords.args.length === 1) {
          // Lists and conditionals may skip a cd. Retain every prior directory
          // and add each directory the cd could establish; later writes are
          // checked against their union.
          const priorCwds = Array.from(possibleCwds);
          for (const possibleCwd of priorCwds) {
            const lexical = resolvePathSegments(possibleCwd, parsedWords.args[0] ?? "");
            possibleCwds.add(lexical);
            try {
              possibleCwds.add(realpathSync(lexical));
            } catch {
              return {
                kind: "deny",
                code: "hook-io",
                detail: `Codex Bash cd target ${JSON.stringify(parsedWords.args[0])} could not be resolved`,
              };
            }
            if (possibleCwds.size > 64) {
              return {
                kind: "deny",
                code: "hook-io",
                detail: "Codex Bash command has more than 64 possible working directories",
              };
            }
          }
        }
      }
    }
    // A store's class goes last: a refusal names the first class it may not
    // run under, and an organ's is the one to name.
    const beside = classes.filter((cls) => classified.segments.some((each) => each.class === cls) && classified.segments.every((each) => each.class !== cls || each.rule === AGENT_STORE_RULE));
    for (const cls of beside) classes.push(...classes.splice(classes.indexOf(cls), 1));
    // The rule again, over the classes as they now stand (a resolved path
    // only ever adds one), and never beside a program (`exec.code`).
    if (abstain !== undefined && (execBound !== null || classes.some((cls) => isSideEffectingClass(cls)))) {
      return {
        kind: "deny",
        ...abstain,
        bound:
          execBound === null
            ? { value: payload, callKind: "shell", segments: classified.segments, classes }
            : { value: execBound.payload, callKind: "exec_code", segments: classified.segments, classes },
      };
    }
    if (execBound !== null) {
      return {
        kind: "gated",
        classes,
        payload: execBound.payload,
        headline: execBound.headline,
        notes: [...refined.notes, ...execBound.notes],
        segments: classified.segments,
        callKind: "exec_code",
      };
    }
    return {
      kind: "gated",
      classes,
      payload,
      headline: raw,
      notes: refined.notes,
      segments: classified.segments,
      ...(abstain === undefined ? {} : { abstain }),
    };
  }

  // APRV-445: the harness's own side-effecting tools, by name and arguments.
  // The payload is the whole call, so a grant binds every argument.
  const ruled = toolRuleOf(adapter, input);
  if (ruled !== null) {
    if (ruled.kind === "read") return { kind: "allow", reason: ruled.reason };
    return {
      kind: "gated",
      classes: [ruled.cls],
      payload: { tool: input.toolName, input: input.toolInput },
      headline: ruled.headline,
      notes: [],
    };
  }

  // APRV-499: a call the adapter's own tables leave unclaimed (every MCP tool
  // among them) is answered by the policy's `tools` mapping, first match wins,
  // then by `defaults.unmapped_tool`. Below the rule table and the shell, and
  // above the read and file branches only because those two never see an
  // unclaimed call: the predicate excludes them. The payload is the whole call,
  // as the rule table's is, so a grant binds every argument; only the NAME is
  // written to the log, on the start record.
  if (unclaimedTool(adapter, input)) {
    const verdict: ToolMapVerdict =
      toolPolicy === null ? { kind: "not-gated" } : toolMapVerdict(toolPolicy, input.toolName);
    if (verdict.kind === "not-gated" && ungatedAllowed) {
      return { kind: "allow", reason: `${input.toolName} is not a gated tool`, unclaimed: true };
    }
    // Refutation S4: a name the record could not carry is refused here, by
    // name, before anything is appended, rather than at the write boundary.
    if (!isRecordableToolName(input.toolName)) {
      return {
        kind: "deny",
        code: "hook-io",
        detail: `tool-name-invalid: ${JSON.stringify(input.toolName.slice(0, 80))}${input.toolName.length > 80 ? "…" : ""} is classified by the policy's tool mapping, and a tool so classified is recorded by name, which must be 1 to 256 of letters, digits, _, ., : and - (the characters a tools entry can match). Nothing was appended`,
      };
    }
    const cls = verdict.kind === "not-gated" ? UNMAPPED_TOOL_CLASS : verdict.cls;
    const note =
      verdict.kind === "mapped"
        ? `tools entry ${String(verdict.index)} (${JSON.stringify(verdict.match)}) maps ${input.toolName} to ${verdict.cls} (APRV-499)`
        : verdict.kind === "unmapped"
          ? `${input.toolName} matches no tools entry; defaults.unmapped_tool: ${verdict.mode} (APRV-499)`
          : `${input.toolName} is outside the gate only under an attested policy that loads, and this one ${toolPolicy === null ? "did not load" : "is not attested"}, so it is described as ${UNMAPPED_TOOL_CLASS} (APRV-499)`;
    return {
      kind: "gated",
      classes: [cls],
      payload: { tool: input.toolName, input: input.toolInput },
      headline: `${input.toolName} (${cls})`,
      notes: [note],
      harnessTool: input.toolName,
    };
  }

  // Before any name is resolved: a call past a cap, or whose names are not all
  // readable, is refused whole.
  const pastCap = pathsPastCap(input.toolInput) ?? unreadName(input.toolInput, adapter.readTools.includes(input.toolName));
  if (pastCap !== null) {
    return {
      kind: "deny",
      code: "hook-io",
      detail: `this ${input.toolName} call names files this hook cannot judge: ${pastCap}. Nothing was classified. Do the same work in smaller calls`,
    };
  }

  // APRV-347, above the file-tool branch because the two lists are disjoint and
  // a read is the cheaper question to answer: a read of ordinary paths inside
  // the scope, or one naming no path at all, returns `null` here and takes the
  // allow below. APRV-445 refutation (B2): a read tool naming a credential file
  // is `account.credential` wherever the file sits, inside the read scope
  // included, as the same read through the shell already was.
  if (adapter.readTools.includes(input.toolName)) {
    const read = readToolGate(input.toolName, input.toolInput, readRoots, cwd);
    if (read === null) {
      return {
        kind: "allow",
        reason: `${input.toolName} is not a gated tool`,
      };
    }
    return {
      kind: "gated",
      classes: read.classes,
      payload: read.payload,
      headline: read.summary,
      notes: read.notes,
    };
  }

  const gated = fileToolGate(input.toolName, input.toolInput, protectedPaths, cwd, writeScope);
  if (gated === null) {
    return { kind: "allow", reason: `${input.toolName} names no file, so there is nothing to gate` };
  }
  return {
    kind: "gated",
    classes: gated.classes,
    payload: gated.payload,
    headline: gated.summary,
    // The tier rides in the verdict's note as well as in the payload, so an
    // `allow` says which checkout it authorized (APRV-124).
    notes: gated.notes,
  };
}

/** Is this absolute path a directory on this disk (a link to one included)? */
function isDirectoryHere(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Why the directory the shell stands in cannot be placed from this event, or
 * `null` when it can (shell-cwd). Only for a harness whose event
 * `cwd` IS the shell's directory and that always sends it: Claude Code (and
 * the Agent SDK recipe, which fills it in), Cursor (`Shell` carries `cwd`),
 * Grok Build, and Muse when its call carries no `workdir` (its `cwd` is the
 * session root the command runs in). There an absent or relative `cwd` is a
 * malformed event, and the strict answer is to place no relative word. Muse
 * with a relative `workdir` runs in a directory no field names. An absolute
 * `cwd` that is not a directory here is placed as reported: no shell stands
 * in it, so a relative word there writes nothing this hook must name (and
 * every class from the hook's own directory stays). Codex binds its own
 * directory and Hermes refuses an unbound call before this.
 */
function unplacedShellCwd(adapter: HarnessAdapter, input: HookInput): string | null {
  if (adapter.kind === "codex" || adapter.kind === "hermes") return null;
  if (adapter.shellCwdKey !== undefined && Object.hasOwn(input.toolInput, adapter.shellCwdKey)) {
    return `the call's \`${adapter.shellCwdKey}\` is not an absolute path, so the directory the command runs in is not known`;
  }
  if (input.cwd.length === 0) return "the event carries no `cwd`, so the directory the shell stands in is not known";
  if (!isAbsolute(input.cwd)) return `the event's \`cwd\` (${JSON.stringify(input.cwd)}) is not an absolute path, so the directory the shell stands in is not known`;
  return null;
}

/**
 * The classes a shell command's PATHS take once they are resolved the way the
 * shell and the filesystem will resolve them (APRV-445 refutation B2 and L10,
 * recheck SF2 and L-e), for a harness that states the directory each call runs
 * in.
 *
 * The classifier matches organs and credentials by path SEGMENTS of the words
 * as written. A word written relative (`.env` run in `$HERMES_HOME`), through a
 * variable (`$HERMES_HOME/.env`), after a `cd`, or through a symlinked parent
 * (`h/.env` where `h -> .hermes`) carries none of the segments that matter. So
 * each path a segment touches is also judged here:
 *
 * - WRITTEN paths are the redirect targets (heredocs included) and the
 *   write-argument positions of the binaries whose writes are known (L-e):
 *   never the binary, never a word that is merely an argument. A written path
 *   resolving to an organ takes its class; one carrying a glob or a variable
 *   this hook cannot expand is `policy.core` when it lands in one of the gate's
 *   own directories ({@link gateRootKind}) or a pattern in it could name the
 *   home or an organ (recheck 3); an unexpanded `$HERMES_HOME` in a written
 *   path is `policy.core` wherever it is written from. A copy into a directory
 *   writes `<dir>/<source name>`; an extraction writes into its directory.
 * - READ paths (a read segment's arguments, `<` targets, a copy's sources) that
 *   resolve to a credential take `account.credential`, and so does a directory
 *   that holds credentials ({@link holdsCredentials}) handed to a binary that
 *   reads directories recursively (`grep -r`, `rg`, `find`, `tar`, ...).
 *   Such a reader of a word this hook cannot expand, or of a pattern it cannot
 *   expand, is `account.credential` outright (APRV-511 cred-asymmetry round
 *   2): the word may land on, or above, a home. A reader of a recursive kind
 *   that names no path walks the working directory, which is judged as its
 *   operand (round 3, N2). Any other read of such a word is judged by
 *   {@link unresolvedReadCouldNameCredential}, as spelled and with its
 *   literal prefix landed from each working directory (round 3, S1).
 *   The files a `curl`/`wget` upload or body option reads (`-T F`, `-d @F`,
 *   `--post-file F`) are read paths too, and also take the class of a
 *   protected path or organ they land on and, under a read scope, the
 *   read-scope refusal outside it (APRV-511 fix round 5).
 * - After a `cd` this hook cannot resolve, every later relative write is
 *   `policy.core` and every later relative read `account.credential`.
 * - `cd` moves the directory for the segments after it. Like the Codex arm, a
 *   `cd` may or may not have run (`||`, a failed `cd`), so the directories
 *   before and after it are both kept and every later path is judged from each.
 * - Every path is resolved through `realpath` on its deepest existing ancestor,
 *   so a symlinked parent or working directory is judged by where it lands.
 * - `$HERMES_HOME` / `${HERMES_HOME}` expand to `APPROVAL_HERMES_HOME`, else
 *   `HERMES_HOME`, from this hook process's environment; `~`, `$HOME` and
 *   `${HOME}` to `HOME`; `~+` to each working directory (and, as a quoted
 *   one, to the literal directory it names), and bash's other tilde prefixes
 *   (`~-`, the directory stack, `~name`) to the unknown variable each stands
 *   for (round 3, S2). Under `approval serve` the process is the daemon, so a
 *   hosted operator sets `APPROVAL_HERMES_HOME` there; without it, the
 *   conservative rules above apply to the unexpanded spelling.
 *
 * What stays out of reach is listed in `docs/hermes-hook.md`: inline programs
 * (`python -c`, which the classifier already refuses as opaque), `dd`/`install`
 * (unclassified, so already denied), and a recursive search of an ANCESTOR of
 * the home with a filename filter.
 *
 * It only ever adds classes. It runs in both name readings (`name-fold.ts`),
 * and every class either reading finds is added: a fold can change which
 * class a landing path takes, and both are judged.
 */
function resolvedPathClasses(
  raw: string,
  segments: readonly ClassifiedSegment[],
  cwd: string,
  protectedPaths: readonly ProtectedPathEntry[],
  readRoots: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const found: string[] = [];
  // Dollar quotes as the shell reads them and as main kept them (`eachDollarQuoteReading`): both add.
  const readings = eachDollarQuoteReading(() =>
    eachNameReading(() => resolvedPathClassesAsRead(raw, segments, cwd, protectedPaths, readRoots, env)),
  ).flat();
  for (const reading of readings) {
    for (const cls of reading) if (!found.includes(cls)) found.push(cls);
  }
  return found;
}

/** {@link resolvedPathClasses} in the current name reading. */
function resolvedPathClassesAsRead(
  raw: string,
  segments: readonly ClassifiedSegment[],
  cwd: string,
  protectedPaths: readonly ProtectedPathEntry[],
  readRoots: readonly string[],
  env: NodeJS.ProcessEnv,
): string[] {
  const found: string[] = [];
  const add = (cls: string | null): void => {
    if (cls !== null && !found.includes(cls)) found.push(cls);
  };
  // APRV-522 fix round 1 (M-A): a login-shell wrapper is classified by the
  // segments of its script, spliced in place of the wrapper, so the shapes are
  // spliced the same way and line up with the classified segments again.
  const shapes = (commandSegmentShapes(raw) ?? []).flatMap((shape) =>
    shape.script === null ? [shape] : (commandSegmentShapes(shape.script) ?? [shape]),
  );
  // Trusted as given: the operator sets it (under co-location, the control
  // plane sets it from the tenant's home), and nothing the agent writes reaches
  // this process's environment.
  const hermesHome = env["APPROVAL_HERMES_HOME"] ?? env["HERMES_HOME"] ?? null;
  const home = env["HOME"] ?? null;
  const configuredHome = hermesHome !== null && hermesHome.length > 0 ? canonicalPath(hermesHome) : null;

  /**
   * The word with the variables this hook can know expanded.
   *
   * Merge of APRV-511 and APRV-522: APRV-522's shared expansion (and its
   * `landingUnknown` for every tilde prefix it does not expand), with
   * APRV-511's spelling of bash's other tilde prefixes as the variable each
   * stands for (round 3, S2), so a caller that reads the text sees a variable.
   */
  const expand = (
    word: string,
  ): { text: string; hermesUnknown: boolean; unresolved: boolean; landingUnknown: boolean } => {
    const expanded = expandHookWord(word, env);
    const text = expanded.text.startsWith("~") ? otherTildePrefix(expanded.text) : expanded.text;
    return { ...expanded, text, unresolved: expanded.unresolved || /[$`]/u.test(text) };
  };

  // After a `cd` this hook cannot resolve (`cd $X`, `cd "$D"`, `cd -`), the
  // directory every later relative path lands in is unknown (recheck 3, SF2).
  let cwdUnknown = false;
  // APRV-511 fix round 3 (M(L5c-1)): what earlier segments of this command
  // write, link, move or delete (`changed`, the path and everything under it)
  // and extract into (`extracted`, everything under it). A `..` out of one of
  // them is unknowable, because by the time it runs it may be a symlink this
  // hook never saw (`ln -s ~/.hermes/skills k && cat k/../.op.env`).
  // After a program whose file effects this pass does not model (`git
  // checkout`, `git clone`, `npm install`, a script), any directory but a
  // working directory already reached may have become a link, so a `..` out of
  // one is unknowable too.
  const changed: string[] = [];
  const extracted: string[] = [];
  let unmodeled = false;
  const volatile = (path: string): boolean =>
    changed.some((each) => path === each || path.startsWith(`${each}/`)) ||
    extracted.some((each) => path.startsWith(`${each}/`)) ||
    (unmodeled && !landed.includes(path));
  const segmentChanged: string[] = [];
  const segmentExtracted: string[] = [];
  let segmentUnmodeled = false;
  const land = (from: string, text: string): { paths: string[]; unknown: boolean } =>
    landingPaths(spelledAbsolute(from, text), volatile);
  // APRV-511 fix round 3 (M(L5c-1)): every directory is kept in BOTH readings,
  // lexical and kernel, so a `cd k/..` through a symlink is followed to where
  // the shell actually goes as well as to where the text says.
  const cwdLanding = landingPaths(cwd);
  // `landed`: the directories reached in a reading this pass placed itself
  // (APRV-511), which is what `volatile` exempts after an unmodeled program.
  let landed = cwdLanding.paths;
  if (cwdLanding.unknown) cwdUnknown = true;
  // APRV-522 fix round 2 (path-parser differential): the directory as given,
  // too, so a later `cd ..` climbs it the way the shell's logical `cd` does.
  // Every path is judged from every entry, so the merge keeps both sides' set.
  let cwds = [...new Set([...(isAbsolute(cwd) ? [cwd] : []), ...landed])];
  const searches = shapes.length === segments.length ? searchesOf(shapes) : null;
  for (const [index, segment] of segments.entries()) {
    // What the previous segment changed is in place before this one runs.
    changed.push(...segmentChanged.splice(0));
    extracted.push(...segmentExtracted.splice(0));
    if (segmentUnmodeled) unmodeled = true;
    const shape =
      shapes.length === segments.length
        ? shapes[index]
        : shapes.find((candidate) => candidate.text === segment.text);
    if (shape === undefined) continue;
    const bin = shape.bin === null ? null : basename(shape.bin);
    const operands = shape.args.filter((arg) => !arg.startsWith("-"));
    segmentUnmodeled =
      bin !== null &&
      !EFFECT_MODELED_BINS.has(bin) &&
      (!segment.class.startsWith("read.") || segment.class === "read.vcs.remote");

    if (bin === "cd" || bin === "pushd") {
      // Fix round 2: the argv read as the shell reads it ({@link cdTarget}).
      // An assignment prefix (fix round 1, M-B), `cd -`, `pushd` with no
      // operand, zsh's stack and two-operand forms, and an operand opening
      // with `-` or `+` all leave the directory unknown.
      const target = cdTarget(bin, shape.args, shape.assignments);
      if (target.kind === "unknown") {
        cwdUnknown = true;
      } else if (target.kind === "home") {
        // A bare `cd` goes HOME.
        if (home !== null) {
          cwds = [...new Set([...cwds, home, canonicalPath(home)])];
          landed = [...new Set([...landed, canonicalPath(home)])];
        } else {
          cwdUnknown = true;
        }
      } else {
        // Round 3 (S2): `cd ~+/x` in both its readings, as a path word is.
        const spellings = tildeReadings(target.word).map((spelling) => expand(spelling));
        // Fix round 1 (M-B): an inherited CDPATH is NOT assumed here. Every
        // READ this pass judges is judged again, fail-closed on CDPATH, by
        // credentialReadLandings (classifyForHook runs it for every adapter);
        // assuming it for this pass's WRITES would make every later relative
        // write after `cd sub` `policy.core`. That write-side reading is a
        // stated limit (docs/hermes-hook.md), not a claim of this pass.
        if (spellings.some((expanded) => expanded.unresolved || hasGlobChars(expanded.text))) {
          cwdUnknown = true;
        } else {
          const next = spellings.flatMap((expanded) => cwds.map((from) => land(from, expanded.text)));
          if (next.some((landing) => landing.unknown)) cwdUnknown = true;
          const reached = next.flatMap((landing) => landing.paths);
          // A directory this command creates or replaces before the `cd`
          // runs: a later `..` out of it is unknowable as well.
          for (const path of reached) if (volatile(path) || !existsSync(path)) changed.push(path);
          // APRV-522 fix round 2: the logical landing as spelled, beside the
          // lexical and kernel ones, so a later `cd ..` climbs it logically.
          const logical = spellings.flatMap((expanded) =>
            cwds.map((from) => resolvePathSegments(from, expanded.text)),
          );
          landed = [...new Set([...landed, ...reached])];
          cwds = [...new Set([...cwds, ...logical, ...reached])];
        }
      }
      continue;
    }
    if (bin === null && shape.writes.length === 0 && shape.reads.length === 0) continue;

    const judgeWrite = (word: string): void => {
      // APRV-511 refuter M2: each word bash's brace expansion makes is a target.
      const braced = braceCandidates(word);
      if (braced === null) {
        add("policy.core");
        return;
      }
      for (const each of braced) for (const spelling of tildeReadings(each)) judgeWriteWord(spelling);
    };
    const judgeWriteWord = (word: string): void => {
      const target = expand(word);
      if (target.hermesUnknown || target.landingUnknown) {
        add("policy.core");
        return;
      }
      if (!isAbsolute(target.text) && cwdUnknown) {
        add("policy.core");
        return;
      }
      // APRV-511 (the CUSTODY recheck's M1'): a variable this hook cannot
      // expand that decides the DIRECTORY (`>> "$X/.env"`, `> "$OUT"`, `cp f
      // $D/`) may land anywhere, the home's organs included, so the write is
      // `policy.core`. A variable inside a final name after a literal prefix
      // (`out_$N.txt`) leaves the directory known and is judged below.
      if (variableDecidesDirectory(target.text)) {
        add("policy.core");
        return;
      }
      const globbed = target.unresolved || hasGlobChars(target.text);
      for (const from of cwds) {
        // APRV-511 fix round 3 (M(L5c-1)): the lexical landing and the kernel
        // one (`k/../plugins/x` with `k` a symlink lands under `k`'s target's
        // parent), each judged; the stricter class wins because both are added.
        const spelled = spelledAbsolute(from, target.text);
        const landing = landingPaths(spelled, volatile);
        if (landing.unknown) add("policy.core");
        if (!globbed) segmentChanged.push(...landing.paths);
        for (const absoluteTarget of [resolvePathSegments(spelled), ...landing.paths]) {
          if (globbed) {
            // SF3a: a pattern in any component that could name the home, the
            // approval home or an organ is an organ write; a pattern written
            // into one of the gate's own directories (SF1b) may be any file
            // there. Anywhere else it is a workspace write.
            if (globCouldNameOrgan(absoluteTarget) || writesIntoGateRoot(canonicalPath(dirname(absoluteTarget)))) {
              add("policy.core");
            }
            continue;
          }
          add(protectedPathClass(canonicalPath(absoluteTarget), protectedPaths));
        }
      }
    };
    /** A copy or move INTO a directory writes `<dir>/<basename of source>`. */
    const judgeWriteInto = (directory: string, sources: readonly string[]): void => {
      for (const source of sources) {
        const name = basename(expand(source).text);
        if (name.length === 0 || name === "." || name === "..") {
          // `cp -r stuff/. dir`: the contents land in the directory itself.
          judgeExtractInto(directory);
          continue;
        }
        judgeWrite(join(directory, name));
      }
    };
    /** An extraction or a contents-copy writes unknown names into `directory`. */
    const judgeExtractInto = (directory: string): void => {
      const target = expand(directory);
      // Merge of APRV-511 and APRV-522: a tilde prefix this hook does not
      // expand (APRV-522's `landingUnknown`, `~+` and a `~` with no HOME
      // included) lands the extraction somewhere unknown, as it does a write.
      if (target.hermesUnknown || target.landingUnknown || (cwdUnknown && !isAbsolute(target.text))) {
        add("policy.core");
        return;
      }
      if (target.unresolved) {
        // APRV-511: an extraction into a directory a variable names.
        if (/[$`]/u.test(target.text)) add("policy.core");
        return;
      }
      for (const from of cwds) {
        const landing = land(from, target.text);
        segmentExtracted.push(...landing.paths);
        if (landing.unknown || landing.paths.some((path) => writesIntoGateRoot(path))) add("policy.core");
      }
    };
    // `homeSpelled` is false only for a curl `--url` value that opens with an
    // unexpanded span (EDGEOS-BLOCK, APRV-533; {@link curlValuesNotRead}).
    const judgeRead = (word: string, recursive: boolean, homeSpelled = true): void => {
      const braced = braceCandidates(word);
      if (braced === null) {
        add("account.credential");
        return;
      }
      for (const each of braced) {
        for (const spelling of tildeReadings(each)) judgeReadWord(spelling, recursive, homeSpelled);
      }
    };
    const judgeReadWord = (word: string, recursive: boolean, homeSpelled = true): void => {
      const target = expand(word);
      // Fix round 1 (M-C): an unexpanded tilde prefix lands somewhere unknown.
      if (target.hermesUnknown || target.landingUnknown) {
        add("account.credential");
        return;
      }
      if (!isAbsolute(target.text) && cwdUnknown) {
        add("account.credential");
        return;
      }
      if (target.unresolved) {
        // APRV-511 (cred-asymmetry M1): a word this hook cannot expand is still
        // judged by what it spells. `git` is exempt from the classifier's text
        // credential rule, so this pass is git's only credential check, and
        // `git diff --no-index /dev/null $(echo ~)/.hermes/.env` (whose `$(...)`
        // the lexer leaves as the substitution sentinel) passed as `read.shell`.
        if (unresolvedReadCouldNameCredential(target.text)) add("account.credential");
        // APRV-511 (cred-asymmetry round 3, S1): the helper reads the text
        // alone, so a literal prefix that is relative (`./`, `../`, or no
        // directory at all, from a working directory inside a home) or runs
        // through a symlink to a home was never placed, although a resolved
        // word's is. The prefix is landed here from each working directory in
        // both readings, and the word is judged again with the prefix replaced
        // by each landing (and by `$HERMES_HOME` when it is the configured home).
        const { prefix, rest } = unresolvedPrefix(target.text);
        for (const from of cwds) {
          const spelled = spelledAbsolute(from, prefix);
          const landing = landingPaths(spelled, volatile);
          if (landing.unknown) add("account.credential");
          for (const landed of [resolvePathSegments(spelled), ...landing.paths]) {
            for (const spelling of landedSpellings(landed, rest, homeSpelled ? configuredHome : null)) {
              if (unresolvedReadCouldNameCredential(spelling)) add("account.credential");
            }
          }
        }
        // APRV-511 (cred-asymmetry round 2): a RECURSIVE reader (a recursive
        // search, a copy or move of a directory, an archive, a walk) of a word
        // this hook cannot expand reads everything under wherever the word
        // lands. That may be a Hermes home, a profile home, an approval home or
        // a directory above one, and the shape of the text cannot rule any of
        // them out: an unexpanded span can always hold a `/` or a `..`. So it
        // fails closed, whatever the word spells.
        if (recursive) add("account.credential");
        return;
      }
      for (const from of cwds) {
        // APRV-511 fix round 3 (M(L5c-1)): both readings, as for a write.
        const spelled = spelledAbsolute(from, target.text);
        const landing = landingPaths(spelled, volatile);
        if (landing.unknown) add("account.credential");
        for (const absoluteTarget of [resolvePathSegments(spelled), ...landing.paths]) {
          if (hasGlobChars(target.text)) {
            // SF3b: expand against the directory when it is known; otherwise a
            // pattern that could name a credential is read as one.
            // Round 2: a recursive reader of a matched directory is judged as
            // the plain spelling is (a home, or a directory holding credential
            // files), and one whose pattern cannot be expanded here fails
            // closed, as an unresolved word does.
            const candidates = expandGlob(absoluteTarget);
            if (candidates === null) {
              if (recursive || globCouldNameCredential(absoluteTarget)) add("account.credential");
            } else {
              for (const candidate of candidates) {
                const resolvedCandidate = canonicalPath(candidate);
                if (isCredentialPath(resolvedCandidate)) add("account.credential");
                else if (recursive && holdsCredentials(resolvedCandidate)) add("account.credential");
              }
            }
            continue;
          }
          const resolved = canonicalPath(absoluteTarget);
          if (isCredentialPath(resolved)) add("account.credential");
          else if (recursive && holdsCredentials(resolved)) add("account.credential");
        }
      }
    };

    /**
     * APRV-511 fix round 5 (last): a file an upload or request-body option
     * reads (`curl -T F`, `--data @F`, `-F f=@F`, `wget --post-file F`) is a
     * READ, whatever the segment's class: `curl -T ../.op.env URL` sends the
     * file `cat ../.op.env` would print. It takes the read pass's answer
     * ({@link judgeRead}: a credential, `cd`, `~`, `$HERMES_HOME`, both
     * landings), the class of a protected path or organ it lands on (as the
     * classifier's protected scan judges an absolute source), and, under a
     * read scope, the read-scope refusal for a file outside it.
     */
    const judgeUploadSource = (word: string): void => {
      judgeRead(word, false);
      const target = expand(word);
      // The read pass has already answered these with the stricter class.
      // Merge of APRV-511 and APRV-522: a word whose only unknown is a tilde
      // landing (APRV-522's `landingUnknown`) is still judged by its literal
      // spelling here, as it was before the merge; the read pass has added
      // the credential class for it already.
      if (target.hermesUnknown || /[$`]/u.test(target.text) || (!isAbsolute(target.text) && cwdUnknown)) return;
      for (const from of cwds) {
        const spelled = spelledAbsolute(from, target.text);
        const landing = landingPaths(spelled, volatile);
        for (const absoluteTarget of [resolvePathSegments(spelled), ...landing.paths]) {
          const resolved = canonicalPath(absoluteTarget);
          add(protectedPathClass(resolved, protectedPaths));
          if (readRoots.length > 0 && !isInReadScope(resolved, readRoots)) add(READ_OUT_OF_SCOPE_CLASS);
        }
      }
    };

    /** A link source: the organ or credential a planted link would be a handle on. */
    const judgeLinkSource = (source: string, linkPath: string): void => {
      const target = expand(source);
      if (target.hermesUnknown || target.unresolved) {
        add("policy.core");
        return;
      }
      for (const from of cwds) {
        const linkDir = dirname(resolvePathSegments(from, expand(linkPath).text));
        for (const base of [from, linkDir]) {
          const landing = resolvePathSegments(base, target.text);
          if (hasGlobChars(target.text)) {
            if (globCouldNameOrgan(landing) || globCouldNameCredential(landing)) add("policy.core");
            continue;
          }
          // APRV-511 fix round 3 (M(L5c-1)): and where the kernel lands it.
          const kernel = landingPaths(spelledAbsolute(base, target.text), volatile);
          if (kernel.unknown) add("policy.core");
          for (const candidate of [landing, canonicalPath(landing), ...kernel.paths]) {
            const cls = protectedPathClass(candidate, protectedPaths);
            if (cls === "policy.core" || cls === "log.mutate") add(cls);
            if (isCredentialPath(candidate)) add("account.credential");
          }
        }
      }
    };

    for (const target of shape.writes) judgeWrite(target);
    for (const source of shape.reads) judgeRead(source, false);

    // APRV-511 refuter S2: a side-effecting command run FROM inside an organ
    // directory (`git pull`, `git apply`, `npm install` in hermes-agent/; `git
    // clone x` in plugins/) rewrites the organ, as `hermes update` does. The
    // home root itself is ordinary ground (its own rules judge each path).
    if (!segment.class.startsWith("read.") && segment.class !== GATE_SELF_CLASS && !cwdUnknown) {
      for (const from of cwds) if (isOrganDirectory(from)) add("policy.core");
    }
    if (bin === "git") {
      for (const [at, arg] of shape.args.entries()) {
        for (const flag of ["--work-tree", "--git-dir"]) {
          const value = arg === flag ? shape.args[at + 1] : arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1) : undefined;
          if (value === undefined) continue;
          const dir = expand(value);
          if (dir.unresolved || dir.hermesUnknown) {
            add("policy.core");
            continue;
          }
          for (const from of cwds) {
            const landing = land(from, dir.text);
            if (landing.unknown || landing.paths.some((path) => isOrganDirectory(path))) add("policy.core");
          }
        }
      }
    }
    // APRV-511 refuter S1: a download's output is a write target.
    if (bin === "curl" || bin === "wget") {
      const outputs = fetchOutputs(bin, shape.args, shape.argFlags);
      // Fix round 3 (S(open)): an output this argv cannot place (a `#1` glob
      // name, an option word the shell may still make) may be an organ.
      if (outputs.unknown !== null) add("policy.core");
      for (const file of outputs.files) judgeWrite(file);
      for (const directory of outputs.directories) judgeExtractInto(directory);
      // Fix round 5 (last): what an upload or body option reads is a read
      // (`-` is curl's standard input, no file); a source word the text cannot
      // read is the stricter class, as the classifier already answers it.
      if (outputs.sourceUnknown !== null) add("account.credential");
      for (const source of outputs.sources) {
        if (bin === "curl" && source === "-") continue;
        judgeUploadSource(source);
      }
    }
    if ((bin === "cp" || bin === "mv" || bin === "ln" || bin === "install") && copyArgvUnknown(shape.args, shape.argFlags) !== null) {
      add("policy.core");
    }
    if (bin === null) continue;

    // `-t DIR` / `--target-directory=DIR` names the destination up front; so
    // do `-tDIR`, `-vtDIR` and `--target-dir=DIR` (APRV-511 refuter S3, recheck
    // S(open)). Every one named is judged; the first is the destination.
    // rsync's `-t` keeps times instead, so there the last operand stays the
    // destination and a word after `-t` is still judged as a write (as before).
    const flaggedDirs = copyTargetDirectories(shape.args);
    const targetDirs = bin === "rsync" ? [] : flaggedDirs;
    const targetDirFlag = (): string | null => targetDirs[0] ?? null;

    if (WRITE_EVERY_OPERAND.has(bin)) {
      for (const operand of operands) judgeWrite(operand);
    } else if (WRITE_LAST_OPERAND.has(bin)) {
      const targetDir = targetDirFlag();
      // Fix round 1 (M-F): one operand and no `-t` is a SOURCE, landed in the
      // working directory under its own name (a one-operand `ln`).
      const single = targetDir === null && operands.length === 1;
      const sources = single
        ? operands
        : targetDir === null
          ? operands.slice(0, -1)
          : operands.filter((operand) => operand !== targetDir);
      const destination = single ? "." : (targetDir ?? operands[operands.length - 1]);
      for (const source of sources) judgeRead(source, true);
      // A move takes its sources away, so a later `..` out of one is unknowable.
      if (bin === "mv") {
        for (const source of sources) {
          const text = expand(source).text;
          for (const from of cwds) segmentChanged.push(...land(from, text).paths);
        }
      }
      // APRV-511 refuter S4: a link is a handle on its source. `ln` (soft or
      // hard) and `cp -s`/`cp -l` naming an organ or a credential as the
      // source plant that handle, and the plant is the act, because a later
      // write or read through it can be blind (co-location: the daemon cannot
      // realpath the 0700 home). A relative symlink source resolves against
      // the link's own directory, so both that and the working directory are
      // tried.
      if (
        bin === "ln" ||
        (bin === "cp" && shape.args.some((arg) => arg === "--symbolic-link" || arg === "--link" || /^-[a-zA-Z]*[sl]/u.test(arg)))
      ) {
        for (const source of sources) judgeLinkSource(source, destination ?? ".");
      }
      if (destination !== undefined) {
        const expanded = expand(destination);
        const intoDirectory =
          single ||
          targetDir !== null ||
          destination.endsWith("/") ||
          (!expanded.unresolved &&
            cwds.some((from) => land(from, expanded.text).paths.some((path) => isDirectoryPath(path))));
        if (intoDirectory) judgeWriteInto(destination, sources);
        else judgeWrite(destination);
      }
      for (const extra of bin === "rsync" ? flaggedDirs : targetDirs.slice(1)) judgeWriteInto(extra, sources);
    } else if (WRITE_AFTER_FIRST_OPERAND.has(bin)) {
      for (const operand of operands.slice(1)) judgeWrite(operand);
    } else if (bin === "sed" && sedEditsInPlace(shape.args)) {
      // The classifier's in-place and file readings: BSD's `-I`, a GNU prefix,
      // and every word either sed edits, beside this pass's own operands (a
      // union; the script word over-included).
      for (const operand of new Set([...operands, ...sedFileOperands(shape.args)])) judgeWrite(operand);
    } else if (bin === "dd") {
      for (const arg of shape.args) {
        if (arg.startsWith("of=")) judgeWrite(arg.slice(3));
        if (arg.startsWith("if=")) judgeRead(arg.slice(3), false);
      }
    } else if (bin === "tar" && isTarExtract(shape.args)) {
      // Lows: an extraction writes the archive's names into `-C DIR` or the
      // working directory.
      judgeExtractInto(flagValue(shape.args, "-C", "--directory") ?? ".");
    } else if (bin === "unzip") {
      judgeExtractInto(flagValue(shape.args, "-d", null) ?? ".");
    }

    // Fix round 1 (S): git and diff walk a directory they are handed, unless
    // git only writes the paths it names. (M-E): a search reads the working
    // directory.
    const search = searches === null || cwdUnknown ? null : provenSearch(searches, index, shape, cwds, env);
    const readWords = credentialReadWords(bin, shape.args);
    const recursive =
      search === null
        ? RECURSIVE_READERS.has(bin) || (DIRECTORY_READING_BINS.has(bin) && readWords.length > 0)
        : search.walks;
    if (segment.class.startsWith("read.") || recursive) {
      // EDGEOS-BLOCK (APRV-533): the curl and wget option values the tool
      // sends and never opens are not read here either, and a span-led curl
      // `--url` value is judged as the path an `@` or `file:` expansion would
      // read, as the credential pass judges it ({@link curlValuesNotRead}).
      const sent = curlValuesNotRead(bin, shape.args);
      const readArgs = search === null ? sent.args : withoutPatterns(shape.args, search);
      const readOperands = readArgs === shape.args ? operands : readArgs.filter((arg) => !arg.startsWith("-"));
      for (const operand of readOperands) judgeRead(operand, recursive);
      if (search !== null) for (const word of patternsNamingEntries(shape.args, search, cwds)) judgeRead(word, true);
      for (const url of sent.spannedUrls) judgeRead(url, recursive, false);
      // APRV-511 (cred-asymmetry round 3, N2): a recursive reader that no
      // argument proves names a path walks the working directory.
      if (search === null && walksWorkingDirectory(bin, shape.args)) judgeRead(".", true);
    }
    if (search === null && readsWorkingDirectory(bin, shape.args, readWords)) judgeRead(".", true);
  }
  return found;
}

/**
 * Does an unexpanded variable (or a backtick) decide which directory `text`
 * lands in (APRV-511)? True when one sits in any directory component, or opens
 * the final one: either can expand to a path with slashes in it.
 */
function variableDecidesDirectory(text: string): boolean {
  return /[$`]/u.test(dirname(text)) || /^[$`]/u.test(basename(text));
}

/**
 * `*`, `?` or `[` in a path word. While {@link classifyForHook} judges a
 * command that sets a shell option, also every character an option makes a
 * glob (bash's extglob, zsh's extended glob, ksh glob and brace classes).
 */
function hasGlobChars(text: string): boolean {
  return (shellOptionsSet ? /[*?[\]^#~(){}<>|]/u : /[*?[]/u).test(text);
}

/**
 * Does the command set a shell option? `shopt`, `setopt`, `unsetopt`,
 * `emulate`, `set -o` / `set +o`, or a shell started with `-O` / `-o` or a long
 * option, anywhere in the text: an option set before a glob on the same line
 * (nocaseglob, dotglob, globstar, extglob, zsh's extendedglob, kshglob,
 * globdots, braceccl, ...) changes what the glob opens, and this hook does not
 * model the options, so every glob in such a command matches any name. An
 * option set by an EARLIER call, in a shell that persists between calls, is not
 * in this text and is not seen here.
 */
export function setsShellOption(written: string): boolean {
  // Quotes and backslashes removed first, as the shell removes them before
  // it runs the word (`set "-o" x`, `s'et' -o x`, `set -'o' x`). Removing them
  // everywhere can only find more.
  const command = written.replace(/['"\\]/gu, "");
  if (/(?:^|[^A-Za-z0-9_.-])(?:shopt|setopt|unsetopt|emulate)(?![A-Za-z0-9_.-])/u.test(command)) return true;
  // One pass over the words (no regular expression that backtracks over a
  // long line): after `set` or a shell's name in a segment, an option word
  // holding `o` or `O`, its value attached or not (`-o`, `+o`, `-eo`,
  // `-oextendedglob`, bash's `-O` and `-Oextglob`), or any long option
  // (`--extendedglob`, `--emulate`; security review of d0288514).
  let afterSetter = false;
  for (const word of command.split(/(?=[;&|\n])|\s+/u)) {
    if (/^[;&|\n]/u.test(word)) afterSetter = false;
    const name = word.replace(/^[;&|\n(]+/u, "").split("/").pop() ?? "";
    if (SHELL_OPTION_SETTERS.has(name)) afterSetter = true;
    else if (afterSetter && (/^[-+][A-Za-z]*[oO]/u.test(word) || /^--[A-Za-z]/u.test(word))) return true;
  }
  return false;
}

/** `set` and the shells whose command line may set an option with `-o` / `-O`. */
const SHELL_OPTION_SETTERS: ReadonlySet<string> = new Set(["set", "bash", "zsh", "sh", "ksh", "dash"]);

/** Set by {@link classifyForHook} for the length of one call: see {@link setsShellOption}. */
let shellOptionsSet = false;

/** The hook's glob reader, or any name while the command sets a shell option. */
function globPattern(component: string): GlobPattern {
  return shellOptionsSet ? ANY_NAME : compiledGlobPattern(component);
}

/**
 * The command as zsh reads a numeric glob in it (`p<->`, `p<1-9>`), which
 * bash reads as a redirect: each `<N-M>` written as `*`, which matches at least
 * every digit run. `null` when there is none.
 */
function zshNumericGlobReading(command: string): string | null {
  if (!/<[0-9]*-[0-9]*>/u.test(command)) return null;
  return command.replace(/<[0-9]*-[0-9]*>/gu, "*");
}

/**
 * The command with each group a word carries (`~/(#i).HERMES`, `@(a|b)`,
 * `x(#a1)`, nested `a((u))th.json`) and each zsh glob flag group (`(#i)`, at
 * a word's start too) written as `*`: zsh globs a group with no option set,
 * and bash's extglob and zsh's extended glob read more under one, while the
 * lexer reads a `(` inside a word as the start of a subshell or a syntax
 * error, and `#` after it as a comment. `null` when there is none.
 *
 * A group is word-attached when the character before its `(` is not a
 * separator, `$`, `<`, `>`, `=` or `(` (so a substitution, a process
 * substitution, an array and a subshell are left alone), or when `#` follows
 * it. Only a group holding no whitespace is rewritten, and the outermost such
 * group is written whole, so a group nested in an attached one needs no
 * attachment of its own: its parent is written over it, or (holding
 * whitespace) keeps a `(` the lexer refuses, and a refused reading adds
 * nothing. (A planted fault found that clause changed no decision; it is
 * gone.) One pass with a stack, so a long line costs its length.
 */
function optionGroupReading(command: string): string | null {
  const open: Array<{ at: number; attached: boolean; clean: boolean }> = [];
  const spans: Array<[number, number]> = [];
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] as string;
    if (char === "(") {
      const before = command[at - 1];
      const attached = command[at + 1] === "#" || (before !== undefined && !/[\s;&|<>$=(]/u.test(before));
      open.push({ at, attached, clean: true });
    } else if (char === ")") {
      const group = open.pop();
      if (group === undefined) continue;
      if (group.attached && group.clean) spans.push([group.at, at + 1]);
      const parent = open[open.length - 1];
      if (!group.clean && parent !== undefined) parent.clean = false;
    } else if (/\s/u.test(char)) {
      const top = open[open.length - 1];
      if (top !== undefined) top.clean = false;
    }
  }
  if (spans.length === 0) return null;
  spans.sort((left, right) => left[0] - right[0]);
  let text = "";
  let from = 0;
  for (const [start, end] of spans) {
    if (start < from) continue; // inside a group already written
    // The extglob prefix goes with its group: ksh reads `.@(e)nv` as `.env`
    // with no option set, and `.@*nv` would need the `@` (under the abstain
    // policy).
    const prefixed = start > from && /[@!+?*]/u.test(command[start - 1] as string) ? start - 1 : start;
    // A flag group zsh reads under `extendedglob` that is not a letter-case
    // or anchor flag (`(#a1)` approximation, `(#c2)` repetition, `(#q)`)
    // may let the rest of its segment be any name, a dot name too: the rest
    // of the segment is written as `{.*,*}` (`(#a1).Zermes` names `.hermes`).
    if (command.startsWith("(#", start) && !/^\(#[ilIbBmMseUu]*\)$/u.test(command.slice(start, end))) {
      const rest = /[/\s;&|<>'"`)]/u.exec(command.slice(end));
      text += `${command.slice(from, prefixed)}{.*,*}`;
      from = rest === null ? command.length : end + rest.index;
      continue;
    }
    text += `${command.slice(from, prefixed)}*`;
    from = end;
  }
  return text + command.slice(from);
}

/**
 * The command with each unquoted path segment zsh reads as a glob under
 * `extendedglob` or `braceccl` written as the plain glob it is at most
 * ({@link zshOptionReading}): `.h^Z` as `.h*`, `.Z#hermes` as `.*hermes`,
 * `.{hZ}ermes` as `.[hZ]ermes`, `^zz` as `*`. The user's own zshrc may set
 * either option, so every command is read this way too and the stricter
 * answer stands.
 *
 * Quoting is zsh's: a quoted or escaped character is itself (written `?` when
 * it is a glob character, which matches it), so `'a'^x.json` is `a*`; a
 * segment whose form also holds an unquoted `$` or backquote cannot be read
 * and is any name (`*`). A comment is left as written (security review of
 * aec23242: no segment is skipped for its spelling).
 *
 * A word with no `/` names entries of the directory the command runs in,
 * hidden ones too (`globdots` may be set as well). The word is written as EVERY
 * entry it matches there, or left as written when it matches none, only where
 * the directory is known (`cwds`) and the command has the one shape in which
 * nothing can change directory or make a file before the word expands
 * ({@link listingCommand}; after the security reviews of c53565eb and
 * 901a37c6). Every other command reads the word as the plain glob, as it is
 * past {@link OPTION_WORD_ENTRIES} matches for one word or
 * {@link OPTION_COMMAND_ENTRIES} for the command. The listing is read when the
 * hook runs, as the credential pass reads it for a plain glob. `null` when
 * nothing changes. One pass over the text.
 */
export function zshOptionCommandReading(command: string, cwds: readonly string[] | null): string | null {
  if (!/[\^#{~]/u.test(command)) return null;
  // The directories the words expand in, where the command's shape proves
  // what they hold when the words expand.
  const proven = cwds !== null && listingCommand(command) ? cwds : null;
  const listings = new Map<string, string[]>();
  // Entries written for the whole command, every word's every match.
  let written = 0;
  const separator = /[\s;&|<>()]/u;
  // The output as parts joined once at the end, and the last character
  // written: indexing a string built by `+=` flattens it on every word.
  const parts: string[] = [];
  let last = "";
  const write = (text: string): void => {
    if (text.length === 0) return;
    parts.push(text);
    last = text[text.length - 1] as string;
  };
  let changed = false;
  let at = 0;
  while (at < command.length) {
    const char = command[at] as string;
    if (separator.test(char)) {
      write(char);
      at += 1;
      continue;
    }
    if (char === "#" && (last === "" || /[\s;&|]/u.test(last))) {
      const newline = command.indexOf("\n", at);
      const stop = newline === -1 ? command.length : newline;
      write(command.slice(at, stop));
      at = stop;
      continue;
    }
    // One word: its raw text, and each character it stands for with whether
    // it was quoted; `$` and backquote outside single quotes mark the segment
    // unknown.
    const raw = at;
    const units: Array<{ char: string; quoted: boolean; unknown: boolean; end: number; param?: true }> = [];
    let quote: "'" | '"' | "$'" | null = null;
    // Inside an unquoted `${…}` every character is the parameter's syntax
    // (`${a:-x}`, `${#a}`, `${a^^}`), never a zsh glob form.
    let paramDepth = 0;
    while (at < command.length) {
      const next = command[at] as string;
      if (quote === "'" || quote === "$'") {
        if (next === "\\" && quote === "$'") {
          units.push({ char: command[at + 1] ?? "", quoted: true, unknown: false, end: at + 2 });
          at += 2;
          continue;
        }
        at += 1;
        if (next === "'") quote = null;
        else units.push({ char: next, quoted: true, unknown: false, end: at });
        continue;
      }
      if (next === "\\") {
        units.push({ char: command[at + 1] ?? "", quoted: true, unknown: false, end: at + 2 });
        at += 2;
        continue;
      }
      if (quote === '"') {
        at += 1;
        if (next === '"') quote = null;
        else units.push({ char: next, quoted: true, unknown: next === "$" || next === "`", end: at });
        continue;
      }
      if (next === "'" || next === '"') {
        quote = next === "'" && command[at - 1] === "$" && units[units.length - 1]?.char === "$" ? "$'" : next;
        if (quote === "$'") units.pop();
        at += 1;
        continue;
      }
      if (separator.test(next)) break;
      at += 1;
      if (next === "{" && units[units.length - 1]?.char === "$" && units[units.length - 1]?.quoted === false) paramDepth += 1;
      const param = paramDepth > 0;
      if (next === "}" && paramDepth > 0) paramDepth -= 1;
      units.push({ char: next, quoted: false, unknown: next === "$" || next === "`", end: at, ...(param ? { param: true as const } : {}) });
    }
    const word = command.slice(raw, at);
    // The segments, split at each unquoted `/`, each with its raw text.
    const segments: Array<{ units: typeof units; from: number; to: number }> = [{ units: [], from: raw, to: at }];
    for (const unit of units) {
      const current = segments[segments.length - 1] as (typeof segments)[number];
      if (!unit.quoted && unit.char === "/") {
        current.to = unit.end - 1;
        segments.push({ units: [], from: unit.end, to: at });
      } else {
        current.units.push(unit);
      }
    }
    const hasForm = (segment: typeof units): boolean => segment.some((_, index) => optionFormAt(segment, index));
    if (!segments.some((segment) => hasForm(segment.units))) {
      write(word);
      continue;
    }
    const read = segments.map(({ units: segment, from, to }) => {
      if (!hasForm(segment)) return command.slice(from, to);
      // A `$` or backquote beside a form: the segment is any name, unless its
      // only forms are brace groups the shell expands anyway (`{a,b}`,
      // `{1..3}`), which braceccl leaves as they are, and zsh never globs a
      // parameter's or a substitution's value (`touch file{1..3}$EXT` is
      // file1$EXT … file3$EXT, as with no option).
      if (segment.some((unit) => unit.unknown)) return onlyExpandedBraces(segment) ? command.slice(from, to) : "*";
      const plain = segment
        .map((unit) => (unit.quoted && /[*?[\]^#~{}!\\'"`$\s;&|<>()]/u.test(unit.char) ? "?" : unit.char))
        .join("");
      return zshOptionReading(plain) ?? "*";
    });
    let rewritten = read.join("/");
    if (segments.length === 1 && proven !== null) {
      const pattern = read[0] as string;
      const glob = globPattern(pattern);
      const matches = new Set<string>();
      let tooMany = false;
      for (const directory of proven) {
        let names = listings.get(directory);
        if (names === undefined) {
          try {
            names = readdirSync(directory);
          } catch {
            names = [];
          }
          listings.set(directory, names);
        }
        for (const name of names) if (glob.test(name)) matches.add(name);
        if (matches.size > OPTION_WORD_ENTRIES) tooMany = true;
      }
      if (written + matches.size > OPTION_COMMAND_ENTRIES) tooMany = true;
      if (!tooMany && matches.size === 0) rewritten = word;
      else if (!tooMany) {
        written += matches.size;
        rewritten = [...matches].map((name) => `'${name.replaceAll("'", "'\\''")}'`).join(" ");
      }
    }
    if (rewritten !== word) changed = true;
    write(rewritten);
  }
  return changed ? parts.join("") : null;
}

/** One character of a word as {@link zshOptionCommandReading} reads it. */
interface OptionUnit {
  char: string;
  quoted: boolean;
  unknown: boolean;
  param?: true;
}

/** Is `segment[index]` a form zsh reads under `extendedglob` or `braceccl` (`^`, `#`, `{`, a `~` past the start)? */
function optionFormAt(segment: readonly OptionUnit[], index: number): boolean {
  const unit = segment[index] as OptionUnit;
  return (
    !unit.quoted &&
    unit.param !== true &&
    !(unit.char === "#" && segment[index - 1]?.char === "$") &&
    (/[\^#{]/u.test(unit.char) || (unit.char === "~" && index > 0))
  );
}

/**
 * Is every form in `segment` ({@link optionFormAt}) the opening brace of a
 * group the shell expands with no option set: one holding an unquoted comma
 * outside any inner group (`{a,b}`, `{,s}`), or a sequence of plain text
 * (`{1..3}`, `{a..c}`, `{1..9..2}`)? zsh's braceccl reads only a group that
 * would not otherwise expand (`{AP}` is `A` and `P`), so such a segment holds
 * nothing the option changes. A sequence holding a `$` (`{1..$N}`, which zsh
 * expands after the parameter and bash not at all), an unclosed group, or a
 * group cut by a `/` is not one. One pass over the
 * segment, and one over each group's body.
 */
function onlyExpandedBraces(segment: readonly OptionUnit[]): boolean {
  const live = (unit: OptionUnit): boolean => !unit.quoted && unit.param !== true;
  const expanded = new Set<number>();
  const open: number[] = [];
  for (let index = 0; index < segment.length; index += 1) {
    const unit = segment[index] as OptionUnit;
    if (!live(unit)) continue;
    if (unit.char === "{") open.push(index);
    else if (unit.char === "}") {
      const start = open.pop();
      if (start !== undefined && expandsWithNoOption(segment.slice(start + 1, index))) expanded.add(start);
    }
  }
  return segment.every((_, index) => !optionFormAt(segment, index) || expanded.has(index));
}

/** Does a brace group with this body expand with no option set (see {@link onlyExpandedBraces})? */
function expandsWithNoOption(body: readonly OptionUnit[]): boolean {
  let depth = 0;
  for (const unit of body) {
    if (unit.quoted || unit.param === true) continue;
    if (unit.char === "{") depth += 1;
    else if (unit.char === "}") depth -= 1;
    else if (unit.char === "," && depth === 0) return true;
  }
  if (body.some((unit) => unit.quoted || unit.unknown || unit.param === true)) return false;
  const text = body.map((unit) => unit.char).join("");
  return /^(?:-?\d+\.\.-?\d+|[A-Za-z]\.\.[A-Za-z])(?:\.\.-?\d+)?$/u.test(text);
}

/** The commands whose words {@link listingCommand} lets a listing answer: none changes directory or makes a file. */
const LISTING_COMMANDS: ReadonlySet<string> = new Set(["grep", "rg", "egrep", "fgrep", "ls", "cat", "head", "tail", "wc", "file", "stat", "sed", "awk"]);

/**
 * Is the whole command ONE simple command in which nothing can change
 * directory or make a file before its words expand, so that a listing of the
 * directory it starts in is what its globs match? Its command word is a plain
 * name from {@link LISTING_COMMANDS} or `git` with `log`, `diff` or `show`
 * next; `sed` and `awk` only with no in-place flag (`-i`, BSD's `-I`, any
 * `--in-place` prefix), no
 * script file (`-f`) and no `w` in any word. Nowhere in the text, quoted or
 * not, is there a `;`, `&`, `|`, newline, `(`, `)`, `>` (a writing
 * redirection), backquote or `$(`, and no word is `{` or `}` (a brace group,
 * and with it `always`, `while { … }` and the other reserved-word forms that
 * need one). Strict by construction: a command it refuses reads its words as
 * the plain glob.
 */
function listingCommand(command: string): boolean {
  if (/[;&|\n\r()>`]|\$\(/u.test(command)) return false;
  const words = command.trim().split(/[ \t]+/u);
  if (words.some((word) => word === "{" || word === "}")) return false;
  const [name, next] = words;
  if (name === "git") return next === "log" || next === "diff" || next === "show";
  if (name === undefined || !LISTING_COMMANDS.has(name)) return false;
  if (name === "sed" || name === "awk") {
    return !words
      .slice(1)
      .some((word) => /^-[^-]*[ifI]/u.test(word) || /^--[if]/u.test(word) || word.includes("w"));
  }
  return true;
}

/** Past this many matching entries, a word with no `/` is read as its plain glob. */
const OPTION_WORD_ENTRIES = 256;
/** Past this many entries written for one command's words, a further word is read as its plain glob. */
const OPTION_COMMAND_ENTRIES = 1024;

/** Names a credential file goes by, for a pattern to be tested against. */
const CREDENTIAL_NAMES: readonly string[] = [".env", ".env.local", ".op.env", "auth.json", "env", "vault.enc", "keys"];
/** Names an organ goes by, beyond the credentials. */
const ORGAN_NAMES: readonly string[] = [
  ...CREDENTIAL_NAMES,
  "config.yaml",
  "config.yml",
  "shell-hooks-allowlist.json",
  "shell-hooks-allowlist.json.lock",
  "agent-hooks",
  "approval",
  "scripts",
  // APRV-511: the runtime's source install and the plugin directory.
  "hermes-agent",
  "plugins",
];

/** Could some component of `path`'s pattern name the home or the approval home? */
function globCouldNameGateHome(path: string): boolean {
  return path
    .split(/[/\\]+/u)
    .some((component) => {
      if (!hasGlobChars(component)) return false;
      const pattern = globPattern(component);
      return [".hermes", ".approval"].some((name) => pattern.test(name));
    });
}

/** SF3a: a written pattern that could land on an organ. */
function globCouldNameOrgan(path: string): boolean {
  if (globCouldNameGateHome(path)) return true;
  // APRV-511: a pattern in a DIRECTORY component right under a home could name
  // an organ directory the write lands inside (`~/.hermes/plu*/av-approval/x`,
  // `~/.hermes/agent-h*/shim.sh`); the last component is judged below.
  const components = path.split(/[/\\]+/u);
  for (let index = 1; index < components.length - 1; index += 1) {
    const component = components[index] as string;
    if (!hasGlobChars(component)) continue;
    const parent = components[index - 1] as string;
    // A literal parent is a name the volume folds ({@link foldFileName}).
    const folded = (at: number): string => foldNameExact(components[at] ?? "");
    const underHome =
      folded(index - 1) === ".hermes" ||
      hasGlobChars(parent) ||
      (folded(index - 3) === ".hermes" && folded(index - 2) === "profiles");
    if (!underHome) continue;
    const pattern = globPattern(component);
    if (ORGAN_NAMES.some((name) => pattern.test(name))) return true;
  }
  const last = basename(path);
  if (!hasGlobChars(last)) return false;
  const pattern = globPattern(last);
  const parent = dirname(path);
  const parentIsHome =
    parent.split(/[/\\]+/u).some((segment) => foldNameExact(segment) === ".hermes" || foldNameExact(segment) === ".approval") ||
    hasGlobChars(parent);
  return parentIsHome && ORGAN_NAMES.some((name) => pattern.test(name));
}

/**
 * SF3b: a read pattern whose directory is unknown, that could name a credential.
 *
 * Fix round 4: a pattern in a DIRECTORY component is judged too, as
 * {@link globCouldNameOrgan} judges one for a write. Each such component that
 * could name `hermes-agent` or `profiles` (in any case) is replaced by that
 * name, and the path is judged again by the credential rows
 * ({@link isCredentialPath}), by this test for its other patterns, and, when it
 * holds an unexpanded span, by {@link unresolvedReadCouldNameCredential}. So a
 * pattern for the install directory before its env file, or for the profiles
 * directory before a profile's credential, is a credential read; the same
 * pattern before an ordinary file is not.
 *
 * Fix round 5: no recursion. Round 4 judged each replacement by calling this
 * test again (and, through {@link unresolvedReadCouldNameCredential}, again),
 * with no cap, so the work grew factorially in the count of such components. A
 * hook stopped by its harness's timeout lets the call through on Claude Code.
 * The same choices are now walked once each, in a loop: every pattern component
 * in a directory position that could name either directory is kept as written
 * or replaced by a name it could stand for, and every combination but "all
 * kept" is judged by the credential rows, by this test's own name tests, and,
 * where a span remains, by {@link spanReadingsCouldNameCredential}. That is the
 * set round 4 reached, so up to the cap the answer is round 4's. Past
 * {@link GLOB_DIRECTORY_NAMING_CAP} such components the word is a credential
 * read without judging it: fail closed, at the cost of one approval.
 */
function globCouldNameCredential(path: string): boolean {
  if (globNamesCredentialOrHome(path)) return true;
  const components = path.split(/[/\\]+/u);
  const choices: { index: number; names: string[] }[] = [];
  for (let index = 0; index < components.length - 1; index += 1) {
    const component = components[index] as string;
    if (!hasGlobChars(component)) continue;
    const pattern = globPattern(component);
    // The lowered pattern stays beside the folded one: folding a pattern
    // decomposes a bracket range's end (`[P-\u00C9]`), so the fold alone
    // could match less than the lowered pattern did.
    const lowered = globPattern(component.toLowerCase());
    const folded = globPattern(foldNameLower(component));
    const names = GLOB_DIRECTORY_NAMES.filter((name) => pattern.test(name) || lowered.test(name) || folded.test(name));
    if (names.length > 0) choices.push({ index, names });
  }
  if (choices.length === 0) return false;
  if (choices.length > GLOB_DIRECTORY_NAMING_CAP) return true;
  // An odometer over the choices: 0 keeps the pattern, n > 0 names names[n - 1].
  // All zeros (every pattern kept) is the word itself, which the caller judges.
  const picks = choices.map(() => 0);
  for (;;) {
    let at = 0;
    while (at < picks.length && picks[at] === (choices[at] as { names: string[] }).names.length) {
      picks[at] = 0;
      at += 1;
    }
    if (at === picks.length) return false;
    picks[at] = (picks[at] as number) + 1;
    const named = [...components];
    for (const [position, choice] of choices.entries()) {
      const pick = picks[position] as number;
      if (pick > 0) named[choice.index] = choice.names[pick - 1] as string;
    }
    const text = named.join("/");
    if (globNamesCredentialOrHome(text) || isCredentialPath(text)) return true;
    if (/[$`]/u.test(text) && spanReadingsCouldNameCredential(text)) return true;
  }
}

/** The directory names {@link globCouldNameCredential} reads a directory-component pattern as. */
const GLOB_DIRECTORY_NAMES: readonly string[] = ["hermes-agent", "profiles"];

/**
 * How many directory-component patterns that could name the install or
 * profiles directory {@link globCouldNameCredential} judges (fix round 5).
 * Each is kept or named, so k of them cost at most 3^k - 1 judgements (80 at
 * this cap); a word with more is a credential read. A `*` component is already
 * one through {@link globCouldNameGateHome}, so the cap only ever meets
 * narrower patterns (`h*`, `p*`, `[hp]*`), and rarely.
 */
const GLOB_DIRECTORY_NAMING_CAP = 4;

/** A last-component pattern that could name a credential file, or any pattern that could name a home. */
function globNamesCredentialOrHome(path: string): boolean {
  const last = basename(path);
  if (hasGlobChars(last)) {
    const pattern = globPattern(last);
    if (CREDENTIAL_NAMES.some((name) => pattern.test(name))) return true;
  }
  return globCouldNameGateHome(path);
}

/**
 * APRV-511 (cred-asymmetry M1, round 3): could a read word this hook cannot
 * expand (a variable, `${X:-default}`, the `$(...)` substitution sentinel, or
 * a tilde prefix {@link otherTildePrefix} turned into the variable it stands
 * for) name a credential? It reads the text only. {@link resolvedPathClasses}
 * also asks it about the word with its literal prefix replaced by each place
 * that prefix lands (round 3, S1), which is how a relative or symlinked prefix
 * is covered.
 *
 * The model, as in {@link isCredentialPath}: an UNKNOWN segment (one holding a
 * `$` or a backtick, or a leading `~` the hook did not expand) stands for
 * exactly one path segment of any name. Within that model it fails closed: it
 * answers false only when no choice of names makes the word a credential
 * path. It answers true when the classifier's text rule holds
 * ({@link isCredentialPath}), when a pattern in it could name a credential
 * ({@link globCouldNameCredential}), or when, in any of three readings of the
 * segments (`.` dropped with every `..` kept; `.` dropped with every `..`
 * resolved lexically, where a `..` after an unknown segment leaves an unknown
 * segment; and the same with that `..` cancelling the unknown segment, as
 * the model says it does; see {@link segmentReadings}), any of these holds:
 *
 * - the word ENDS in a Hermes credential row, with any unknown segment
 *   standing for any element: a home (`.hermes` in any case, `$HERMES_HOME`)
 *   then a credential file (`.env`, `.env.*`, `.op.env`, `.op.env.*`,
 *   `auth.json`, any case), or a home then `hermes-agent` then the install's
 *   `.env` or `.env.*` (not `.env.example`), each also under a home's
 *   `profiles/<p>`. So an unknown last segment right under a literal home, a
 *   profile home or the `hermes-agent/` of either is a credential, and so are
 *   two unknown segments in a row at the end;
 * - ANYWHERE, an approval home (`.approval`, any case) or an unknown segment
 *   is followed by `env`, `env.*`, `vault*`, `keys` or an unknown segment;
 * - a credential file name appears at or after the first unknown segment
 *   (which may have stood for a home, a profile home or a profiles directory).
 *
 * Not covered, by the model: in a single-file read, an unknown segment that
 * expands to several segments (a `/` or `..` inside it) and so moves the
 * literal names after it; a recursive reader of any unresolved word is
 * `account.credential` regardless. Every name is compared folded
 * ({@link foldFileName}), as in the classifier's text rule, so `.APPROVAL` and
 * `.herme<U+017F>` are the homes they open on APFS.
 */
function unresolvedReadCouldNameCredential(text: string): boolean {
  if (isCredentialPath(text) || globCouldNameCredential(text)) return true;
  return spanReadingsCouldNameCredential(text);
}

/**
 * The segment rows of {@link unresolvedReadCouldNameCredential}, in its three
 * readings, without its pattern test. {@link globCouldNameCredential} calls
 * this one, so neither test calls back into the other (fix round 5).
 */
function spanReadingsCouldNameCredential(text: string): boolean {
  // One segment per braced variable, so a default's `/` (`${H:-$HOME/.hermes}`) splits nothing.
  const collapsed = collapseBracedVariables(text);
  const segments = collapsed.split(/[/\\]+/u).filter((segment) => segment.length > 0);
  // A leading `~` this hook did not expand stands for an unknown directory.
  if (!collapsed.startsWith("/") && segments[0]?.startsWith("~") === true) segments[0] = "$~";
  return segmentReadings(segments).some(segmentsCouldNameCredential);
}

/** A path segment holding an unexpanded span. */
function unknownSegment(segment: string): boolean {
  return /[$`]/u.test(segment);
}

/**
 * The three readings {@link unresolvedReadCouldNameCredential} judges: `.`
 * dropped with `..` kept; `.` dropped with each `..` resolved lexically, where
 * a `..` after an unknown segment leaves an unknown segment (the span may name
 * a symlink, so its parent is somewhere unknown too); and the same with that
 * `..` CANCELLING the unknown segment, as it cancels a literal one, which is
 * the one-segment model itself (fix round 4). Without the third, the unknown
 * left in place shifted every literal after it one segment deeper, so a round
 * trip through a span back to a home's `profiles/`, then a literal profile
 * name, then a span, matched no row. A `..` above the first segment is kept in
 * every reading.
 */
function segmentReadings(segments: readonly string[]): string[][] {
  const dropped = segments.filter((segment) => segment !== ".");
  const resolve = (unknownParent: boolean): string[] => {
    const resolved: string[] = [];
    for (const segment of dropped) {
      const last = resolved[resolved.length - 1];
      if (segment !== "..") resolved.push(segment);
      else if (last === undefined || last === "..") resolved.push(segment);
      else if (unknownParent && unknownSegment(last)) resolved[resolved.length - 1] = "$..";
      else resolved.pop();
    }
    return resolved;
  };
  return [dropped, resolve(true), resolve(false)];
}

/** One reading's segments against the rows {@link unresolvedReadCouldNameCredential} lists. */
function segmentsCouldNameCredential(segments: readonly string[]): boolean {
  type Element = (segment: string) => boolean;
  const named =
    (name: string): Element =>
    (segment) =>
      unknownSegment(segment) || foldNameLower(segment) === name;
  const credentialFile = (segment: string): boolean => {
    const name = foldNameLower(segment);
    return name === ".env" || name.startsWith(".env.") || name === ".op.env" || name.startsWith(".op.env.") || name === "auth.json";
  };
  const hermesHome: Element = (segment) => unknownSegment(segment) || foldNameLower(segment) === ".hermes";
  const homeCredential: Element = (segment) => unknownSegment(segment) || credentialFile(segment);
  const installEnv: Element = (segment) => {
    const name = foldNameLower(segment);
    return unknownSegment(segment) || name === ".env" || (name.startsWith(".env.") && segment !== ".env.example");
  };
  const anyName: Element = () => true;
  const approvalHome: Element = (segment) => unknownSegment(segment) || foldNameExact(segment) === ".approval";
  const approvalFile: Element = (segment) => {
    const name = foldNameExact(segment);
    return unknownSegment(segment) || name === "env" || name.startsWith("env.") || name.startsWith("vault") || name === "keys";
  };

  const endsWith = (row: readonly Element[]): boolean => {
    const start = segments.length - row.length;
    return start >= 0 && row.every((element, at) => element(segments[start + at] as string));
  };
  for (const tail of [[homeCredential], [named("hermes-agent"), installEnv]]) {
    if (endsWith([hermesHome, ...tail])) return true;
    if (endsWith([hermesHome, named("profiles"), anyName, ...tail])) return true;
  }
  for (let index = 0; index + 1 < segments.length; index += 1) {
    if (approvalHome(segments[index] as string) && approvalFile(segments[index + 1] as string)) return true;
  }
  let afterUnknown = false;
  for (const segment of segments) {
    if (afterUnknown && credentialFile(segment)) return true;
    if (unknownSegment(segment)) afterUnknown = true;
  }
  return false;
}

/**
 * APRV-524: is the unexpanded span in the LAST component of the word? `rest`
 * is {@link unresolvedPrefix}'s, which starts at the span's component. Split
 * on `/` alone, the kernel's separator (a backslash is a character of a name),
 * with empty and `.` components dropped, so a trailing `/` or `/.` still
 * leaves the span last. The stricter reading on every count.
 */
function lastComponentUnresolved(rest: string): boolean {
  const components = rest.split("/").filter((component) => component.length > 0 && component !== ".");
  return components.length === 1 && /[$`]/u.test(components[0] as string);
}

/**
 * APRV-511 (cred-asymmetry round 3, S1): an unresolved word split at the last
 * `/` before its first unexpanded span: the literal directory the span sits
 * in (`.` when the word names none) and the rest, from the span's segment on.
 */
function unresolvedPrefix(text: string): { prefix: string; rest: string } {
  const collapsed = collapseBracedVariables(text);
  const span = collapsed.search(/[$`]/u);
  const cut = span < 0 ? collapsed.lastIndexOf("/") : collapsed.lastIndexOf("/", span);
  if (cut < 0) return { prefix: ".", rest: collapsed };
  return { prefix: cut === 0 ? "/" : collapsed.slice(0, cut), rest: collapsed.slice(cut + 1) };
}

/**
 * The spellings an unresolved word's rest is judged in once its prefix has
 * landed (round 3, S1): under the landing itself, and under `$HERMES_HOME`
 * when the landing is the configured home or below it (a home whose directory
 * is not named `.hermes`).
 */
function landedSpellings(landed: string, rest: string, configuredHome: string | null): string[] {
  const spellings = [`${landed.replace(/\/+$/u, "")}/${rest}`];
  if (configuredHome !== null && (landed === configuredHome || landed.startsWith(`${configuredHome}/`))) {
    spellings.push(`$HERMES_HOME${landed.slice(configuredHome.length)}/${rest}`);
  }
  return spellings;
}

/**
 * APRV-511 (cred-asymmetry round 3, S2): bash's tilde prefixes other than a
 * bare `~` (which the caller expands to `HOME`) and `~+` (which
 * {@link tildeReadings} answers). `~-` is `$OLDPWD`, `~N`, `~+N` and `~-N` are
 * entries of the directory stack, and `~name` is that user's home. None of
 * those is known here, so each becomes the variable it stands for and the word
 * is unresolved.
 */
function otherTildePrefix(text: string): string {
  const match = /^~([^/]*)(?=\/|$)/u.exec(text);
  if (match === null) return text;
  const name = match[1] as string;
  const rest = text.slice(match[0].length);
  if (name === "" || name === "+") return text;
  if (name === "-") return `$OLDPWD${rest}`;
  if (/^[+-]?\d+$/u.test(name)) return `$DIRSTACK${rest}`;
  return `$TILDE_HOME${rest}`;
}

/**
 * The words a path word is judged as (round 3, S2). Unquoted, bash expands
 * `~+` to `$PWD`, which is spelled `.` here so it is judged from each working
 * directory; quoted, it is a literal directory named `~+`, and the lexer has
 * already removed the quotes. So a word that opens with `~+` is judged both
 * ways, and the stricter class wins.
 */
function tildeReadings(word: string): string[] {
  return /^~\+(?=\/|$)/u.test(word) ? [word, `.${word.slice(2)}`] : [word];
}

/** How a recursive reader's argv is read by {@link walksWorkingDirectory}. */
interface WalkSpec {
  /** It walks only with one of these flags (`grep`); otherwise always. */
  readonly recursiveShort: string | null;
  readonly recursiveLong: readonly string[];
  /** Its first operand is a pattern unless one of these gives it. */
  readonly patternOperand: boolean;
  readonly noPatternShort: string;
  readonly noPatternLong: readonly string[];
  /** Short options that take a value (glued, or the next word). */
  readonly valueShort: string;
  /**
   * Short options known to take NO value. A cluster holding any letter in
   * neither list may take the next word as its value (fix round 4), as an
   * unknown long option already may.
   */
  readonly flagShort: string;
  /** Long options known to take NO value; any other may take the next word. */
  readonly flagLong: readonly string[];
}

const GREP_WALK: WalkSpec = {
  recursiveShort: "rR",
  recursiveLong: ["--recursive", "--dereference-recursive"],
  patternOperand: true,
  noPatternShort: "ef",
  noPatternLong: ["--regexp", "--file"],
  valueShort: "ABCDdefm",
  flagShort: "abcEFGHhIiLlnoPqRrsTUuVvwxZz",
  flagLong: [
    "--ignore-case", "--line-number", "--files-with-matches", "--files-without-match", "--count", "--invert-match",
    "--word-regexp", "--line-regexp", "--fixed-strings", "--extended-regexp", "--perl-regexp", "--basic-regexp",
    "--only-matching", "--with-filename", "--no-filename", "--quiet", "--silent", "--no-messages", "--null", "--text",
  ],
};

const WALK_SPECS: ReadonlyMap<string, WalkSpec> = new Map<string, WalkSpec>([
  ["grep", GREP_WALK],
  ["egrep", GREP_WALK],
  ["fgrep", GREP_WALK],
  [
    "rg",
    {
      recursiveShort: null,
      recursiveLong: [],
      patternOperand: true,
      noPatternShort: "ef",
      noPatternLong: ["--regexp", "--file", "--files", "--type-list"],
      // Fix round 4: `d`, ripgrep's maximum-depth option.
      valueShort: "ABCdEefgjMmrTt",
      flagShort: "abcFHhIiLlNnopqSsUuVvwxz0",
      flagLong: [
        "--files", "--type-list", "--hidden", "--no-ignore", "--ignore-case", "--smart-case", "--line-number",
        "--follow", "--fixed-strings", "--files-with-matches", "--files-without-match", "--count", "--no-heading",
        "--with-filename", "--no-filename", "--json", "--text", "--word-regexp", "--invert-match", "--multiline",
        "--only-matching", "--vimgrep", "--null", "--unrestricted", "--quiet",
      ],
    },
  ],
  [
    "du",
    {
      recursiveShort: null,
      recursiveLong: [],
      patternOperand: false,
      noPatternShort: "",
      noPatternLong: [],
      valueShort: "BdtX",
      flagShort: "aAbcghHklLmnPsSx0",
      flagLong: ["--all", "--summarize", "--human-readable", "--apparent-size", "--bytes", "--total", "--si"],
    },
  ],
  [
    "tree",
    {
      recursiveShort: null,
      recursiveLong: [],
      patternOperand: false,
      noPatternShort: "",
      noPatternLong: [],
      valueShort: "LPIoHT",
      flagShort: "aAcCdDfFghiJlNnpqQrsStuUvx",
      flagLong: ["--dirsfirst", "--noreport", "--prune", "--du", "--si"],
    },
  ],
]);

/**
 * APRV-511 (cred-asymmetry round 3, N2): does this reader walk the working
 * directory because no argument is proven to name a path? `grep` with a
 * recursive flag, `rg`, `du` and `tree` with no path operand, and `find` with
 * no path before its expression, each walk `.`. Fails closed: an option this
 * table does not know, long or short (a short cluster holding a letter in
 * neither of its lists; fix round 4), may take the next word as its value, so
 * that word is not counted as a path. (`ag`, `ack` and `zip` have no classifier rule and are
 * refused as unclassified; `tar` with no file operand reads none.)
 */
function walksWorkingDirectory(bin: string | null, args: readonly string[]): boolean {
  if (bin === "find") {
    let index = 0;
    while (index < args.length) {
      const arg = args[index] as string;
      if (arg === "-H" || arg === "-L" || arg === "-P" || /^-O\d*$/u.test(arg)) index += 1;
      else if (arg === "-D") index += 2;
      else break;
    }
    const first = args[index];
    return first === undefined || first.startsWith("-") || first === "(" || first === "!";
  }
  const spec = bin === null ? undefined : WALK_SPECS.get(bin);
  if (spec === undefined) return false;
  let recursive = spec.recursiveShort === null;
  let patternOperand = spec.patternOperand;
  let words = 0;
  let endOfOptions = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (endOfOptions || arg === "-" || !arg.startsWith("-")) {
      words += 1;
      continue;
    }
    if (arg === "--") {
      endOfOptions = true;
      continue;
    }
    const next = args[index + 1];
    if (arg.startsWith("--")) {
      const name = arg.split("=", 1)[0] as string;
      if (spec.recursiveLong.includes(name)) recursive = true;
      if (spec.noPatternLong.includes(name)) patternOperand = false;
      const flag = spec.flagLong.includes(name) || spec.recursiveLong.includes(name);
      if (!arg.includes("=") && !flag && next !== undefined && !next.startsWith("-")) index += 1;
      continue;
    }
    let unknownLetter = false;
    for (let at = 1; at < arg.length; at += 1) {
      const letter = arg[at] as string;
      if (spec.recursiveShort?.includes(letter) === true) recursive = true;
      if (spec.noPatternShort.includes(letter)) patternOperand = false;
      if (spec.valueShort.includes(letter)) {
        if (at === arg.length - 1 && next !== undefined) index += 1;
        unknownLetter = false;
        break;
      }
      if (!spec.flagShort.includes(letter)) unknownLetter = true;
    }
    // Fix round 4: fails closed for a short option too. A cluster holding a
    // letter this table does not know may take the next word as its value, so
    // that word is not counted as a path (as the long branch above already
    // reads an unknown long option).
    if (unknownLetter && next !== undefined && !next.startsWith("-")) index += 1;
  }
  return recursive && words - (patternOperand ? 1 : 0) <= 0;
}

/** The entries a final-component glob matches, or `null` when the directory is unknown. */
function expandGlob(path: string): string[] | null {
  const parent = dirname(path);
  if (hasGlobChars(parent)) return null;
  try {
    const pattern = globPattern(basename(path));
    return readdirSync(canonicalPath(parent))
      .filter((name) => pattern.test(name))
      .map((name) => join(parent, name));
  } catch {
    return null;
  }
}

function isDirectoryPath(path: string): boolean {
  return remembered(diskMemo?.directory, path, () => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * The gate's own directories (recheck 3, SF1): a Hermes home (or profile home)
 * root, an approval home, a home's `approval/`, and its `scripts/`. Everything
 * else under a home (`workspace/`, `skills/`, `memories/`, `sessions/`) is
 * ordinary work, which matters because a hosted image runs ALL agent work under
 * `$HERMES_HOME`.
 */
function gateRootKind(directory: string): "home" | "approval-home" | "home-approval" | "scripts" | null {
  // Fix round 2 (path-parser differential): a backslash is a character of a
  // name on macOS and Linux, so a path holding one is judged on the kernel's
  // `/`-only split as well (a profile name with a backslash in it).
  const splittings = [directory.split(/[/\\]+/u)];
  if (process.platform !== "win32" && directory.includes("\\")) splittings.push(directory.split(/\/+/u));
  for (const split of splittings) {
    const kind = gateRootKindOf(split);
    if (kind !== null) return kind;
  }
  return null;
}

function gateRootKindOf(split: readonly string[]): "home" | "approval-home" | "home-approval" | "scripts" | null {
  // APRV-522: case folded, as the credential rule is, for a case-insensitive
  // volume (`grep -r . .APPROVAL`), by the full fold ({@link foldFileName}).
  const segments = split
    .filter((segment) => segment.length > 0)
    .map(foldNameLower);
  const last = segments[segments.length - 1];
  const isHome = (at: number): boolean =>
    segments[at] === ".hermes" ||
    (segments[at - 2] === ".hermes" && segments[at - 1] === "profiles" && segments[at] !== undefined);
  if (last === undefined) return null;
  if (isHome(segments.length - 1)) return "home";
  if (last === ".approval") return "approval-home";
  if (last === "approval" && isHome(segments.length - 2)) return "home-approval";
  if (last === "scripts" && isHome(segments.length - 2)) return "scripts";
  return null;
}

/**
 * A directory every write inside which is `policy.core` (APRV-511 refuter S2):
 * a `policy.core` directory other than a home root, whose own paths are judged
 * one by one.
 */
function isOrganDirectory(directory: string): boolean {
  const kind = gateRootKind(directory);
  return kind !== "home" && protectedPathClass(directory) === "policy.core";
}

/**
 * A glob or an unknown name written here may be an organ (SF1b). Since
 * APRV-511 that includes any directory that is itself `policy.core`
 * (`agent-hooks/`, `hermes-agent/`, `plugins/` and everything under them),
 * since every name written into one is.
 */
function writesIntoGateRoot(directory: string): boolean {
  return gateRootKind(directory) !== null || protectedPathClass(directory) === "policy.core";
}

/**
 * A directory a recursive read of which reads credentials (SF1a): the home
 * root, the approval home, a home's `approval/`, any directory under a home
 * that directly holds a credential file, and a process's directory under
 * `/proc` ({@link processEnvironment}).
 */
function holdsCredentials(directory: string): boolean {
  if (!isDirectoryPath(directory)) return false;
  if (processEnvironment(directory) === "above") return true;
  const kind = gateRootKind(directory);
  if (kind === "home" || kind === "approval-home" || kind === "home-approval") return true;
  if (
    !directory
      .split(/[/\\]+/u)
      .some((segment) => [".hermes", ".approval"].includes(foldNameLower(segment)))
  ) return false;
  return CREDENTIAL_FILE_NAMES.some((name) => existsSync(join(directory, name)));
}

const CREDENTIAL_FILE_NAMES: readonly string[] = [
  ".env",
  ".op.env",
  "auth.json",
  "config.yaml",
  "config.yml",
  "shell-hooks-allowlist.json",
  "shell-hooks-allowlist.json.lock",
];

function isTarExtract(args: readonly string[]): boolean {
  const first = args[0] ?? "";
  return args.some((arg) => arg === "--extract" || arg === "--get" || /^-[a-zA-Z]*x/u.test(arg)) ||
    (!first.startsWith("-") && first.includes("x"));
}

function flagValue(args: readonly string[], short: string, long: string | null): string | null {
  for (const [at, arg] of args.entries()) {
    if (arg === short) return args[at + 1] ?? null;
    if (arg.startsWith(short) && arg.length > short.length && !arg.startsWith("--")) return arg.slice(short.length);
    if (long !== null && arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
    if (long !== null && arg === long) return args[at + 1] ?? null;
  }
  return null;
}

/** Binaries every operand of which is a path they create, change or remove. */
const WRITE_EVERY_OPERAND: ReadonlySet<string> = new Set([
  "touch", "truncate", "mkdir", "rm", "rmdir", "shred", "tee", "unlink",
]);
/** Binaries whose LAST operand is the destination and the rest are sources. */
const WRITE_LAST_OPERAND: ReadonlySet<string> = new Set(["cp", "mv", "ln", "install", "rsync"]);
/** Binaries whose first operand is a mode or owner and the rest are paths. */
const WRITE_AFTER_FIRST_OPERAND: ReadonlySet<string> = new Set(["chmod", "chown", "chgrp"]);
/**
 * Binaries whose effect on the file system this pass models, or which have
 * none beyond their redirections (APRV-511 fix round 3, M(L5c-1)): after any
 * other non-read segment, a later `..` out of a directory is unknowable.
 */
const EFFECT_MODELED_BINS: ReadonlySet<string> = new Set([
  "touch", "truncate", "mkdir", "rm", "rmdir", "shred", "tee", "unlink",
  "cp", "mv", "ln", "install", "rsync", "chmod", "chown", "chgrp", "sed", "dd", "tar", "unzip", "curl", "wget",
  "cd", "pushd", "popd", "echo", "printf", "cat", "true", "false", ":", "test", "[", "sleep", "date", "head",
  "tail", "grep", "egrep", "fgrep", "rg", "sort", "uniq", "wc", "jq", "cut", "tr", "ls", "pwd", "basename",
  "dirname", "realpath", "readlink", "stat", "file", "diff", "cmp", "seq", "base64", "xxd", "od", "sha256sum",
  "shasum", "md5sum", "nl", "column", "rev", "tac", "paste", "comm",
]);
/** Readers that walk a directory they are handed. */
const RECURSIVE_READERS: ReadonlySet<string> = new Set([
  "grep", "egrep", "fgrep", "rg", "ag", "ack", "find", "tar", "zip", "du", "tree",
]);

/**
 * `path` resolved through the realpath of its deepest existing ancestor, so a
 * symlinked parent is judged by where it lands and a path that does not exist
 * yet is judged by where it would be created (APRV-445 recheck SF2(e)).
 */
export function canonicalPath(path: string, disk: DiskReads = DIRECT_DISK): string {
  // A caller that names no memo asks the call's own while one is live
  // ({@link memoReadsFor}): the answer is kept by path alone, whichever reads
  // made it.
  return remembered(diskMemo?.canonical, path, () => canonicalPathOnDisk(path, disk === DIRECT_DISK ? memoReadsFor(path, disk) : disk));
}

function canonicalPathOnDisk(path: string, disk: DiskReads): string {
  let current = path;
  const tail: string[] = [];
  for (let climbed = 0; ; climbed += 1) {
    // A path whose last many components do not exist: the deepest ancestor
    // that does is found by halving, not by climbing one component at a time.
    // Each climb resolved the whole remaining path, so a word of n components
    // cost n squared; this is the same answer in about log n resolutions.
    if (climbed === CANONICAL_CLIMBS) {
      const found = deepestExisting(current, disk);
      if (found !== null) {
        tail.reverse();
        return resolvePathSegments(found.real, [...found.rest, ...tail].join(sep));
      }
    }
    const real = disk.realpath(current);
    if (real !== null) return resolvePathSegments(real, ...tail.reverse());
    const parent = dirname(current);
    if (parent === current) return resolvePathSegments(path);
    tail.push(basename(current));
    current = parent;
  }
}

/**
 * The two disk lookups the landing readers make ({@link canonicalPath},
 * {@link kernelLanding}): a path's realpath (`null` where `realpathSync`
 * throws), and what `lstat` says of it (`undefined` where it, or the
 * `readlink` after it, throws; `null`, not a link; else the link's target).
 */
export interface DiskReads {
  realpath(path: string): string | null;
  link(path: string): string | null | undefined;
  /** The lstat and link the git-directory pass walks by ({@link readPathEntry}). */
  entry(path: string): PathEntry;
  /** The git-directory pass's walks, by path (kept by a memo; fresh per pass when absent). */
  readonly gitDirLandings?: Map<string, GitDirLanding>;
  /** The git-directory pass's tree-copy sources that hold a `.git` entry, by path (kept by a memo; fresh per pass when absent). */
  readonly gitTrees?: Map<string, boolean>;
  /** {@link kernelLanding}'s answers with no volatile test, by spelling (kept by a memo). */
  readonly kernelLandings?: Map<string, string | null>;
  /** {@link landingFormsOf}'s answers, by spelling (kept by a memo). */
  readonly landingForms?: Map<string, LandingForms>;
  /** A directory's entries, or the error code reading it gave ({@link listDirectory}). */
  list(path: string): Dirent[] | string;
}

/** Every lookup asks the disk: what every caller but the write pass uses. */
const DIRECT_DISK: DiskReads = {
  realpath(path) {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  },
  link(path) {
    try {
      const stat = lstatSync(path);
      return stat.isSymbolicLink() ? readlinkSync(path) : null;
    } catch {
      return undefined;
    }
  },
  list: listDirectory,
  entry: readPathEntry,
};

/**
 * Each path asked once (cost, #686's COST686 lines): the write pass lands
 * thousands of words that share their parents, and each landing walked the
 * same ancestors again. Made for one `classifyForHook` call and dropped with
 * it, under the pass's own premise that the disk does not change within one
 * call ("one disk reading per spelling per line").
 */
export function memoDiskReads(): DiskReads {
  const reals = new Map<string, string | null>();
  // One lstat per path for both readers of it: `link` (the write pass) and
  // `entry` (the git-directory pass, which keeps the error code).
  const entries = new Map<string, PathEntry>();
  // The entries a listing names as regular files: a path directly under one
  // is no entry, and its lstat says so with ENOTDIR (a file holds no names),
  // so it is answered without asking (a copy into a pattern of every entry
  // tests each entry's `.git` and its source's name under each). Only a
  // regular file: a directory or a link is asked as before.
  const files = new Set<string>();
  const entry = (path: string): PathEntry => {
    let found = entries.get(path);
    if (found === undefined) {
      found = files.has(dirname(path)) ? { error: "ENOTDIR" } : readPathEntry(path);
      entries.set(path, found);
    }
    return found;
  };
  // As DIRECT_DISK.link: `undefined` when the lstat fails or a link's target cannot be read.
  const link = (path: string): string | null | undefined => {
    const found = entry(path);
    return "link" in found ? found.link : undefined;
  };
  const realpath = (path: string): string | null => {
    if (reals.has(path)) return reals.get(path) as string | null;
    let real: string | null;
    const parent = dirname(path);
    const leaf = basename(path);
    const normal = path.startsWith("/") && !path.endsWith("/") && !/\/\.{0,2}\//u.test(`${path}/`.slice(1));
    if (parent === path || !normal || leaf.length === 0 || leaf === "." || leaf === "..") {
      real = DIRECT_DISK.realpath(path);
    } else {
      // A path resolves only through its parent: the parent's realpath, read
      // once for all its entries, then this one entry. Where the parent does
      // not resolve, neither does the path; a plain entry is the parent's
      // realpath and its own name, as `realpathSync` spells it; a link is
      // resolved whole, as before.
      const up = realpath(parent);
      if (up === null) real = null;
      else {
        const joined = up === "/" ? `/${leaf}` : `${up}/${leaf}`;
        const entry = link(joined);
        real = entry === undefined ? null : entry === null ? joined : DIRECT_DISK.realpath(path);
      }
    }
    reals.set(path, real);
    return real;
  };
  const lists = new Map<string, Dirent[] | string>();
  const list = (path: string): Dirent[] | string => {
    const known = lists.get(path);
    if (known !== undefined) return known;
    const found = listDirectory(path);
    lists.set(path, found);
    // The listing already says which entries are links: an entry it names as
    // anything else is read as the lstat would read it (`link: null`), so a
    // directory's entries are not each asked again (the unclosed-`[` line
    // lands every entry). A link, or an entry of a type the listing does not
    // give, is still read by lstat.
    if (typeof found !== "string") {
      for (const each of found) {
        if (each.isSymbolicLink()) continue;
        if (!(each.isFile() || each.isDirectory() || each.isFIFO() || each.isSocket() || each.isBlockDevice() || each.isCharacterDevice())) continue;
        const at = path === "/" ? `/${each.name}` : `${path}/${each.name}`;
        if (!entries.has(at)) entries.set(at, { link: null });
        if (each.isFile()) files.add(at);
      }
    }
    return found;
  };
  return { realpath, link, list, entry, gitDirLandings: new Map(), gitTrees: new Map(), kernelLandings: new Map(), landingForms: new Map() };
}

/** How many components {@link canonicalPath} climbs one at a time before it halves. */
const CANONICAL_CLIMBS = 32;

/**
 * The deepest ancestor of `path` (or `path` itself) that resolves, as its
 * realpath and the components below it, found by halving. `null` when `path`
 * is not an absolute POSIX path in normal form (no empty, `.` or `..`
 * component, no trailing separator), or when even the root does not resolve:
 * the caller then climbs as it always did.
 *
 * Halving is sound because resolving is monotone along a normal-form path:
 * when a prefix resolves, every shorter prefix resolves (it was traversed to
 * get there). So the longest resolving prefix, which climbing from the leaf
 * finds first, is the boundary a binary search finds. A `..` would break that
 * (`realpathSync` cancels it textually, so `a/x/../b` can resolve where `a/x`
 * does not), which is why such a path is left to the climb.
 */
function deepestExisting(path: string, disk: DiskReads): { real: string; rest: string[] } | null {
  if (sep !== "/" || !path.startsWith("/")) return null;
  const names = path.slice(1).split("/");
  if (path.length > 1 && names.some((name) => name.length === 0 || name === "." || name === "..")) return null;
  if (path.length === 1) names.length = 0;
  const resolves = (count: number): string | null => disk.realpath(`/${names.slice(0, count).join("/")}`);
  let real = resolves(0);
  if (real === null) return null;
  let low = 0;
  let high = names.length;
  while (low < high) {
    const middle = low + Math.ceil((high - low) / 2);
    const found = resolves(middle);
    if (found === null) high = middle - 1;
    else {
      low = middle;
      real = found;
    }
  }
  return { real, rest: names.slice(low) };
}

/** The symlink hops the kernel follows before it answers ELOOP (Linux and macOS: 40 / 32). */
const KERNEL_LINK_HOPS = 40;

/**
 * `from` and `text` as ONE absolute spelling, with every `..` kept (APRV-511
 * fix round 3, M(L5c-1)). Joined by string, never by `path.resolve` or `join`,
 * because both cancel `k/..` before anything can ask what `k` is.
 */
function spelledAbsolute(from: string, text: string): string {
  return isAbsolute(text) ? text : `${from.replace(/\/+$/u, "")}/${text}`;
}

/**
 * Where the KERNEL lands an absolute spelling (APRV-511 fix round 3, M(L5c-1)).
 *
 * Node's `realpathSync` (and {@link canonicalPath}, built on it) normalises
 * `..` textually first, so `k/../.op.env` with `k -> ~/.hermes/skills` is judged
 * as `./.op.env` while the shell opens `~/.hermes/.op.env`. Here each component
 * is looked up in order as the kernel does: a symlink is replaced by its
 * target (a relative one resolved against the link's own directory), and `..`
 * steps to the parent of what has been RESOLVED so far. Past the first
 * component that does not exist (or cannot be read), the rest is applied
 * lexically. `..` after a link to a FILE (where the kernel says ENOTDIR) steps
 * to the file's directory: an answer for a path the shell refuses to open can
 * only be stricter than none.
 *
 * `null` means the landing is unknowable: a link loop past
 * {@link KERNEL_LINK_HOPS}, or a `/proc/<pid>/{cwd,root,fd,…}` handle, which
 * names a directory of the process that RUNS the command (the agent's shell),
 * not of this hook. With `volatile` (the shell pass), a `..` is unknowable too
 * when what it climbs out of is something an earlier segment of the same
 * command writes, links, moves, deletes or extracts into (whether or not it
 * exists yet), or follows a program whose effects that pass does not model:
 * `ln -s ~/.hermes/skills k && cat k/../.op.env` plants the link this hook
 * cannot see, and `..` out of it lands wherever the link will point.
 */
function kernelLanding(spelled: string, volatile: ((path: string) => boolean) | null = null, disk: DiskReads = DIRECT_DISK): string | null {
  // With no volatile test the answer is the disk's alone: kept for the call
  // where the disk reads are (every entry of a listed directory lands its
  // parent again).
  const kept = volatile === null ? disk.kernelLandings : undefined;
  if (kept === undefined) return kernelLandingWalk(spelled, volatile, disk);
  const known = kept.get(spelled);
  if (known !== undefined) return known;
  const walked = kernelLandingWalk(spelled, null, disk);
  kept.set(spelled, walked);
  return walked;
}

function kernelLandingWalk(spelled: string, volatile: ((path: string) => boolean) | null, disk: DiskReads, visit?: (name: string) => unknown): string | null {
  const queue = spelled.split("/").filter((part) => part.length > 0 && part !== ".");
  if (
    queue[0] === "proc" &&
    queue[1] !== undefined &&
    /^(?:self|thread-self|\d+)$/u.test(queue[1]) &&
    (queue[2] === undefined || /^(?:cwd|root|fd|fdinfo|map_files|task|exe)$/u.test(queue[2]))
  ) {
    return null;
  }
  let resolved = "/";
  let missing = false;
  let hops = 0;
  // Walked last first from here on, so the next component is a pop: a shift
  // from the front of a long array moves every other component each time.
  queue.reverse();
  while (queue.length > 0) {
    const part = queue.pop() as string;
    if (part === "..") {
      if (volatile !== null && volatile(resolved)) return null;
      resolved = dirname(resolved);
      continue;
    }
    const next = resolved === "/" ? `/${part}` : `${resolved}/${part}`;
    visit?.(next);
    if (missing) {
      resolved = next;
      continue;
    }
    const link = disk.link(next);
    if (link === undefined) {
      // Absent, unreadable (a 0700 home under co-location), or under a file:
      // the rest of the spelling is applied lexically.
      missing = true;
      resolved = next;
      continue;
    }
    if (link === null) {
      resolved = next;
      continue;
    }
    hops += 1;
    if (hops > KERNEL_LINK_HOPS) return null;
    const parts = link.split("/").filter((piece) => piece.length > 0 && piece !== ".");
    if (link.startsWith("/")) resolved = "/";
    for (let index = parts.length - 1; index >= 0; index -= 1) queue.push(parts[index] as string);
  }
  return resolved;
}

/**
 * Both readings of where an absolute spelling lands (APRV-511 fix round 3,
 * M(L5c-1)): the LEXICAL one this hook has always judged (`..` cancelled
 * first, then the realpath of the deepest existing ancestor) and the KERNEL one
 * ({@link kernelLanding}). Every caller judges each and keeps the stricter
 * class; `unknown` says the kernel reading could not be placed, which the
 * caller answers with the stricter class outright.
 */
function landingPaths(
  spelled: string,
  volatile: ((path: string) => boolean) | null = null,
  disk: DiskReads = DIRECT_DISK,
): { paths: string[]; unknown: boolean } {
  const lexical = canonicalPath(resolvePathSegments(spelled), disk);
  const kernel = kernelLanding(spelled, volatile, disk);
  if (kernel === null) return { paths: [lexical], unknown: true };
  return { paths: kernel === lexical ? [lexical] : [lexical, kernel], unknown: false };
}

/** The environment variable that turns the sandbox requirement on (APRV-193). */
export const REQUIRE_SANDBOX_ENV = "APPROVAL_HOOK_REQUIRE_SANDBOX";

/**
 * The fixed remedy a `fetch-output-unknown` refusal carries when a `$`-first
 * word in curl's or wget's option slot caused it (0.4.7, EDGEOS-BLOCK).
 *
 * Core 0.4.6 (APRV-511) holds `curl "${BASE:-https://h}/x"`: the expansion
 * could be `-o <organ path>`, so the download's output is unknown, the class is
 * `policy.core`, and a policy that reserves that class denies outright. The
 * refusal said why and nothing about the shape that runs. The same word as
 * `--url`'s value sits in a value slot, where curl reads it as the URL whatever
 * it starts with, and classifies by its method. wget has no `--url`, so the
 * line names curl for both.
 *
 * Text only: the class, the rule and the code are unchanged, and nothing here
 * widens a verdict.
 */
export const FETCH_DOLLAR_WORD_REMEDY =
  'Remedy: a word that starts with `$` stands where curl and wget read options, so its value could turn it into `-o <path>` and the download\'s output cannot be known. If that word is the URL, pass it as the value of `--url` (`curl --url "$VAR/..."`), which keeps the output known; wget has no `--url`, so use `curl --url` instead.';

/**
 * {@link FETCH_DOLLAR_WORD_REMEDY}, prefixed with a space, when a segment that
 * earned `reserved` did so by rule `fetch-output-unknown` on a word that
 * starts with `$`; otherwise the empty string, so every other cause of the rule
 * (an unknown option, a config source, an ambiguous prefix, an unplaceable
 * output value) keeps its refusal byte for byte.
 *
 * `fetchOutputs` reports the first unknowable word verbatim, and only its
 * option-slot test reports a positional word; every other cause reports the
 * option as spelled, which starts with `-`. So a bound path starting with `$`
 * is exactly the `$`-first option-slot cause.
 */
export function fetchOutputRemedy(segments: readonly ClassifiedSegment[] | undefined, reserved: string): string {
  const fired = (segments ?? []).some(
    (segment) =>
      segment.class === reserved &&
      segment.rule === "fetch-output-unknown" &&
      segment.path !== undefined &&
      segment.path.startsWith("$"),
  );
  return fired ? ` ${FETCH_DOLLAR_WORD_REMEDY}` : "";
}

/**
 * Must this command have been written `approval sandbox -- …`? (APRV-193.)
 *
 * Returns the deny detail, or `null` to proceed. Four conditions, and every one
 * of them is a narrowing, so the answer is `null` for everything the operator
 * did not deliberately ask about:
 *
 * 1. the operator set `APPROVAL_HOOK_REQUIRE_SANDBOX=1`;
 * 2. some segment runs code this runtime did not author
 *    (`CODE_EXECUTING_RULES`: `npm test`, `node x.mjs`, `tsc`, `make`…);
 * 3. that segment is not already inside the runtime's own wrapper. A
 *    hand-written `sandbox-exec -f mine.sb` does NOT satisfy it, because a
 *    profile a caller wrote can allow everything, and a requirement met by
 *    writing your own permission is not a requirement;
 * 4. no class of the command is manual. A manual command is going to a human,
 *    and a human's grant over these exact bytes is the authority to reach the
 *    world — the same line `approval run` draws at the token.
 *
 * The environment variable is read in the strict direction only: setting it can
 * refuse commands that would otherwise run, and nothing an agent can set makes
 * this function return `null` where it would otherwise deny (SPEC.md §11.1
 * invariant 4).
 */
export function sandboxRequirement(
  segments: readonly ClassifiedSegment[] | undefined,
  autonomies: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env[REQUIRE_SANDBOX_ENV] !== "1") return null;
  if (segments === undefined) return null;
  if (autonomies.some((autonomy) => autonomy === "manual")) return null;
  const unwrapped = segments.filter(
    (segment) => CODE_EXECUTING_RULES.includes(segment.rule) && segment.sandbox !== "runtime",
  );
  if (unwrapped.length === 0) return null;
  const first = unwrapped[0] as ClassifiedSegment;
  const external = first.sandbox === "external";
  // Refuter S1: an `exec.code` segment is named by its program's hash, never
  // by its text (the segment text IS the program for an inline form).
  const named =
    first.execCode === undefined ? JSON.stringify(first.text) : describeProgram(first.execCode);
  return `${REQUIRE_SANDBOX_ENV}=1, and this command runs code the runtime did not author: ${named} (rule ${first.rule}), ${external ? "under a profile this runtime did not write, which is a permission you granted yourself" : "with the session's own network"}. A command like this executes whatever is in the files it names, so its class describes what was typed rather than what will happen. Re-run it as \`approval sandbox -- <command>\`: it classifies the same, it is allowed the same, and it runs with no way out to the network (docs/sandboxed-exec.md). Nothing was appended.`;
}

/** The window standing over `logPath`, and the records it was derived from. */
interface WindowLookup {
  window: OpenWindow | null;
  /**
   * The verified records, when the read succeeded. Handed to `harnessFloor` and
   * `unattendedGuard` so the closed path pays for ONE verified read (APRV-209),
   * and `null` where the log could not be read or did not verify — which is
   * also, and not coincidentally, the case where there is no window.
   *
   * Since APRV-294 they are handed to the OPEN path too, together with
   * {@link WindowLookup.head}: the bypass append records the window this read
   * derived, against the head this read observed, so the decision and the record
   * are one read rather than two that may disagree.
   */
  records: EventRecord[] | null;
  /** The chain head that read observed, for the bypass append's precondition. */
  head: { seq: number; hash: string } | null;
}

/**
 * Is a window open over this log?
 *
 * Fails closed on every axis and reports NOTHING when it does. An absent log,
 * an unreadable one, a torn tail, a chain that does not verify: each yields no
 * window, and the caller falls through to the path it has always taken, where
 * `hook-log-unreachable` and `hook-io` fire in the same words at the same
 * places. A bypass derived from bytes nobody verified would be a bypass anyone
 * able to write the file could grant themselves, which is the whole reason the
 * window's state lives in the log rather than beside it.
 *
 * The existence probe is the same one the gated path makes further down, and it
 * is made FIRST so that a hook pointed at a directory with no log does no
 * verification work before saying so.
 */
function lookupWindow(logPath: string): WindowLookup {
  if (!existsSync(logPath) && !existsSync(dirname(logPath))) {
    return { window: null, records: null, head: null };
  }
  const read = readVerifiedRecords(logPath);
  if (!read.ok) return { window: null, records: null, head: null };
  return { window: openGateWindow(read.records), records: read.records, head: read.head };
}

/**
 * The banner every bypassed call prints to STDERR.
 *
 * Loud, and on stderr rather than in the decision reason, because the two have
 * different readers: the reason is read by the harness and by the agent, and
 * this is read by the person who opened the window and may have forgotten it is
 * open. It names the seq of the record that authorized the bypass and the one
 * that recorded it, so both ends are greppable from the log alone.
 */
function bypassBanner(window: OpenWindow, classes: readonly string[], seq: number): string {
  return [
    "!! APPROVAL GATE OPEN — this command was NOT approved !!",
    `   window seq ${String(window.seq)}, opened by ${window.openedBy}, expires ${window.expiresAt}`,
    `   reason: ${window.reason}`,
    `   classes: ${classes.join(", ")}; recorded as gate.bypassed seq ${String(seq)}`,
    "   close it with `approval gate close`",
    "",
  ].join("\n");
}

/**
 * The bypass path: classify anyway, refuse the things the window never reaches,
 * record the call, and only then allow it.
 *
 * ### What the window does NOT reach, and why each one stays
 *
 *  - **A command the classifier cannot read** (`hook-opaque`,
 *    `hook-unclassified`, `hook-unparseable`). The window is a suspension of the
 *    policy's ANSWER, and an opaque command has no question to suspend: nothing
 *    here can establish that a `bash -c` string does not write into the log.
 *  - **`log.mutate`.** The window suspends the policy; the log is what the
 *    window itself is derived from, and a bypass that could rewrite the log
 *    could rewrite its own authorization. Refused unconditionally, with no
 *    policy consulted, because this rule is not the policy's to relax.
 *  - **Any class the policy reserves to human hands** (§11.1 invariant 9). A
 *    human-only class is inert to agents by construction, and a window opened by
 *    a human does not lend an agent the human's hands.
 *
 * ### The policy is loaded, best-effort
 *
 * For the protected-path set the classifier needs, and for the human-only
 * check. A policy that will not load is exactly the failure a window is opened
 * to repair, so a load failure is a NOTE on the verdict rather than a refusal;
 * the protected-path set is then empty and the human-only check has nothing to
 * resolve against, which the note says in as many words.
 *
 * ### Record, then allow
 *
 * §11.1 invariant 8, and the same order `recordUnattended` uses: a bypassed
 * command that ran and left no record is the one state this feature must not be
 * able to reach, so an append failure is a deny.
 */
function* runBypass(
  streams: Streams,
  input: HookInput,
  adapter: HarnessAdapter,
  cwd: string,
  logPath: string,
  flags: Record<string, string | boolean>,
  actor: string,
  window: OpenWindow,
  /**
   * The verified read `window` was derived from (APRV-294), handed on to the
   * append so the same records answer "is a window open" and "which head does
   * this record chain onto". `null` is not reachable from the caller — a window
   * implies a read that produced it — and is accepted so the seam has one
   * shape.
   */
  decidedOn: { records: EventRecord[]; head: { seq: number; hash: string } | null } | null,
  /**
   * The harness ceiling this call runs under, as `commandHook` worked it out:
   * the stated or assumed cap, less what an embedding caller already spent in
   * line. The read's deadline follows it here as on the closed path. A window
   * suspends the policy, not the clock: the hook must still answer before the
   * harness stops listening (review of ab74cfbb: this path took the default
   * 15 s whatever the ceiling was).
   */
  harnessCapMs: number | null,
  /**
   * GLOB-WRITE: the listings made before the steps ran, or `null` (strict). The
   * window describes the call as the closed path does, and the listing pass's
   * time comes out of this read's deadline as it does there.
   */
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): GateSteps<number> {
  const codexCommand =
    adapter.kind === "codex" ? codexBinding(input, cwd).payload.command : undefined;
  const scope = hookScope(flags, cwd);
  const load = loadPolicy(
    scope.options.policy?.file === undefined
      ? { dir: scope.options.policy?.dir ?? cwd }
      : { file: scope.options.policy.file },
  );
  const protectedPaths = load.ok ? (load.policy.protected_paths ?? []) : [];
  const policyNote = load.ok
    ? null
    : `the policy did not load (${load.code}: ${load.message}), so no protected path beyond the built-ins was known here and no class could be resolved to human-only`;

  const described = describeToolCall(
    describeDeadlineMs(harnessCapMs),
    input,
    adapter,
    protectedPaths,
    cwd,
    // APRV-347. The window suspends the POLICY, not the classification: a read
    // outside the scope is described as one here too, so the bypass RECORD says
    // what was actually authorized rather than calling it an ordinary read.
    resolveReadRoots(
      cwd,
      policyRootOf(load, scope.root),
      load.ok ? load.policy.read_scope?.roots : undefined,
    ),
    // APRV-499. The window suspends the policy's ANSWER, not its mapping: a
    // mapped or unmapped tool is described under its class here too, so the
    // bypass record names it.
    load.ok ? load.policy : null,
    // Fix round 1 (refutations S1 and B1): "not a gated tool" is believed only
    // from an attested policy that loads. A policy that did not load, or one
    // nobody attested, cannot say a tool is outside the gate, so the call is
    // described under harness.tool.unmapped and the bypass records it: a
    // window being open does not let a call run unrecorded.
    unclaimedStanding(scope.options, cwd, input.toolName, decidedOn?.records ?? null).kind ===
      "ungated",
    // APRV-510: the window does not reach `exec.code`. Opening the class is a
    // policy statement, and the window suspends the policy; an opaque program is
    // the case this path already names as one nothing here can vouch for.
    closedExecCodeGate("window"),
    resolveWriteScope(cwd, policyRootOf(load, scope.root), load.ok ? load.policy : null),
    globListings,
  );
  // APRV-545: a refusal the window path prints is recorded on the same terms
  // as the closed path's, after it is printed. A policy that did not load has
  // no switch, so nothing is recorded under it.
  const refusalNote = newRefusalNote();
  if (load.ok) {
    refusalNote.on = load.policy.audit?.record_refusals === true;
    refusalNote.policyPath = load.source.path;
    refusalNote.policySha256 = load.bytesSha256 ?? null;
    refusalNote.logPath = logPath;
  }
  noteDescribed(refusalNote, described, adapter, input);
  const deny = (out: Streams, code: string, detail: string, harness: HarnessKind): number => {
    const exit = denyVerdict(out, code, detail, harness);
    // Nothing after the printed deny may change it: whatever the hand-off
    // throws is swallowed here, so the exit code above is the one returned.
    try {
      handOffRefusal(refusalNote, code, harness, () => refusalTaskOf(input, adapter, cwd), out.err);
    } catch {
      // The record is lost; the deny the agent already has is not touched.
    }
    return exit;
  };
  if (described.kind === "deny" || (described.kind === "gated" && described.abstain !== undefined)) {
    const refused = described.kind === "deny" ? described : (described.abstain as { code: string; detail: string });
    return deny(
      streams,
      refused.code,
      `${refused.detail} The open window does not reach this: a command the classifier cannot read is a command nothing here can establish is safe to run unapproved.`,
      adapter.kind,
    );
  }
  if (described.kind === "allow") {
    return allow(streams, described.reason, adapter.kind, codexCommand);
  }
  const classes = described.classes;
  if (classes.length === 0) {
    // The gate's own CLI, including `approval gate close`. Allowed with no
    // record for the reason it is allowed outside a window: gating the gate
    // with the gate recurses, and a window that recorded its own closing verb
    // would be recording the act that ends it.
    return allow(
      streams,
      "the approval CLI is the gate itself and is not gated by it",
      adapter.kind,
      codexCommand,
    );
  }

  // Decision E (`core/write-scope.ts`): as recommended, the window treats the
  // guarded write class as any `manual` class and lets it through, recorded.
  // The other ruling keeps a card for it even inside a window.
  if (DECISION_E_WINDOW === "refuse" && classes.includes(WRITE_GUARDED_CLASS)) {
    return deny(
      streams,
      "hook-window-guarded-write",
      `${WRITE_GUARDED_CLASS} is not reachable through the open window: a write onto the guarded list, or to a target this hook cannot read, waits for a human's decision even while a window is open. Nothing was appended.`,
      adapter.kind,
    );
  }

  const mutation = classes.find((cls) => cls === "log.mutate");
  if (mutation !== undefined) {
    return deny(
      streams,
      "hook-class-human-only",
      `${mutation} is never reachable through the open window: the window suspends the POLICY, and the log is what the window itself is derived from. A bypass able to write the log could rewrite its own authorization. Nothing was appended; a human writes the log directory by hand or not at all.`,
      adapter.kind,
    );
  }

  if (load.ok) {
    // APRV-354, above the human-only check here for the same reason it sits
    // above it on the ordinary path. A window suspends what the policy DECIDES;
    // it cannot supply a decision the policy never made. A launch the policy
    // names no rule for is not a class the window is holding open — it is a
    // class nobody has opted into — so the window does not reach it either.
    const unruled = classes.find((cls) => harnessLaunchNeedsRule(cls, resolvePolicy(load, cls)));
    if (unruled !== undefined) {
      return deny(
        streams,
        "hook-harness-launch-unruled",
        `${harnessLaunchUnruledRefusal(unruled, "this command may not run under an agent")} An open window does not reach it: a window suspends what the policy decides, and this is a class the policy has not spoken about at all.`,
        adapter.kind,
      );
    }
    const reserved = classes.find(
      (cls) => resolvePolicy(load, cls).autonomy === "human-only",
    );
    if (reserved !== undefined) {
      return deny(
        streams,
        "hook-class-human-only",
        `${humanOnlyRefusal(reserved, "this command may not run under an agent")} An open window does not reach it: the window suspends what the policy DECIDES, and a human-only class is one the policy reserves to human hands, which a window opened by a human does not lend to an agent (SPEC.md §11.1 invariant 9).${fetchOutputRemedy(described.segments, reserved)}`,
        adapter.kind,
      );
    }
  }

  // APRV-227, resolved here because here is where a record is written. The
  // window path is the one a human comes back to read, so the binary that
  // printed the allow is named on it.
  const provenance = harnessProvenance(adapter.kind, input.harnessVersion);

  // APRV-473 refuter: the bypass record is this path's authorization, exactly
  // as `execution.started` is the gated path's, so a signal held through the
  // stdin read is dispatched before it is written (`BEFORE_SPEND`, taken
  // inside `spendUnderLock`, after any wait for the log's lock, which yields:
  // APRV-478).
  const recorded = yield* spendUnderLock(logPath, undefined, (append, round) =>
    recordGateBypass(
      logPath,
      {
        tool: input.toolName,
        summary: truncate(described.headline, SUMMARY_LIMIT),
        classes,
        payloadHash: payloadHash(described.payload),
        ...(input.sessionId === UNKNOWN_SESSION ? {} : { sessionId: input.sessionId }),
        ...(input.toolUseId === null ? {} : { toolUseId: input.toolUseId }),
        ...(input.cwd.length === 0 ? {} : { cwd: input.cwd }),
        ...(provenance === null ? {} : { harness: provenance }),
      },
      actor,
      { append },
      // APRV-294: the window this verdict was decided under, and the read it
      // was decided on. The append uses both, so a window that ended in
      // between is reported as the thing that happened rather than as "no
      // window is open". The read seeds the FIRST round only: a later round
      // exists because another writer took the lock, so that read's head is
      // already known to be stale, and `recordGateBypass` re-reads.
      {
        openedSeq: window.seq,
        ...(decidedOn === null || round > 1 ? {} : { read: decidedOn }),
      },
    ),
  );
  if (!recorded.ok) {
    // Invariant 8: the record lands before the allow, so a refusal here is a
    // deny even though a window is open. `append-failed` reaches the caller
    // through the family reserved for a code the writer produced, and so does
    // `gate-window-closed` (APRV-294), which says the window stood when this
    // process classified the command and does not stand now.
    return deny(
      streams,
      `hook-gate-refused:${recorded.code}`,
      `${recorded.message} A window being open does not let a call run unrecorded: the record is what makes the bypass reviewable, so nothing runs without it.`,
      adapter.kind,
    );
  }

  streams.err(bypassBanner(window, classes, recorded.record.seq));
  const notes = [...described.notes, ...(policyNote === null ? [] : [policyNote])];
  return allow(
    streams,
    `gate-open: ${classes.join(", ")} bypassed by the window opened at seq ${String(window.seq)} by ${window.openedBy} (expires ${window.expiresAt}); recorded as gate.bypassed seq ${String(recorded.record.seq)}${notes.length === 0 ? "" : ` (${notes.join("; ")})`}`,
    adapter.kind,
    codexCommand,
  );
}

/** The flags a harness hook takes ({@link runHarnessHook}). */
const HARNESS_HOOK_FLAGS = {
  ...COMMON_FLAGS,
  ...POLICY_FLAGS,
  "--log": "string",
  "--as": "string",
  "--timeout": "string",
  "--interval": "string",
  "--retry-grace": "string",
  "--harness-cap": "string",
} as const;

/**
 * The harness ceiling `argv` states or the adapter assumes, read the way
 * {@link runHarnessHook} reads it (`--harness-cap`), for the listing pass that
 * runs before it (GLOB-WRITE). An argv that does not parse states nothing; the
 * hook itself refuses it after.
 */
function harnessCapOfArgv(argv: readonly string[], adapter: HarnessAdapter): number | null {
  const parsed = parseFlags([...argv], HARNESS_HOOK_FLAGS);
  const capText = parsed.ok ? stringFlag(parsed.flags, "--harness-cap") : null;
  return effectiveHarnessCapMs(adapter, capText === null ? null : parseDuration(capText));
}

/**
 * What the listing pass of one call cost (GLOB-WRITE, {@link commandHookYielding}),
 * keyed by the listings it handed on. It runs before the call is described and
 * after the harness started its timer, so its time comes out of the describe
 * deadline and counts as reading time ({@link waitAfterRead}). `overran`: its
 * classification was stopped at the deadline, and the call is refused.
 */
const listingCosts = new WeakMap<ReadonlyMap<string, GlobListing>, { spentMs: number; overran: boolean }>();

function listingCostOf(globListings: ReadonlyMap<string, GlobListing> | null): { spentMs: number; overran: boolean } {
  return (globListings === null ? undefined : listingCosts.get(globListings)) ?? { spentMs: 0, overran: false };
}

function* runHarnessHook(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string,
  adapter: HarnessAdapter,
  waitSeam: HookWaitSeam | null,
  /** GLOB-WRITE: listings made before the steps ran, or `null` (strict). */
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): GateSteps<number> {
  // Codex and (APRV-445) Hermes answer a misconfigured entry with a verdict:
  // on both a usage error's empty stdout is a harness that runs the call, and
  // on Hermes a non-zero exit with an empty stdout is an allow outright.
  const configurationError = (message: string): number =>
    adapter.kind === "codex" || adapter.kind === "hermes"
      ? deny(streams, "hook-io", message, adapter.kind)
      : usageError(streams, message);
  const parsed = parseFlags(argv, HARNESS_HOOK_FLAGS);
  if (!parsed.ok) return configurationError(parsed.message);
  if (boolFlag(parsed.flags, "--help") || boolFlag(parsed.flags, "-h")) {
    // APRV-243. Grok's help carries the `.grok/hooks/*.json` the human commits,
    // because that file's `timeout` is load-bearing: it must exceed `--timeout`
    // or Grok abandons the hook mid-wait and, failing open, runs the command.
    // Muse gets its own for the same reason and one more: its `.muse/hooks.json`
    // shape is not Claude's file under a different name, and an operator who
    // guessed would get "Hooks: 0 runnable" and a session that looks gated.
    // Hermes gets its own for a third reason on top of those two (APRV-398):
    // the file the human commits is YAML, it is not in the repository at all
    // (`$HERMES_HOME/config.yaml`), and the entry carries the one key that
    // decides whether this adapter is a gate or a backstop — `fail_closed`. A
    // reader who copied a JSON block from another harness's help would install
    // nothing.
    const harnessHelp =
      adapter.kind === "grok"
        ? HOOK_GROK_HELP
        : adapter.kind === "muse"
          ? HOOK_MUSE_HELP
          : adapter.kind === "hermes"
            ? HOOK_HERMES_HELP
            : HOOK_HELP;
    streams.out(`${harnessHelp}\n`);
    return EXIT_OK;
  }
  const extra = parsed.positionals[0];
  if (extra !== undefined) {
    return configurationError(`unexpected argument ${JSON.stringify(extra)}`);
  }

  const asFlag = stringFlag(parsed.flags, "--as");
  const actor = asFlag ?? adapter.defaultActor;
  if (!PRINCIPAL_ACTOR.test(actor)) {
    return configurationError(
      `--as expects agent:<id> or human:<id>, got ${JSON.stringify(asFlag)}`,
    );
  }

  const timeoutText = stringFlag(parsed.flags, "--timeout") ?? DEFAULT_TIMEOUT;
  const timeoutMs = parseDuration(timeoutText);
  if (timeoutMs === null) {
    return configurationError(
      `--timeout expects a duration like 30s, 9m, got ${JSON.stringify(timeoutText)}`,
    );
  }
  const intervalText = stringFlag(parsed.flags, "--interval");
  const intervalMs = intervalText === null ? DEFAULT_INTERVAL_MS : parseDuration(intervalText);
  if (intervalMs === null) {
    return configurationError(
      `--interval expects a duration like 500ms, 2s, got ${JSON.stringify(intervalText)}`,
    );
  }
  // APRV-287. How long the question outlives the wait, for the retry that
  // adopts it. The duration grammar has no zero, so the shortest window is
  // `1ms`, which withdraws as the wait expires.
  const graceText = stringFlag(parsed.flags, "--retry-grace");
  const graceMs = graceText === null ? HOOK_RETRY_GRACE_MS : parseDuration(graceText);
  if (graceMs === null) {
    return configurationError(
      `--retry-grace expects a duration like 5m, 30s, 1ms, got ${JSON.stringify(graceText)}`,
    );
  }
  // APRV-423. The ceiling this process runs under, which the hook cannot
  // discover for itself: the harness spawns it and tells it nothing. The
  // OPERATOR states the entry timeout they configured, and the adapter
  // contributes the harness's own documented maximum where its contract has
  // one. The smaller wins, because a stated cap above a contractual ceiling is
  // a statement the harness will not honour, and a cap may only ever shorten
  // the window (SPEC.md §11.1 invariant 4).
  const capText = stringFlag(parsed.flags, "--harness-cap");
  const statedCapMs = capText === null ? null : parseDuration(capText);
  if (capText !== null && statedCapMs === null) {
    return configurationError(
      `--harness-cap expects a duration like 300s, 4m, got ${JSON.stringify(capText)}`,
    );
  }
  // Second review pass. A stated cap is clamped to the contractual ceiling
  // (Hermes will not honour an entry above 300 s however it is written); an
  // absent flag takes the harness's DEFAULT bound where the adapter documents
  // one, and only then falls back to the ceiling. The default is the stricter
  // number on purpose: an operator who has said nothing is assumed to run the
  // harness as shipped, and a runtime that assumed the ceiling instead would
  // assert a deadline the harness will not keep (APRV-410 with a fictional
  // T+240 s, which is exactly what the first pass did on a default Hermes).
  const capMs = effectiveHarnessCapMs(adapter, statedCapMs);
  // APRV-427 review: charged for the time the call spent before this line,
  // using the remainder the embedding caller admitted it on, unchanged. See
  // HookWaitSeam.remainingCapMs.
  const remainingCapMs = waitSeam?.remainingCapMs;
  const harnessCapMs =
    capMs === null || remainingCapMs === undefined
      ? capMs
      : Math.max(0, Math.min(capMs, remainingCapMs));
  const harnessCapStated = statedCapMs !== null;

  const parsedInput = parseHookInput(readStdin(), adapter.camelCaseEnvelope === true);
  if (!parsedInput.ok) return deny(streams, "hook-io", parsedInput.detail, adapter.kind);
  const input = parsedInput.input;

  if (adapter.kind === "codex") {
    const checked = checkCodexHookInput(input, cwd);
    if (!checked.ok) {
      // APRV-311. WHICH PHASE the malformed event belongs to decides which
      // vocabulary refuses it, and until now both took the pre-execution one.
      // A `PostToolUse` event naming an unsupported tool, or carrying an id
      // this adapter will not accept, printed
      // `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}`
      // at exit 0: a permission decision about a call that has already run, in
      // the same words the pre-execution refusal uses, so nothing downstream
      // could tell the two apart. Nothing was ever going to be authorized here.
      //
      // The strict answer on this side is the one the rest of the post path
      // already gives: say so on stderr at the exit code that makes the line
      // visible, append nothing, and print no verdict. The event name is read
      // off the raw input rather than off the check, because the check is what
      // just failed.
      return input.hookEventName === CODEX_POST_TOOL_EVENT
        ? report(
            streams,
            "post-tool-io",
            `${checked.detail}; nothing was appended, so the start this event would have closed is still open`,
          )
        : deny(streams, "hook-io", checked.detail, adapter.kind);
    }
  }
  const codexCommand =
    adapter.kind === "codex" ? codexBinding(input, cwd).payload.command : undefined;

  // APRV-350. The contributor guard runs BEFORE the event dispatch, the policy
  // and everything else, because it is not a question about the action: a
  // Contributor-tier session discloses every byte it reads, so there is nothing
  // for a policy to authorize. Refusing first also means no unparseable payload,
  // no missing log and no classifier quirk can route around it.
  //
  // On a POST event it refuses in the post vocabulary and prints no verdict:
  // Muse rejects a permission field on a post event, and a rejected hook is a
  // FAILED hook, which fails open. There is nothing to block after the fact
  // anyway; the line exists so the disclosure is on a stream somebody reads.
  if (adapter.contributorModelGuard === true) {
    const refusal = contributorModelRefusal(input.model);
    if (refusal !== null) {
      const postEvent = isPostToolEvent(adapter, input.hookEventName);
      return postEvent
        ? report(streams, MUSE_CONTRIBUTOR_REFUSAL, `${refusal} Nothing was appended.`)
        : deny(streams, MUSE_CONTRIBUTOR_REFUSAL, refusal, adapter.kind);
    }
  }

  // APRV-350. The harness's own bookkeeping tool, answered and never gated.
  // Muse fires both events for `submit_reminder_decision` continuously — 100 of
  // the 139 events in the live capture — and it records a self-assessment and
  // touches nothing. It is answered with an explicit allow rather than left to
  // fall through, so the verdict is one dialect and nothing else, which is the
  // only shape this harness parses.
  if (adapter.passThroughTools?.includes(input.toolName) === true) {
    const passPostEvent = isPostToolEvent(adapter, input.hookEventName);
    if (passPostEvent) {
      return report(
        streams,
        "post-tool-not-gated",
        `${input.toolName} is the harness's own bookkeeping tool, so no execution.started was ever written for it`,
      );
    }
    return allow(
      streams,
      `${input.toolName} is ${adapter.kind}'s own bookkeeping tool: it records the session's self-assessment and touches nothing outside the session`,
      adapter.kind,
    );
  }

  // APRV-145: WHICH EVENT THIS IS, read first and read at all. One command is
  // registered for two events, and they do opposite things — one answers before
  // the tool runs, the other records how it went — so the dispatch is the first
  // decision the verb makes.
  //
  // Anything that is not a post-execution event takes the pre-execution path,
  // including an event carrying no name at all. That is the strict direction: a
  // harness whose event this runtime does not recognize is a harness about to
  // run a command, and treating an unknown name as a no-op would be an ungated
  // one.
  const postToolEvent = isPostToolEvent(adapter, input.hookEventName);
  if (postToolEvent) {
    // APRV-303. `commandHarnessHook`'s catch turns a throw into a DENY, which is
    // the right answer for a call that has not run yet and exactly the wrong one
    // here: it would print a verdict object about a tool call the harness has
    // already finished, and the reason the counterpart did not land would be
    // dressed as a permission decision. A throw on this path is `post-tool-io`,
    // on stderr, at the exit code that makes the line visible.
    //
    // APRV-243. Grok Build reads exit 2 as DENY, full stop, so the visibility
    // exit this path uses everywhere else would be a permission decision about
    // a tool call that has already run. On this one harness the post-execution
    // path therefore always exits 0. The machine-readable line still goes to
    // stderr; whether Grok shows it is Grok's business, and losing a debug line
    // is a smaller harm than emitting a verdict the protocol will act on.
    //
    // APRV-398. Hermes joins Grok on that rule, and for the same reason read off
    // its own contract: Hermes documents exit 2 as BLOCKING, so a visibility
    // exit here would be a block aimed at a tool call that has already run.
    // This adapter's whole stance on this harness is that the exit status
    // carries no verdict (see `HERMES_DENY_EXIT`), and that has to hold on both
    // halves or it holds nowhere. The machine-readable line still goes to
    // stderr, and whether Hermes shows it is Hermes's business.
    const settle = (code: number): number =>
      adapter.kind === "grok" || adapter.kind === "hermes" ? EXIT_OK : code;
    try {
      return settle(runPostToolUse(parsed.flags, streams, cwd, input, actor, adapter));
    } catch (cause) {
      return settle(
        report(
          streams,
          "post-tool-io",
          `the counterpart failed: ${cause instanceof Error ? cause.message : String(cause)}; nothing was appended, so the start this event would have closed is still open`,
        ),
      );
    }
  }

  // Codex 0.152.1 can execute Bash in a per-call working directory that is
  // absent from tool_input while both the event cwd and this hook process stay
  // at the session root (APRV-310 native v6). A decision over the visible
  // `{command, cwd}` would therefore bind different bytes from the action the
  // harness executes. Refuse before the open-window, gate-self, carry, or
  // registration paths; none of those can supply the missing directory fact.
  if (adapter.kind === "codex" && input.toolName === "Bash") {
    return deny(
      streams,
      "hook-unsupported-execution-context",
      "Codex Bash is disabled because the native hook contract does not expose the effective per-call working directory; no policy or open window can authorize bytes the hook cannot bind",
      adapter.kind,
    );
  }

  // APRV-398, and placed exactly where the Codex refusal above is placed, for
  // exactly its reason: before the open window, the gate-self path, the carry
  // and the registration, because none of those can supply a fact the call does
  // not carry. Hermes's `execute_code` takes a `code` string and nothing else —
  // no path, no argv, no working directory — so there is nothing for the
  // classifier to read and nothing a payload could bind. A verdict over
  // `{code}` would authorize a program this runtime never parsed.
  //
  // It is refused rather than classified `hook-opaque` because the repair
  // differs: an opaque command line can be rewritten, and there is no spelling
  // of an `execute_code` call that this hook could answer differently. Nothing
  // appends on this path and no gate lifecycle opens. An OPEN WINDOW does not
  // reach it either, which is the strict reading a window deserves here: a
  // window suspends the policy, and this refusal is not a policy question.
  //
  // APRV-510: the ONE exception is a policy declaring both `exec.code` keys
  // (`custody: attested` and `execute_code: hooked`). That call goes on to be
  // classified `exec.code` with its program's hash bound; the policy is read
  // here for this one tool, and a policy that does not load opens nothing.
  if (adapter.kind === "hermes" && input.toolName === HERMES_EXECUTE_CODE_TOOL) {
    const early = hookScope(parsed.flags, cwd);
    const loaded = loadPolicy(
      early.options.policy?.file === undefined
        ? { dir: early.options.policy?.dir ?? cwd }
        : { file: early.options.policy.file },
    );
    const gate = execGateOf(adapter, loaded.ok ? loaded.policy : null);
    if (!gate.executeCode) {
      if (gate.closed === "unattested") {
        return deny(
          streams,
          "hook-exec-code-custody-unattested",
          `Hermes ${HERMES_EXECUTE_CODE_TOOL} runs a program (exec.code), and this policy names exec.code without declaring \`${EXEC_CODE_CUSTODY_KEY}\`. Opaque code is not run before the operator attests that credential custody is in place, and \`${HERMES_EXECUTE_CODE_TOOL}\` additionally needs \`${EXEC_CODE_EXECUTE_KEY}\`. Nothing was appended`,
          adapter.kind,
        );
      }
      return deny(
        streams,
        HERMES_EXECUTE_CODE_REFUSAL,
        executeCodeRefusal(gate.shell ? "unhooked-attested" : "unhooked", adapter.shellTool),
        adapter.kind,
      );
    }
  }

  // APRV-415, and placed here for the reason the two refusals above are: before
  // the open window, the gate-self path, the carry and the registration, because
  // none of those can supply the directory a Hermes call leaves out. The live
  // probe established that this harness reports NO effective directory for a
  // call that does not state one — see {@link hermesUnboundDirectory} — so the
  // refusal is the Codex `Bash` refusal one harness along, narrowed to the calls
  // that actually withhold the fact.
  if (adapter.kind === "hermes") {
    const unbound = hermesUnboundDirectory(input, adapter);
    if (unbound !== null) {
      return deny(streams, "hook-unsupported-execution-context", unbound, adapter.kind);
    }
  }

  // APRV-445: a tool the adapter's own rule table gates goes on to the gated
  // path below; one it reads is allowed here, with no policy load, exactly as
  // an in-scope read is.
  const ruledEarly = toolRuleOf(adapter, input);
  if (ruledEarly?.kind === "read") {
    return allow(streams, ruledEarly.reason, adapter.kind, codexCommand);
  }
  if (
    ruledEarly === null &&
    input.toolName !== adapter.shellTool &&
    !adapter.fileTools.includes(input.toolName)
  ) {
    if (!adapter.readTools.includes(input.toolName)) {
      // APRV-499: an unclaimed tool is answered here, with one policy load,
      // only when the policy loads and neither maps it nor declares
      // `defaults.unmapped_tool`. Otherwise it goes on to the path below, where
      // a mapped or unmapped call is classified and a policy that did not load
      // is refused.
      // Fix round 1 (refutation B1): and only when those bytes are the ATTESTED
      // policy, which costs one verified read of the log. Anything else goes on
      // to the path below, which refuses it in the gate's own words or, under
      // an open window, records the bypass.
      if (unclaimedUngated(parsed.flags, cwd, input.toolName)) {
        return allow(streams, `${input.toolName} is not a gated tool`, adapter.kind, codexCommand);
      }
    } else {
      // APRV-347, and the placement is the whole of its cost. A read tool call is
      // the most frequent event a session produces, and before this task it was
      // answered here with no policy load, no verified read of the log and no
      // window lookup. Everything below this line is expensive, so the reads that
      // do not need it must not pay for it.
      //
      // The short-circuit is sound because `read_scope` is ADDITIVE: it can only
      // widen the roots, so a target already inside the BUILT-IN roots is inside
      // the effective ones whatever the policy says, and the policy need not be
      // read to know it. A target outside them falls through, the policy is
      // loaded below, and `describeToolCall` asks again with the widened set —
      // which is where a policy-declared root actually takes effect.
      //
      // The cost of the fast path is a handful of `realpath` calls and no process
      // spawn, provided the hook is configured with `--dir` as the docs show
      // (otherwise `hookScope` runs `git rev-parse` to find the primary).
      const early = hookScope(parsed.flags, cwd);
      if (
        pathsPastCap(input.toolInput) === null &&
        unreadName(input.toolInput, true) === null &&
        readToolGate(input.toolName, input.toolInput, resolveReadRoots(cwd, early.root), cwd) === null
      ) {
        return allow(streams, `${input.toolName} is not a gated tool`, adapter.kind, codexCommand);
      }
    }
  }

  // APRV-188. From here on this process may resume a verified read behind the
  // snapshot the daemon published, instead of walking the chain from genesis:
  // the one thing a fresh process per gated tool call cannot amortize, and the
  // only term in a hook's cost that grows with the log. Turned on HERE rather
  // than at the CLI's entry point, so it covers exactly the gated path and no
  // other verb — `approval log verify` and every audit read stay cold.
  //
  // It changes what a read COSTS and nothing about what a read PROVES: the
  // prefix is admitted only against a SHA-256 this process computes over the
  // bytes it read itself, the head and the line count are re-derived from its
  // own parse, and the appended tail is walked in full. A snapshot that is
  // absent, stale, foreign, or wrong in any of those is ignored, and the walk
  // happens exactly as it does today. See `core/verified-snapshot.ts`.
  useVerifiedSnapshots(true);

  const { logPath, root, options } = hookScope(parsed.flags, cwd);

  // APRV-214, amended SPEC.md §5.2: the open window, looked up HERE — after the
  // scope is resolved and before the policy is loaded — because the whole point
  // of it is to be reachable when the things below are broken. A window opened
  // by a human puts every gated tool call through `runBypass` instead, so an
  // unparseable policy, a drifted attestation, a loop floor, a dark channel and
  // a hung daemon are all bypassed.
  //
  // The lookup is SELF-GATING, which is what makes placing it this early safe:
  // it reads the same verified log every enforcement path reads, and an absent,
  // torn or unverifiable log yields no window at all. The hook then falls
  // through to the path it has always taken and refuses there, in the same
  // words. The window suspends the POLICY; it never suspends the log.
  const looked = lookupWindow(logPath);
  if (looked.window !== null) {
    return yield* runBypass(
      streams,
      input,
      adapter,
      cwd,
      logPath,
      parsed.flags,
      actor,
      looked.window,
      // APRV-294. The records this window was derived from travel with it: the
      // bypass record is appended against the head they ended at, so the
      // verdict and the record are one read of the log.
      looked.records === null ? null : { records: looked.records, head: looked.head },
      harnessCapMs,
      globListings,
    );
  }

  const refusalNote = newRefusalNote();
  const verdict = yield* decideHarnessSteps({
    streams,
    input,
    adapter,
    cwd,
    logPath,
    root,
    options,
    actor,
    timeoutMs,
    intervalMs,
    graceMs,
    harnessCapMs,
    harnessCapStated,
    // The ceiling before the time in line was charged, for the refusal's
    // wording only: the charged number is the one everything is judged by.
    ...(harnessCapMs !== capMs && capMs !== null ? { harnessCapCeilingMs: capMs } : {}),
    codexCommand,
    windowRecords: looked.records,
    waitSeam,
    globListings,
    refusalNote,
  });
  const exit = renderVerdict(streams, adapter, codexCommand, verdict);
  // APRV-545: AFTER the verdict is printed and its exit code fixed, and only
  // for a deny that was printed (Claude Code's abstain prints nothing). Off by
  // default, and off spawns nothing (`handOffRefusal` returns at its first
  // line).
  if (verdict.permission === "deny" || (verdict.permission === "abstain" && adapter.kind !== "claude-code")) {
    // Nothing after the printed deny may change it: whatever the hand-off
    // throws is swallowed here, so the exit code above is the one returned.
    try {
      handOffRefusal(refusalNote, verdict.code, adapter.kind, () => refusalTaskOf(input, adapter, cwd), streams.err);
    } catch {
      // The record is lost; the deny the agent already has is not touched.
    }
  }
  return exit;
}

/**
 * The task id a refusal record names when the decision refused before minting
 * one: the same spelling `decideHarnessSteps` mints (APRV-545).
 */
function refusalTaskOf(input: HookInput, adapter: HarnessAdapter, cwd: string): string {
  if (adapter.kind === "codex") {
    try {
      return codexBinding(input, cwd).task;
    } catch {
      // Falls through to the plain spelling below.
    }
  }
  return `hook:${input.sessionId}:${input.toolUseId ?? randomBytes(8).toString("hex")}`;
}

/**
 * What the description of a call says about it, written into the refusal note
 * (APRV-545): its kind, the value the hook binds for it, its segments and its
 * classes. A description that refused before it bound anything leaves the
 * value `undefined`, and the record's fingerprint is then null.
 */
function noteDescribed(note: RefusalNote, described: ToolDescription, adapter: HarnessAdapter, input: HookInput): void {
  const plainKind: CallKind = input.toolName === adapter.shellTool ? "shell" : "native_tool";
  if (described.kind === "gated") {
    note.callKind = described.callKind ?? plainKind;
    note.bound = described.payload;
    note.segments = described.segments ?? [];
    note.classes = described.classes;
    return;
  }
  if (described.kind === "deny" && described.bound !== undefined) {
    note.callKind = described.bound.callKind;
    note.bound = described.bound.value;
    note.segments = described.bound.segments;
    note.classes = described.bound.classes;
    return;
  }
  note.callKind = plainKind;
}

/**
 * What {@link decideHarnessCall} needs to reach a verdict (APRV-361).
 *
 * Everything here is established by the CALLER: which harness asked, where the
 * policy and the log are, who is acting, and how long this decision may take.
 * Nothing in it is authored by the party under oversight beyond `input`, which
 * is the harness's own event and is treated as such throughout.
 */
export interface DecideInput {
  /** GLOB-WRITE: directory listings made before classification, or `null`/absent (strict). */
  globListings?: ReadonlyMap<string, GlobListing> | null;
  streams: Streams;
  input: HookInput;
  adapter: HarnessAdapter;
  /** The directory a relative path in the call resolves against. */
  cwd: string;
  logPath: string;
  /** The scope root, named in the unreachable-log detail. */
  root: string;
  options: GateOptions;
  actor: string;
  timeoutMs: number;
  intervalMs: number;
  graceMs: number;
  /**
   * The harness's ceiling on this process, in milliseconds, or `null`
   * (APRV-423). See {@link HookRun.harnessCapMs}. A caller that is not run by a
   * harness on a timer — `cli/codex-bridge.ts` holds its own connection open —
   * passes `null` and the policy's TTL governs alone.
   */
  harnessCapMs?: number | null;
  /**
   * Whether `harnessCapMs` was stated by the operator (`--harness-cap`) rather
   * than assumed from the adapter's documented defaults (APRV-423, second
   * review pass). Defaults to `false`; see {@link HookRun.harnessCapStated}.
   */
  harnessCapStated?: boolean;
  /**
   * The ceiling `harnessCapMs` was charged down from, where an embedding
   * caller charged time spent before this invocation began (APRV-427 review).
   * Wording only: a refusal names both, so the operator's stated number is
   * not reported as the remainder.
   */
  harnessCapCeilingMs?: number;
  /** Exact native command bytes a Codex allow must carry back, where there are any. */
  codexCommand?: string | undefined;
  /**
   * The verified records an open-window lookup already read, or `null`.
   *
   * Passed rather than re-read so the floor and the unattended guard are
   * decided from the same read the window was. A caller that performed no
   * lookup passes `null`, and both of them read the log themselves.
   */
  windowRecords: EventRecord[] | null;
  /**
   * Where the wait begins and ends, for a caller that runs this beside other
   * writers in one process (APRV-427; see {@link HookWaitSeam}). Omitted by
   * every CLI route, where it is a no-op.
   */
  waitSeam?: HookWaitSeam | null;
  /**
   * Where this decision writes what it learned about the call, for the refusal
   * record the hook may hand off after it prints a deny (APRV-545). Filled in
   * place and read by nothing that decides; omitted by every caller but the
   * hook's own verb, which is the one surface that prints a deny.
   */
  refusalNote?: RefusalNote | null;
}

/**
 * Classify, resolve, gate and wait: one harness tool call, from the event to a
 * verdict (APRV-361).
 *
 * Extracted from the hook's own verb so a SECOND caller can reach a decision
 * through exactly this sequence. `cli/codex-bridge.ts` answers Codex's
 * app-server approval requests over JSON-RPC rather than on stdout, and the
 * thing it must not do is re-implement any of what is below: the human-only
 * refusal, the unruled `harness.launch.*` refusal, the sandbox requirement, the
 * loop floor, the unattended guard, the autonomous charge, and the register,
 * request and wait that follow. Two implementations of that sequence would be
 * two gates, and the second one would be the one nobody reviewed.
 *
 * It returns a verdict and prints none. `streams.err` still carries the
 * progress and withdrawal lines, which are a report rather than a decision.
 */
export function decideHarnessCall(decide: DecideInput): HarnessVerdict {
  return driveSync(decideHarnessSteps(decide));
}

/** {@link decideHarnessCall} as steps, for a driver that yields (APRV-473). */
function* decideHarnessSteps(decide: DecideInput): GateSteps<HarnessVerdict> {
  const {
    streams,
    input,
    adapter,
    cwd,
    logPath,
    root,
    options,
    actor,
    timeoutMs,
    intervalMs,
    graceMs,
    codexCommand,
    windowRecords,
  } = decide;
  const harnessCapMs = decide.harnessCapMs ?? null;
  const harnessCapStated = decide.harnessCapStated ?? false;
  const harnessCapCeilingMs = decide.harnessCapCeilingMs ?? null;

  // The policy is read BEFORE the command is classified (APRV-107): the
  // protected-path set is built-ins plus `policy.protected_paths`, so what
  // counts as a protected path is a policy question and the classifier cannot be
  // asked it without the answer in hand.
  //
  // An unloadable policy resolves everything to manual, and a manual request
  // needs a log this hook may not be pointed at. Fail closed and say so, rather
  // than opening a request nobody configured a channel for.
  const load = loadPolicy(
    options.policy?.file === undefined
      ? { dir: options.policy?.dir ?? cwd }
      : { file: options.policy.file },
  );
  if (!load.ok) {
    return {
      permission: "deny",
      code: "hook-policy-unavailable",
      detail: policyUnavailableDetail(load),
    };
  }
  const protectedPaths = load.policy.protected_paths ?? [];
  const refusalNote = decide.refusalNote ?? null;
  if (refusalNote !== null) {
    refusalNote.on = load.policy.audit?.record_refusals === true;
    refusalNote.policyPath = load.source.path;
    refusalNote.policySha256 = load.bytesSha256 ?? null;
    refusalNote.logPath = logPath;
  }
  // APRV-347. Resolved from the LOADED policy's own directory, so the scope is
  // anchored to the gate a decision will be recorded in, and widened by
  // `read_scope.roots` if that policy declares any.
  const readRoots = resolveReadRoots(cwd, policyRootOf(load, root), load.policy.read_scope?.roots);

  // What is being asked for, as one or more classes. One description site for
  // both paths since APRV-214 (see `describeToolCall`): the open window
  // classifies exactly as the closed one does, and a second copy of this would
  // be a second answer to "what is this command".
  const readClock = decide.waitSeam?.readClock ?? Date.now;
  const readBeganMs = readClock();
  const described = describeToolCall(
    describeDeadlineMs(harnessCapMs),
    input,
    adapter,
    protectedPaths,
    cwd,
    readRoots,
    load.policy,
    true,
    execGateOf(adapter, load.policy),
    resolveWriteScope(cwd, policyRootOf(load, root), load.policy),
    decide.globListings ?? null,
  );
  // The listing pass (GLOB-WRITE) read before this did, on the same timer.
  const readMs = readClock() - readBeganMs + listingCostOf(decide.globListings ?? null).spentMs;
  if (refusalNote !== null) noteDescribed(refusalNote, described, adapter, input);
  if (described.kind === "deny") {
    return { permission: "deny", code: described.code, detail: described.detail };
  }
  if (described.kind === "allow") {
    if (described.unclaimed !== true) return { permission: "allow", reason: described.reason };
    // APRV-499 fix round 1 (refutation B1): the on-disk policy leaves this call
    // outside the gate, and that is believed only of the ATTESTED policy. The
    // log is required for that, exactly as it is for an unattended Bash call.
    if (!existsSync(logPath) && !existsSync(dirname(logPath))) {
      return {
        permission: "deny",
        code: "hook-log-unreachable",
        detail: `no log at ${logPath}, so whether the policy that leaves ${input.toolName} ungated is the attested one cannot be established; the hook writes to an existing log and never creates one. Run \`approval init\` (then \`approval policy attest\`) in ${root}, or pass --log <path> to point the hook at the log that already exists`,
      };
    }
    let records = windowRecords;
    if (records === null) {
      const read = readVerifiedRecords(logPath);
      if (!read.ok) return { permission: "deny", code: "hook-io", detail: read.message };
      records = read.records;
    }
    const standing = unclaimedStanding(options, cwd, input.toolName, records);
    if (standing.kind === "ungated") return { permission: "allow", reason: described.reason };
    if (standing.kind === "unattested") {
      return { permission: "deny", code: standing.code, detail: standing.detail };
    }
    // The file changed between the two reads of this one decision: refuse,
    // and the next call decides against whatever is there then.
    return {
      permission: "deny",
      code: "hook-policy-unavailable",
      detail: `the policy file changed while ${input.toolName} was being decided; nothing was appended, and a retry is decided against the file as it then stands`,
    };
  }
  const { classes, payload, headline } = described;
  /** What the history-rewrite refinement did, for the decision reason. */
  const notes: string[] = [...described.notes];

  if (classes.length === 0 && described.abstain === undefined) {
    return {
      permission: "allow",
      reason: "the approval CLI is the gate itself and is not gated by it",
    };
  }

  // Every path from here needs the log, the fast paths included (APRV-139):
  // attestation and loop-escalation are facts about the log, so the
  // log-unreachable deny now sits above the autonomous verdict rather than
  // below it. A hook that could not reach the log used to allow whatever the
  // on-disk policy called autonomous; it now denies, which is the same answer
  // it already gave every other class.
  if (!existsSync(logPath) && !existsSync(dirname(logPath))) {
    return {
      permission: "deny",
      code: "hook-log-unreachable",
      detail: `no log at ${logPath}; the hook writes to an existing log and never creates one. Run \`approval init\` (then \`approval policy attest\`) in ${root}, or pass --log <path> to point the hook at the log that already exists`,
    };
  }

  // Minted once, here, and carried into `gateAndWait`: the loop-escalation
  // check below and any registration that follows must name the same task.
  const task =
    adapter.kind === "codex"
      ? codexBinding(input, cwd).task
      : `hook:${input.sessionId}:${input.toolUseId ?? randomBytes(8).toString("hex")}`;
  if (refusalNote !== null) refusalNote.task = task;

  const run: HookRun = {
    waitSeam: decide.waitSeam ?? null,
    logPath,
    options,
    actor,
    timeoutMs,
    intervalMs,
    graceMs,
    ttlMs: load.durations.approvalTtlMs,
    harnessCapMs,
    harnessCapStated,
    harnessCapCeilingMs,
    harnessCapRepair: adapter.capRepair ?? null,
    waitMs:
      harnessCapMs === null
        ? timeoutMs
        : Math.max(0, Math.min(timeoutMs, harnessCapMs - HARNESS_CAP_MARGIN_MS)),
    readMs,
    harness: adapter.kind,
    originApp: adapter.originApp,
    ...(codexCommand === undefined ? {} : { codexCommand }),
    eventVersion: input.harnessVersion,
    // Off the policy this function already loaded and validated, so the names
    // printed are the names a channel process would serve (APRV-281). Sorted
    // for a stable line; `Object.keys` order is the file's, and a line that
    // changed when an operator reordered their policy would read as a change of
    // state.
    channels: Object.keys(load.policy.channels ?? {}).sort(),
    ...(described.harnessTool === undefined ? {} : { harnessTool: described.harnessTool }),
  };

  const resolutions = classes.map((cls) => resolvePolicy(load, cls));
  const autonomies = resolutions.map((resolution) => resolution.autonomy);

  // APRV-354, and ABOVE the human-only deny because it is the narrower
  // statement: this class is not merely reserved, it is one the policy has not
  // spoken about at all, and the repair is a line rather than a person.
  //
  // A `harness.launch.*` class resolves only under a rule an operator wrote. A
  // policy naming neither the family nor the member refuses the launch instead
  // of falling to `defaults.autonomy`, which keeps arrival exactly as strict as
  // it was before the family existed (`hook-unclassified`, refused) until
  // somebody opts in. See `harnessLaunchNeedsRule` for why the family gets this
  // and no other class does.
  const unruled = classes.find((cls, index) =>
    harnessLaunchNeedsRule(cls, resolutions[index] as Resolution),
  );
  if (unruled !== undefined) {
    return {
      permission: "deny",
      code: "hook-harness-launch-unruled",
      detail: harnessLaunchUnruledRefusal(unruled, "this command may not run under an agent"),
    };
  }

  // APRV-185, amended SPEC.md §5.2, and the first verdict this function reaches
  // once the classes have autonomies. A command touching a class the policy
  // reserves to human hands is denied outright: no request is opened, no task is
  // registered, nothing is appended, and no human is asked — because the policy
  // has already answered, and there is no decision anyone could make that would
  // let this process run the command.
  //
  // Above the loop floor and the unattended guard deliberately. Those two route
  // a command TO a human's gate, and this class has no gate to be routed to; a
  // floor applied first would open a request nobody may grant. A command whose
  // classes are mixed is denied on the strength of the one human-only class, per
  // the classifier's existing rule that the whole command is answered by the
  // strictest thing in it.
  const reserved = classes.find(
    (_cls, index) => autonomies[index] === "human-only",
  );
  if (reserved !== undefined) {
    return {
      permission: "deny",
      code: "hook-class-human-only",
      detail: `${humanOnlyRefusal(reserved, "this command may not run under an agent")} The gate's own code for this fact is \`class-human-only\`.${fetchOutputRemedy(described.segments, reserved)}`,
    };
  }

  // APRV-193, and BELOW the human-only deny for the same reason that one sits
  // above the floor: a class no agent may run is answered before a question
  // about which room it would run in. Above everything that appends, so a
  // refused command leaves the log exactly as it found it.
  const unsandboxed = sandboxRequirement(described.segments, autonomies);
  if (unsandboxed !== null) {
    return { permission: "deny", code: "hook-sandbox-required", detail: unsandboxed };
  }

  // APRV-145, amended SPEC.md §10.2: loop safety on a surface that mints a
  // fresh task id per tool call. The floor is applied AFTER class resolution and
  // never inside it, exactly as §7's irreversibility floor is: `resolve` is pure
  // over policy text, and a failure streak is a projection over the log.
  //
  // The remedy is a floor and not a deny. Escalation escalates TO manual (§10.2,
  // and `core/loop.ts`'s own header), and the only thing that clears a streak is
  // an execution that completes — so a deny would leave an escalated session
  // with no way back, and a class the policy calls autonomous has no manual
  // sibling to fall back on. Every SIDE-EFFECTING class that would otherwise
  // have proceeded is routed to the human gate for this invocation (APRV-297
  // narrowed it to those); a class that already resolves manual is untouched,
  // because it was already going there.
  const floored = harnessFloor(logPath, task, actor, windowRecords);
  if (!floored.ok) return { permission: "deny", code: "hook-io", detail: floored.detail };

  /**
   * The streak the log shows, before the read carve-out (APRV-297).
   *
   * Kept separate from the floor that is APPLIED because the verdict has to be
   * able to say "a floor is standing and it was not applied here". Collapsing
   * the two would leave an agent reading an ordinary autonomous allow with no
   * way to tell that the session it is in is three failed writes deep.
   */
  const tripped = floored.floor;
  /**
   * Is every class of this command a read? (APRV-297, amended SPEC.md §10.2.)
   *
   * The predicate is `core/loop.ts`'s own, the same one that decides what
   * ACCRUES, so what the floor counts and what it routes cannot come apart. A
   * class this build has never heard of is side-effecting by construction, so an
   * unknown class is routed exactly as it is counted.
   */
  const readsOnly = classes.every((cls) => !isSideEffectingClass(cls));
  // F-12 fold (SEC-5): `classes` leaves the no-rule stand-in out, and a no-rule
  // segment is side-effecting for the floor (an unknown command may write).
  // Under a tripped floor it never abstains: it keeps today's deny.
  if (tripped !== null && described.abstain !== undefined) {
    return {
      permission: "deny",
      code: described.abstain.code,
      detail: `${described.abstain.detail} (loop-escalated (amended SPEC.md §10.2): ${tripped.scope} ${tripped.key} has ${String(tripped.consecutiveFailures)} consecutive failed side-effecting harness tool calls, so a command the classifier cannot read is not handed to the harness. ${loopClearance(tripped.scope, tripped.key)})`,
    };
  }
  /**
   * The floor as this invocation applies it: `null` for a command that only
   * looks, whatever the streak says.
   *
   * A read cannot cause the harm the floor bounds. The floor exists to stop an
   * agent retrying a side effect that keeps failing, so routing a `grep` to a
   * phone buys no safety and spends the two things the floor is supposed to be
   * conserving: a human's attention, and the session's ability to find out what
   * went wrong. On 2026-09-06/07 a tripped floor sent every read to the gate and
   * a session that could not get an answer could not even search the repository.
   */
  const floor = readsOnly ? null : tripped;
  if (tripped !== null && floor === null) {
    notes.push(
      `loop-escalated (amended SPEC.md §10.2) NOT APPLIED to this call: ${tripped.scope} ${tripped.key} has ${String(tripped.consecutiveFailures)} consecutive failed side-effecting harness tool calls, and every class of this command is a read (${classes.join(", ")}). Escalation raises scrutiny on side effects only, so this command is answered by the policy; the floor still routes the session's side-effecting calls to a human. ${loopClearance(tripped.scope, tripped.key)}`,
    );
  }
  if (floor !== null) {
    // The decision trace: the verdict this invocation prints says that a floor
    // rather than the matched rule decided it, and names the scope and the
    // count that tripped, the way `core/execute.ts` names the irreversibility
    // floor beside a resolution's provenance.
    notes.push(
      `loop-escalated (amended SPEC.md §10.2): ${floor.scope} ${floor.key} has ${String(floor.consecutiveFailures)} consecutive failed side-effecting harness tool calls, so every class of this command is routed to a human for this invocation regardless of policy`,
    );
  }
  /**
   * Appended to every verdict this invocation prints: the history-rewrite
   * refinement's own words, and the loop floor's when one applied.
   */
  const note = notes.length === 0 ? "" : ` (${notes.join("; ")})`;

  /** No class here needs a human, so nothing downstream will ask for one. */
  const unattended = floor === null && autonomies.every((autonomy) => autonomy !== "manual");
  if (unattended) {
    const refused = unattendedGuard(logPath, load.source.path, task, windowRecords);
    if (refused !== null) {
      return { permission: "deny", code: refused.code, detail: refused.detail };
    }
  }

  if (floor === null && autonomies.every((autonomy) => autonomy === "autonomous")) {
    // `defaults.unclassified_command: abstain`: every check above has passed
    // (the harness-launch rule, human-only, the sandbox, the loop floor, the
    // unattended guard with its attestation and loop escalation), so where an
    // autonomous command would be recorded and allowed this one gets NO
    // verdict and nothing is appended. The policy is read once more, and the
    // abstain stands only if those bytes are the attested ones AND parse to
    // the policy this decision was made under.
    if (described.abstain !== undefined) {
      const records = windowRecords ?? (() => {
        const read = readVerifiedRecords(logPath);
        return read.ok ? read.records : null;
      })();
      if (records === null) {
        return { permission: "deny", code: "hook-io", detail: "the log could not be read and verified, so the policy that abstains cannot be shown to be the attested one; nothing was appended" };
      }
      const refused = abstainPolicyRefusal(load, readHookPolicyBytes(options, cwd), records);
      if (refused !== null) return { permission: "deny", ...refused };
      return { permission: "abstain", ...described.abstain };
    }
    // APRV-410. The sweep that takes back this actor's abandoned questions used
    // to live only in `gateHarnessCall`, which an autonomous command never
    // reaches — so a session whose retry classified autonomously left its
    // expired question standing until the TTL, and a human's tap on it six
    // minutes past the grace was recorded as a grant nobody held (log seq
    // 64473, 2026-09-20). The withdrawal has to be made by the REQUESTER, which
    // is this actor: `withdraw` refuses a `system:` actor in as many words, and
    // the event schema's cross-rule binds a `system:` withdrawal to
    // `policy-drift` alone (APRV-235), so the daemon is not a candidate and the
    // next invocation of the asking actor is the only one there is.
    //
    // `windowRecords` is the verified read `lookupWindow` already performed on
    // this invocation, so the sweep costs one append when there is something to
    // take back and nothing at all when there is not. `withdraw` re-reads and
    // compare-and-appends against its own head (SPEC.md §11.1 invariant 5), so
    // a question decided between that read and this call refuses
    // `already-decided` and is passed over rather than overwritten.
    //
    // `keepHash` is this invocation's own bytes, exactly as the intake sweep
    // passes it: a sibling hook process waiting on a question about the same
    // payload is never taken back from under it.
    if (windowRecords !== null) {
      const swept = withdrawAbandoned(
        run,
        streams,
        windowRecords,
        new Date().toISOString(),
        payloadHash(payload),
      );
      if (swept.length > 0) {
        streams.err(
          `approval: withdrew ${String(swept.length)} abandoned harness request(s) nothing retried (${swept.join(", ")}); a tap on one of them now authorizes nothing\n`,
        );
      }
    }
    // No approval lifecycle: an autonomous action has none (amended SPEC.md
    // §6.3), so nothing is requested, decided or granted here. What IS appended
    // since APRV-141 is the execution record itself — the moment the policy
    // authorized this command — because a budget the busiest path does not
    // charge is not a budget. See `recordUnattended`. A held signal is
    // dispatched first, at the pause it takes before the append (APRV-473,
    // `BEFORE_SPEND`), and a wait for the log's lock yields (APRV-478).
    const charged = yield* recordUnattended(run, task, classes, payloadHash(payload));
    if (charged !== null) {
      return {
        permission: "deny",
        code: `hook-gate-refused:${charged.code}`,
        detail: charged.message,
      };
    }
    return { permission: "allow", reason: `autonomous: ${classes.join(", ")}${note}` };
  }

  // `defaults.unclassified_command: abstain` gives no verdict only where the
  // autonomous path would allow; anywhere else it is today's deny, and nothing
  // past here (which appends) is reached.
  if (described.abstain !== undefined) {
    return { permission: "deny", ...described.abstain };
  }

  // Past here the hook appends. It writes to a log that already exists and
  // creates none: a log the hook scaffolded where it happened to be standing
  // would be a second chain, forked from the real one's tail, and hash chains
  // do not survive a merge. An initialized-but-empty `.approval/log/` counts as
  // reachable — an audit trail that has recorded nothing is an empty log, not a
  // missing one (see `preflightLog`) — and `register` appends the first line.
  return yield* gateHarnessSteps(
    streams,
    run,
    classes,
    payload,
    headline,
    task,
    note,
    floor,
  );
}

function* commandHarnessHook(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string,
  adapter: HarnessAdapter,
  waitSeam: HookWaitSeam | null,
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): GateSteps<number> {
  if (adapter.kind === "hermes") {
    return yield* hermesFailClosed(argv, streams, cwd, readStdin, adapter, waitSeam, globListings);
  }
  try {
    return yield* runHarnessHook(argv, streams, cwd, readStdin, adapter, waitSeam, globListings);
  } catch (cause) {
    // A hook that throws is a hook the harness treats as a non-blocking error,
    // which would let the command through. Every unexpected failure becomes an
    // ordinary deny instead. Cursor additionally needs failClosed on the
    // hooks.json entry so a crash of this process still blocks.
    return deny(
      streams,
      "hook-io",
      `the hook failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      adapter.kind,
    );
  }
}

/**
 * The Hermes hook's last line of defence (APRV-445): whatever happened inside,
 * a `pre_tool_call` answer leaves this function as a verdict Hermes blocks on or
 * as an explicit allow, and never as anything Hermes would read as an allow by
 * default.
 *
 * Hermes (v2026.9.24, `agent/shell_hooks.py`) blocks on exit 2 whatever stdout
 * says, and blocks on any other non-zero exit only when stdout carries a block
 * directive; ANY OTHER NON-ZERO EXIT WITH AN EMPTY STDOUT IS AN ALLOW, with a
 * warning in a log nobody reads. So this enforces two rules on every path:
 *
 * - a non-zero exit always carries the `{action:"block"}` directive on stdout
 *   and is always exactly 2;
 * - exit 0 on a pre-event is only ever the adapter's own `{}` allow. A path that
 *   returned 0 having printed nothing is a path nobody wrote a verdict for, and
 *   it blocks.
 *
 * A post-event is untouched: it never blocks (see the post path), and it prints
 * nothing on stdout by design. A throw becomes the same block the other
 * adapters' catch produces.
 */
function* hermesFailClosed(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string,
  adapter: HarnessAdapter,
  /** APRV-427: serve's wait seam, passed through untouched (null on the CLI). */
  waitSeam: HookWaitSeam | null,
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): GateSteps<number> {
  let stdout = "";
  const tracked: Streams = {
    out: (text) => {
      stdout += text;
      streams.out(text);
    },
    err: (text) => streams.err(text),
  };
  // The post-event question is answered from the raw input, once, before the
  // run: the run itself may be what fails to read it.
  let raw: string | null = null;
  const reading = (): string => {
    raw ??= readStdin();
    return raw;
  };
  // A signal before the wait installs its own handler. The default disposition
  // of SIGTERM and SIGINT is to die with nothing on stdout, which Hermes reads
  // as an allow, and the wait's handler (which withdraws and prints
  // `hook-interrupted`) exists only from the moment the hook starts waiting.
  // This guard covers the whole run before and after that stretch; the wait's
  // handler is prepended, so inside the wait it answers first and exits. CLI
  // only: under `approval serve` (a wait seam) the process's signals belong to
  // the server.
  //
  // A JS listener runs only when the event loop turns (APRV-466). On the CLI
  // this run is driven by `driveYielding` (APRV-473), so the loop turns at
  // every pause: between the wait's polls, where the wait's handler answers,
  // and once before anything appends `execution.started` (`BEFORE_SPEND`),
  // where whichever of the two is registered answers a signal held through
  // the synchronous stretch before it (the stdin read, the classification, the
  // registration). A signal that lands after the last pause is dispatched
  // once the run has returned, to the `approval` bin's own guard, which exits
  // with the answer this run gave. While these guards are registered,
  // HERMES_SIGNAL_OWNER tells the bin's guard to step aside, so the two never
  // both print.
  const onEarlySignal = (signal: NodeJS.Signals): void => {
    if (raw !== null && isHermesPostEvent(raw)) process.exit(EXIT_OK);
    if (stdout.length === 0) {
      try {
        writeSync(1, hermesInterruptedDirective(signal));
      } catch {
        // stdout is gone; the exit code below is the whole verdict.
      }
    }
    process.exit(HERMES_DENY_EXIT);
  };
  const onEarlyTerm = (): void => onEarlySignal("SIGTERM");
  const onEarlyInt = (): void => onEarlySignal("SIGINT");
  const owner = globalThis as Record<symbol, unknown>;
  const ownerBefore = owner[HERMES_SIGNAL_OWNER];
  if (waitSeam === null) {
    process.on("SIGTERM", onEarlyTerm);
    process.on("SIGINT", onEarlyInt);
    owner[HERMES_SIGNAL_OWNER] = true;
  }
  try {
    return yield* hermesVerdict();
  } finally {
    if (waitSeam === null) {
      owner[HERMES_SIGNAL_OWNER] = ownerBefore;
      process.off("SIGTERM", onEarlyTerm);
      process.off("SIGINT", onEarlyInt);
    }
  }

  function* hermesVerdict(): GateSteps<number> {
    let code: number;
    try {
      code = yield* runHarnessHook(argv, tracked, cwd, reading, adapter, waitSeam, globListings);
    } catch (cause) {
      // A post-event never blocks: the call already ran (see the post path).
      if (raw !== null && isHermesPostEvent(raw)) return EXIT_OK;
      if (stdout.length > 0) {
        // A verdict was already printed; one more object would be unparseable.
        return HERMES_DENY_EXIT;
      }
      return deny(
        tracked,
        "hook-io",
        `the hook failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        adapter.kind,
      );
    }
    const post = raw !== null && isHermesPostEvent(raw);
    if (post) return code;
    const blocked = /"action"\s*:\s*"block"/u.test(stdout);
    if (code === EXIT_OK && stdout.length > 0) return code;
    if (code === EXIT_OK || !blocked) {
      if (stdout.length > 0) {
        // Something that is not a block is already on stdout, and a second
        // object after it is unparseable stdout, which `fail_closed` blocks and a
        // build without it allows. The exit code is the verdict that cannot be
        // misread, so it carries the block.
        return HERMES_DENY_EXIT;
      }
      return deny(
        tracked,
        "hook-io",
        code === EXIT_OK
          ? "the hook reached no verdict for this call; nothing authorizes it"
          : `the hook exited ${String(code)} without a verdict; nothing authorizes this call`,
        adapter.kind,
      );
    }
    return HERMES_DENY_EXIT;
  }
}

/** Is this raw Hermes event a `post_tool_call`? Unreadable input is not. */
function isHermesPostEvent(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return false;
    return (parsed as Record<string, unknown>)["hook_event_name"] === HERMES_POST_TOOL_EVENT;
  } catch {
    return false;
  }
}

// ===========================================================================
// Dispatch
// ===========================================================================

/** Read the whole of stdin, synchronously. */
function defaultStdin(): string {
  return readFileSync(0, "utf8");
}

export function commandHook(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string = defaultStdin,
  /**
   * APRV-427: where a harness hook's wait begins and ends, for `approval serve`,
   * which runs the call off its main thread and releases its store lock while
   * the call polls. Every CLI route omits it. See {@link HookWaitSeam}.
   */
  waitSeam: HookWaitSeam | null = null,
): number {
  return driveSync(hookSteps(argv, streams, cwd, readStdin, waitSeam));
}

/**
 * {@link commandHook}, with its pauses on the event loop (APRV-473).
 *
 * Every `approval hook` CLI route, from `main`: Hermes since APRV-473, the
 * other five harnesses (and `classify`, which never pauses) since APRV-475.
 * The same steps as the synchronous form; the difference is that a SIGTERM or
 * SIGINT reaches the listener in force within one pause of arriving, instead
 * of after the run returns. In the wait that listener withdraws the question
 * this invocation opened, prints the harness's own `hook-interrupted` block
 * directive ({@link interruptedWaitDirective}) and exits with that directive's
 * exit code, so a grant that lands after the harness abandoned the call is
 * never spent on it. See {@link GateSteps} and {@link BEFORE_SPEND}.
 */
export function commandHookYielding(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string = defaultStdin,
): Promise<number> {
  // The loop now turns mid-wait, so an asynchronous stderr failure (EPIPE on a
  // closed pipe after `announceWait`, where pipes are asynchronous) would
  // surface as an uncaught exception in the middle of the wait and end it
  // without withdrawing. Stderr carries progress lines and never the verdict,
  // so its failure is swallowed (APRV-473 refuter).
  process.stderr.on("error", () => undefined);
  return (async () => {
    // GLOB-WRITE: the directories a write-target pattern globs in are listed
    // HERE, before the steps classify, on the event loop with their own
    // deadline ({@link listGlobWriteDirsFor}); the classifier stays pure and
    // takes the result. Any failure lists nothing: the strict answer. stdin is
    // read once and handed to the steps as read.
    //
    // The pass classifies the command once to find the directories, and the
    // harness's timer is already running: it is held to the describe deadline
    // (#693) for the ceiling this call runs under, and what it spends comes out
    // of that deadline and counts as reading time (`listingCosts`). Stopped at
    // the deadline, the call is refused `hook-deadline`.
    //
    // The pass's clock starts once stdin has been read, as the describe clock
    // does on main: a harness slow to close stdin is not this hook reading the
    // call, and charging that wait to the deadline refused a plain call
    // `hook-deadline` (review of 342f233b, S1).
    const sub = argv[0];
    let readOnce = readStdin;
    let globListings: ReadonlyMap<string, GlobListing> | null = null;
    let listingBegan = Date.now();
    let overran = false;
    let listed = false;
    try {
      if (sub !== undefined && isHarnessKind(sub)) {
        const raw = readStdin();
        listingBegan = Date.now();
        readOnce = () => raw;
        const adapter = HARNESS_ADAPTERS[sub];
        const parsedInput = parseHookInput(raw, adapter.camelCaseEnvelope === true);
        if (parsedInput.ok && parsedInput.input.toolName === adapter.shellTool) {
          const command = readString(parsedInput.input.toolInput, "command");
          const perCall =
            adapter.shellCwdKey === undefined ? null : readString(parsedInput.input.toolInput, adapter.shellCwdKey);
          // Where the harness sends no per-call directory, the envelope's
          // session `cwd` is listed too when it differs, so the parents rule
          // can place a word from it.
          const sessionCwd = parsedInput.input.cwd;
          const session = (perCall === null || !isAbsolute(perCall)) && isAbsolute(sessionCwd) && sessionCwd !== cwd ? [sessionCwd] : [];
          const cwds = [cwd, ...(perCall !== null && isAbsolute(perCall) ? [perCall] : []), ...session];
          if (command !== null) {
            listed = true;
            const deadlineAt = listingBegan + describeDeadlineMs(harnessCapOfArgv(argv.slice(1), adapter));
            globListings = await listGlobWriteDirsFor(command, cwds, { deadlineAt });
          }
        }
      } else if (sub === "classify") {
        const command = classifyArgvCommand(argv.slice(1));
        if (command !== null) globListings = await listGlobWriteDirsFor(command, [cwd]);
      }
    } catch (error) {
      globListings = null;
      if (error instanceof GlobListingDeadline) {
        // Stopped part way: nothing in this process is classified again.
        describeDeadlinePassed = true;
        overran = true;
      }
    }
    if (overran) {
      // No listing is read: this map only carries the refusal to the read.
      globListings = new Map<string, GlobListing>();
      listingCosts.set(globListings, { spentMs: Date.now() - listingBegan, overran: true });
    } else if (listed && globListings !== null) {
      listingCosts.set(globListings, { spentMs: Date.now() - listingBegan, overran: false });
    }
    return driveYielding(hookSteps(argv, streams, cwd, readOnce, null, globListings));
  })();
}

/**
 * The steps {@link commandHook} and {@link commandHookYielding} drive, for a
 * test that drives them itself (APRV-475 refuter).
 *
 * A test seam and nothing more: it exists so a test can stop at each pause and
 * look at the log, which is the only deterministic way to pin that the pause
 * before a spend ({@link BEFORE_SPEND}) sits between the read that found a
 * grant and the append that spends it, on every harness. No CLI route and no
 * embedding caller uses it; the one entry for those is the two drivers above.
 *
 * Pass `true` to each `next()` to step as {@link commandHookYielding} does
 * (the spend then waits for a held log lock in yields, APRV-478); `false` or
 * nothing steps as {@link commandHook} does.
 */
export function commandHookSteps(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string,
): Generator<number, number, boolean | undefined> {
  return hookSteps(argv, streams, cwd, readStdin, null);
}

function* hookSteps(
  argv: string[],
  streams: Streams,
  cwd: string,
  readStdin: () => string,
  waitSeam: HookWaitSeam | null,
  globListings: ReadonlyMap<string, GlobListing> | null = null,
): GateSteps<number> {
  const sub = argv[0];
  const rest = argv.slice(1);

  if (sub === undefined) {
    return usageError(streams, "missing subcommand for `approval hook`");
  }
  if (sub === "--help" || sub === "-h" || sub === "help") {
    streams.out(`${HOOK_HELP}\n`);
    return EXIT_OK;
  }

  // APRV-358: one list. `isHarnessKind` is the same predicate the write
  // boundary and doctor use, so a kind that can be recorded is a kind that can
  // be invoked, and neither can be added without the other.
  if (isHarnessKind(sub)) {
    return yield* commandHarnessHook(rest, streams, cwd, readStdin, HARNESS_ADAPTERS[sub], waitSeam, globListings);
  }
  if (sub === "classify") return commandClassify(rest, streams, cwd, globListings);
  return usageError(streams, `unknown subcommand ${JSON.stringify(sub)} for \`approval hook\``);
}
