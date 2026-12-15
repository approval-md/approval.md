/**
 * Shell command classification: a pure, deterministic map from a command line
 * to the SPEC.md §7 side-effect classes it would produce (APRV-82).
 *
 * This is the input half of the Claude Code PreToolUse hook. The harness hands
 * us a command string it is about to run; policy speaks in classes; something
 * has to translate. That translation is the reviewable artifact of this task, so
 * it lives in one file, is data-driven, and is exhaustively fixture-tested.
 *
 * Three properties are load-bearing.
 *
 * **Pure.** No filesystem, no clock, no environment, no network. The same string
 * always yields the same answer, which is what makes the fixture table a real
 * specification rather than a sample of observed behaviour.
 *
 * **Fail closed, in three named ways.** A construct whose effect cannot be read
 * off the text is `opaque` (`bash -c`, `eval`, backticks, a tainting command
 * substitution). A binary the table does not know is `unclassified`. A string
 * the tokenizer cannot even split is `unparseable`. All three are refusals, and
 * the hook denies on each: the alternative, guessing a class for a command we do
 * not understand, would let the least legible command lines through the widest
 * gap. Ambiguity inside a construct we DO understand resolves to the stricter
 * class (`git push` with no refspec is `vcs.push.main`, an `rm` path holding an
 * unexpanded `$VAR` is `files.delete.out_of_scope`).
 *
 * **Best effort, and honest about it.** This is a classifier over shell text,
 * not a shell. It is a speed bump against an agent doing the wrong thing by
 * mistake, in the SPEC.md §11 sense; it is not scheming-robust, and nothing here
 * claims otherwise. The hard boundary stays where SPEC.md §10.4 puts it: the
 * credentials in the vault and the token an adapter demands.
 *
 * Self-reported text is never read. The hook passes the command only; the
 * harness's `description` field is authored by the very agent being gated
 * (SPEC.md §11.1: self-reported fields never reduce scrutiny).
 *
 * Two imports, and both are pure in exactly the same way this file is: no disk,
 * no clock, no environment, no dependencies.
 *
 * `core/read-scope.ts` (APRV-347) holds the read-side path arithmetic, so the
 * hook and the policy explainer can ask the same questions this file asks, of
 * the same table, rather than each growing a copy of it.
 *
 * `core/policy-match.ts` (APRV-354) is imported for ONE name, the
 * `harness.launch.` prefix. The classifier emits the family and two enforcement
 * paths refuse a member of it that no policy rule names, so the three have to
 * agree on what the family is; a second spelling of the prefix would close one
 * of those doors and leave the other open. The import is type-safe in the
 * dependency sense as well: `policy-match.ts` itself imports only types.
 */

import { isDateDisplay, isZoneValue } from "./date-argv.js";
import { isUnreadablePushWord, parseGitPushArgv, splitGitPush } from "./git-push-argv.js";
import {
  isBareInfo,
  isDfDisplay,
  isFreeDisplay,
  isHostnameDisplay,
  isPasteRead,
  isSeqDisplay,
} from "./sysinfo-argv.js";
import { HARNESS_LAUNCH_PREFIX } from "./policy-match.js";
import { VERB_REGISTRY } from "../cli/verb-registry.js";
import {
  READ_OUT_OF_SCOPE_CLASS,
  isUnreadableTarget,
  readTargetVerdict,
  readTargetsOf,
} from "./read-scope.js";
import {
  apartFromCallerReading,
  eachNameReading,
  equalClaims,
  foldedOnly,
  eachEqualClaim,
  foldedOnlyQuietly,
  foldFileName,
  foldNameExact,
  foldNameLower,
  inFoldedReadingOnly,
  markReadingsDiverged,
  nameListIncludes,
  localReadingEnd,
  localReadingSame,
  localReadingStart,
  localReadingsSettling,
  namesReadAsSpelled,
  readingsDivergedNow,
  SUBSTITUTION_SENTINEL,
  takeAmongEqual,
  withNamesAsSpelled,
} from "./name-fold.js";

// ===========================================================================
// Result shape
// ===========================================================================

/** Why a command could not be classified. Each denies; none is a soft failure. */
export type ClassifierFailureCode = "unclassified" | "opaque" | "unparseable";

/** One command in a pipeline or list, with the class it resolved to. */
export interface ClassifiedSegment {
  /** The segment's source text, as written. */
  text: string;
  /** The dotted side-effect class (SPEC.md §7). */
  class: string;
  /** Which rule decided it, for `hook classify` output and for tests. */
  rule: string;
  /**
   * The protected path that selected the class, present only when one did
   * (APRV-143).
   *
   * The protected classes (`policy.edit`, `policy.core`, `log.mutate`) are the
   * classes a segment can take because of a *value* in it rather than because
   * of its binary, and until this field the value was discarded the moment the
   * rule fired: an approver was told the class and left to guess which of six
   * arguments earned it. It is the word the classifier matched, verbatim, so a
   * channel can name it without a second search of its own.
   */
  path?: string;
  /**
   * The sandbox wrapper this segment runs inside, when the classifier unwrapped
   * one (APRV-193). Absent means "not wrapped, as far as this classifier can
   * tell", which is the direction every caller must fail in: the marker is only
   * ever read to RELAX a requirement, so an early return that omits it costs a
   * refusal and never an authorization.
   *
   * `runtime` is `approval sandbox -- …`, whose profile this runtime writes.
   * `external` is a hand-written `sandbox-exec -f <profile> …`, which is
   * classified honestly (by its inner argv) and trusted for nothing: the
   * profile is the caller's, and a profile a caller wrote can allow anything.
   */
  sandbox?: SandboxWrapper;
  /**
   * The program an `exec.code` segment runs, present only on such a segment
   * (APRV-510). Text only, like everything this file returns: the hook hashes
   * the inline source, or reads and hashes the file, and binds the hash and the
   * length, never the text (SPEC.md §11.1 invariant 3).
   */
  execCode?: ExecCodeSource;
  /**
   * The no-rule detail of a segment no built-in rule covers, present only on
   * the {@link NO_RULE_CLASS} stand-in a {@link ClassifierContext.noRuleSegments}
   * caller asked for.
   */
  noRule?: string;
}

/**
 * The class a segment no built-in rule covers takes under
 * {@link ClassifierContext.noRuleSegments}. Undotted, so no policy pattern
 * names it; the hook answers it before any class is resolved.
 */
export const NO_RULE_CLASS = "unclassified";

/**
 * What an `exec.code` segment runs, as the classifier read it (APRV-510).
 *
 * `source` is the inline program (`python3 -c <source>`, `node -e <source>`,
 * `deno eval <source>`) or the file path as written (`python3 <source>`,
 * `bun <source>`). `argv` is the segment's argv from the binary on, verbatim,
 * and `sourceIndex` names the word of `argv` that carries `source`, so a
 * caller can bind the argv with that one word replaced by its hash.
 */
export interface ExecCodeSource {
  interpreter: string;
  mode: ExecCodeMode;
  source: string;
  argv: string[];
  sourceIndex: number;
}

/** How an `exec.code` segment carries its program (APRV-510). */
export type ExecCodeMode = "inline" | "file";

/**
 * Who wrote the profile a wrapped command runs under (APRV-193).
 *
 * The distinction is the whole reason this is not a boolean. Classification
 * treats the two identically — both are unwrapped to the inner argv, because a
 * wrapper is a room and the class belongs to what runs in it. Enforcement does
 * not: `APPROVAL_HOOK_REQUIRE_SANDBOX` is satisfied only by `runtime`, because
 * `sandbox-exec -f /tmp/anything.sb` with a profile whose only line is
 * `(allow default)` denies nothing at all, and a requirement a caller can meet
 * by writing their own permission is not a requirement.
 */
export type SandboxWrapper = "runtime" | "external";

export type CommandClassification =
  | { ok: true; segments: ClassifiedSegment[]; classes: string[] }
  | {
      ok: false;
      code: ClassifierFailureCode;
      /** The segment (or whole command) that could not be read. */
      segment: string;
      detail: string;
    };

/**
 * The pass-through pseudo-class for the gate's own CLI.
 *
 * `approval …` is already the enforcement path — gating it with itself would
 * either deadlock (the hook waiting on a decision that `approval grant` cannot
 * deliver) or recurse. The hook allows this class without touching the log; it
 * is never written to any envelope and no policy rule should name it.
 */
export const GATE_SELF_CLASS = "gate.self";

// ===========================================================================
// Protected paths (policy.edit, policy.core, log.mutate)
// ===========================================================================

/**
 * The three classes a protected path can select (APRV-198).
 *
 * One class used to cover the whole protected surface, so a policy could not
 * say "an agent may edit the prose that describes the gate, under sampling,
 * and may never touch the gate itself". These are that sentence, in the order
 * of decreasing consequence:
 *
 * - `log.mutate` — anything aimed at `.approval/log/`. The log is the truth;
 *   a write to it is not an edit of the rules, it is an edit of the record of
 *   what happened.
 * - `policy.core` — the policy file itself and the rest of the gate's own
 *   directory (env, payload store, vault, keys, `QUEUE.md`), plus the harness
 *   files that install the hook. An agent that can write these can write
 *   itself out of the gate without the gate ever seeing it.
 * - `policy.edit` — the prose and configuration ABOUT the gate: the agent
 *   instructions, CI and release configuration, and whatever paths the policy
 *   itself protects. Reviewable after the fact, and the only one of the three
 *   a policy can sensibly sample.
 */
export type ProtectedPathClass = "log.mutate" | "policy.core" | "policy.edit";

/**
 * The class a write under `$HERMES_HOME/scripts/` takes (APRV-445): scheduling
 * code that Hermes's cron runs later with no hook in front of it. Returned by
 * {@link protectedPathClass} beside the organs, ranked with `policy.edit`, and
 * deliberately not a {@link ProtectedPathClass}: it is a side effect an
 * operator prices, not a surface of the gate itself.
 */
export const HERMES_SCHEDULED_SCRIPT_CLASS = "cron.manage";

/**
 * The `policy.edit` sub-class namespace a `protected_paths` entry may route to
 * (APRV-266).
 *
 * One protected surface with one autonomy was the shape until now, so a policy
 * that wanted its specification sampled at one tenth and its release workflows
 * gated every time had to choose one of those numbers for both. A routed entry
 * says which sub-class a path family takes, and the sub-class is an ordinary
 * §7 class with an ordinary policy line, so each family gets its own autonomy
 * and its own live rate without any new grammar in `classes`.
 *
 * The namespace is closed to ONE extra segment under `policy.edit` and nothing
 * else. A policy may not route a path to `policy.core`, to `log.mutate`, or to
 * any class outside this namespace: those are the gate's own organs and the
 * record of what happened, and §11.1 invariant 9 reserves them — a policy
 * widening its own protected surface is naming prose and configuration, and
 * mints no authority over anything else. `policy.schema.json` enforces the
 * shape; this pattern is the same rule where the matcher can see it.
 */
export const POLICY_EDIT_SUBCLASS = /^policy\.edit\.[a-z][a-z0-9-]*$/u;

/**
 * Sub-class names this spec reserves, with the meaning an implementation must
 * give them (APRV-266).
 *
 * Reserved so that two policies written by two people mean the same thing by
 * `policy.edit.ci`, and so a reader of somebody else's policy does not have to
 * infer it. An author is free to mint their own word beside these — the pattern
 * above admits any lowercase word — and a minted name carries only the meaning
 * its own policy line gives it.
 */
export const RESERVED_POLICY_EDIT_SUBCLASSES: Readonly<Record<string, string>> = {
  "policy.edit.spec": "the project's governing specification and its amendments",
  "policy.edit.harness": "agent instruction files and harness configuration that is not the hook itself",
  "policy.edit.ci": "continuous-integration and release configuration",
  "policy.edit.design": "design documents and decision records",
};

/**
 * One `protected_paths` entry: a bare path, or a path routed to a sub-class.
 *
 * The bare string is the APRV-107 spelling and keeps its meaning exactly —
 * `policy.edit`, as though the object form did not exist. Nothing about a
 * string-only policy changes by a byte, which is the compatibility rule this
 * type exists to state: `approval hook classify` over such a policy answers
 * today's class with today's rule name.
 */
export type ProtectedPathEntry = string | { path: string; class: string };

/**
 * Files whose edit is `policy.core` wherever they sit: the policy itself,
 * under either spelling.
 */
const CORE_FILENAMES: readonly string[] = ["APPROVAL.md", "APPROVALS.md"];

/**
 * Files whose edit is `policy.edit` wherever they sit: the agent instructions
 * that carry the policy's authority in prose, and the release configuration.
 */
const PROTECTED_FILENAMES: readonly string[] = ["CLAUDE.md", "AGENTS.md", ".npmrc"];

// {@link CORE_FILENAMES} and {@link PROTECTED_FILENAMES} are compared through
// {@link nameListIncludes}: folded (APFS opens `approval.md` and `Claude.MD` as
// the policy file and the instructions) in the folded reading, exactly as
// written in the as-spelled one (see `name-fold.ts`).

/** Split a path into segments, dropping `./` noise. Never touches the disk. */
function pathSegments(candidate: string): string[] {
  return candidate
    .split(/[/\\]+/u)
    .filter((segment) => segment.length > 0 && segment !== ".");
}

/**
 * One entry of `policy.protected_paths`, pre-split (APRV-107).
 *
 * `directory` records the trailing `/` that distinguishes `design/` (a subtree)
 * from `design` (a file named `design`).
 */
interface ProtectedEntry {
  segments: string[];
  directory: boolean;
  /**
   * The class this entry routes to (APRV-266). `null` for a bare string entry,
   * which means `policy.edit` and is matched in the built-in `policy.edit`
   * tier exactly where it always was.
   */
  routed: string | null;
}

/**
 * Read one `policy.protected_paths` entry, or `null` when it names nothing.
 *
 * The schema already rejects globs, absolute paths and `..` segments; this
 * repeats the structural half of that check so a caller that skipped
 * validation gets an entry that matches nothing rather than an entry that
 * matches surprisingly. Pure, like everything else here: no resolution against
 * a checkout, no disk.
 *
 * The same defensiveness covers the routed form (APRV-266): an object whose
 * `class` is not a well-formed `policy.edit` sub-class matches NOTHING at all
 * rather than falling back to `policy.edit`. A silent fallback would be the
 * worst of the three available answers — the author would read their file and
 * see a rate that is not the rate in force — and the loader refuses such a
 * policy outright, so this branch is only ever reached by a caller that
 * skipped validation.
 */
export function parseProtectedEntry(entry: ProtectedPathEntry): ProtectedEntry | null {
  const raw = typeof entry === "string" ? entry : entry.path;
  const routed = typeof entry === "string" ? null : entry.class;
  if (typeof raw !== "string") return null;
  if (routed !== null && (typeof routed !== "string" || !POLICY_EDIT_SUBCLASS.test(routed))) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const directory = /[/\\]$/u.test(trimmed);
  const segments = pathSegments(trimmed);
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === "..")) return null;
  return { segments, directory, routed };
}

/**
 * Does `segments` match one parsed entry? Both sides are compared folded
 * ({@link foldNameExact}), as the built-in names are: a policy that protects
 * `design/` protects `Design/` on a volume that opens it as the same folder.
 * `segments` must arrive through the same helper, as
 * {@link protectedClassOfWord}, the only caller, passes them. In the
 * as-spelled reading both sides are exact, as they were before names folded;
 * the caller reports both readings, so a fold that makes a second entry match
 * (`SPEC/` beside `spec/`) adds its class and never replaces the old one.
 */
function matchesEntry(segments: readonly string[], entry: ProtectedEntry): boolean {
  const want = entry.segments.map(foldNameExact);
  const have = segments;
  if (want.length > have.length) return false;
  if (entry.directory) {
    // A directory prefix matches wherever its segments appear as a contiguous
    // run, exactly as the built-in `.approval/` and `.github/workflows/` do.
    for (let start = 0; start + want.length <= have.length; start += 1) {
      if (want.every((segment, offset) => segment === have[start + offset])) return true;
    }
    return false;
  }
  // An exact path matches when the candidate ENDS with it: `docs/x.md` matches
  // `/repo/docs/x.md` and `./docs/x.md`, and a bare filename (a one-segment
  // entry) matches that filename in any directory, which is how the built-in
  // filenames have always behaved.
  const offset = have.length - want.length;
  return want.every((segment, index) => segment === have[offset + index]);
}

/** The most words one brace-expanded path may stand for before it is judged unknown. */
const BRACE_EXPANSION_CAP = 256;

/**
 * The most group expansions one word may take before it is judged unknown
 * (APRV-511 refuter recheck S(new)). Each step rescans the word once, so this
 * bounds the work a crafted word can cost, including a long run of groups that
 * each collapse to one word (`{s..s}{s..s}…`), which the word cap alone would
 * never stop.
 */
const BRACE_EXPANSION_STEPS = 1024;

/**
 * The words bash's brace expansion makes of `word`, or `null` when there would
 * be more than {@link BRACE_EXPANSION_CAP}, or making them would take more than
 * {@link BRACE_EXPANSION_STEPS} expansions (APRV-511 refuter M2, recheck S(new)).
 *
 * A group is `{` … `}` holding a top-level comma (`{a,b}`, `{,s}`) or a
 * sequence (`{1..3}`, `{a..c}`, `{1..9..2}`); a `{` right after `$` opens a
 * parameter expansion and is never a group, and anything else stays literal,
 * as it does in bash. Groups nest and multiply. The lexer has already removed
 * quoting, so a quoted brace pair reads as a group too, which can only make an
 * answer stricter.
 *
 * The expansion is iterative, never recursive: a work list holds the words
 * still carrying a group, and both bounds are tested BEFORE a word is
 * expanded further, so no input reaches the stack limit or runs unbounded.
 * Every caller reads `null` as the stricter class.
 */
export function braceExpansions(word: string): string[] | null {
  const results: string[] = [];
  const pending: string[] = [word];
  let steps = 0;
  while (pending.length > 0) {
    const text = pending.pop() as string;
    const group = firstBraceGroup(text);
    if (group === null) {
      results.push(text);
      if (results.length > BRACE_EXPANSION_CAP) return null;
      continue;
    }
    steps += 1;
    if (steps > BRACE_EXPANSION_STEPS) return null;
    if (results.length + pending.length + group.alternatives.length > BRACE_EXPANSION_CAP) return null;
    // Pushed in reverse so the words come out in bash's left-to-right order.
    for (let index = group.alternatives.length - 1; index >= 0; index -= 1) {
      const next = text.slice(0, group.open) + (group.alternatives[index] as string) + text.slice(group.close + 1);
      // Only an expansion that changed the word is expanded again; one that
      // did not (which a well-formed group never makes) is a literal word.
      if (next === text) results.push(next);
      else pending.push(next);
    }
  }
  return results;
}

/**
 * The words a path word may stand for once bash has expanded its brace groups,
 * plus, for any word that still carries a stray `{` or `}` outside a parameter
 * expansion, the same word with the stray braces removed (APRV-511 review).
 * Bash keeps a stray brace literally (`{~/.hermes/.op.env` names a directory
 * called `{~`), but a word whose only distance from an organ or a credential is
 * a stray brace is judged as that organ: the stricter of the two readings.
 * `null` when the expansion exceeds {@link BRACE_EXPANSION_CAP}, unless every
 * group is a sequence or list of plain numbers ({@link numericRepresentative}).
 */
export function braceCandidates(word: string): string[] | null {
  // Remembered for one classification call ({@link withClassifyCall}): the
  // same word is expanded by every pass over a line (the spliced reading, the
  // line's main pass at the seam, each name reading), and a 1 MB word of
  // groups costs seconds each time. Pure, so a hit is exactly what the
  // expansion would give; a copy, so no caller shares it. A new call starts
  // afresh, so a repeated measurement pays the work again. Every word goes
  // through it (a stray `}` alone changes the word: `.op.env}` is `.op.env`).
  if (classifyCallDepth === 0) return braceCandidatesOnce(word);
  // Keyed by a hash of the whole text: V8 hashes a long string by its length
  // alone on some versions (node 20), and 1 MB keys of one length then collide.
  const key = braceMemoKey(word);
  const bucket = braceCandidatesMemo.get(key);
  const hit = bucket?.find((entry) => entry.word === word);
  if (hit !== undefined) return hit.made === null ? null : [...hit.made];
  const made = braceCandidatesOnce(word);
  // What an entry holds: the word and every word it expands to. One over its
  // own bound is not kept, and once the memo is full nothing more is kept
  // (what it holds stays until the call ends).
  let size = word.length;
  for (const each of made ?? []) size += each.length;
  if (
    size <= BRACE_CANDIDATES_ENTRY_CHARS &&
    braceCandidatesMemoChars + size <= BRACE_CANDIDATES_MEMO_CHARS &&
    braceMemoEntries < BRACE_CANDIDATES_MEMO_ENTRIES
  ) {
    const entry = { word, made: made === null ? null : [...made] };
    if (bucket === undefined) braceCandidatesMemo.set(key, [entry]);
    else bucket.push(entry);
    braceMemoEntries += 1;
    braceCandidatesMemoChars += size;
    braceMemoHeld += word.length + (made ?? []).reduce((sum, each) => sum + each.length, 0);
    if (braceMemoHeld > braceMemoPeak) braceMemoPeak = braceMemoHeld;
    if (braceMemoEntries > braceMemoEntriesPeak) braceMemoEntriesPeak = braceMemoEntries;
  }
  return made;
}

/** {@link braceCandidates}' answers by word (bucketed by {@link braceMemoKey}), for the current classification call. */
const braceCandidatesMemo = new Map<string, { word: string; made: readonly string[] | null }[]>();
/** How many words {@link braceCandidatesMemo} holds. */
let braceMemoEntries = 0;

/** A key for a word from every character of it (FNV-1a over UTF-16 units) and its length. */
function braceMemoKey(word: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < word.length; at += 1) hash = Math.imul(hash ^ word.charCodeAt(at), 0x01000193);
  return `${String(word.length)}:${String(hash >>> 0)}`;
}
/** How deep the exported classification calls are: the outermost starts the memo afresh. */
let classifyCallDepth = 0;
/** The characters {@link braceCandidatesMemo} holds, words and expansions, for its bound. */
let braceCandidatesMemoChars = 0;
/** The same, counted apart for {@link braceCandidatesMemoPeak} (what a test reads). */
let braceMemoHeld = 0;
let braceMemoPeak = 0;
let braceMemoEntriesPeak = 0;
/** Most characters {@link braceCandidatesMemo} holds in one call (words and their expansions). */
export const BRACE_CANDIDATES_MEMO_CHARS = 8_000_000;
/** Most characters one entry may hold and still be kept. */
const BRACE_CANDIDATES_ENTRY_CHARS = 4_000_000;
/** Most entries {@link braceCandidatesMemo} holds in one call. */
export const BRACE_CANDIDATES_MEMO_ENTRIES = 4096;

/** The most characters and entries the brace memo held during the last outermost classification call, and the entries it holds now. */
export function braceCandidatesMemoPeak(): { peak: number; entriesPeak: number; heldNow: number } {
  return { peak: braceMemoPeak, entriesPeak: braceMemoEntriesPeak, heldNow: braceMemoEntries };
}

/** Run one exported classification call; the outermost starts {@link braceCandidatesMemo} afresh, and ends it. */
function withClassifyCall<T>(run: () => T): T {
  if (classifyCallDepth === 0) {
    braceCandidatesMemo.clear();
    braceCandidatesMemoChars = 0;
    braceMemoEntries = 0;
    braceMemoHeld = 0;
    braceMemoPeak = 0;
    braceMemoEntriesPeak = 0;
  }
  classifyCallDepth += 1;
  try {
    return run();
  } finally {
    classifyCallDepth -= 1;
    if (classifyCallDepth === 0) {
      braceCandidatesMemo.clear();
      braceCandidatesMemoChars = 0;
      braceMemoEntries = 0;
      braceMemoHeld = 0;
    }
  }
}

function braceCandidatesOnce(word: string): string[] | null {
  const expanded = braceExpansions(word) ?? numericRepresentative(word);
  if (expanded === null) return null;
  const out = [...expanded];
  for (const each of expanded) {
    const outsideParameters = each.replace(/\$\{[^{}]*\}/gu, "");
    if (/[{}]/u.test(outsideParameters)) {
      const stripped = each.replace(/\$\{[^{}]*\}|[{}]/gu, (match) => (match.length > 1 ? match : ""));
      if (!out.includes(stripped)) out.push(stripped);
    }
  }
  return out;
}

/**
 * A word over the brace cap whose every group yields plain numbers only
 * (`{1..300}`, `notes{1..500}.md`, `d{1..9}{0..99}`), as its FIRST expansion
 * (APRV-511 fix round 3, N-a). Its words differ from one another only in runs
 * of digits, and no organ or credential name turns on a digit, so the first
 * answers for all of them; `echo {1..300}` stays `read.shell` instead of
 * refusing as a credential read. `null` when any group yields anything else
 * (`{a..z}{a..z}` can spell a name), which stays the stricter class.
 */
function numericRepresentative(word: string): string[] | null {
  let text = word;
  for (let steps = 0; steps < BRACE_EXPANSION_STEPS; steps += 1) {
    const group = firstBraceGroup(text);
    if (group === null) return [text];
    const first = group.alternatives[0];
    if (first === undefined || !group.alternatives.every((each) => /^-?\d+$/u.test(each))) return null;
    text = text.slice(0, group.open) + first + text.slice(group.close + 1);
  }
  return null;
}

/** The longest text between a sequence's braces (`-2147483648..2147483647..1` fits). */
const BRACE_SEQUENCE_MAX = 64;

/**
 * The first brace group in `text`, with its alternatives, or `null`.
 *
 * One left-to-right pass pairs every brace (a `${` opener pairs too, so its
 * `}` never closes a group, but it never opens one); an unmatched `{` is
 * literal to bash, which keeps scanning for a later group (APRV-511 review:
 * `.op.en{v,v}{` still expands its group). The first group is the valid pair
 * with the leftmost opener. Linear in `text` (APRV-511 recheck S(new)).
 */
function firstBraceGroup(text: string): { open: number; close: number; alternatives: string[] } | null {
  const stack: { open: number; parameter: boolean; commas: number[] }[] = [];
  let best: { open: number; close: number; commas: number[] } | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === "{") stack.push({ open: at, parameter: at > 0 && text[at - 1] === "$", commas: [] });
    else if (ch === "}") {
      const pair = stack.pop();
      if (pair === undefined || pair.parameter) continue;
      if (best !== null && best.open < pair.open) continue;
      if (pair.commas.length > 0) best = { open: pair.open, close: at, commas: pair.commas };
      else if (at - pair.open - 1 <= BRACE_SEQUENCE_MAX && braceSequence(text.slice(pair.open + 1, at)) !== null) {
        best = { open: pair.open, close: at, commas: [] };
      }
    } else if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top !== undefined) top.commas.push(at);
    }
  }
  if (best === null) return null;
  if (best.commas.length === 0) {
    return { open: best.open, close: best.close, alternatives: braceSequence(text.slice(best.open + 1, best.close)) ?? [] };
  }
  const alternatives: string[] = [];
  let from = best.open + 1;
  for (const comma of [...best.commas, best.close]) {
    alternatives.push(text.slice(from, comma));
    from = comma + 1;
  }
  return { open: best.open, close: best.close, alternatives };
}

/** `1..3`, `a..c`, `1..9..2` as bash expands them, or `null` when not a sequence. */
function braceSequence(inner: string): string[] | null {
  const match = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?$/u.exec(inner);
  if (match === null) return null;
  const [, from, to, stepText] = match as unknown as [string, string, string, string | undefined];
  const numeric = /^-?\d+$/u.test(from) && /^-?\d+$/u.test(to);
  if (!numeric && (/\d/u.test(from) || /\d/u.test(to))) return null;
  const start = numeric ? Number(from) : from.charCodeAt(0);
  const end = numeric ? Number(to) : to.charCodeAt(0);
  const step = Math.max(1, Math.abs(Number(stepText ?? "1")));
  const out: string[] = [];
  for (let value = start; start <= end ? value <= end : value >= end; value += start <= end ? step : -step) {
    out.push(numeric ? String(value) : String.fromCharCode(value));
    if (out.length > BRACE_EXPANSION_CAP) break;
  }
  return out;
}

/**
 * A braced parameter expansion collapsed to its bare name, `${NAME}`, before a
 * path is split into segments (APRV-511 review round 3). An operator inside the
 * braces may carry a slash (`${HERMES_HOME:-/x}/config.yaml`), which would
 * otherwise split the expansion across segments so that neither half reads as
 * the home; collapsed, `${HERMES_HOME:-/x}` is the home, as it is whenever the
 * variable is set, and any other name is a variable segment as before.
 */
export function collapseBracedVariables(candidate: string): string {
  // A closed `${…}` ends at a `}`, so only the text up to the LAST `}` can
  // hold one, and there every `${NAME` finds its close. Read whole, a word
  // of unclosed `${a:-` scanned to its end from each one: the square of its
  // length, 105 CPU seconds through the hook at 1 MB, past the hook's
  // timeout (review-b's N6 on #680). The answer is the same text either way.
  const close = candidate.lastIndexOf("}");
  if (close === -1) return candidate;
  return `${candidate.slice(0, close + 1).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}/gu, "${$1}")}${candidate.slice(close + 1)}`;
}

/**
 * Does this path segment name a Hermes home (APRV-511)?
 *
 * - `"home"`: the `.hermes` segment, compared without case (a case-insensitive
 *   filesystem, macOS's default, opens `~/.Hermes/plugins` as the home's), or an
 *   unexpanded `$HERMES_HOME` / `${HERMES_HOME}`, which is the home whatever it
 *   expands to. Before this the pure classifier read `>> $HERMES_HOME/.env` as
 *   a workspace write: the Hermes hook's disk pass expanded it, but a caller
 *   with no disk pass (`approval hook classify`, Claude Code, Cursor) did not.
 * - `"maybe"`: any other segment carrying an unexpanded variable (`$X`,
 *   `${OUT}`, `pre$N`), which can expand to the home; only the organ and
 *   credential rows below it apply, never the bare-home or scheduler rows,
 *   since `$OUT` alone or `$OUT/scripts/x.sh` is ordinary work far more often.
 */
function hermesHomeKind(segment: string): "home" | "maybe" | null {
  // Folded ({@link foldFileName}): `.HERMES` and `.herme<U+017F>` are the home on APFS.
  if (foldNameLower(segment) === ".hermes") return "home";
  if (segment === "$HERMES_HOME" || segment === "${HERMES_HOME}") return "home";
  if (/\$(?:[A-Za-z_]|\{)/u.test(segment)) return "maybe";
  return null;
}

/**
 * What the Hermes rows ask of every tail of one segment list, each answer in
 * constant time after one linear pass (the lead's S2 on #688: "the home tail
 * sliced once, not per segment"). The answers are exactly the ones the walk
 * below gave when it sliced and re-walked the tail at every home segment,
 * which made a path of many home segments cost the square of its length.
 *
 * The rule each answer states (APRV-511): a tail below a home is judged twice,
 * as spelled and with its `..` segments resolved, and the strictest answer is
 * the tail's. A tail whose `..` climbs out of the home has no resolved
 * reading; the segment walk meets any later home on its own. The `.codex`
 * row's rule, that a `..` under the organ directory is itself the organ, is
 * the precedent; resolving instead keeps `~/.hermes/workspace/../workspace/x`
 * ordinary. A variable segment that MAY be the home (APRV-511 refuter M1)
 * stands over the tail as written and the rest after each `..` in it, since
 * `$X/../plugins/x` is the plugin directory when `$X` is any directory one
 * level under the home (`$(pwd)/../plugins/x` from the workspace).
 *
 * Why each answer is constant time: a judge reads at most the first four
 * segments of a tail (`profiles/<p>/` and then two names), so only the first
 * four of the tail as spelled and of the tail resolved matter. With `P[k]` the
 * count of names minus the count of `..` in `segments[0..k)`, the walk from
 * `start` climbs out exactly when some later `P[m]` falls below `P[start]`,
 * and a name at `j` is popped by a later `..` exactly when some `P[m]`, `m > j`,
 * returns to `P[j]`. Neither depends on where the walk began, so the resolved
 * tail is the run of never-popped names from `start` on, found by a
 * next-survivor table. The `fuzz` of `tests/guarded-names-fold-case.test.ts`
 * holds this against the per-segment walk.
 */
export interface HermesTails {
  /** Does `segments[start..]` hold a `..`? */
  dotdotFrom(start: number): boolean;
  /** The organ class of the tail `segments[start..]` below a home (`policy.core`, `cron.manage` or `null`). */
  organClass(start: number): string | null;
  /** Below a MAYBE home: does the tail, or the rest after any `..` in it, non-empty, take `policy.core`? */
  maybeOrgan(start: number): boolean;
  /** Is the tail `segments[start..]` below a home credential material? */
  credential(start: number): boolean;
  /** Below a MAYBE home: is the tail, or the rest after any `..` in it, credential material? */
  maybeCredential(start: number): boolean;
}

/** The strictest of a tail's answers, in the order the walk has always ranked them. */
const HERMES_TAIL_RANK: readonly string[] = ["policy.core", HERMES_SCHEDULED_SCRIPT_CLASS, "credential"];

function credentialJudge(tail: readonly string[]): string | null {
  return hermesCredentialTail(tail) ? "credential" : null;
}

/** Build the {@link HermesTails} of one segment list: linear time and space. Exported for its fuzz test. */
export function hermesTails(segments: readonly string[]): HermesTails {
  const n = segments.length;
  const dot = segments.map((segment) => segment === "..");
  const P = new Int32Array(n + 1);
  for (let k = 0; k < n; k += 1) P[k + 1] = (P[k] as number) + (dot[k] === true ? -1 : 1);
  // sufMin[k] = min P[m] over m in [k, n]; sufMin[n + 1] stands for "none".
  const sufMin = new Int32Array(n + 2);
  sufMin[n + 1] = 2147483647;
  for (let k = n; k >= 0; k -= 1) sufMin[k] = Math.min(P[k] as number, sufMin[k + 1] as number);
  const dotFrom = new Uint8Array(n + 1);
  for (let k = n - 1; k >= 0; k -= 1) dotFrom[k] = dot[k] === true || dotFrom[k + 1] === 1 ? 1 : 0;
  // nextSurvivor[k]: the first name at or after k that no later `..` pops, or n.
  const nextSurvivor = new Int32Array(n + 1);
  nextSurvivor[n] = n;
  for (let k = n - 1; k >= 0; k -= 1) {
    const survives = dot[k] !== true && (sufMin[k + 1] as number) > (P[k] as number);
    nextSurvivor[k] = survives ? k : (nextSurvivor[k + 1] as number);
  }
  const escapes = (start: number): boolean => start < n && (sufMin[start + 1] as number) < (P[start] as number);
  const resolvedHead = (start: number): string[] => {
    const out: string[] = [];
    for (let j = nextSurvivor[start] as number; j < n && out.length < 4; j = nextSurvivor[j + 1] as number) {
      out.push(segments[j] as string);
    }
    return out;
  };
  const tailClass = (start: number, judge: (tail: readonly string[]) => string | null): string | null => {
    const answers = [judge(segments.slice(start, start + 4))];
    if (!escapes(start) && dotFrom[start] === 1) answers.push(judge(resolvedHead(start)));
    for (const strictest of HERMES_TAIL_RANK) if (answers.includes(strictest)) return strictest;
    return null;
  };
  const memo = (judge: (start: number) => boolean): ((start: number) => boolean) => {
    const seen = new Map<number, boolean>();
    return (start) => {
      let answer = seen.get(start);
      if (answer === undefined) {
        answer = judge(start);
        seen.set(start, answer);
      }
      return answer;
    };
  };
  // Below a maybe home: the tail from `start`, or the rest after any `..` at
  // or after `start`. `afterDot[k]`: some `..` at m >= k has a good rest m + 1.
  const maybe = (good: (start: number) => boolean): ((start: number) => boolean) => {
    let afterDot: Uint8Array | null = null;
    return (start) => {
      if (good(start)) return true;
      if (afterDot === null) {
        afterDot = new Uint8Array(n + 1);
        for (let k = n - 1; k >= 0; k -= 1) afterDot[k] = (dot[k] === true && good(k + 1)) || afterDot[k + 1] === 1 ? 1 : 0;
      }
      return afterDot[start] === 1;
    };
  };
  const organMemo = new Map<number, string | null>();
  const organClass = (start: number): string | null => {
    if (!organMemo.has(start)) organMemo.set(start, tailClass(start, hermesOrganClass));
    return organMemo.get(start) ?? null;
  };
  const credential = memo((start) => tailClass(start, credentialJudge) !== null);
  return {
    dotdotFrom: (start) => dotFrom[start] === 1,
    organClass,
    maybeOrgan: maybe(memo((start) => start < n && organClass(start) === "policy.core")),
    credential,
    maybeCredential: maybe(credential),
  };
}

/** The tail below a profile home (`profiles/<p>/...`), or the tail itself. */
function hermesProfileTail(tail: readonly string[]): readonly string[] {
  const first = tail[0];
  return first !== undefined && foldNameLower(first) === "profiles" && tail[1] !== undefined ? tail.slice(2) : tail;
}

/**
 * The class a write below a Hermes home takes, by the home's organ rows
 * (APRV-398, APRV-445, APRV-511). Names compare folded ({@link foldFileName}).
 */
function hermesOrganClass(fullTail: readonly string[]): string | null {
  const tail = hermesProfileTail(fullTail);
  const next = tail[0] === undefined ? undefined : foldNameLower(tail[0]);
  if (
    next === undefined ||
    next === "config.yaml" ||
    next === "config.yml" ||
    next === "agent-hooks" ||
    next === "approval" ||
    next === ".env" ||
    next.startsWith(".env.") ||
    next === "auth.json" ||
    next.startsWith("shell-hooks-allowlist.json") ||
    next.startsWith("hooks") ||
    next === "hermes-agent" ||
    next === "plugins" ||
    next === ".op.env" ||
    next.startsWith(".op.env.")
  ) {
    return "policy.core";
  }
  if (next === "scripts") return HERMES_SCHEDULED_SCRIPT_CLASS;
  return null;
}

/**
 * Is the file below a Hermes home credential material (APRV-398, APRV-511)?
 *
 * `.env`, `.env.*` and `auth.json`, as before; `.op.env` (and `.op.env.*`),
 * the 1Password bootstrap file Hermes loads into the gateway; and the source
 * install's `hermes-agent/.env` and `.env.*`, its PROJECT_ROOT dotenv, except
 * `.env.example`, the template the install ships. Reading the rest of the
 * runtime's source is not a credential read. Names compare folded
 * ({@link foldFileName}).
 */
function hermesCredentialTail(fullTail: readonly string[]): boolean {
  const tail = hermesProfileTail(fullTail);
  const next = tail[0] === undefined ? undefined : foldNameLower(tail[0]);
  if (next === undefined) return false;
  if (next === ".env" || next.startsWith(".env.")) return true;
  if (next === "auth.json") return true;
  if (next === ".op.env" || next.startsWith(".op.env.")) return true;
  if (next === "hermes-agent") {
    const file = tail[1] === undefined ? undefined : foldNameLower(tail[1]);
    // `.env.example` exactly: on a case-sensitive filesystem `.env.EXAMPLE` is
    // another file, and only the template the install ships is exempt.
    return file !== undefined && (file === ".env" || (file.startsWith(".env.") && tail[1] !== ".env.example"));
  }
  return false;
}

/**
 * Which protected class does this path name, if any? (APRV-198.)
 *
 * Deliberately name-based rather than location-based: the hook runs in whatever
 * directory the harness is in, and a classifier that resolved paths against a
 * checkout would answer differently in a worktree than in the primary. A
 * false positive here costs one approval prompt; a false negative costs the
 * property the whole file exists to defend.
 *
 * **The check order IS the precedence.** A path is answered by the strictest
 * surface it names, `log.mutate` first, then `policy.core`, then
 * `policy.edit`: `.approval/log/events.jsonl` is a log write and not merely an
 * approval-home write, and a `policy.protected_paths` entry that happens to
 * name a built-in surface cannot demote it, because the built-ins are matched
 * before the policy's own list is read.
 *
 * `extra` carries `policy.protected_paths` (APRV-107). It is strictly
 * ADDITIVE: the built-in set above is protected whatever a policy says, so a
 * policy can widen the protected surface and can never narrow it, and every
 * path it adds in the APRV-107 bare-string spelling lands on `policy.edit` —
 * the reviewable class — because a policy widening its own surface is naming
 * prose and configuration, not minting authority over the gate's organs. Still
 * pure: the caller loads the policy, this function only matches segments.
 *
 * ## Routed entries (APRV-266)
 *
 * An entry written as `{path, class}` answers with the class it names, and the
 * routed tier sits between the built-in `policy.core` tier and the built-in
 * `policy.edit` tier. That position is the whole of the routing rule:
 *
 * - It is BELOW `log.mutate` and `policy.core`, so a routing can never reach
 *   the log or the gate's own organs. `{path: .approval/, class:
 *   policy.edit.home}` matches nothing, because tier 2 answered first — which
 *   is invariant 9's "no verb minting authority" holding at the one place a
 *   policy could otherwise have reached past it. The loader refuses such an
 *   entry outright rather than letting it sit inert.
 * - It is ABOVE the built-in `policy.edit` set, so a routing CAN re-label a
 *   built-in `policy.edit` path: `{path: .github/workflows/, class:
 *   policy.edit.ci}` is exactly the sentence a project wants to write. What
 *   stops that from being a demotion is not this function but the load-time
 *   floor in `policy-load.ts`, which refuses a policy whose routing would
 *   resolve a built-in path below what the `policy.edit` line itself resolves
 *   to. The classifier stays pure: it reports the class the policy named and
 *   judges no autonomy.
 *
 * Among several routed entries matching one path, the MOST SPECIFIC wins (most
 * segments). Most-specific is what a carve-out means — `design/` routed one way
 * and `design/frozen/` another. A tie is two entries of equal depth both
 * claiming one path (on a volume that folds names, `SPEC/` beside `spec/`),
 * which is the author's own ambiguity. A pure function cannot say which class
 * the policy holds stricter, so it reports every tied class, one per name
 * reading ({@link protectedPathClassReadings}), and the gate's strictest
 * decision answers. As spelled, the first declared answers alone, as it did
 * before names folded.
 *
 * A string-only `extra` cannot reach the routed tier at all, so a policy that
 * has not adopted the object form classifies byte for byte as it did before.
 *
 * ## Name readings
 *
 * This answers in the CURRENT name reading only (folded, unless the caller is
 * inside `withNamesAsSpelled`; see `name-fold.ts`). Folding can change which
 * class a path takes (`.approval/LOG/x` is `policy.core` as spelled and
 * `log.mutate` folded), so a caller that hands a class to a gate asks
 * {@link protectedPathClasses}, and a caller that grants something on the
 * answer asks {@link protectedPathClassReadings} and requires it of each.
 */
export function protectedPathClass(
  candidate: string,
  extra: readonly ProtectedPathEntry[] = [],
): string | null {
  if (candidate.length === 0) return null;
  // APRV-511 refuter M2: bash expands an unquoted brace group before the
  // command sees the word, so `~/.hermes/plugin{s,s}/x` IS the plugin
  // directory. Each expansion is judged and the strictest answers; a group too
  // large to expand is the stricter class.
  const expansions = braceCandidates(candidate);
  if (expansions === null) return "policy.core";
  // Every class any expansion claims, the strictest rank first and, within a
  // rank, the first found: the first is the answer this gave when one class
  // answered for the whole word. `{design/x,.github/workflows/ci.yml}` is two
  // files and two classes, and the classifier's rank is not a policy's order,
  // so the folded reading takes each class in turn ({@link takeAmongEqual}).
  const claims: string[] = [];
  // GLOB-WRITE (lead ruling L62013, S1): an organ folder named bare also
  // claims the classes of the guarded paths inside it, taken after the
  // word's own claims ({@link folderClaimsOfWord}).
  const inside: string[] = [];
  // Outside the hook's settled plain-name line nothing can be settled
  // ({@link localReadingsSettling}), and {@link addExpansionClaims} would
  // answer as this inline loop does: so every other caller keeps the loop as
  // it was before 49199b6b. Cost: the write-target pattern reader's walk asks
  // here once per candidate, and through the wrapper the call that first made
  // this hot paid for a larger optimizing compile, counted in its CPU time
  // (node 22: `echo x > ~/.hermes/*/` and 2,000 `*`, 23 to 33 CPU ms a call).
  if (localReadingsSettling()) {
    for (const expansion of expansions) addExpansionClaims(expansion, extra, claims, inside);
  } else {
    for (const expansion of expansions) {
      const own = protectedClaimsOfWord(expansion, extra);
      for (const cls of own) if (!claims.includes(cls)) claims.push(cls);
      for (const cls of folderClaimsOfWord(expansion, own, extra)) if (!inside.includes(cls)) inside.push(cls);
    }
  }
  if (claims.length === 0) return null;
  const ranked = claims
    .map((cls, index) => ({ cls, index }))
    .sort((a, b) => protectedRank(a.cls) - protectedRank(b.cls) || a.index - b.index)
    .map((claim) => claim.cls);
  return takeAmongEqual([...ranked, ...inside.filter((cls) => !ranked.includes(cls))]);
}

/**
 * One expansion's claims for {@link protectedPathClass}, added to `claims`
 * (its own, {@link protectedClaimsOfWord}) and `inside` (the folder's,
 * {@link folderClaimsOfWord}): judged as if inline, but where its compares
 * diverge, judged as spelled too, and where both readings answer the same
 * the caller's reading is not marked ({@link localReadingSame}): a path such
 * as `/Users/x/.hermes/a` folds `Users` and claims the same either way, so
 * the caller's line is not read again as spelled for it (cost: the hook's
 * synthetic line of every entry of a directory, each under the same home).
 * Whether a GLOB-WRITE rule fired ({@link markGlobWriteFired}) is part of the
 * answer compared, and the flag the caller sees is the folded run's, as
 * inline: the as-spelled run's never reaches it.
 */
function addExpansionClaims(expansion: string, extra: readonly ProtectedPathEntry[], claims: string[], inside: string[]): void {
  const before = globWriteFired;
  globWriteFired = false;
  let own: readonly string[] = [];
  let folder: readonly string[] = [];
  let fired = false;
  let settle = false;
  const saved = localReadingStart();
  try {
    own = protectedClaimsOfWord(expansion, extra);
    folder = folderClaimsOfWord(expansion, own, extra);
    fired = globWriteFired;
  } finally {
    settle = localReadingEnd(saved);
    globWriteFired = before || globWriteFired;
  }
  if (settle) {
    globWriteFired = false;
    try {
      const spelledOwn = withNamesAsSpelled(() => protectedClaimsOfWord(expansion, extra));
      const spelledFolder = withNamesAsSpelled(() => folderClaimsOfWord(expansion, spelledOwn, extra));
      if (globWriteFired === fired && sameStrings(own, spelledOwn) && sameStrings(folder, spelledFolder)) localReadingSame(saved);
    } finally {
      globWriteFired = before || fired;
    }
  }
  for (const cls of own) if (!claims.includes(cls)) claims.push(cls);
  for (const cls of folder) if (!inside.includes(cls)) inside.push(cls);
}

/** Are `a` and `b` the same strings in the same order? */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, index) => each === b[index]);
}

// ===========================================================================
// Main's class beside every raise (lead ruling L61927; CLAIMS L61926)
// ===========================================================================
//
// GLOB-WRITE adds rules to main's classifier (glob write targets and their
// listings, organ-directory destinations and the bare organ directories, the
// dot-name rule, copies and landings, the zsh clobber redirects, the quoting
// and parameter readings). A rule may only ADD: wherever one fired on a line,
// the line is classified again with every GLOB-WRITE rule off (the classifier
// main has), and that answer joins the first as a name reading does
// ({@link unionNameReadings}): each class main gives rides beside, and a line
// main refuses stays refused. So no line's decision is looser than main's,
// under any policy. The second pass runs only where a rule fired.
//
// The switch is module state, like `name-fold.ts`'s reading: set only by
// {@link withMainRules}, whose `finally` restores it. The classifier is
// synchronous, so nothing runs in the other mode.

let mainRulesOnly = false;
let globWriteFired = false;

// zsh's clobber redirects `>!`, `>>!` and `>&!` (lead ruling L62319, which
// keeps L61206). Main refuses them (#700): zsh writes the word after the
// operator and bash a file named `!`. This classifier READS them at zsh's
// target, the word after the operator, where that reading is the target zsh
// writes ({@link zshClobberRefusal} names the forms that keep main's
// refusal). Where the line is read, main's refusal is the one exception the
// seam lets through: the main pass runs again reading the form as bash reads
// it, the classifier main had before #700 (`clobberAsBash`), so the file bash
// writes rides beside the file zsh writes, and every other refusal main has
// still refuses the line. `mainClobberRefused` says main's pass refused one.
let clobberAsBash = false;
let mainClobberRefused = false;
// The script being read is run by a shell other than zsh (`bash -c`, `sh -c`):
// there the word after `>!` is an argument, so the form keeps main's refusal.
let clobberShellNotZsh = false;

/**
 * The refusal main gives a zsh clobber redirect (#700), for the operator as
 * spelled (`>!`, `2>>!`, `>&!`).
 */
function zshClobberRefusal(spelled: string): { ok: false; detail: string } {
  return {
    ok: false,
    detail: `redirection ${spelled} is not read by this classifier: zsh writes the word after it and bash a file named "!"; write >| to overwrite a file, or quote the name`,
  };
}

// ===========================================================================
// Dollar-quoted words: read as the shell reads them, main's reading beside
// ===========================================================================
//
// `$'…'` (ANSI-C quoting) and `$"…"` (locale quoting) are quotes to the shell:
// `echo x > $'\x41PPROVAL.md'` writes the policy file. Main's lexer kept the
// `$` and read the quote after it, so the word was the unknown variable
// `$\x41PPROVAL.md` and the line a workspace write. The lexer now reads each
// as the shell does ({@link readDollarQuoted}): `$"…"` as a double-quoted
// string, `$'…'` decoded where bash and zsh decode it alike, and a part it
// cannot read for both shells left as an unknown, the way `$X` is.
//
// A decoded word can be LIGHTER than main's unknown one (`cp a $'b'` is a
// workspace write; main answered `policy.core` for a copy to a target it could
// not read). So wherever the lexer decoded a dollar quote, the line is
// classified again with dollar quotes kept as main kept them, and that answer
// joins the first as a name reading does ({@link unionNameReadings}): main's
// classes ride beside, and a line main refuses stays refused. The switch is
// module state, set only by {@link withDollarQuotesKept}.

let dollarQuotesKept = false;
let dollarQuoteRead = false;
/** Run `run` with dollar quotes kept as main's lexer kept them, and restore the mode afterwards. */
function withDollarQuotesKept<T>(run: () => T): T {
  const saved = dollarQuotesKept;
  dollarQuotesKept = true;
  try {
    return run();
  } finally {
    dollarQuotesKept = saved;
  }
}

/** {@link classifyCommand} with dollar quotes kept as main's lexer kept them: the answer that rides beside. */
export function classifyCommandWithDollarQuotesKept(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  context: ClassifierContext = {},
): CommandClassification {
  return withDollarQuotesKept(() => classifyCommand(command, protectedPaths, context));
}

/**
 * `run`'s answer with dollar quotes read as the shell reads them, and, where
 * the lexer read one during that run, its answer with them kept as main kept
 * them: `[decoded]` or `[decoded, asMain]`. Callers join the answers as they
 * join the name readings. Inside the kept mode this is `[run()]`.
 */
export function eachDollarQuoteReading<T>(run: () => T): [T, ...T[]] {
  // Inside an outer reading (the hook's whole chain), the outer one runs the
  // kept pass over everything this run does, and joins it: the decoded
  // answer alone here, the lexer's record of a decoded quote left for it.
  if (dollarQuotesKept || zshNulReading || dollarQuoteReadingOpen) return [run()];
  const outer = dollarQuoteRead;
  const outerNul = zshNulSeen;
  dollarQuoteRead = false;
  zshNulSeen = false;
  dollarQuoteReadingOpen = true;
  let read = false;
  let nul = false;
  try {
    const decoded = run();
    read = dollarQuoteRead;
    nul = zshNulSeen;
    const answers: [T, ...T[]] = [decoded];
    if (read) answers.push(withDollarQuotesKept(run));
    // A dollar quote held a NUL: zsh's reading, each such word ending there.
    if (nul) answers.push(withZshNulReading(run));
    return answers;
  } finally {
    dollarQuoteReadingOpen = false;
    dollarQuoteRead = outer || read;
    zshNulSeen = outerNul || nul;
  }
}

/** The lexer met a dollar quote zsh may read a NUL in ({@link eachDollarQuoteReading}). */
let zshNulSeen = false;
/** The zsh reading is on: a word ends at a dollar quote's NUL. */
let zshNulReading = false;

/** Run `run` with each word ending where zsh may read a NUL in a dollar quote. */
function withZshNulReading<T>(run: () => T): T {
  const saved = zshNulReading;
  zshNulReading = true;
  try {
    return run();
  } finally {
    zshNulReading = saved;
  }
}

/** An {@link eachDollarQuoteReading} is running: an inner one reads the decoded pass alone. */
let dollarQuoteReadingOpen = false;

/** A GLOB-WRITE rule changed this line's answer: the main pass must run. */
function markGlobWriteFired(): void {
  if (!mainRulesOnly) globWriteFired = true;
}

/** {@link classifyCommand} with every GLOB-WRITE rule off: main's answer, the one the seam joins. */
export function classifyCommandWithMainRules(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  context: ClassifierContext = {},
): CommandClassification {
  return withMainRules(() => classifyCommand(command, protectedPaths, context));
}

/** Run `run` reading zsh's clobber redirects as bash does (main before #700), and restore the mode afterwards. */
function withClobberAsBash<T>(run: () => T): T {
  const saved = clobberAsBash;
  clobberAsBash = true;
  try {
    return run();
  } finally {
    clobberAsBash = saved;
  }
}

/** Run `run` with every GLOB-WRITE rule off (main's classifier), and restore the mode afterwards. */
function withMainRules<T>(run: () => T): T {
  const saved = mainRulesOnly;
  mainRulesOnly = true;
  try {
    return run();
  } finally {
    mainRulesOnly = saved;
  }
}

/**
 * Does the organ-directory rule ({@link bareOrganDirectory}) and its contents
 * rule ({@link folderContentClaims}) apply to the segment being classified?
 * FAIL CLOSED (lead ruling L62013, S2; security review of e9956c84): every
 * command naming the bare organ folder keeps the folder's class, a redirect
 * onto it included, except the short release list in {@link releasedFromOrganRule}:
 * commands that cannot remove, replace, move or change access to the entry.
 * Set per segment by {@link classifySegment}.
 */
let organVerbs = true;

/**
 * Lead ruling L62013 (S2): `mkdir` and `touch` keep main's class, so creating
 * a folder (or touching one) asks nothing new. Nothing else is released
 * (security reviews of e9956c84 and 8fe15089: a read such as `tar -c` was
 * released and could be made to delete by an option from the environment).
 *
 * Released only in the PLAIN form, each condition failing closed:
 * - the command word is the bare name `mkdir` or `touch`, first in the
 *   segment: no assignment before it (`PATH=/tmp mkdir`), no wrapper
 *   (`command`, `nice`, a sandbox), no path (`./mkdir`, `/bin/mkdir`);
 * - every word is exactly its text: no parameter, substitution, glob, brace,
 *   tilde or zsh pattern the shell may still expand into an option or another
 *   operand (`mkdir $X .claude`, `touch .cl*`, `mkdir -p {.claude,x}`);
 * - every option is one listed here, spelled in full (getopt_long would take
 *   a unique prefix; this list resolves none, so an abbreviation is held), and
 *   a valued option's value is consumed as its value, never as an operand.
 * `mkdir -m`/`--mode` is held: it leaves an existing folder's mode alone
 * (checked on macOS; GNU's manual says it sets the mode of created
 * directories), but it creates a missing one with that mode
 * (`mkdir -m 000 .claude` makes a locked folder).
 * A line that defines a function or alias, or sets `PATH`, is refused by main
 * already, and a refusal in main's pass refuses the line.
 */
function releasedFromOrganRule(segment: LexSegment): boolean {
  // The segment's FIRST word, compared whole: an assignment, a wrapper or a
  // path before or in it (`PATH=/tmp mkdir`, `nice touch`, `./mkdir`) is not
  // the bare name.
  const words = segment.words;
  const bin = words[0];
  if (bin === undefined) return false;
  // Every word exactly its text: no parameter (`splits`), substitution, glob or
  // brace (`expands`), leading tilde (`exact`), or zsh `#`, `^`, `~` where the
  // line may set options (`setopt extendedglob; touch .claude~x`). Each flag
  // is read; none is assumed to imply another.
  for (const word of words) {
    if (!word.exact || word.splits || word.expands || word.zshGlob !== false || word.substitutions.length > 0) return false;
  }
  const args = words.slice(1).map((word) => word.text);
  switch (bin.text) {
    case "mkdir":
      return onlyKnownOptions(args, { flags: "pv", valued: "", long: ["parents", "verbose"], longValued: [] });
    case "touch":
      return onlyKnownOptions(args, { flags: "acfhm", valued: "tdrA", long: ["no-create", "no-dereference"], longValued: ["date", "reference", "time"] });
    default:
      return false;
  }
}

interface KnownOptions {
  /** Short letters that take no value. */
  flags: string;
  /** Short letters that take a value (attached or the next word). */
  valued: string;
  /** Long options that take no value, in full. */
  long: readonly string[];
  /** Long options that take a value (`--name=v` or `--name v`), in full. */
  longValued: readonly string[];
}

/**
 * Is every option before `--` one of `known`, each long one spelled in full,
 * and does every valued option have its value? A value is consumed as the
 * value (`touch -r ref .claude`: `ref` is the reference, `.claude` the
 * operand); a valued option with nothing after it is not released.
 */
function onlyKnownOptions(args: readonly string[], known: KnownOptions): boolean {
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") return true;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (known.long.includes(name) && eq === -1) continue;
      if (known.longValued.includes(name)) {
        if (eq === -1) {
          if (at + 1 >= args.length) return false;
          at += 1;
        }
        continue;
      }
      return false;
    }
    if (!arg.startsWith("-") || arg === "-") continue;
    for (let index = 1; index < arg.length; index += 1) {
      const letter = arg[index] as string;
      if (known.flags.includes(letter)) continue;
      if (known.valued.includes(letter)) {
        if (index === arg.length - 1) {
          if (at + 1 >= args.length) return false;
          at += 1;
        }
        break;
      }
      return false;
    }
  }
  return true;
}

/**
 * Is `segments[index]` the organ directory ITSELF: the last segment, or one
 * whose tail comes back to it (`.claude/x/..`)? A tail that leaves it first
 * (`.claude/..`) names its parent, which this rule does not judge.
 */
function bareOrganDirectory(segments: readonly string[], index: number): boolean {
  if (mainRulesOnly || !organVerbs) return false;
  const bare = tailReturnsTo(segments, index);
  if (bare) markGlobWriteFired();
  return bare;
}

/** Does the tail after `segments[index]` come back to it (`x/..`, `.`), never leaving it first? */
function tailReturnsTo(segments: readonly string[], index: number): boolean {
  let depth = 0;
  for (const segment of segments.slice(index + 1)) {
    if (segment === "..") depth -= 1;
    else if (segment !== "." && segment.length > 0) depth += 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Paths under each organ folder whose built-in class may differ from the
 * folder's own (lead ruling L62013, S1): the folder's contents go with it.
 */
const FOLDER_CONTENTS: Readonly<Record<string, readonly string[]>> = {
  ".approval": ["log/x", "env"],
  ".claude": ["settings.json", "hooks/x"],
  ".cursor": ["hooks.json", "hooks/x", "agents/x"],
  ".grok": ["hooks.json", "hooks/x"],
  ".muse": ["hooks.json", "settings.json"],
  ".codex": ["config.toml", "hooks.json", "hooks/x"],
  ".github": ["workflows/x.yml"],
  ".hermes": [
    "config.yaml", "agent-hooks/x", "shell-hooks-allowlist.json", ".env", "auth.json", "approval/x", "scripts/x", "plugins/x",
    "hermes-agent/x", ".op.env",
  ],
};

/**
 * Lead ruling L62013 (S1): a command that removes, moves or changes access to
 * an organ folder ITSELF takes the class of every guarded path inside it, the
 * policy's routed entries included (`rm -rf .github` is `policy.edit.ci`
 * where `.github/workflows/` is routed there). The pure classifier has the
 * policy's entries but not their autonomy, so it cannot rank them: each class
 * is a claim of equal standing ({@link takeAmongEqual}), and the gate judges
 * every one, so the strictest decides under the policy in force. Each path
 * inside is classified as a file under the folder would be: a built-in
 * representative per organ ({@link FOLDER_CONTENTS}) and one per policy entry
 * that names a path under the folder.
 */
function folderClaimsOfWord(candidate: string, own: readonly string[], extra: readonly ProtectedPathEntry[]): readonly string[] {
  if (own.length === 0 || !organVerbs || mainRulesOnly) return [];
  const claims = folderContentClaims(candidate, own, extra);
  if (claims.length <= own.length) return [];
  markGlobWriteFired();
  // The folded reading takes each in turn after the word's own claims
  // ({@link protectedPathClass}); as spelled the word's own claims answer, as
  // before names folded.
  return foldedOnly(() => claims.slice(own.length));
}

/** `own`, then each distinct class of a path inside the organ folder `candidate` names bare (S1). */
function folderContentClaims(candidate: string, own: readonly string[], extra: readonly ProtectedPathEntry[]): string[] {
  const segments = pathSegments(collapseBracedVariables(candidate)).map(foldNameExact);
  let at = -1;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (Object.hasOwn(FOLDER_CONTENTS, segments[index] as string) && tailReturnsTo(segments, index)) {
      at = index;
      break;
    }
  }
  if (at === -1) return [...own];
  const name = segments[at] as string;
  const prefix = (candidate.startsWith("/") ? "/" : "") + segments.slice(0, at + 1).join("/");
  const inside = (FOLDER_CONTENTS[name] ?? []).map((tail) => `${prefix}/${tail}`);
  for (const raw of extra) {
    const entry = parseProtectedEntry(raw);
    if (entry === null) continue;
    const wanted = entry.segments.map(foldNameExact);
    for (let position = 0; position < wanted.length - 1; position += 1) {
      if (wanted[position] !== name || position > at) continue;
      if (!wanted.slice(0, position).every((segment, offset) => segment === segments[at - position + offset])) continue;
      inside.push(`${prefix}/${wanted.slice(position + 1).join("/")}${entry.directory ? "/x" : ""}`);
    }
  }
  const claims = [...own];
  for (const path of inside) {
    for (const cls of protectedClaimsOfWord(path, extra)) if (!claims.includes(cls)) claims.push(cls);
  }
  return claims;
}

/**
 * {@link protectedPathClass} in each name reading: the folded answer, then the
 * as-spelled one when the two readings can differ (`name-fold.ts`). For a
 * caller that GRANTS something on the answer, which must hold in every reading.
 */
export function protectedPathClassReadings(
  candidate: string,
  extra: readonly ProtectedPathEntry[] = [],
): (string | null)[] {
  return eachNameReading(() => protectedPathClass(candidate, extra));
}

/**
 * Every class this path takes in either name reading, the folded one first,
 * without repeats: the protected classes a gate judges together, so that the
 * strictest decision answers under any policy. Empty when neither reading
 * protects it.
 */
export function protectedPathClasses(
  candidate: string,
  extra: readonly ProtectedPathEntry[] = [],
): string[] {
  return distinctClasses(protectedPathClassReadings(candidate, extra));
}

/** The non-null entries of `readings`, in order, without repeats. */
function distinctClasses(readings: readonly (string | null)[]): string[] {
  const out: string[] = [];
  for (const cls of readings) if (cls !== null && !out.includes(cls)) out.push(cls);
  return out;
}

/**
 * The classes one word claims, brace expansion already made: one class, or
 * none, except where routed entries tie (tier 3), which claim one each in the
 * folded reading.
 */
function protectedClaimsOfWord(candidate: string, extra: readonly ProtectedPathEntry[]): readonly string[] {
  const cls = protectedClassOfWord(candidate, extra);
  return cls === null ? [] : typeof cls === "string" ? [cls] : cls;
}

/** {@link protectedClaimsOfWord}'s answer: no class, one class, or tier 3's equal claims. */
function protectedClassOfWord(candidate: string, extra: readonly ProtectedPathEntry[]): string | readonly string[] | null {
  // Every guarded name below is compared with the candidate's FOLDED segments
  // ({@link foldFileName}), on every platform: APFS opens `Approval.MD`,
  // `.Claude/Settings.json` and `.APPROVAL/env` as the guarded files, and a
  // name compared by its exact case let those through as ordinary writes.
  // `spelled` keeps the segments as written for the one row that reads a
  // variable by its exact name (`$HERMES_HOME`).
  const spelled = pathSegments(collapseBracedVariables(candidate));
  const segments = spelled.map(foldNameExact);
  // Every tail's Hermes answers, built once, on first use (linear; see {@link hermesTails}).
  let built: HermesTails | null = null;
  const tails = (): HermesTails => (built ??= hermesTails(segments));

  // 1. The log directory, before anything else that would call it a policy file.
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index] === ".approval" && segments[index + 1] === "log") return "log.mutate";
  }

  // 2. The gate's own organs.
  const last = segments[segments.length - 1];
  if (last !== undefined && nameListIncludes(CORE_FILENAMES, last)) return "policy.core";
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    // The rest of the approval home: payload store, vault, keys, environment
    // map, queue. The bare `.approval` directory itself lands here too.
    if (segment === ".approval") return "policy.core";
    // The harness's own settings, which is where a hook is installed or removed.
    // A `.claude-<suffix>` folder (one or more characters after the dash) is a
    // config folder too: every account run with `CLAUDE_CONFIG_DIR=~/.claude-<name>`
    // reads its settings there (lead, CLAIMS L62289, S2). That rule is in the
    // FOLDED reading only: as spelled the word keeps the class main gave it, so
    // both are reported and no policy can find the new answer lighter (the
    // seat's ruling on the differential of d76ebd0d), and such a path is no
    // gate organ (a grant must hold in both readings).
    // The bare organ directory itself lands here too, as bare `.approval`,
    // `.codex` and `.hermes` do (review-b A686-FOLD3 M1, lead ruling L61587):
    // `rm -rf .claude`, `mv .claude x` and `chmod -R 000 .claude` remove or
    // disable the hook's registration in one command. A tail with `..` in it
    // may resolve to the directory, as `.codex`'s does. That rule is
    // `.claude`'s only: a bare `.claude-<suffix>` is not an organ directory.
    if (segment === ".claude" || (segment !== undefined && segment.startsWith(".claude-") && segment.length > ".claude-".length)) {
      const next = segments[index + 1];
      if (next !== undefined && next.startsWith("settings") && (segment === ".claude" || inFoldedReadingOnly())) return "policy.core";
      if (segment === ".claude" && bareOrganDirectory(segments, index)) return "policy.core";
    }
    // Cursor's equivalent surface: the hook install file, hook scripts, and
    // custom-agent prompts. An agent that could write those could write itself
    // out of the gate (APRV-133), which is the `policy.core` property and not
    // the prose one.
    if (segment === ".cursor") {
      const next = segments[index + 1];
      if (next === "hooks.json" || next === "hooks" || next === "agents" || bareOrganDirectory(segments, index)) return "policy.core";
    }
    // Grok Build's equivalent: `.grok/hooks/*.json` is where its PreToolUse
    // entries are installed, and the scripts beside them are what those
    // entries run. Same property as `.cursor/hooks.json` above and for the
    // same reason (APRV-243): an agent that could write those could write
    // itself out of the gate. Grok also READS `.claude/settings.json` and
    // `.cursor/hooks.json` for compatibility, and both are already here.
    if (segment === ".grok") {
      const next = segments[index + 1];
      if (next === "hooks.json" || next === "hooks" || bareOrganDirectory(segments, index)) return "policy.core";
    }
    // Muse Code's equivalent, OBSERVED rather than guessed (APRV-350): the live
    // probe on muse-bin-1.3.0-R3233.1 established that the installed build reads
    // `.muse/hooks.json` in the project, and that it rejects a malformed one
    // loudly at startup. `settings` is listed beside it because Meta documents
    // user-level hooks inside a `settings.json` `hooks` block, so a
    // project-level copy would be the same organ under a second name; it never
    // fired in the probe, and an entry for a file Muse does not read is INERT,
    // while a missing entry for one it does read would be the hole.
    //
    // `worktrees` is deliberately NOT here. Muse keeps its own worktree state
    // under `.muse/worktrees/`, which is ordinary workspace content: making it
    // `policy.core` would price routine session bookkeeping at a human's
    // attention, which is the failure mode §11 asks to avoid.
    if (segment === ".muse") {
      const next = segments[index + 1];
      if (next === "hooks.json" || next === "hooks" || next?.startsWith("settings") || bareOrganDirectory(segments, index)) {
        return "policy.core";
      }
    }
    // Hermes Agent's equivalent (APRV-398), and the one whose organ lives in
    // the USER HOME by design rather than in the repository. Hermes reads its
    // configuration from `$HERMES_HOME` (default `~/.hermes`) and documents no
    // project-local directory, so the paths below are the ones a real install
    // carries: `config.yaml`, which is where the `hooks:` entries are written;
    // `agent-hooks/`, which holds the scripts those entries run; and
    // `shell-hooks-allowlist.json`, which records the operator's one-time TTY
    // consent to a hook command and would let an agent pre-consent itself to a
    // command of its own. Same property as `.cursor/hooks.json`: an agent that
    // could write any of these could write itself out of the gate.
    //
    // NO NEW PATH GRAMMAR IS NEEDED FOR THE HOME CASE, and that is worth
    // stating because it is the one thing about this entry that differs from
    // the four above it. This loop walks EVERY segment of the candidate, so
    // `.hermes/config.yaml`, `/Users/x/.hermes/config.yaml` and
    // `~/.hermes/config.yaml` all match at whichever position `.hermes` sits
    // in; the existing matchers were already position-agnostic and nothing was
    // extended for this. What a home path does change is the CLASS a mere READ
    // of one takes: `cat ~/.hermes/config.yaml` is a read of a path outside the
    // gate root, so the read jail answers it as `read.file.out_of_scope`
    // (human-only in this repository's policy) before this tier is consulted,
    // while a WRITE to it is `policy.core` here. Both refuse under an agent;
    // they refuse for different reasons, and `docs/hermes-hook.md` says so.
    //
    // The bare `.hermes` directory itself lands here, exactly as bare
    // `.approval` and bare `.codex` do: `rm -rf ~/.hermes` removes the gate's
    // own installation. Anything else under it is deliberately NOT listed —
    // session state and transcripts are ordinary bookkeeping, and pricing those
    // at a human's attention is the failure mode §11 asks to avoid, the same
    // reasoning that keeps `.muse/worktrees/` out of the entry above.
    //
    // APRV-445 adds three rows from the Agent Village DATA-234 survey of Hermes
    // v2026.9.24. `shell-hooks-allowlist.json.lock` is the allowlist's flock
    // sidecar: an agent that makes it unwritable makes the gateway's consent
    // write raise at start, so it is the allowlist's organ as much as the file
    // is (matched by prefix, so the sidecar and the file are one row).
    // `approval/` is where a hosted install keeps the hook's own configuration
    // beside the harness. And `scripts/` is `cron.manage`, not an organ: Hermes
    // runs a scheduled job's script from `$HERMES_HOME/scripts/` with no
    // `pre_tool_call` at all, so WRITING one is scheduling code that will run
    // ungated later, which is the same act as `cronjob_manage create` and is
    // priced by the same policy line.
    //
    // `.env` (and `.env.*`) and `auth.json` are organs too, for WRITES (APRV-445
    // refutation, B2). `isCredentialPath` makes a READ of them
    // `account.credential`, but that tier is consulted for reads only, so before
    // this a `write_file`, a `patch`, a `>>`, a `sed -i` or a `tee -a` onto
    // `$HERMES_HOME/.env` classified as an ordinary `files.write.workspace` and
    // ran unattended: and Hermes loads that file with `override=True` into every
    // process it starts, which makes it the switch for the gate itself
    // (`HERMES_ACCEPT_HOOKS`) as well as a secret store. Reads stay
    // `account.credential`.
    //
    // APRV-511 adds the home's three other organs, from the custody refutation
    // (M1) and Hermes v2026.9.24's own loaders. `hermes-agent/` is the runtime's
    // source install on an Agent Village box: its `.env` is the PROJECT_ROOT
    // `.env` that `load_hermes_dotenv` loads into the gateway after the home's
    // (setting any name the home's left absent), its `plugins/` is the bundled
    // plugin directory, and the rest is the code the gateway runs. `plugins/` is
    // where user plugins load from, the gate's own `av-approval` among them, so
    // an edit there is an edit of the gate. `.op.env` is loaded the same way as
    // the project `.env` (`override=False`). A WRITE to any of them is
    // `policy.core`; a READ of `.op.env` or `hermes-agent/.env` is
    // `account.credential` (`isCredentialPath`), and a read of the rest of the
    // runtime's source stays what it was.
    // APRV-511: the home is matched by the `.hermes` segment in any case, by an
    // unexpanded `$HERMES_HOME`/`${HERMES_HOME}` (which IS the home), and by any
    // other unexpanded variable (which MAY be the home, so only its organ rows
    // apply); the tail is judged as spelled and with its `..` resolved. See
    // {@link hermesHomeKind} and {@link hermesOrganClass}.
    // The home's kind is read from the segment as spelled: a folded
    // `$HERMES_HOME` would read as some other variable, a "maybe" home.
    const spelledSegment = spelled[index];
    const home = spelledSegment === undefined ? null : hermesHomeKind(spelledSegment);
    if (home !== null) {
      const cls = tails().organClass(index + 1);
      if (home === "home" && cls !== null) return cls;
      if (home === "maybe" && tails().maybeOrgan(index + 1)) return "policy.core";
    }
    // Codex installs its hook through these configuration and script paths.
    if (segment === ".codex") {
      const next = segments[index + 1];
      if (
        next === undefined ||
        next === "config.toml" ||
        next === "hooks.json" ||
        next === "hooks" ||
        tails().dotdotFrom(index + 1)
      ) return "policy.core";
    }
  }

  // The prose and configuration about the gate (tier 4's test, also asked by
  // tier 3).
  const builtinEdit = (): boolean => {
    if (last !== undefined && nameListIncludes(PROTECTED_FILENAMES, last)) return true;
    for (let index = 0; index < segments.length; index += 1) {
      // CI configuration, and the bare `.github` directory that holds it
      // (review-b A686-FOLD3 M1, lead ruling L61587).
      if (segments[index] === ".github" && (segments[index + 1] === "workflows" || bareOrganDirectory(segments, index))) return true;
    }
    return false;
  };

  // 3. The policy's own routed entries (APRV-266), above the built-in
  //    `policy.edit` set so a routing can re-label one of those paths, and
  //    below tiers 1 and 2 so it can never reach the log or the gate's organs.
  //    Most segments win. Routes of the same depth that all match are EQUAL
  //    claims: as spelled the first declared answers, as it always did, and
  //    folded each answers in turn ({@link takeAmongEqual}), so the gate
  //    judges every one and the strictest decides (#688 review S2).
  let depth = 0;
  const routes: { path: string; routed: string }[] = [];
  for (const raw of extra) {
    const entry = parseProtectedEntry(raw);
    if (entry === null || entry.routed === null || typeof raw === "string") continue;
    if (!matchesEntry(segments, entry)) continue;
    if (entry.segments.length > depth) {
      depth = entry.segments.length;
      routes.length = 0;
    }
    if (entry.segments.length === depth) routes.push({ path: raw.path, routed: entry.routed });
  }
  if (routes.length > 0) {
    const claims: string[] = [];
    // A route may re-label a built-in `policy.edit` path because the load
    // floor (`checkProtectedRouteFloor`) has judged it no weaker. The floor
    // reads the entry as spelled, so an entry that names a built-in path only
    // when folded (`.GitHub/workflows/`) was never judged: beside such a
    // route the built-in class is a claim too, and comes first (#688 review
    // S1). As spelled no entry is one, so that reading answers as before.
    if (routes.some((route) => namesBuiltinOnlyFolded(route.path)) && builtinEdit()) claims.push("policy.edit");
    for (const route of routes) if (!claims.includes(route.routed)) claims.push(route.routed);
    return equalClaims(claims);
  }

  // 4. The prose and configuration about the gate.
  if (builtinEdit()) return "policy.edit";

  // 5. The policy's own bare-string entries, which mean `policy.edit` (APRV-107).
  for (const raw of extra) {
    const entry = parseProtectedEntry(raw);
    if (entry !== null && entry.routed === null && matchesEntry(segments, entry)) {
      return "policy.edit";
    }
  }
  return null;
}

/**
 * Does a routed entry's path name a built-in guarded path in the folded
 * reading and not as spelled (`.GitHub/workflows/`, `Claude.md`)? The load
 * floor reads entries as spelled, so it never judged such a route. Always
 * false in the as-spelled reading.
 */
function namesBuiltinOnlyFolded(path: string): boolean {
  if (builtinProtectedPathClass(path) === null) return false;
  return withNamesAsSpelled(() => builtinProtectedPathClass(path)) === null;
}

/**
 * The class a path takes from the BUILT-IN set alone, ignoring every policy
 * entry (APRV-266).
 *
 * The load-time routing floor needs this and nothing else: "is the path this
 * entry routes one the runtime protects on its own?" decides whether the floor
 * applies to it, and asking {@link protectedPathClass} with the policy's own
 * entries in hand would answer with the routing under test.
 */
export function builtinProtectedPathClass(candidate: string): ProtectedPathClass | null {
  return protectedPathClass(candidate) as ProtectedPathClass | null;
}

/**
 * {@link builtinProtectedPathClass} in each name reading, folded first (see
 * {@link protectedPathClassReadings}).
 */
export function builtinProtectedPathClassReadings(candidate: string): (ProtectedPathClass | null)[] {
  return eachNameReading(() => builtinProtectedPathClass(candidate));
}

/**
 * Does this path name something only a human may write?
 *
 * The boolean face of {@link protectedPathClass}, kept because two callers
 * (`core/wysiwys.ts`'s protected-path view and the hook's file-tool gate) ask
 * whether a path is protected at all before they ask which surface it is.
 * True when either name reading protects it (a guard: either reading adds).
 */
export function isProtectedPath(
  candidate: string,
  extra: readonly ProtectedPathEntry[] = [],
): boolean {
  return protectedPathClasses(candidate, extra).length > 0;
}

/**
 * One path, in the spelling an organ attestation records (APRV-272).
 *
 * Segment-wise: separators collapse, `./` noise disappears, a trailing slash
 * goes, and the result is joined with `/` whatever the caller's platform uses.
 * Two spellings of one file therefore attest and match as one file, which is
 * the property the guard needs, since git reports `.claude/settings.json` and a
 * human at a terminal may type `./.claude/settings.json`.
 *
 * Pure and disk-free, like everything else in this file: it never resolves,
 * never follows a link, and never asks whether the path exists.
 */
export function normalizePathSpelling(candidate: string): string {
  return pathSegments(candidate).join("/");
}

/**
 * Is this path one of the gate's ORGANS — a `policy.core` surface a human can
 * attest by content (APRV-272)?
 *
 * The organs are the harness files that install the hook: `.claude/settings*`
 * and Cursor's `hooks.json`, `hooks/` and `agents/`. They are `policy.core`
 * because an agent that could write them could write itself out of the gate,
 * and `policy.core` is human-only, so the gate mints no record for them at all
 * — which is exactly why the protected-path guard could never pass a hand-made
 * edit to one, and why {@link normalizePathSpelling}-keyed attestation is the
 * evidence for them.
 *
 * Two `policy.core` surfaces are deliberately NOT organs, and both keep their
 * own rules:
 *
 * - The policy file, which has had content attestation since APRV-15 and whose
 *   attestation the gate reads on every operation. An organ record must never
 *   be able to stand in for it.
 * - Everything under the approval home (`.approval/`): the payload store, the
 *   vault, the keys, the environment map, the queue. Those are the human's own
 *   ceremony surface, and the log directory under them is `log.mutate`, which
 *   is stricter still.
 *
 * The question is asked of the BUILT-IN set alone. A policy may not route any
 * path to `policy.core` (§11.1 invariant 9 and the `policy.edit.*` namespace
 * close that), so consulting the policy's entries here could only ever widen
 * the set of files a human may attest by a routing the classifier already
 * refuses to honor.
 *
 * A GRANT (an organ is attestable by content, which a protected path is not),
 * so it must hold in both name readings: `.Approval/x` is not an organ because
 * folded it is the approval home, and `approval.md` because folded it is the
 * policy file.
 */
export function isGateOrganPath(candidate: string): boolean {
  return eachNameReading(() => isGateOrganPathAsRead(candidate)).every((organ) => organ);
}

/** {@link isGateOrganPath} in the current name reading. */
function isGateOrganPathAsRead(candidate: string): boolean {
  if (builtinProtectedPathClass(candidate) !== "policy.core") return false;
  // Folded, as the class above is: `approval.md` and `.APPROVAL/x` are
  // `policy.core` now, and an exact exclusion would let an organ record stand
  // in for the policy file or the approval home.
  const segments = pathSegments(candidate).map(foldNameExact);
  const last = segments[segments.length - 1];
  if (last !== undefined && nameListIncludes(CORE_FILENAMES, last)) return false;
  return !segments.includes(".approval");
}

// ===========================================================================
// Credential material (account.credential, APRV-194)
// ===========================================================================

/**
 * The class a credential touch takes.
 *
 * SPEC.md §7 has declared `account.credential` since v0.1 and no rule emitted
 * it, so a policy line on the class was inert: `security find-generic-password`
 * fell to `unclassified` (a deny, but undiagnostic) and `cat .approval/vault.enc`
 * fell to `read.shell`, which this repository's own policy makes AUTONOMOUS.
 * The vault is sealed, so that was not an exploit; it was the Never list
 * believing something the classifier did not enforce.
 */
const CREDENTIAL_CLASS = "account.credential";

/**
 * Files under the approval home that hold credential material.
 *
 * Named by their position under `.approval/`, so this is the same pure segment
 * matching every other rule in this file uses: `vault*` (the sealed store and
 * anything beside it), `keys/` (the subtree), and `env` (plus `env.local` and
 * kin), which is the environment map holding the Telegram token, the vault
 * passphrase and the sampling secret.
 *
 * True when either name reading names credential material (a guard: either
 * reading adds the class; see `name-fold.ts`). Inside the classifier, which
 * reports both readings itself, {@link isCredentialPathAsRead} asks the
 * current one only.
 */
export function isCredentialPath(candidate: string): boolean {
  // The credential rows alone: the hook judges paths it resolved itself
  // (a cwd joined, a home expanded), and those are not a word the line
  // spelled; the spliced reading ({@link splicedCredential}) is the
  // classifier's own, over the words it lexed.
  return eachNameReading(() => isCredentialPathPlain(candidate)).some((credential) => credential);
}

/**
 * {@link isCredentialPath} in the current name reading: the credential rows
 * ({@link isCredentialPathPlain}), and a word with an unread part spliced
 * into literal text that could be a credential file ({@link splicedCredential}).
 */
function isCredentialPathAsRead(candidate: string, facts?: WordFacts): boolean {
  return isCredentialPathPlain(candidate) || splicedCredential(candidate, facts?.literalAt);
}

/** The credential rows over `candidate`'s brace expansions, as written. */
function isCredentialPathPlain(candidate: string): boolean {
  if (candidate.length === 0) return false;
  // APRV-511 refuter M2: any brace expansion that names a credential is one.
  const expansions = braceCandidates(candidate);
  if (expansions === null) return true;
  return expansions.some((expansion) => isCredentialWord(expansion));
}

/**
 * {@link isCredentialPath} for one word that brace expansion has already made.
 *
 * Merge of APRV-511 and APRV-522: the word is judged as written and with its
 * braced variables collapsed (APRV-511), and each of those on every splitting,
 * as written and with `..` resolved, case folded and not (APRV-522). True when
 * any reading names credential material, so neither side's rule is narrowed.
 */
function isCredentialWord(word: string): boolean {
  const collapsed = collapseBracedVariables(word);
  const candidates = collapsed === word ? [word] : [word, collapsed];
  return candidates.some((candidate) => credentialWordReadings(candidate));
}

function credentialWordReadings(candidate: string): boolean {
  // APRV-522 (M3). Judged on two spellings of the same path, and true when
  // either one names credential material:
  //
  // - the segments as written, case folded, which is how the rows always read
  //   (a `..` before the approval home keeps its `.approval` run);
  // - the same segments with `..` resolved lexically, so a `..` out of a
  //   sibling directory inside the approval home lands on the file it names.
  //   Pure text cannot say what a symlinked parent does to
  //   a `..`; the hook's disk pass judges the physical landing as well.
  //
  // Case is folded on every platform. macOS and Windows volumes are case
  // insensitive by default, so an upper-case spelling opens the environment map
  // there; on a case-sensitive volume the fold names a different file as a
  // credential, which costs an approval prompt and never an exposure. The fold
  // is {@link foldFileName}'s full one: APFS opens `.approval/<U+017F>ault.enc`
  // as the vault, which `toLowerCase()` alone did not fold.
  //
  // APRV-522 fix round 2 (path-parser differential): a backslash separates
  // segments only on Windows. On macOS and Linux it is a character of a name,
  // so a profile directory whose name holds one is ONE segment to the kernel
  // and two to the split above, which moves the profile row's offset. When the
  // path holds a backslash, the `/`-only reading is judged as well.
  const splittings = [pathSegments(candidate)];
  if (candidate.includes("\\")) {
    splittings.push(candidate.split(/\/+/u).filter((segment) => segment.length > 0 && segment !== "."));
  }
  return splittings.some((segments) => credentialSegmentsAsWrittenOrResolved(segments));
}

/**
 * The credential rows over one splitting, as written and with `..` resolved,
 * case folded (APRV-522) and as spelled (APRV-511's rows read an unexpanded
 * `$HERMES_HOME` by its exact spelling, which the fold would turn into a
 * "maybe" home).
 */
function credentialSegmentsAsWrittenOrResolved(segments: readonly string[]): boolean {
  const folded = segments.map(foldNameLower);
  const spellings = folded.every((segment, index) => segment === segments[index]) ? [folded] : [folded, [...segments]];
  for (const written of spellings) {
    if (credentialSegments(written)) return true;
    if (!written.includes("..")) continue;
    const resolved: string[] = [];
    for (const segment of written) {
      if (segment === ".." && resolved.length > 0 && resolved[resolved.length - 1] !== "..") resolved.pop();
      else resolved.push(segment);
    }
    if (credentialSegments(resolved)) return true;
  }
  return false;
}

/** The credential rows over already-split segments. */
function credentialSegments(segments: readonly string[]): boolean {
  // Every tail's Hermes answers, built once, on first use (linear; see {@link hermesTails}).
  let built: HermesTails | null = null;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    // APRV-398. Hermes Agent's own home holds two files of credential material
    // beside its configuration: `.env`, which is where its secrets go, and
    // `auth.json`, which holds an OAuth grant. `$HERMES_HOME/config.yaml` and
    // the hook paths beside it are `policy.core` (see `protectedPathClass`);
    // these two are a different class for the reason `.approval/env` is, which
    // is that what leaves the machine is the secret rather than the rule.
    //
    // Added by the task that taught this runtime about Hermes at all. A harness
    // whose organ this codebase now recognises, whose credential files it did
    // not, would be a Never-list item the classifier does not enforce — which is
    // exactly the hole APRV-194 was filed for, one harness along.
    // APRV-511: the same home matching as `protectedPathClass` (any case, an
    // unexpanded `$HERMES_HOME`, any other unexpanded variable, `..` resolved
    // in the tail); see {@link hermesCredentialTail}.
    const home = segment === undefined ? null : hermesHomeKind(segment);
    if (home !== null) {
      built ??= hermesTails(segments);
      if (home === "maybe" ? built.maybeCredential(index + 1) : built.credential(index + 1)) return true;
      continue;
    }
    if (segment !== ".approval") continue;
    const next = segments[index + 1];
    if (next === undefined) continue;
    if (next.startsWith("vault")) return true;
    if (next === "keys") return true;
    if (next === "env" || next.startsWith("env.")) return true;
  }
  return false;
}

/**
 * Binaries whose effect on a named path is a WRITE, and nothing else.
 *
 * The precedence between this task and APRV-198, in one list. A write to
 * `.approval/env` is `policy.core` — it is an edit of the gate's own directory,
 * and the protected-path override already says so — while a READ of the same
 * file is `account.credential`, because what leaves the machine is the secret.
 * These binaries are the write half: naming them here makes the credential rule
 * decline, and the segment falls through to the `policy.core` override below.
 *
 * `cp` is deliberately absent. It reads its source and writes its destination,
 * the classifier cannot tell which argument is which (that is the
 * direction-blindness APRV-198 preserves), and of the two readings the
 * exfiltrating one is the one worth naming: a `cp` touching credential material
 * is `account.credential` in either direction. Both classes are gated, so the
 * choice is about what the approver is told, not about whether they are asked.
 *
 * `git` left this list with APRV-522 (M2). It was here for `git add`, `git rm`
 * and `git checkout -- <path>` (still exempt, through
 * {@link GIT_PATH_WRITE_OPTIONS}), and it made the credential rule decline every
 * git verb, the readers included: diff and grep without an index, log with a
 * patch and show of a `<rev>:<path>` print the file, and classified
 * `read.shell`. git is direction-blind the way `cp` is, so
 * it is judged the way `cp` is, and its credential words stay in the protected
 * scan ({@link credentialProtectedScanKeeps}), so a writing verb keeps its
 * `policy.core` answer with the credential class carried beside it.
 *
 * `ln` left with it. A link to the environment map is a second name for the
 * secret that a later read can open, so its source is a read of
 * the material; it is kept in the protected scan for the same reason git is.
 */
const CREDENTIAL_WRITE_BINS: readonly string[] = [
  "rm",
  "mv",
  "tee",
  "truncate",
  "chmod",
  "chown",
  "touch",
  "mkdir",
  "rmdir",
  "dd",
  "install",
];

/**
 * Environment variables whose NAME says they carry a secret.
 *
 * Prefix-matched, because the classifier reads command text and never an
 * environment: it cannot know which `APPROVAL_*` holds a token, so it treats
 * the family alike and lets the allowlist below carve out the runtime's own
 * non-secret names. Erring wide costs one approval prompt.
 *
 * Exported since APRV-205: `core/child-env.ts` starves a spawned child of the
 * same family, and two copies of this list would be one list that drifts.
 *
 * `AGENTMAIL_` joins the family with the AgentMail adapter (APRV-224). An
 * AgentMail API key is a mailbox in one string, and the deployment the adapter
 * assumes hands the agent a key that cannot send while the sending key waits in
 * the vault (SPEC.md §10.4). A key of either half in a granted child's
 * environment would undo that split, so the prefix is withheld like the rest.
 * The adapter's own declared credentials are vault names (`agentmail.api_key`,
 * `agentmail.inbox_id`), so nothing under this prefix passes through by
 * declaration either.
 */
export const SECRET_ENV_PREFIXES: readonly string[] = [
  "APPROVAL_",
  "TELEGRAM_",
  "VAULT_",
  "AGENTMAIL_",
];

/**
 * The runtime's own variables under those prefixes that hold no secret: an
 * identity, a rendering switch, a path. Listed rather than pattern-matched so
 * that adding one is a deliberate act with a reviewer.
 */
export const NON_SECRET_ENV_NAMES: readonly string[] = [
  "APPROVAL_HUMAN",
  "APPROVAL_AGENT",
  "APPROVAL_ASCII",
  "APPROVAL_MD",
  "APPROVAL_HOME",
  "APPROVAL_DIR",
  /**
   * Where the per-machine bot-ownership registry lives (APRV-390).
   *
   * A DIRECTORY PATH, and the same kind of thing `APPROVAL_HOME` and
   * `APPROVAL_DIR` already are. It holds no secret and opens nothing: the file
   * it points at carries bot ids, usernames and instance directories, all of
   * which `.approval/env` carries in the open, and nothing reads it to widen a
   * permission. Passed through because a child `approval` verb must resolve the
   * SAME registry as its parent — a child that silently fell back to the
   * platform default would answer "which instance owns this bot?" from a
   * different file than the process that asked it.
   */
  "APPROVAL_STATE_DIR",
];

/**
 * Does this bare variable name name credential material?
 *
 * Exported since APRV-205 for the same reason the two lists are: the scrub that
 * builds a granted child's environment asks exactly this question, of a real
 * environment rather than of command text, and it must ask it the same way.
 */
export function isSecretEnvName(name: string): boolean {
  if (NON_SECRET_ENV_NAMES.includes(name)) return false;
  return SECRET_ENV_PREFIXES.some((prefix) => name.startsWith(prefix) && name.length > prefix.length);
}

/** `$NAME` and `${NAME}` anywhere inside a word, including inside quotes. */
const ENV_REFERENCE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/gu;

/** The first secret-named variable this word expands, or `null`. */
function secretEnvReference(word: string): string | null {
  ENV_REFERENCE.lastIndex = 0;
  let match = ENV_REFERENCE.exec(word);
  while (match !== null) {
    const name = match[1];
    if (name !== undefined && isSecretEnvName(name)) return name;
    match = ENV_REFERENCE.exec(word);
  }
  return null;
}

/** What a credential touch resolves to, in the shape `classifySegment` returns. */
interface CredentialOutcome {
  class: string;
  rule: string;
  path?: string;
}

/**
 * Is this segment a credential touch? (`null` when it is not.)
 *
 * Two shapes, and neither reads a value. A command naming a credential FILE
 * that it is not merely writing is a read of the material; a command whose text
 * expands a secret-named variable carries the secret into whatever it does with
 * it, which is why the rule fires on `curl -H "…: $APPROVAL_TG_TOKEN"` as well
 * as on `echo $APPROVAL_TG_TOKEN`. Because the classifier is pure over command
 * text it can only ever report the variable's NAME: there is no environment
 * here to read a value from, which is how SPEC.md §11.1's "raw secrets never
 * appear in the log" invariant survives a refusal message that names what it
 * refused.
 */
/**
 * Does this binary only WRITE the paths it names? ({@link CREDENTIAL_WRITE_BINS}
 * plus `sed -i`.) Then a credential path among its positionals is a write to the
 * gate's directory rather than a read of the material.
 */
function credentialWritesOnly(basename: string, args: readonly string[]): boolean {
  const mainInPlace =
    basename === "sed" &&
    (hasFlag(args, ["--in-place"]) ||
      args.some((arg) => arg.startsWith("-i") && !arg.startsWith("--")));
  const inPlaceSed = mainInPlace;
  const gitPathWrite = basename === "git" && gitWritesNamedPathsOnly(args);
  return CREDENTIAL_WRITE_BINS.includes(basename) || inPlaceSed || gitPathWrite;
}

/**
 * Does this git argv only WRITE the paths it names? (APRV-522.) `true` only
 * when the verb is read unambiguously, is one of
 * {@link GIT_PATH_WRITE_OPTIONS}, and every option before `--` is on that
 * verb's allow-list.
 *
 * The verb is found the way APRV-520's {@link gitGlobalRefusal} reads the
 * globals: zero-value globals are skipped, and ANY other flag before the verb
 * (a global that takes a value, `-C dir`, `-c k=v`, `--git-dir x`, a joined
 * `--work-tree=`, or one this table does not know) leaves the verb unknown, so
 * the argv is a READER. `classifySegment` refuses those globals anyway; this
 * does not rely on that ordering.
 *
 * The options are a closed list, never a deny-list: git accepts any unique
 * prefix of a long option (`--pat` is `--patch`), several verbs print the
 * file's hunks (`git add -p`, `git checkout -p`, `git restore --patch`), and
 * `git checkout-index --prefix=/tmp/` writes a copy elsewhere. So an option
 * not listed for the verb (an abbreviation, a short letter bundled with one
 * not listed, `-fp`, an unknown flag) makes the argv a reader, and the
 * credential rule judges what it names.
 */
/**
 * Where git's verb sits in its argv, read the way {@link gitWritesNamedPathsOnly}
 * reads it (APRV-522 fix round 2): only zero-value globals may come before it,
 * and any other flag leaves the verb unknown (`null`). The hook's credential
 * pass uses it so that, under a directory a `CDPATH` lookup may have chosen,
 * the verb word is not judged as a path: git never opens its verb.
 */
export function gitVerbIndex(args: readonly string[]): number | null {
  let at = 0;
  while (at < args.length && isFlag(args[at] as string)) {
    if (!GIT_ZERO_VALUE_GLOBALS.includes(args[at] as string)) return null;
    at += 1;
  }
  return at < args.length ? at : null;
}

function gitWritesNamedPathsOnly(args: readonly string[]): boolean {
  let at = 0;
  while (at < args.length && isFlag(args[at] as string)) {
    if (!GIT_ZERO_VALUE_GLOBALS.includes(args[at] as string)) return false;
    at += 1;
  }
  const verb = args[at];
  if (verb === undefined || !Object.hasOwn(GIT_PATH_WRITE_OPTIONS, verb)) return false;
  const allowed = GIT_PATH_WRITE_OPTIONS[verb] as GitWriteOptions;
  for (const arg of args.slice(at + 1)) {
    if (arg === "--") break;
    if (!isFlag(arg)) continue;
    if (arg.startsWith("--")) {
      if (allowed.long.includes(arg)) continue;
      if (allowed.joined.some((prefix) => arg.startsWith(prefix))) continue;
      return false;
    }
    if (!Array.from(arg.slice(1)).every((letter) => allowed.short.includes(letter))) return false;
  }
  return true;
}

interface GitWriteOptions {
  /** Short letters, each of which may appear alone or bundled. */
  short: string;
  /** Long options, matched whole (never as a prefix). */
  long: readonly string[];
  /** `--name=` spellings whose value names no file read. */
  joined: readonly string[];
}

/**
 * The git verbs whose named paths are only WRITTEN in the worktree or the
 * index (APRV-522), each with the options (git 2.50) known not to print file
 * content or copy it elsewhere. The exemption git had as a whole, narrowed to
 * the verbs and spellings it was for. Every other verb, an unknown one
 * included, reads what it names; `stash` is absent on purpose (`git stash
 * show -p` prints). `--pathspec-from-file=` is never listed: it reads a file.
 */
const GIT_PATH_WRITE_OPTIONS: Readonly<Record<string, GitWriteOptions>> = {
  add: {
    short: "fuANnv",
    long: ["--force", "--update", "--all", "--no-all", "--intent-to-add", "--dry-run", "--verbose", "--ignore-errors", "--ignore-missing", "--renormalize", "--sparse", "--ignore-removal", "--no-ignore-removal"],
    joined: ["--chmod="],
  },
  rm: {
    short: "frnq",
    long: ["--force", "--dry-run", "--cached", "--quiet", "--ignore-unmatch", "--sparse"],
    joined: [],
  },
  mv: { short: "fknv", long: ["--force", "--dry-run", "--verbose", "--sparse"], joined: [] },
  restore: {
    short: "sSWqm",
    long: ["--source", "--staged", "--worktree", "--quiet", "--ours", "--theirs", "--merge", "--ignore-unmerged", "--overlay", "--no-overlay", "--progress", "--no-progress"],
    joined: ["--source="],
  },
  checkout: {
    short: "fqmbB",
    long: ["--force", "--quiet", "--ours", "--theirs", "--merge", "--overlay", "--no-overlay", "--ignore-skip-worktree-bits", "--progress", "--no-progress"],
    joined: [],
  },
  switch: {
    short: "cCdfqm",
    long: ["--create", "--force-create", "--detach", "--force", "--discard-changes", "--quiet", "--merge", "--progress", "--no-progress"],
    joined: [],
  },
  reset: { short: "qN", long: ["--quiet", "--soft", "--mixed", "--hard", "--keep", "--merge", "--no-refresh"], joined: [] },
  clean: { short: "fdxXnq", long: ["--force", "--dry-run", "--quiet"], joined: [] },
  "update-index": {
    short: "q",
    long: ["--add", "--remove", "--force-remove", "--refresh", "--really-refresh", "--assume-unchanged", "--no-assume-unchanged", "--skip-worktree", "--no-skip-worktree"],
    joined: ["--chmod="],
  },
  "checkout-index": { short: "fuqna", long: ["--force", "--index", "--quiet", "--no-create", "--all"], joined: [] },
};

/**
 * Binaries whose credential words stay in the protected-path scan although
 * they READ them (APRV-522). `git` is direction-blind: one verb writes the
 * gate's directory and another prints the secret, from the same argv shape. Keeping its credential words in the scan means a
 * writing verb keeps `policy.core` (the stricter surface by
 * {@link outranksCredential}) with `account.credential` carried beside it, and
 * a reading verb, which the protected scan never reads, answers
 * `account.credential`.
 */
function credentialProtectedScanKeeps(basename: string): boolean {
  return basename === "git" || basename === "ln";
}

/**
 * The words of a segment the credential rule reads as paths (APRV-522), for
 * the pure classifier and the hook's disk pass alike: one judgement, so the two
 * cannot disagree about which words a reader opens.
 *
 * Empty for a binary that only WRITES what it names
 * ({@link credentialWritesOnly}). Otherwise:
 *
 * - every positional (the words that are not flags, a flag's separate value
 *   included);
 * - the value of every `--name=value` flag and of every short flag carrying
 *   its value attached (`-fFILE`), because a reader's file operand may arrive
 *   inside its own option (M6);
 * - the file half of an upload spelling, `@FILE` and `name=@FILE;type=…`, and
 *   `name=<FILE`, which curl reads the same way;
 * - for git, the path half of a `<rev>:<path>` or `:<path>` word, pathspec
 *   magic (`:(top)`, `:/`) stripped, because show and cat-file print the blob
 *   such a word names.
 *
 * Over-reading a word costs an approval prompt when it happens to spell a
 * credential path; under-reading one costs the property.
 */
export function credentialReadWords(basename: string, args: readonly string[]): string[] {
  return credentialReadEntries(basename, args).map((entry) => entry.word);
}

/** A word {@link credentialReadWords} reads, and, where it is an argument as lexed, that argument's literal `$` ({@link LexWord.literalDollars}). */
interface CredentialReadEntry {
  word: string;
  facts?: WordFacts;
}

/**
 * {@link credentialReadWords}, each word with the literal `$` of the argument
 * it IS (`literals`, by argument index); a word read out of an argument (an
 * option's value, an upload's file, a git path) carries none.
 */
function credentialReadEntries(
  basename: string,
  args: readonly string[],
  literals: readonly (WordFacts | undefined)[] = [],
): CredentialReadEntry[] {
  if (credentialWritesOnly(basename, args)) return [];
  const words: CredentialReadEntry[] = [];
  for (const [index, arg] of args.entries()) {
    if (!isFlag(arg)) {
      const facts = literals[index];
      words.push(facts === undefined ? { word: arg } : { word: arg, facts });
    } else if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      if (equals !== -1 && equals < arg.length - 1) words.push({ word: arg.slice(equals + 1) });
    } else if (arg.length > 2) {
      words.push({ word: arg.slice(2) });
      const equals = arg.indexOf("=");
      if (equals !== -1 && equals < arg.length - 1) words.push({ word: arg.slice(equals + 1) });
    }
  }
  // A snapshot: the loop appends to `words`.
  const spelled = words.map((entry) => entry.word);
  for (const word of spelled) {
    for (let at = word.search(/[@<]/u); at !== -1; ) {
      const rest = (word.slice(at + 1).split(";")[0] ?? "").trim();
      if (rest.length > 0) words.push({ word: rest });
      const next = word.slice(at + 1).search(/[@<]/u);
      at = next === -1 ? -1 : at + 1 + next;
    }
  }
  if (basename !== "git") return words;
  const out: CredentialReadEntry[] = [];
  for (const entry of words) {
    out.push(entry);
    const word = entry.word;
    for (let at = word.indexOf(":"); at !== -1; at = word.indexOf(":", at + 1)) {
      let rest = word.slice(at + 1);
      if (rest.startsWith("(")) {
        const close = rest.indexOf(")");
        rest = close === -1 ? rest.slice(1) : rest.slice(close + 1);
      }
      if (rest.length > 0) out.push({ word: rest });
    }
  }
  return out;
}

/** `literals`: each argument's literal `$` ({@link LexWord.literalDollars}), by index; absent, none. */
function credentialTouch(
  basename: string,
  args: readonly string[],
  literals: readonly (WordFacts | undefined)[] = [],
): CredentialOutcome | null {
  // A word repeated is judged once: the same answer (review-b's M3 at
  // 3774fdd4, a word the zsh option reading repeats thousands of times). The
  // key is the word and its literal `$` positions, all the answer reads.
  const judged = new Set<string>();
  const named = credentialReadEntries(basename, args, literals).find((entry) => {
    const key = `${entry.word}\u0000${entry.facts?.literalAt?.join(",") ?? ""}`;
    if (judged.has(key)) return false;
    judged.add(key);
    return isCredentialPathAsRead(entry.word, entry.facts);
  });
  if (named !== undefined) {
    return { class: CREDENTIAL_CLASS, rule: "credential-path", path: named.word };
  }

  for (const word of args) {
    if (secretEnvReference(word) !== null) {
      return { class: CREDENTIAL_CLASS, rule: "credential-env" };
    }
  }
  return null;
}

/**
 * The credential an upload or request-body option reads (fix round 4,
 * M(L5f-1)): a source path that is a credential file, else an embedded value
 * whose file the text cannot read ({@link uploadSourcePaths}), which may be
 * one. The rule id is the argument rule's own.
 */
function uploadCredentialTouch(sources: readonly string[], unknown: string | null): CredentialOutcome | null {
  const named = sources.find((path) => isCredentialPathAsRead(path));
  if (named !== undefined) return { class: CREDENTIAL_CLASS, rule: "credential-path", path: named };
  if (unknown !== null) return { class: CREDENTIAL_CLASS, rule: "credential-path", path: unknown };
  return null;
}

/**
 * Is this segment a credential touch through a REDIRECTION? (APRV-503.)
 *
 * The same two shapes {@link credentialTouch} reads from the argument list, read
 * from the redirection targets, which the lexer keeps out of the word list. An
 * input redirection's direction is known in a way a positional's is not: `<`
 * (and `0<`, `3<`, any descriptor) opens its target for READING, whatever the
 * binary in front of it is, so a credential file there is a read of the
 * material and the {@link CREDENTIAL_WRITE_BINS} exemption does not apply
 * (`tee out.txt < .approval/env` copies the secret out). Until this, `cat <
 * ~/.hermes/.env` was `read.shell` while `cat ~/.hermes/.env` was
 * `account.credential`, and so was `echo "$(< ~/.hermes/.env)"`, the bash idiom
 * whose inner command is nothing but the redirection.
 *
 * A secret-named variable in ANY redirection target, read or write, carries the
 * secret the way it does in an argument: the shell expands it into a file name,
 * and a missing file prints that name on stderr.
 *
 * The rule id is the argument rule's own, so a channel, a doc table and a
 * policy reader see one mechanism; `path` names the target word.
 *
 * This answers WHETHER a redirect touches credential material, not which
 * class the segment takes: `classifySegment` defers it whenever the segment
 * names a protected path that outranks the credential class
 * ({@link outranksCredential}), so a redirect can never loosen an answer.
 */
function redirectCredentialTouch(
  readTargets: readonly string[],
  allTargets: readonly string[],
  readLiterals: readonly (WordFacts | undefined)[] = [],
): CredentialOutcome | null {
  const named = readTargets.find((target, index) => isCredentialPathAsRead(target, readLiterals[index]));
  if (named !== undefined) {
    return { class: CREDENTIAL_CLASS, rule: "credential-path", path: named };
  }
  if (allTargets.some((target) => secretEnvReference(target) !== null)) {
    return { class: CREDENTIAL_CLASS, rule: "credential-env" };
  }
  return null;
}

/** `printenv` prints one variable, or all of them. */
function refinePrintenv(ctx: RuleContext): Refinement {
  if (ctx.positionals.length === 0) {
    return { class: CREDENTIAL_CLASS, rule: "printenv-all" };
  }
  return ctx.positionals.some((name) => isSecretEnvName(name))
    ? { class: CREDENTIAL_CLASS, rule: "printenv-secret" }
    : { class: "read.shell", rule: "printenv-read" };
}

// ===========================================================================
// Tokenizer
// ===========================================================================

interface LexWord {
  /** Literal text, quotes removed and backslash escapes applied. */
  text: string;
  /** True when any part of the word was quoted. */
  quoted: boolean;
  /** Inner text of each `$(…)` in this word, for recursive classification. */
  substitutions: string[];
  /**
   * An UNQUOTED variable or `$(…)` is part of the word, so the shell may split
   * its value into several words (APRV-511 fix round 3, S(open)).
   */
  splits: boolean;
  /**
   * An UNQUOTED `{`, `*`, `?` or `[` is part of the word, so brace expansion or
   * a glob may make it several words or change its head (fix round 3).
   */
  expands: boolean;
  /**
   * An UNQUOTED `#`, `^` or `~` is part of the word: zsh's extendedglob forms
   * (GLOB-WRITE), a pattern only where the line may set options. Absent on a
   * word this lexer did not read, which counts as possibly so.
   */
  zshGlob?: boolean;
  /**
   * Every `$` in `text` is a real expansion (none was quoted or escaped) and
   * one names a special parameter (`$?`, `$#`, `$*`, ...), so the character
   * after each `$` is a name and not a glob (GLOB-WRITE; review of e6b7bf97,
   * finding 3). Absent: not known, read as text.
   */
  paramNames?: boolean;
  /**
   * Is `text` exactly the bytes the shell would hand the command for this
   * word? (APRV-510.) `false` when the shell would still change it: a `$`
   * outside single quotes (a parameter expansion), an unquoted glob or brace
   * character, a leading unquoted `~`, or a backslash inside double quotes
   * before a character the shell keeps it for (this lexer drops every such
   * backslash, the shell drops only five). Read by the `exec.code` shape alone,
   * which hashes a word and so needs the word's bytes to be the program's
   * bytes; every other reader keeps reading `text` exactly as before.
   */
  exact: boolean;
  /**
   * Is this word an assignment to bash (APRV-523)? bash decides that on the
   * word as WRITTEN, before quote removal: the name, an optional subscript, the
   * `+` and the `=` must carry no quoting or escaping character, and the name
   * no `$`, backtick or brace. {@link ASSIGNMENT} applied to the source
   * spelling, not to `text`: a word whose name is quoted or escaped has the
   * same `text` as an assignment and is a command word, the program bash runs.
   */
  assignment: boolean;
  /**
   * Where in `text` each `$` the shell reads as text sits: one in single
   * quotes, escaped (`\$`, outside or inside double quotes), left by a decoded
   * `$'…'`, or a kept dollar quote's own `$`. Every other `$` is an
   * expansion. Read where an unread part is formed ({@link unreadParts}), only
   * for this word's own text: a reading made from it (a brace expansion, a
   * fold, an option's value, a joined path) carries none, so each of its `$`
   * counts as a parameter (fail closed). Absent: none.
   */
  literalDollars?: readonly number[];
  /**
   * A dollar quote in the word holds an escape the shells read differently
   * ({@link readDollarQuoted}'s unread parts). Read by the verb check: a
   * flag or subcommand holding one refuses.
   */
  dollarUnread?: boolean;
  /**
   * Does the word open with an unquoted, unescaped `=` followed by anything
   * but another `=` (`=mytool`, `=g++`, `="tool"`, `=$X`)? zsh's equals
   * expansion turns it into the path of a program on PATH unless `NO_EQUALS`
   * is set (S2, N1; the seat ruled the form fails closed whatever follows).
   * Read by the hook's write pass alone; no rule here reads it.
   */
  equalsHead?: boolean;
  /**
   * An assignment whose value zsh equals-expands when it assigns: an
   * unquoted `=` opening the value or following a `:` in it (`X==tool`,
   * `P=a:=tool`). zsh stores the program's path, not the text. Read by the
   * hook's write pass alone.
   */
  assignmentEquals?: boolean;
}

/** What the spliced reading takes from a lexed word, for its own text only ({@link LexWord.literalDollars}). */
interface WordFacts {
  literalAt?: readonly number[];
}

function wordFacts(word: LexWord): WordFacts | undefined {
  return word.literalDollars === undefined ? undefined : { literalAt: word.literalDollars };
}

interface LexRedirect {
  /** `>` and `>>` write; `<` reads. */
  op: ">" | ">>" | "<";
  target: LexWord;
  /**
   * A zsh clobber form (`>!`, `>>!`, `>&!`) read at zsh's target. bash
   * writes a file named `!` in the segment's directory instead (the target
   * is an argument there). Read by the hook's write pass alone.
   */
  clobber?: true;
}

interface LexSegment {
  text: string;
  words: LexWord[];
  redirects: LexRedirect[];
  /**
   * The `$(…)` found in the bodies of unquoted heredocs consumed on this
   * segment's line (APRV-504, folded into APRV-508). The shell expands them
   * when the body is read, so they are classified like any other.
   */
  bodySubstitutions: string[];
  /** Set when the segment contains a construct whose effect cannot be read. */
  opaque: string | null;
  /**
   * Did this segment open a heredoc (`<<EOF`, `<<-EOF`)? (APRV-510.) The body
   * is skipped and never classified, and an unquoted body still expands
   * (APRV-504), so the `exec.code` shape declines a segment carrying one.
   */
  heredoc: boolean;
  /**
   * Does this segment's stdin come from somewhere the text names as input:
   * the previous segment of a pipeline (`a | b`, `a |& b`), or a descriptor
   * duplicated onto it (`<&3`)? (APRV-510, security review round 2.) A program
   * can read its real source from stdin (`echo '<src>' | python3 -c
   * 'exec(sys.stdin.read())'`), outside the hash, so the `exec.code` shape
   * declines a segment fed this way.
   */
  stdinFed: boolean;
  /**
   * Is this segment inside a subshell `( … )`? (APRV-510, refuter rS2.) A
   * redirection or heredoc written after the closing `)` feeds the stdin of
   * every command inside it (`(python3 -c '…') < evil.py`), and lands on a
   * segment of its own, so `stdinFed`, `heredoc` and `redirects` never reach
   * the program's segment. The `exec.code` shape declines any segment inside a
   * subshell at all, the stricter form of "a subshell carrying a redirection".
   * A depth that goes negative (an unmatched `)`, as in a `case` pattern)
   * counts as inside.
   */
  subshell: boolean;
  /**
   * Did an operator that makes this segment's run conditional or separate
   * from the line's own shell come before it (`&&`, `||`, `|`, `&`, `(`)?
   * (Design v4, writes outside the workspace.) Read only by the hook's write
   * pass, which will not trust a variable assigned in such a segment: bash may
   * skip it, or run it in a process whose variables the line never sees.
   */
  conditional: boolean;
  /**
   * The and-or operator this segment follows (`a && b`, `a || b`), with only a
   * `(` or a newline between; `|` for a later stage of a pipeline (`a | b`,
   * `a |& b`); or `null` after any other separator (`;`, `&`, `)`) and at the
   * line's start. Read only by the hook's write pass (cd-guarded-write), which
   * follows where a `cd` that succeeded, or failed, leaves the shell for the
   * segments that run after it.
   */
  listOp: "&&" | "||" | "|" | null;
  /**
   * Which outermost `( … )` this segment is inside, counted from 1 in line
   * order, or 0 outside every one: `(a) && (b)` puts `a` and `b` in groups 1
   * and 2. Read only by the hook's write pass, which ends a subshell's cds
   * where its group ends (review-b's S3). -1 on EVERY segment of a line whose
   * parentheses this lexer cannot pair for sure: a `)` with no `(` (a `case`
   * pattern, a stray one), a `(` never closed, or a subshell nested inside
   * another (`((a) && b)`, `((x=1))`); the pass then restores no frame as a
   * replacement and reads the line the stricter way.
   */
  subshellGroup: number;
}

type LexResult =
  | { ok: true; segments: LexSegment[] }
  | { ok: false; detail: string };

const OPERATOR_CHARS = new Set(["&", "|", ";", "(", ")", "<", ">", "\n"]);

/** A pending `<<TERMINATOR` whose body is skipped at the next newline. */
interface PendingHeredoc {
  terminator: string;
  stripTabs: boolean;
  /**
   * Does the shell expand the body? It does unless some part of the delimiter
   * is quoted (`<<'EOF'`, `<<"EOF"`, `<<E"OF"`, `<<\EOF`).
   */
  expands: boolean;
}

/**
 * Split a command line into segments.
 *
 * Understood: single and double quotes, backslash escapes and line
 * continuations, leading `VAR=value` assignments (left in the word list and
 * stripped by the classifier), redirections including heredocs, the operators
 * `&& || ; | &` and newline, subshell parentheses, `$(…)` command substitution
 * (captured for recursive classification) and backticks (recorded as opaque).
 *
 * Not understood, on purpose: parameter expansion values. `$VAR` and `${VAR}`
 * are kept verbatim in the word text, and every rule that reads a path or a
 * refspec treats a word containing `$` as unknown, which resolves stricter.
 *
 * Dollar quotes are read as the shell reads them: `$"…"` as `"…"`, `$'…'`
 * decoded where bash and zsh agree ({@link readDollarQuoted}), with main's
 * reading of the line beside wherever one was ({@link eachDollarQuoteReading}).
 *
 * ## Quoted text is DATA, and that is a contract (APRV-353)
 *
 * The command boundary this tokenizer honours is the shell's own. A quoted
 * argument is ONE word to the shell, so nothing inside it is an operator, a
 * redirection, a segment separator or a command name here either:
 *
 * - single-quoted text is wholly inert, every byte of it, `$` and backtick
 *   included;
 * - double-quoted text is inert too, with the two exceptions the shell itself
 *   makes — `$(…)` and backticks, which it expands before the command runs and
 *   which therefore keep the class they have anywhere else (a substitution is
 *   classified recursively, a backtick is `opaque`);
 * - adjacent quoted and unquoted runs concatenate into one word (`'a'"b"c`),
 *   and a backslash escape is applied where the shell applies it;
 * - UNQUOTED operators split exactly as they always did, and quoting that does
 *   not balance is {@link LexResult} `ok: false` — `unparseable`, a refusal —
 *   rather than a guess at what the writer meant.
 *
 * This is stated rather than merely true because the failure it prevents is
 * silent and one-directional. A backlog note that says the word `bash`, carries
 * an angle-bracketed placeholder, a pipe or a semicolon is prose about work; a
 * tokenizer that read it as syntax would refuse an ordinary workspace write and
 * push its author toward rewording the record of what they did, which is the
 * audit cost SPEC.md §11 exists to protect. Every printable ASCII character is
 * covered in both quote styles by `tests/command-class-quoting.test.ts`, so an
 * edit that loses the property fails there rather than in someone's notes.
 */
function lex(command: string, bodiesCut = false): LexResult {
  const segments: LexSegment[] = [];
  let words: LexWord[] = [];
  let redirects: LexRedirect[] = [];
  let bodySubstitutions: string[] = [];
  let opaque: string | null = null;
  let heredoc = false;
  let stdinFed = false;
  let depth = 0;
  let segmentStart = 0;
  let index = 0;
  let conditional = false;
  let listOp: "&&" | "||" | "|" | null = null;
  let subshellGroup = 0;
  /** A `)` with no `(`, or a `(` inside another: the subshell groups are not sure (S3's security review). */
  let parensUnsure = false;
  // Where the last descriptor dup's word ended (`2>&1`): zsh refuses a
  // redirect operator joined to it (`2>&1>!x` writes nothing).
  let dupEnd = -1;
  const pending: PendingHeredoc[] = [];

  const flush = (end: number): void => {
    if (words.length > 0 || redirects.length > 0 || bodySubstitutions.length > 0 || opaque !== null) {
      segments.push({
        text: command.slice(segmentStart, end).trim(),
        words,
        redirects,
        bodySubstitutions,
        opaque,
        heredoc,
        stdinFed,
        subshell: depth !== 0,
        conditional,
        listOp,
        subshellGroup: depth !== 0 ? subshellGroup : 0,
      });
      conditional = false;
      listOp = null;
      // Kept across an EMPTY flush, so the `&` of `|&` (or a newline after a
      // trailing `|`) does not drop the pipe into the next real segment.
      stdinFed = false;
    }
    words = [];
    redirects = [];
    bodySubstitutions = [];
    opaque = null;
    heredoc = false;
    segmentStart = end;
  };

  /**
   * Read one word starting at `index`, stopping at unquoted whitespace or an
   * operator character. Returns `null` for an unterminated quote or
   * substitution.
   */
  const readWord = (): LexWord | null => {
    let text = "";
    let quoted = false;
    let splits = false;
    let expands = false;
    let zshGlob = false;
    let exact = true;
    const substitutions: string[] = [];
    const start = index;
    // A dollar quote in the word holds a part no shell-independent reading has.
    let dollarUnread = false;
    // Where zsh's reading of the word ends at a NUL, after literal text: the
    // rest of the word is unknown there ({@link readDollarQuoted}).
    let cut: number | null = null;
    // The placeholders the word's dollar quotes may still add ({@link DOLLAR_QUOTE_PLACEHOLDER_CAP}).
    const placeholders = { left: DOLLAR_QUOTE_PLACEHOLDER_CAP };
    // Where in `text` each `$` that is text sits ({@link LexWord.literalDollars}).
    const literalDollars: number[] = [];

    for (; index < command.length; index += 1) {
      const ch = command[index] as string;

      if (ch === " " || ch === "\t") break;
      if (OPERATOR_CHARS.has(ch)) break;

      if (ch === "\\") {
        const next = command[index + 1];
        if (next === undefined) {
          // APRV-510 (refuter N1): a backslash ending the input is dropped by
          // a shell that reads the line as a script, so the text is not its.
          exact = false;
          text += "\\";
          continue;
        }
        // A backslash-newline is a line continuation and contributes nothing.
        if (next === "$") literalDollars.push(text.length);
        if (next !== "\n") text += next;
        index += 1;
        continue;
      }

      if (ch === "'") {
        const close = command.indexOf("'", index + 1);
        if (close === -1) return null;
        const chunk = command.slice(index + 1, close);
        for (let at = chunk.indexOf("$"); at !== -1; at = chunk.indexOf("$", at + 1)) literalDollars.push(text.length + at);
        text += chunk;
        quoted = true;
        index = close;
        continue;
      }

      if (ch === '"') {
        const scan = readDoubleQuoted(command, index);
        if (scan === null) return null;
        for (const at of scan.literalDollars) literalDollars.push(text.length + at);
        text += scan.text;
        substitutions.push(...scan.substitutions);
        if (scan.opaque !== null) opaque = scan.opaque;
        if (!scan.exact) exact = false;
        quoted = true;
        index = scan.end;
        continue;
      }

      if (ch === "`") {
        // A backtick substitution is legal shell and unreadable here: its inner
        // text is nested-quoted differently from `$(…)`, and the construct is
        // rare enough that refusing it costs nothing a rewrite cannot fix.
        const close = command.indexOf("`", index + 1);
        if (close === -1) return null;
        opaque = "backtick command substitution";
        index = close;
        continue;
      }

      if (ch === "$" && !dollarQuotesKept) {
        const next = command[index + 1];
        // `$$` is the shell's pid: its second `$` opens no quote (`$$'x'`).
        if (next === "$") {
          text += "$$";
          splits = true;
          exact = false;
          index += 1;
          continue;
        }
        if (next === '"') {
          // `$"…"`: a double-quoted string (bash translates it through a
          // message catalog, the identity without one). Expansions in it stay
          // as they are in `"…"`.
          dollarQuoteRead = true;
          const scan = readDoubleQuoted(command, index + 1);
          if (scan === null) return null;
          for (const at of scan.literalDollars) literalDollars.push(text.length + at);
          text += scan.text;
          substitutions.push(...scan.substitutions);
          if (scan.opaque !== null) opaque = scan.opaque;
          quoted = true;
          exact = false;
          index = scan.end;
          continue;
        }
        if (next === "'") {
          dollarQuoteRead = true;
          const scan = readDollarQuoted(command, index + 1, placeholders);
          if (scan === null) return null;
          const quoteAt = text.length;
          // A dollar quote expands nothing: each `$` it leaves is text, but for
          // the sentinel an escape it cannot read stands as (an unread part).
          for (let at = scan.text.indexOf("$"); at !== -1; at = scan.text.indexOf("$", at + 1)) {
            if (scan.text.startsWith(SUBSTITUTION_SENTINEL, at)) at += SUBSTITUTION_SENTINEL.length - 1;
            else literalDollars.push(text.length + at);
          }
          text += scan.text;
          if (scan.unread) {
            splits = true;
            dollarUnread = true;
          }
          // zsh ends the path at a NUL and bash goes on with the word: the
          // text is bash's, and the line is read again as zsh reads it, each
          // such word ending at its NUL ({@link eachDollarQuoteReading};
          // `$'APPROVAL.md\0'.bak` is APPROVAL.md to zsh, `git reset
          // $'--hard\0'x` is `--hard`). Reviews of the M1 fix.
          if (scan.zshNulAt !== null) {
            zshNulSeen = true;
            if (zshNulReading && cut === null) cut = quoteAt + scan.zshNulAt;
          }
          // Past the word's placeholders the rest of the word is unknown, to
          // every reader (an unexpanded variable to the end), and the spliced
          // reading reads it as any path (review of the M3 fix).
          if (scan.overflow && cut === null) {
            text += DOLLAR_QUOTE_REST;
            cut = text.length;
          }
          quoted = true;
          exact = false;
          index = scan.end;
          continue;
        }
      }

      if (ch === "$" && command[index + 1] === "(") {
        if (command[index + 2] === "(") {
          const end = command.indexOf("))", index + 3);
          if (end === -1) return null;
          opaque = "arithmetic expansion";
          index = end + 1;
          continue;
        }
        const scan = readSubstitution(command, index + 1);
        if (scan === null) return null;
        substitutions.push(scan.inner);
        // APRV-511 refuter M1: the substitution's OUTPUT is part of the word,
        // and a path rule must not read `$(echo ~/.hermes)/plugins/x` as
        // `/plugins/x`. The sentinel is an unexpanded variable to every rule
        // after the lexer: it may be the home (the organ and credential rows
        // apply) and it decides the directory (the Hermes disk pass).
        text += SUBSTITUTION_SENTINEL;
        splits = true;
        index = scan.end;
        continue;
      }

      if (ch === "$" && dollarQuotesKept && (command[index + 1] === "'" || command[index + 1] === '"')) literalDollars.push(text.length);
      if (ch === "$") splits = true;
      else if (ch === "{" || ch === "*" || ch === "?" || ch === "[") expands = true;
      else if (ch === "#" || ch === "^" || ch === "~") zshGlob = true;
      // APRV-510: what the shell would still expand in an unquoted run. The
      // text is kept as it always was; only the `exact` flag records it.
      if (ch === "$" || ch === "*" || ch === "?" || ch === "[" || ch === "{") exact = false;
      // Bash expands an unquoted `~` at a word's start and after `=` or `:` in
      // an assignment-shaped argument; any unquoted `~` is treated as one.
      if (ch === "~") exact = false;
      text += ch;
    }

    // Nothing consumed means the caller was at a delimiter: no word here. A
    // word that consumed characters and produced no text is still a word (`''`,
    // or a backtick substitution that only set the opaque flag).
    if (index === start) return null;
    if (cut !== null) text = text.slice(0, cut);
    const assignment = ASSIGNMENT.test(command.slice(start, index));
    const raw = command.slice(start, index);
    const paramNames = specialParametersOnly(raw);
    const equalsHead = raw.length > 1 && raw[0] === "=" && raw[1] !== "=";
    const assignmentEquals = assignment && /^[^=]*=(?:=[^=]|.*:=[^=])/su.test(raw);
    const literal = cut === null ? literalDollars : literalDollars.filter((at) => at < text.length);
    return {
      text,
      quoted,
      substitutions,
      splits,
      expands,
      zshGlob,
      paramNames,
      exact,
      assignment,
      ...(equalsHead ? { equalsHead } : {}),
      ...(assignmentEquals ? { assignmentEquals } : {}),
      ...(literal.length === 0 ? {} : { literalDollars: literal }),
      ...(dollarUnread ? { dollarUnread } : {}),
    };
  };

  while (index < command.length) {
    const ch = command[index] as string;

    if (ch === " " || ch === "\t" || ch === "\r") {
      index += 1;
      continue;
    }

    if (ch === "\\" && command[index + 1] === "\n") {
      index += 2;
      continue;
    }

    if (ch === "\n") {
      const boundary = index;
      index += 1;
      // Heredoc bodies belong to the line that opened them, so they are
      // consumed here. A quoted delimiter's body is data. An UNQUOTED one is
      // expanded by the shell when it is read (APRV-504, folded into
      // APRV-508): its `$(…)` run, so they are collected for recursive
      // classification, and a backtick or an arithmetic expansion there is
      // opaque, exactly as inside double quotes.
      while (pending.length > 0) {
        const heredoc = pending.shift() as PendingHeredoc;
        const consumed = skipHeredocBody(command, index, heredoc);
        if (consumed === null) {
          return { ok: false, detail: `heredoc <<${heredoc.terminator} is never terminated` };
        }
        if (heredoc.expands) {
          const body = heredocBodyExpansions(command, index, consumed);
          if (body === null) {
            return { ok: false, detail: `heredoc <<${heredoc.terminator} has a substitution that does not close` };
          }
          bodySubstitutions.push(...body.substitutions);
          if (body.opaque !== null) opaque = body.opaque;
        }
        index = consumed;
      }
      flush(boundary);
      segmentStart = index;
      continue;
    }

    // Redirections, including the fd-prefixed and dup forms.
    // Lead ruling L61195 (a): zsh's clobbering forms `>!`, `>>!` (and `>|`,
    // `>>|`) write the NEXT word, as `>` and `>>` do, and so do `>&!`, `>&|`,
    // `>>&!`, `>>&|` (stdout and stderr, clobbering; zsh -f writes each), read
    // ahead of the `>&` dup; `&>!` lexes as `&` and `>!`. Read as zsh reads
    // them: Claude Code's Bash tool runs zsh on macOS.
    const redirect = (mainRulesOnly ? /^(\d*)(>>|>&|>\||>|<<-|<<|<&|<)/u : /^(\d*)(>>&!|>>&\||>&!|>&\||>>!|>>\||>>|>&|>\||>!|>|<<-|<<|<&|<)/u).exec(command.slice(index));
    if (redirect !== null) {
      const op = redirect[2] as string;
      // A zsh clobber form main does not read (`>>|`, `>&!`, ...).
      if (!["", ">>", ">&", ">|", ">", "<<-", "<<", "<&", "<"].includes(op)) markGlobWriteFired();
      index += (redirect[0] as string).length;
      // zsh's clobber forms. `>!`, `>>!` and `>&!` (with a descriptor in
      // front too, or after a `&`) are ONE operator there, and the target is
      // the word after it: `echo x >! APPROVAL.md` writes the policy file.
      // bash reads the same text as a redirect to a file named `!`, with the
      // next word an argument. The two shells write different files, and
      // this lexer read bash's: the policy file was an argument of `echo` and
      // the line an ordinary workspace write. Neither reading is right for
      // both shells, so the form is refused. `>|` is the clobber operator
      // both share, and a file really named `!` can be quoted or set apart
      // (`>'!'`, `>\!`, `> !`), which both read alike: only an unquoted `!`
      // right after the operator is zsh's.
      // Lead ruling L62319: that refusal is main's answer, the main pass's
      // here. The pass the seam runs again where this classifier read the
      // form (`clobberAsBash`) reads it as bash does, as main did before.
      if ((op === ">" || op === ">>" || op === ">&") && command[index] === "!" && !clobberAsBash) {
        mainClobberRefused = true;
        return zshClobberRefusal(`${redirect[0] as string}!`);
      }
      // This classifier's own reading of the three forms (the regex above
      // took the `!` into the operator): the word after it is the target, as
      // zsh 5.9 writes it. Each form below writes something else in zsh, or
      // nothing, so it keeps main's refusal (lead ruling L62319: a form not
      // read at its real target is refused):
      // - inside a `bash -c` or `sh -c` script, where `>!` is bash's;
      // - a descriptor of two or more digits: zsh reads `10` as an argument;
      // - joined to a dup's word (`2>&1>!x`), or after a line continuation
      //   (`>\` newline `>!x`): zsh refuses the line and writes nothing;
      // - a target opening `=` (zsh's command lookup) or `#` (a comment in
      //   zsh, so no target), or carrying `$'…'`, which main's lexer did not
      //   decode (the refusal is kept where it now does).
      const clobber = op === ">!" || op === ">>!" || op === ">&!";
      if (clobber) {
        const start = index - (redirect[0] as string).length;
        let next = index;
        while (command[next] === " " || command[next] === "\t" || command.startsWith("\\\n", next)) {
          next += command[next] === "\\" ? 2 : 1;
        }
        if (
          clobberShellNotZsh ||
          (redirect[1] ?? "").length > 1 ||
          start === dupEnd ||
          command.slice(Math.max(0, start - 2), start) === "\\\n" ||
          command[next] === "=" ||
          command[next] === "#"
        ) {
          return zshClobberRefusal(redirect[0] as string);
        }
      }
      if (op === "<<" && command[index] === "<") {
        // A here-string (`<<<word`). Refused, as it always was, and named
        // (APRV-503): the shell expands its word, and that word is the
        // command's stdin. Parsing it would only ever loosen a refusal
        // (`cat <<< hello` would become a read), while a credential read
        // through it already has spellings that classify, so the refusal is
        // the fail-closed answer and the detail says how to rewrite it.
        return {
          ok: false,
          detail:
            "a here-string (<<<) is not read by this classifier; pipe the text in with printf or name the file as an argument",
        };
      }
      if (op === "<<" || op === "<<-") {
        heredoc = true;
        while (command[index] === " " || command[index] === "\t") index += 1;
        const delimiterStart = index;
        const terminator = readWord();
        if (terminator === null) {
          return { ok: false, detail: "heredoc has no terminator word" };
        }
        // APRV-508: bash takes a heredoc delimiter literally (quote removal
        // only, no expansion), while `readWord` sets a substitution's text
        // aside. So `cat <<$(x)` waited here for a terminator line bash never
        // looks for, and every command line after bash's real terminator was
        // swallowed as body and never classified. A delimiter carrying `$` or
        // a backtick is refused rather than guessed at.
        if (/[$`]/u.test(command.slice(delimiterStart, index))) {
          return {
            ok: false,
            detail: "a heredoc delimiter carrying $ or a backtick is not read by this classifier; use a plain word such as EOF",
          };
        }
        const raw = command.slice(delimiterStart, index);
        pending.push({
          terminator: terminator.text,
          stripTabs: op === "<<-",
          expands: !terminator.quoted && !raw.includes("\\"),
        });
        continue;
      }
      if (op === ">&" || op === "<&") {
        // APRV-510: a dup ONTO stdin (`<&3`, `0<&3`, `<&-`) feeds the command
        // input the text never names. Set before the dup or refusal below, so
        // every `<&` form closes `exec.code` for the segment it feeds. Bash's
        // `n>&m` is `dup2(m, n)` whichever way the arrow points, so a `>&`
        // whose descriptor prefix is 0 (`0>&3`, `0>& 1`, `00>&9`) feeds stdin
        // exactly as `0<&3` does and closes the class too (refuter rS1).
        if (op === "<&" || (op === ">&" && /^0+$/u.test(redirect[1] ?? ""))) stdinFed = true;
        // `2>&1`, `>&2`, `3<&0`, `2>&-`: a descriptor dup or close, no path
        // involved. Anything else after `>&` is a FILE (APRV-508 refutation
        // M1): bash reads `>&word` as `>word 2>&1`, so `paste a >& APPROVAL.md`
        // truncates the policy file. The word is read in full, as the shell
        // reads it, and is a dup only when it is exactly digits with an
        // optional trailing `-`, or a lone `-`. A word whose value the text
        // cannot settle (`>&$fd`) is taken as a file: a write is the stricter
        // reading. After `<&` a non-descriptor word is refused.
        while (command[index] === " " || command[index] === "\t") index += 1;
        const target = readWord();
        // A target that is nothing but `$(…)` (`>&$(x)`) keeps the refusal it
        // had before the substitution sentinel (APRV-511): the sentinel stands
        // for output this classifier cannot settle, and bash may read that
        // output as a descriptor or a file, so neither answer is admitted.
        if (target === null || target.text.split(SUBSTITUTION_SENTINEL).join("") === "") {
          return { ok: false, detail: `redirection ${op} has no target` };
        }
        const dup =
          target.substitutions.length === 0 && (/^\d+-?$/u.test(target.text) || target.text === "-");
        if (dup) {
          dupEnd = index;
          continue;
        }
        if (op === "<&") {
          return {
            ok: false,
            detail: `redirection <&${target.text} names no file descriptor; this classifier does not read it`,
          };
        }
        redirects.push({ op: ">", target });
        continue;
      }
      while (command[index] === " " || command[index] === "\t") index += 1;
      const targetStart = index;
      const target = readWord();
      if (target === null) {
        return { ok: false, detail: `redirection ${op} has no target` };
      }
      if (clobber && command.slice(targetStart, index).includes("$'")) return zshClobberRefusal(redirect[0] as string);
      redirects.push({ op: op.startsWith(">>") ? ">>" : op === "<" ? "<" : ">", target, ...(clobber ? { clobber: true as const } : {}) });
      continue;
    }

    // APRV-521 (review-b M1): `NAME=(…)` and `NAME+=(…)` are bash's compound
    // (array) assignment, not a word followed by a subshell. Read as a
    // subshell, the list's words became a command and whatever followed the
    // `)` lost the assignment in front of it. Refused: a `(` straight after an
    // unquoted `=` is that assignment or a syntax error to bash.
    if (ch === "(" && command[index - 1] === "=") {
      return {
        ok: false,
        detail: "a compound (array) assignment NAME=(…) is not read by this classifier; assign the elements one by one",
      };
    }

    if (ch === "&" || ch === "|" || ch === ";" || ch === "(" || ch === ")") {
      const boundary = index;
      // APRV-510: a single `|` (or `|&`) pipes the previous segment into the next.
      const pipe = ch === "|" && command[index + 1] !== "|";
      const andOr = ch === "&" && command[index + 1] === "&" ? "&&" : ch === "|" && command[index + 1] === "|" ? "||" : null;
      index += ch === "&" && command[index + 1] === "&" ? 2 : ch === "|" && command[index + 1] === "|" ? 2 : 1;
      flush(boundary);
      // Design v4: every operator but `;` makes what follows conditional, or
      // separate from the line's own shell (read by the hook's write pass).
      if (ch !== ";") conditional = true;
      // cd-guarded-write: `a && (b)` runs `b` as `&&` does, and a pipeline's
      // later stages (`|`, `|&`) run in the step its first stage opened; any
      // other operator ends the and-or step.
      if (pipe) listOp = "|";
      else if (!(ch === "(" || (ch === "&" && command[boundary - 1] === "|" && listOp === "|"))) listOp = andOr;
      // APRV-510 (refuter rS2): the subshell depth, read by the next flush.
      if (ch === "(" && depth === 0) subshellGroup += 1;
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (depth < 0 || depth > 1) parensUnsure = true;
      if (pipe) stdinFed = true;
      segmentStart = index;
      continue;
    }

    // A comment (APRV-508, found by the shell differential). bash ends the
    // line at a `#` that begins a word, so `cat #<<EOF` is `cat` and the
    // lines after it are commands; read as a word, the `#<<EOF` opened a
    // heredoc here and swallowed them. The comment runs to the newline, which
    // is left for the loop. Only a `#` after a space, a tab, a newline or an
    // operator begins a word to bash; after a carriage return (whitespace to
    // this loop, a word character to bash) it does not, and is read as a word.
    if (ch === "#" && (index === 0 || /[ \t\n;&|()<>]/u.test(command[index - 1] as string))) {
      const newline = command.indexOf("\n", index);
      index = newline === -1 ? command.length : newline;
      continue;
    }

    const word = readWord();
    if (word === null) {
      return { ok: false, detail: "unterminated quote or command substitution" };
    }
    words.push(word);
  }

  if (pending.length > 0 && !bodiesCut) {
    const heredoc = pending[0] as PendingHeredoc;
    return { ok: false, detail: `heredoc <<${heredoc.terminator} is never terminated` };
  }
  flush(command.length);
  if (parensUnsure || depth !== 0) for (const segment of segments) segment.subshellGroup = -1;
  return { ok: true, segments };
}

/**
 * The refusal detail for a backtick the shell would expand inside a
 * double-quoted argument (APRV-353).
 *
 * Same code (`opaque`), same verdict (deny), more use: double quotes are what
 * an author reaches for when the text carries an apostrophe, and a note that
 * quotes a command in backticks is then legal shell that really does run
 * something. The refusal names the spelling that is inert, because a refusal a
 * reader cannot act on costs the same attention as one they can (SPEC.md §11.1:
 * refusals are machine-readable and distinct — the code stays the machine's
 * half, this is the human's).
 */
const QUOTED_BACKTICK_OPAQUE =
  "backtick command substitution inside a double-quoted argument, which the shell expands; single quotes make the same text literal";

/** Scan a double-quoted string starting at the opening quote. */
function readDoubleQuoted(
  command: string,
  start: number,
): {
  text: string;
  end: number;
  substitutions: string[];
  opaque: string | null;
  exact: boolean;
  /** Where in `text` each escaped `\$` sits: text, not an expansion ({@link LexWord.literalDollars}). */
  literalDollars: number[];
} | null {
  let text = "";
  const substitutions: string[] = [];
  let opaque: string | null = null;
  // APRV-510, see `LexWord.exact`.
  let exact = true;
  const literalDollars: number[] = [];
  let index = start + 1;

  for (; index < command.length; index += 1) {
    const ch = command[index] as string;
    if (ch === '"') return { text, end: index, substitutions, opaque, exact, literalDollars };
    if (ch === "\\") {
      const next = command[index + 1];
      if (next === undefined) break;
      // The shell keeps the backslash before any other character; this lexer
      // drops it, so the text is no longer the shell's bytes.
      if (!DOUBLE_QUOTE_ESCAPES.has(next)) exact = false;
      if (next === "$") literalDollars.push(text.length);
      if (next !== "\n") text += next;
      index += 1;
      continue;
    }
    if (ch === "`") {
      const close = command.indexOf("`", index + 1);
      if (close === -1) return null;
      opaque = QUOTED_BACKTICK_OPAQUE;
      index = close;
      continue;
    }
    if (ch === "$" && command[index + 1] === "(") {
      if (command[index + 2] === "(") {
        const end = command.indexOf("))", index + 3);
        if (end === -1) return null;
        opaque = "arithmetic expansion";
        index = end + 1;
        continue;
      }
      const scan = readSubstitution(command, index + 1);
      if (scan === null) return null;
      substitutions.push(scan.inner);
      text += SUBSTITUTION_SENTINEL; // APRV-511 refuter M1, as in `readWord`.
      index = scan.end;
      continue;
    }
    if (ch === "$") exact = false;
    text += ch;
  }
  return null;
}

/**
 * What a `$(…)` leaves in a word's text (APRV-511 refuter M1): an unexpanded
 * variable, which is exactly what the shell's substitution is to a classifier
 * that does not run it. The name cannot collide with a real expansion a
 * command would carry, and it is braced so no brace-expansion reading applies.
 * Defined in `name-fold.ts`, which must leave it unfolded.
 */
export { SUBSTITUTION_SENTINEL };

/**
 * The characters a backslash escapes inside double quotes, in the shell's own
 * reading (APRV-510): before anything else the backslash is kept.
 */
const DOUBLE_QUOTE_ESCAPES: ReadonlySet<string> = new Set(["$", "`", '"', "\\", "\n"]);

/**
 * Scan `(…)` starting at the opening paren, honouring nesting and quotes, and
 * return the inner text plus the index of the closing paren.
 */
function readSubstitution(command: string, start: number): { inner: string; end: number } | null {
  let depth = 0;
  for (let index = start; index < command.length; index += 1) {
    const ch = command[index] as string;
    if (ch === "\\") {
      index += 1;
      continue;
    }
    // A `$'…'` ends at its own closing quote: `\'` inside it is a quote
    // character, not the end (`$(echo $'\'')` closes at the `)`).
    if (ch === "$" && command[index + 1] === "$" && !dollarQuotesKept) {
      index += 1;
      continue;
    }
    if (ch === "$" && command[index + 1] === "'" && !dollarQuotesKept) {
      dollarQuoteRead = true;
      const close = ansiCQuoteEnd(command, index + 1);
      if (close === null) return null;
      index = close;
      continue;
    }
    if (ch === "'") {
      const close = command.indexOf("'", index + 1);
      if (close === -1) return null;
      index = close;
      continue;
    }
    if (ch === '"') {
      const close = closingDoubleQuote(command, index);
      if (close === null) return null;
      index = close;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { inner: command.slice(start + 1, index), end: index };
    }
  }
  return null;
}

/** Index of the `"` closing the one at `start`, or `null`. */
function closingDoubleQuote(command: string, start: number): number | null {
  for (let index = start + 1; index < command.length; index += 1) {
    const ch = command[index];
    if (ch === "\\") {
      index += 1;
      continue;
    }
    if (ch === '"') return index;
  }
  return null;
}

/** Consume a heredoc body; returns the index after it, or `null` if unclosed. */
/**
 * The expansions in an unquoted heredoc body, `command[start, end)`: every
 * `$(…)` for recursive classification, and a backtick or an arithmetic
 * expansion as opaque. A backslash escapes the next character, as it does in a
 * body; quotes are literal there, except inside a `$(…)`, which
 * {@link readSubstitution} scans as the shell does. `null` when a substitution
 * runs past the body.
 */
function heredocBodyExpansions(
  command: string,
  start: number,
  end: number,
): { substitutions: string[]; opaque: string | null } | null {
  const substitutions: string[] = [];
  let opaque: string | null = null;
  for (let index = start; index < end; index += 1) {
    const ch = command[index] as string;
    if (ch === "\\") {
      index += 1;
      continue;
    }
    if (ch === "`") {
      opaque = "backtick command substitution in a heredoc body";
      continue;
    }
    if (ch === "$" && command[index + 1] === "[") {
      opaque = "arithmetic expansion in a heredoc body";
      continue;
    }
    if (ch === "$" && command[index + 1] === "(") {
      if (command[index + 2] === "(") {
        opaque = "arithmetic expansion in a heredoc body";
        continue;
      }
      const scan = readSubstitution(command, index + 1);
      if (scan === null || scan.end >= end) return null;
      substitutions.push(scan.inner);
      index = scan.end;
    }
  }
  return { substitutions, opaque };
}

function skipHeredocBody(command: string, start: number, heredoc: PendingHeredoc): number | null {
  let index = start;
  for (;;) {
    if (index >= command.length) return null;
    const newline = command.indexOf("\n", index);
    const line = newline === -1 ? command.slice(index) : command.slice(index, newline);
    const compared = heredoc.stripTabs ? line.replace(/^\t+/u, "") : line;
    // Exactly, as the shell compares it: a line with anything after the
    // delimiter, trailing blanks included, is still body.
    if (compared === heredoc.terminator) {
      return newline === -1 ? command.length : newline + 1;
    }
    if (newline === -1) return null;
    index = newline + 1;
  }
}

// ===========================================================================
// The rule table
// ===========================================================================

/**
 * Facts about the machine the command will run on, resolved by the CALLER
 * (APRV-267).
 *
 * The classifier is pure and stays pure. Some rules, though, turn on something
 * no string can carry: whether a path names the agent's own scratch space. So
 * the impure half is hoisted out of this file entirely — the caller resolves
 * the roots, this file only compares path segments against them — and the
 * shape is the one `protectedPaths` already established: an optional argument
 * whose absence yields the strictly NARROWER answer. A caller that forgets it
 * classifies every delete the way this file classified it before the field
 * existed; it never invents an authorization.
 *
 * Every root must be ABSOLUTE and already resolved (symlinks followed) by the
 * caller. This file does not touch the disk and cannot check either property,
 * so a caller handing it a relative or unresolved root gets segment matching
 * against exactly what it passed.
 */
export interface ClassifierContext {
  /**
   * Roots under which a delete is the agent tidying after itself: the session
   * scratchpad the harness allots, and the system temp directory.
   *
   * `src/cli/hook.ts` resolves these (`resolveScratchRoots`) and tightens the
   * answer afterwards with the checks that need the disk — a symlink escaping
   * the root, a git checkout living inside it. Nothing here is a grant on its
   * own: a path under a root still has to survive that second pass.
   */
  scratchRoots?: readonly string[];
  /**
   * Roots a read may stay inside: the gate root, the session scratchpad and the
   * system temp root, plus whatever `read_scope.roots` added (APRV-347).
   *
   * The polarity is the OPPOSITE of `scratchRoots`, and the difference is worth
   * stating. A scratch root LOOSENS a delete, so forgetting the field is safe
   * by construction. A read root NARROWS a read, so forgetting the field would
   * be safe in a different way — it leaves every read `read.shell`, exactly as
   * this classifier answered before the field existed. An EMPTY array means the
   * same thing as absent, and deliberately: read against no roots at all would
   * make every read in the session a decision, which is a fail-closed answer
   * nobody asked for and the one spelling a caller reaches by accident. A
   * caller that means to scope reads passes roots.
   *
   * As with `scratchRoots`, this file only compares segments. The relative
   * paths, the symlinks and the working directory are the hook's second pass,
   * which can only ever tighten the answer reached here.
   */
  readRoots?: readonly string[];
  /**
   * May a login-shell wrapper be classified by the script it runs (APRV-380)?
   *
   * `true` by default, and `false` for exactly one caller: the classifier
   * itself, recursing into an unwrapped script. That is what keeps the unwrap
   * ONE LEVEL deep — a shell nested inside the script is the shape the
   * {@link OPAQUE_BINS} position still covers, and it stays opaque.
   *
   * A caller that passes `false` gets the pre-APRV-380 answer, which is the
   * strictly stricter one: every wrapper refuses. As with every other field
   * here, forgetting it cannot loosen anything.
   */
  unwrapShell?: boolean;
  /**
   * A variable git could inherit that the command line's own shell sets
   * (APRV-521, {@link gitEnvironmentWrite}). {@link classifyCommand} fills it
   * from its own segments and hands it down to a substitution and an
   * unwrapped script, which run in a shell that inherits it; every `git`
   * segment under it is `unclassified`. A caller that sets it only refuses
   * more.
   */
  shellEnvWrite?: string;
  /**
   * A name that steers a reader ({@link isReaderSteeringName}) that the
   * command line's own shell sets (APRV-540), found by the same scan as
   * {@link shellEnvWrite} and handed down the same way; every segment whose
   * class is a read under it is `unclassified`. A caller that sets it only
   * refuses more.
   */
  readerEnvWrite?: string;
  /**
   * May an opaque PROGRAM be classified `exec.code` rather than refused
   * (APRV-510)?
   *
   * `false` by default, and the default is today's answer exactly: `python3 -c`,
   * `node -e`, `perl -e`, `ruby -e` and `deno eval` stay `opaque`, `bun -e`,
   * `python3 <file>` and `bun <file>.ts` stay `unclassified`. `src/cli/hook.ts`
   * passes `true` only when the loaded policy declares
   * `exec.code.custody: attested`, the operator's statement that the agent's
   * code cannot reach credentials it should not hold. Like `scratchRoots`, a
   * caller that forgets it gets the stricter answer: a refusal.
   *
   * It opens a SHAPE and nothing wider ({@link execCodeShape}): `bash -c`,
   * `sh -c`, `eval`, a pipe into an interpreter and `python3 -` (stdin) are
   * refused whatever this says.
   */
  execCode?: boolean;
  /**
   * Classify a segment no built-in rule covers as a {@link NO_RULE_CLASS}
   * stand-in and read on, rather than refusing the whole command at it, so a
   * caller sees every other segment's class. Only the no-rule case: every
   * other refusal returns as it always did. `src/cli/hook.ts` passes `true`
   * only under `defaults.unclassified_command: abstain`.
   */
  noRuleSegments?: boolean;
  /**
   * The directories the hook judges a no-rule segment from (its own cwd and
   * the envelope's). Read only with {@link noRuleSegments}: a cwd inside a
   * dot-directory, a protected path or a credential home refuses the stand-in,
   * and every word is also judged resolved against each of them.
   */
  noRuleCwds?: readonly string[];
  /**
   * Where literal `cd` / `pushd` / `popd` segments earlier on the same line
   * moved the shell (APRV-518, S1), or `null` when one of them cannot be
   * followed from the text. Set by {@link classifyCommand} for each segment it
   * classifies; a caller leaves it unset, which is the line's own start.
   */
  shellDir?: ShellDir | null;
  /**
   * Is an ABSOLUTE command word (`/usr/bin/cat`) the program its last path
   * part names (finding L67600, lead ruling L67606)? `src/cli/hook.ts` answers
   * from the disk (`systemProgramAt`): a file directly in a system program
   * directory by its spelling and in one by its real path, outside the
   * workspace, the gate and the user's own folders. Set, it also makes every
   * RELATIVE word holding a slash (`./cat`, `bin/cat`) the script it is,
   * unasked: where the shell stands when it runs is not read. A script's name
   * for the tables is its spelled path, which no table holds, so it answers as
   * `./foo` does. Left unset (the pure classifier, which has no disk), the
   * last path part names the program, as before. Never called for a word the
   * shell may still change by an expansion.
   *
   * The one relative form that is not a script (the lead's ruling on
   * node_modules/.bin): a package's tool spelled into a `node_modules/.bin`
   * ({@link isPackageToolSpelling}). A name the workspace-tool row holds
   * answers as main answers it; any other answers as `npx <name>` does
   * ({@link packageToolOutcome}).
   */
  programAt?: (word: string) => boolean;
  /**
   * Is a `node` script word, read from every directory the shell may stand in,
   * the gate's own CLI entry point (its real path)? `src/cli/hook.ts` answers
   * from the disk. Left unset (the pure classifier, which has no disk), the
   * entry point is recognised by its spelling alone.
   */
  gateEntry?: (script: string) => boolean;
  /**
   * Does the line itself spell a `.git` segment in an assignment's value, a
   * command substitution or a quoted string (second review, S3)? Set by
   * {@link classifyCommand} for the whole line and its inner scripts.
   */
  lineNamesGit?: boolean;
  /**
   * May the line itself turn on dot-name matching for its globs (GLOB-WRITE,
   * lead ruling L60846)? True unless the whole line is plain (an allowlist,
   * {@link lineMaySetDotglob}). Set by
   * {@link classifyCommand} for the whole line and its inner scripts; without
   * it a pattern reaches a dot-name only through an explicit leading `.`, as
   * every shell's default does.
   */
  lineSetsDotglob?: boolean;
  /**
   * What the caller read of the disk for a write-target pattern (GLOB-WRITE,
   * lead ruling L61167): the names in the directory a pattern's first globbed
   * component matches in. The core never reads the disk; the hook lists the
   * directories {@link globWriteListingDirs} names and passes the result here.
   * Without it, or for a directory it does not hold, a pattern keeps the
   * over-approximated answer.
   */
  globDisk?: GlobDisk;
  /** The line's one matcher step budget (review-b M1); set by {@link classifyCommand}, shared by nested reads. */
  globBudget?: { left: number };
  /** The plain pass: no pattern or `${…}` reading (review-b S1). Internal. */
  globPatternsOff?: boolean;
  /** Records that a pattern reading raised a segment's class (review-b S1). Internal. */
  globTracker?: { raised: boolean; parent?: boolean };
  /** The pass without the parents rule (lead ruling L61587), for the class it rides beside. Internal. */
  organParentsOff?: boolean;
  /** The values the line (and any line it sits in) assigns each variable, for the parents rule (lead ruling L62435). Internal. */
  lineAssigned?: ReadonlyMap<string, readonly string[]>;
  /** The home variables the line (or one it sits in) assigns in a segment of assignments alone ({@link homesAssignedBare}; #709's owed row, S1). Internal. */
  lineAssignedHomes?: ReadonlySet<string>;
  /** An earlier segment of the line moved the shell to a parent spelling (`cd ..`; lead ruling L62435, S2). Internal. */
  organCdParent?: boolean;
  /** The line (or one it sits in) assigns `CDPATH` (security review of the fold, 15). Internal. */
  organCdpath?: boolean;
  /** The line (or one it sits in) runs `set`, `shift` or `eval` (security review of the fold, 27). Internal. */
  organPositionalsSet?: boolean;
  /** The line (or one it sits in) declares a nameref (`declare -n`; security review of the fold, 28). Internal. */
  organNameref?: boolean;
  /**
   * The segments whose words, targets and substitution bodies the line's own
   * reading for {@link lineNamesGit} already went through (review of the
   * substitution fold, M1). Set by {@link classifyCommand}; a caller leaves
   * it unset.
   */
  spelledSegments?: WeakSet<LexSegment>;
  /**
   * This text is a substitution body of such a segment on a line that does
   * not spell `.git`, so reading it again would find nothing: the body was
   * read, as a line of its own, by that line's reading. Set only by
   * {@link classifySegment} for the substitutions it classifies, so a deep
   * nesting is read once and not once per level.
   */
  bodyAlreadyRead?: boolean;
  /**
   * How many command substitutions this text sits inside (review of the
   * substitution fold). Set by {@link classifySegment}; a caller leaves it
   * unset.
   */
  substitutionDepth?: number;
}

/** Everything a refinement needs: the binary and the words that followed it. */
interface RuleContext {
  bin: string;
  /** The command word as spelled, and whether the shell hands it over unchanged. */
  binWord: CliWord;
  /** Words after the binary, quotes already removed. */
  args: string[];
  /** The same words, each with whether the shell hands it over unchanged. */
  argWords: readonly CliWord[];
  /** Words after the binary that are not flags. */
  positionals: string[];
  /** The matched subcommand (first positional), or `null`. */
  sub: string | null;
  /**
   * Did any of those words come out of a command substitution? Its text is
   * gone by the time a rule sees it, so a rule that reads its arguments closely
   * (APRV-114's fetch refinement) needs to know that one of them is a hole.
   */
  substituted: boolean;
  /**
   * Did the segment carry a `NAME=value` assignment before the binary (or
   * before a sandbox wrapper around it)? The classifier strips assignments to
   * find the binary, so a rule never sees them; a rule whose answer rests on
   * the argv saying WHICH file runs needs to know the environment may say
   * otherwise (APRV-502: `BUN_OPTIONS='--cwd ../x'`, `NODE_OPTIONS`,
   * `PYTHONPATH`, `PYTHONSTARTUP`, `HOME`).
   */
  assigned: boolean;
  /**
   * Those assignments, verbatim (APRV-517). `git push` reads them: a `GIT_*`
   * variable or `HOME` decides which configuration the push runs under, and
   * configuration can carry a deleting refspec.
   */
  assignments: readonly string[];
  /** What the caller knows about the machine (APRV-267). Never read from here. */
  context: ClassifierContext;
}

/**
 * A refinement's answer: a class and the rule id that chose it, or a statement
 * that this invocation cannot be read at all.
 *
 * The opaque arm is APRV-283's. A refinement that returns `null` is answered
 * with the interpreter message (`runs inline source`), which is true of
 * `node -e` and false of `find … -exec`, and a refusal that misdescribes the
 * command it refuses sends the agent looking for a flag it did not pass. A
 * refinement that has its own reason states it.
 */
type Refinement = { class: string; rule: string; path?: string } | { opaque: string } | { unclassified: string };

/**
 * One row of the classification table.
 *
 * `bins` + `subs` is the match; `class` is the answer. A row with a `refine`
 * looks at the flags before answering, and declares every class it can emit in
 * `emits` so the table stays enumerable (the dogfood test reads that list).
 */
export interface CommandRule {
  /** Stable identifier, printed by `hook classify` and pinned by the fixtures. */
  id: string;
  bins: readonly string[];
  /** Match only when the first positional is one of these. */
  subs?: readonly string[];
  class: string;
  /** Additional classes a refinement may return. */
  emits?: readonly string[];
  /** Flag-sensitive answer; falls back to `class` when it returns `null`. */
  refine?: (ctx: RuleContext) => Refinement | null;
  /**
   * Match only an argv that is nothing but version or help flags (APRV-397).
   *
   * The row a binary needs when the thing being classified is the ABSENCE of a
   * subcommand: `npm --version` carries no positional, so `subs` can never
   * match it, and a row with no `subs` at all would have matched every
   * subcommand this table does not name and turned a wall of `unclassified`
   * denials into whatever class that row declared. A `probe` row matches the
   * probe shape and nothing else, so everything it does not match keeps the
   * answer it has today.
   */
  probe?: boolean;
  /**
   * Match only an argv that runs a skill script (APRV-502): allowlisted inert
   * flags, then a `skills/<skill>/scripts/<file>` path, with no word of the
   * segment carrying a command substitution and no `NAME=value` assignment
   * before the binary ({@link skillScriptArg}, {@link matchRule}).
   *
   * The same device as `probe`, for the same reason: the row is a SHAPE, and
   * an argv outside the shape must not match it at all, so `bun --cwd /etc x`
   * and `python3 -m x` keep the `unclassified` answer they have today rather
   * than being refined into some other refusal.
   */
  skillScript?: boolean;
  /**
   * Match only an argv this predicate accepts (APRV-508).
   *
   * The general form of `probe` and `skillScript`: the row is a SHAPE, and an
   * argv outside it does not match the row at all, so the segment keeps the
   * answer it had before the row existed (`unclassified`, for a binary no other
   * row names). Before the predicate is asked, a shape row is declined by a
   * substituted word (its text is a hole) and by a binary spelled with a path
   * outside the system directories ({@link isSystemBinWord}: `./date` is
   * whatever program sits in the working directory). `assignments` are the
   * `NAME=value` words in front of the binary, verbatim.
   */
  shape?: (args: readonly string[], assignments: readonly string[]) => boolean;
  /**
   * Match only an argv in the `exec.code` shape, and only when the caller
   * opened the class (APRV-510, {@link ClassifierContext.execCode},
   * {@link execCodeShape}). The `probe`, `skillScript` and `shape` device again:
   * an argv outside the shape does not match the row at all, so it keeps the
   * answer it has today.
   */
  execCode?: boolean;
}

/** Is `word` a flag rather than a positional? */
function isFlag(word: string): boolean {
  return word.startsWith("-") && word !== "-";
}

/** Does any argument match one of these exact flags? */
function hasFlag(args: readonly string[], names: readonly string[]): boolean {
  return args.some((arg) => {
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    return names.includes(name);
  });
}

/** Does any short-flag bundle (`-rf`) carry one of these letters? */
function hasShortFlag(args: readonly string[], letters: readonly string[]): boolean {
  return args.some((arg) => {
    if (!arg.startsWith("-") || arg.startsWith("--")) return false;
    const bundle = arg.slice(1);
    return letters.some((letter) => bundle.includes(letter));
  });
}

/**
 * A value the classifier cannot read: an unexpanded parameter, a glob, a home
 * shortcut. Every rule that reads one resolves to its stricter branch.
 */
function isUnknownValue(word: string): boolean {
  return word.includes("$") || word.includes("*") || word.includes("?") || word.startsWith("~");
}

/** A bare release tag: the conventional `v` plus a semantic-version-shaped value. */
const V_PREFIXED_SEMVER = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

/**
 * Does one side of a push refspec explicitly name a tag?
 *
 * The `refs/`, `tags/` and `heads/` prefixes are compared without case
 * (APRV-518): on a case-insensitive filesystem `refs/TAGS/t1` and
 * `refs/tags/t1` may name one loose file, so such a spelling is read as a tag.
 * git 2.50.1 on APFS refused `git push origin TAGS/v1`, so this costs nothing
 * there (tests/command-class-remote-config-case.test.ts).
 */
function isTagRef(name: string): boolean {
  const folded = foldNameLower(name);
  if (folded.startsWith("refs/tags/")) return true;
  if (folded.startsWith("refs/heads/")) return false;
  // APRV-518: git's ref DWIM tries `refs/<name>` first, so `tags/t1` is
  // `refs/tags/t1` wherever that tag exists (a local source always, a remote
  // destination when the remote has it).
  if (folded.startsWith("tags/")) return true;
  return V_PREFIXED_SEMVER.test(name);
}

/**
 * The branch a push destination names, the way git's ref DWIM reads it
 * (APRV-518), or `null` when it names no branch. `refs/heads/x` and `x` are
 * `x`; so is `heads/x`, because git matches a short destination against the
 * remote's refs through `refs/%s` first, and `git push origin lane:heads/main`
 * moved the remote trunk on git 2.50.1. Any other `refs/…` or `tags/…` /
 * `remotes/…` is not a branch.
 *
 * The prefixes are compared without case, like the branch name itself
 * ({@link isTrunkBranch}): on a case-insensitive filesystem a remote's loose
 * `refs/HEADS/main` and `refs/heads/main` may be one file, so
 * `lane:refs/HEADS/main` and `lane:HEADS/MAIN` read as the trunk wherever
 * their lower-case spelling does. git 2.50.1 on APFS refused the first and
 * created a branch `HEADS/MAIN` for the second, so this costs nothing there.
 */
function destinationBranch(destination: string): string | null {
  // Folded ({@link foldFileName}). The spelled word is sliced after as many
  // `/` as the matched prefix holds: the fold never makes or removes a `/`,
  // and it may drop a code point HFS+ ignores (`refs/<U+200D>heads/main`),
  // so the prefix's own length is not the spelled word's.
  const folded = foldNameLower(destination);
  if (folded.startsWith("refs/heads/")) return afterSlashes(destination, 2);
  if (folded.startsWith("refs/")) return null;
  if (folded.startsWith("heads/")) return afterSlashes(destination, 1);
  if (folded.startsWith("tags/") || folded.startsWith("remotes/")) return null;
  return destination;
}

/** `word` after its first `count` slashes (the whole tail past the last of them). */
function afterSlashes(word: string, count: number): string {
  let at = -1;
  for (let seen = 0; seen < count; seen += 1) {
    at = word.indexOf("/", at + 1);
    if (at < 0) return "";
  }
  return word.slice(at + 1);
}

/** The branch names every push reading treats as a trunk. */
const TRUNK_BRANCHES: readonly string[] = ["main", "master"];

/**
 * Is this branch a trunk? Compared without case: on a case-insensitive
 * filesystem a remote's loose `refs/heads/MAIN` is its `refs/heads/main`.
 */
function isTrunkBranch(branch: string, trunks: readonly string[]): boolean {
  const folded = foldNameLower(branch);
  return trunks.some((trunk) => foldNameLower(trunk) === folded);
}

/** Does either source or destination of this refspec explicitly name a tag? */
function isTagRefspec(refspec: string): boolean {
  const colon = refspec.indexOf(":");
  if (colon === -1) return isTagRef(refspec);
  return isTagRef(refspec.slice(0, colon)) || isTagRef(refspec.slice(colon + 1));
}

/**
 * Deleting a remote ref: its own class, never the trunk-push one (APRV-352).
 *
 * A `git push` that deletes refs was `vcs.push.main` until now, which reads as
 * "this reaches the trunk" and in a repository that samples trunk pushes
 * retrospectively means an irreversible removal proceeds unasked and is looked
 * at afterwards. It is not the same act. A push adds commits somebody can still
 * see; a deletion removes the only name an unmerged branch had, and the
 * reflog that could find it again lives on a server nobody in the session can
 * reach. The two belong on separate policy lines, and a policy that wants them
 * on one can still write `vcs.*`.
 *
 * Distinct from `vcs.history.rewrite` as well, which guards SHARED history: a
 * force push moves a ref other people have already built on. That class stays
 * exactly where it was, above this one, so a force push that also deletes is
 * still a rewrite.
 */
const REF_DELETE_CLASS = "vcs.ref.delete";

/**
 * The ref a deleting refspec names, or `null` when the refspec deletes nothing.
 *
 * `:dst` (empty source) is the deletion git documents; `src:` (empty
 * destination) is the spelling the classifier has always treated as one too,
 * and it keeps doing so rather than being narrowed here. The non-empty side is
 * the name worth showing an approver either way.
 */
function deletedRef(refspec: string): string | null {
  const colon = refspec.indexOf(":");
  if (colon === -1) return null;
  const source = refspec.slice(0, colon);
  const destination = refspec.slice(colon + 1);
  if (destination.length === 0) return source.length === 0 ? refspec : source;
  if (source.length === 0) return destination;
  return null;
}

/**
 * The facts of a `git push` its class turns on (APRV-517). Two readings of one
 * argv fill it in, and {@link refineGitPush} keeps the stricter answer.
 */
interface PushFacts {
  force: boolean;
  tags: boolean;
  remove: boolean;
  prune: boolean;
  /** Pushes every branch (`--all`, `--mirror`, a submodule push): the trunk among them. */
  all: boolean;
  refspecs: string[];
  /**
   * What a colon-less `HEAD` or `@` refspec pushes to (APRV-518). Absent: the
   * word is read as a branch of that name, which is the answer this row gave
   * before and is the floor. Present: the branch it stands for, `main` when
   * the current branch is the trunk or cannot be known.
   */
  headAs?: string;
  /**
   * Branch names that are trunks beside main and master (APRV-518): the
   * branch `refs/remotes/origin/HEAD` names, when the hook could read it.
   */
  trunks?: readonly string[];
}

/**
 * A refspec that pushes the current branch to the branch of the same name
 * (APRV-518): `HEAD` or `@` with no `:dst`. Which branch that is, is a fact
 * about the checkout, so the text alone cannot say it is not the trunk. Any
 * case, because on a case-insensitive filesystem `git push origin head`
 * resolves the file `.git/HEAD` and pushes the current branch too (git 2.50.1
 * on macOS, proven in tests/git-push-remote-config.test.ts).
 */
export function isCurrentBranchRefspec(refspec: string): boolean {
  return /^(?:head|@)$/iu.test(refspec);
}

/**
 * The reading the classifier has always made: flags by exact spelling, and
 * every non-flag word after the first a refspec. Kept as a floor beneath the
 * git-grammar reading, so no spelling classifies looser than it did.
 */
function wordPushFacts(args: readonly string[]): PushFacts {
  return {
    force: hasFlag(args, ["--force", "-f", "--force-with-lease", "--force-if-includes", "--mirror"]),
    tags: hasFlag(args, ["--tags", "--follow-tags"]),
    remove: hasFlag(args, ["--delete", "-d"]),
    prune: false,
    all: false,
    refspecs: args.filter((arg) => !isFlag(arg)).slice(1),
  };
}

/** `git push` classes, strictest first: the order {@link pushFactsClass} checks them in. */
const PUSH_CLASS_ORDER: readonly string[] = [
  "vcs.history.rewrite",
  "release.publish",
  REF_DELETE_CLASS,
  "vcs.push.main",
  "vcs.push.branch",
];

/** `git push` — force, release, deletion, trunk and branch turn on flags and refspecs. */
function pushFactsClass(facts: PushFacts): Refinement & { class: string } {
  const { refspecs } = facts;
  if (facts.force || refspecs.some((refspec) => refspec.startsWith("+"))) {
    return { class: "vcs.history.rewrite", rule: "git-push-force" };
  }
  // The tag check stays ABOVE the deletion check, deliberately. A tag is the
  // name a release was published under, and this repository's policy prices
  // `release.publish` accordingly; deleting one is a release act whichever
  // spelling removes it. Moving the deletion check up would re-label
  // `git push origin :refs/tags/v1.2.3` and a bulk form that mixes a tag in,
  // and APRV-352 asks for a class for branch deletions, not a loosening of the
  // tag surface.
  if (
    facts.tags ||
    refspecs.some(isTagRefspec) ||
    refspecs.some((word, index) => word === "tag" && index + 1 < refspecs.length)
  ) {
    return { class: "release.publish", rule: "git-push-tag" };
  }
  // `--delete` / `-d`: every refspec after the remote is a ref being removed.
  // A `--delete` naming no ref at all is a git error, and it stays in this
  // class with nothing bound rather than falling through to a push class: an
  // invocation whose targets cannot be read is the one that least deserves the
  // looser answer.
  if (facts.remove) {
    return {
      class: REF_DELETE_CLASS,
      rule: "git-ref-delete",
      ...(refspecs.length === 0 ? {} : { path: refspecs.join(" ") }),
    };
  }
  // `--prune` (APRV-517) removes every remote ref a refspec pattern no longer
  // matches. Which refs those are is a fact about the remote, so nothing is
  // bound: the refspecs are not the refs it removes.
  if (facts.prune) {
    return { class: REF_DELETE_CLASS, rule: "git-push-prune" };
  }
  if (refspecs.length === 0) {
    return { class: "vcs.push.main", rule: "git-push-implicit" };
  }
  // The colon-refspec spellings, which need no flag: `:refs/heads/x`, `:x`, and
  // a bulk form mixing several. ONE deleting refspec makes the whole command a
  // deletion, because the command's effect is the union of its refspecs and the
  // destructive half is the half a person is being asked about.
  const deleted = refspecs.map(deletedRef).filter((ref): ref is string => ref !== null);
  if (deleted.length > 0) {
    return { class: REF_DELETE_CLASS, rule: "git-ref-delete", path: deleted.join(" ") };
  }
  let sawMain = facts.all;
  // Did the trunk come ONLY from a `HEAD`/`@` that stands for it (APRV-518)?
  // Then the rule says so, and the repository-reading pass in the hook knows
  // which segments a current branch could answer.
  let headMain = false;
  const trunks = [...TRUNK_BRANCHES, ...(facts.trunks ?? [])];
  for (const refspec of refspecs) {
    const colon = refspec.indexOf(":");
    if (facts.headAs !== undefined && isCurrentBranchRefspec(refspec)) {
      const branch = destinationBranch(facts.headAs);
      if (branch !== null && isTrunkBranch(branch, trunks)) headMain = true;
      continue;
    }
    // A colon-less refspec pushes to the ref its source names, so `heads/main`
    // alone is the trunk too. A leading `+` has already answered above.
    const destination = (colon === -1 ? refspec : refspec.slice(colon + 1)).replace(/^\+/u, "");
    if (isUnknownValue(destination)) {
      sawMain = true;
      continue;
    }
    const branch = destinationBranch(destination);
    if (branch !== null && isTrunkBranch(branch, trunks)) sawMain = true;
  }
  if (sawMain) return { class: "vcs.push.main", rule: "git-push-main" };
  if (headMain) return { class: "vcs.push.main", rule: GIT_PUSH_HEAD_RULE_ID };
  return { class: "vcs.push.branch", rule: "git-push-branch" };
}

/** A `git push` whose `HEAD`/`@` may be the trunk (APRV-518). */
const GIT_PUSH_HEAD_RULE_ID = "git-push-head";

/**
 * `git push`, read twice and answered by the stricter reading (APRV-517).
 *
 * The first reading is git's own grammar ({@link parseGitPushArgv}): short
 * bundles (`-ud`), unique-prefix abbreviations (`--del`), `--prune`, the
 * values that option words consume, and the global options in front of
 * `push`. Anything that grammar cannot walk is answered without a guess: a
 * word the shell may expand, or an environment that steers git's
 * configuration, is `vcs.history.rewrite` (rule `git-push-unreadable`), the
 * strictest class this row emits, because such a word can hold `+main`,
 * `:main` or `-d`; an argv git itself would refuse, or one that names a
 * far-side program, is opaque.
 *
 * The second reading is the word scan this row has always made, kept as a
 * floor, so a command whose verdict moves only ever moves stricter. Where the
 * two agree on the class, the grammar's answer is kept: its rule and bound
 * refs are the ones git will act on.
 */
function refineGitPush(ctx: RuleContext): Refinement {
  return gitPushClass(ctx.args, ctx.assignments, ctx.substituted, { kind: "text" });
}

// ---------------------------------------------------------------------------
// What the repository says about a push (APRV-518)
// ---------------------------------------------------------------------------

/**
 * The facts of a checkout that decide what a `git push` sends when its text
 * does not (APRV-518). `src/cli/hook.ts` reads them with plumbing and hands
 * them in; this file never touches the disk.
 *
 * Four things the command line alone cannot show, each proven against git
 * 2.50.1 on a bare local remote in tests/git-push-remote-config.test.ts:
 *
 * - `remote.<name>.mirror` turns a refspec-less push to that remote into
 *   `--mirror`: every remote branch the checkout lacks is deleted and every
 *   other one is force-updated. `--tags` and `--all` do not stop it.
 * - `remote.<name>.push` is the refspec list of a refspec-less push, so
 *   `:refs/heads/x` there deletes and `+…` there forces; and a colon-less
 *   refspec on the command line (`git push origin lane`) takes its
 *   destination AND its force from the configured refspec that maps it, so
 *   `+refs/heads/lane:refs/heads/main` makes `git push origin lane` a forced
 *   update of the trunk.
 * - `HEAD` and `@` push the current branch, which may be the trunk. They do
 *   not take a configured mapping.
 * - A colon-less word naming a local tag (`git push origin t1`) publishes the
 *   tag; `push.followTags` publishes tags beside any push, and
 *   `push.recurseSubmodules` (or `submodule.recurse`) pushes submodule
 *   branches, which may be their trunks.
 */
export interface PushRepoFacts {
  /** The current branch's short name, or `null` when HEAD is detached or names no branch. */
  head: string | null;
  /** Is `head` a trunk: `main`, `master`, or the branch `refs/remotes/origin/HEAD` names? */
  headIsDefault: boolean;
  /** The branch `refs/remotes/origin/HEAD` names, or `null`; a trunk beside main and master. */
  defaultBranch: string | null;
  /**
   * Every remote configuration names a `mirror` or `push` key for, by its
   * subsection name verbatim (a URL can be one: `[remote "../r.git"]` applies
   * to `git push ../r.git`).
   */
  remotes: ReadonlyMap<string, { mirror: boolean; push: readonly string[] }>;
  /**
   * Names with a legacy `$GIT_DIR/remotes/<name>` or `branches/<name>` file.
   * Those files can carry `Push:` lines this pass does not parse, so a push
   * that may use one is read as unreadable.
   */
  legacyRemotes: readonly string[];
  /** Short names under `refs/tags/`. */
  tags: ReadonlySet<string>;
  /**
   * Short names under `refs/heads/` (APRV-518 review fold, S3). Absent: not
   * read, and no word is known to be a local branch.
   */
  branches?: ReadonlySet<string>;
  /** `push.followTags` is on. */
  followTags: boolean;
  /** `push.recurseSubmodules` (or, unset, `submodule.recurse`) pushes submodules. */
  submodules: boolean;
}

/** How much a `git push` reading may know beyond its text. */
type PushRepoView =
  /** The pure classifier: no repository, a `HEAD` may be the trunk. */
  | { kind: "text" }
  /** The hook tried and could not read the checkout the push runs in. */
  | { kind: "unreadable" }
  | {
      kind: "read";
      facts: PushRepoFacts;
      /**
       * An earlier segment on the line can create a local tag before the push
       * runs (APRV-518 review fold, S3): `git fetch` follows tags, and `git
       * tag`, `git pull` and `git remote update` can make one.
       */
      tagsMayAppear?: boolean;
    };

/** The rule a push takes when the configuration that decides it cannot be read. */
const GIT_PUSH_CONFIG_UNREADABLE_RULE = "git-push-config-unreadable";

/**
 * The rule ids the `git-push` row answers with, so the repository pass in the
 * hook can find the segments it may need to re-read.
 */
export const GIT_PUSH_RULES: readonly string[] = [
  "git-push-force",
  "git-push-tag",
  "git-ref-delete",
  "git-push-prune",
  "git-push-implicit",
  "git-push-main",
  GIT_PUSH_HEAD_RULE_ID,
  "git-push-branch",
  "git-push-unreadable",
];

/** The rule a push takes when its word may be a tag an earlier segment creates (APRV-518 review fold, S3). */
export const GIT_PUSH_NEW_TAG_RULE = "git-push-new-tag";

/** The strictest of several push answers; on a tie the earliest is kept. */
function strictestPush(candidates: readonly (Refinement & { class: string })[]): Refinement & { class: string } {
  let best = candidates[0] as Refinement & { class: string };
  for (const candidate of candidates.slice(1)) {
    if (PUSH_CLASS_ORDER.indexOf(candidate.class) < PUSH_CLASS_ORDER.indexOf(best.class)) best = candidate;
  }
  return best;
}

/**
 * `git push` under one {@link PushRepoView}. `args` are the words after the
 * `git` binary, `push` and any global options in front of it included.
 *
 * Every view keeps APRV-517's two readings (the git grammar and the old word
 * scan, stricter wins), so nothing here answers looser than the classifier
 * did before this task. What the view adds:
 *
 * - `text`: a colon-less `HEAD`/`@` may be the trunk, so it reads as one.
 * - `unreadable`: a push whose refs or remote configuration decides (no
 *   refspec, or a colon-less refspec other than `HEAD`/`@`) is
 *   `vcs.history.rewrite`, because configuration can make either a mirror or
 *   a forced update; a `HEAD`/`@` alone, which takes no configured mapping,
 *   reads as the trunk.
 * - `read`: the current branch answers `HEAD`/`@`, and mirror, configured
 *   refspecs, local tags, `push.followTags` and submodule recursion each add
 *   the class they imply.
 */
function gitPushClass(
  args: readonly string[],
  assignments: readonly string[],
  substituted: boolean,
  view: PushRepoView,
): Refinement {
  const floor = pushFactsClass(wordPushFacts(args.slice(1)));
  const split = splitGitPush(args);
  if (split === null) return { opaque: "git push: the push subcommand is not where the classifier found it" };
  const parsed = parseGitPushArgv(split.words, assignments, substituted, split.globals);
  if (!parsed.ok) {
    if (parsed.kind === "unreadable") return { class: "vcs.history.rewrite", rule: "git-push-unreadable" };
    return { opaque: parsed.detail };
  }
  const { reading } = parsed;
  const refspecs = reading.positionals.slice(1);
  const base = {
    force: reading.force,
    tags: reading.tags,
    remove: reading.remove,
    prune: reading.prune,
    all: reading.all,
    refspecs,
  };
  // Colon-less refspecs other than `HEAD`/`@`: their destination, and their
  // force, come from a configured refspec when one maps them. A deletion's
  // refs do not (`--delete x` removes `x` whatever `remote.*.push` says).
  const named = refspecs.filter((refspec) => !refspec.includes(":") && !isCurrentBranchRefspec(refspec));
  const configDecides = !reading.remove && (refspecs.length === 0 || named.length > 0);

  if (view.kind === "text") return strictestPush([pushFactsClass({ ...base, headAs: "main" }), floor]);
  if (view.kind === "unreadable") {
    if (configDecides) return { class: "vcs.history.rewrite", rule: GIT_PUSH_CONFIG_UNREADABLE_RULE };
    // The refs are on the line, but `push.followTags` (or submodule
    // recursion) may add a tag publication the configuration alone decides.
    // A push that only deletes pushes no tags.
    const pushesRefs = !reading.remove && refspecs.some((refspec) => deletedRef(refspec) === null);
    const configured: (Refinement & { class: string })[] = pushesRefs
      ? [{ class: "release.publish", rule: GIT_PUSH_CONFIG_UNREADABLE_RULE }]
      : [];
    return strictestPush([pushFactsClass({ ...base, headAs: "main" }), floor, ...configured]);
  }

  const { facts } = view;
  const remoteWord = reading.positionals[0];
  // No repository word (`git push`, `git push --repo=m`): the push may use any
  // configured remote, so every one of them is in play.
  const inPlay = remoteWord === undefined ? [...facts.remotes.keys()] : [remoteWord];
  // A legacy file is opened by its name, so on a case-insensitive filesystem
  // `git push OLD` reads `remotes/old` (git 2.50.1 on APFS deleted a remote
  // branch through it): the name is compared without case.
  const legacy =
    remoteWord === undefined
      ? facts.legacyRemotes.length > 0
      : facts.legacyRemotes.some((name) => foldNameLower(name) === foldNameLower(remoteWord));
  if (legacy) return { class: "vcs.history.rewrite", rule: GIT_PUSH_CONFIG_UNREADABLE_RULE };

  const headAs = facts.head === null || facts.headIsDefault ? "main" : `refs/heads/${facts.head}`;
  const trunks = facts.defaultBranch === null ? [] : [facts.defaultBranch];
  const candidates: (Refinement & { class: string })[] = [pushFactsClass({ ...base, headAs, trunks }), floor];
  const mirrored = inPlay.filter((name) => facts.remotes.get(name)?.mirror === true);
  if (mirrored.length > 0) {
    // A mirror push forces and deletes. With a refspec on the line git refuses
    // to run at all, which the stricter reading costs nothing to cover.
    candidates.push({ class: "vcs.history.rewrite", rule: "git-push-config-mirror", path: mirrored.join(" ") });
  }
  if (configDecides) {
    const configured = inPlay.flatMap((name) => facts.remotes.get(name)?.push ?? []);
    if (configured.length > 0) {
      const answer = pushFactsClass({
        force: false,
        tags: false,
        remove: false,
        prune: false,
        all: false,
        refspecs: [...configured],
        trunks,
      });
      candidates.push({
        class: answer.class,
        rule: "git-push-config-refspec",
        ...("path" in answer && answer.path !== undefined ? { path: answer.path } : {}),
      });
    }
  }
  // Compared without case, as the stricter reading: on a case-insensitive
  // filesystem a loose `refs/tags/v1` and `V1` may be one file. git 2.50.1 on
  // APFS refused `git push origin V1` beside a tag `v1`, so this costs nothing
  // there.
  const foldedTags = new Set([...facts.tags].map(foldNameLower));
  // The words whose SOURCE decides what kind of ref the push writes: a
  // colon-less word, and the source of a `src:dst` whose destination does not
  // start with `refs/` (git gives such a destination the kind of its source:
  // a tag source goes to `refs/tags/<dst>`; review fold, proven on git 2.50.1).
  // A source spelled from `HEAD` / `@` or under `refs/` names no tag here.
  const sourced = [
    ...named.map((refspec) => refspec.replace(/^\+/u, "")),
    ...refspecs
      .filter((refspec) => refspec.includes(":"))
      .map((refspec) => refspec.replace(/^\+/u, ""))
      .filter((refspec) => !refspec.slice(refspec.indexOf(":") + 1).startsWith("refs/"))
      .map((refspec) => refspec.slice(0, refspec.indexOf(":")))
      .filter((source) => source.length > 0 && !/^(?:head|@)(?:[~^].*)?$/iu.test(source) && !source.startsWith("refs/")),
  ];
  const localTags = sourced.filter((name) => foldedTags.has(foldNameLower(name)));
  if (localTags.length > 0) {
    candidates.push({ class: "release.publish", rule: "git-push-local-tag", path: localTags.join(" ") });
  }
  // S3: a tag an earlier segment creates is not among `facts.tags`, which were
  // read before the line ran. A source word that is no local branch may be
  // that tag; one that IS a local branch cannot be pushed if a tag of its name
  // appears (git 2.50.1 refuses an ambiguous source), so it keeps its answer.
  if (view.tagsMayAppear === true && !reading.remove) {
    const fresh = sourced.filter((name) => !(facts.branches?.has(name) ?? false));
    if (fresh.length > 0) {
      candidates.push({ class: "release.publish", rule: GIT_PUSH_NEW_TAG_RULE, path: fresh.join(" ") });
    }
  }
  if (!reading.remove && facts.followTags) {
    candidates.push({ class: "release.publish", rule: "git-push-config-tags" });
  }
  if (!reading.remove && facts.submodules) {
    candidates.push({ class: "vcs.push.main", rule: "git-push-config-submodules" });
  }
  return strictestPush(candidates);
}

/**
 * One `git push` segment re-read under what the checkout says (APRV-518).
 *
 * `segmentText` is a {@link ClassifiedSegment.text} the classifier answered
 * with one of {@link GIT_PUSH_RULES}; it is lexed again by the SAME lexer, and
 * a sandbox wrapper is opened the same way {@link classifySegment} opens it,
 * so the argv judged here is the argv the classifier judged. `facts` holds
 * one entry per directory the push may run in (the strictest answer wins),
 * and is `null` when the hook could not read one of them.
 *
 * Returns `null` when the text is not exactly one direct `git push` (the
 * caller then fails closed), and never an answer looser than the pure
 * classifier's except one: a `HEAD`/`@` the current branch shows is not the
 * trunk, which is the `vcs.push.branch` the classifier gave before APRV-518.
 */
export function gitPushSegmentClass(
  segmentText: string,
  facts: readonly PushRepoFacts[] | null,
  options: { tagsMayAppear?: boolean } = {},
): { class: string; rule: string; path?: string } | null {
  const lexed = lex(segmentText);
  if (!lexed.ok || lexed.segments.length !== 1) return null;
  const segment = lexed.segments[0] as LexSegment;
  if (segment.opaque !== null) return null;
  const words = segment.words.map((word) => word.text);
  let cursor = 0;
  while (cursor < words.length && ASSIGNMENT.test(words[cursor] as string)) cursor += 1;
  const assignments = words.slice(0, cursor);
  for (let depth = 0; depth < SANDBOX_WRAPPER_DEPTH; depth += 1) {
    const found = sandboxWrapper(words, cursor);
    if (found === null) break;
    if (found.kind === "unreadable") return null;
    cursor += found.skip;
  }
  const bin = words[cursor];
  if (bin === undefined || (pathSegments(bin).slice(-1)[0] ?? bin) !== "git") return null;
  const substituted = segment.words.slice(cursor + 1).some((word) => word.substitutions.length > 0);
  const views: PushRepoView[] =
    facts === null
      ? [{ kind: "unreadable" }]
      : facts.map((one) => ({ kind: "read", facts: one, ...(options.tagsMayAppear === true ? { tagsMayAppear: true } : {}) }));
  const answers: (Refinement & { class: string })[] = [];
  for (const view of views) {
    const answer = gitPushClass(words.slice(cursor + 1), assignments, substituted, view);
    if ("opaque" in answer || "unclassified" in answer) return null;
    answers.push(answer);
  }
  if (answers.length === 0) return null;
  const { class: cls, rule, path } = strictestPush(answers) as { class: string; rule: string; path?: string };
  return { class: cls, rule, ...(path === undefined ? {} : { path }) };
}

/**
 * The class of a delete that only removes the agent's own scratch (APRV-267).
 *
 * Every `files.delete.out_of_scope` question this repository's log held between
 * 2026-08-17 and 2026-09-05 was a lane removing its own session scratchpad or a
 * probe directory under the system temp root. Eleven were approved and two
 * expired, which is thirteen human interruptions and zero decisions: an agent
 * deleting the temp files it just made is not a decision, and pricing it at a
 * person's attention spends the audit budget SPEC.md §11 asks to protect.
 *
 * It is a sibling of `files.delete.out_of_scope` and not a replacement for it.
 * Everything that is not provably scratch keeps the old class.
 */
const SCRATCH_DELETE_CLASS = "files.delete.scratch";

// ---------------------------------------------------------------------------
// Agent harnesses (APRV-354)
// ---------------------------------------------------------------------------

/**
 * Launching an agent harness is its own class family, `harness.launch.NAME`.
 *
 * Until this, a command whose first word was `codex`, `muse`, `grok`, `claude`
 * or `cursor-agent` was `unclassified`: denied, which is fail closed and also
 * blunt. It told an approver nothing, it gave a human no class to grant through
 * the ordinary manual path, and it meant a lane could not so much as read a
 * harness version without going around the gate. The family fixes the second
 * half without touching the first: an unknown class still falls to
 * `defaults.autonomy`, so a project that adopts nothing is exactly where it was.
 *
 * ## The laundering hazard, which is why this is a class and not a table row
 *
 * A launched harness runs its own tools OUTSIDE this gate unless that harness's
 * own adapter is installed and attested. So a grant of `harness.launch.codex`
 * authorizes the LAUNCH and nothing the launched session then does — every
 * file it writes, every command it runs and every request it makes happens
 * where this runtime cannot see it. A policy that made the family autonomous
 * would have written itself out of the gate in one line, which is why SPEC.md
 * §7 says the family is never inferred autonomous and why the reference
 * proposal holds it at `manual`. The blessed Codex entry point is the confined
 * `approval codex start` (APRV-325.3), which keeps its own class.
 *
 * ## Muse, which carries a second hazard
 *
 * A Muse Code model id ending `-contributor` trades price for permission to
 * train on prompts and completions, so running one over real code shares that
 * code. Carter has ruled that Muse must never run with a Contributor model
 * selected. The classifier cannot enforce that — the model is a self-reported
 * argument, and a session may select one in its own UI where no command line
 * shows it — so it does the one thing a classifier honestly can: it BINDS the
 * `--model` value where it appears and gives a contributor value its own rule
 * id, so a prompt and a policy can both see it. This may only ever RAISE
 * scrutiny. A `-standard` id, or no `--model` at all, returns the ordinary rule
 * id and changes nothing, because a self-reported field that could lower
 * scrutiny is a field an agent would learn to write (SPEC.md §11.1 invariant 4).
 *
 * ## Where the family's name lives
 *
 * {@link HARNESS_LAUNCH_PREFIX} is `core/policy-match.ts`'s, not this file's,
 * and is imported rather than repeated. Two enforcement paths refuse a launch
 * that no policy rule names (`harnessLaunchNeedsRule`), and a second spelling of
 * the prefix is the shape of bug that closes one of those doors and leaves the
 * other open.
 */

/** The rule id prefix, so a reader can tell a launch row from a probe. */
const HARNESS_LAUNCH_RULE_PREFIX = "harness-launch-";

/**
 * A lookup table with no prototype, frozen. The tables built with it are
 * indexed by a word of the command (a program, a package spec, an option
 * name), so a lookup may answer only for an entry written in the table:
 * `toString` or `constructor` is no package, program or option of theirs.
 */
function ownTable<T>(entries: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

/**
 * Harness binaries, by BASENAME, to the name their class carries.
 *
 * Basenames, because that is what {@link classifySegment} derives before any
 * rule sees a command, and it is what makes `/opt/homebrew/bin/codex`,
 * `~/.local/bin/muse` and `$HOME/.local/bin/muse` all land here without this
 * table knowing anything about where a binary lives. A spelling the basename
 * derivation cannot see through — `$MUSE_BIN`, a wrapper script of another
 * name — is `unclassified`, which is the answer it had before and the answer it
 * should keep.
 *
 * `cursor-agent` carries the name `cursor` so the class reads
 * `harness.launch.cursor` beside the `cursor` adapter and the `.cursor/`
 * protected paths. `gemini` is deliberately absent: APRV-354 names five
 * harnesses, `gemini update` keeps its `deps.upgrade` row above this one, and a
 * bare `gemini` stays `unclassified` until somebody makes that its own decision.
 */
const HARNESS_BINS: Readonly<Record<string, string>> = ownTable({
  codex: "codex",
  muse: "muse",
  grok: "grok",
  claude: "claude",
  "cursor-agent": "cursor",
  // APRV-398. `hermes` is the console script Hermes Agent installs, and the
  // harness kind and the binary share one spelling, so the class reads
  // `harness.launch.hermes` beside the `hermes` adapter and the `.hermes/`
  // protected paths with no name mapping in between.
  hermes: "hermes",
});

/**
 * Package specs a package runner may name, EXACTLY, to the same harness names.
 *
 * Exact, and the exactness is the rule: `npx codex-helper` is not a codex
 * launch, and a substring match that said it was would let any package whose
 * name happens to contain a harness's take a class it did not earn. A spec this
 * table does not know keeps whatever class the runner already had.
 */
const HARNESS_PACKAGES: Readonly<Record<string, string>> = ownTable({
  codex: "codex",
  "@openai/codex": "codex",
  claude: "claude",
  "@anthropic-ai/claude-code": "claude",
  "cursor-agent": "cursor",
  muse: "muse",
  grok: "grok",
  // APRV-398. Hermes Agent is a Python distribution, so a package runner is not
  // how it is launched; the entries exist for the same reason the `muse` and
  // `grok` ones do, which is that a spec this table does not know keeps
  // whatever class the runner already had, and a spec it does know cannot be
  // spelled around the direct row.
  hermes: "hermes",
  "hermes-agent": "hermes",
});

/**
 * Argv that starts nothing: a version or help probe.
 *
 * A probe prints a string and exits, so it is a read, and reading a harness's
 * own version is exactly what a session needs to be able to do without a
 * prompt. `help` counts only as the WHOLE argv: `codex help` prints usage,
 * while `codex help me refactor this` is a session.
 */
const HARNESS_PROBE_FLAGS: readonly string[] = ["--version", "-V", "--help", "-h"];

/** The probe's rule id and class. A probe starts no session, so it reads. */
const HARNESS_PROBE_RULE = "harness-probe";
const HARNESS_PROBE_CLASS = "read.shell";

/** The rule id a Muse launch takes when its `--model` names a Contributor model. */
const MUSE_CONTRIBUTOR_RULE = "harness-launch-muse-contributor";

/**
 * The suffix that marks a Muse model as training on what it is shown.
 *
 * Exported since APRV-350 so the hook adapter's contributor guard and this
 * classifier's `harness.launch.muse` refinement test the SAME mark. Two
 * spellings of "which models are unsafe" would drift, and the direction they
 * drift in is the one where a launch is refused and a tool call is not.
 */
export const CONTRIBUTOR_SUFFIX = "-contributor";

/** The `--model` value in either spelling, or `null` when none is written. */
function harnessModel(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--model") {
      const value = args[index + 1];
      return value === undefined || isFlag(value) ? null : value;
    }
    if (arg.startsWith("--model=")) return arg.slice("--model=".length);
  }
  return null;
}

/**
 * The harness a package spec names, version suffix stripped, or `null`.
 *
 * `@openai/codex@0.152.1` is the scoped case the split has to get right: the
 * `@` that opens a scope is not the `@` that opens a version.
 */
function harnessPackage(spec: string): string | null {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  const bare = at === -1 ? spec : spec.slice(0, at);
  return HARNESS_PACKAGES[bare] ?? null;
}

/**
 * One harness invocation, given its name and the argv that follows its identity.
 *
 * Shared by the direct rows and the package-runner refinement, so a launch
 * spelled `npx @openai/codex exec` answers exactly as `codex exec` does. The
 * argv is bound to `path`: the segment's own `text` carries the command as
 * written, and `path` carries the part the class is ABOUT, which is what lets a
 * channel name it without re-parsing the line.
 */
function harnessRefinement(name: string, args: readonly string[]): Refinement {
  if (
    args.length === 1 &&
    (HARNESS_PROBE_FLAGS.includes(args[0] as string) || args[0] === "help")
  ) {
    return { class: HARNESS_PROBE_CLASS, rule: HARNESS_PROBE_RULE };
  }
  // Anything else is a session. A probe flag beside other arguments is NOT a
  // probe here: the classifier cannot know which of the two the binary will
  // honour, and the stricter reading of an ambiguous harness invocation is the
  // one that assumes a session started.
  const model = name === "muse" ? harnessModel(args) : null;
  const contributor = model !== null && model.toLowerCase().endsWith(CONTRIBUTOR_SUFFIX);
  return {
    class: `${HARNESS_LAUNCH_PREFIX}${name}`,
    rule: contributor ? MUSE_CONTRIBUTOR_RULE : `${HARNESS_LAUNCH_RULE_PREFIX}${name}`,
    ...(args.length === 0 ? {} : { path: args.join(" ") }),
  };
}

/** `codex …`, `muse …`, `grok …`, `claude …`, `cursor-agent …`. */
function refineHarness(ctx: RuleContext): Refinement {
  const name = HARNESS_BINS[ctx.bin];
  // Unreachable through the table, which matches on these basenames; a defensive
  // arm rather than a silent wrong class if a row is ever edited apart from the
  // table it is generated from.
  if (name === undefined) {
    return { opaque: `${ctx.bin} is an agent harness this table cannot name` };
  }
  if (name === "hermes") {
    const organWrite = hermesOrganWrite(ctx.args);
    if (organWrite !== null) return organWrite;
  }
  return harnessRefinement(name, ctx.args);
}

/** The rule id a `hermes` subcommand that rewrites the home's organs takes (APRV-511). */
const HERMES_ORGAN_WRITE_RULE = "hermes-organ-write";

/**
 * `hermes` subcommands that rewrite the gate's organs, each with the verbs that
 * only read (APRV-511), read off Hermes v2026.9.24's parsers and dispatchers. A
 * verb not on the read list is the write, so a verb a later Hermes adds is
 * assumed to change something. `bare` is what the group does with no verb:
 * `hermes config` shows the configuration and `hermes hooks` prints usage, while
 * bare `hermes plugins` opens the interactive enable/disable toggle.
 *
 * - `plugins` installs, updates, removes, enables and disables code under
 *   `$HERMES_HOME/plugins/` and the `plugins.enabled`/`disabled` lists in
 *   `config.yaml`; `pack install` does the same in bulk.
 * - `config` `set`/`unset`/`edit`/`migrate` rewrite `config.yaml`.
 * - `hooks` `revoke` (`remove`, `rm`) rewrites the consent allowlist.
 * - `update` rewrites `$HERMES_HOME/hermes-agent/`, and `uninstall` removes it.
 *
 * A write through the CLI is the same act as the file write it performs, so it
 * takes the same class, `policy.core`. On an Agent Village box the overlay
 * installs and enables plugins at provisioning, outside any hooked tool call.
 * Every other subcommand keeps `harness.launch.hermes`.
 */
const HERMES_ORGAN_SUBCOMMANDS: Readonly<Record<string, { reads: readonly string[]; bare: "read" | "write" }>> = {
  plugins: {
    reads: ["search", "browse", "validate", "list", "ls", "capabilities", "doctor", "compat", "show", "info"],
    bare: "write",
  },
  config: { reads: ["show", "get", "path", "env-path", "check"], bare: "read" },
  hooks: { reads: ["list", "ls", "test", "doctor"], bare: "read" },
  update: { reads: [], bare: "write" },
  uninstall: { reads: [], bare: "write" },
};

/**
 * The `policy.core` answer for a `hermes` argv that rewrites an organ, or
 * `null` for every other argv (APRV-511).
 *
 * The classifier does not know which of Hermes's flags take a value, so a word
 * directly after a flag written without `=` may be that flag's value, and every
 * reading below that depends on such a word resolves to the write:
 *
 * - The subcommand is the first word that is not a flag, skipping a word that
 *   directly follows a flag (`hermes -p work plugins install x`). A group word
 *   in that position is still taken as the group, the stricter reading.
 * - The verb is the first word after the group that is not a flag. When it
 *   directly follows a flag (`hermes plugins --source list install x`, where
 *   `list` may be the value), the verb is unknown and the answer is the write.
 * - A help request (`--help`, `-h`) keeps the earlier answer only as a flag in
 *   its own right: argparse prints usage and exits before any handler runs. It
 *   is not honoured when it directly follows a flag (`hermes plugins install
 *   --name --help`, where it may be the value), nor after `--`.
 * - An end-of-options `--` anywhere in the argv makes every later word a
 *   positional to the real CLI (`hermes plugins install x -- --help` installs),
 *   so an organ group's argv carrying one is the write, whatever else it says,
 *   and so is an organ group word after a leading `--` (`hermes -- plugins
 *   install x`), which argparse still dispatches to the subcommand.
 *
 * `hermes plugins --help install x` is a read: the `plugins` parser meets
 * `--help` before the verb and exits with usage.
 */
function hermesOrganWrite(args: readonly string[]): Refinement | null {
  const write: Refinement = { class: "policy.core", rule: HERMES_ORGAN_WRITE_RULE, path: args.join(" ") };
  /** Could `args[index]` be the value of the flag before it? */
  const mayBeValue = (index: number): boolean => {
    const previous = index === 0 ? undefined : args[index - 1];
    return previous !== undefined && previous.startsWith("-") && previous !== "--" && !previous.includes("=");
  };
  let at = -1;
  for (const [index, arg] of args.entries()) {
    if (arg === "--") {
      // argparse still hands a subcommand word after `--` to its subparsers
      // (`hermes -- plugins install x`), so an organ group there is the write.
      return args.slice(index + 1).some((word) => Object.hasOwn(HERMES_ORGAN_SUBCOMMANDS, word)) ? write : null;
    }
    if (arg.startsWith("-")) continue;
    if (Object.hasOwn(HERMES_ORGAN_SUBCOMMANDS, arg)) {
      at = index;
      break;
    }
    if (mayBeValue(index)) continue;
    return null;
  }
  if (at === -1) return null;
  if (args.includes("--")) return write;
  const helped = args.some((arg, index) => (arg === "--help" || arg === "-h") && !mayBeValue(index));
  if (helped) return null;
  const spec = HERMES_ORGAN_SUBCOMMANDS[args[at] as string] as { reads: readonly string[]; bare: "read" | "write" };
  const verbAt = args.findIndex((arg, index) => index > at && !arg.startsWith("-"));
  if (verbAt === -1) return spec.bare === "read" ? null : write;
  if (mayBeValue(verbAt)) return write;
  const verb = args[verbAt] as string;
  if (spec.reads.includes(verb)) return null;
  // `plugins pack` writes only in its `install` form.
  if (args[at] === "plugins" && verb === "pack") {
    const formAt = args.findIndex((arg, index) => index > verbAt && !arg.startsWith("-"));
    const form = formAt === -1 ? undefined : args[formAt];
    if ((form === "show" || form === "export") && !mayBeValue(formAt)) return null;
  }
  return write;
}

/**
 * `npx`, `tsx`, `tsc`, … — unchanged, except a package runner naming a harness.
 *
 * `npx @openai/codex` starts the same session `codex` starts, and before this
 * it was `files.write.workspace`: the looser of the two answers, reachable by
 * typing four extra characters. The refinement is deliberately narrow — only
 * `npx`, only an EXACT package spec, and everything else returns the row's own
 * answer byte for byte, which is what keeps this from being a widening of the
 * workspace-tool row. The one other change is stricter only: a shell string
 * npx itself would run is refused ({@link runnerRefusal}).
 */
function refineWorkspaceTool(ctx: RuleContext): Refinement {
  const unchanged: Refinement = { class: "files.write.workspace", rule: "workspace-tool" };
  if (ctx.bin !== "npx") return unchanged;
  // A shell string npx itself would run is refused; the gate's own package
  // run through npx is read by {@link gateBesideFor}, beside this answer.
  const refused = runnerRefusal("npx", [], ctx.argWords);
  if (refused !== null) return refused;
  const index = ctx.args.findIndex((arg) => !isFlag(arg));
  if (index === -1) return unchanged;
  const name = harnessPackage(ctx.args[index] as string);
  if (name === null) return unchanged;
  return harnessRefinement(name, ctx.args.slice(index + 1));
}

/** The five generated harness rows, one per binary, sharing one refinement. */
const HARNESS_RULES: readonly CommandRule[] = Object.entries(HARNESS_BINS).map(([bin, name]) => ({
  id: `${HARNESS_LAUNCH_RULE_PREFIX}${name}`,
  bins: [bin],
  class: `${HARNESS_LAUNCH_PREFIX}${name}`,
  // APRV-511: `hermes plugins install` and its kin rewrite the home's organs.
  emits: name === "hermes" ? [HARNESS_PROBE_CLASS, "policy.core"] : [HARNESS_PROBE_CLASS],
  refine: refineHarness,
}));

/**
 * Is `candidate` a STRICT descendant of `root`? Both are compared by path
 * segment, so `/private/tmpfoo` is not under `/private/tmp` and a root is never
 * under itself: deleting the temp root wholesale is not tidying up.
 *
 * Pure segment matching, like every other path test in this file. The caller
 * has already resolved both sides (see {@link ClassifierContext}).
 */
function isUnderRoot(candidate: string, root: string): boolean {
  const want = pathSegments(root);
  const have = pathSegments(candidate);
  if (want.length === 0) return false;
  if (have.length <= want.length) return false;
  return want.every((segment, index) => segment === have[index]);
}

/**
 * Does every one of these targets sit strictly under a scratch root?
 *
 * Four ways to say no, and each is a fail-closed branch rather than a filter:
 * an empty target list (an `rm` with only flags is not a delete this rule can
 * vouch for), a relative path (its meaning depends on a working directory the
 * classifier does not have), a `..` segment or an unreadable value (either can
 * leave the root after expansion), and a path under no root at all. ALL targets
 * must pass, because the class describes the command and a command that removes
 * one scratch file and one real one is not a scratch delete.
 */
function allTargetsAreScratch(
  targets: readonly string[],
  roots: readonly string[],
): boolean {
  if (targets.length === 0 || roots.length === 0) return false;
  for (const target of targets) {
    if (!target.startsWith("/")) return false;
    if (isUnknownValue(target)) return false;
    if (pathSegments(target).includes("..")) return false;
    if (!roots.some((root) => isUnderRoot(target, root))) return false;
  }
  return true;
}

// ===========================================================================
// Read scope (read.file.out_of_scope, APRV-347)
// ===========================================================================

/** The rule id for a read whose ABSOLUTE target sits outside every root. */
export const READ_OUT_OF_SCOPE_RULE = "read-out-of-scope";

/** The rule id for a read target whose expansion the text cannot show. */
export const READ_UNREADABLE_TARGET_RULE = "read-unreadable-path";

/**
 * The first target of this read command that the TEXT places outside every
 * root, or `null` when nothing here settles it.
 *
 * `null` covers three different situations on purpose, and all three are
 * handed on rather than decided: the binary is not a scoped reader, every
 * target is provably inside a root, or a target is relative (or carries `..`)
 * and therefore means nothing without a working directory. The last of those
 * is the common case, and it is why the hook's second pass exists.
 */
function escapedReadTarget(
  bin: string,
  positionals: readonly string[],
  args: readonly string[],
  roots: readonly string[],
): { path: string; rule: string } | null {
  const targets = readTargetsOf(bin, positionals, args);
  if (targets === null) return null;
  for (const target of targets) {
    switch (readTargetVerdict(target, roots)) {
      case "out-of-scope":
        return {
          path: target,
          rule: isUnreadableTarget(target)
            ? READ_UNREADABLE_TARGET_RULE
            : READ_OUT_OF_SCOPE_RULE,
        };
      case "in-scope":
      case "needs-disk":
        break;
    }
  }
  return null;
}

/**
 * The first `<` target the text places outside every root, or `null`
 * (APRV-522, S2). The same verdict a positional read target gets: a `<` opens
 * its target for reading, so a reader fed a file through `<` reads the file
 * it would read named as a positional. A relative target is `needs-disk` and is left to the
 * hook's disk pass, as a relative positional is.
 */
function redirectReadEscape(
  readTargets: readonly string[],
  roots: readonly string[],
): { path: string; rule: string } | null {
  for (const target of readTargets) {
    if (readTargetVerdict(target, roots) === "out-of-scope") {
      return {
        path: target,
        rule: isUnreadableTarget(target) ? READ_UNREADABLE_TARGET_RULE : READ_OUT_OF_SCOPE_RULE,
      };
    }
  }
  return null;
}

/** `rm` — everything outside the workspace, and every unreadable path, is manual. */
function refineRm(ctx: RuleContext): Refinement {
  const recursive =
    hasFlag(ctx.args, ["--recursive"]) || hasShortFlag(ctx.args, ["r", "R"]);
  // APRV-267, checked first because it is the narrowest branch: every target
  // strictly under a root the CALLER resolved, with no `..` and nothing the
  // text cannot read. The symlink and git-checkout halves of the rule need the
  // disk and live in `src/cli/hook.ts`, which can only tighten this answer back
  // to `files.delete.out_of_scope`; a caller that passes no roots never reaches
  // this branch at all.
  if (allTargetsAreScratch(ctx.positionals, ctx.context.scratchRoots ?? [])) {
    return { class: SCRATCH_DELETE_CLASS, rule: "rm-scratch" };
  }
  for (const path of ctx.positionals) {
    if (path.startsWith("/")) return { class: "files.delete.out_of_scope", rule: "rm-absolute" };
    if (pathSegments(path).includes("..")) {
      return { class: "files.delete.out_of_scope", rule: "rm-parent" };
    }
    if (isUnknownValue(path)) {
      return { class: "files.delete.out_of_scope", rule: "rm-unreadable-path" };
    }
    if (recursive && (path === "." || path === "..")) {
      return { class: "files.delete.out_of_scope", rule: "rm-recursive-root" };
    }
  }
  return { class: "files.write.workspace", rule: "rm-workspace" };
}

// ---------------------------------------------------------------------------
// git global options (APRV-520)
// ---------------------------------------------------------------------------

/**
 * The git global options that take a value, read from git 2.50.1's
 * `handle_options` table (the options git(1) lists between `git` and
 * `<command>`, plus the undocumented `--shallow-file`; the strings are in the
 * installed binary). The separate spelling consumes the NEXT argv word, so the
 * first positional this classifier reads is that value and not the subcommand:
 * `git -C status push --force origin main` is a force push in the directory
 * `status`, and it classified as `read.shell`. The `=`-joined long spellings
 * shift nothing, but they repoint the repository, its configuration or (for
 * `--exec-path=`) the directory git runs its helpers and hooks from, which is
 * the same question this table answers for the separate spelling: what does
 * the command act on? So every one of them leaves the segment `unclassified`,
 * which the hook refuses (`hook-unclassified`, in every mode, an open window
 * included), rather than this classifier re-deriving the subcommand.
 * `--super-prefix` is gone from git 2.50 and kept here because an older git
 * still consumes its value.
 */
const GIT_VALUE_GLOBALS: readonly string[] = [
  "-C",
  "-c",
  "--config-env",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--attr-source",
  "--shallow-file",
];

/** The `=`-joined long spellings git accepts for a value-taking global. */
const GIT_JOINED_VALUE_GLOBALS: readonly string[] = [
  "--config-env=",
  "--git-dir=",
  "--work-tree=",
  "--namespace=",
  "--super-prefix=",
  "--attr-source=",
  "--exec-path=",
];

/**
 * The git global options that take no value, exactly as git 2.50.1 spells
 * them (no prefix abbreviation: git compares each one whole). Each is skipped
 * as it was before APRV-520. `--html-path`, `--man-path`, `--info-path`, a bare
 * `--exec-path` and `--list-cmds=` print and exit before any subcommand runs,
 * so reading on past them only ever answers stricter than git behaves.
 */
const GIT_ZERO_VALUE_GLOBALS: readonly string[] = [
  "-p",
  "--paginate",
  "-P",
  "--no-pager",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--bare",
  "--literal-pathspecs",
  "--no-literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-advice",
  "--html-path",
  "--man-path",
  "--info-path",
  "--exec-path",
];

/**
 * The options at which git stops reading globals: it runs `git version` or
 * `git help` with the rest of the line as that command's arguments. Left to
 * the handling they had before APRV-520.
 */
const GIT_GLOBALS_END: readonly string[] = ["-h", "--help", "-v", "--version"];

/**
 * Why the git global options in front of the subcommand leave this segment
 * `unclassified`, or `null` when they do not (APRV-520). Only the words before
 * the first non-flag word are globals; after it they belong to the subcommand
 * (`git commit -C <commit>` is the commit's own option).
 */
function gitGlobalRefusal(args: readonly string[]): string | null {
  for (const word of args) {
    if (!isFlag(word) || GIT_GLOBALS_END.includes(word)) return null;
    if (GIT_ZERO_VALUE_GLOBALS.includes(word) || word.startsWith("--list-cmds=")) continue;
    if (GIT_VALUE_GLOBALS.includes(word)) {
      return `no rule for git ${word} <value>: the global option takes the next word as its value, so the first positional is not the subcommand`;
    }
    const joined = GIT_JOINED_VALUE_GLOBALS.find((prefix) => word.startsWith(prefix));
    if (joined !== undefined) {
      return `no rule for git ${joined}<value>: the global option repoints what the subcommand acts on`;
    }
    return `no rule for the git global option ${word}: an option this classifier does not know may take the next word as its value`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Environment assignments in front of git (APRV-521)
// ---------------------------------------------------------------------------

/**
 * The `NAME=value` words that may stand in front of `git`, compared as whole
 * words (APRV-521). A CLOSED list: any other assignment in front of `git`
 * leaves the segment `unclassified`, because git(1)'s ENVIRONMENT section is
 * mostly variables that run a program (`GIT_PAGER`, `GIT_EDITOR`,
 * `GIT_SEQUENCE_EDITOR`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`,
 * `GIT_EXTERNAL_DIFF`), repoint the repository (`GIT_DIR`, `GIT_WORK_TREE`,
 * `GIT_COMMON_DIR`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`,
 * `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_NAMESPACE`,
 * `GIT_CEILING_DIRECTORIES`, `GIT_DISCOVERY_ACROSS_FILESYSTEM`), redirect the
 * configuration (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`,
 * `GIT_CONFIG_NOSYSTEM`, and git-config(1)'s `GIT_CONFIG_COUNT`,
 * `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>`; `GIT_CONFIG_PARAMETERS` is the
 * internal carrier of `-c`), move the helper directory (`GIT_EXEC_PATH`), or
 * write a file (`GIT_TRACE*=<absolute path>` appends to it). `GIT_PAGER=evil
 * git log` ran `evil` and classified `read.shell`.
 *
 * Each entry below can only remove a program git would otherwise run, or
 * swap it for a no-op, and none names a path, a repository or configuration:
 *
 * - `GIT_TERMINAL_PROMPT=0`: git(1), "If this Boolean environment variable is
 *   set to false, git will not prompt on the terminal". It silences a prompt.
 * - `GIT_PAGER=cat`: git(1), "If it is set to an empty string or to the value
 *   "cat", Git will not launch a pager". No program runs.
 * - `PAGER=cat`: git(1) GIT_PAGER "overrides $PAGER", and the same `cat` test
 *   applies to whichever source supplied the pager. Where `GIT_PAGER` or
 *   `core.pager` is set, that pager runs with or without this word.
 * - `GIT_EDITOR=true`, `GIT_EDITOR=:`: git(1) GIT_EDITOR "overrides $EDITOR and
 *   $VISUAL". git skips the editor outright for `:` and runs the no-op `true`
 *   otherwise, so the file is left as git wrote it. `GIT_SEQUENCE_EDITOR`
 *   still outranks it for a rebase todo list, exactly as without the word.
 * - `EDITOR=true`, `EDITOR=:`, `VISUAL=true`, `VISUAL=:`: the fallbacks below
 *   `GIT_EDITOR` and `core.editor`, set to the same no-ops. These four and the
 *   two above are APRV-433's (#648) harmless-assignment list, kept equal so a
 *   spelling that list judges local is not refused here first.
 *
 * {@link isHarmlessGitAssignment} also admits the locale and the zone with a
 * plain value. git(1) names neither: git reads them only through the C library
 * (`setlocale`, `localtime`), and a value with no `/` and no `..` is looked up
 * inside the system's locale or zone database, never as a file the agent
 * chose. `LANGUAGE` is left out (git(1) does not name it either, and its
 * colon list is read by gettext).
 */
const GIT_HARMLESS_ASSIGNMENTS: readonly string[] = [
  "GIT_TERMINAL_PROMPT=0",
  "GIT_PAGER=cat",
  "PAGER=cat",
  "GIT_EDITOR=true",
  "GIT_EDITOR=:",
  "EDITOR=true",
  "EDITOR=:",
  "VISUAL=true",
  "VISUAL=:",
];

/** The locale variables, POSIX's and glibc's, admitted with a plain value. */
const GIT_LOCALE_NAMES: readonly string[] = [
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_ADDRESS",
  "LC_IDENTIFICATION",
  "LC_MEASUREMENT",
  "LC_NAME",
  "LC_PAPER",
  "LC_TELEPHONE",
];

/** A locale name (`C`, `POSIX`, `C.UTF-8`, `en_US.UTF-8`, `sr_RS@latin`), never a path. */
const PLAIN_LOCALE = /^[A-Za-z][A-Za-z0-9_@.-]*$/u;

/**
 * May this assignment word stand in front of `git` without changing what the
 * subcommand runs, reads or writes ({@link GIT_HARMLESS_ASSIGNMENTS})? A word
 * carrying a command substitution never may: its value is not in the text.
 */
function isHarmlessGitAssignment(word: LexWord): boolean {
  if (word.substitutions.length > 0) return false;
  const text = word.text;
  // Only the plain `NAME=value` spelling ({@link PLAIN_ASSIGNMENT}).
  if (!PLAIN_ASSIGNMENT.test(text)) return false;
  if (GIT_HARMLESS_ASSIGNMENTS.includes(text)) return true;
  const equals = text.indexOf("=");
  if (equals <= 0) return false;
  const name = text.slice(0, equals);
  const value = text.slice(equals + 1);
  if (name === "TZ") return isZoneValue(value);
  if (GIT_LOCALE_NAMES.includes(name)) return PLAIN_LOCALE.test(value) && !value.includes("..");
  return false;
}

/**
 * Why the assignments in front of `git` leave the segment `unclassified`, or
 * `null` when every one is harmless (APRV-521).
 */
function gitAssignmentRefusal(prefix: readonly LexWord[]): string | null {
  const word = prefix.find((candidate) => !isHarmlessGitAssignment(candidate));
  if (word === undefined) return null;
  return `no rule for ${assignmentHead(word.text)}… in front of git: an environment assignment can run a program, repoint the repository or its configuration, or write a file`;
}

/**
 * Is this a variable git, or a program git starts (its pager, editor, ssh,
 * askpass helper, hooks), reads to pick a program, a library, a repository,
 * configuration or a file to write (APRV-521)? Read by the command-line scan
 * ({@link gitEnvironmentWrite}) and the bare-assignment rule, where a value
 * reaches git only if the name was already exported: so the scan is bounded
 * to these names, and an ordinary script variable (`b=$(git branch
 * --show-current); git push origin "$b"`) is left alone. In front of `git`
 * itself no name is trusted: {@link gitAssignmentRefusal} is a closed list.
 */
function isGitInheritedName(name: string): boolean {
  if (/^(?:GIT_|XDG_|LESS|LC_|LD_|DYLD_)/u.test(name)) return true;
  return [
    "PAGER",
    "EDITOR",
    "VISUAL",
    "LV",
    "HOME",
    "PATH",
    "TMPDIR",
    "SSH_ASKPASS",
    "BASH_ENV",
    "ENV",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TZDIR",
    "LOCPATH",
    "GCONV_PATH",
    "GNUPGHOME",
  ].includes(name);
}

/** The builtins that set or export a variable named in their arguments. */
const SHELL_SETTING_BUILTINS: readonly string[] = ["export", "declare", "typeset", "readonly", "local"];

/**
 * POSIX's special builtins: an assignment in front of one persists in the
 * shell (in `sh` and in bash's POSIX mode) rather than reaching that command
 * alone.
 */
const POSIX_SPECIAL_BUILTINS: readonly string[] = [
  ":",
  ".",
  "break",
  "continue",
  "eval",
  "exec",
  "exit",
  "export",
  "readonly",
  "return",
  "set",
  "shift",
  "times",
  "trap",
  "unset",
];

/**
 * `${NAME=word}` and `${NAME:=word}` assign NAME in the shell that expands
 * them, and so do `${NAME[i]=word}` and `${NAME[i]:=word}` (review-b N2).
 */
const PARAMETER_ASSIGNMENT = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?:?=/u;

/**
 * The first variable git could inherit ({@link isGitInheritedName}) that this
 * command line's own shell sets to something other than a harmless value, or
 * `null` (APRV-521). Counted: a bare `NAME=value` (it reaches every later
 * command when NAME is already exported), an assignment in front of a POSIX
 * special builtin, the arguments of `export`, `declare`, `typeset`, `readonly`
 * and `local` (a bare `export NAME` exports a value the text does not show),
 * `printf -v NAME`, and `${NAME=word}` / `${NAME:=word}` in any word.
 *
 * The whole line is read, not just the part before a `git` segment: a loop
 * body runs again after its own later assignments. A subshell or a pipeline
 * stage that keeps its assignment to itself is counted too, which only ever
 * refuses more.
 *
 * APRV-540: the same scan reads a reader's steering names when handed
 * {@link isReaderSteeringName} and {@link isHarmlessReaderAssignment}.
 */
function gitEnvironmentWrite(
  segments: readonly LexSegment[],
  inherited: (name: string) => boolean = isGitInheritedName,
  harmless: (word: LexWord) => boolean = isHarmlessGitAssignment,
): string | null {
  const nameOf = assignedName;
  for (const segment of segments) {
    const words = segment.words;
    let cursor = 0;
    while (cursor < words.length && ASSIGNMENT.test((words[cursor] as LexWord).text)) cursor += 1;
    const binWord = words[cursor];
    const base = binWord === undefined ? null : (pathSegments(binWord.text).slice(-1)[0] ?? binWord.text);
    if (base === null || POSIX_SPECIAL_BUILTINS.includes(base)) {
      for (const word of words.slice(0, cursor)) {
        if (inherited(nameOf(word.text)) && !harmless(word)) return nameOf(word.text);
      }
    }
    if (base !== null && SHELL_SETTING_BUILTINS.includes(base)) {
      for (const word of words.slice(cursor + 1)) {
        if (isFlag(word.text)) continue;
        const name = nameOf(word.text);
        // The name as written, subscript included: `a[$x]` is not a name the text settles.
        const written = word.text.includes("=") ? word.text.slice(0, word.text.indexOf("=")) : word.text;
        if (/[$`]/u.test(written)) return name;
        if (inherited(name) && !harmless(word)) return name;
      }
    }
    if (base === "printf") {
      const args = words.slice(cursor + 1).map((word) => word.text);
      for (let at = 0; at < args.length; at += 1) {
        const arg = args[at] as string;
        if (arg === "--") break;
        const name = arg === "-v" ? args[at + 1] : arg.startsWith("-v") ? arg.slice(2) : undefined;
        if (name === undefined) continue;
        const bare = name.replace(/\[.*$/su, "");
        if (/[$`]/u.test(bare) || inherited(bare)) return bare;
      }
    }
    for (const word of [...words, ...segment.redirects.map((redirect) => redirect.target)]) {
      const match = PARAMETER_ASSIGNMENT.exec(word.text);
      if (match !== null && inherited(match[1] as string)) return match[1] as string;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Environment assignments in front of a reader (APRV-540)
// ---------------------------------------------------------------------------

/** A presence or Boolean switch: a short word of letters and digits, or nothing. */
const SWITCH_VALUE = /^[A-Za-z0-9]{0,16}$/u;

/**
 * The names admitted in front of a reader beyond git's list (APRV-540), each
 * with the only values admitted. A CLOSED list: in front of a command whose
 * class is a read, any other assignment leaves the segment `unclassified`
 * ({@link readerAssignmentRefusal}). None of these names a program, a library,
 * a directory or a configuration file, and no admitted value is a path:
 *
 * - `NO_COLOR`, `CLICOLOR`, `CLICOLOR_FORCE`, `FORCE_COLOR`: colour switches
 *   (no-color.org; ls(1) on macOS; the Node `supports-color` convention). They
 *   change the bytes a reader prints, never what it runs.
 * - `CI`: the continuous-integration switch tools read to stop prompting and
 *   colouring.
 * - `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER`, `GH_SPINNER_DISABLED`:
 *   gh(1) environment switches that turn a prompt, the update check and the
 *   spinner off.
 * - `COLUMNS`, `LINES`: the terminal size, digits only.
 * - `TERM`: a terminal type, looked up by name in the terminfo database; no
 *   `/`, so never a file the agent chose (`TERMINFO` and `TERMINFO_DIRS`,
 *   which name the database, are not admitted).
 * - `GH_PAGER=cat`, `GH_PAGER=` (empty): gh(1) runs no pager for `cat` or an
 *   empty value, as git does for `GIT_PAGER` (git's own `PAGER=cat` is in
 *   {@link GIT_HARMLESS_ASSIGNMENTS}).
 * - `GH_REPO=OWNER/REPO`: the repository gh acts on, as `-R OWNER/REPO` names
 *   it; the `HOST/OWNER/REPO` form, which names another host, is not admitted.
 *
 * Git's list ({@link isHarmlessGitAssignment}: `GIT_TERMINAL_PROMPT=0`, the
 * no-op pagers and editors, the locale and the zone with a plain value) is
 * admitted too, so every word admitted in front of `git` is admitted in front
 * of a reader.
 */
const READER_HARMLESS_VALUES: Readonly<Record<string, RegExp>> = {
  NO_COLOR: SWITCH_VALUE,
  CLICOLOR: SWITCH_VALUE,
  CLICOLOR_FORCE: SWITCH_VALUE,
  FORCE_COLOR: SWITCH_VALUE,
  CI: SWITCH_VALUE,
  GH_PROMPT_DISABLED: SWITCH_VALUE,
  GH_NO_UPDATE_NOTIFIER: SWITCH_VALUE,
  GH_SPINNER_DISABLED: SWITCH_VALUE,
  COLUMNS: /^[0-9]{1,5}$/u,
  LINES: /^[0-9]{1,5}$/u,
  TERM: /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/u,
  GH_PAGER: /^(?:cat)?$/u,
  GH_REPO: /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u,
};

/**
 * May this assignment word stand in front of a reader without changing which
 * program runs or what it loads (APRV-540)? Git's list, or a name of
 * {@link READER_HARMLESS_VALUES} with a value its pattern admits, spelled
 * plainly and carrying no substitution.
 */
function isHarmlessReaderAssignment(word: LexWord): boolean {
  if (isHarmlessGitAssignment(word)) return true;
  if (word.substitutions.length > 0) return false;
  const text = word.text;
  if (!PLAIN_ASSIGNMENT.test(text)) return false;
  const equals = text.indexOf("=");
  const name = text.slice(0, equals);
  const pattern = Object.hasOwn(READER_HARMLESS_VALUES, name) ? READER_HARMLESS_VALUES[name] : undefined;
  return pattern !== undefined && pattern.test(text.slice(equals + 1));
}

/**
 * The names that steer a reader (APRV-540): set in front of it, or by the
 * line's own shell before it when the name is exported, each can change which
 * program runs, what it loads, or the configuration that names one. Named so
 * the refusal says so, and so a bare assignment earlier on the line is caught
 * (the line scan, {@link gitEnvironmentWrite} handed
 * {@link isReaderSteeringName}). In front of the reader itself this list is
 * not what refuses: every word off the admitted lists does.
 *
 * - The program and its libraries: `PATH`, and by shape `LD_*` (`LD_PRELOAD`,
 *   `LD_LIBRARY_PATH`, `LD_AUDIT`) and `DYLD_*`.
 * - A shell the reader starts: `IFS`, `ENV`, `BASH_ENV` (and `BASH_*`),
 *   `SHELLOPTS`, `BASHOPTS`, `PS4`, `PROMPT_COMMAND`, `ZDOTDIR`, `CDPATH`,
 *   `SHELL`.
 * - Configuration that names a program: `HOME`, `XDG_*`, `GH_CONFIG_DIR` (and
 *   `GH_*`), `CURL_HOME`, `WGETRC`, `RIPGREP_CONFIG_PATH`, `OPENSSL_*`,
 *   `GIT_*` (gh runs git), `TMPDIR` (where a reader writes its spill files and
 *   some programs unpack helpers).
 * - A program by name: `PAGER`, `MANPAGER`, `EDITOR`, `VISUAL`, `BROWSER`,
 *   `SUDO_ASKPASS`, `SSH_ASKPASS`, and by shape every `*PAGER`, `*EDITOR`,
 *   `*BROWSER`, `*ASKPASS`; `LESS*` (`LESS=+!cmd`, `LESSOPEN`, `LESSCLOSE`).
 * - Options or code handed to a tool or an interpreter: `MANOPT`,
 *   `GREP_OPTIONS`, `GZIP`, `BZIP2`, `XZ_OPT`, `XZ_DEFAULTS`, `TAR_OPTIONS`,
 *   `ZIPOPT`, `UNZIP`, `UNZIPOPT`, `POSIXLY_CORRECT`, `PYTHON*`
 *   (`PYTHONSTARTUP`, `PYTHONPATH`), `PERL*` (`PERL5OPT`, `PERL5LIB`), `RUBY*`
 *   (`RUBYOPT`, `RUBYLIB`), `NODE_*` (`NODE_OPTIONS`, `NODE_PATH`),
 *   `npm_config_*` / `NPM_CONFIG_*`, `BUN_*`, `DENO_*`, `JAVA_TOOL_OPTIONS`,
 *   `_JAVA_OPTIONS`, `JDK_JAVA_OPTIONS`, `CLASSPATH`.
 * - The C library's own files: `LANG`, `LANGUAGE`, `LC_*` (a value that is a
 *   path), `TZ`, `TZDIR`, `LOCPATH`, `GCONV_PATH`, `NLSPATH`, `TERMINFO`,
 *   `TERMINFO_DIRS`, `TERMCAP`.
 */
const READER_STEERING_NAMES: readonly string[] = [
  "PATH",
  "IFS",
  "ENV",
  "SHELLOPTS",
  "BASHOPTS",
  "PS4",
  "PROMPT_COMMAND",
  "ZDOTDIR",
  "CDPATH",
  "SHELL",
  "HOME",
  "CURL_HOME",
  "WGETRC",
  "RIPGREP_CONFIG_PATH",
  "TMPDIR",
  "VISUAL",
  "MANOPT",
  "GREP_OPTIONS",
  "GZIP",
  "BZIP2",
  "XZ_OPT",
  "XZ_DEFAULTS",
  "TAR_OPTIONS",
  "ZIPOPT",
  "UNZIP",
  "UNZIPOPT",
  "POSIXLY_CORRECT",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "CLASSPATH",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TZDIR",
  "LOCPATH",
  "GCONV_PATH",
  "NLSPATH",
  "TERMINFO",
  "TERMINFO_DIRS",
  "TERMCAP",
];

/** The steering names by shape: the prefixes and suffixes {@link READER_STEERING_NAMES} lists. */
const READER_STEERING_SHAPE =
  /^(?:LD_|DYLD_|BASH_|XDG_|GH_|GIT_|OPENSSL_|LESS|LC_|PYTHON|PERL|RUBY|NODE_|npm_config_|NPM_CONFIG_|BUN_|DENO_)|(?:PAGER|EDITOR|BROWSER|ASKPASS)$/u;

/**
 * npm reads its configuration from `npm_config_*` in any case
 * (`NPM_CONFIG_VIEWER`, `Npm_Config_Viewer`), and pnpm, yarn and bun read the
 * same names; `viewer`, `browser`, `editor` and `script_shell` name a program
 * (the lead's L67711 on #722).
 */
const NPM_CONFIG_NAME = /^npm_config_/iu;

/** Is this a name that steers a reader ({@link READER_STEERING_NAMES})? */
function isReaderSteeringName(name: string): boolean {
  return READER_STEERING_NAMES.includes(name) || READER_STEERING_SHAPE.test(name) || NPM_CONFIG_NAME.test(name) || isGitInheritedName(name);
}

/**
 * What a steering name does to the program in front of which it is set, as a
 * clause of the refusal (APRV-540, the lead's ruling on the message): `PATH
 * picks which cat runs`. Grouped as {@link READER_STEERING_NAMES} groups them.
 */
function steeringClause(name: string, program: string): string {
  if (name === "PATH") return `${name} picks which ${program} runs`;
  if (/^(?:IFS|ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|ZDOTDIR|CDPATH|BASH_)/u.test(name)) {
    return `${name} steers a shell ${program} may start`;
  }
  if (/(?:PAGER|EDITOR|BROWSER|ASKPASS)$|^(?:VISUAL|SHELL|LESS|LV$)/u.test(name)) {
    return `${name} names a program ${program} may start`;
  }
  if (/^(?:LD_|DYLD_|LC_|LANG|TZ|LOCPATH$|GCONV_PATH$|NLSPATH$|TERMINFO|TERMCAP$)/u.test(name)) {
    return `${name} names a library or a data file ${program} loads`;
  }
  if (/^(?:HOME$|XDG_|GH_CONFIG_DIR$|GIT_CONFIG|GNUPGHOME$|CURL_HOME$|WGETRC$|RIPGREP_CONFIG_PATH$|OPENSSL_|TMPDIR$)/u.test(name)) {
    return `${name} moves the configuration ${program} reads, which can name a program`;
  }
  if (/^(?:GH_|GIT_)/u.test(name)) {
    return `${name} is read by gh or git and can change the program, repository, host or credentials they use`;
  }
  return `${name} hands ${program} options or code`;
}

/**
 * What to do instead, said the same way in every assignment refusal (the
 * lead's ruling: the deny says why and what to do). The hook adds its own
 * remedy after the detail (`src/cli/hook.ts`: rewrite the command, or run the
 * effect through `approval run` with a granted token).
 */
function assignmentRemedy(name: string, program: string): string {
  return `Run ${program} without the assignment; if it needs ${name}, a person sets ${name} in the environment the session starts from.`;
}

/**
 * Why the assignments in front of a reader leave the segment `unclassified`,
 * or `null` when every one is admitted (APRV-540). The mechanism is git's
 * ({@link gitAssignmentRefusal}): the first word off the admitted lists
 * decides. The detail opens as git's does (`no rule for NAME=… in front of
 * <program>`), then says why, for a steering name what it steers, and what
 * to do.
 */
function readerAssignmentRefusal(prefix: readonly LexWord[], program: string): string | null {
  const word = prefix.find((candidate) => !isHarmlessReaderAssignment(candidate));
  if (word === undefined) return null;
  const name = assignedName(word.text);
  const why = isReaderSteeringName(name)
    ? steeringClause(name, program)
    : `${name} is not on the short list of harmless ones (locale, time zone, colour and terminal switches)`;
  return `no rule for ${assignmentHead(word.text)}… in front of ${program}: an environment assignment in front of a command can change which program runs or what it loads, and ${why}. ${assignmentRemedy(name, program)}`;
}

/**
 * Why a reader after a steering name the line's own shell sets is
 * `unclassified` (APRV-540, {@link ClassifierContext.readerEnvWrite}).
 */
function readerEnvWriteRefusal(name: string, program: string): string {
  return `no rule for ${program} after ${name} is set on the same command line: an exported variable reaches ${program} and the programs it starts, and ${steeringClause(name, program)}. Run the line without setting ${name}; if ${program} needs it, a person sets ${name} in the environment the session starts from.`;
}

/** `git commit --amend` rewrites; a plain commit does not. */
function refineGitCommit(ctx: RuleContext): Refinement {
  return hasFlag(ctx.args, ["--amend"])
    ? { class: "vcs.history.rewrite", rule: "git-commit-amend" }
    : { class: "vcs.commit.branch", rule: "git-commit" };
}

/** `git reset --hard` discards committed work; a soft reset moves a pointer. */
function refineGitReset(ctx: RuleContext): Refinement {
  return hasFlag(ctx.args, ["--hard"])
    ? { class: "vcs.history.rewrite", rule: "git-reset-hard" }
    : { class: "vcs.commit.branch", rule: "git-reset" };
}

/**
 * `git remote` that only reads (APRV-518). A closed list; every other form,
 * and every form whose words the text cannot read, writes.
 *
 * `git remote add --mirror=push m <url>` used to be `read.vcs.remote`, and a
 * following `git push m` read as an implicit `vcs.push.main`. It is a mirror
 * push: on git 2.50.1 it deleted every remote branch the checkout lacked. The
 * other writing subcommands move the same configuration around: `rename`
 * carries a mirror or push refspec onto another name (`origin`), `set-url`
 * points one at another repository, `set-head` changes the branch
 * `refs/remotes/origin/HEAD` names (which is how a trunk other than main is
 * recognised), and `remove`, `prune`, `set-branches` and `update --prune`
 * delete or re-scope the refs and keys a later reading relies on.
 *
 * So a writing form takes the class of the push it can arm, the strictest the
 * push row answers: a mirror push is `vcs.history.rewrite` (APRV-517 reads
 * `--mirror` as a force). No narrower existing class fits: `vcs.ref.delete`
 * is below a mirror push, and `policy.*` is the gate's own surface.
 *
 * What reads, and why it is safe to keep reading:
 *
 * - `git remote`, `git remote -v` / `--verbose`: lists.
 * - `show [-n] <name>…`: prints, asking the remote (`-n` asks nothing).
 * - `get-url [--push] [--all] <name>`: prints a configured URL.
 * - `update [--no-prune] [<group>|<remote>…]`: `git fetch` of those remotes,
 *   which is what `git fetch` is everywhere in this table. With `-p` /
 *   `--prune` (or any other option) it writes.
 */
const GIT_REMOTE_WRITE: Refinement = { class: "vcs.history.rewrite", rule: "git-remote-write" };
const GIT_REMOTE_READ: Refinement = { class: "read.vcs.remote", rule: "git-remote-read" };

function refineGitRemote(ctx: RuleContext): Refinement {
  if (namesUploadPack(ctx)) return { opaque: `git ${String(ctx.sub)} --upload-pack (or ls-remote's --exec) runs the program it names` };
  if (ctx.sub !== "remote") return GIT_REMOTE_READ;
  // A word that came out of a substitution may be the subcommand.
  if (ctx.substituted) return GIT_REMOTE_WRITE;
  const at = ctx.args.findIndex((word) => !isFlag(word));
  const rest = ctx.args.slice(at + 1);
  let index = 0;
  while (index < rest.length && (rest[index] === "-v" || rest[index] === "--verbose")) index += 1;
  const sub = rest[index];
  if (sub === undefined) return GIT_REMOTE_READ;
  const tail = rest.slice(index + 1);
  const only = (flags: readonly string[]): boolean =>
    tail.every((word) => (isFlag(word) ? flags.includes(word) : true));
  switch (sub) {
    case "show":
      return only(["-n"]) ? GIT_REMOTE_READ : GIT_REMOTE_WRITE;
    case "get-url":
      return only(["--push", "--all", "--no-push", "--no-all"]) ? GIT_REMOTE_READ : GIT_REMOTE_WRITE;
    case "update":
      // A word the shell may expand could be `--prune`.
      return only(["--no-prune"]) && !tail.some(isUnreadablePushWord) ? GIT_REMOTE_READ : GIT_REMOTE_WRITE;
    default:
      return GIT_REMOTE_WRITE;
  }
}

/** The rule a write into a git directory takes (APRV-518). */
const GIT_DIR_WRITE_RULE = "git-dir-write";

/** Does this path have a `.git` segment (the directory, or a worktree's `.git` file)? */
function namesGitDirectory(word: string): boolean {
  return mayNameGitDirectory(word);
}

/** Past this many brace alternatives a word is judged as naming `.git`. */
const BRACE_LIMIT = 1024;

/** Past this many brace alternatives a word with outputs in it is judged as joining into `.git`. */
const JOIN_BRACE_LIMIT = 16;

/**
 * Past this many expansion steps, the same: each step re-reads the word, and
 * a group of one alternative (`{a..a}`) adds a step but no word (codex's
 * SOURCE HOLD on 1d42d749). A step is one visit of the worklist: a group
 * expanded, or a finished word, so 63 one-alternative groups finish and 64
 * count.
 */
const JOIN_BRACE_STEPS = 64;

/**
 * The words brace expansion makes of `word` (second review, S1): `.g{i,}t`
 * gives `.git` and `.gt`, `.{f..h}it` gives `.fit`, `.git` and `.hit`.
 * `null` past {@link BRACE_LIMIT}, or past `steps` visits of its worklist (a
 * group expanded or a word finished), which the caller judges the strict way. A group with no comma and no sequence is kept
 * as text, as the shell keeps it.
 */
export function expandBraces(word: string, limit = BRACE_LIMIT, steps = Number.POSITIVE_INFINITY): string[] | null {
  const done: string[] = [];
  const pending = [word];
  let taken = 0;
  while (pending.length > 0) {
    taken += 1;
    if (taken > steps) return null;
    const current = pending.pop() as string;
    const group = braceGroup(current);
    if (group === null) {
      done.push(current);
    } else {
      for (const part of group.parts) pending.push(`${current.slice(0, group.start)}${part}${current.slice(group.end + 1)}`);
    }
    if (done.length + pending.length > limit) return null;
  }
  return done;
}

/**
 * Where each `{` of `word` closes, and its commas at its own depth, from ONE
 * pass (#677's own cost: scanning from every `{` to its close was quadratic,
 * and `{` x 40,000, `a`, `}` x 40,000 took 3.7 CPU seconds, a minute near
 * 160,000).
 *
 * The scan from a `{` at `start` skips the same escaped characters as a scan
 * from the word's start does after `start` (the `{` itself is no backslash),
 * so its depth at any later position is the word's depth there, minus the
 * word's depth just after `start`, plus one. The group closes at the first `}`
 * that brings the word's depth to one below that, and its commas are the
 * unescaped commas at exactly that depth in between. A `{` the word-level scan
 * skips as escaped is still a start, as `indexOf` finds it, with the depth
 * unchanged.
 */
function braceIndex(word: string): {
  depthAfter: Map<number, number>;
  closes: Map<number, number[]>;
  commas: Map<number, number[]>;
} {
  const depthAfter = new Map<number, number>();
  const closes = new Map<number, number[]>();
  const commas = new Map<number, number[]>();
  const push = (map: Map<number, number[]>, key: number, at: number): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [at]);
    else list.push(at);
  };
  let depth = 0;
  for (let at = 0; at < word.length; at += 1) {
    const char = word[at];
    if (char === "\\") {
      if (word[at + 1] === "{") depthAfter.set(at + 1, depth);
      at += 1;
      continue;
    }
    if (char === "{") {
      depth += 1;
      depthAfter.set(at, depth);
    } else if (char === "}") {
      depth -= 1;
      push(closes, depth, at);
    } else if (char === ",") {
      push(commas, depth, at);
    }
  }
  return { depthAfter, closes, commas };
}

/** The index of the first entry of the ascending `list` above `after`, or `list.length`. */
function firstAbove(list: readonly number[], after: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((list[middle] as number) > after) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The first brace group of `word` the shell would expand, with its alternatives. */
function braceGroup(word: string): { start: number; end: number; parts: string[] } | null {
  if (!word.includes("{")) return null;
  const index = braceIndex(word);
  for (let start = word.indexOf("{"); start !== -1; start = word.indexOf("{", start + 1)) {
    const base = index.depthAfter.get(start) as number;
    const closesAt = index.closes.get(base - 1) ?? [];
    const next = firstAbove(closesAt, start);
    if (next === closesAt.length) return null;
    const end = closesAt[next] as number;
    const commasAt = index.commas.get(base) ?? [];
    const cuts: number[] = [];
    for (let at = firstAbove(commasAt, start); at < commasAt.length && (commasAt[at] as number) < end; at += 1) {
      cuts.push(commasAt[at] as number);
    }
    const body = word.slice(start + 1, end);
    if (cuts.length > 0) {
      const parts: string[] = [];
      let from = start + 1;
      for (const cut of [...cuts, end]) {
        parts.push(word.slice(from, cut));
        from = cut + 1;
      }
      return { start, end, parts };
    }
    const sequence = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.-?\d+)?$/u.exec(body);
    if (sequence !== null) {
      const [first, last] = [sequence[1] as string, sequence[2] as string];
      const numeric = /\d/u.test(first) && /\d/u.test(last);
      // Every alternative of a numeric sequence holds a digit, and `.git`
      // holds none, so one stands for them all (`touch f{1..300}` is no `.git`).
      if (numeric) return { start, end, parts: ["0"] };
      if (first.length !== 1 || last.length !== 1) continue;
      const from = numeric ? Number(first) : first.charCodeAt(0);
      const to = numeric ? Number(last) : last.charCodeAt(0);
      if (Math.abs(to - from) > BRACE_LIMIT) return { start, end, parts: Array.from({ length: BRACE_LIMIT + 1 }, () => "") };
      const parts: string[] = [];
      for (let at = from; from <= to ? at <= to : at >= to; at += from <= to ? 1 : -1) {
        parts.push(numeric ? String(at) : String.fromCharCode(at));
      }
      return { start, end, parts };
    }
  }
  return null;
}

/** Does this one path segment hold a glob character the shell would expand? */
export function isPatternSegment(segment: string): boolean {
  return /[*?[]/u.test(segment);
}

/** Past this many glob characters one pattern segment is judged to match. */
const GLOB_ELEMENT_LIMIT = 1024;

/**
 * One element of a glob pattern segment: a run of any characters but `/`
 * (`*`, and an unclosed bracket expression holding a class), or exactly one
 * character, tested by the expression source of that one character.
 */
type GlobElement = { star: true } | { star: false; source: string; test?: RegExp };

/** The last pattern read into elements, so a disk walk reads it once. */
let globElementsCache: { pattern: string; asMain: boolean; elements: GlobElement[] | null } | null = null;

/**
 * A glob pattern segment as elements (review of the substitution fold, M1),
 * read exactly as the anchored expression this matcher used to build was:
 * an escaped character is itself, `*` a run, `?` one character, a bracket
 * expression one character (any one when it holds a POSIX class), an
 * unclosed `[` a literal unless a class inside it left the reading uncertain
 * (then a run, and nothing after it is read). Runs next to each other are
 * one. `null` past {@link GLOB_ELEMENT_LIMIT} glob characters, or when a
 * bracket expression cannot be turned into an expression: the caller judges
 * both the strict way.
 */
function globElements(pattern: string, asMain = false): GlobElement[] | null {
  if (globElementsCache !== null && globElementsCache.pattern === pattern && globElementsCache.asMain === asMain) {
    return globElementsCache.elements;
  }
  let globs = 0;
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at];
    if ((char === "*" || char === "?" || char === "[") && (globs += 1) > GLOB_ELEMENT_LIMIT) {
      globElementsCache = { pattern, asMain, elements: null };
      return null;
    }
  }
  const elements: GlobElement[] = [];
  const star = (): void => {
    if (elements[elements.length - 1]?.star !== true) elements.push({ star: true });
  };
  const one = (source: string): void => {
    // A surrogate pair split over two units is one character, as it was in
    // the one expression.
    const last = elements[elements.length - 1];
    if (last !== undefined && !last.star && /^[\uD800-\uDBFF]$/u.test(last.source) && /^[\uDC00-\uDFFF]$/u.test(source)) {
      last.source += source;
      return;
    }
    elements.push({ star: false, source });
  };
  // Once a `[` is unclosed with no class inside, every later `[` is too: its
  // scan would visit the same characters. Read once, not once per `[`.
  let unclosedFrom = -1;
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at] as string;
    if (char === "\\" && at + 1 < pattern.length) {
      at += 1;
      one((pattern[at] as string).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    } else if (char === "*") {
      star();
    } else if (char === "?") {
      one("[^/]");
    } else if (char === "[") {
      if (unclosedFrom !== -1 && at > unclosedFrom) {
        one("\\[");
        continue;
      }
      // A bracket expression: a leading `!` or `^` makes it any one
      // character (below) and a leading `]` is a member; a POSIX class,
      // equivalence class or collating element (`[:alpha:]`, `[=g=]`,
      // `[.g.]`) is skipped to its own close
      // and makes the expression match ANY one character, the strict side
      // (review of the second fold). Unclosed, the `[` is a literal.
      let close = at + 1;
      if (pattern[close] === "!" || pattern[close] === "^") close += 1;
      if (pattern[close] === "]") close += 1;
      let posix = false;
      while (close < pattern.length && pattern[close] !== "]") {
        const kind = pattern[close + 1];
        if (pattern[close] === "[" && (kind === ":" || kind === "=" || kind === ".")) {
          const end = pattern.indexOf(`${kind}]`, close + 2);
          if (end === -1) {
            posix = true;
            close = pattern.length;
            break;
          }
          posix = true;
          close = end + 2;
          continue;
        }
        close += 1;
      }
      if (close >= pattern.length) {
        // Unclosed: a literal `[`, unless a class inside it left the reading
        // uncertain, which the strict side reads as any characters.
        if (posix) {
          star();
          break;
        }
        unclosedFrom = at;
        one("\\[");
        continue;
      }
      if (posix) {
        one("[^/]");
        at = close;
        continue;
      }
      const body = pattern.slice(at + 1, close);
      if (asMain && (body.startsWith("^") || body.startsWith("!"))) {
        // As main read it: a class of every character but the members
        // (main's pass, {@link withMainRules}; review-b's M1 at 3774fdd4).
        one(`[^${body.slice(1).replace(/[\\\]^]/gu, "\\$&")}]`);
        at = close;
        continue;
      }
      if (body.startsWith("^") || body.startsWith("!")) {
        // `[!...]` and `[^...]` are any one character, as in the hook's own
        // reader (src/core/glob-match.ts): bash and zsh negate both, dash
        // reads `^` as a member (`.gi[^t]` names `.git` under dash), and a
        // `!` the command escaped or quoted (`[\!t]`, `["!"t]`) is a member
        // to every shell, which the lexer's text no longer shows, so
        // `.gi[\!t]/config` is `.git/config` (review-b's M-A on 83f30bdc).
        // After `[!]` or `[^]` the readings close the class in different
        // places, and a class the old expression could not build (a
        // reversed range, `[^z-a]`) stays the strict unknown, as it was
        // before the widening (codex on 83f30bdc).
        let builds = true;
        try {
          new RegExp(`[^${body.slice(1).replace(/[\\\]^]/gu, "\\$&")}]`, "iu");
        } catch {
          builds = false;
        }
        if (body[1] === "]" || !builds) {
          globElementsCache = { pattern, asMain, elements: null };
          return null;
        }
        one("[\\s\\S]");
        at = close;
        continue;
      }
      one(`[${body.replace(/[\\\]^]/gu, "\\$&")}]`);
      at = close;
    } else {
      one(char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    }
  }
  let result: GlobElement[] | null = elements;
  for (const element of elements) {
    if (element.star || !element.source.startsWith("[")) continue;
    try {
      element.test = new RegExp(`^${element.source}$`, "iu");
    } catch {
      // A bracket expression this reader cannot turn into one: the strict side.
      result = null;
      break;
    }
  }
  globElementsCache = { pattern, asMain, elements: result };
  return result;
}

/**
 * Does the glob `pattern` (one path segment: `*`, `?`, `[...]`) match the
 * file name `name`, letter case ignored (second review, S1)? A name starting
 * with `.` is matched only by a pattern that starts with a literal `.` or a
 * bracket expression holding one, as the shell's filename expansion requires,
 * so `*` never names `.git` while `.g*t` and `.[g]it` do. No shell and no
 * file system.
 *
 * The pattern is walked over the name as a set of positions, one element at
 * a time, so the cost is the elements read times the name's length (review
 * of the substitution fold, M1: the one anchored expression it used to build
 * backtracked, and `.` and 400 `*` and `x` took 14 s). The walk stops when no
 * position is left. Past {@link GLOB_ELEMENT_LIMIT} glob characters a
 * pattern is judged to match, the strict side (the one expression failed to
 * build past about ten thousand, and was then judged to match too).
 */
export function globSegmentMatches(pattern: string, name: string): boolean {
  if (!isPatternSegment(pattern)) return foldNameLower(pattern) === foldNameLower(name);
  return globElementsMatch(pattern, name);
}

/** The position walk of {@link globSegmentMatches}. */
function globElementsMatch(pattern: string, name: string): boolean {
  if (name.startsWith(".") && (pattern.startsWith("*") || pattern.startsWith("?"))) return false;
  const matched = walkGlobElements(globElements(pattern, mainRulesOnly), name);
  // `[!g]` and `[^g]` are any one character since #682, where main read a
  // class of every character but `g`: a name that matches only so is a
  // GLOB-WRITE reading, and main's pass reads the line again as main did
  // ({@link markGlobWriteFired}; review-b's M1 at 3774fdd4: `echo x >
  // .[\!g]it/config` keeps main's workspace write beside the `.git` write).
  if (matched && !mainRulesOnly && negatesAClass(pattern) && !walkGlobElements(globElements(pattern, true), name)) {
    markGlobWriteFired();
  }
  return matched;
}

/** The last pattern {@link negatesAClass} read: a disk walk tests one pattern against every name. */
let negatesCache: { pattern: string; negates: boolean } | null = null;

/** Does `pattern` hold a `[!` or `[^`? Read once per pattern, not once per name tested. */
function negatesAClass(pattern: string): boolean {
  if (negatesCache === null || negatesCache.pattern !== pattern) negatesCache = { pattern, negates: /\[[!^]/u.test(pattern) };
  return negatesCache.negates;
}

/** The position walk over `elements`; `null` elements match any name, the strict side. */
function walkGlobElements(elements: GlobElement[] | null, name: string): boolean {
  if (elements === null) return true;
  const chars = Array.from(name);
  // live[p]: the first p characters of the name are matched so far.
  let live = new Uint8Array(chars.length + 1);
  live[0] = 1;
  for (const element of elements) {
    const next = new Uint8Array(chars.length + 1);
    let any = false;
    if (element.star) {
      for (let p = 0; p <= chars.length; p += 1) {
        if (live[p] === 1 || (p > 0 && next[p - 1] === 1 && chars[p - 1] !== "/")) {
          next[p] = 1;
          any = true;
        }
      }
    } else {
      const test = (element.test ??= new RegExp(`^${element.source}$`, "iu"));
      for (let p = 0; p < chars.length; p += 1) {
        if (live[p] === 1 && test.test(chars[p] as string)) {
          next[p + 1] = 1;
          any = true;
        }
      }
    }
    if (!any) return false;
    live = next;
  }
  return live[chars.length] === 1;
}

/**
 * Does this path name a `.git` segment, read as the shell would expand it
 * (second review, S1)? Each brace alternative is tested, and each segment
 * holding a glob is a PATTERN that names `.git` when `.git` matches it, any
 * letter case. Past the brace bound it is judged to.
 */
export function mayNameGitDirectory(word: string): boolean {
  const words = word.includes("{") ? expandBraces(word) : [word];
  if (words === null) return true;
  return words.some((each) => pathSegments(each).some((segment) => globSegmentMatches(segment, ".git")));
}

/**
 * {@link mayNameGitDirectory} for the words the substitution fold reads (a
 * parameter's word, an ANSI-C string): past {@link JOIN_BRACE_LIMIT} brace
 * alternatives the strict answer, since each one re-reads and copies the
 * word (review-b's M2 on 2f4100fc).
 */
function mayNameGitDirectoryBounded(word: string): boolean {
  const words = word.split(SUBSTITUTION_SENTINEL).join("").includes("{") ? expandBraces(word, JOIN_BRACE_LIMIT, JOIN_BRACE_STEPS) : [word];
  if (words === null) return true;
  return words.some((each) => pathSegments(each).some((segment) => globSegmentMatches(segment, ".git")));
}

/** The rule a write to a git configuration file outside a repository takes (APRV-518). */
const GIT_CONFIG_FILE_WRITE_RULE = "git-config-file-write";

/**
 * Is this path one of git's own configuration files outside a repository:
 * a `.gitconfig` (the user file and its usual include targets), anything
 * under `.config/git/` (the XDG user directory), or `/etc/gitconfig`? Each
 * is read by every push, so a write to one arms a push exactly as a write to
 * `.git/config` does.
 */
function namesGitConfigFile(word: string): boolean {
  const segments = pathSegments(word).map(foldNameLower);
  const last = segments[segments.length - 1];
  if (last === ".gitconfig" || last === "gitconfig") return true;
  // The directory itself too: `cp -t ~/.config/git x` writes into it.
  for (let at = 0; at + 1 < segments.length; at += 1) {
    if (segments[at] === ".config" && segments[at + 1] === "git") return true;
  }
  return false;
}

/**
 * Where the shell stands, as path segments, after the literal `cd`s earlier
 * on a line (APRV-518, S1). `segments` start from the directory the line
 * started in, unless the first is `/` (absolute) or `~` (the home); `..`
 * that climbs above the start stays as `..`. `stack` is `pushd`'s.
 */
export interface ShellDir {
  segments: readonly string[];
  stack: readonly (readonly string[])[];
}

const SHELL_DIR_START: ShellDir = { segments: [], stack: [] };

/** `base` and then `parts`, with `.` dropped and `..` taking back a name. */
function joinShellPath(base: readonly string[], parts: readonly string[]): string[] {
  const out = [...base];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    const last = out[out.length - 1];
    if (part === ".." && last !== undefined && last !== ".." && last !== "/" && last !== "~") {
      out.pop();
      continue;
    }
    if (part === ".." && last === "/") continue;
    out.push(part);
  }
  return out;
}

/**
 * The directory a `cd`/`pushd` word moves to, from `from`, or `null` when the
 * text cannot say: an option, an expansion, a glob, `-`, or `~user`. A bare
 * relative name may go through `CDPATH`; it still ends in the name's own
 * segments, so it is followed as relative, which can only ever find a `.git`
 * the name itself spells.
 */
function shellDirTarget(word: string, from: readonly string[] | null): string[] | null {
  // A glob or brace word is kept as its pattern (second review, S1): where
  // it lands is judged by whether `.git` matches it.
  if (word.startsWith("-") || /[$`\\]/u.test(word)) return null;
  if (word === "~") return ["~"];
  if (word.startsWith("~/")) return joinShellPath(["~"], word.slice(2).split("/"));
  if (word.startsWith("~")) return null;
  if (word.startsWith("/")) return joinShellPath(["/"], word.split("/"));
  return from === null ? null : joinShellPath(from, word.split("/"));
}

/**
 * The shell's directory after `segment` (APRV-518, S1): `cd`, `chdir`,
 * `pushd` and `popd` followed from their literal words, every other segment
 * leaving it where it was. A directory change behind an assignment
 * (`HOME=… cd`, `CDPATH=… cd`) or a word the shell may still change cannot be
 * followed, and gives `null`.
 */
function nextShellDir(segment: LexSegment, dir: ShellDir | null): ShellDir | null {
  const cursor = bashAssignmentCount(segment.words);
  const command = segment.words[cursor];
  if (command === undefined) return dir;
  const name = command.text.split("/").pop() ?? command.text;
  if (!["cd", "chdir", "pushd", "popd"].includes(name)) return dir;
  const rest = segment.words.slice(cursor + 1);
  // A word inexact only through a glob or brace is still followed, as its pattern.
  const followable = (word: LexWord): boolean =>
    word.substitutions.length === 0 && (word.exact || (word.expands && !word.splits && !/[$`~\\]/u.test(word.text)));
  if (cursor > 0 || !command.exact || rest.some((word) => !followable(word))) return null;
  const words = rest.map((word) => word.text);
  const args = words[0] === "--" ? words.slice(1) : words;
  if (name === "popd") {
    if (dir === null || args.length > 0 || dir.stack.length === 0) return null;
    return { segments: dir.stack[dir.stack.length - 1] as readonly string[], stack: dir.stack.slice(0, -1) };
  }
  if (args.length > 1 || (name === "pushd" && args.length === 0)) return null;
  const target = args.length === 0 ? ["~"] : shellDirTarget(args[0] as string, dir === null ? null : dir.segments);
  if (target === null) return null;
  const stack = dir === null ? [] : dir.stack;
  return name === "pushd" && dir !== null
    ? { segments: target, stack: [...stack, dir.segments] }
    : { segments: target, stack: name === "pushd" ? [] : stack };
}

/**
 * Does a write to `word`, made after the shell moved to `dir`, land in a
 * `.git` directory (APRV-518, S1)? Only a relative word is resolved here; an
 * absolute or home word is judged as written by {@link namesGitDirectory}.
 */
function relativeLandsInGitDir(word: string, dir: ShellDir | null | undefined): boolean {
  if (dir === null || dir === undefined || dir.segments.length === 0) return false;
  if (word.startsWith("/") || word.startsWith("~") || /[$`]/u.test(word) || /\s/u.test(word)) return false;
  return mayNameGitDirectory(joinShellPath(dir.segments, word.split("/")).join("/"));
}

/**
 * The value an attached short option carries (APRV-518, S2): every tail of a
 * single-dash word after its first option letter, so `-o.git/config`,
 * `-O.git/hooks/pre-push`, `-t.git/hooks`, `-C.git` and a cluster such as
 * `-xfC.git` are each read for the path they may name. Every tail rather than
 * a table of which letter takes a value: a tail that is not a path can only
 * make a segment stricter, and no option table can drift out of date.
 */
function attachedOptionValues(word: string): string[] {
  if (!word.startsWith("-") || word.startsWith("--") || word.length < 3) return [];
  const tails: string[] = [];
  for (let at = 2; at < word.length; at += 1) tails.push(word.slice(at));
  return tails;
}

/**
 * The longest single-dash option word, in UTF-8 bytes, whose tails the
 * credential tier's refusal branch reads one by one ({@link
 * attachedOptionValues}; build-1's S2 on #701, the seat's ruling on its
 * cost). Every tail is scanned, so the work is quadratic in the word: past
 * this bound the word is not scanned tail by tail, and the line is refused,
 * as a short attached value that outranks the credential class refuses it
 * (`-oAPPROVAL.md`, `-o.approval/log/x`): a word too long to read must not
 * get a lighter answer than that. Linear. main's own readers of attached
 * values are not bounded here.
 */
const ATTACHED_TAIL_SCAN_BYTES = 256;

/** Is this an option word whose attached tails {@link ATTACHED_TAIL_SCAN_BYTES} leaves unscanned? */
function isLongAttachedOption(word: string): boolean {
  if (!word.startsWith("-") || word.startsWith("--") || word.length < 3) return false;
  // A UTF-16 unit is at most three UTF-8 bytes, so a short word needs no count.
  if (word.length * 3 <= ATTACHED_TAIL_SCAN_BYTES) return false;
  let bytes = 0;
  for (const char of word) {
    const point = char.codePointAt(0) as number;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > ATTACHED_TAIL_SCAN_BYTES) return true;
  }
  return false;
}

/**
 * The files a READ-class command writes through its own words (follow-up,
 * item B), read from this Mac's manual pages: `sort -o <file>` /
 * `--output=<file>` (any prefix of one letter or more), `uniq`'s second
 * operand, `sed`'s `w` command and the `w` flag of `s` in a script given on
 * the line, and `tree -o <file>`. Every other command the table reads
 * (`cat`, `grep`, `head`, `cut`, `jq`, `diff`, `ls`, `wc` and the rest) names
 * no file it writes.
 *
 * Output-file options (build-2, the sweep after review-a's M2/M3 on #721):
 * the programs the classifier lists whose own options name a file or a
 * directory they write, read from this Mac's manual pages and `--help` and
 * GNU's: `tar`'s archive on a create (`-f`, `--file`, GNU's `-g` /
 * `--listed-incremental`), its `-C` / `--directory` on an extract and GNU's
 * `--index-file` / `--volno-file` in any mode; `base64 -o` / `--output`;
 * the file `gunzip` lands in (each operand less its suffix); `file -C`'s
 * compiled `<magic>.mgc`; and `gh run|release download -D` / `--dir` and
 * `gh release download -O` / `--output`. Every value is judged where it
 * lands, with its true class, whatever class the segment took (a read, a
 * workspace write, a commit). An output the text cannot place (a `sed -f`
 * script, `gunzip -N`'s stored name, `tree -R`'s `00Tree.html` in every
 * folder it walks) is {@link SUBSTITUTION_SENTINEL}, which the hook judges as
 * the guarded write it judges `> $(…)` as.
 */
export function readWriteTargets(bin: string, args: readonly string[]): string[] {
  const named = ownOutputs(bin, args);
  if (bin !== "sed") return named;
  return [...named, ...sedOwnWrites(args)];
}

/**
 * {@link readWriteTargets} without a sed script's `w` files: the outputs a
 * program names from its options and operands (a sed backup, an in-place
 * file, `gunzip F.gz`'s `F`). The hook spells these from the line's start;
 * a guarded name in a script is {@link guardedNameWrite}'s.
 */
export function ownWriteTargets(bin: string, args: readonly string[]): string[] {
  return bin === "sed" ? sedOwnWrites(args) : readWriteTargets(bin, args);
}

/**
 * The files a sed line writes beside its script's `w` files: rules main has
 * not, off in main's pass (the seam). Read in every class (an in-place edit
 * is a workspace write, and still writes each of these).
 */
function sedOwnWrites(args: readonly string[]): string[] {
  if (mainRulesOnly) return [];
  // A sed script read from a file (`-f`, `--file`) may write any file; an
  // in-place edit's backup suffix names one more file per operand.
  // An in-place edit writes each file sed reads, a word main took for an
  // option too (`sed -i '' s/a/b/ -/../F`: BSD's options ended at the script).
  // A word sed may take for its script is left out of that reading
  // (review-a's S1 on ba3e8b88): GNU reads it as a file only where `-i`
  // takes no suffix, and there main's own scan of the segment's operands
  // already judges it as a path, by its quoting; read here, a script with an
  // unquoted expansion was a pattern over its whole text (`.*` in single
  // quotes included), and took every guarded class.
  const scripts = sedEditsInPlace(args) ? new Set(sedScripts(args)) : new Set<string>();
  return [
    ...sedBackups(args),
    ...(sedEditsInPlace(args) ? sedFileOperands(args).filter((word) => !scripts.has(word)) : []),
    ...(args.some(namesSedScriptFile) ? [SUBSTITUTION_SENTINEL] : []),
  ];
}

/**
 * BSD's reading of a short option word, letter by letter: the first of its
 * letters that take a value (`e`, `f`, `i`, `I`), and the rest of the word
 * after it (its attached value): `-ne` is `e` with nothing joined, `-Ei.bak`
 * is `i` with `.bak`. The letters before it are flags BSD takes alone
 * (`E H a l n r u`) or ones it does not know, which change nothing here: the
 * word is still read as that option (fail closed). `gnuLength` says an `l`
 * came first: GNU's `-l` takes the rest of the word as its value (`-l5e` is
 * `-l 5e` to GNU, and `-le` is `-l e`), so GNU reads no `e`, `f` or `i`
 * there ({@link sedGnuShort}). Null for a long option, a word that is no
 * option, and a cluster with none of the four.
 */
function sedShortValue(arg: string): { letter: string; rest: string; gnuLength: boolean } | null {
  if (!arg.startsWith("-") || arg.startsWith("--")) return null;
  const at = arg.search(/[efiI]/u);
  return at === -1 ? null : { letter: arg[at] as string, rest: arg.slice(at + 1), gnuLength: arg.slice(1, at).includes("l") };
}

/**
 * GNU's reading of a short option word, letter by letter: the first of its
 * letters that take a value (`e`, `f`, `l`, and `i` with an optional joined
 * suffix), the rest of the word after it, and whether it takes the next word
 * (an `e`, `f` or `l` with nothing joined). GNU has no `-I`. Null where it
 * has none of them.
 */
function sedGnuShort(arg: string): { letter: string; rest: string; next: boolean } | null {
  if (!arg.startsWith("-") || arg.startsWith("--")) return null;
  const at = arg.search(/[efil]/u);
  if (at === -1) return null;
  const rest = arg.slice(at + 1);
  return { letter: arg[at] as string, rest, next: arg[at] !== "i" && rest.length === 0 };
}

/**
 * sed's in-place option in one word (review-a's M1 on #729), the one reading
 * {@link refineSed}, {@link sedScripts} and {@link sedBackups} share: null
 * where the word is none, else the suffix joined to it and whether BSD takes
 * the next word for its suffix (`next`, a short word with nothing joined).
 * - A short cluster whose first value letter is `i` or `I`
 *   ({@link sedShortValue}): `-i`, `-Ei`, `-nI ''`, `-zi`, `-I.bak`. BSD has
 *   `-I` (in place, the files read as one stream) and GNU refuses it.
 * - Any prefix of `--in-place` from `--i` (GNU's getopt takes a unique
 *   prefix; BSD refuses long options), its suffix after `=`.
 */
function sedInPlace(arg: string): { suffix: string; next: boolean } | null {
  if (arg.startsWith("--")) {
    if (!spellsLongOption(arg, "--in-place", 3)) return null;
    return { suffix: arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "", next: false };
  }
  const short = sedShortValue(arg);
  if (short === null || (short.letter !== "i" && short.letter !== "I")) return null;
  return { suffix: short.rest, next: short.rest.length === 0 };
}

/** Does this sed argv edit in place ({@link sedInPlace})? The hook's landing pass reads the same words. */
export function sedEditsInPlace(args: readonly string[]): boolean {
  return args.some((arg) => sedInPlace(arg) !== null);
}

/**
 * sed's words for files, and the last backup suffix each program writes:
 * BSD's and GNU's readings of one argv, which differ (review-a's S1 on
 * #729; the coordinator's read of the hook's sed passes). The classifier
 * ({@link sedBackups}, {@link readWriteTargets}) and the hook's write
 * landings ({@link sedFileOperands}) take the same reading, so they cannot
 * disagree.
 * - BSD's options end at the first word that is no option (or after `--`),
 *   and its `-e`, `-f`, `-i` and `-I` take the next word when nothing is
 *   joined (`-i ''`, `-i -e`). Every word from where its options end is a
 *   file, a `-x`, `--` or `-e` word too (this Mac's sed edits each).
 * - GNU reads every word (getopt permutes): the values of `-e` and `-f`
 *   (joined, or the next word) are no files, `--` ends its options, and its
 *   suffix is the joined one (`-i.bak`, `--in-place=.bak`, `--in=.bak`),
 *   none for a bare `-i`.
 * - Only the LAST in-place option's suffix is written (BSD's
 *   `sed -i.a -i.b s/a/b/ f` writes `f.b` alone; GNU replaces its suffix at
 *   each `-i`): each program's last.
 * A script word is a file here too (over-included: one reading's script is
 * the other's file). One pass over the words for each program.
 */
function sedReading(args: readonly string[]): { files: string[]; bsd: string; gnu: string; bsdFiles: string[]; gnuFiles: string[] } {
  const files = new Set<string>();
  const kept = (words: readonly string[]): string[] => words.filter((file) => file.length > 0 && file !== "-");
  let bsd = "";
  // Each program's own files: its script word is none when no `-e` or `-f`
  // gave it a script (BSD: before its options end; GNU: anywhere), and only
  // its own suffix is paired with them ({@link sedBackups}).
  let bsdScripted = false;
  let bsdFiles: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--" || !arg.startsWith("-") || arg === "-") {
      const rest = args.slice(arg === "--" ? at + 1 : at);
      for (const word of rest) files.add(word);
      bsdFiles = bsdScripted ? rest : rest.slice(1);
      break;
    }
    const short = sedShortValue(arg);
    if (short === null) continue;
    const value = short.rest.length > 0 ? short.rest : (args[at + 1] ?? "");
    if (short.rest.length === 0) at += 1;
    if (short.letter === "i" || short.letter === "I") bsd = value;
    else bsdScripted = true;
  }
  let gnu = "";
  let gnuScripted = false;
  const gnuWords: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      for (const word of args.slice(at + 1)) {
        files.add(word);
        gnuWords.push(word);
      }
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      files.add(arg);
      gnuWords.push(arg);
      continue;
    }
    if (arg.startsWith("--")) {
      const inPlace = sedInPlace(arg);
      const script = spellsLongOption(arg, "--expression", 3) || spellsLongOption(arg, "--file", 3);
      if (inPlace !== null) gnu = inPlace.suffix;
      else if (script) {
        gnuScripted = true;
        if (!arg.includes("=")) at += 1;
      }
      continue;
    }
    const short = sedGnuShort(arg);
    if (short?.letter === "i") gnu = short.rest;
    else {
      if (short?.letter === "e" || short?.letter === "f") gnuScripted = true;
      if (short?.next === true) at += 1;
    }
  }
  return { files: kept([...files]), bsd, gnu, bsdFiles: kept(bsdFiles), gnuFiles: kept(gnuScripted ? gnuWords : gnuWords.slice(1)) };
}

/**
 * The words a sed line may edit in place, under BSD's reading and GNU's
 * ({@link sedReading}; a script word over-included): what the hook's write
 * landings judge, the same words the classifier judges.
 */
export function sedFileOperands(args: readonly string[]): string[] {
  return sedReading(args).files;
}

/**
 * The backups `sed -i SUFFIX` writes (the real-program differential: BSD
 * `sed -i -e 'w O' f` takes `-e` as the suffix and writes `f-e`): for each
 * file `F` ({@link sedReading}), `F` + each program's last suffix, and where
 * the suffix holds a `*`, GNU's name with each `*` the file's own name, from
 * the working folder and from the file's. The names are the files times at
 * most two suffixes.
 */
function sedBackups(args: readonly string[]): string[] {
  const { files, bsd, gnu, bsdFiles, gnuFiles } = sedReading(args);
  // Each program's files with its own suffix (the other lane's NEXT, after
  // review-a's S2 on ba3e8b88): `sed -i "s/v=.*/v=${V}/" f` is BSD's suffix
  // `s/v=.*/v=${V}/` with the script `f` and no file, and GNU's bare `-i`
  // with the file `f`: no backup. With any `-l` form the script word depends
  // on the program's `-l` (the closed answer, {@link sedScripts}): every file
  // with each suffix, as before.
  const closed = args.some((arg) => (arg.startsWith("--") ? spellsLongOption(arg, "--line-length", 3) : sedGnuShort(arg)?.letter === "l" || sedShortValue(arg)?.gnuLength === true));
  const pairs: [readonly string[], string][] = closed ? [[files, bsd], [files, gnu]] : [[bsdFiles, bsd], [gnuFiles, gnu]];
  return pairs.flatMap(([words, suffix]) =>
    suffix.length === 0
      ? []
      : words.flatMap((file) => {
          if (!suffix.includes("*")) return [`${file}${suffix}`];
          const own = suffix.replaceAll("*", file.slice(file.lastIndexOf("/") + 1));
          return [`${file}${suffix}`, own, `${file.slice(0, file.lastIndexOf("/") + 1)}${own}`];
        }),
  );
}

/** Does this sed word read a script from a file (`-f`, `-nf`, `-Hf`, `--file`, `--fi=`)? */
function namesSedScriptFile(arg: string): boolean {
  return arg.startsWith("--") ? spellsLongOption(arg, "--file", 3) : sedShortValue(arg)?.letter === "f";
}

/** {@link readWriteTargets}' table, a sed script file aside. */
function ownOutputs(bin: string, args: readonly string[]): string[] {
  switch (mainRulesOnly && ["tar", "base64", "gunzip", "file", "gh"].includes(bin) ? "" : bin) {
    case "tar":
      return tarOutputs(args);
    case "base64":
      return optionOutputs(args, "o", "bi", ["--output"], ["--break", "--input"]);
    case "gunzip":
      return gunzipOutputs(args);
    case "file":
      return fileCompileOutputs(args);
    case "gh":
      return ghDownloadOutputs(args);
    case "sort":
      return optionOutputs(args, "o", "kStT", ["--output"], [
        "--key", "--field-separator", "--buffer-size", "--temporary-directory", "--batch-size",
        "--compress-program", "--random-source", "--files0-from", "--parallel",
      ]);
    case "tree":
      return [
        ...optionOutputs(args, "o", "LPIHT", [], ["--filelimit", "--charset", "--timefmt", "--sort"]),
        ...(!mainRulesOnly && args.some((arg) => /^-[A-Za-z]*R/u.test(arg)) ? [SUBSTITUTION_SENTINEL] : []),
      ];
    case "uniq":
      return uniqOutput(args);
    case "sed":
      // Main's scripts, main's every-word reading (lead ruling L67634: no
      // script is parsed; a guarded name in any word that may be a script is
      // {@link guardedNameWrite}'s).
      return sedScripts(args, false).flatMap(sedWriteFiles);
    default:
      return [];
  }
}

/**
 * Does `arg` spell the long option `name`, whole or by a prefix of at least
 * `least` characters, with or without an `=` value (getopt_long takes any
 * unique prefix: GNU sed's `--in=.bak`, gzip's `--na`)? A prefix another
 * option shares only makes an answer stricter. The same reading as #721's
 * `namesLongOption` on its branch, written here as main has none.
 */
function spellsLongOption(arg: string, name: string, least: number): boolean {
  const spelled = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
  return spelled.length >= least && name.startsWith(spelled);
}

/** The value of each long option `args` spells by one of `names` or a prefix of one of at least `least` characters. */
function longOptionValues(args: readonly string[], names: readonly string[], least: number): string[] {
  const values: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") break;
    if (!arg.startsWith("--")) continue;
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (name.length < least || !names.some((option) => option.startsWith(name))) continue;
    const value = equals === -1 ? args[at + 1] : arg.slice(equals + 1);
    if (value !== undefined) values.push(value);
    if (equals === -1) at += 1;
  }
  return values;
}

/** `tar`'s outputs: the archive a create writes, the folder an extract fills, GNU's index and volume files. */
function tarOutputs(args: readonly string[]): string[] {
  const letters = tarModeLetters(args);
  const creating = ["c", "r", "u", "A"].some((letter) => letters.includes(letter)) || hasFlag(args, TAR_CREATE_FLAGS);
  const extracting = letters.includes("x") || hasFlag(args, TAR_EXTRACT_FLAGS);
  const named = (values: readonly (string | null)[]): string[] => values.filter((value): value is string => value !== null);
  return [
    ...(creating ? [...named(tarFlagValue(args, "f", ["--file"])), ...named(tarFlagValue(args, "g", ["--listed-incremental"]))] : []),
    ...(extracting ? named(tarFlagValue(args, "C", ["--directory"])) : []),
    ...longOptionValues(args, ["--index-file", "--volno-file"], 5),
  ];
}

/**
 * The files `gunzip` writes: each operand less a compressed suffix (`F.gz`,
 * `F-gz`, `F.z`, `F.Z`, `F.bz2`… to `F`; `F.tgz` and `F.taz` to `F.tar`),
 * less its last extension whatever it is (over-included), and less the
 * `-S` / `--suffix` it names. With `-N` / `--name` the name stored in the
 * file is restored, which the text cannot read. The stdout, test and list
 * forms write nothing.
 */
function gunzipOutputs(args: readonly string[]): string[] {
  if (hasShortFlag(args, ["c", "t", "l"]) || hasFlag(args, ["--stdout", "--to-stdout", "--test", "--list"])) return [];
  const suffixes = [...optionOutputs(args, "S", "", ["--suffix"], []), "-gz", "_z", "-z"];
  const restoring = hasShortFlag(args, ["N"]) || args.some((arg) => spellsLongOption(arg, "--name", 3));
  const out: string[] = [];
  let ended = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (!ended && arg === "--") {
      ended = true;
      continue;
    }
    if (!ended && arg.startsWith("-") && arg !== "-") {
      if (arg === "-S" || arg === "--suffix") at += 1;
      continue;
    }
    if (arg === "-") continue;
    const slash = arg.lastIndexOf("/");
    const dot = arg.lastIndexOf(".");
    if (dot > slash + 1) out.push(arg.slice(0, dot));
    if (/\.t[ag]z$/iu.test(arg)) out.push(`${arg.slice(0, -3)}tar`);
    for (const suffix of suffixes) if (suffix.length > 0 && arg.length > suffix.length && arg.endsWith(suffix)) out.push(arg.slice(0, -suffix.length));
    if (restoring) out.push(`${arg.slice(0, slash + 1)}${SUBSTITUTION_SENTINEL}`);
  }
  return out;
}

/** `file -C` (`--compile`) writes `<magic>.mgc` into the working directory, for each `-m` file (`magic` by default). */
function fileCompileOutputs(args: readonly string[]): string[] {
  if (!args.some((arg) => spellsLongOption(arg, "--compile", 3) || /^-[A-Za-z]*C/u.test(arg))) return [];
  const magic = optionOutputs(args, "m", "eFfMP", ["--magic-file"], ["--exclude", "--separator", "--files-from", "--parameter"]);
  // This Mac's file 5.41 writes `magic.mgc` beside the named ones (the real-program differential).
  const names = ["magic", ...magic.flatMap((value) => value.split(":"))];
  return names.filter((name) => name.length > 0).map((name) => `${name.slice(name.lastIndexOf("/") + 1)}.mgc`);
}

/**
 * The folders and files `gh run download` and `gh release download` write
 * into: `-D` / `--dir`, and a release's `-O` / `--output`. pflag also reads
 * `-D=x` as `x`. gh takes flags before, between and after its noun and
 * action (`gh -R o/r run download`, `gh run -R o/r download`), so no word is
 * read by its place: a line naming `download` and `run` or `release` anywhere
 * has every word scanned (over-included where those are values).
 */
function ghDownloadOutputs(args: readonly string[]): string[] {
  const release = args.includes("release");
  if (!args.includes("download") || (!release && !args.includes("run"))) return [];
  // No option is taken to consume the next word: a value that looks like
  // `-D` only adds an answer (`--skip-existing` is a boolean).
  const values = [
    ...optionOutputs(args, "D", "", ["--dir"], []),
    ...(release ? optionOutputs(args, "O", "", ["--output"], []) : []),
  ];
  return values.flatMap((value) => (value.startsWith("=") ? [value, value.slice(1)] : [value]));
}

/**
 * The outputs {@link readWriteTargets} is SURE of: every one but a sed
 * script's, which are only possible targets.
 */
export function readWriteSureTargets(bin: string, args: readonly string[]): string[] {
  return bin === "sed" ? [] : readWriteTargets(bin, args);
}

/**
 * The values of an output option: a short `letter` in a cluster takes the
 * rest of the word or the next word; a letter in `valued` takes a value
 * that is not an output and ends the cluster; a long option of one letter
 * or more that is a prefix of one in `outputs` takes its `=` value or the
 * next word, and one in `skipping` consumes the next word.
 */
function optionOutputs(
  args: readonly string[],
  letter: string,
  valued: string,
  outputs: readonly string[],
  skipping: readonly string[],
): string[] {
  const values: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (name.length >= 3 && outputs.some((option) => option.startsWith(name))) {
        const value = equals === -1 ? args[at + 1] : arg.slice(equals + 1);
        if (value !== undefined) values.push(value);
        if (equals === -1) at += 1;
      } else if (equals === -1 && skipping.includes(name)) {
        at += 1;
      }
      continue;
    }
    if (!arg.startsWith("-") || arg.length < 2) continue;
    for (let index = 1; index < arg.length; index += 1) {
      const char = arg[index] as string;
      if (char !== letter && !valued.includes(char)) continue;
      const rest = arg.slice(index + 1);
      if (char === letter) {
        const value = rest.length > 0 ? rest : args[at + 1];
        if (value !== undefined) values.push(value);
      }
      if (rest.length === 0) at += 1;
      break;
    }
  }
  return values;
}

/** `uniq [options] [input [output]]`: the second operand is the file it writes. */
function uniqOutput(args: readonly string[]): string[] {
  const operands: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      operands.push(...args.slice(at + 1));
      break;
    }
    if (arg === "-f" || arg === "-s" || arg === "-w" || arg === "--skip-fields" || arg === "--skip-chars" || arg === "--check-chars") {
      at += 1;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") continue;
    operands.push(arg);
  }
  return operands[1] === undefined || operands[1] === "-" ? [] : [operands[1]];
}

/**
 * The scripts a `sed` line gives: each `-e` value, else its first operand.
 * Main's reading in main's pass; otherwise (rules main has not, off in
 * main's pass):
 * - an `e` or `f` after any flag letters (`-He`, `-Hf`; {@link sedShortValue})
 *   and any prefix of `--expression` or `--file` from three letters;
 * - the word after a bare in-place option ({@link sedInPlace}), read both
 *   ways (review-a's M2 on #721);
 * - the first word that is no option, when it comes before every `-e` and
 *   `-f`: BSD's getopt stops there and takes it for the script, the `-e`
 *   after it a file; GNU permutes and reads it as a file (review-a's M2 on
 *   #729). Both readings: it is a script here, and {@link sedBackups} keeps
 *   it a file.
 */
function sedScripts(args: readonly string[], all = !mainRulesOnly): string[] {
  const scripts: string[] = [];
  let fromFile = false;
  let first: string | undefined;
  let afterScriptOption = false;
  let inPlaceWord: string | undefined;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    const long = arg.startsWith("--");
    const short = sedShortValue(arg);
    const expression = long
      ? all ? spellsLongOption(arg, "--expression", 3) : arg === "--expression" || arg.startsWith("--expression=")
      : short?.letter === "e" && (all || /^-[nEralsuz]*e/u.test(arg));
    const file = long
      ? all ? spellsLongOption(arg, "--file", 3) : arg === "--file" || arg.startsWith("--file=")
      : short?.letter === "f" && (all || /^-[nEralsuz]*f/u.test(arg));
    const joined = long ? (arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined) : short !== null && short.rest.length > 0 ? short.rest : undefined;
    // BSD reads `-le X` as `-l -e X` and GNU as `-l e`, X its first word (or
    // its script): both readings, the value a script and nothing used up.
    const gnuLength = all && short?.gnuLength === true;
    if ((expression || file) && !gnuLength) afterScriptOption ||= first === undefined;
    if (expression) {
      const value = joined ?? args[at + 1];
      if (value !== undefined) scripts.push(value);
      if (joined === undefined && !gnuLength) at += 1;
    } else if (file) {
      fromFile ||= !gnuLength;
      if (!gnuLength && (all ? joined === undefined : arg === "-f" || arg === "--file")) at += 1;
    } else if (all && sedInPlace(arg)?.next === true) {
      // BSD sed's `-i` takes the next word as its suffix (`-i ""`, `-i .bak`)
      // and GNU's takes none, so that word is read both ways: a suffix, and
      // the script (review-a's M2 on #721).
      const next = args[at + 1];
      if (next !== undefined && !next.startsWith("-") && inPlaceWord === undefined) {
        inPlaceWord = next;
        at += 1;
      }
    } else if (!arg.startsWith("-") && first === undefined) {
      first = arg;
    }
  }
  if (scripts.length === 0 && !fromFile) scripts.push(...[first, inPlaceWord].filter((word): word is string => word !== undefined));
  else if (all && first !== undefined && !afterScriptOption) scripts.push(first);
  // GNU's `-l N` (and `--line-length N`) takes the next word, BSD's `-l`
  // none, so which word is the script depends on the program: with any `-l`
  // form, every word that is no option may be a script (the coordinator's
  // closed answer; they are files to {@link sedReading} as before).
  if (all && args.some((arg) => (arg.startsWith("--") ? spellsLongOption(arg, "--line-length", 3) : sedGnuShort(arg)?.letter === "l"))) {
    scripts.push(...args.filter((arg) => !arg.startsWith("-")));
  }
  return scripts;
}

// ---------------------------------------------------------------------------
// #729's name rule (lead ruling L67634, refined L67637 and the coordinator's
// read of the first build)
// ---------------------------------------------------------------------------
//
// No sed script is parsed, and every reading main has stays as main has it.
// What #729 adds is one rule: a sed line, or a git line with an output
// option, in which a guarded name appears takes that file's class.
// - sed: in any word that may be a script under BSD's or GNU's reading of the
//   options ({@link sedScripts} with both readings: the first word that is no
//   option, each `-e` / `--expression` value, the attached forms), and in
//   ANY word of an in-place line ({@link sedEditsInPlace}: `-i`, `-Ei`, `-I`,
//   a cluster, a `--in-place` prefix). A name that can only be an input file
//   of a sed that edits nothing answers as main (`sed -n 1,40p APPROVAL.md`).
// - git with `--output` (`--output=`, or a prefix of it, as {@link
//   gitWriteTargets} reads it; git 2.50.1 takes none, measured): any word.
// A `-c` string the classifier splits reaches here as its inner segments,
// each with its own words; one it cannot split is refused before this.
//
// The names are read from the lists the gate's passes guard with, each
// judging the paths the rule finds as that pass judges a path:
// - the protected list ({@link protectedPathClass}: the built-in organs and
//   files, and the policy's `protected_paths`), here;
// - the credential rows ({@link isCredentialPath}: the approval home's
//   vault, keys and env, the Hermes home's), here, as `account.credential`;
// - a git directory (`.git` as a path segment, the git-dir rule
//   {@link gitWriteRefinement} reads), here and in the hook's git-dir pass;
// - the hook's guarded write list (`write-scope.ts`: the home's dot files,
//   `/etc`, `.git/hooks`, `.claude/hooks` ...), in the hook's landing pass,
//   which passes its own names in ({@link guardedNameCandidates}).

/** Files whose name, appearing anywhere, takes the name's own class (a write to it or not). */
const GUARDED_NAME_FILES: readonly string[] = [...CORE_FILENAMES, ...PROTECTED_FILENAMES, ".approval"];

/**
 * The organ folders, the home variables and the git directory that open a
 * guarded path: the text from one of these on is judged as a path, and only
 * its judged class counts (`.claude/commands/x` is no guarded file,
 * `.claude/settings.json` is; `.github` is no `.git`).
 */
const GUARDED_NAME_FOLDERS: readonly string[] = [
  ...Object.keys(FOLDER_CONTENTS),
  "hermes-agent",
  "$hermes_home",
  "${hermes_home",
  "$approval_hermes_home",
  "${approval_hermes_home",
  ".git",
];

/** The longest text judged as a path from a place a name starts (a path the kernel opens is shorter). */
const GUARDED_NAME_PATH_BYTES = 1024;

/**
 * The most paths the rule cuts from inside the pieces of one segment (each
 * place a name starts); past it the segment is `policy.core`, the strictest
 * answer, as a brace group too large to expand is (a cost bound: each cut
 * is at most {@link GUARDED_NAME_PATH_BYTES}). The pieces themselves are not
 * counted: each is one word's text, judged once.
 */
const GUARDED_NAME_PATHS = 2048;

/**
 * The words of a sed or git segment the name rule reads, or none. `scripts`:
 * a sed line's script words alone, in place or not (the credential rows:
 * sed's `r`, `R` and `e` read a file its script names, while an in-place
 * edit of a credential file is the write main calls `policy.core`).
 */
function guardedNameWords(basename: string, args: readonly string[], scripts = false): readonly string[] {
  if (basename === "sed") return sedEditsInPlace(args) && !scripts ? args : sedScripts(args, true);
  if (scripts) return [];
  if (basename === "git" && gitOutputSpelled(args)) return args;
  return [];
}

/**
 * The words of a sed or git-output segment that may NAME a file the program
 * opens, as opposed to words the name rule only searches for a guarded name
 * (review-a's count at 10459164, causes A to C; RULED L67821). A sed script
 * opens a file only through its `w`/`W` commands and the `w` flag of `s`
 * (writes) and `r`/`R` (reads), so a script word holding none of `letters`
 * names no file (`10,20p`, `/foo/p`, `s/\.git$//`): it is not placed from a
 * `cd`, not looked up as a link, and does not make an unfollowable `cd` ask.
 * An in-place line's file operands do name files (main judges them too); a
 * git output line's words are all read. No parse: a letter anywhere in the
 * word keeps it.
 */
export function guardedNameFileWords(basename: string, args: readonly string[], letters: RegExp = /[wW]/u): string[] {
  if (basename === "sed") {
    const scripts = sedScripts(args, true).filter((word) => letters.test(word));
    return sedEditsInPlace(args) ? [...new Set([...scripts, ...sedFileOperands(args)])] : scripts;
  }
  if (basename === "git" && gitOutputSpelled(args)) return [...args];
  return [];
}

/** Does a git argv spell `--output` (or a prefix of it from `--o`) before its `--`? {@link gitWriteTargets}' reading. */
function gitOutputSpelled(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") return false;
    if (!arg.startsWith("--")) continue;
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (name.length >= 3 && "--output".startsWith(name)) return true;
  }
  return false;
}

/**
 * The texts a word is read in for a guarded name: as the lexer gave it
 * (quotes taken out, the shell's backslashes applied, a `$'…'` decoded),
 * with every backslash left in it taken out too (`"w APPROVAL\.md"`,
 * `'w APPR\OVAL.md'`), and each of those brace-expanded (`w\
 * {APPROVAL,x}.md`; a quoted brace too, which only adds). `null` where a
 * brace group is too large to expand (the strictest answer).
 */
function guardedNameTexts(word: string): string[] | null {
  const texts = word.includes("\\") ? [word, word.replaceAll("\\", "")] : [word];
  const out: string[] = [];
  for (const text of texts) {
    if (!text.includes("{")) {
      out.push(text);
      continue;
    }
    const expanded = braceCandidates(text);
    if (expanded === null) return null;
    out.push(...expanded);
  }
  return out;
}

/** A text's pieces: split at blanks, newlines and semicolons. */
function wordPieces(text: string): string[] {
  return text.split(/[\s;]+/u).filter((piece) => piece.length > 0);
}

/**
 * The paths a sed or git-output segment's name-rule words hold: each piece
 * of each text ({@link guardedNameTexts}, {@link wordPieces}), and, inside a
 * piece, the text from each place one of `names` starts (folded as the
 * protected list folds; at most {@link GUARDED_NAME_PATH_BYTES} of it:
 * `wAPPROVAL.md`, `s/a/b/w.claude/settings.json`, `w~/.ssh/x`). `files`
 * are the names that take their own class where the path found names
 * nothing (`s/APPROVAL.md/x/`). `over` where the words hold more than
 * {@link GUARDED_NAME_PATHS} paths or a brace group too large to expand.
 * Linear in the words: a fixed list of names looked for in each piece.
 */
function guardedNameScan(
  basename: string,
  args: readonly string[],
  names: readonly string[],
  scripts = false,
  only?: readonly string[],
): { paths: string[]; files: { name: string; path: string }[]; pieces: string[]; over: boolean } {
  const paths = new Set<string>();
  const pieces = new Set<string>();
  const files: { name: string; path: string }[] = [];
  const words = only ?? guardedNameWords(basename, args, scripts);
  if (words.length === 0) return { paths: [], files, pieces: [], over: false };
  const anchors = names.map((name) => ({ name, folded: foldNameLower(name), file: GUARDED_NAME_FILES.includes(name) }));
  let over = false;
  let found = 0;
  // A piece is a word's own text (main judges an in-place line's words one by
  // one too): only the paths cut from inside a piece count to the bound.
  const add = (path: string, cut: boolean): void => {
    if (path.length === 0 || paths.has(path)) return;
    if (cut && (found += 1) > GUARDED_NAME_PATHS) {
      over = true;
      return;
    }
    paths.add(path);
  };
  for (const word of new Set(words)) {
    const texts = guardedNameTexts(word);
    if (texts === null) {
      over = true;
      continue;
    }
    for (const text of texts) {
      for (const piece of wordPieces(text)) {
        pieces.add(piece);
        add(piece, false);
        const folded = foldNameLower(piece);
        // Folding may change the length (a decomposed letter): the folded text is then the one cut.
        const source = folded.length === piece.length ? piece : folded;
        for (const anchor of anchors) {
          if (anchor.folded.length === 0) continue;
          for (let at = folded.indexOf(anchor.folded); at !== -1 && !over; at = folded.indexOf(anchor.folded, at + 1)) {
            const path = source.slice(at, at + GUARDED_NAME_PATH_BYTES);
            add(path, true);
            if (anchor.file) files.push({ name: anchor.name, path });
          }
        }
      }
    }
  }
  return { paths: [...paths], files, pieces: [...pieces], over };
}

/** The names the classifier's lists guard ({@link guardedNameScan}), the policy's own entries included. */
function guardedNames(protectedPaths: readonly ProtectedPathEntry[]): string[] {
  const extra = protectedPaths.flatMap((entry) => {
    const parsed = parseProtectedEntry(entry);
    return parsed === null ? [] : [parsed.segments.join("/")];
  });
  return [...GUARDED_NAME_FILES, ...GUARDED_NAME_FOLDERS, ...extra];
}

/**
 * The hook's reading of the rule (lead ruling L67637): the paths a sed or
 * git-output segment's words hold, found from the classifier's names and
 * the hook's own (`more`: its guarded write list's), each to be judged where
 * it lands; `pieces` for the link pass; `over` past the bound.
 */
export function guardedNameCandidates(
  basename: string,
  args: readonly string[],
  more: readonly string[] = [],
  protectedPaths: readonly ProtectedPathEntry[] = [],
): { paths: string[]; pieces: string[]; over: boolean } {
  const scan = guardedNameScan(basename, args, [...guardedNames(protectedPaths), ...more]);
  return { paths: scan.paths, pieces: scan.pieces, over: scan.over };
}

/** {@link guardedNameCandidates}' paths of the words that may name a file only ({@link guardedNameFileWords}). */
export function guardedNameFilePaths(
  basename: string,
  args: readonly string[],
  more: readonly string[] = [],
  protectedPaths: readonly ProtectedPathEntry[] = [],
): string[] {
  const words = guardedNameFileWords(basename, args);
  return words.length === 0 ? [] : guardedNameScan(basename, args, [...guardedNames(protectedPaths), ...more], false, words).paths;
}

/** The pieces of the words that may name a file ({@link guardedNameFileWords}): the hook's link pass looks these up. */
export function guardedNameFilePieces(basename: string, args: readonly string[]): string[] {
  const words = guardedNameFileWords(basename, args);
  return words.length === 0 ? [] : guardedNameScan(basename, args, [], false, words).pieces;
}

/**
 * Does a line's text hold a guarded name (the name rule's own list, folded
 * as the protected list folds)? Only such a line takes the guarded ask for a
 * relative name after a `cd` the hook cannot place (review-a's A at
 * 10459164, RULED L67821: `cd $V && sed -n 10,20p f` answers as main).
 */
export function lineCarriesGuardedName(text: string, protectedPaths: readonly ProtectedPathEntry[] = []): boolean {
  const folded = foldNameLower(text);
  return guardedNames(protectedPaths).some((name) => {
    const anchor = foldNameLower(name);
    return anchor.length > 0 && folded.includes(anchor);
  });
}

/** The most `w`/`W` letters of one piece whose rest {@link pieceNames} offers; past it, the guarded ask. */
export const PIECE_NAME_LETTERS = 8;

/**
 * The file names one piece may hold where sed takes a name attached to its
 * letter (`wx`, `s/a/b/gwx`, `1!wx`, `$wx`: this Mac's sed writes `x`),
 * without a parse: the piece, and the text after EVERY `w` or `W` in it, at
 * most {@link PIECE_NAME_LETTERS} of them counted from the right, and the
 * piece less a leading `w` (`over` past the bound: the guarded ask). For the hook's
 * link check and the placement from a `cd`; a guarded NAME needs none of
 * them (it is found by substring), and a candidate is only ever judged where
 * it exists as a link or, placed, names a guarded path.
 */
export function pieceNames(piece: string): { names: string[]; over: boolean } {
  // Walked from the right: past the bound the last letters' names are kept
  // (where a file name attached to its letter sits), with the leading-`w` form.
  const names = [piece];
  let letters = 0;
  let over = false;
  for (let at = piece.length - 1; at >= 0; at -= 1) {
    if (piece[at] !== "w" && piece[at] !== "W") continue;
    letters += 1;
    if (letters > PIECE_NAME_LETTERS) {
      over = true;
      break;
    }
    if (at + 1 < piece.length) names.push(piece.slice(at + 1));
  }
  if (over && /^[wW]./u.test(piece)) names.push(piece.slice(1));
  return { names: [...new Set(names)], over };
}

/** {@link guardedNameScan}'s paths placed from the line's own `cd`, beside them as written; none past a `cd` the text cannot follow. */
function guardedNamePlaced(paths: readonly string[], shellDir: ShellDir | null | undefined): string[] {
  const standing = shellDir === null || shellDir === undefined || shellDir.segments.length === 0 ? null : shellDir.segments;
  if (standing === null) return [...paths];
  const out = [...paths];
  for (const path of paths) {
    // Past the bound every name kept is still placed (the hook also asks for the line).
    for (const name of pieceNames(path).names) {
      if (name.startsWith("/") || name.startsWith("~") || name.startsWith("$")) continue;
      const joined = joinShellPath(standing, name.split("/"));
      out.push(joined[0] === "/" ? `/${joined.slice(1).join("/")}` : joined.join("/"));
    }
  }
  return out;
}

/**
 * The name rule's answer for one segment, or `null`: the strictest class a
 * guarded name in its words takes, every other one beside it. Each path the
 * scan finds ({@link guardedNameScan}), as written and placed from the
 * line's own `cd` (`cd .claude && sed -n 'w settings.json' f`), is judged by
 * the protected list, a glob or brace in it by the write-pattern machinery
 * ({@link strictestProtectedWrite}: an unquoted `w\ APPROV*` may name the
 * policy file; a `$` or a substitution is not read, as a computed name
 * stays open, N6), and, in a sed script word, by the credential rows
 * (`account.credential`: `r .approval/env`). A file
 * name from {@link GUARDED_NAME_FILES} found where its path names nothing
 * still takes its own class (`s/APPROVAL.md/x/`, a script naming the policy
 * in its text: a refusal the lead counts and rules on). A directory the
 * text cannot follow (`cd $D`) leaves a relative name open, as a computed
 * name is (N6). The `.git` reading is {@link guardedNameGitPaths}'.
 */
function guardedNameWrite(
  basename: string,
  args: readonly string[],
  protectedPaths: readonly ProtectedPathEntry[],
  patterned: (path: string) => boolean,
  glob: GlobReading,
  shellDir: ShellDir | null | undefined,
): ProtectedHit | null {
  const scan = guardedNameScan(basename, args, guardedNames(protectedPaths));
  if (scan.paths.length === 0 && !scan.over) return null;
  let named: ProtectedHit | null = scan.over ? { surface: "policy.core", path: args.join(" ").slice(0, 80), others: [] } : null;
  const take = (surface: string, path: string): void => {
    named = strongerProtected(named, { surface, path, others: [] });
  };
  for (const { name, path } of scan.files) {
    if (protectedPathClass(path, protectedPaths) !== null) continue;
    const own = protectedPathClass(name, protectedPaths);
    if (own !== null) take(own, path);
  }
  // As written, every path the scan finds; placed from the line's `cd`, only
  // those of a word that may name a file ({@link guardedNameFileWords}).
  const placeScan = guardedNameScan(basename, args, guardedNames(protectedPaths), false, guardedNameFileWords(basename, args));
  const placed = [...scan.paths, ...guardedNamePlaced(placeScan.paths, shellDir).slice(placeScan.paths.length)];
  // A whole word that is the path is sed's file (an in-place edit's is the
  // write main calls `policy.core`) or a script no sed runs: a script reads a
  // file only through a command before its name (`r .approval/env`).
  const wholeWords = new Set(args);
  // A whole word is left out BEFORE it is placed, as 10459164 did: `cd .git
  // && sed -n 'wco$nfig' x` places no `.git/co$nfig` read.
  const readScan = guardedNameScan(basename, args, guardedNames(protectedPaths), true).paths.filter((path) => !wholeWords.has(path));
  const readPlaced = guardedNameScan(
    basename,
    args,
    guardedNames(protectedPaths),
    true,
    guardedNameWords(basename, args, true).filter((word) => /[wWrR]/u.test(word)),
  ).paths.filter((path) => !wholeWords.has(path));
  const credentialPaths = [...readScan, ...guardedNamePlaced(readPlaced, shellDir).slice(readPlaced.length)];
  for (const path of credentialPaths) {
    if (isCredentialPathAsRead(path)) {
      take(CREDENTIAL_CLASS, path);
      break;
    }
  }
  // `patterned`: the pieces the shell may still glob ({@link addNamed}); a
  // parameter or command substitution is not read as a name (a computed
  // name stays open, N6): `s/v = .*/v = ${V}/` names nothing.
  const read = placed.filter((path) => !path.includes(SUBSTITUTION_SENTINEL));
  return strongerProtected(read.length === 0 ? null : strictestProtectedWrite(read, protectedPaths, patterned, false, glob), named);
}

/** The paths of a sed or git-output segment the git-dir rule judges for a `.git` name ({@link guardedNameScan}). */
function guardedNameGitPaths(basename: string, args: readonly string[]): string[] {
  return guardedNameScan(basename, args, [".git"]).paths;
}

/**
 * The POSSIBLE files a sed script text may write (follow-up, item B). The
 * script is NOT parsed: a hand-written sed parser differs from BSD's and
 * GNU's in brackets, labels and file names, and each difference is a way
 * past. A text with no `w` and no `W` writes nothing. Otherwise every one
 * of these is a possible target: for each `w` or `W`, the rest of its line
 * with leading blanks trimmed (a file name with blanks kept whole); every
 * run of characters between blanks, `;`, `{` and `}`; and, as the plain
 * text rule, the `.git` path the text spells anywhere.
 */
function sedWriteFiles(script: string): string[] {
  if (!/[wW]/u.test(script)) return [];
  const files: string[] = [];
  for (let at = 0; at < script.length; at += 1) {
    if (script[at] !== "w" && script[at] !== "W") continue;
    const end = script.indexOf("\n", at);
    const rest = script.slice(at + 1, end === -1 ? script.length : end).replace(/^[ \t]+/u, "");
    if (rest.length > 0) files.push(rest);
  }
  files.push(...script.split(/[\s;{}]+/u).filter((word) => word.length > 0));
  const spelled = GIT_SEGMENT_IN_TEXT.exec(script);
  if (spelled !== null) {
    const from = script.indexOf(".", spelled.index);
    const tail = script.slice(from).split(/[\s;{}]/u)[0] ?? "";
    files.push(tail.length > 0 ? tail : ".git");
  }
  return files;
}

/**
 * The files and directories git ITSELF writes, from its own options
 * (second review, S2), read from git 2.50.1's manual pages: the diff
 * family's `--output=<file>` (`diff`, `log`, `show`, `stash show` and every
 * other verb that takes diff options, so any verb here), `git apply`'s
 * `--directory=<root>` (where the patched files land) and
 * `--build-fake-ancestor=<file>`, `git worktree add <path>` (a checkout made
 * there), and `git clone`'s `<directory>` and `--separate-git-dir`. The
 * verbs that also write a file but have no row (`format-patch -o`,
 * `archive -o`, `bundle create`, `init`, `config --file`) stay refused, and
 * `--git-dir=` / `--work-tree=` name the repository git runs against, not a
 * file it writes.
 */
export function gitWriteTargets(args: readonly string[]): string[] {
  const verbAt = gitVerbIndex(args);
  const verb = verbAt === null ? undefined : args[verbAt];
  const rest = verbAt === null ? args : args.slice(verbAt + 1);
  const values: string[] = [];
  const positionals: string[] = [];
  const skipNext = new Set(
    verb === "clone"
      ? ["-b", "--branch", "-o", "--origin", "-u", "--upload-pack", "--depth", "--reference", "--reference-if-able", "--shallow-since", "--shallow-exclude", "-c", "--config", "-j", "--jobs", "--filter", "--bundle-uri", "--server-option", "--template", "--separate-git-dir"]
      : verb === "worktree"
        ? ["-b", "-B", "--reason"]
        : [],
  );
  // git takes any unambiguous prefix of a long option (`--outp=f`, `--out f`
  // write as `--output` does), and this reader cannot know every verb's
  // full option list, so ANY long option of one letter or more that is a
  // prefix of a write option's name is read as that option.
  const writeOptions = [
    "--output",
    ...(verb === "apply" ? ["--directory", "--build-fake-ancestor"] : []),
    ...(verb === "clone" ? ["--separate-git-dir"] : []),
  ];
  for (let at = 0; at < rest.length; at += 1) {
    const arg = rest[at] as string;
    if (arg === "--") {
      positionals.push(...rest.slice(at + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (name.length >= 3 && writeOptions.some((option) => option.startsWith(name))) {
        const value = equals === -1 ? rest[at + 1] : arg.slice(equals + 1);
        if (value !== undefined) values.push(value);
        if (equals === -1) at += 1;
        continue;
      }
    }
    if (arg.startsWith("-")) {
      if (skipNext.has(arg)) at += 1;
      continue;
    }
    positionals.push(arg);
  }
  // `git worktree add <path> [<commit-ish>]`: the path is the first operand.
  if (verb === "worktree" && positionals[0] === "add" && positionals[1] !== undefined) values.push(positionals[1]);
  // `git clone <repository> [<directory>]`.
  if (verb === "clone" && positionals[1] !== undefined) values.push(positionals[1]);
  return values;
}

/**
 * The `.git` or git configuration file write a segment makes, if any
 * (APRV-518): its write targets, and the words it may write through
 * (`named`), each judged as written and, when relative, from the directory
 * earlier `cd`s moved the shell to (S1). `namedWrites` is false for a read
 * whose only write is its redirection (`echo x > f`): its words are judged as
 * written, never resolved from the shell's directory, since it writes none.
 */
function gitWriteRefinement(
  writeTargets: readonly string[],
  named: readonly string[],
  dir: ShellDir | null | undefined,
  namedWrites = true,
  lineNamesGit = false,
  dotGit?: (word: string) => boolean,
): { class: string; rule: string; path: string } | null {
  const spelled = named.filter((word) => !/\s/u.test(word));
  const words = [...writeTargets, ...spelled];
  const resolvable = namedWrites ? words : writeTargets;
  // Second review, S3: on a line that itself spells `.git` in an assignment,
  // a substitution or a quoted string, a target that expands, or a relative
  // target after a directory change the text cannot place, may be that `.git`.
  const throughLine = lineNamesGit
    ? resolvable.find((word) => /[$`]/u.test(word) || (dir === null && !word.startsWith("/") && !word.startsWith("~")))
    : undefined;
  const gitDir =
    words.find((word) => namesGitDirectory(word)) ??
    resolvable.find((word) => relativeLandsInGitDir(word, dir)) ??
    throughLine ??
    (dotGit === undefined ? undefined : words.find(dotGit));
  if (gitDir !== undefined) return { class: "vcs.history.rewrite", rule: GIT_DIR_WRITE_RULE, path: gitDir };
  const gitConfig = words.find(namesGitConfigFile);
  if (gitConfig !== undefined) return { class: "vcs.history.rewrite", rule: GIT_CONFIG_FILE_WRITE_RULE, path: gitConfig };
  return null;
}

/** A `.git` path segment inside free text (`D=.git`, `$PWD/.git/hooks`, `echo .git`), any case. */
const GIT_SEGMENT_IN_TEXT = /(?:^|[^A-Za-z0-9_.-])\.git(?:$|[^A-Za-z0-9_.-])/iu;

/**
 * The `git rev-parse` options that print a path to, or inside, the git
 * directory (APRV-518, substitution fold), read from git 2.50.1's manual:
 * `--git-dir`, `--absolute-git-dir`, `--git-common-dir`, `--git-path
 * <path>`, `--resolve-git-dir <path>` (a gitfile's repository) and
 * `--shared-index-path` (a file in it). The options that print the working
 * tree (`--show-toplevel`, `--show-cdup`, `--show-prefix`,
 * `--show-superproject-working-tree`), a word (`--is-*`, `--show-*-format`,
 * `--local-env-vars`) or an object name are not here.
 */
const GIT_DIR_QUERY_OPTIONS: readonly string[] = [
  "--git-dir",
  "--absolute-git-dir",
  "--git-common-dir",
  "--git-path",
  "--resolve-git-dir",
  "--shared-index-path",
];

/**
 * Does one segment of a substitution body ask git for its own directory
 * (APRV-518, substitution fold): a `rev-parse` (any case, also as
 * `git-rev-parse` or inside an alias value such as `alias.d=rev-parse
 * --git-dir`) followed by one of {@link GIT_DIR_QUERY_OPTIONS}? An option is
 * read by any prefix of three characters or more (`--git-d`), and an option
 * name the text cannot read (`--git-$(echo dir)`, `-$X`) counts, as does a
 * verb it cannot read (`git $(echo rev-parse) --git-dir`). A bare `$X`
 * operand is a revision, as it almost always is, and does not count; nor
 * does a value the text cannot read after a readable name (`--short=$N`).
 */
function asksGitForItsDirectory(segment: LexSegment): boolean {
  const tokens = segment.words.flatMap((word) => word.text.split(/\s+/u)).filter((token) => token.length > 0);
  const unreadable = (token: string): boolean => /[$`*?[]/u.test(token);
  let verb = false;
  for (const token of tokens) {
    const name = (token.startsWith("-") ? token.split("=")[0] : token) as string;
    const option =
      name.startsWith("--") &&
      name.length >= 3 &&
      GIT_DIR_QUERY_OPTIONS.some((each) => each.startsWith(name.toLowerCase()));
    if (verb && (option || (name.startsWith("-") && unreadable(name)))) return true;
    if (/(?:^|[=!/-])rev-parse$/iu.test(token) || unreadable(token)) verb = true;
  }
  return false;
}

/**
 * The positions of `.git` a literal character may stand at, any letter case,
 * as a set of bits (bit `p` for the character at index `p`).
 */
function gitLetterPositions(char: string): number {
  switch (char) {
    case ".":
      return 0b0001;
    case "g":
    case "G":
      return 0b0010;
    case "i":
    case "I":
      return 0b0100;
    case "t":
    case "T":
      return 0b1000;
    default:
      return 0;
  }
}

/** Every position of `.git`, start to end, as a set of bits. */
const GIT_POSITIONS_ALL = 0b11111;

/** A run of any text from the lowest position in `positions` on. */
function anyRunFrom(positions: number): number {
  return positions === 0 ? 0 : GIT_POSITIONS_ALL & ~((positions & -positions) - 1);
}

/**
 * The positions of `.git` reachable after one literal run of a word, from
 * `positions` (bit `p` set: the first `p` characters of `.git` are matched),
 * its glob characters read the broad way (APRV-518, substitution fold): `*`
 * any run, `?` and a closed bracket expression any one character, anything
 * else itself in any letter case. A hand-written set walk over the four
 * characters of `.git`, so its cost is the run's length times a constant:
 * no expression is built from the line's text, and nothing backtracks
 * (review of the substitution fold, M1).
 */
function stepGitThroughRun(positions: number, run: string): number {
  // The walk stops when no position is left, so an unclosed `[` (a literal,
  // which `.git` does not hold) ends it: its scan for a `]` runs once.
  for (let at = 0; at < run.length && positions !== 0; at += 1) {
    const char = run[at] as string;
    if (char === "*") {
      positions = anyRunFrom(positions);
      continue;
    }
    if (char === "?") {
      positions = (positions << 1) & GIT_POSITIONS_ALL;
      continue;
    }
    if (char === "[") {
      let close = at + 1;
      if (run[close] === "!" || run[close] === "^") close += 1;
      if (run[close] === "]") close += 1;
      const closeAt = run.indexOf("]", close);
      if (closeAt !== -1) {
        positions = (positions << 1) & GIT_POSITIONS_ALL;
        at = closeAt;
        continue;
      }
    }
    positions = ((positions & gitLetterPositions(char)) << 1) & GIT_POSITIONS_ALL;
  }
  return positions;
}

/**
 * Can literal text and a substitution's output JOIN into a `.git` segment
 * of this word (APRV-518, substitution fold)? `$(printf .gi)t`,
 * `.g$(printf it)`, `$(printf .)git`, `.$(echo g)it`. The output is unknown
 * and may hold a `/`, so a `.git` segment may begin inside one output and
 * end inside another; what the text fixes is the literal run between them.
 * So, for each piece of the word between `/`, `=`, `:` and blanks that holds
 * both a substitution and a literal character: does `.git` match a window of
 * it that starts at the piece's start or inside an output, ends at its end
 * or inside an output, and holds at least one literal character, each output
 * read as any text and each glob character the broad way? A piece made only
 * of outputs (`$(pwd)/build`) does not count: the output alone would spell
 * `.git`, and its body is judged for that. Neither do pieces whose literal
 * text cannot be part of `.git` (`out/$(date +%F).txt`, `v$(cat V).tgz`).
 *
 * Every window is tried in ONE walk of the piece (review of the substitution
 * fold, M1: a window at a time, each an expression of `.*` runs, grew as
 * about the fifth power of the outputs). Two sets of `.git` positions are
 * carried: windows with no literal character yet, and windows with one. A
 * window starts at the piece's start or inside any output (any position,
 * since the output's own text comes first); an output carries every window
 * on through any text; a window holding a literal character that reaches an
 * output may end inside it; one that reaches the piece's end must stand at
 * the end of `.git`. The cost is the word's length times a constant.
 */
function wordJoinsGitAcrossSubstitution(text: string): boolean {
  if (!text.includes(SUBSTITUTION_SENTINEL)) return false;
  // Each expansion re-reads and copies the whole word, so this reading takes
  // at most JOIN_BRACE_LIMIT of them, and past that counts as naming `.git`;
  // a word whose only braces are the outputs' own is not expanded at all
  // (review-b's M2 on 2f4100fc: `{a,b}$(pwd)` to 1 MB took 39 s at 1,024).
  const words = text.split(SUBSTITUTION_SENTINEL).join("").includes("{") ? expandBraces(text, JOIN_BRACE_LIMIT, JOIN_BRACE_STEPS) : [text];
  if (words === null) return true;
  for (const word of words) {
    for (const piece of word.split(/[/=:\s]/u)) {
      const runs = piece.split(SUBSTITUTION_SENTINEL);
      if (runs.length === 1 || runs.join("").length === 0) continue;
      // Bit p: the first p characters of `.git` are matched.
      let bare = 0b1;
      let holding = 0;
      for (let at = 0; at < runs.length; at += 1) {
        if (at > 0) {
          // An output: a window holding a literal character ends inside it.
          if (holding !== 0) return true;
          // Every window goes on through it, and a new one starts in it.
          bare = GIT_POSITIONS_ALL;
        }
        const run = runs[at] as string;
        if (run.length === 0) continue;
        holding = stepGitThroughRun(bare | holding, run);
        bare = 0;
      }
      if ((holding & 0b10000) !== 0) return true;
    }
  }
  return false;
}

/**
 * How deep command substitutions may nest before a line is refused (review
 * of the substitution fold): far past any command an agent writes, and far
 * short of the call stack's own limit.
 */
const SUBSTITUTION_NESTING_LIMIT = 128;

/** How many levels of nested substitution bodies the line's `.git` reading reads. */
const SUBSTITUTION_READ_DEPTH = 64;

/**
 * `text` with its backslash escapes decoded (review of the substitution
 * fold, S1), as bash's `$'…'` and `printf` read them: `\xHH`, `\uHHHH`,
 * `\UHHHHHHHH`, `\cX`, the letter escapes, and octal, read as `\NNN` (bash,
 * a `printf` format) or, with `zeroOctal`, as `\0NNN` (`echo -e`, `printf
 * %b`). An escape it does not know is kept as written.
 */
function decodeBackslashEscapes(text: string, zeroOctal: boolean): string {
  const letters: Readonly<Record<string, string>> = {
    a: "\u0007",
    b: "\b",
    e: "\u001B",
    E: "\u001B",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
    "'": "'",
    '"': '"',
    "?": "?",
  };
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    const next = text[at + 1];
    if (char !== "\\" || next === undefined) {
      out += char;
      continue;
    }
    const digits = (from: number, pattern: RegExp, most: number): string => {
      let end = from;
      while (end < text.length && end - from < most && pattern.test(text[end] as string)) end += 1;
      return text.slice(from, end);
    };
    let code: number | null = null;
    let used = 0;
    if (next === "x" || next === "u" || next === "U") {
      const hex = digits(at + 2, /[0-9A-Fa-f]/u, next === "x" ? 2 : next === "u" ? 4 : 8);
      if (hex.length > 0) [code, used] = [Number.parseInt(hex, 16), 1 + hex.length];
    } else if (zeroOctal ? next === "0" : /[0-7]/u.test(next)) {
      const octal = zeroOctal ? digits(at + 2, /[0-7]/u, 3) : digits(at + 1, /[0-7]/u, 3);
      [code, used] = [Number.parseInt(octal === "" ? "0" : octal, 8), zeroOctal ? 1 + octal.length : octal.length];
    } else if (next === "c" && text[at + 2] !== undefined) {
      [code, used] = [(text.charCodeAt(at + 2) & 0x1f), 2];
    } else if (letters[next] !== undefined) {
      out += letters[next];
      at += 1;
      continue;
    }
    if (code === null || code > 0x10ffff) {
      out += char;
      continue;
    }
    out += String.fromCodePoint(code);
    at += used;
  }
  return out;
}

/**
 * The index of the quote closing the ANSI-C string whose opening quote is at
 * `open` (the `'` of `$'`), or `null` when it does not close: a backslash
 * takes the character after it, so `\'` does not end it.
 */
function ansiCQuoteEnd(command: string, open: number): number | null {
  let close = open + 1;
  while (close < command.length && command[close] !== "'") close += command[close] === "\\" ? 2 : 1;
  return close < command.length ? close : null;
}

/**
 * Most placeholders one word's dollar quotes put in its text: past them an
 * unread part stands as nothing (the word already holds more unread parts
 * than the spliced reading takes one by one, so it is read as any path), and
 * the word's text stays linear in the line (review of b58db9ec, M3; a
 * placeholder is a braced name, and a word of thousands of them made every
 * later reader pay for each).
 */
const DOLLAR_QUOTE_PLACEHOLDER_CAP = 32;

/**
 * What ends a word past {@link DOLLAR_QUOTE_PLACEHOLDER_CAP}: an unexpanded
 * variable to every rule, and to the spliced reading ({@link unreadParts})
 * a word that could be any path.
 */
const DOLLAR_QUOTE_REST = "${__APPROVAL_REST__}";

/** The letter escapes bash and zsh decode alike inside `$'…'` (measured on bash 3.2 and zsh 5.9). */
const ANSI_C_SHARED_LETTERS = new Set(["a", "b", "e", "E", "f", "n", "r", "t", "v", "\\", "'", '"', "?"]);

/**
 * The `$'…'` whose opening quote is at `open` (the `'` after the `$`), read as
 * the shells the hook stands beside read it: bash (3.2, as macOS ships it, and
 * 5) and zsh 5.9, each measured. Its text is the decoded string where they
 * agree: the letter escapes ({@link ANSI_C_SHARED_LETTERS}), `\xH` and
 * `\xHH`, and octal `\N`, `\NN`, `\NNN` (a byte: `\777` is 0xFF and `\400` a
 * NUL to both), each decoded by {@link decodeBackslashEscapes} on its own
 * text. `\uH` to `\uHHHH` and `\UH` to `\UHHHHHHHH` are decoded where the
 * character is ASCII, as zsh 5.9 (and bash 4.2 on) reads them; bash 3.2 keeps
 * them as written, and main's reading of the line, which rides beside
 * ({@link withDollarQuotesKept}), reads them as written too.
 *
 * What it cannot read for every shell is UNREAD (`unread`), and stands in the
 * text as {@link SUBSTITUTION_SENTINEL}, an unknown value the way `$X` is,
 * that may be empty:
 *
 * - a decoded character outside ASCII (`\x80` to `\xFF` and octal above
 *   `\177` are bytes, `\u00E9` a character the locale encodes);
 * - an escape bash keeps whole and zsh drops the backslash of (`\q`, `\8`,
 *   `\-`, any other letter or sign), and `\x`, `\u`, `\U` with no digit (zsh
 *   reads a NUL): the backslash and that character;
 * - from a decoded NUL, or an escape one shell reads with what follows
 *   (`\cX` in bash; `\C-X`, `\M-X` in zsh), to the end of THIS quote: bash
 *   ends the quote's text at a NUL, zsh keeps it. The word goes on after the
 *   quote (review of b58db9ec, M1: `$'\0'.approval/env` is `.approval/env`
 *   to bash).
 *
 * `null` when the quote does not close (the line is unparseable). Linear in
 * the body: each escape is read once.
 */
function readDollarQuoted(
  command: string,
  open: number,
  placeholders: { left: number } = { left: DOLLAR_QUOTE_PLACEHOLDER_CAP },
): { text: string; end: number; unread: boolean; unreadParts: number; zshNulAt: number | null; overflow: boolean } | null {
  const close = ansiCQuoteEnd(command, open);
  if (close === null) return null;
  let text = "";
  let unread = false;
  // Where in `text` zsh may read a NUL, where a path it hands the system ends.
  let zshNulAt: number | null = null;
  // The word's placeholders ran out: the rest of the word is unknown.
  let overflow = false;
  let unreadParts = 0;
  // Whether the text ends in the placeholder: a flag, as in {@link unreadParts}.
  let atPlaceholder = false;
  const unknown = (): void => {
    if (!atPlaceholder) {
      if (placeholders.left > 0) {
        text += SUBSTITUTION_SENTINEL;
        placeholders.left -= 1;
      } else overflow = true;
      unreadParts += 1;
    }
    atPlaceholder = true;
    unread = true;
  };
  const hexRun = (from: number, most: number): number => {
    let end = from;
    while (end < close && end - from < most && /[0-9A-Fa-f]/u.test(command[end] as string)) end += 1;
    return end - from;
  };
  for (let at = open + 1; at < close && !overflow; at += 1) {
    const char = command[at] as string;
    if (char !== "\\") {
      text += char;
      atPlaceholder = false;
      continue;
    }
    const next = command[at + 1] as string;
    // bash 3.2 reads `\x{H...}`: any number of hex digits, the closing `}`
    // optional, the low byte kept (`$'\x{41}PPROVAL.md'` is `APPROVAL.md`), so
    // it is decoded as bash reads it (review of 7c1c2b06, M1: a word of braced
    // escapes only read as one unread part, like `$X`). zsh reads `\x` with no
    // digit as a NUL, so the line is read as zsh reads it too. A low byte of 0,
    // or no digit, is bash's NUL, which ends the known text (as `\c@` does); a
    // byte past ASCII is one unread part (build-2's probe of 83439855, L63099).
    if (next === "x" && command[at + 2] === "{") {
      if (zshNulAt === null) zshNulAt = text.length;
      let end = at + 3;
      while (end < close && /[0-9A-Fa-f]/u.test(command[end] as string)) end += 1;
      const low = end > at + 3 ? Number.parseInt(command.slice(Math.max(at + 3, end - 2), end), 16) : 0;
      if (low === 0) {
        unknown();
        overflow = true;
        break;
      }
      if (low > 0x7f) unknown();
      else {
        text += String.fromCharCode(low);
        atPlaceholder = false;
      }
      at = Math.min(command[end] === "}" ? end : end - 1, close - 1);
      continue;
    }
    let length: number;
    // `\u` and `\U` with their digits: one character, by code point.
    let codePoint: number | null = null;
    if (ANSI_C_SHARED_LETTERS.has(next)) length = 2;
    else if (next === "x") length = hexRun(at + 2, 2) === 0 ? 0 : 2 + hexRun(at + 2, 2);
    else if (next === "u" || next === "U") {
      const digits = hexRun(at + 2, next === "u" ? 4 : 8);
      length = digits === 0 ? 0 : 2 + digits;
      if (digits > 0) codePoint = Number.parseInt(command.slice(at + 2, at + 2 + digits), 16);
    } else if (/[0-7]/u.test(next)) {
      length = 2;
      while (length < 4 && at + length < close && /[0-7]/u.test(command[at + length] as string)) length += 1;
    } else length = 0;
    if (length === 0) {
      // Unread. Where one shell reads the character after it with it (`\cX`
      // in bash; zsh reads `\c` as `c`; `\C-X` and `\M-X` in zsh, written as
      // they are by bash), that one placeholder covers the escape and the
      // character it takes, and the quote goes on being read: both shells keep
      // the rest of the quote (review of fe0a101a, M1: a `break` here left
      // `$'\conformance/../\x2eapproval/env'` a wholly unread word). Any other
      // letter or sign is the backslash and itself to bash, itself alone to
      // zsh (`\x`, `\u`, `\U` with no digit a NUL to zsh).
      // zsh may read a NUL here (`\C-@`; `\x`, `\u` or `\U` with no digit).
      if (/[CMxuU]/u.test(next) && zshNulAt === null) zshNulAt = text.length;
      unknown();
      // bash's `\c@`, `` \c` `` and `\c ` are a NUL, which ends bash's text of
      // this quote, while zsh reads `c@` and goes on: the two readings part
      // for the rest of the WORD, so it is unknown from here, to every reader
      // (the overflow's end marker; review of the \c fix).
      // bash applies \c to the next character's first UTF-8 byte, so any non-ASCII character
      // may be a NUL too (U+0800-U+0FFF start 0xE0): it ends the known text the same way.
      // A backslash after `\c` parts them too: bash takes it as `\c`'s
      // character and reads on as text, zsh reads `c` and decodes the escape
      // (`$'\c\x2fAPPROVAL.md'` is `c/APPROVAL.md` to zsh; review of 83b52249, M1).
      if (
        next === "c" &&
        at + 2 < close &&
        (command[at + 2] === "\\" ||
          (command.codePointAt(at + 2) as number) > 0x7f ||
          (((command[at + 2] as string).toUpperCase().charCodeAt(0) & 0x1f) === 0))
      ) {
        overflow = true;
        break;
      }
      // The last character this escape takes. After `\C-` or `\M-` a backslash
      // is never taken: bash writes `\C-` as it is and decodes the escape that
      // follows, so the reading goes on from that backslash (zsh's reading is
      // one control or non-ASCII byte, which no guarded name holds).
      let last = at + 1;
      if (next === "c") last = at + 2;
      else if ((next === "C" || next === "M") && command[at + 2] === "-") {
        last = command[at + 3] === "\\" ? at + 2 : at + 3;
      }
      at = Math.min(last, close - 1);
      continue;
    }
    const escape = command.slice(at, at + length);
    let decoded: string;
    if (codePoint !== null) decoded = codePoint > 0x7f ? "\u0080" : String.fromCharCode(codePoint);
    else {
      decoded = decodeBackslashEscapes(escape, false);
      // An octal escape is a byte: `\777` is 0xFF and `\400` a NUL to both shells.
      if (/^\\[0-7]/u.test(escape)) decoded = String.fromCharCode(Number.parseInt(escape.slice(1), 8) & 0xff);
    }
    at += length - 1;
    if (decoded === "\0") {
      // bash ends this quote's text here and goes on with the word after it;
      // zsh keeps the NUL, where a path ends. Both readings are known.
      if (zshNulAt === null) zshNulAt = text.length;
      break;
    }
    if ((decoded.codePointAt(0) ?? 0) > 0x7f) {
      unknown();
      continue;
    }
    text += decoded;
    atPlaceholder = false;
  }
  return { text, end: close, unread, unreadParts, zshNulAt, overflow };
}

/**
 * An ANSI-C string ends at a decoded NUL (bash keeps nothing after it in that
 * quote; the word goes on after the closing quote): `$'.g\0junk'it` is `.git`
 * (#680's source review, S2).
 */
function cutAtNul(decoded: string): string {
  const at = decoded.indexOf("\0");
  return at === -1 ? decoded : decoded.slice(0, at);
}

/** A command substitution drops the NUL bytes of its output: `$(printf '.g\0it')` is `.git`. */
function dropNuls(decoded: string): string {
  return decoded.replace(/\0/gu, "");
}

/**
 * The first, broader reading of an ANSI-C quoted string, kept beside
 * {@link ansiCQuotingSpellsGit} so the fold only adds: every `$'` of the raw
 * text, quotes around it or not, decoded with up to five characters on
 * either side. It also reads a `$'` the shell leaves as written (inside
 * single or double quotes), the strict side.
 */
function ansiCQuotingNearSpellsGit(raw: string): boolean {
  const delimiter = /[\s;&|()<>]/u;
  let close = -1;
  for (let open = raw.indexOf("$'"); open !== -1; open = raw.indexOf("$'", close + 1)) {
    close = open + 2;
    while (close < raw.length && raw[close] !== "'") close += raw[close] === "\\" ? 2 : 1;
    if (close >= raw.length) return true;
    let from = open;
    while (from > 0 && open - from < 5 && !delimiter.test(raw[from - 1] as string)) from -= 1;
    let to = close + 1;
    while (to < raw.length && to - close <= 5 && !delimiter.test(raw[to] as string)) to += 1;
    const before = raw.slice(from, open).replace(/["']/gu, "");
    const after = raw.slice(close + 1, to).replace(/["']/gu, "");
    const body = raw.slice(open + 2, close);
    for (const zeroOctal of [false, true]) {
      const decoded = decodeBackslashEscapes(body, zeroOctal);
      if (GIT_SEGMENT_IN_TEXT.test(`${before}${cutAtNul(decoded)}${after}`)) return true;
      if (GIT_SEGMENT_IN_TEXT.test(`${before}${dropNuls(decoded)}${after}`)) return true;
    }
  }
  return false;
}

/** Glob and brace characters escaped, so quoted text is read as itself. */
function quotedForGlob(text: string): string {
  return text.replace(/[*?[\]{}\\]/gu, "\\$&");
}

/**
 * Does a word of this raw segment text that holds an ANSI-C quoted string
 * spell `.git` once the shell has read it (review of the substitution fold,
 * S1, and its security review, points a and b)? The lexer keeps a `$'…'`
 * undecoded, so no other reading sees the `.git` it spells. The raw text is
 * read as the shell reads it, quote by quote: each `$'…'` is decoded (both
 * ways octal is written), quotes are removed, and the pieces of a word are
 * joined; a substitution stands as an unknown output. A word that holds a
 * `$'…'` then names `.git` when its text has a `.git` segment, when it is a
 * pattern `.git` matches (globs only where unquoted), or when its literal
 * text and an output join into `.git`. A quote or substitution that does not
 * close is unreadable, and the strict side.
 */
function ansiCQuotingSpellsGit(raw: string): boolean {
  if (!raw.includes("$'")) return false;
  // Two readings, octal as `\NNN` and as `\0NNN`; each as text and as a
  // pattern (quoted characters escaped).
  const text = ["", ""];
  const glob = ["", ""];
  let ansi = false;
  const add = (literal: string, quoted: boolean): void => {
    for (const r of [0, 1]) {
      text[r] += literal;
      glob[r] += quoted ? quotedForGlob(literal) : literal;
    }
  };
  const flush = (): boolean => {
    const names =
      ansi &&
      [0, 1].some(
        (r) =>
          GIT_SEGMENT_IN_TEXT.test((text[r] as string).split(SUBSTITUTION_SENTINEL).join("/")) ||
          (glob[r] as string).split(":").some(mayNameGitDirectoryBounded) ||
          wordJoinsGitAcrossSubstitution(text[r] as string),
      );
    text[0] = text[1] = glob[0] = glob[1] = "";
    ansi = false;
    return names;
  };
  for (let at = 0; at < raw.length; at += 1) {
    const char = raw[at] as string;
    if (/[\s;&|()<>]/u.test(char)) {
      if (flush()) return true;
      continue;
    }
    if (char === "\\") {
      if (at + 1 < raw.length) add(raw[at + 1] as string, true);
      at += 1;
      continue;
    }
    if (char === "'") {
      const close = raw.indexOf("'", at + 1);
      if (close === -1) return true;
      add(raw.slice(at + 1, close), true);
      at = close;
      continue;
    }
    if (char === "$" && raw[at + 1] === "'") {
      let close = at + 2;
      while (close < raw.length && raw[close] !== "'") close += raw[close] === "\\" ? 2 : 1;
      if (close >= raw.length) return true;
      const body = raw.slice(at + 2, close);
      for (const r of [0, 1]) {
        const decoded = cutAtNul(decodeBackslashEscapes(body, r === 1));
        text[r] += decoded;
        glob[r] += quotedForGlob(decoded);
      }
      ansi = true;
      at = close;
      continue;
    }
    if (char === '"' || (char === "$" && raw[at + 1] === '"')) {
      let close = char === "$" ? at + 2 : at + 1;
      let inner = "";
      for (; close < raw.length && raw[close] !== '"'; close += 1) {
        const ch = raw[close] as string;
        if (ch === "\\" && close + 1 < raw.length) {
          inner += DOUBLE_QUOTE_ESCAPES.has(raw[close + 1] as string) ? (raw[close + 1] as string) : `\\${raw[close + 1] as string}`;
          close += 1;
          continue;
        }
        if (ch === "$" && raw[close + 1] === "(") {
          const scan = readSubstitution(raw, close + 1);
          if (scan === null) return true;
          inner += SUBSTITUTION_SENTINEL;
          close = scan.end;
          continue;
        }
        if (ch === "`") {
          const end = raw.indexOf("`", close + 1);
          if (end === -1) return true;
          inner += SUBSTITUTION_SENTINEL;
          close = end;
          continue;
        }
        inner += ch;
      }
      if (close >= raw.length) return true;
      add(inner, true);
      at = close;
      continue;
    }
    if (char === "$" && raw[at + 1] === "(") {
      const scan = readSubstitution(raw, at + 1);
      if (scan === null) return true;
      add(SUBSTITUTION_SENTINEL, false);
      at = scan.end;
      continue;
    }
    if (char === "`") {
      const end = raw.indexOf("`", at + 1);
      if (end === -1) return true;
      add(SUBSTITUTION_SENTINEL, false);
      at = end;
      continue;
    }
    add(char, false);
  }
  return flush();
}

/** The most characters of a `printf` body's output that are rendered. */
const PRINTED_OUTPUT_LIMIT = 65_536;

/** A private-use mark {@link printedOutputs} sets an unclosed `${` aside with. */
const SET_ASIDE = String.fromCharCode(0xe000);

/**
 * What `printf` or `echo` in a substitution body may print (review of the
 * substitution fold, S1, and its security review, point c), read from the
 * body's lexed words, quotes already removed: `echo` joins its words,
 * `printf` fills its format from its words (`%s` and `%c` take a word as it
 * is, `%b` decodes it, `%d` is an unknown output, `%%` is a `%`), and every
 * escape is decoded, both ways octal is written. printf is read only when
 * its format is a literal word using no other conversion and every word
 * after it keeps its place, and `echo` (zsh's decodes escapes) only when
 * every word does and holds no unknown value; `%b` of an unknown value, and
 * zsh's `print` with one, count as naming `.git` too (the fifth and sixth
 * security reviews). A word
 * the text cannot read (`$X`) stands as an unknown output. Past
 * {@link PRINTED_OUTPUT_LIMIT} characters the output counts as naming
 * `.git`. `null` when the segment runs neither.
 */
function printerCommand(segment: LexSegment): { lexed: LexWord[]; start: number; name: string; byPath: boolean; otherPath: boolean } {
  const lexed = segment.words.slice(bashAssignmentCount(segment.words));
  // Read by index, not by shifts: a run of thousands of `command` or `-n`
  // words then costs its length, not its square (review-b's M1 on b085cd91).
  let start = 0;
  while (lexed[start]?.text === "command" || lexed[start]?.text === "builtin") start += 1;
  // Named by its path too, when the path is the system's own binary
  // (`/usr/bin/printf`, `/bin/echo`; #680's gate, M2), written plainly.
  const command = lexed[start]?.text ?? "";
  const byPath = command.includes("/") && isSystemBinWord(command, lexed[start]?.exact ?? false);
  const name = foldNameLower(byPath ? (command.split("/").pop() ?? "") : command);
  // Any other path whose last name is a printer (`/usr/bin//printf`,
  // `/bin/../usr/bin/printf`, `./printf`) may run the system's own: what it
  // prints is not read, and counts (review-b's read of #683, M1).
  const otherPath = !byPath && command.includes("/") && /^(?:printf|echo|print)$/u.test(foldNameLower(command.split("/").pop() ?? ""));
  return { lexed, start, name, byPath, otherPath };
}

/**
 * Does the segment run `printf -v` (bash, zsh) or zsh's `print -v`, which
 * set a variable to what would be printed (review-b's read of #683, N1)? The
 * line then counts as spelling `.git`, so a target the variable reaches
 * (`printf -v d %.4s .gitfoo; echo x > "$d/config"`) counts.
 */
function assignsByPrinter(segment: LexSegment): boolean {
  const { lexed, start, name, otherPath } = printerCommand(segment);
  return (otherPath || name === "printf" || name === "print") && /^-[A-Za-z]*v/u.test(lexed[start + 1]?.text ?? "");
}

function printedOutputs(segment: LexSegment): string[] | null {
  const { lexed, start, name, otherPath } = printerCommand(segment);
  if (otherPath) return ["/.git/", "/.git/"];
  const all = lexed.map((word) => word.text);
  const words = all.slice(start + 1);
  // zsh's `print` decodes escapes unless given `-r`: with a word the text
  // cannot read, what it prints counts (the sixth security review). Its
  // literal words are read by the body's own escape check.
  if (name === "print") {
    const raw = words.some((word) => /^-[A-Za-z]*r/u.test(word));
    const readable = lexed.slice(start + 1).every((word) => word.exact && word.substitutions.length === 0 && !/[$`]/u.test(word.text));
    return raw || readable ? null : ["/.git/", "/.git/"];
  }
  if (name !== "echo" && name !== "printf") return null;
  // Does each word stay one word in its place? A literal word does, and so
  // does a fully quoted plain scalar (`"$SHA"`, its whole text one name, an
  // unknown value). A quoted word whose text is not the shell's (`"\x2e"`,
  // whose backslash the lexer drops) is not read as literal text: its
  // letters may print other bytes (codex's SOURCE HOLD on 101630f2, M3). Any other (an unquoted
  // variable, a glob or brace, `"$@"`, `${a[@]}`, an indirection `${!r}`,
  // zsh's flags `${(s: :)u}`, a substitution) may become no word or several,
  // and printf then pairs the words with other conversions than the text
  // shows (the security reviews of the gate's fold).
  const keeps = lexed
    .slice(start + 1)
    .map(
      (word) =>
        word.substitutions.length === 0 &&
        !word.text.includes(SUBSTITUTION_SENTINEL) &&
        !/\$['"]/u.test(word.text) &&
        (word.exact ||
          (word.quoted && !word.splits && !word.expands && /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]|\{(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+)\})$/u.test(word.text))),
    );
  const unknown = (word: string): string => {
    // A `${` with no `}` after it cannot close, and the scan for its close
    // would run to the end from each one (review-b's M1 on b085cd91: 500 KB
    // of `${` took 114 s). Each is set aside first, then put back as text.
    const close = word.lastIndexOf("}");
    const tail = word.slice(close + 1);
    const setAside = tail.includes("${");
    // The mark itself in such a word: not read, and counts (the strict side).
    if (setAside && word.includes(SET_ASIDE)) return "/.git/";
    const text = setAside ? `${word.slice(0, close + 1)}${tail.replaceAll("${", `$${SET_ASIDE}`)}` : word;
    const read = text.replace(/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?$!-]|`[^`]*`/gu, SUBSTITUTION_SENTINEL);
    return setAside ? read.replaceAll(`$${SET_ASIDE}`, "${") : read;
  };
  const outputs: string[] = [];
  for (const zeroOctal of [false, true]) {
    const decode = (word: string): string => dropNuls(decodeBackslashEscapes(unknown(word), zeroOctal));
    if (name === "echo") {
      let newline = "\n";
      let first = 0;
      while (first < words.length && /^-[neE]+$/u.test(words[first] as string)) {
        if ((words[first] as string).includes("n")) newline = "";
        first += 1;
      }
      // zsh's `echo` decodes escapes without `-e` (zsh is this Mac's shell),
      // so every `echo` is read only when every word keeps its place and
      // holds no value the text cannot read: an unknown value may decode to
      // `.git` (the fifth and sixth security reviews).
      const printed = words.slice(first).map(decode);
      // A `\c` stops all output (zsh's `echo`, `echo -e`), which this reading
      // does not model: it counts (codex's SOURCE HOLD on 101630f2, M2).
      if (
        keeps.slice(first).some((one) => !one) ||
        segment.text.includes("`") ||
        words.slice(first).some((word) => word.includes("\\c")) ||
        printed.some((word) => word.includes(SUBSTITUTION_SENTINEL))
      ) {
        outputs.push("/.git/");
        continue;
      }
      outputs.push(`${printed.join(" ")}${newline}`);
      continue;
    }
    const args = words.map((text, index) => ({ text, keeps: keeps[index] === true, exact: lexed[start + 1 + index]?.exact === true }));
    if (args[0]?.text === "--") args.shift();
    // `printf -v` sets a variable and prints nothing; what it sets is read
    // by the line (assignsByPrinter). Its segment is not read, and counts
    // (review-b's read of #683, N3).
    if (/^-[A-Za-z]*v/u.test(args[0]?.text ?? "")) {
      outputs.push("/.git/");
      continue;
    }
    const formatWord = args.shift();
    const format = decode(formatWord?.text ?? "");
    // The coarse rule (the fifth security review of the gate's fold, after
    // four rounds each found another corner of a finer model): printf is
    // read only when its format is a literal word and every word after it
    // keeps its place (a literal word or a fully quoted plain scalar). A
    // format held in a variable (`F=%.4s; printf "$F" .gitfoo`), a word that
    // may become no word or several (`$u`, `"$@"`, `${a[@]}`, `{a,b}`, `*`),
    // counts as naming `.git`.
    // A format whose escapes decode to a `%` (`'\x25s'`) is read by bash
    // as the text `%`, not a conversion: it counts too.
    const percents = (text: string): number => text.split("%").length - 1;
    if (
      (formatWord !== undefined && !(formatWord.exact && formatWord.keeps)) ||
      args.some((arg) => !arg.keeps) ||
      segment.text.includes("`") ||
      percents(format) !== percents(formatWord?.text ?? "") ||
      // A `\c` (in `%b`'s words, and zsh's format) stops all output, which
      // this reading does not model: it counts (codex's SOURCE HOLD on
      // 101630f2, M2).
      (formatWord?.text ?? "").includes("\\c") ||
      args.some((arg) => arg.text.includes("\\c"))
    ) {
      outputs.push("/.git/");
      continue;
    }
    // The words are read by index: a shift per conversion made a line of
    // many words cost the square of its length (review-b's M1 on b085cd91).
    let next = 0;
    const take = (): { text: string; keeps: boolean; exact: boolean } | undefined => (next < args.length ? args[next++] : undefined);
    // The format is parsed once, into its text and its conversions; each
    // pass then walks the pieces, not the format, so a long spec with many
    // words costs their sum, not their product (codex's SOURCE HOLD on
    // ef0531c0: `%` with many 0 flags, `.0s`, and many words).
    type Conversion = { conversion: string; stars: number; precision: number | null };
    const pieces: (string | Conversion)[] = [];
    // Which text pieces are a parsed `%%`: a `%` in any other (`%`, `%s%`,
    // `a%`) is one this reading did not take (codex's SOURCE HOLD on
    // 101630f2, N1).
    const parsedPercent = new Set<number>();
    let last = 0;
    // A width starts with 1 to 9 or `*` (a 0 is a flag), so the flag and
    // width runs cannot both take a 0 and a `%` then zeros is read once
    // (review-b's M1 on b085cd91: 250 KB of them took 64 s). A length
    // modifier (`%.4ls`, which bash reads as `%.4s`) is read as the
    // conversion letter, one this reading does not model, and counts.
    for (const match of format.matchAll(/%(%|[-+ #0]*(?:[1-9*][0-9*]*)?(?:\.([0-9*]*))?([a-zA-Z]))/gu)) {
      const [whole, spec, precision, conversion] = match as unknown as [string, string, string | undefined, string | undefined];
      pieces.push(format.slice(last, match.index));
      last = match.index + whole.length;
      if (spec === "%") {
        parsedPercent.add(pieces.length);
        pieces.push("%");
        continue;
      }
      pieces.push({
        conversion: conversion as string,
        stars: spec.split("*").length - 1,
        precision: precision === undefined ? null : Number(precision || "0"),
      });
    }
    pieces.push(format.slice(last));
    // Only `%s`, `%b`, `%c` and `%d` are read, with flags, width and
    // precision; any other conversion (`%q`, `%Q`, `%ls`, bash's `%(…)T`) or a
    // `%` this reading did not take counts (the fifth security review).
    if (
      pieces.some((piece, at) =>
        typeof piece === "string" ? !parsedPercent.has(at) && piece.includes("%") : !/^[sbcd]$/u.test(piece.conversion),
      )
    ) {
      outputs.push("/.git/");
      continue;
    }
    const render = (piece: Conversion, took: () => void): string => {
      // A `*` width or precision takes its value from an argument: the
      // output is not modelled, and counts as naming `.git` (#680's source
      // review, S1). A literal precision cuts a string, as printf does:
      // `%.4s` of `.gitfoo` is `.git`. A width only pads with blanks.
      if (piece.stars > 0) {
        // Each `*` takes an argument, as the conversion does, so the passes
        // end once the words run out (codex's cost note on 09a3acd7).
        for (let star = piece.stars; star >= 0; star -= 1) {
          if (take() !== undefined) took();
        }
        return "/.git/";
      }
      // A precision cuts only text whose characters are known: cutting an
      // unknown value (a variable, a substitution) could leave any prefix of
      // it, so that counts as naming `.git` (the security review of this fold).
      // printf counts bytes, not characters, so a cut of non-ASCII text
      // counts too (codex's SOURCE HOLD on fc846a73: `%.7s` of `é/.gitfoo`
      // is `é/.git`).
      const cut = (text: string): string =>
        piece.precision === null
          ? text
          : text.includes(SUBSTITUTION_SENTINEL) || /[\u0080-\u{10FFFF}]/u.test(text)
            ? "/.git/"
            : text.slice(0, piece.precision);
      const arg = take();
      if (arg !== undefined) took();
      const value = (): string => unknown(arg?.text ?? "");
      if (piece.conversion === "s") return cut(value());
      // `%b` cuts the decoded bytes, NULs still in them, and the
      // substitution drops the NULs after: `%.5b` of `.g\0itX` is
      // `.g<NUL>it`, so `.git` (codex's SOURCE HOLD on 09a3acd7).
      // An unknown value `%b` decodes may decode to anything: it counts (the
      // sixth security review).
      if (piece.conversion === "b") return value().includes(SUBSTITUTION_SENTINEL) ? "/.git/" : dropNuls(cut(decodeBackslashEscapes(value(), zeroOctal)));
      // `%c` cuts to one character: of an unknown value that may be any one
      // (four of them can spell `.git`), so it counts, as a precision does.
      if (piece.conversion === "c") return value().includes(SUBSTITUTION_SENTINEL) ? "/.git/" : value().slice(0, 1);
      // `%d` prints a number: an unknown output.
      return SUBSTITUTION_SENTINEL;
    };
    let out = "";
    // Each pass of the format takes words; it repeats while words are left,
    // as printf does, and stops once a pass takes none.
    for (let pass = 0; pass === 0 || next < args.length; pass += 1) {
      let took = false;
      const mark = (): void => {
        took = true;
      };
      for (const piece of pieces) out += typeof piece === "string" ? piece : render(piece, mark);
      if (!took) break;
      // Past this many characters the rest is not rendered: it counts as
      // naming `.git`, the strict side, so the cost stays the line's own.
      if (out.length > PRINTED_OUTPUT_LIMIT) {
        out += "/.git/";
        break;
      }
    }
    outputs.push(out);
  }
  return outputs;
}

/**
 * Does what a substitution body prints spell `.git` (review of the
 * substitution fold, security review point c)? The body's output is the
 * output of its segments in turn: what `printf` and `echo` print
 * ({@link printedOutputs}), and any other segment's an unknown output, as is
 * a segment whose output is piped on (the next one prints instead). So
 * `$(printf .g; printf it)` is `.git`. Both readings of octal are tried.
 */
function bodyPrintsGit(segments: readonly LexSegment[]): boolean {
  // Readings 2 and 3 read a printer named by its path (`/usr/bin/printf`)
  // as main did before this fold read it, as an unknown output: a newly read
  // printer then never makes the body's reading looser than it was (codex's
  // SOURCE HOLD on 101630f2, M1: `printf .g; /usr/bin/printf x`).
  const readings = ["", "", "", ""];
  let printed = false;
  segments.forEach((segment, index) => {
    const outputs = printedOutputs(segment);
    const piped = segments[index + 1]?.stdinFed === true;
    const byPath = outputs !== null && printerCommand(segment).byPath;
    for (const r of [0, 1, 2, 3]) {
      readings[r] += outputs === null || piped || (r >= 2 && byPath) ? SUBSTITUTION_SENTINEL : (outputs[r % 2] as string);
    }
    if (outputs !== null && !piped) printed = true;
  });
  return (
    printed &&
    readings.some(
      (output) =>
        GIT_SEGMENT_IN_TEXT.test(output.split(SUBSTITUTION_SENTINEL).join("/")) ||
        wordJoinsGitAcrossSubstitution(output) ||
        // An unquoted substitution's output is still globbed: `.gi*`, `.g?t`
        // or `.gi[t]` printed (a precision may cut a longer word to it)
        // may name `.git` (the security review of the precision fold).
        output
          .split(SUBSTITUTION_SENTINEL)
          .join(" ")
          .split(/\s+/u)
          // Bounded, as the fold's other readers are (review-b's M3 on 689d4f88).
          .some((word) => /[*?[]/u.test(word) && mayNameGitDirectoryBounded(word)),
    )
  );
}

/**
 * Does a zsh subscript or modifier on an unbraced parameter carry `.git`
 * (#680's gate, M3)? zsh reads `$f[1,4]` as a substring, `$f[2]` of a scalar
 * as one character, and `$f:r`, `$f:t`, `$f:s/x/i/`, `$f:S/x/i/` as
 * modifiers, on a special parameter too (`$@:r`, `$*[1,4]`); no other
 * reading sees them. The coarse rule (the fifth security review): after an
 * unbraced parameter, any `[`, or a `:` then any letter or `&`, counts, on
 * any parameter, as every operator in braces does. bash reads the same text
 * as the value and literal text, which the other readings judge.
 */
function zshUnbracedOperatorNamesGit(text: string): boolean {
  // zsh's flags `$=f`, `$~f`, `$^f` (and `$+f`) may stand before the name;
  // `$~f` globs the value and `$=f` splits it, so a flag alone counts.
  return (
    text.includes("$") &&
    (/\$[=~^+]*(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[|:[A-Za-z&])/u.test(text) || /\$[=~^]+[A-Za-z_0-9@*#?$!{-]/u.test(text))
  );
}

/** How many `${` levels {@link expansionWordNamesGit} reads; a deeper word counts as naming `.git`. */
const EXPANSION_READ_DEPTH = 32;

/**
 * Does a parameter expansion in this word carry `.git` (review of the
 * substitution fold, S2, and its security review, points d and e)? Each
 * `${…}` is read by its operator:
 * - a word it may expand to (`:-`, `-`, `:=`, `=`, `:+`, `+`) is judged as an
 *   assignment's value is, and stands for the expansion in the word around
 *   it, so `.g${V:-i}t` is `.git`;
 * - `:?`, `?`, a length (`${#X}`) and an indirection (`${!X}`) carry no
 *   new text, and stand as an unknown value as `$V` does;
 * - every other operator transforms the value (removal, substring,
 *   replacement, case, `@`; points d and f to q), and counts, and so does a
 *   subscript other than `[@]` and `[*]` (zsh reads `${f[1,4]}` of a scalar
 *   as a substring; #680's gate, M3);
 * - a `${` that does not close counts.
 * A nested expansion stands, inside another's word, as the text it may
 * carry or as an unknown output.
 */
function expansionWordNamesGit(text: string): boolean {
  if (!text.includes("${")) return false;
  const valueNamesGit = (value: string): boolean =>
    GIT_SEGMENT_IN_TEXT.test(value.split(SUBSTITUTION_SENTINEL).join("/")) ||
    value.split(":").some(mayNameGitDirectoryBounded) ||
    wordJoinsGitAcrossSubstitution(value);
  const open: string[] = [""];
  let rewritten = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (char === "$" && text[at + 1] === "{") {
      // Each closing `}` reads its whole word again, so past
      // EXPANSION_READ_DEPTH levels the word counts as naming `.git`, the
      // strict side, and the cost stays the line's length times the depth
      // (review-b's M1 on b085cd91: 20,000 levels took 90 s).
      if (open.length > EXPANSION_READ_DEPTH) return true;
      open.push("");
      at += 1;
      continue;
    }
    if (char !== "}" || open.length === 1) {
      open[open.length - 1] += char;
      continue;
    }
    const inner = open.pop() as string;
    // Inside another expansion's word a value is an unknown output that may
    // join the text around it; in the word itself it stays a variable, as
    // `.g$X` does (a known limit).
    const unknownValue = open.length > 1 ? SUBSTITUTION_SENTINEL : "$V";
    let standIn: string;
    const name = /^(?:[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?|[0-9]+|[@*#?$!-])/u.exec(inner);
    const rest = name === null ? null : inner.slice(name[0].length);
    if (`\${${inner}}` === SUBSTITUTION_SENTINEL) {
      standIn = SUBSTITUTION_SENTINEL;
    } else if (rest === null) {
      return true;
    } else if (name?.[1] !== undefined && !/^\[[@*]\]$/u.test(name[1])) {
      // A subscript transforms a value: zsh reads `${f[1,4]}` of a scalar as
      // a substring and `${f[2]}` as one character (#680's gate, M3). It
      // counts, as every other operator does; `[@]` and `[*]` are the value.
      return true;
    } else if (rest === "" || /^[!#](?:[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?|[0-9]+|[@*#?$!-])$/u.test(inner)) {
      // A plain expansion, a length, an indirection (`${#X}`, `${!X}`, read
      // only when that is ALL it is, so `${!-.git}`, the default of `$!`,
      // is the operator it is): an unknown value.
      standIn = unknownValue;
    } else if (/^:?[-=+]/u.test(rest)) {
      const value = rest.replace(/^:?[-=+]/u, "");
      if (valueNamesGit(value)) return true;
      standIn = value;
      rewritten = true;
    } else if (/^:?\?/u.test(rest)) {
      // `:?` and `?` give the value itself or stop the shell: as `$V`.
      standIn = unknownValue;
    } else {
      // Every other operator transforms the value (removal, substring,
      // replacement, case, `@`), on any parameter (a name, a positional, a
      // special parameter, an array element): it counts as naming `.git`
      // (security review, points d and f to q). Working the result out
      // exactly was tried and left as a carry: each review round found
      // another shell corner.
      return true;
    }
    open[open.length - 1] += standIn;
  }
  if (open.length > 1) return true;
  return rewritten && valueNamesGit(open[0] as string);
}

/**
 * Does the line spell a `.git` segment where the shell may carry it to a
 * later word (second review, S3): an assignment's value, the body of a
 * command substitution, or a quoted string? A literal unquoted `.git` word
 * is judged where it stands and does not count. The substitution fold adds
 * two spellings: a body that asks git for its directory
 * ({@link asksGitForItsDirectory}), and a word whose literal text and
 * substitution output join into `.git` ({@link wordJoinsGitAcrossSubstitution}).
 * The review of that fold adds two more: an ANSI-C quoted string or what
 * `printf` or `echo` in a substitution body prints, escapes decoded
 * ({@link ansiCQuotingSpellsGit}, {@link printedOutputs}), and what a
 * parameter expansion may carry (`${VAR:-.git}`, `${G/x/.}`,
 * {@link expansionWordNamesGit}).
 *
 * Substitution bodies are read this way to {@link SUBSTITUTION_READ_DEPTH}
 * levels; a deeper one counts as naming `.git`, the strict side, so the
 * reading's cost and its depth on the call stack stay bounded.
 */
/**
 * {@link ansiCQuotingSpellsGit} or {@link ansiCQuotingNearSpellsGit} of a
 * segment's raw text, remembered for the last text in each name reading: the
 * text is the same in every pass over one line (dollar quotes decoded or
 * kept, main's rules, the hook's landing pass), and on a 100 KB line of dollar
 * quotes the two scans were half its cost. One entry per reading, so it holds
 * one text. A scan that saw a name whose readings differ records that again
 * when it is remembered ({@link readingsDivergedNow}).
 */
function segmentTextSpellsGit(text: string): boolean {
  const spelled = namesReadAsSpelled();
  const last = spelled ? lastTextSpellsGit.spelled : lastTextSpellsGit.folded;
  if (last !== null && last.text === text) {
    if (last.diverged) markReadingsDiverged();
    return last.answer;
  }
  const before = readingsDivergedNow();
  const answer = ansiCQuotingSpellsGit(text) || ansiCQuotingNearSpellsGit(text);
  // Only where this scan's own record can be told apart from the run's.
  const entry = before && !spelled ? null : { text, answer, diverged: !spelled && readingsDivergedNow() };
  if (spelled) lastTextSpellsGit.spelled = entry;
  else lastTextSpellsGit.folded = entry;
  return answer;
}

const lastTextSpellsGit: {
  folded: { text: string; answer: boolean; diverged: boolean } | null;
  spelled: { text: string; answer: boolean; diverged: boolean } | null;
} = { folded: null, spelled: null };

function lineSpellsGitIndirectly(segments: readonly LexSegment[], depth = 0): boolean {
  // A substitution body's words, each read as a path the shell may still
  // expand (`$(echo .gi?)`); its own segments read as a line of their own
  // (a nested substitution, an assignment in it, a split spelling); and a
  // `git rev-parse --git-dir` in it. A body that does not lex is unreadable,
  // and the strict side.
  const bodyNamesGit = (body: string): boolean => {
    if (depth >= SUBSTITUTION_READ_DEPTH) return true;
    if (GIT_SEGMENT_IN_TEXT.test(body) || body.split(/[\s;&|()]+/u).some((token) => mayNameGitDirectory(token.replace(/["']/gu, "")))) {
      return true;
    }
    // `printf '\x2egit'`, `echo -e '\0056git'`: escapes a command in the body
    // may decode, read both ways octal is written.
    // A NUL is read three ways, the strict side of each: kept, dropped (a
    // substitution drops it) and as an end (an ANSI-C string ends there).
    if (
      body.includes("\\") &&
      [false, true].some((zeroOctal) => {
        const decoded = decodeBackslashEscapes(body, zeroOctal);
        return [decoded, dropNuls(decoded), cutAtNul(decoded)].some((text) => GIT_SEGMENT_IN_TEXT.test(text));
      })
    ) {
      return true;
    }
    const lexed = lex(body);
    if (!lexed.ok) return true;
    return (
      lexed.segments.some(asksGitForItsDirectory) ||
      bodyPrintsGit(lexed.segments) ||
      lineSpellsGitIndirectly(lexed.segments, depth + 1)
    );
  };
  return segments.some((segment) => {
    const assignments = bashAssignmentCount(segment.words);
    const words = [...segment.words, ...segment.redirects.map((redirect) => redirect.target)];
    return (
      segmentTextSpellsGit(segment.text) ||
      assignsByPrinter(segment) ||
      segment.bodySubstitutions.some(bodyNamesGit) ||
      words.some((word, index) => {
        if (word.substitutions.some(bodyNamesGit)) return true;
        if (wordJoinsGitAcrossSubstitution(word.text)) return true;
        if (expansionWordNamesGit(word.text)) return true;
        if (zshUnbracedOperatorNamesGit(word.text)) return true;
        // An assignment's VALUE is judged as a target is, patterns and braces
        // included (`D=.gi?`, `D=.g{i,}t`, `D='.[g]it'`): an unquoted `$D`
        // later expands it. Its words after `:` (a PATH-like list) too.
        if (index < assignments) {
          const value = word.text.slice(word.text.indexOf("=") + 1);
          return GIT_SEGMENT_IN_TEXT.test(value) || value.split(":").some(mayNameGitDirectory);
        }
        return word.quoted && GIT_SEGMENT_IN_TEXT.test(word.text);
      })
    );
  });
}

/**
 * A sed script's possible file names judged as sed reads them: LITERALLY
 * (sed expands no glob, brace, `~` or variable in a `w` name), so `.gi?`
 * names a directory called `.gi?`, never `.git`. A name with a `.git`
 * segment, or a relative one that lands in `.git` after the line's `cd`s,
 * is `git-dir-write`; and on a line that spells `.git` indirectly (S3), a
 * name the SHELL still expands (`$D` inside double quotes) or a relative
 * one after a `cd` the text cannot place is too.
 */
function sedLiteralGitWrite(
  words: readonly string[],
  dir: ShellDir | null | undefined,
  lineNamesGit: boolean,
): { class: string; rule: string; path: string } | null {
  const literalGit = (path: string): boolean => pathSegments(path).some((segment) => foldNameLower(segment) === ".git");
  const hit = words.find(
    (word) =>
      literalGit(word) ||
      (dir !== null && dir !== undefined && dir.segments.length > 0 && !word.startsWith("/") && literalGit(joinShellPath(dir.segments, word.split("/")).join("/"))) ||
      (lineNamesGit && (/[$`]/u.test(word) || (dir === null && !word.startsWith("/")))),
  );
  return hit === undefined ? null : { class: "vcs.history.rewrite", rule: GIT_DIR_WRITE_RULE, path: hit };
}

/** `git branch` reads until it is asked to delete, rename or force-set one. */
function refineGitBranch(ctx: RuleContext): Refinement {
  const mutating =
    hasFlag(ctx.args, ["--delete", "--move", "--copy", "--force", "--set-upstream-to"]) ||
    hasShortFlag(ctx.args, ["d", "D", "m", "M", "c", "C", "f"]);
  return mutating
    ? { class: "vcs.commit.branch", rule: "git-branch-write" }
    : { class: "read.shell", rule: "git-branch-read" };
}

/** `npm install` with a package name adds a dependency; without one it restores. */
function refineNpmInstall(ctx: RuleContext): Refinement {
  const packages = ctx.positionals.slice(1);
  return packages.length === 0
    ? { class: "deps.install", rule: "npm-install-lockfile" }
    : { class: "deps.add", rule: "npm-install-package" };
}

/**
 * `find` primaries that run another command. Opaque, for the reason `xargs` is
 * (APRV-283): what `-exec` runs is a command line this classifier is not
 * reading, so the segment's effect is not in the words it can see.
 */
const FIND_EXEC_PRIMARIES: readonly string[] = ["-exec", "-execdir", "-ok", "-okdir"];

/**
 * `find` primaries that write. `-delete` removes every match; `-fprint`,
 * `-fprintf` and `-fls` each create or truncate the file named after them.
 */
/** `find`'s primaries that write the file named by the next word (`-fprint0` too: GNU find's, and a write). */
export const FIND_WRITE_PRIMARIES: readonly string[] = ["-fprint", "-fprint0", "-fprintf", "-fls"];

/**
 * `find` walks and prints, until a primary makes it act (APRV-283).
 *
 * Until this row existed `find` sat in the read table with `ls` and `grep`, so
 * `find . -type f -delete` and `find . -exec rm {} +` both classified
 * `read.shell`: a recursive delete answered as a listing. It went unnoticed
 * because a `2>/dev/null` on the end reclassified the whole segment
 * `files.write.workspace` by the redirect override, which is the bug this task
 * fixes; taking that override away without this row would have left the delete
 * reading as a walk.
 *
 * `-delete` is `files.delete.out_of_scope` rather than a workspace write on the
 * same reasoning `refineRm` uses for `rm -r .`: `find` is recursive by
 * construction and its start points are usually relative, so the classifier
 * cannot establish what a delete covers, and a delete whose scope cannot be
 * established is the manual one.
 */
function refineFind(ctx: RuleContext): Refinement {
  const running = ctx.args.find((arg) => FIND_EXEC_PRIMARIES.includes(arg));
  if (running !== undefined) {
    return {
      opaque: `find ${running} runs a command this classifier does not read`,
    };
  }
  if (ctx.args.includes("-delete")) {
    return { class: "files.delete.out_of_scope", rule: "find-delete" };
  }
  const writing = ctx.args.find((arg) => FIND_WRITE_PRIMARIES.includes(arg));
  if (writing !== undefined) return { class: "files.write.workspace", rule: "find-write" };
  return { class: "read.shell", rule: "find-read" };
}

/** `sed -i` edits in place; every other `sed` reads. */
function refineSed(ctx: RuleContext): Refinement {
  const inPlace =
    hasFlag(ctx.args, ["--in-place"]) ||
    ctx.args.some((arg) => arg.startsWith("-i") && !arg.startsWith("--"));
  // Main read only an `-i…` word and the whole `--in-place`. The in-place
  // word in a cluster, BSD's `-I` and a GNU prefix ({@link sedInPlace};
  // review-a's M1 on #729) are a rule main has not: off in main's pass,
  // which joins the line where it adds the write, so main's `read.shell`
  // rides beside.
  const edits = inPlace || (!mainRulesOnly && sedEditsInPlace(ctx.args));
  if (edits && !inPlace) markGlobWriteFired();
  return edits
    ? { class: "files.write.workspace", rule: "sed-in-place" }
    : { class: "read.shell", rule: "sed-read" };
}

// ===========================================================================
// Readers that run a program the line names (finding readers-run-code)
// ===========================================================================
//
// Some commands this table reads take a word naming a PROGRAM they then run:
// `sort --compress-program`, `rg --pre` and `--hostname-bin`, `git grep -O`,
// `git ls-remote` / `git fetch --upload-pack`, `openssl dgst -engine` /
// `-provider`, and `npm config edit`. Each ran its program classed as a read.
// They take the answer `find -exec` and `xargs` take (APRV-283): `opaque`,
// because what runs is not in the words this file reads. No `--` is taken as
// the end of the options here: it may be the value of the option before it
// (`sort -o -- --compress-program=x`), and reading on only ever answers
// stricter.

/**
 * Is `arg` the long option `option`, whole or abbreviated to a prefix of three
 * characters or more, with or without an `=` value? GNU getopt_long and git's
 * parse-options both take a unique prefix (`--compress-prog=x`, `--open=x`);
 * a prefix that is also another option's is refused by the tool, and reading
 * it as this one only answers stricter.
 */
function namesLongOption(arg: string, option: string): boolean {
  if (!arg.startsWith("--")) return false;
  const equals = arg.indexOf("=");
  const name = equals === -1 ? arg : arg.slice(0, equals);
  return name.length >= 3 && option.startsWith(name);
}

/** Does an assignment in front of the command set this variable? */
function assigns(ctx: RuleContext, test: (name: string) => boolean): boolean {
  return ctx.assignments.some((word) => test(assignedName(word)));
}

const READ_SHELL_ROW: Refinement = { class: "read.shell", rule: "read-shell" };

/**
 * The read table's own answer, unless the reader is `sort` or `rg` naming a
 * program it runs: sort runs `--compress-program` once it spills to temporary
 * files, rg runs `--pre` on every file it searches and `--hostname-bin` to
 * fill a hyperlink, and `RIPGREP_CONFIG_PATH` names a file rg reads more flags
 * from, either of those among them.
 */
function refineReadShell(ctx: RuleContext): Refinement {
  if (ctx.bin === "sort" && ctx.args.some((arg) => namesLongOption(arg, "--compress-program"))) {
    return { opaque: "sort --compress-program runs the program it names" };
  }
  if (ctx.bin === "rg") {
    if (assigns(ctx, (name) => name === "RIPGREP_CONFIG_PATH")) {
      return { opaque: "rg reads more flags, --pre among them, from the file RIPGREP_CONFIG_PATH names" };
    }
    if (ctx.args.some((arg) => namesLongOption(arg, "--pre") || namesLongOption(arg, "--hostname-bin"))) {
      return { opaque: "rg --pre and --hostname-bin run the program they name" };
    }
  }
  return READ_SHELL_ROW;
}

const GIT_READ_ROW: Refinement = { class: "read.shell", rule: "git-read" };

/**
 * `git grep`'s short options that take a value: in a cluster, the rest of the
 * word (or the next word) is that value, so an `O` after one is not `-O`
 * (`-eFOO` searches for `FOO`). From `git grep -h`, git 2.50.1.
 */
const GIT_GREP_VALUED_LETTERS = "ABCefm";

/** Is this word `git grep -O` (in a cluster too) or a spelling of `--open-files-in-pager`? */
function isGitGrepPagerOption(arg: string): boolean {
  if (namesLongOption(arg, "--open-files-in-pager")) return true;
  if (!arg.startsWith("-") || arg.startsWith("--")) return false;
  for (let at = 1; at < arg.length; at += 1) {
    const letter = arg[at] as string;
    if (letter === "O") return true;
    if (GIT_GREP_VALUED_LETTERS.includes(letter)) return false;
  }
  return false;
}

/**
 * The git read verbs' own answer, unless `git grep` opens its matches in a
 * pager: `-O<pager>` runs the program it names, and a bare `-O` the configured
 * pager, on the matched files.
 */
function refineGitRead(ctx: RuleContext): Refinement {
  if (ctx.sub === "grep" && ctx.args.some(isGitGrepPagerOption)) {
    return { opaque: "git grep -O runs the pager it names, or the configured one, on the files it matched" };
  }
  return GIT_READ_ROW;
}

/**
 * Does this `git fetch` / `git ls-remote` name the upload-pack program git runs
 * (for a local repository, as a shell command)? `--upload-pack` and its
 * prefixes for both, and for `ls-remote` its hidden alias `--exec` and its
 * prefixes (review-a's M1 on #721: git 2.50.1 ran a marker through `--exec=P`,
 * `--exec P` and `--exe=P`; `git fetch --exec` is refused by git) and `-u`
 * in any cluster: a word of `ls-remote`'s short options holding a `u`
 * anywhere is read as one.
 */
function namesUploadPack(ctx: RuleContext): boolean {
  if (ctx.sub !== "fetch" && ctx.sub !== "ls-remote") return false;
  return ctx.args.some(
    (arg) =>
      namesLongOption(arg, "--upload-pack") ||
      (ctx.sub === "ls-remote" && (namesLongOption(arg, "--exec") || (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("u")))),
  );
}

const NPM_LIST_ROW: Refinement = { class: "read.shell", rule: "npm-list" };

/** `npm config`'s verbs that only read the configuration. */
const NPM_CONFIG_READS: readonly string[] = ["get", "list", "ls"];

/** npm's option words that take no value (nopt Boolean: a following `true` or `false` is taken, which no read verb is). */
const NPM_FLAG_OPTIONS: readonly string[] = ["-g", "--global", "--json", "-l", "--long", "-p", "--parseable"];

/**
 * Where the next positional npm reads sits, from `from` on: `--opt=value`
 * and a known flag are skipped; any other option word (its arity unknown, so
 * it may take the next word), `--`, or a cluster is `null`. The end of the
 * words is `args.length`.
 */
function npmPositionalAt(args: readonly string[], from: number): number | null {
  for (let at = from; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (!arg.startsWith("-") || arg === "-") return at;
    if (arg.startsWith("--") && arg.length > 2 && arg.includes("=")) continue;
    if (NPM_FLAG_OPTIONS.includes(arg)) continue;
    return null;
  }
  return args.length;
}

/**
 * The package managers' read row, unless the line runs a program npm takes
 * from its configuration, or writes that configuration (the sweep after
 * review-a's M1 on #721): `npm config edit` runs the editor (`--editor=<prog>`
 * names it on the line; npm 11.19.1 ran a marker so), `npm help` with the
 * browser viewer runs the browser (`--browser=<prog>`), and `npm config set`
 * or `delete` (any verb but get, list and ls) writes the file npm reads
 * `editor`, `browser` and `script-shell` from, the last of which every later
 * `npm run` runs.
 */
function refineNpmList(ctx: RuleContext): Refinement {
  // The subcommand, and `config`'s verb, are the first words npm itself takes
  // as positionals: an option word before them whose arity this reader does not
  // know may take the next word as its value (`npm config --tag get edit` and
  // `npm --registry help config edit` ran the editor; npm 11.19.1).
  const subAt = npmPositionalAt(ctx.args, 0);
  if (subAt === null || ctx.args[subAt] !== ctx.sub) {
    return { opaque: `${ctx.bin}: an option before the subcommand may take the next word as its value, so the subcommand is not known` };
  }
  if (ctx.sub === "config") {
    const verbAt = npmPositionalAt(ctx.args, subAt + 1);
    if (verbAt === null) return { opaque: `${ctx.bin} config: an option before the verb may take the next word as its value, so the verb is not known` };
    const verb = ctx.args[verbAt];
    if (verb === "edit") return { opaque: `${ctx.bin} config edit runs the editor, which --editor or the configuration names` };
    if (verb !== undefined && !NPM_CONFIG_READS.includes(verb)) {
      return { opaque: `${ctx.bin} config ${verb} writes the configuration ${ctx.bin} takes the programs it runs from (editor, browser, script-shell)` };
    }
  }
  if (ctx.sub === "help" && ctx.args.some((arg) => namesLongOption(arg, "--viewer") || namesLongOption(arg, "--browser"))) {
    return { opaque: `${ctx.bin} help --viewer or --browser runs the browser it names, or the configured one` };
  }
  return NPM_LIST_ROW;
}

/** OpenSSL's options that load a module (a shared library) into the command, spelled `-x`, `--x` or `-x=v`. */
const OPENSSL_MODULE_OPTIONS: readonly string[] = ["engine", "provider", "provider-path"];

/**
 * Does this `openssl` digest load a module: `-engine` (an id or a library
 * path), `-provider` (a name or a module path), `-provider-path`, or an
 * `OPENSSL_*` variable in front of it (`OPENSSL_CONF` names a configuration
 * that can load either)?
 */
function opensslLoadsModule(ctx: RuleContext): boolean {
  if (assigns(ctx, (name) => name.startsWith("OPENSSL_"))) return true;
  return ctx.args.some((arg) => {
    if (!arg.startsWith("-")) return false;
    const bare = arg.slice(arg.startsWith("--") ? 2 : 1);
    const equals = bare.indexOf("=");
    return OPENSSL_MODULE_OPTIONS.includes(equals === -1 ? bare : bare.slice(0, equals));
  });
}

// ===========================================================================
// Packaging and archives (APRV-397)
// ===========================================================================

/**
 * The read-only packaging and archive tools, and the one rule they share.
 *
 * ## What was wrong
 *
 * A release verification is mostly reading: pack a tarball, list what is in it,
 * unpack it somewhere disposable, hash a file, decode a base64 blob, ask a
 * binary its version. Every one of those commands was `unclassified` until this
 * task, so every one of them was DENIED, and the verifier that met the wall on
 * 2026-09-20 did the work anyway by fetching the tarball with `curl` and
 * parsing it in a script: a chain of network and interpreter calls in place of
 * six readers. A gate that refuses the legible spelling and leaves the
 * illegible one open has made the session less inspectable rather than safer.
 *
 * ## The one rule
 *
 * Each of these commands either reads what it names or writes into a
 * destination it names, and the destination is in the text. So they are decided
 * by the arithmetic {@link refineRm} already uses, hoisted into
 * {@link scopedWrite}: a destination strictly under a scratch root the CALLER
 * resolved is the agent's own space, a relative destination is the workspace,
 * and an absolute path anywhere else, a `..` segment, or a value the text cannot
 * read is out of scope.
 *
 * ## Why the out-of-scope answer is a class that already exists
 *
 * {@link OUT_OF_SCOPE_WRITE_CLASS} is `files.delete.out_of_scope`, which is
 * what `rm` and `find -delete` already answer for a destructive file operation
 * the text places outside the workspace. Minting `files.write.out_of_scope`
 * instead would have been the one change here capable of loosening something: a
 * class no policy names resolves by `defaults.autonomy` (SPEC.md §7), so in
 * every deployment whose defaults are permissive a brand-new name arrives
 * autonomous, while the existing class is held at `manual` by the reference
 * policy and by this repository's. An extraction is also honestly described by
 * it: unpacking an archive over a directory overwrites whatever it finds there,
 * which is the destruction the class is about.
 *
 * The strictness this inherits is `rm`'s, and it is deliberate. An ABSOLUTE
 * destination is out of scope even when it happens to sit inside the checkout,
 * because this file holds no workspace root, and the read roots it does hold
 * are a read notion that must not become a write authorization.
 */
const OUT_OF_SCOPE_WRITE_CLASS = "files.delete.out_of_scope";

/** The one rule id every out-of-scope packaging destination reports. */
const OUT_OF_SCOPE_WRITE_RULE = "packaging-write-out-of-scope";

/**
 * A destination a flag names, as a list {@link scopedWrite} can read.
 *
 * Three answers, and the third is the one worth naming: `[]` when the flag is
 * absent (the command writes where it stands, which is the working directory),
 * `[value]` when the flag names something the text can read, and `[null]` when
 * the flag is PRESENT and its value is not in the words. The last is a refusal
 * rather than an absence, because a flag present with nothing readable after it
 * would otherwise be answered as "no destination named" and take the looser
 * branch.
 */
function namedDestination(
  args: readonly string[],
  names: readonly string[],
): readonly (string | null)[] {
  if (!hasFlag(args, names)) return [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (!names.includes(name)) continue;
    if (equals !== -1) {
      const value = arg.slice(equals + 1);
      return [value.length === 0 ? null : value];
    }
    const value = args[index + 1];
    return [value === undefined || isFlag(value) ? null : value];
  }
  return [null];
}

/**
 * The class of a write into destinations the command names (APRV-397).
 *
 * The same fail-closed branches {@link refineRm} has, in the same order,
 * against the same roots: all-scratch loosens, and an unreadable destination, an
 * absolute one, or a `..` segment is out of scope with the destination BOUND so
 * an approver is told which path earned the class. An empty destination list is
 * the working directory, which this file cannot see and must not guess at, so it
 * takes the row's own workspace answer exactly as `rm` with no target does.
 */
function scopedWrite(
  ctx: RuleContext,
  destinations: readonly (string | null)[],
  rule: string,
): Refinement {
  const named = destinations.filter((entry): entry is string => entry !== null);
  if (named.length < destinations.length) {
    return { class: OUT_OF_SCOPE_WRITE_CLASS, rule: OUT_OF_SCOPE_WRITE_RULE };
  }
  if (allTargetsAreScratch(named, ctx.context.scratchRoots ?? [])) {
    return { class: "files.write.workspace", rule };
  }
  for (const destination of named) {
    if (
      destination.startsWith("/") ||
      pathSegments(destination).includes("..") ||
      isUnknownValue(destination)
    ) {
      return { class: OUT_OF_SCOPE_WRITE_CLASS, rule: OUT_OF_SCOPE_WRITE_RULE, path: destination };
    }
  }
  return { class: "files.write.workspace", rule };
}

/**
 * An argv that asks a binary about itself: a version or a usage string.
 *
 * The harness table has its own copy of this idea ({@link HARNESS_PROBE_FLAGS})
 * and keeps it, because a harness probe still EXECUTES a whole second agent's
 * binary and is named in {@link CODE_EXECUTING_RULES} for that reason. This one
 * is the package managers', where `npm --version` prints a string and starts
 * nothing at all. `-v` is here and absent there: it is npm's version flag and
 * nothing else's.
 */
const VERSION_PROBE_FLAGS: readonly string[] = ["--version", "-v", "-V", "--help", "-h"];

/** Is this argv nothing but probe flags? One word at minimum, so a bare binary is not a probe. */
function isVersionProbe(args: readonly string[]): boolean {
  return args.length > 0 && args.every((arg) => VERSION_PROBE_FLAGS.includes(arg));
}

/** Positionals, with the values of value-taking flags left out of the count. */
function positionalsBesideValues(args: readonly string[], valueFlags: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (isFlag(arg)) {
      if (valueFlags.includes(arg)) index += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** `npm pack`'s flags whose value is a path or a workspace name, never a package spec. */
const NPM_PACK_VALUE_FLAGS: readonly string[] = ["--pack-destination", "--workspace", "-w"];

/**
 * Does this `npm pack` argument name something on disk rather than a registry
 * package?
 *
 * A path, in the spellings npm accepts for one. Everything else is a package
 * spec, which `npm pack` resolves by FETCHING it, and a value the text cannot
 * read is a spec too: the looser reading of an unreadable argument is the one
 * that lets a download through as a local pack.
 */
function isLocalPackSpec(spec: string): boolean {
  if (isUnknownValue(spec)) return false;
  if (spec.startsWith(".") || spec.startsWith("/")) return true;
  return spec.includes("/") && !spec.startsWith("@");
}

/**
 * `npm pack` — a tarball into the working directory, or into
 * `--pack-destination`.
 *
 * Two answers beside the scoped write. A positional naming a REGISTRY package
 * is `network.call`, because that spelling downloads the package before it packs
 * it and the tarball it then writes is beside the point. And the write itself
 * runs the package's own `prepack` and `prepare` scripts, which is why the rule
 * id is in {@link CODE_EXECUTING_RULES}.
 */
function refineNpmPack(ctx: RuleContext): Refinement {
  const specs = positionalsBesideValues(ctx.args, NPM_PACK_VALUE_FLAGS).slice(1);
  if (specs.some((spec) => !isLocalPackSpec(spec))) {
    return { class: "network.call", rule: "npm-pack-remote" };
  }
  return scopedWrite(ctx, namedDestination(ctx.args, ["--pack-destination"]), "npm-pack");
}

/**
 * `npm init` — `package.json` into the working directory.
 *
 * No flag moves it, so there is no destination to scope and the answer is the
 * workspace write the row declares. `npm init <pkg>` is a different act, since
 * it downloads an initializer and runs it, which is `npm exec` wearing another
 * name; it takes its own rule id and its seat in {@link CODE_EXECUTING_RULES}
 * beside `npm-script`.
 */
function refineNpmInit(ctx: RuleContext): Refinement {
  const initializer = positionalsBesideValues(ctx.args, ["--workspace", "-w"]).slice(1);
  return initializer.length === 0
    ? { class: "files.write.workspace", rule: "npm-init" }
    : { class: "files.write.workspace", rule: "npm-init-create" };
}

/** `tar`'s long spellings of each mode, beside the one-letter ones. */
const TAR_LIST_FLAGS: readonly string[] = ["--list"];
const TAR_EXTRACT_FLAGS: readonly string[] = ["--extract", "--get"];
const TAR_CREATE_FLAGS: readonly string[] = [
  "--create",
  "--append",
  "--update",
  "--delete",
  "--concatenate",
  "--catenate",
];

/** The argv that ask `tar` about itself and open no archive at all. */
const TAR_PROBE_FLAGS: readonly string[] = ["--version", "--help", "--usage"];

/**
 * The mode letters `tar` was given, from the short bundles and the old-style
 * first word.
 *
 * `tar xzf a.tgz` carries no dash at all, and it is the spelling most sessions
 * write, so a rule that read only `-x` would answer the common form with a
 * refusal. Only the FIRST word can be an old-style bundle, and a word is read as
 * a bundle only when it is letters and nothing else: `-fa.tgz` is a glued
 * filename, and a letter taken out of a filename is a mode the command never
 * named. Dropping such a word costs a refusal (the mode becomes unreadable) and
 * can never invent a read.
 */
function tarModeLetters(args: readonly string[]): string {
  let letters = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (/^-[A-Za-z]+$/u.test(arg)) letters += arg.slice(1);
    else if (index === 0 && /^[A-Za-z]+$/u.test(arg)) letters += arg;
  }
  return letters;
}

/** The tar letters that consume the next word, which is what makes a bundle ambiguous. */
const TAR_VALUE_LETTERS: readonly string[] = ["f", "C"];

/** The option letters of a tar word, or `null` when it is not a bundle of them. */
function tarBundle(arg: string, index: number): string | null {
  if (/^-[A-Za-z]+$/u.test(arg)) return arg.slice(1);
  if (index === 0 && /^[A-Za-z]+$/u.test(arg)) return arg;
  return null;
}

/**
 * The value a tar flag carries, in every spelling tar accepts for it.
 *
 * The glued bundle is the whole reason this exists rather than
 * {@link namedDestination}: `tar -czf out.tgz src` names its archive with an
 * `f` buried in `-czf`, which an exact-word flag match cannot see, and a rule
 * that missed it would answer the commonest spelling of a create with the
 * looser branch.
 *
 * One bundle carrying BOTH value-taking letters (`-xCf`) is `null`, which
 * {@link scopedWrite} refuses: which of the following words feeds which letter
 * depends on tar's own option order, so the destination is not in the text
 * (SPEC.md §11.1, ambiguity resolves to the stricter class).
 */
function tarFlagValue(
  args: readonly string[],
  letter: string,
  longNames: readonly string[],
): readonly (string | null)[] {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (longNames.includes(name)) {
      if (equals === -1) {
        const next = args[index + 1];
        return [next === undefined || isFlag(next) ? null : next];
      }
      const value = arg.slice(equals + 1);
      return [value.length === 0 ? null : value];
    }
    const bundle = tarBundle(arg, index);
    if (bundle === null || !bundle.includes(letter)) continue;
    if (TAR_VALUE_LETTERS.filter((candidate) => bundle.includes(candidate)).length > 1) {
      return [null];
    }
    const next = args[index + 1];
    return [next === undefined || isFlag(next) ? null : next];
  }
  return [];
}

/**
 * `tar` — a listing reads, an extraction writes where `-C` points, a creation
 * writes the archive `-f` names.
 *
 * The write branch is checked FIRST and takes both destinations when one command
 * names both modes, because `tar` resolves a contradictory mode by its own
 * option order and the stricter reading is the one that assumes it writes.
 *
 * A mode the text does not carry is `opaque` rather than a guess, and that is
 * the honest code for it: a `tar` whose mode is not in its words is a command
 * whose effect is not in its words, which is what {@link OPAQUE_BINS} refuses
 * for the same reason.
 */
function refineTar(ctx: RuleContext): Refinement {
  const letters = tarModeLetters(ctx.args);
  const extracting = letters.includes("x") || hasFlag(ctx.args, TAR_EXTRACT_FLAGS);
  const creating =
    ["c", "r", "u", "A"].some((letter) => letters.includes(letter)) ||
    hasFlag(ctx.args, TAR_CREATE_FLAGS);
  if (extracting || creating) {
    const destinations = [
      ...(extracting ? tarFlagValue(ctx.args, "C", ["--directory"]) : []),
      ...(creating ? tarFlagValue(ctx.args, "f", ["--file"]) : []),
    ];
    return scopedWrite(ctx, destinations, extracting ? "tar-extract" : "tar-create");
  }
  if (letters.includes("t") || hasFlag(ctx.args, TAR_LIST_FLAGS)) {
    return { class: "read.shell", rule: "tar-list" };
  }
  if (ctx.args.length > 0 && ctx.args.every((arg) => TAR_PROBE_FLAGS.includes(arg))) {
    return { class: "read.shell", rule: "tar-probe" };
  }
  return { opaque: "tar names no mode this classifier can read" };
}

/**
 * `gunzip` — the stdout, test and list forms read; every other form REPLACES a
 * file.
 *
 * The default is the trap: `gunzip pkg.tgz` removes `pkg.tgz` and leaves
 * `pkg.tar` in its place, so the plain spelling is a write of the path it names.
 * Three flags leave the disk alone: `-c`/`--stdout` decompresses to standard
 * output, `-t`/`--test` checks the integrity of the archive, and `-l`/`--list`
 * prints the compressed and uncompressed sizes, the ratio and the member name.
 * A listing is the same kind of act as `tar -t` beside it and belongs in the
 * same class. `-k` (`--keep`) is deliberately not a read: it spares the input
 * and still creates the output.
 */
function refineGunzip(ctx: RuleContext): Refinement {
  const reading =
    hasShortFlag(ctx.args, ["c", "t", "l"]) ||
    hasFlag(ctx.args, ["--stdout", "--to-stdout", "--test", "--list"]);
  return reading
    ? { class: "read.shell", rule: "gunzip-read" }
    : scopedWrite(ctx, ctx.positionals, "gunzip-write");
}

/** `base64` — a read of what it names, unless `-o` names a file to write. */
function refineBase64(ctx: RuleContext): Refinement {
  const destination = namedDestination(ctx.args, ["-o", "--output"]);
  return destination.length === 0
    ? { class: "read.shell", rule: "base64-read" }
    : scopedWrite(ctx, destination, "base64-write");
}

/**
 * `openssl`'s digest subcommands, and only those.
 *
 * The row names the digests rather than the binary, so `openssl enc`, `genrsa`,
 * `req`, `rand` and `s_client` stay exactly as unclassified as they were. Each
 * of those writes key material, encrypts, or opens a socket, and none of them is
 * what a release verification runs; a row for the binary would have swept all of
 * them into a read.
 */
const OPENSSL_DIGEST_SUBS: readonly string[] = [
  "dgst",
  "md5",
  "sha1",
  "sha256",
  "sha384",
  "sha512",
];

/** `openssl dgst …` — a read of its named files, unless `-out` names one to write. */
function refineOpensslDigest(ctx: RuleContext): Refinement {
  if (opensslLoadsModule(ctx)) return { opaque: "openssl loads the module -engine, -provider or an OPENSSL_ variable names" };
  const destination = namedDestination(ctx.args, ["-out"]);
  return destination.length === 0
    ? { class: "read.shell", rule: "openssl-digest" }
    : scopedWrite(ctx, destination, "openssl-digest-out");
}

/**
 * `git tag` — the listing forms read (APRV-397).
 *
 * APRV-305 gave the whole verb `release.publish`, which is right for the half
 * of it that creates, moves, signs and deletes tags: a tag is the name a
 * release was published under. It is wrong for the other half. `git tag -l` is
 * a listing of local refs, and on 2026-09-20 it put a nine-minute question on a
 * phone during a state check. Nothing about a listing reaches a registry, a
 * remote or a consumer, and the class it takes is `read.shell`, the class every
 * other reader of local repository metadata takes (`git log`, `git branch`,
 * `git status`).
 *
 * The split is an ALLOWLIST of the flags that list, and that direction is the
 * whole safety argument: a flag this rule has never heard of is a creation, so a
 * future `git tag` option cannot arrive as a read by default. A positional is a
 * TAG NAME, which creates one, unless `-l` is present and makes it a pattern.
 * The shape mirrors {@link refineGitBranch}, which splits read and write halves
 * of one verb for the same reason.
 */
const GIT_TAG_READ_FLAGS: readonly string[] = [
  "-l",
  "--list",
  "-n",
  "-i",
  "--ignore-case",
  "--omit-empty",
  "--column",
  "--no-column",
  "--color",
  "--no-color",
];

/** Listing flags whose next word is a value rather than a tag name. */
const GIT_TAG_READ_VALUE_FLAGS: readonly string[] = [
  "--contains",
  "--no-contains",
  "--points-at",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
];

function refineGitTag(ctx: RuleContext): Refinement {
  const publish: Refinement = { class: "release.publish", rule: "git-tag" };
  const args = ctx.args.slice(1);
  const names: string[] = [];
  let listing = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (!isFlag(arg)) {
      names.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (name === "-l" || name === "--list") {
      listing = true;
      continue;
    }
    if (GIT_TAG_READ_FLAGS.includes(name) || /^-n\d+$/u.test(arg)) continue;
    if (GIT_TAG_READ_VALUE_FLAGS.includes(name)) {
      if (equals === -1) index += 1;
      continue;
    }
    // Everything the allowlist does not name: a creation, a deletion, a
    // signature, a force-move, and also a flag that did not exist when this rule
    // was written.
    return publish;
  }
  return names.length > 0 && !listing ? publish : { class: "read.shell", rule: "git-tag-read" };
}

/**
 * The methods a fetch may name and still be a read: GET, and HEAD, which is a
 * GET that discards the body. Everything else, including a method the
 * classifier cannot read, is a write as far as this file is concerned.
 */
const READ_METHODS: readonly string[] = ["GET", "HEAD"];

/** What a command line says about the HTTP method it will use. */
type MethodVerdict = "absent" | "read" | "other";

/**
 * Read the method out of a method-naming flag.
 *
 * `long` holds the exact spellings (`--request`, `-X`, `--method`), matched
 * both bare (`-X GET`) and joined (`--request=GET`); `short` is the short flag
 * whose value may be glued to it (`-XGET`). A flag present with a value we
 * cannot read, or with no value at all, is `other`: an unreadable method is a
 * method we must assume mutates.
 */
function readMethodFlag(
  args: readonly string[],
  long: readonly string[],
  short: string,
): MethodVerdict {
  let verdict: MethodVerdict = "absent";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    let value: string | undefined;
    if (long.includes(name)) {
      value = equals === -1 ? args[index + 1] : arg.slice(equals + 1);
    } else if (!arg.startsWith("--") && arg.startsWith(short) && arg.length > short.length) {
      value = arg.slice(short.length);
    } else {
      continue;
    }
    if (value === undefined || isUnknownValue(value) || !READ_METHODS.includes(value.toUpperCase())) {
      return "other";
    }
    verdict = "read";
  }
  // A short-flag bundle carrying the method letter without being the whole flag
  // (`-sSX POST`) hides its value from the scan above. This is a classifier over
  // shell text, not curl's option grammar, so the bundle itself is the answer.
  if (verdict === "absent" && hasShortFlag(args, [short.slice(1)])) return "other";
  return verdict;
}

/**
 * Flags that hand curl, wget or httpie a request body or an upload. Any one of
 * them makes the invocation a write whatever method it names, so they are
 * checked before the method is.
 */
const WEB_BODY_FLAGS: readonly string[] = [
  "-d",
  "--data",
  "--data-raw",
  "--data-ascii",
  "--data-binary",
  "--data-urlencode",
  "--json",
  "-F",
  "--form",
  "--form-string",
  "-T",
  "--upload-file",
  "--post-data",
  "--post-file",
  "--body-data",
  "--body-file",
];

/**
 * Flags that let a file supply options this classifier never sees. A curl
 * `-K config` can name any method and carry any body, so the invocation is
 * unreadable in the only sense that matters here and takes the stricter class.
 */
const WEB_CONFIG_FLAGS: readonly string[] = ["-K", "--config"];

/**
 * Is this httpie word a request item (`name=value`, `field:=1`, `file@path`)
 * rather than a URL? httpie turns request items into a JSON body and the method
 * into POST, so an item is a write.
 *
 * A URL is exempted by its scheme or its path separator, which keeps
 * `https://x/?a=b` a read; anything else carrying `=` or `@` is an item.
 */
function isHttpieRequestItem(word: string): boolean {
  if (word.startsWith("http://") || word.startsWith("https://")) return false;
  if (word.includes("/")) return false;
  return word.includes("=") || word.includes("@");
}

/**
 * curl, wget and httpie — a GET-shaped fetch is `read.web` (APRV-114).
 *
 * SPEC.md §7 already puts "web fetch, API GET" under `read.*`, and before this
 * refinement the classifier answered `network.call` for every one of them, so a
 * policy holding mutating calls at manual held every research fetch there too.
 * That is the APRV-83 shape of problem (a class too coarse to state the policy
 * the taxonomy already describes), and it takes the APRV-83 fix.
 *
 * The read branch is deliberately narrow: a body or upload flag, a method that
 * is not GET or HEAD, a config file that could hold either, a short-flag bundle
 * we decline to unbundle, or a bare `$VAR` that could expand into any of them
 * all take `network.call`. Over-classifying a read as a write costs one
 * approval; the reverse runs an unreviewed write.
 */
function refineWebFetch(ctx: RuleContext): Refinement {
  const write: Refinement = { class: "network.call", rule: "web-write" };
  // The method flag may carry its value glued on (`-XGET`), and those letters
  // are not a short-flag bundle; scanning them for body letters would read the
  // `T` in `GET` as an upload. The method is read on its own below.
  const bundles = ctx.args.filter((arg) => arg.startsWith("--") || !arg.startsWith("-X"));
  if (hasFlag(ctx.args, WEB_BODY_FLAGS) || hasShortFlag(bundles, ["d", "F", "T"])) return write;
  if (hasFlag(ctx.args, WEB_CONFIG_FLAGS) || hasShortFlag(bundles, ["K"])) return write;
  // A word that is an unexpanded expansion, or that came out of a command
  // substitution, is not a URL we can read; it is whatever the environment puts
  // there, flags included.
  if (ctx.substituted || ctx.args.some((arg) => arg.startsWith("$"))) return write;
  if (readMethodFlag(ctx.args, ["-X", "--request", "--method"], "-X") === "other") return write;
  if (ctx.bin === "http" || ctx.bin === "httpie") {
    // httpie names its method in a bare word and its body in request items.
    // Every bare word is tested for the method, not only the first: a flag
    // value ahead of it (`http -a user:pass POST url`) shifts its position, and
    // this classifier does not know which flags take values.
    for (const positional of ctx.positionals) {
      if (/^[A-Z]+$/u.test(positional) && !READ_METHODS.includes(positional)) return write;
      if (isHttpieRequestItem(positional)) return write;
    }
  }
  return { class: "read.web", rule: "web-read" };
}

/**
 * Flags that give `gh api` a request body. `-f`/`-F` here are gh's field flags,
 * not curl's form and upload ones, and `--input` reads a body from a file.
 */
const GH_API_FIELD_FLAGS: readonly string[] = ["-f", "--field", "-F", "--raw-field", "--input"];

// ---------------------------------------------------------------------------
// GitHub metadata on the repository's own remote (APRV-268)
// ---------------------------------------------------------------------------

/**
 * Nudging the forge about THIS checkout's own repository.
 *
 * From the log, 2026-09-05: of 52 `network.call` questions since 2026-08-17, 48
 * were approved, and three forms account for the bulk of them: `gh api graphql`
 * queries, `gh pr update-branch` and `gh run rerun`, all against this
 * repository's own origin. Sending things is what `network.call` is FOR (a
 * webhook, an email, an arbitrary POST), and those stay manual. Asking GitHub a
 * question about the repository the checkout already tracks, or telling it to
 * redo bookkeeping about work already pushed, is a different act, and it had no
 * class of its own to be granted through.
 *
 * The class is exactly three forms wide, and that width is the point. APRV-268
 * first drew it wider, over `gh pr view`, `gh run list`, `gh issue view` and a
 * plain `gh api` GET as well. Those were already `read.vcs.remote`, which this
 * repository's policy makes autonomous, and an undeclared class falls to the
 * manual default: moving them would have RAISED friction on the commonest reads
 * in the repo to buy a class none of them needed. So the rule covers only the
 * forms the log showed as `network.call`, and every read keeps the class it had.
 *
 * The class sits beside `read.vcs.remote` and `vcs.pr.open`: same forge, same
 * repository, and no payload of the operator's authorship leaves the machine.
 * Two of the three are metadata MUTATIONS (`pr update-branch`, `run rerun`), in
 * because what they change is the forge's own bookkeeping about work already
 * pushed, not content: the merge-base of a branch, a re-run of a workflow that
 * already ran.
 */
const REMOTE_META_CLASS = "vcs.remote.meta";

/**
 * Flags that point `gh` at a repository other than the checkout's own, or at
 * another forge entirely.
 *
 * The classifier is pure: it cannot resolve `origin`, so it cannot tell
 * `-R approval-md/approval-md` (this repository, named explicitly) from
 * `-R someone/else`. It therefore treats EVERY one of these as foreign and
 * falls back to today's class. Over-classifying costs one approval prompt; the
 * other direction would let `gh api -R victim/repo` ride a rule written for
 * this repository's own metadata.
 */
const GH_FOREIGN_TARGET_FLAGS: readonly string[] = ["-R", "--repo", "--hostname"];

/**
 * Does this invocation use gh's DEFAULT repository resolution?
 *
 * `gh` with no `-R`/`--repo` resolves the repository from the checkout's git
 * remotes, which is exactly "the checkout's own origin repository" — the only
 * form this rule vouches for. A substitution or an unexpanded `$VAR` anywhere
 * in the argv hides words the classifier never sees, one of which could be a
 * `--repo`, so those are foreign too.
 */
function isOwnRepoInvocation(ctx: RuleContext): boolean {
  if (ctx.substituted) return false;
  if (ctx.args.some((arg) => arg.includes("$"))) return false;
  return !hasFlag(ctx.args, GH_FOREIGN_TARGET_FLAGS);
}

/**
 * The gh noun/action pairs that are metadata on the repository's own remote.
 *
 * Exactly the two the log showed as `network.call`, and no wider. Every other
 * action on these nouns keeps the class it had: `gh pr view`, `gh pr list`,
 * `gh pr checks`, `gh pr diff`, `gh pr status`, `gh run view`, `gh run list`
 * and `gh issue view/list` stay `read.vcs.remote`, `gh pr create` stays
 * `vcs.pr.open`, `gh pr merge` stays `vcs.push.main`. A rule that grew by
 * analogy would be a rule nobody reviewed.
 */
const GH_META_ACTIONS: Readonly<Record<string, readonly string[]>> = ownTable({
  pr: ["update-branch"],
  run: ["rerun"],
});

/**
 * The GraphQL keyword that turns a query into a write.
 *
 * Matched as a word so a field named `mutationCount` cannot trip it and a
 * `mutation(` cannot slip past. Anchored nowhere: an operation can appear
 * anywhere in a document, and a document with a mutation anywhere in it is a
 * mutation.
 */
const GRAPHQL_MUTATION = /(^|[^A-Za-z0-9_])mutation([^A-Za-z0-9_]|$)/u;

/**
 * Is this `gh api graphql` call a pure query?
 *
 * Every word of the invocation is searched, because gh takes the document in a
 * field (`-f query=…`, `--field query=@file`) and the classifier does not know
 * gh's option grammar well enough to say which word is the document. Two ways
 * to answer no, both fail-closed: the text contains `mutation` anywhere, or it
 * reads the document from a file (`@path`, `--input`), whose contents this
 * classifier will never see.
 */
function isGraphqlQueryOnly(args: readonly string[]): boolean {
  if (hasFlag(args, ["--input"])) return false;
  for (const arg of args) {
    if (GRAPHQL_MUTATION.test(arg)) return false;
    // `-f query=@file` and `--field query=@-` read the document from elsewhere.
    const equals = arg.indexOf("=");
    if (equals !== -1 && arg.slice(equals + 1).startsWith("@")) return false;
  }
  return true;
}

/**
 * `gh api` — a GET reads as it always has (APRV-114); a GraphQL query on this
 * checkout's own repository is metadata (APRV-268); everything else is a call.
 *
 * gh defaults to GET, and to POST the moment a field appears, so those two flag
 * families were the whole test before APRV-268 and remain it: a bodyless,
 * methodless call is `read.vcs.remote`, whatever repository it names, exactly as
 * it has classified since APRV-114.
 *
 * GraphQL is the one shape that test could not read, and the only thing APRV-268
 * moves here. A query is carried in a field, so `gh api graphql -f query='query
 * {…}'` looks exactly like a POST and classified `network.call`, which is how a
 * run of approved read questions came to sit in the log. It is promoted only out
 * of `network.call`, never out of the read class: the branch below runs after
 * the GET test, so a form that read before still reads.
 *
 * The row this refines also matches `auth`, `gist`, `secret` and `workflow`,
 * which stay `network.call` unconditionally.
 */
function refineGhApi(ctx: RuleContext): Refinement {
  if (ctx.sub !== "api") return { class: "network.call", rule: "gh-api" };
  const bundles = ctx.args.filter((arg) => arg.startsWith("--") || !arg.startsWith("-X"));
  const methodIsWrite = readMethodFlag(ctx.args, ["-X", "--method"], "-X") === "other";
  const bodied =
    hasFlag(ctx.args, GH_API_FIELD_FLAGS) ||
    hasShortFlag(bundles, ["f", "F"]) ||
    ctx.substituted ||
    ctx.args.some((arg) => arg.startsWith("$")) ||
    methodIsWrite;
  // Unchanged by APRV-268: no body and no method is a GET, and a GET reads.
  if (!bodied) return { class: "read.vcs.remote", rule: "gh-api-read" };
  // The one carve-out: a GraphQL document carrying no `mutation`, on the
  // repository gh resolves from this checkout's own remotes. Anything the
  // classifier cannot read (a document from a file, a `$VAR`, an explicit
  // `--repo`) fails closed to the class it had.
  if (
    ctx.positionals[1] === "graphql" &&
    !methodIsWrite &&
    isOwnRepoInvocation(ctx) &&
    isGraphqlQueryOnly(ctx.args)
  ) {
    return { class: REMOTE_META_CLASS, rule: "gh-api-graphql-query" };
  }
  return { class: "network.call", rule: "gh-api-write" };
}

/** Does this path invoke the compiled `approval` CLI? */
function isGateEntrypoint(path: string): boolean {
  const segments = pathSegments(path);
  const last = segments[segments.length - 1];
  // The repository-root wrapper (`cli.js`, `./cli.js`), or the compiled entry
  // point under dist/. A `cli.js` in some other directory is just a script.
  if (last === "cli.js") {
    const dir = segments.slice(0, -1).filter((segment) => segment !== ".");
    return dir.length === 0;
  }
  if (last !== "main.js") return false;
  return segments.slice(0, -1).join("/").endsWith("dist/src/cli");
}

/**
 * The `approval` invocations that are NOT pass-through (APRV-125, APRV-214).
 *
 * Everything else this CLI does is the enforcement path itself, and gating the
 * gate with the gate deadlocks or recurses (see {@link GATE_SELF_CLASS}). `log
 * sync` and `log advance` are different in kind: they move the log FILE and
 * they drive git against a shared remote, which is a real-world effect, and the
 * policy has to be able to hold them at manual while trust builds and to relax
 * them independently later.
 *
 * `gate open` and `gate close` (APRV-214, amended SPEC.md §5.2) are different
 * in the same way and more so: opening the window SUSPENDS the policy for every
 * harness tool call under the root, which makes it the most consequential thing
 * this CLI can do. Classified `policy.core` it lands where APPROVAL.md already
 * puts the policy's own machinery, which today is `human-only`, so the hook
 * denies an agent running the ceremony with `hook-class-human-only` — the
 * classification lock, sitting behind the terminal lock and the typed word.
 * `gate status` reports and writes nothing, so it stays pass-through.
 *
 * Naming them here is also what stops the prompt lying. Performed by hand, the
 * ritual reached the approver's phone as `policy.edit` over a protected path —
 * true, and useless. Classified by name it arrives as what it is.
 *
 * `policy attest --path` (APRV-338) is the newest member and the one that reads
 * a FLAG, because the flag is what changes the act. Without it the verb attests
 * the policy file or a gate organ, which are records about the gate's own
 * configuration; with it the verb ratifies protected TEXT, and that record is
 * what resolves SPEC.md's pending-sign-off suffix. An agent able to write one
 * could ratify its own amendments, so it is classified where the rest of the
 * gate's ceremonies are: `policy.core`, which this repository's policy holds
 * human-only, so the hook denies it with `hook-class-human-only` before the
 * verb's own `actor-not-human` refusal is ever reached. It mints no new class
 * (§11.1 invariant 9): `policy.core` already exists and is already in the row's
 * `emits`.
 *
 * `positionals` is read rather than `args` for the verb words, so a flag between
 * them cannot hide the verb: `approval --json log sync` is the same invocation.
 * `args` is read only where a flag is the act, as it is above.
 */
function refineApprovalVerb(
  positionals: readonly string[],
  args: readonly string[] = [],
): Refinement | null {
  const verb = positionals[0];
  const sub = positionals[1];
  if (verb === "policy" && sub === "attest" && hasFlag(args, ["--path"])) {
    return { class: "policy.core", rule: "approval-policy-signoff" };
  }
  if (verb === "quickstart") {
    return { class: "policy.core", rule: "approval-quickstart" };
  }
  if (verb === "log") {
    if (sub === "sync") return { class: "log.sync", rule: "approval-log-sync" };
    if (sub === "advance") return { class: "log.advance", rule: "approval-log-advance" };
    // APRV-220. Signing a checkpoint is the human's own ceremony, exactly as
    // `gate open` is: the whole value of a checkpoint is that an agent process
    // cannot produce one, and an agent that could run this verb could vouch for
    // a chain it had just written. Classified `policy.core`, which the
    // reference policy holds human-only, so the hook denies it with
    // `hook-class-human-only` — the classification lock, sitting behind the
    // vault passphrase an agent's environment does not carry. It mints no new
    // class (SPEC.md §11.1 invariant 9): `policy.core` already exists and is
    // already in this row's `emits`.
    if (sub === "checkpoint") return { class: "policy.core", rule: "approval-log-checkpoint" };
    // APRV-479. Taking over the log's lock from a holder no writer can prove
    // gone is a person's assertion, recorded under their name: an agent that
    // could run it could break a live writer's lock and fork the chain. The
    // same lock as `checkpoint`, for the same reason, and no new class.
    if (sub === "unlock") return { class: "policy.core", rule: "approval-log-unlock" };
    return null;
  }
  // APRV-546. Clearing the refusal record's lock is the operator's, as
  // clearing the ledger's is: the same class and no new one.
  if (verb === "refusals" && sub === "unlock") {
    return { class: "policy.core", rule: "approval-refusals-unlock" };
  }
  // APRV-455. `channel relay` records gestures attributed to an EdgeOS account
  // on the word of whoever holds a secret the LAUNCHER chose. An agent that
  // could start one with a secret of its own, and post to it, would write
  // records that read as transport-authenticated evidence from a person's
  // session, which a Telegram listener cannot be made to do without the bot
  // token. So starting it is the operator's ceremony: `policy.core`, held
  // human-only by the reference policy, and the hook denies it with
  // `hook-class-human-only`. A deployment starts it from its own launcher, as
  // the store's user, outside any agent's hook. It mints no new class (SPEC.md
  // §11.1 invariant 9).
  if (verb === "channel" && sub === "relay") {
    return { class: "policy.core", rule: "approval-channel-relay" };
  }
  if (verb === "gate") {
    if (sub === "open") return { class: "policy.core", rule: "approval-gate-open" };
    if (sub === "close") return { class: "policy.core", rule: "approval-gate-close" };
    return null;
  }
  // APRV-343. `policy apply` WRITES `APPROVAL.md`, which is the one file in this
  // repository nothing but a human's own hand may change: an agent that could
  // run it could widen the policy that governs it and then attest the result
  // through the amendment the verb goes on to run. Classified where the file
  // already is (`policy.core`, human-only in the reference policy), so the hook
  // denies it with `hook-class-human-only`, behind the verb's own
  // `apply-agent-actor` refusal. It mints no new class (SPEC.md §11.1 invariant
  // 9): `policy.core` already exists and already covers the policy's machinery.
  //
  // The other `policy` subcommands stay pass-through. `check` and `test` read,
  // `attest` and `amend` refuse a non-human actor in code and collect a human's
  // tap through a channel when an agent runs them, which is the widening
  // APRV-109 deliberately made — and neither of them writes the policy file.
  if (verb === "policy" && sub === "apply") {
    return { class: "policy.core", rule: "approval-policy-apply" };
  }
  // APRV-257. `setup checkpoint` MINTS the key `log checkpoint` signs with, so
  // an agent that could run it could mint a key, store it, and vouch for a
  // chain it had just written — the mechanism defeated at its source rather
  // than at its use. Classified where the use already is (`policy.core`,
  // human-only in the reference policy), so the hook denies it with
  // `hook-class-human-only`, behind the terminal check and the `--as` gate the
  // setup family already carries. It mints no new class (SPEC.md §11.1
  // invariant 9).
  //
  // The other `setup` subcommands stay pass-through. They write `.approval/env`
  // lines and OS keystore items, which the family's terminal check already
  // reserves to a human at a machine, and none of them mints a witness.
  if (verb === "setup" && sub === "checkpoint") {
    return { class: "policy.core", rule: "approval-setup-checkpoint" };
  }
  return null;
}

/**
 * One word of the CLI's own argv, as the classifier read it: its text, and
 * whether that text is exactly the bytes the shell hands over
 * ({@link LexWord.exact}, no substitution in it).
 */
interface CliWord {
  text: string;
  literal: boolean;
}

/** The registry's verbs as the words that name them, split by `human_only`. */
const REGISTRY_VERB_WORDS: readonly { words: readonly string[]; humanOnly: boolean }[] = VERB_REGISTRY.map(
  (spec) => ({
    words: [spec.name, ...(spec.subcommand === undefined ? [] : spec.subcommand.split(" "))],
    humanOnly: spec.human_only,
  }),
);

/** The registry's top-level verb names. */
const REGISTRY_VERB_NAMES: ReadonlySet<string> = new Set(VERB_REGISTRY.map((spec) => spec.name));

/** The words that ask the CLI for help or its version and nothing else. */
const CLI_HELP_WORDS: ReadonlySet<string> = new Set(["--help", "-h", "help", "--version", "-v", "version"]);

/** Does `words` begin with the words of some registry verb of this kind? */
function startsWithRegistryVerb(words: readonly CliWord[], humanOnly: boolean): boolean {
  return REGISTRY_VERB_WORDS.some(
    (verb) =>
      verb.humanOnly === humanOnly &&
      verb.words.every((word, at) => words[at]?.text === word && words[at]?.literal === true),
  );
}

/**
 * The words as the CLI's own dispatcher reads them: `--no-color` is taken out
 * anywhere before `--`, and the verb is then the first word left
 * (src/cli/main.ts).
 */
function cliReading(words: readonly CliWord[]): CliWord[] {
  const separator = words.findIndex((word) => word.text === "--");
  const near = separator === -1 ? words : words.slice(0, separator);
  return near.filter((word) => word.text !== "--no-color");
}

/**
 * What the approval CLI's own words ask for, past the named ceremonies of
 * {@link refineApprovalVerb}: `"listed"` when they are an agent verb, or a
 * stricter class.
 *
 * - A verb the registry marks `human_only` records or establishes a human's
 *   authority (src/cli/verb-registry.ts), and the MCP wrapper publishes none
 *   of them for the same reason. It classes `policy.core`, where the gate's
 *   other ceremonies are, in either reading of the words: the dispatcher's, or
 *   the flag-free positionals.
 * - Pass-through is an allowlist: the dispatcher's reading must begin with a
 *   registry verb that is not `human_only`, every word of it a literal the
 *   shell will not change, or be a bare help or version request. Anything
 *   else (a subcommand the registry does not name, a word the shell may still
 *   expand, a flag where the dispatcher reads the subcommand) classes
 *   `policy.core` too.
 *
 * Read from the registry rather than listed here, so a verb marked tomorrow
 * is held to the rule the day it is marked. No new class (SPEC.md §11.1
 * invariant 9).
 */
function approvalWordsAnswer(positionals: readonly string[], words: readonly CliWord[]): Refinement | "listed" {
  const flagFree = positionals.map((text) => ({ text, literal: true }));
  const cli = cliReading(words);
  if (startsWithRegistryVerb(flagFree, true) || startsWithRegistryVerb(cli, true)) {
    return { class: "policy.core", rule: "approval-human-only-verb" };
  }
  const first = cli[0];
  const second = cli[1];
  if (first === undefined) return "listed";
  if (first.literal && CLI_HELP_WORDS.has(first.text)) return "listed";
  if (
    first.literal &&
    REGISTRY_VERB_NAMES.has(first.text) &&
    second !== undefined &&
    second.literal &&
    CLI_HELP_WORDS.has(second.text)
  ) {
    return "listed";
  }
  if (startsWithRegistryVerb(cli, false)) return "listed";
  return { class: "policy.core", rule: "approval-unlisted-verb" };
}

/**
 * Is the command word the bare name `approval`, as the shell will hand it to
 * the PATH lookup, with no assignment in front of it?
 */
function isBareApprovalWord(ctx: RuleContext): boolean {
  return isTrustedGateCli(ctx.binWord, undefined, ctx.assigned, ctx.context);
}

/**
 * The one test of "this is the gate's own CLI" ({@link GATE_SELF_CLASS}),
 * shared by the `approval` row, the `node` row and the sandbox wrapper.
 *
 * Nothing assigned in front of the command, and either the bare literal word
 * `approval`, or the bare literal word `node` followed by a literal script
 * word that is spelled as the gate's entry point, with no `cd` earlier on the
 * line having moved the shell, and, where the caller can read the disk
 * ({@link ClassifierContext.gateEntry}), resolving to this installation's own
 * entry point.
 */
function isTrustedGateCli(
  bin: CliWord,
  script: CliWord | undefined,
  assigned: boolean,
  context: ClassifierContext,
): boolean {
  if (assigned || !bin.literal) return false;
  if (bin.text === "approval") return true;
  if (bin.text !== "node" || script === undefined || !script.literal || !isGateEntrypoint(script.text)) return false;
  const dir = context.shellDir;
  if (dir === null || (dir !== undefined && (dir.segments.length > 0 || dir.stack.length > 0))) return false;
  return context.gateEntry === undefined || context.gateEntry(script.text);
}

/** A lexed word as the trust test reads it: its text, and whether it is a literal. */
function cliWordOf(word: LexWord | undefined): CliWord {
  return { text: word?.text ?? "", literal: word !== undefined && word.exact && word.substitutions.length === 0 };
}

/**
 * `approval …` — the gate's own CLI.
 *
 * Pass-through (`gate.self`) needs three things: the words name an agent verb
 * ({@link approvalWordsAnswer}), and the command word is the bare name
 * `approval` with no environment assignment in front of it. The words may
 * only make the answer stricter: a named ceremony or a `policy.core` answer
 * holds whatever the command word is, and a CLI-shaped name that is not the
 * bare command (`./approval`, a path, an assignment in front) is otherwise
 * `unclassified`, as any program the table does not know.
 */
function refineApproval(ctx: RuleContext): Refinement {
  const named = refineApprovalVerb(ctx.positionals, ctx.args);
  if (named !== null) return named;
  const answer = approvalWordsAnswer(ctx.positionals, ctx.argWords);
  if (answer !== "listed") return answer;
  if (isBareApprovalWord(ctx)) return { class: GATE_SELF_CLASS, rule: "approval" };
  return {
    unclassified: `${ctx.binWord.text} is the gate's own CLI only as the bare command \`approval\` with nothing assigned in front of it`,
  };
}

// ---------------------------------------------------------------------------
// The gate's CLI spelled another way: stricter only
// ---------------------------------------------------------------------------

/** The names the gate's CLI is installed under: the package and its bin (package.json). */
const GATE_PACKAGE_NAMES: ReadonlySet<string> = new Set(["approval", "approval-md"]);

/** Is this package spec the gate's own package, any version, any case? */
function isGatePackageSpec(spec: string): boolean {
  const at = spec.indexOf("@", 1);
  const bare = (at === -1 ? spec : spec.slice(0, at)).toLowerCase();
  return GATE_PACKAGE_NAMES.has(bare);
}

/**
 * Is this path spelled like an entry point of the gate's CLI, wherever it
 * sits, in any case: a `cli.js` (or `cli`, which node resolves to it) in any
 * directory, a `…/dist/src/cli/main.js` (or `main`), or a file named as the
 * installed bin, `approval`? Wider than {@link isGateEntrypoint} on purpose,
 * because it only ever makes an answer stricter and never makes one
 * pass-through.
 */
function isCliShapedPath(path: string): boolean {
  const folded = pathSegments(path.toLowerCase());
  const last = folded[folded.length - 1];
  if (last === "cli.js" || last === "cli" || last === "approval") return true;
  return (last === "main.js" || last === "main") && folded.slice(-4, -1).join("/") === "dist/src/cli";
}

/**
 * Is this node script certainly the gate's entry point by its shape: the
 * entry point {@link isGateEntrypoint} names, in any case, with or without
 * the `.js` node would add? Never a trust answer.
 */
function isGateEntryShape(path: string): boolean {
  const folded = path.toLowerCase();
  return isGateEntrypoint(folded) || isGateEntrypoint(`${folded}.js`);
}

/**
 * How surely a package runner's word names the gate's CLI: `"certain"` for
 * the gate's package or bin name (an `npm:` alias of it included), `"possible"`
 * for a word that may resolve to it (a path or `file:` spec, a git or URL
 * spec, an entry point's shape, a word the shell may still change), else
 * `null`.
 */
function gatePackageSpelling(word: CliWord): "certain" | "possible" | null {
  if (!word.literal) return "possible";
  if (isFlag(word.text)) return null;
  const spec = word.text.toLowerCase();
  const alias = spec.indexOf("@npm:");
  const named = alias !== -1 ? spec.slice(alias + "@npm:".length) : spec.startsWith("npm:") ? spec.slice("npm:".length) : spec;
  if (isGatePackageSpec(named)) return "certain";
  if (named.startsWith(".") || named.startsWith("/") || named.startsWith("~") || named.includes(":")) return "possible";
  if (!named.startsWith("@") && named.includes("/")) return "possible";
  return isCliShapedPath(word.text) ? "possible" : null;
}

/**
 * The classes the gate's CLI gives the words after one of its spellings that
 * the trust test does not cover: a named ceremony's class
 * ({@link refineApprovalVerb}: `policy.core`, `log.sync`, `log.advance`),
 * `policy.core` for a human-only verb, and, where the spelling is certainly
 * the gate's (`wide`: its package or bin name, or its entry point's own
 * shape), `policy.core` for an unlisted verb too; where it only may be (a
 * `cli.js` of any directory, a path spec, a word the shell may still expand),
 * `policy.core` for a verb word the shell may still change. Each reading is
 * taken as written and with one leading `--` removed, since a runner passes
 * the words after its own `--` on. Empty when the words name an agent verb.
 */
function gateWordsClasses(words: readonly CliWord[], wide: boolean): ProtectedBeside[] {
  const readings = words[0]?.text === "--" ? [words, words.slice(1)] : [words];
  const found: ProtectedBeside[] = [];
  for (const reading of readings) {
    const args = reading.map((word) => word.text);
    const positionals = args.filter((arg) => !isFlag(arg));
    const named = refineApprovalVerb(positionals, args);
    if (named !== null && "class" in named) found.push({ class: named.class, rule: named.rule });
    const answer = approvalWordsAnswer(positionals, reading);
    if (answer !== "listed" && "class" in answer && (wide || answer.rule === "approval-human-only-verb")) {
      found.push({ class: answer.class, rule: answer.rule });
    }
    if (!wide) {
      const cli = cliReading(reading);
      const first = cli[0];
      const second = cli[1];
      const unread =
        (first !== undefined && !first.literal) ||
        (first !== undefined && REGISTRY_VERB_NAMES.has(first.text) && second !== undefined && !second.literal);
      if (unread) found.push({ class: "policy.core", rule: "approval-unlisted-verb" });
    }
  }
  return found;
}

/**
 * The most places a line may name as the script or command word of a runner
 * before the classifier stops reading it and refuses: each place costs one
 * read of the words after it.
 */
const GATE_PLACE_CAP = 32;

/**
 * The places `node` may be reading its script from: the first word that is
 * not an option, and each earlier word that may instead be an option's value
 * (an option without `=` right before it), or the word after `--`. Node's
 * options are not listed here; every place they may leave the script is
 * tried, which can only add classes.
 */
function nodeScriptPlaces(args: readonly string[]): number[] {
  const places: number[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] as string;
    if (word === "--") {
      if (at + 1 < args.length) places.push(at + 1);
      break;
    }
    if (isFlag(word)) continue;
    places.push(at);
    const before = args[at - 1];
    if (before === undefined || !isFlag(before) || before.includes("=")) break;
  }
  return places;
}

/**
 * The places a package runner may be reading its package or command word
 * from, by the same rule as {@link nodeScriptPlaces}: the first word that is
 * not an option, each earlier word directly after an option that may take it
 * as a value, or the word after `--`.
 */
function runnerPlaces(words: readonly CliWord[]): number[] {
  return nodeScriptPlaces(words.map((word) => word.text));
}

/**
 * Is this word a package runner's option that runs a shell string: `-c` (alone
 * or in a bundle of short options), `--call` or `--shell-mode`, in any
 * abbreviation the option parser may accept?
 */
function isRunnerShellOption(word: string): boolean {
  const equals = word.indexOf("=");
  const name = equals === -1 ? word : word.slice(0, equals);
  if (/^-[A-Za-z]+$/u.test(name)) return name.includes("c");
  if (!name.startsWith("--")) return false;
  return (name.length >= 3 && "--call".startsWith(name)) || (name.length >= 4 && "--shell-mode".startsWith(name));
}

/**
 * A package runner handed text it would run as a shell string, or more places
 * than the classifier reads: the refusal, else `null`. `before` holds the
 * runner's words in front of its subcommand.
 *
 * Where the runner itself reads the option: npm's own parser reads its flags
 * anywhere before a literal `--`, so for `npm exec` and `npm run` the whole
 * stretch counts; npx, pnpm, yarn and bun read theirs before the command word
 * only, so `npx prettier -c .` is prettier's `-c`. `bun exec` always runs a
 * shell string. A runner word holding a space, up to the command word, may be
 * split by a shell.
 */
function runnerRefusal(runner: string, before: readonly CliWord[], words: readonly CliWord[]): Refinement | null {
  if (runner === "bun exec") return { opaque: "bun exec runs a shell string the classifier does not read" };
  const places = runnerPlaces(words);
  if (places.length > GATE_PLACE_CAP || certainRunnerPlaces(words).length > GATE_PLACE_CAP) {
    return { opaque: `${runner} is handed more than ${String(GATE_PLACE_CAP)} words that may each be its command` };
  }
  const separator = words.findIndex((word) => word.text === "--");
  const command = places.length === 0 ? (separator === -1 ? words.length : separator) : (places[places.length - 1] as number);
  const ownReach = runner.startsWith("npm ") ? (separator === -1 ? words.length : separator) : command;
  const own = [...before, ...words.slice(0, ownReach)];
  if (own.some((word) => isRunnerShellOption(word.text))) {
    return { opaque: `${runner} with a shell-string option runs text the classifier does not read` };
  }
  const upToCommand = [...before, ...words.slice(0, Math.min(command + 1, words.length))];
  if (upToCommand.some((word) => /\s/u.test(word.text))) {
    return { opaque: `${runner} is handed a word with spaces where it reads its command, which a shell may split` };
  }
  return null;
}

/**
 * Every place a word is certainly the gate's own entry point by its shape
 * ({@link isGateEntryShape}), wherever it sits on a `node` line.
 */
function certainNodePlaces(words: readonly CliWord[]): number[] {
  const places: number[] = [];
  words.forEach((word, at) => {
    if (word.literal && isGateEntryShape(word.text)) places.push(at);
  });
  return places;
}

/**
 * Every place a word is certainly the gate's package or bin name
 * ({@link gatePackageSpelling} `"certain"`), wherever it sits on a runner's
 * line: a wrapper in front of it (`npx env approval …`) or a word the shell
 * may still change does not hide it.
 */
function certainRunnerPlaces(words: readonly CliWord[]): number[] {
  const places: number[] = [];
  words.forEach((word, at) => {
    if (word.literal && gatePackageSpelling(word) === "certain") places.push(at);
  });
  return places;
}

/** The subcommands through which npm, pnpm, yarn or bun run a package's bin. */
const RUNNER_SUBCOMMANDS: ReadonlySet<string> = new Set(["exec", "run", "run-script"]);

/**
 * `npm`, `pnpm`, `yarn` or `bun` running a script or a package's bin: the
 * row's own class, except a refusal where `exec`, `run` or `run-script` is
 * handed a shell string ({@link runnerRefusal}).
 */
function refineNpmScript(ctx: RuleContext): Refinement {
  const unchanged: Refinement = { class: "files.write.workspace", rule: "npm-script" };
  if (ctx.sub === null || !RUNNER_SUBCOMMANDS.has(ctx.sub)) return unchanged;
  const subAt = ctx.args.findIndex((arg) => !isFlag(arg));
  return runnerRefusal(`${ctx.bin} ${ctx.sub}`, ctx.argWords.slice(0, subAt), ctx.argWords.slice(subAt + 1)) ?? unchanged;
}

/**
 * The classes the gate's CLI gives a segment that may run it by a spelling the
 * trust test does not cover, to be ADDED beside the segment's own answer and
 * never put in its place.
 *
 * Of the two ways to keep "a CLI-shaped name can only make it stricter", this
 * is the first: the segment is classified exactly as before these spellings
 * were read (its row, the harness and skill-script readings, the protected-path
 * scans of its words), and each class found here rides beside that answer as
 * one more classified segment over the same text ({@link withGateBeside}), as
 * a protected path's class does. A refusal of the runner's own (a shell
 * string, too many places) is its row's, in place of the answer.
 *
 * Read: `node` at each place its script may be; `npx`, and the `exec`, `run`
 * and `run-script` of npm, pnpm, yarn or bun, at each place the package or
 * command word may be. A spelling that is CERTAINLY the gate's (its package
 * or bin name, its entry point's own shape) is read at every word of the
 * line, since a wrapper in front of it does not change what it runs; a
 * spelling that only may be (a path, a `cli.js` of any directory, a word the
 * shell may still change) is read at those places only. Both are bounded by
 * {@link GATE_PLACE_CAP}. A word followed by the gate's own name is left to
 * that name, which reads the same words without it.
 */
function gateBesideFor(ctx: RuleContext): ProtectedBeside[] {
  if (ctx.bin === "node") {
    if (hasFlag(ctx.args, ["-e", "--eval", "-p", "--print"])) return [];
    const places = nodeScriptPlaces(ctx.args);
    const certain = certainNodePlaces(ctx.argWords);
    if (places.length > GATE_PLACE_CAP || certain.length > GATE_PLACE_CAP) return [];
    const found: ProtectedBeside[] = [];
    for (const at of new Set([...places, ...certain])) {
      const word = ctx.argWords[at];
      if (word === undefined) continue;
      const sure = word.literal && isGateEntryShape(word.text);
      if (!sure && word.literal && !isCliShapedPath(word.text)) continue;
      found.push(...gateWordsClasses(ctx.argWords.slice(at + 1), sure));
    }
    return found;
  }
  let words: readonly CliWord[];
  // `run` and `run-script` name a SCRIPT of package.json, never a package
  // spec, so their words are read only for the gate's certain names.
  let scriptRunner = false;
  if (ctx.bin === "npx") {
    words = ctx.argWords;
  } else if (["npm", "pnpm", "yarn", "bun"].includes(ctx.bin) && ctx.sub !== null && RUNNER_SUBCOMMANDS.has(ctx.sub)) {
    words = ctx.argWords.slice(ctx.args.findIndex((arg) => !isFlag(arg)) + 1);
    scriptRunner = ctx.sub !== "exec";
  } else {
    return [];
  }
  const places = scriptRunner ? [] : runnerPlaces(words);
  const certain = certainRunnerPlaces(words);
  if (places.length > GATE_PLACE_CAP || certain.length > GATE_PLACE_CAP) return [];
  const found: ProtectedBeside[] = [];
  for (const at of new Set([...places, ...certain])) {
    const spelling = gatePackageSpelling(words[at] as CliWord);
    if (spelling === null) continue;
    const next = words[at + 1];
    if (next !== undefined && next.literal && isGatePackageSpec(next.text)) continue;
    found.push(...gateWordsClasses(words.slice(at + 1), spelling === "certain"));
  }
  return found;
}

/**
 * The gate-CLI classes collected for the segment being classified, or `null`
 * outside {@link classifySegment}. Each call of it holds its own list, so a
 * segment inside another never adds to the outer one's.
 */
let gateBesideSlot: ProtectedBeside[] | null = null;

/**
 * The outcome with each gate-CLI class it does not already carry added beside
 * it (`more`). A refusal stands as it is, and so does `gate.self`.
 */
function withGateBeside(outcome: SegmentOutcome, found: readonly ProtectedBeside[]): SegmentOutcome {
  // The trusted entry point reading its own verb (`gate.self`) is ranked by
  // the approval row already; nothing is added beside it.
  if (!outcome.ok || outcome.class === GATE_SELF_CLASS || found.length === 0) return outcome;
  const have = new Set([
    outcome.class,
    ...[outcome.also, outcome.patternAlso, outcome.parentAlso].flatMap((each) => (each === undefined ? [] : [each.class])),
    ...(outcome.more ?? []).map((entry) => entry.class),
  ]);
  const added: ProtectedBeside[] = [];
  for (const entry of found) {
    if (have.has(entry.class)) continue;
    have.add(entry.class);
    added.push(entry);
  }
  return added.length === 0 ? outcome : { ...outcome, more: [...(outcome.more ?? []), ...added] };
}

// ---------------------------------------------------------------------------
// Skill scripts (APRV-502)
// ---------------------------------------------------------------------------

/**
 * The class an interpreter run of a skill script takes: SPEC.md §7's
 * `exec.local`, "tests, lint, build, scripts inside the workspace". No new
 * class is minted; the classifier simply had no row that emitted this one.
 */
const SKILL_SCRIPT_CLASS = "exec.local";

/** The rule id for `bun` / `python` / `python3` running a skill script. */
export const SKILL_SCRIPT_RULE = "skill-script";

/** The rule id `refineNode` returns for `node` running a skill script. */
export const NODE_SKILL_SCRIPT_RULE = "node-skill-script";

/**
 * The flags an interpreter may carry BEFORE a skill script, per binary
 * (APRV-502). An ALLOWLIST: a flag outside it, a `--flag=value`, a lone `-`
 * (stdin) or `--` means the rule does not match at all, so the command keeps
 * exactly the answer it had before this rule existed (`unclassified` for
 * `bun --cwd /etc …` and `python3 -m x`, opaque for `python3 -c`, `node -e`).
 *
 * Every flag here is inert in the sense that matters: it changes neither WHICH
 * file runs nor where code comes from. A flag that takes a value (`--cwd`,
 * `--require`, `--import`, `-W`, `-X`) is absent on purpose, because its value
 * would be a second thing the interpreter loads or a different directory the
 * script path is read from. The same flags spelled through the environment
 * (`BUN_OPTIONS`, `NODE_OPTIONS`, `PYTHONPATH`, `PYTHONSTARTUP`, `HOME`) are
 * refused the same way: any `NAME=value` prefix on the segment declines the
 * shape ({@link matchRule}, `RuleContext.assigned`).
 */
const SKILL_SCRIPT_FLAGS: Readonly<Record<string, readonly string[]>> = ownTable({
  bun: ["--bun", "--smol"],
  node: ["--no-warnings", "--enable-source-maps", "--experimental-strip-types"],
  python: [],
  python3: [],
});

/**
 * Python's inert single-letter flags, alone or clustered (`-I`, `-IB`, `-OO`):
 * isolated mode, unbuffered, no bytecode, ignore `PYTHON*` variables, no user
 * site, no `site` import, optimise, quiet. None of them takes a value, so a
 * cluster cannot hide one; `-c`, `-m`, `-W` and `-X` are not letters here.
 */
const PYTHON_SKILL_SCRIPT_FLAGS = /^-[IuBEsSOq]+$/u;

/**
 * One segment of a skill-script path: non-empty, not `.` or `..`, not
 * flag-shaped, and free of anything a shell could expand (`$`, backtick, a
 * glob or brace character, a home shortcut) or a platform could read as a
 * separator (`\`).
 */
function isSkillScriptSegment(segment: string): boolean {
  if (segment.length === 0 || segment === "." || segment === "..") return false;
  if (segment.startsWith("-")) return false;
  return !/[*?[\]{}$`~\\]/u.test(segment);
}

/**
 * Is `word` a skill-script path, in exactly one of the two shapes (APRV-502)?
 *
 * - Relative: `skills/<skill>/scripts/<file>`, with any number of leading
 *   `./` normalised away. Four segments, no more: `skills/x/scripts/sub/f.ts`
 *   and `.hermes/skills/x/scripts/f.ts` are not this shape.
 * - Absolute: a path ending `.hermes/skills/<skill>/scripts/<file>` or
 *   `.hermes/profiles/<p>/skills/<skill>/scripts/<file>`, the same Hermes-home
 *   grammar {@link protectedPathClass} reads (a profile home is a home of its
 *   own, one level down).
 *
 * Every segment of either shape, the absolute prefix included, must pass
 * {@link isSkillScriptSegment}: an empty segment (`skills//x`), a `.` or `..`
 * anywhere, a glob, a variable or a backtick, and the shape does not match.
 * An unexpanded `$HERMES_HOME/skills/…` or `~/.hermes/skills/…` is therefore
 * not this rule; the text cannot say where it points.
 *
 * Text only, like everything in this file. Whether the file really sits in
 * the directory it was spelled in is `src/cli/hook.ts`'s disk pass, which can
 * only tighten this answer.
 */
export function isSkillScriptPath(word: string): boolean {
  if (word.startsWith("/")) {
    const parts = word.slice(1).split("/");
    if (!parts.every(isSkillScriptSegment)) return false;
    const n = parts.length;
    const tail = (offset: number): boolean =>
      parts[n - offset] === ".hermes" && parts[n - 4] === "skills" && parts[n - 2] === "scripts";
    if (n >= 5 && tail(5)) return true;
    return n >= 7 && parts[n - 6] === "profiles" && tail(7);
  }
  let rest = word;
  while (rest.startsWith("./")) rest = rest.slice(2);
  const parts = rest.split("/");
  return (
    parts.length === 4 &&
    parts.every(isSkillScriptSegment) &&
    parts[0] === "skills" &&
    parts[2] === "scripts"
  );
}

/**
 * The skill script this interpreter argv runs, or `null` when the argv is not
 * exactly `[allowlisted flags…] <skill-script path> [arguments…]` (APRV-502).
 *
 * Words AFTER the script are the script's own arguments and are not read here:
 * `python3 skills/agent-commons/scripts/search_forum.py --q x` is the shape.
 * They are still scanned for protected and credential paths by
 * `classifySegment`, which runs after the table and can only tighten.
 */
export function skillScriptArg(bin: string, args: readonly string[]): string | null {
  const allowed = SKILL_SCRIPT_FLAGS[bin];
  if (allowed === undefined) return null;
  const python = bin === "python" || bin === "python3";
  for (const arg of args) {
    if (!arg.startsWith("-")) return isSkillScriptPath(arg) ? arg : null;
    if (allowed.includes(arg)) continue;
    if (python && PYTHON_SKILL_SCRIPT_FLAGS.test(arg)) continue;
    // Anything else: a value-taking flag, `--flag=value`, inline code (`-c`,
    // `-e`, `-m`, `-p`), a lone `-` (stdin) or `--`. Not this rule.
    return null;
  }
  return null;
}

/** `bun` / `python` / `python3` running a skill script; binds the script path. */
function refineSkillScript(ctx: RuleContext): Refinement {
  // `matchRule` only lets this row match when `skillScriptArg` found a script,
  // so the fallback is unreachable; it is spelled as the row's own answer
  // rather than as a `null`, which would be read as "opaque".
  const script = skillScriptArg(ctx.bin, ctx.args);
  return script === null
    ? { class: SKILL_SCRIPT_CLASS, rule: SKILL_SCRIPT_RULE }
    : { class: SKILL_SCRIPT_CLASS, rule: SKILL_SCRIPT_RULE, path: script };
}

// ---------------------------------------------------------------------------
// Opaque agent code (APRV-510)
// ---------------------------------------------------------------------------

/**
 * The class an opaque program takes once a policy opens it: an inline program
 * or an interpreter run of a file the gate cannot read as a skill script.
 * Under `exec.*` (SPEC.md §7) beside `exec.local`, and deliberately not under
 * it: `exec.local` is code in the workspace the runtime may name, this is code
 * whose effect nothing here reads. A record of it says the program EXISTED
 * (its hash and length), never what it did: every tool call the program then
 * makes through the harness is its own hook event, and a shell command it
 * spawns is not seen at all.
 */
export const EXEC_CODE_CLASS = "exec.code";

/** The table row that matches the `exec.code` shape. */
export const EXEC_CODE_ROW = "exec-code";

/** The rule id of an inline program (`python3 -c`, `node -e`, ...). */
export const EXEC_CODE_INLINE_RULE = "exec-code-inline";

/** The rule id of an interpreter running a file (`python3 x.py`, `bun x.ts`). */
export const EXEC_CODE_FILE_RULE = "exec-code-file";

/**
 * The inline-program flag of each interpreter the shape knows (APRV-510).
 * `deno` is absent because its inline form is a subcommand (`deno eval`).
 * `node -p` / `--print` is absent on purpose: the brief's list, kept tight.
 */
const EXEC_CODE_INLINE_FLAGS: Readonly<Record<string, readonly string[]>> = ownTable({
  python: ["-c"],
  python3: ["-c"],
  node: ["-e", "--eval"],
  bun: ["-e", "--eval"],
  perl: ["-e", "-E"],
  ruby: ["-e"],
});

/** Every binary the `exec.code` row may match. */
const EXEC_CODE_BINS: readonly string[] = [...Object.keys(EXEC_CODE_INLINE_FLAGS), "deno"];

/**
 * The interpreters whose FILE runs take `exec.code`. `node <file>` is absent:
 * the table already answers it (`node-script`, `files.write.workspace`), and a
 * name the table classifies from its arguments is not re-read here.
 */
const EXEC_CODE_FILE_BINS: ReadonlySet<string> = new Set(["python", "python3", "bun"]);

/**
 * The file a `bun` run must name to be read as a file rather than a
 * subcommand: bun prefers a subcommand over a file of the same name, so only a
 * word that cannot be one (a script extension) is taken.
 */
const BUN_SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

/** Where an `exec.code` argv carries its program (an index into the args). */
export interface ExecCodeShape {
  mode: ExecCodeMode;
  /** Index into the args (the words after the binary) of the source word. */
  index: number;
}

/** A word as {@link execCodeShape} needs it: its text and whether the shell would change it. */
interface ExecShapeWord {
  exact: boolean;
  substitutions: readonly string[];
}

/**
 * The `exec.code` shape of an interpreter argv, or `null` (APRV-510).
 *
 * An ALLOWLIST, like {@link skillScriptArg}, and the same flags are inert here:
 *
 * - inline: `[inert flags…] <inline flag> <program>`, and NOTHING after the
 *   program, for every interpreter. A word after it is handed to the program
 *   (`sys.argv`, `process.argv`, `ARGV`), and a one-line loader
 *   (`python3 -c 'import sys; exec(sys.argv[1])' '<real program>'`) would put
 *   the real program there, outside the hash and inside the argv the payload
 *   carries verbatim (security review of APRV-510, finding 3a). `deno` is
 *   exactly `deno eval <program>`;
 * - file (python, python3 and bun only): `[inert flags…] <path> [args…]`,
 *   where the path is not a skill script (those are `exec.local`, APRV-502)
 *   and, for `bun`, carries a script extension.
 *
 * Anything else is not the shape: a value-taking flag, `--flag=value`, `-m`,
 * a lone `-` (stdin), an inline flag with no program, two programs, a cluster
 * hiding the inline flag (`-Ic`), and, when `words` is given, a source word the
 * shell would still change (`LexWord.exact`) or one built from a substitution:
 * the hash binds the program's bytes, so the word must BE them.
 */
export function execCodeShape(
  bin: string,
  args: readonly string[],
  words: readonly ExecShapeWord[] | null = null,
): ExecCodeShape | null {
  const exactAt = (index: number): boolean => {
    if (words === null) return true;
    const word = words[index];
    return word !== undefined && word.exact && word.substitutions.length === 0;
  };
  if (bin === "deno") {
    if (args.length !== 2 || args[0] !== "eval") return null;
    return exactAt(1) ? { mode: "inline", index: 1 } : null;
  }
  const inline = EXEC_CODE_INLINE_FLAGS[bin];
  if (inline === undefined) return null;
  const python = bin === "python" || bin === "python3";
  const inert = SKILL_SCRIPT_FLAGS[bin] ?? [];
  for (const [position, arg] of args.entries()) {
    if (inline.includes(arg)) {
      const index = position + 1;
      if (index !== args.length - 1) return null;
      return exactAt(index) ? { mode: "inline", index } : null;
    }
    if (!arg.startsWith("-")) {
      if (!EXEC_CODE_FILE_BINS.has(bin)) return null;
      if (isSkillScriptPath(arg)) return null;
      // Refuter N5: a device or process path is a descriptor, not a program
      // file (`/dev/stdin`, `/dev/fd/0`, `/proc/self/fd/0`).
      if (arg.startsWith("/dev/") || arg.startsWith("/proc/")) return null;
      if (bin === "bun" && !BUN_SCRIPT_FILE.test(arg)) return null;
      return exactAt(position) ? { mode: "file", index: position } : null;
    }
    if (inert.includes(arg)) continue;
    if (python && PYTHON_SKILL_SCRIPT_FLAGS.test(arg)) continue;
    return null;
  }
  return null;
}

/**
 * Is `bin` an interpreter spelling the `exec.code` row accepts? A bare name
 * (found on the PATH the harness's shell started with: a segment earlier in
 * the same command that can change name resolution closes the class for the
 * rest of the line, see {@link movesNameResolution}), or an absolute path in
 * one of the `bin` directories of {@link SYSTEM_BIN_DIRS}: `/bin`, `/usr/bin`
 * and `/usr/local/bin` (security review of APRV-510, finding 1).
 *
 * One list for the whole classifier (refuter N6, the reconcile with APRV-508):
 * a shape row's binary and an interpreter are spelled from the same system
 * directories, read by the same {@link isSystemBinWord} (`..` and `//`
 * refused). The interpreter reads the stricter part of it: the `sbin`
 * directories hold administrative tools, never an interpreter, and
 * `/opt/homebrew/bin` (admitted before the reconcile) is in neither. It is a
 * rule about SPELLING rather than about who can write there:
 * `/usr/local/bin` is often owned by the user on macOS (refuter N3), and a
 * bare `python3` resolves through it anyway. What the rule refuses is a
 * spelling the agent chooses outright (`/home/hermes/x/bin/python3`, a venv,
 * the workspace, a Homebrew path). Anything else, a relative path
 * (`./python3`, `.venv/bin/python`) included, keeps today's answer.
 */
function isExecCodeInterpreter(bin: string): boolean {
  if (!bin.includes("/")) return true;
  const cut = bin.lastIndexOf("/");
  if (cut >= bin.length - 1 || !isSystemBinWord(bin)) return false;
  return !bin.slice(0, cut + 1).endsWith("/sbin/");
}

/**
 * The builtins that can change which program a bare name runs: `PATH` (`export`,
 * `declare`, `set`), a function or alias of that name, the hash table.
 */
const NAME_RESOLUTION_BUILTINS: ReadonlySet<string> = new Set([
  "export",
  "declare",
  "typeset",
  "readonly",
  "local",
  "set",
  "unset",
  "alias",
  "unalias",
  "hash",
  "enable",
  "builtin",
  "command",
  "function",
  // Refuter S4: builtins that WRITE a shell variable (PATH among them).
  "read",
  "readarray",
  "mapfile",
  "getopts",
  "let",
]);

/**
 * Can this segment change what a LATER bare interpreter name resolves to?
 * (Security review of APRV-510, finding 1.) A bare assignment (`PATH=/tmp/x`,
 * which reaches the lookup when `PATH` is exported, as it always is) or one of
 * {@link NAME_RESOLUTION_BUILTINS}. Text only, and deliberately broad: a
 * segment this answers `true` for only closes `exec.code` for the rest of the
 * command line, which leaves those segments their pre-APRV-510 answer.
 */
function movesNameResolution(segment: LexSegment): boolean {
  const words = segment.words.map((word) => word.text);
  let cursor = 0;
  while (cursor < words.length && ASSIGNMENT.test(words[cursor] as string)) cursor += 1;
  const bin = words[cursor];
  if (bin === undefined) return cursor > 0;
  const base = pathSegments(bin).slice(-1)[0] ?? bin;
  // Refuter S4: `printf -v PATH …` assigns a variable, and the `printf` row
  // reads it as `read.shell`.
  if (base === "printf" && words.slice(cursor + 1).some((word) => word.startsWith("-v"))) {
    return true;
  }
  return NAME_RESOLUTION_BUILTINS.has(base);
}

/** The `exec.code` row's answer: inline or file, with the file bound as the path. */
function refineExecCode(ctx: RuleContext): Refinement {
  const shape = execCodeShape(ctx.bin, ctx.args);
  if (shape === null || shape.mode === "inline") {
    // `matchRule` lets this row match only the shape, so `null` is unreachable;
    // it is answered as the row's own class rather than as a `null` refinement,
    // which this table reads as "opaque".
    return { class: EXEC_CODE_CLASS, rule: EXEC_CODE_INLINE_RULE };
  }
  return { class: EXEC_CODE_CLASS, rule: EXEC_CODE_FILE_RULE, path: ctx.args[shape.index] as string };
}

/**
 * Is this `node` invocation exactly `node <entry>` for the gate's own CLI?
 *
 * The command word is the bare `node`, nothing is assigned in front of it,
 * no node option comes before the script (an option may load code, or take
 * the next word as its value), no word holds a substitution, no `cd` earlier
 * on the line has moved the shell, and, where the caller can look at the
 * disk ({@link ClassifierContext.gateEntry}), the script is the gate's own
 * entry point from where the shell stands. Anything else is the program it
 * looks like.
 */
function isTrustedGateEntry(ctx: RuleContext, scriptAt: number): boolean {
  if (scriptAt !== 0 || ctx.substituted) return false;
  return isTrustedGateCli(ctx.binWord, ctx.argWords[0], ctx.assigned, ctx.context);
}

/**
 * `node` — an inline script is opaque, the gate's own entry point is
 * pass-through, a skill script is `exec.local` (APRV-502), and anything else
 * is a workspace script.
 */
function refineNode(ctx: RuleContext): Refinement | null {
  if (hasFlag(ctx.args, ["-e", "--eval", "-p", "--print"])) return null;
  // The script is the first word that is not a flag. When a flag stands before
  // it, that word may be the flag's VALUE and node may run something else, so
  // only a script in first place can be the gate's own entry point.
  const scriptAt = ctx.args.findIndex((arg) => !isFlag(arg));
  const script = scriptAt === -1 ? undefined : ctx.args[scriptAt];
  if (script !== undefined && isGateEntrypoint(script)) {
    // `node cli.js log sync` is `approval log sync` spelled the long way, and
    // it must classify identically or the classification is a spelling test.
    // The words can only make it stricter: pass-through needs the trusted
    // shape below as well.
    const after = ctx.args.slice(scriptAt + 1);
    const positionals = after.filter((arg) => !isFlag(arg));
    const named = refineApprovalVerb(positionals, after);
    if (named !== null) return named;
    const answer = approvalWordsAnswer(positionals, ctx.argWords.slice(scriptAt + 1));
    if (answer !== "listed") return answer;
    if (isTrustedGateEntry(ctx, scriptAt)) return { class: GATE_SELF_CLASS, rule: "node-approval-cli" };
  }
  // The same words behind a node option that takes a value (`node --title x
  // cli.js grant`), or behind an entry point of another directory, are read
  // by {@link gateBesideFor}, which only adds a class beside this answer.
  // Past the cap on the places it would read, the line is refused.
  if (nodeScriptPlaces(ctx.args).length > GATE_PLACE_CAP || certainNodePlaces(ctx.argWords).length > GATE_PLACE_CAP) {
    return { opaque: `node is handed more than ${String(GATE_PLACE_CAP)} words that may each be its script` };
  }
  // APRV-502. A substituted word is a hole in the text, and an assignment
  // prefix (`NODE_OPTIONS='--require …'`) is a flag spelled through the
  // environment, so either declines the skill-script reading and the segment
  // keeps the answer it had before.
  const skill = ctx.substituted || ctx.assigned ? null : skillScriptArg("node", ctx.args);
  if (skill !== null) {
    return { class: SKILL_SCRIPT_CLASS, rule: NODE_SKILL_SCRIPT_RULE, path: skill };
  }
  return { class: "files.write.workspace", rule: "node-script" };
}

/**
 * The table.
 *
 * Order matters: the first row whose binary and subcommand match decides. Rows
 * are grouped by binary, strictest interpretation first within a binary, and
 * every class named here is one SPEC.md §7 declares (§7's developer-workstation
 * namespaces, plus `read.shell` / `read.vcs.remote` / `read.web` under
 * `read.*`), with one addition: the `log.*` namespace of the two verbs that
 * move the log file, introduced by SPEC §10.1's APRV-125 amendment.
 */
export const COMMAND_RULES: readonly CommandRule[] = [
  // -- git -----------------------------------------------------------------
  {
    id: "git-push",
    bins: ["git"],
    subs: ["push"],
    class: "vcs.push.main",
    emits: ["vcs.push.branch", "vcs.push.main", "vcs.history.rewrite", "vcs.ref.delete"],
    refine: refineGitPush,
  },
  {
    id: "git-rewrite",
    bins: ["git"],
    subs: ["rebase", "filter-branch", "filter-repo"],
    class: "vcs.history.rewrite",
  },
  { id: "git-reset", bins: ["git"], subs: ["reset"], class: "vcs.commit.branch", emits: ["vcs.history.rewrite"], refine: refineGitReset },
  { id: "git-commit", bins: ["git"], subs: ["commit"], class: "vcs.commit.branch", emits: ["vcs.history.rewrite"], refine: refineGitCommit },
  { id: "git-branch", bins: ["git"], subs: ["branch"], class: "read.shell", emits: ["vcs.commit.branch"], refine: refineGitBranch },
  // APRV-397 split the verb: the listing flags read, everything else publishes.
  // See {@link refineGitTag} for why the split is an allowlist.
  {
    id: "git-tag",
    bins: ["git"],
    subs: ["tag"],
    class: "release.publish",
    emits: ["read.shell"],
    refine: refineGitTag,
  },
  { id: "git-clone", bins: ["git"], subs: ["clone"], class: "network.call" },
  {
    id: "git-write",
    bins: ["git"],
    subs: [
      "add",
      "apply",
      "checkout",
      "cherry-pick",
      "merge",
      "mv",
      "pull",
      "restore",
      "revert",
      "rm",
      "stash",
      "switch",
      "worktree",
    ],
    class: "vcs.commit.branch",
  },
  {
    id: "git-remote-read",
    bins: ["git"],
    subs: ["fetch", "ls-remote", "remote"],
    class: "read.vcs.remote",
    // APRV-518: `git remote` reads only in the forms {@link refineGitRemote}
    // names; every other `git remote` writes the configuration a later push
    // reads.
    emits: ["vcs.history.rewrite"],
    refine: refineGitRemote,
  },
  {
    id: "git-read",
    bins: ["git"],
    subs: [
      "blame",
      "describe",
      "diff",
      "grep",
      "log",
      "ls-files",
      "reflog",
      "rev-list",
      "rev-parse",
      "shortlog",
      "show",
      "status",
    ],
    class: "read.shell",
    // `git grep -O<pager>`: {@link refineGitRead}.
    refine: refineGitRead,
  },

  // -- gh ------------------------------------------------------------------
  { id: "gh-release", bins: ["gh"], subs: ["release"], class: "release.publish" },
  {
    id: "gh-api",
    bins: ["gh"],
    subs: ["api", "auth", "gist", "secret", "workflow"],
    class: "network.call",
    emits: ["read.vcs.remote", REMOTE_META_CLASS],
    refine: refineGhApi,
  },
  {
    id: "gh-simple-read",
    bins: ["gh"],
    subs: ["browse", "search", "status"],
    class: "read.vcs.remote",
  },
  // `gh pr`, `gh issue`, `gh repo` and `gh run` split on their own second word;
  // the split is a refinement because the table matches one subcommand deep.
  {
    id: "gh",
    bins: ["gh"],
    subs: ["pr", "issue", "repo", "run", "cache"],
    class: "network.call",
    emits: [
      "read.vcs.remote",
      "network.call",
      REMOTE_META_CLASS,
      "vcs.pr.open",
      "vcs.pr.update",
      "vcs.push.main",
      "vcs.commit.branch",
    ],
    refine: refineGh,
  },

  // -- package managers ----------------------------------------------------
  // APRV-397. The probe row matches ONLY an argv that is nothing but version or
  // help flags, which is what `probe` means and what keeps `npm doctor`,
  // `npm cache clean` and every other subcommand this table does not name at the
  // `unclassified` deny they have today. `npm version` is a different word and
  // keeps its `release.publish` row below.
  { id: "npm-version", bins: ["npm", "pnpm", "yarn", "bun"], class: "read.shell", probe: true },
  { id: "npm-publish", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["publish", "version", "deprecate", "dist-tag", "unpublish"], class: "release.publish" },
  // APRV-397: the two package-manager verbs that write into a directory they
  // name rather than touching the registry or the lockfile.
  {
    id: "npm-pack",
    bins: ["npm", "pnpm", "yarn", "bun"],
    subs: ["pack"],
    class: "files.write.workspace",
    emits: [OUT_OF_SCOPE_WRITE_CLASS, "network.call"],
    refine: refineNpmPack,
  },
  {
    id: "npm-init",
    bins: ["npm", "pnpm", "yarn", "bun"],
    subs: ["init"],
    class: "files.write.workspace",
    refine: refineNpmInit,
  },
  { id: "npm-install", bins: ["npm", "bun"], subs: ["install", "i", "add"], class: "deps.add", emits: ["deps.install"], refine: refineNpmInstall },
  { id: "yarn-add", bins: ["yarn", "pnpm"], subs: ["add"], class: "deps.add" },
  { id: "yarn-install", bins: ["yarn", "pnpm"], subs: ["install"], class: "deps.install" },
  { id: "npm-ci", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["ci"], class: "deps.install" },
  { id: "npm-update", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["update", "upgrade", "up"], class: "deps.upgrade" },
  { id: "npm-remove", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["uninstall", "remove", "rm", "un"], class: "deps.remove" },
  { id: "npm-link", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["link"], class: "deps.add" },
  { id: "npm-network", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["audit", "outdated", "view", "search", "info", "login", "whoami"], class: "network.call" },
  { id: "npm-list", bins: ["npm", "pnpm", "yarn", "bun"], subs: ["ls", "list", "config", "help"], class: "read.shell", refine: refineNpmList },
  {
    id: "npm-script",
    bins: ["npm", "pnpm", "yarn", "bun"],
    subs: ["run", "run-script", "test", "start", "build", "lint", "exec"],
    class: "files.write.workspace",
    // A shell string the runner itself would run is refused; nothing else
    // changes here ({@link refineNpmScript}).
    refine: refineNpmScript,
  },

  // -- harness self-update (APRV-228) --------------------------------------
  // The coding-agent harnesses' own `update` verbs, and the unattended updater
  // that drives them. A harness upgrade swaps the binary that HOSTS this hook,
  // which SPEC.md §7 already calls a supply-chain decision (`deps.*`), and
  // before these rows it fell to `unclassified`: denied, but denied as "no
  // rule", which told the approver nothing and gave a human no class to grant
  // through the ordinary manual path. `npm install -g <harness>` was `deps.add`
  // all along and keeps that class; these rows name the spellings that bypass
  // the package manager.
  //
  // Both resolve to an EXISTING class and mint no authority for a human-only
  // one (SPEC.md §11.1 invariant 9): `deps.upgrade` is manual under the
  // reference policy, so the refusal now says what it is.
  //
  // `claude update` matches on its subcommand, so `claude --version`,
  // `claude -p …` and a bare `claude` stay unclassified: they are not upgrades,
  // and this row must not become the rule that lets an agent launch a nested
  // harness unattended. `uca` matches with ANY arguments, `--dry-run` included:
  // the classifier reads text, cannot know which flags the script honours, and
  // the strictest reading of an updater is that it updates.
  //
  // APRV-354 answers the other half of that sentence: the launch rows below now
  // name what a bare `claude` or `codex …` is. This row stays ABOVE them on
  // purpose, so `codex update` and `claude update` keep `deps.upgrade` — an
  // upgrade swaps the binary that hosts the hook, which is the stricter of the
  // two readings and the class they already had.
  { id: "harness-update", bins: ["claude", "codex", "gemini"], subs: ["update"], class: "deps.upgrade" },
  { id: "harness-updater", bins: ["uca"], class: "deps.upgrade" },

  // -- agent harness launch (APRV-354) --------------------------------------
  // Generated from {@link HARNESS_BINS}, one row per binary, all sharing
  // {@link refineHarness}. Below `harness-update` so an upgrade keeps its
  // class; above the workspace tools so a package-runner spelling is the only
  // one that has to be refined rather than matched.
  ...HARNESS_RULES,

  // -- workspace tools -----------------------------------------------------
  // APRV-510. Opaque agent code, matched ONLY when the caller opened the class
  // and the argv is exactly the shape ({@link execCodeShape}). Above `node`, so
  // `node -e` reaches it before `refineNode` answers opaque; below every `bun`
  // row of the package-manager group, so a `bun` argv the table already
  // classifies keeps its class. With the class closed the row never matches,
  // and every argv keeps the answer it had before the row existed.
  {
    id: EXEC_CODE_ROW,
    bins: EXEC_CODE_BINS,
    class: EXEC_CODE_CLASS,
    execCode: true,
    refine: refineExecCode,
  },
  // APRV-193: three of the rules below hand control to code the runtime did not
  // author, and they are named in {@link CODE_EXECUTING_RULES}.
  {
    id: "node",
    bins: ["node"],
    class: "files.write.workspace",
    emits: [GATE_SELF_CLASS, "log.sync", "log.advance", "policy.core", SKILL_SCRIPT_CLASS],
    refine: refineNode,
  },
  // APRV-502. An interpreter running a skill script, `exec.local`. Below every
  // `bun` row of the package-manager group, so `bun run x`, `bun install` and
  // `bun --version` keep their classes; `skillScript` makes the row match ONLY
  // the exact shape, so every other `bun`, `python` or `python3` argv keeps the
  // answer it had before the row existed. `node` reaches the same answer
  // inside {@link refineNode}, because its row has no `subs` to sit beside.
  // Named in {@link CODE_EXECUTING_RULES}: a skill script is code the runtime
  // did not author.
  {
    id: SKILL_SCRIPT_RULE,
    bins: ["bun", "python", "python3"],
    class: SKILL_SCRIPT_CLASS,
    skillScript: true,
    refine: refineSkillScript,
  },
  {
    id: "approval",
    bins: ["approval"],
    class: GATE_SELF_CLASS,
    emits: ["log.sync", "log.advance", "policy.core"],
    refine: refineApproval,
  },
  {
    id: "workspace-tool",
    bins: ["npx", "tsx", "ts-node", "tsc", "oxlint", "eslint", "prettier", "vitest", "jest", "backlog", "make"],
    class: "files.write.workspace",
    // APRV-354: only `npx` naming a harness package changes; see
    // {@link refineWorkspaceTool}, which returns this row's own answer for
    // every other binary and every other package.
    emits: [
      HARNESS_PROBE_CLASS,
      ...Object.values(HARNESS_PACKAGES).map((name) => `${HARNESS_LAUNCH_PREFIX}${name}`),
    ],
    refine: refineWorkspaceTool,
  },
  {
    id: "workspace-write",
    bins: ["mkdir", "cp", "mv", "touch", "tee", "ln", "chmod", "truncate", "rmdir"],
    class: "files.write.workspace",
  },
  {
    id: "rm",
    bins: ["rm"],
    class: "files.write.workspace",
    emits: ["files.delete.out_of_scope", SCRATCH_DELETE_CLASS],
    refine: refineRm,
  },
  { id: "sed", bins: ["sed"], class: "read.shell", emits: ["files.write.workspace"], refine: refineSed },
  // APRV-283. Its own row rather than a seat in the read table: `find` is the
  // one reader with primaries that delete, write and run other commands.
  {
    id: "find",
    bins: ["find"],
    class: "read.shell",
    emits: ["files.delete.out_of_scope", "files.write.workspace"],
    refine: refineFind,
  },

  // -- packaging and archives (APRV-397) -----------------------------------
  // Four binaries a release verification cannot do without, each of which either
  // reads what it names or writes into a destination it names. The section
  // comment above {@link OUT_OF_SCOPE_WRITE_CLASS} holds the reasoning; these
  // rows only say which binary reaches which refinement.
  {
    id: "tar",
    bins: ["tar"],
    class: "files.write.workspace",
    emits: ["read.shell", OUT_OF_SCOPE_WRITE_CLASS],
    refine: refineTar,
  },
  {
    id: "gunzip",
    bins: ["gunzip"],
    class: "files.write.workspace",
    emits: ["read.shell", OUT_OF_SCOPE_WRITE_CLASS],
    refine: refineGunzip,
  },
  {
    id: "base64",
    bins: ["base64"],
    class: "read.shell",
    emits: ["files.write.workspace", OUT_OF_SCOPE_WRITE_CLASS],
    refine: refineBase64,
  },
  {
    id: "openssl-digest",
    bins: ["openssl"],
    subs: OPENSSL_DIGEST_SUBS,
    class: "read.shell",
    emits: ["files.write.workspace", OUT_OF_SCOPE_WRITE_CLASS],
    refine: refineOpensslDigest,
  },

  // -- network -------------------------------------------------------------
  // The HTTP clients split on their flags; the transports do not. What `ssh`,
  // `rsync` or `nc` will do at the far end is not written in the argv, so there
  // is no read-shaped invocation to carve out and they stay manual.
  {
    id: "web-fetch",
    bins: ["curl", "wget", "http", "httpie"],
    class: "network.call",
    emits: ["read.web"],
    refine: refineWebFetch,
  },
  {
    id: "network",
    bins: ["ssh", "scp", "sftp", "rsync", "nc", "telnet", "ftp"],
    class: "network.call",
  },

  // -- credentials (APRV-194) ----------------------------------------------
  // The keychain readers. Every subcommand of these binaries exists to move
  // credential material, so the row does not split on one: `security` is
  // macOS's keychain, `secret-tool` the libsecret CLI, `keyring` the Python
  // one, `pass` the unix password store.
  {
    id: "keychain",
    bins: ["security", "secret-tool", "keyring", "pass"],
    class: CREDENTIAL_CLASS,
  },
  {
    id: "printenv",
    bins: ["printenv"],
    class: CREDENTIAL_CLASS,
    emits: ["read.shell"],
    refine: refinePrintenv,
  },

  // -- reads ---------------------------------------------------------------
  // APRV-508. `date` prints the time or sets the clock, with one binary and
  // overlapping flags, so it is a shape row rather than a seat in the read
  // table: only the display forms {@link isDateDisplay} reads match, and every
  // setting form (`-s`, `--set`, a bare `MMDDhhmm` operand), every file-reading
  // form (`-f`, `-r`) and everything else keeps the `unclassified` refusal it
  // had. The only assignments the row admits are the zone and the locale, with
  // values that cannot name a file (`TZ=Asia/Kolkata date`).
  {
    id: "date-read",
    bins: ["date"],
    class: "read.shell",
    shape: isDateDisplay,
  },
  // APRV-508. The system-information readers, each a strict allow-grammar in
  // `sysinfo-argv.ts`: `hostname NAME` sets the host name, `free -s` loops,
  // `uptime FILE` reads a utmp file, so none of them is a plain seat in the
  // read table. No assignment rides in front of any of them.
  {
    id: "sysinfo-read",
    bins: ["uptime", "whoami"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isBareInfo(args),
  },
  {
    id: "hostname-read",
    bins: ["hostname"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isHostnameDisplay(args),
  },
  {
    id: "df-read",
    bins: ["df"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isDfDisplay(args),
  },
  {
    id: "free-read",
    bins: ["free"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isFreeDisplay(args),
  },
  {
    id: "seq-read",
    bins: ["seq"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isSeqDisplay(args),
  },
  // `paste` reads the files it names, and the read scope takes them exactly as
  // it takes `cat`'s (`paste: "all"` in read-scope.ts).
  {
    id: "paste-read",
    bins: ["paste"],
    class: "read.shell",
    shape: (args, assignments) => assignments.length === 0 && isPasteRead(args),
  },
  {
    id: "read-shell",
    bins: [
      // APRV-508: `[` is `test` under its other name; the closing `]` is an
      // argument. Both read nothing but their operands and the file modes.
      "[",
      "basename",
      "cat",
      "cd",
      "cksum",
      "cut",
      "diff",
      "dirname",
      "du",
      "echo",
      "false",
      "file",
      "grep",
      "head",
      "jq",
      "ls",
      "md5sum",
      "printf",
      "pwd",
      "readlink",
      "realpath",
      "rg",
      "shasum",
      "sha256sum",
      "sort",
      "stat",
      "tail",
      "test",
      "tr",
      "tree",
      "true",
      "type",
      "uniq",
      "wc",
      "which",
    ],
    class: "read.shell",
    // `sort --compress-program`, `rg --pre`: {@link refineReadShell}.
    refine: refineReadShell,
  },
];

/** `gh pr view` reads; `gh pr create` reaches the network on the repo's behalf. */
const GH_READ_ACTIONS: readonly string[] = [
  "view",
  "list",
  "status",
  "checks",
  "diff",
  "watch",
  "download",
];

/**
 * `gh pr` writes get their own classes (APRV-83). Opening or updating a pull
 * request is the routine partner of pushing a feature branch, and a policy
 * that wants to treat it as such needs a class narrower than `network.call`.
 * Merging is a write to main whatever the transport, so it shares
 * `vcs.push.main`; `checkout` only touches the local clone.
 */
const GH_PR_UPDATE_ACTIONS: readonly string[] = [
  "edit",
  "comment",
  "review",
  "ready",
  "close",
  "reopen",
  "lock",
  "unlock",
];

function refineGh(ctx: RuleContext): Refinement {
  const noun = ctx.positionals[0];
  const action = ctx.positionals[1];
  // APRV-268: the two listed noun/action pairs (`pr update-branch`, `run
  // rerun`), on the repository gh would resolve from this checkout's own
  // remotes. Neither is a read, so this sits above the read branch only for
  // symmetry with the rest of the refinement; everything else on these nouns,
  // reads included, falls through unchanged.
  if (
    noun !== undefined &&
    action !== undefined &&
    (GH_META_ACTIONS[noun] ?? []).includes(action) &&
    isOwnRepoInvocation(ctx)
  ) {
    return { class: REMOTE_META_CLASS, rule: "gh-remote-meta" };
  }
  if (action !== undefined && GH_READ_ACTIONS.includes(action)) {
    return { class: "read.vcs.remote", rule: "gh-read" };
  }
  if (noun === "pr" && action !== undefined) {
    if (action === "create") return { class: "vcs.pr.open", rule: "gh-pr-open" };
    if (GH_PR_UPDATE_ACTIONS.includes(action)) return { class: "vcs.pr.update", rule: "gh-pr-update" };
    if (action === "merge") return { class: "vcs.push.main", rule: "gh-pr-merge" };
    if (action === "checkout") return { class: "vcs.commit.branch", rule: "gh-pr-checkout" };
  }
  return { class: "network.call", rule: "gh-write" };
}

/**
 * Binaries whose effect lives in a string this classifier will not interpret.
 *
 * A second parser for the same text is a second answer waiting to disagree with
 * the shell's, so these refuse instead. `eval`, `xargs` and the `-e`
 * interpreters can express anything at all; `sudo` and `env` re-launch
 * something else with different authority.
 *
 * ONE NARROW EXCEPTION since APRV-380, and it is a narrowing of this rule
 * rather than a hole in it: a segment that is EXACTLY a known shell, one
 * inline-script flag and one script word is classified by the script, through
 * this same classifier. No second parser is written and the text is not read a
 * second way. {@link loginShellScript} states the shape and the reasoning, and
 * everything outside it — including the same shell with a script file, or a
 * shell nested inside an unwrapped script — is refused here exactly as before.
 */
const OPAQUE_BINS: Readonly<Record<string, string>> = ownTable({
  bash: "runs a shell script",
  sh: "runs a shell script",
  zsh: "runs a shell script",
  dash: "runs a shell script",
  ksh: "runs a shell script",
  fish: "runs a shell script",
  eval: "evaluates a constructed command",
  source: "runs another file in this shell",
  ".": "runs another file in this shell",
  exec: "replaces this shell with another command",
  sudo: "runs a command with different authority",
  doas: "runs a command with different authority",
  env: "runs a command with a modified environment",
  nohup: "detaches a command from this shell",
  xargs: "runs a command built from its input",
  watch: "re-runs a command on a timer",
  timeout: "runs another command under a timer",
  time: "runs another command under a timer",
});

/**
 * The shells {@link loginShellScript} will unwrap: the six in
 * {@link OPAQUE_BINS} that run a script.
 *
 * The other opaque binaries stay opaque under every shape. `eval`, `xargs` and
 * the `-e` interpreters build their text from somewhere this file cannot see;
 * `sudo`, `doas`, `env`, `nohup`, `exec`, `source`, `.`, `watch`, `timeout` and
 * `time` re-launch something else, with different authority or under a timer,
 * and what they re-launch is an argv rather than a script.
 */
const UNWRAPPABLE_SHELLS: ReadonlySet<string> = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
]);

/**
 * The inline-script flags a wrapper may carry: `-c`, with any run of `l` and
 * `i` before it (APRV-380).
 *
 * `-lc` is the shape the 2026-09-18 probe recorded on every Codex exec request.
 * `c` must be LAST, because that is the letter that takes the next word as its
 * argument, and a combination where it is not last is one whose reading depends
 * on the shell's own option parser. That is a shape this rule declines to guess
 * at, so it stays opaque.
 */
const INLINE_SCRIPT_FLAG = /^-[li]*c$/u;

/**
 * The script a LOGIN-SHELL WRAPPER runs, when the segment is exactly one
 * (APRV-380), or `null`.
 *
 * ## Why this is not the second parser the table above refuses
 *
 * {@link OPAQUE_BINS} states the position this narrows: a second parser for the
 * same text is a second answer waiting to disagree with the shell's. The hazard
 * that names is reading shell text a SECOND WAY. This is not that. When the
 * argv is exactly `[shell, -lc, script]` and nothing else, the script is the
 * text a Claude Code `Bash` call hands this classifier directly, and what
 * happens to it here is what happens to that: the same lexer, the same segment
 * rules, the same table. No new parser is written, and the text is not read a
 * second way — it is read the first way, by the only reader there is.
 *
 * ## The line, and it is exact
 *
 * Three words, no more: a known shell, one inline-script flag, one script. Any
 * of these keeps the wrapper opaque, because each is a shape whose effect
 * depends on something the argv alone does not say:
 *
 * - extra words (a script FILE, `--`, an option this rule does not model);
 * - an assignment prefix, which changes the environment the script runs in;
 * - a redirection on the wrapper, which is the outer shell's and not the
 *   script's;
 * - a substitution in any of the three words, whose effect happens before the
 *   shell even starts;
 * - a nested shell inside the script, refused by {@link ClassifierContext} when
 *   the recursion runs (the inner classification unwraps nothing);
 * - a shell word that is not the system's binary ({@link isSystemBinWord}): a
 *   relative path, or an absolute one outside the system-bin directories, is
 *   whatever program sits there, which its last path segment does not name
 *   (APRV-523 fix round, review-b S1);
 * - a shell word that is assignment-shaped, in its source spelling
 *   ({@link LexWord.assignment}) or its dequoted text ({@link ASSIGNMENT}).
 *   bash runs a word whose name is quoted or escaped as a program named by the
 *   whole word, and {@link classifySegment} refuses that segment; unwrapping
 *   it here would answer before that check runs.
 *
 * The BINDING does not move. `cli/hook.ts` binds the outer command and argv
 * exactly as APRV-362 built them; what this changes is only which text is
 * classified, and the classes are additional evidence about bytes that are
 * bound elsewhere and unchanged.
 */
export function loginShellScript(segment: LexSegment): string | null {
  if (segment.opaque !== null) return null;
  if (segment.redirects.length > 0) return null;
  if (segment.words.length !== 3) return null;
  const [shell, flag, script] = segment.words as [LexWord, LexWord, LexWord];
  if (shell.substitutions.length > 0) return null;
  if (flag.substitutions.length > 0) return null;
  if (script.substitutions.length > 0) return null;
  // APRV-523 fix round (review-b S1): only the system's shell, named as
  // written. A bare name and a system-bin path keep the route.
  if (shell.assignment || ASSIGNMENT.test(shell.text)) return null;
  if (!isSystemBinWord(shell.text, shell.exact)) return null;
  const base = pathSegments(shell.text).slice(-1)[0] ?? shell.text;
  if (!UNWRAPPABLE_SHELLS.has(base)) return null;
  if (!INLINE_SCRIPT_FLAG.test(flag.text)) return null;
  // An empty script runs nothing, and `classifyCommand` answers `unclassified`
  // for an empty command. Leaving it wrapped keeps that answer the wrapper's.
  return script.text.trim().length === 0 ? null : script.text;
}

/** The shell a {@link loginShellScript} wrapper names (`bash`, `zsh`), by its last path part. */
function loginShellName(segment: LexSegment): string {
  const shell = segment.words[0]?.text ?? "";
  return pathSegments(shell).slice(-1)[0] ?? shell;
}

/** Interpreters that are opaque only when handed inline source. */
const INLINE_SOURCE_BINS: Readonly<Record<string, readonly string[]>> = ownTable({
  python: ["-c"],
  python3: ["-c"],
  perl: ["-e", "-E"],
  ruby: ["-e"],
  deno: ["eval"],
});

// ===========================================================================
// Classification
// ===========================================================================

/**
 * `VAR=value` prefixes, which are not the command: every spelling of bash's
 * assignment word (APRV-521, review-b M1). A name, an optional `[subscript]`,
 * then `=` or the append operator `+=`: `NAME=v`, `NAME+=v`, `NAME[i]=v`,
 * `NAME[i]+=v`. bash puts each one in the environment of the command it
 * precedes, so a cursor that stopped at `NAME+=v` took that word for the
 * program and judged the real one as its argument. The compound form
 * `NAME=(…)` never reaches here: the tokenizer refuses it ({@link lex}).
 *
 * bash applies this grammar to the word as written (APRV-523). Applied to the
 * source spelling ({@link LexWord.assignment}) it is bash's rule: a quote, a
 * backslash, a `$`, a backtick or a brace in the name is none of
 * `[A-Za-z0-9_]`, so such a word is a command word. Applied to a word's
 * dequoted `text` it says only that the word is assignment-SHAPED, which is
 * what the deliberately broad line scans read ({@link gitEnvironmentWrite},
 * {@link movesNameResolution}): they count both readings and only refuse more.
 */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/u;

/**
 * The one spelling a rule may read past: a bare name and `=`. An append keeps
 * whatever value the name already had, so its text does not say what the
 * command will see, and a subscript writes an array element. Either one in
 * front of a command leaves the segment `unclassified`.
 */
const PLAIN_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/**
 * A command word that opens like an assignment with a subscript (`NAME[`) but
 * is not one {@link ASSIGNMENT} reads. bash reads the subscript as a bracketed
 * pair in command position, spaces and operators included, so a word this
 * tokenizer split there may still be one assignment to bash, ahead of the
 * real program. No program is named like this, so it is refused, not guessed.
 */
const ASSIGNMENT_LIKE = /^[A-Za-z_][A-Za-z0-9_]*\[/u;

/**
 * The variable an assignment word sets: the name in front of `=`, of the
 * append operator `+=`, or of a `[subscript]`. `GIT_PAGER+=x` sets GIT_PAGER
 * and `PATH[0]=x` sets PATH. A word with no `=` is returned without its
 * subscript and `+`.
 */
function assignedName(word: string): string {
  const equals = word.indexOf("=");
  const head = equals === -1 ? word : word.slice(0, equals);
  return head.replace(/\[.*$/su, "").replace(/\+$/u, "");
}

/** The assignment word's spelling up to its value (`NAME=`, `NAME+=`, `NAME[i]=`), for a refusal detail. */
function assignmentHead(word: string): string {
  return ASSIGNMENT.exec(word)?.[0] ?? `${assignedName(word)}=`;
}

/**
 * Redirection targets that create no file (APRV-283).
 *
 * `> file` is a write because it creates or truncates one. `2>/dev/null` does
 * neither: the kernel's bit bucket has no contents to lose and no directory
 * entry to make. The same is true of the standard streams by path
 * (`/dev/stdout`, `/dev/stderr`), of the controlling terminal, and of
 * `/dev/fd/<n>`, which names a descriptor this process already holds.
 *
 * The set is EXACT and closed. Anything else under `/dev` classifies as a write,
 * because a device node this list does not know is a device node this file
 * cannot vouch for, and the strict reading of a redirection is that it writes.
 */
const DISCARD_TARGETS: ReadonlySet<string> = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
]);

/** `/dev/fd/3`, and nothing that merely starts with it. */
const DEV_FD = /^\/dev\/fd\/\d+$/u;

/** Does redirecting onto `target` create nothing? (APRV-283.) */
function isDiscardTarget(target: string): boolean {
  return DISCARD_TARGETS.has(target) || DEV_FD.test(target);
}

/**
 * Strictest-first, and the order is normative (APRV-198): a segment naming
 * more than one protected path is answered by the most consequential of them.
 */
const PROTECTED_PRECEDENCE: readonly ProtectedPathClass[] = [
  "log.mutate",
  "policy.core",
  "policy.edit",
];

/**
 * Where a surface sits in {@link PROTECTED_PRECEDENCE}.
 *
 * A `policy.edit` sub-class (APRV-266) ranks exactly where `policy.edit` ranks,
 * and that is not a shortcut: routing re-labels the `policy.edit` tier and can
 * reach no other, so a routed class IS a `policy.edit` surface wearing the name
 * its policy gave it. Ranking it by the autonomy the policy declares for it was
 * the alternative and is rejected — this function is the pure classifier, it
 * has no policy to resolve against, and a precedence that moved with a rate
 * would make the class a command takes depend on a number an author was tuning.
 */
function protectedRank(surface: string): number {
  const index = PROTECTED_PRECEDENCE.indexOf(surface as ProtectedPathClass);
  return index === -1 ? PROTECTED_PRECEDENCE.indexOf("policy.edit") : index;
}

/**
 * Does this protected surface outrank `account.credential`? (APRV-503.)
 *
 * Where the credential class sits in {@link PROTECTED_PRECEDENCE}: below
 * `log.mutate` and `policy.core`, above `policy.edit` and its routed
 * sub-classes. `log.mutate` is the one class the open window refuses with no
 * policy consulted, and `policy.core` is an edit of the gate's own organs; a
 * credential READ named by a redirection must never displace either of them,
 * under any policy's ordering of the three. `policy.edit` is prose about the
 * gate, and a secret leaving the machine is the stricter statement.
 */
function outranksCredential(surface: string): boolean {
  return protectedRank(surface) <= protectedRank("policy.core");
}

/**
 * The protected scan of a segment that reads credential material (APRV-503),
 * the words that ARE the credential read left out. `found` is the strictest
 * protected path the scan names; where it outranks a credential answer
 * (`log.mutate`, `policy.core`) the credential answer is deferred, and where
 * it does not, the credential tier may answer at once and `found` is the
 * protected class its write targets take, reported beside it (`more`).
 *
 * Scanned as the protected scan reads the segment: the positionals with the
 * prose skip, and the `<` targets. A credential file is ALSO a protected path
 * (`.approval/env` lies under the gate's directory), so the words that ARE the
 * credential read are left out, or every credential read would outrank itself:
 * the `<` targets that are credential files, and the credential positionals of
 * a binary that reads what it names ({@link isCredentialReadWord}). A
 * write-only binary's credential positional stays in, because for it that
 * word is a write to the gate's directory (`tee .approval/env <
 * .approval/vault.enc` is `policy.core`, as `tee .approval/env` is). On equal
 * rank the positional is the one named. The word lists scanned are returned
 * too, so a later scan of the same segment reads the same words.
 */
function credentialSideScan(
  positionals: readonly string[],
  readTargets: readonly string[],
  writesOnly: boolean,
  protectedPaths: readonly ProtectedPathEntry[],
): CredentialSideScan {
  const isTheRead = (word: string): boolean => isCredentialReadWord(word, protectedPaths);
  const scans = (word: string): boolean => writesOnly || !isTheRead(word);
  const scannedPositionals = writesOnly ? positionals : positionals.filter((arg) => !isTheRead(arg));
  const reads = readTargets.filter((target) => !isTheRead(target));
  const named = strictestProtected(scannedPositionals, protectedPaths, true);
  const fed = strictestProtected(reads, protectedPaths);
  return { positionals: scannedPositionals, reads, scans, named, fed, found: strongerProtected(named, fed) };
}

/**
 * {@link credentialSideScan}'s answer: the words it scanned, the rule that
 * chose them, and what it found (`named` from the positionals, `fed` from
 * the `<` targets, `found` the stronger of the two).
 */
/**
 * The credential paths a copy WRITES (build-1's N3 on #701 and M1 on #682,
 * the lead's ruling CLAIMS L62502): a credential path in a destination slot
 * of a copy, move, link, install or sync that has an option table ({@link
 * copyPlan}: `cp README.md .approval/env`, `cp ~/.hermes/.env .approval/env`,
 * `rsync README.md ~/.hermes/auth.json`, `cp -t .approval/env notes.txt`),
 * and the paths a source lands at that are credential paths (`cp x/env
 * .approval` writes `.approval/env`). The class a write of such a path takes
 * (`policy.core` for the gate's environment map) is ADDED to the answer main
 * gives the line, which is walked exactly as main walks it (build-1's M1 on
 * #706, the lead's ruling CLAIMS L62686: a union, never a swap): every class
 * main reports stays (`rsync -a --log-file=.approval/log/events.jsonl
 * README.md .approval/env` keeps `log.mutate`), the write's class answers
 * first where main answered with the credential class itself, and the
 * credential touch is carried where main's walk ended on a branch that drops
 * it. Where the table cannot read the argv (an unknown option, a word the
 * shell may still turn into one) every credential path among the words may
 * be written ({@link CredentialWrites.possible}); for a tool with no table
 * nothing is read here: the line answers as on main.
 */
interface CredentialWrites {
  words: ReadonlySet<string>;
  landings: readonly string[];
  /**
   * Where the argv cannot be read (an option the table does not know, a word
   * the shell may still turn into an option): every credential path among
   * the operands and option values may be a destination; and a credential
   * glob as the last operand with no `-t`, whose last match is written. These are not taken
   * out of the read and defer nothing; their protected class is ADDED beside
   * the answer main gives (fail closed, never lighter).
   */
  possible: readonly string[];
}

const NO_CREDENTIAL_WRITES: CredentialWrites = { words: new Set(), landings: [], possible: [] };

/**
 * The program a segment runs behind the words in front of it that the
 * classifier has no rule for (build-1's S1 on #706, review-a's N1 at CLAIMS
 * L63058): `nice cp`, `command -p cp`, `stdbuf -o0 cp`, `command nice cp`.
 * The classifier keeps no list of such wrappers; it reads them as {@link
 * tailReachesRule} does, where `caffeinate -i npm publish` runs `npm
 * publish`: a word no rule names may run the words after it. So from a
 * program with no rule and no copy table, every later word is passed over
 * (a flag, a flag's value, another such wrapper) until one is a program the
 * classifier knows. A program with a copy table ({@link COPY_OPTION_TABLES})
 * is `copy`: its table reads the words after it. Any other known program is
 * `known` (`nice cat .approval/env` runs `cat`, a reader), and with none,
 * `none` (`frobnicate README.md .approval/env`: what it writes is unknown).
 * `at` is the index in `args` of the program found, or -1. Linear in the
 * words; the words are only compared by name.
 */
interface WrappedProgram {
  kind: "copy" | "known" | "none";
  at: number;
  basename: string;
}

function wrappedProgram(basename: string, args: readonly string[]): WrappedProgram {
  if (COPY_OPTION_TABLES[basename] !== undefined) return { kind: "copy", at: -1, basename };
  if (knownRuleBin(basename) || GLOB_READ_BINS.has(basename)) return { kind: "known", at: -1, basename };
  for (const [at, word] of args.entries()) {
    const name = pathSegments(word).slice(-1)[0] ?? word;
    if (COPY_OPTION_TABLES[name] !== undefined) return { kind: "copy", at, basename: name };
    if (knownRuleBin(name) || GLOB_READ_BINS.has(name)) return { kind: "known", at, basename: name };
  }
  return { kind: "none", at: -1, basename };
}

function credentialWrites(
  basename: string,
  args: readonly string[],
  flags: readonly ArgExpansion[],
  argsPlan: () => CopyPlan | null,
  argvUnknown: () => string | null,
): CredentialWrites {
  if (COPY_OPTION_TABLES[basename] === undefined) return NO_CREDENTIAL_WRITES;
  const plan = argsPlan();
  // A word the shell may still turn into an option (`cp $X .approval/env`:
  // the copy family's own test, {@link copyArgvUnknown}), or an option the
  // table does not know (`cp --frob README.md .approval/env`), makes every
  // operand a destination and a source alike: which word is written is
  // unknown. Every credential path among the words may be written, so its
  // class is ADDED to main's whole answer (`possible`), never deferring it.
  if (plan === null || plan.unknown !== null || argvUnknown() !== null) {
    const possible = args.flatMap((arg) => {
      const equals = arg.indexOf("=");
      return [arg, ...(equals === -1 ? [] : [arg.slice(equals + 1)])].filter((word) => isCredentialPathAsRead(word));
    });
    return possible.length === 0 ? NO_CREDENTIAL_WRITES : { words: new Set(), landings: [], possible };
  }
  // A glob as the last operand, with no `-t`, may expand to several words,
  // and the last of them is written (`cp ~/.hermes/profiles/*/auth.json`
  // runs `cp a/auth.json b/auth.json`; `ln` links the last one): a credential
  // path it spells may be a destination, so its class is ADDED as for an
  // unreadable argv (the security review of the S3 fold on #706). A glob
  // anywhere else expands among the sources.
  const lastOperand = plan.operands[plan.operands.length - 1];
  const targeted = plan.dests.length > 0 && plan.sources.length === plan.operands.length && plan.implicitDest !== true;
  const lastFlags = lastOperand === undefined ? undefined : flags[args.lastIndexOf(lastOperand)];
  const possible =
    lastOperand !== undefined &&
    !targeted &&
    lastFlags?.expands === true &&
    !((basename === "rsync" || basename === "scp") && remoteOperand(lastOperand)) &&
    isCredentialPathAsRead(lastOperand)
      ? [lastOperand]
      : [];
  const last = plan.dests[plan.dests.length - 1];
  if (last === undefined) return possible.length === 0 ? NO_CREDENTIAL_WRITES : { words: new Set(), landings: [], possible };
  // Linear in the words (build-1's M2 and S5 on #706, the lead's ruling CLAIMS
  // L62686: no sources times destinations). Each destination word is judged
  // once, a repeated `-t` included.
  const words = new Set([...new Set(plan.dests)].filter((dest) => isCredentialPathAsRead(dest)));
  // A landing is read only between words the text settles: `cp ~/.hermes/.env
  // $X` lands nowhere this text can name (the copy-unknown class says so).
  const settled = (word: string): boolean => !/[$`*?[\]{}~]/u.test(word.replace(/^~(?=\/)/u, ""));
  const landings: string[] = [];
  // The sources land in ONE directory: the last destination named (cp, mv,
  // install and ln take one target directory; GNU's refuse a second `-t`).
  // Every other `-t` value is still a destination word above.
  if (settled(last)) {
    const into = last.replace(/\/+$/u, "");
    // Below a directory where any name is credential material
    // (`.approval/keys/`) every source name is judged; elsewhere only a name
    // that can END a credential path ({@link mayEndCredentialPath}) can make
    // one, so no other name is judged at all.
    const anyName = isCredentialPathAsRead(`${into}/x`);
    // Nor can any name land as one where no name of each credential row's
    // kind would ({@link CREDENTIAL_LANDING_NAMES}) and no source name holds
    // a backslash (a segment separator to the rows, so `..\env` may climb):
    // then the loop is skipped, and a long copy pays no test per word
    // (build-1's S5 on #706).
    const mayLand =
      anyName ||
      CREDENTIAL_LANDING_NAMES.some((name) => isCredentialPathAsRead(`${into}/${name}`)) ||
      plan.sources.some((source) => source.includes("\\"));
    const judged = new Set<string>();
    for (const source of mayLand ? plan.sources : []) {
      if (!settled(source)) continue;
      const base = landingName(source);
      if (base === null || judged.has(base)) continue;
      judged.add(base);
      if (!anyName && !mayEndCredentialPath(base)) continue;
      const landing = `${into}/${base}`;
      if (isCredentialPathAsRead(landing)) landings.push(landing);
    }
  }
  return words.size === 0 && landings.length === 0 && possible.length === 0 ? NO_CREDENTIAL_WRITES : { words, landings, possible };
}

/**
 * The name a copy source lands under (`cp x/env .approval` writes
 * `.approval/env`): its last segment, a remote `host:` cut off, or `null`
 * for none, `.` or `..`.
 */
function landingName(source: string): string | null {
  let end = source.length;
  while (end > 0 && source.charCodeAt(end - 1) === 0x2f) end -= 1;
  const start = source.lastIndexOf("/", end - 1) + 1;
  const base = start === 0 ? source.slice(0, end).replace(/^[^/]*:/u, "") : source.slice(start, end);
  return base.length === 0 || base === "." || base === ".." ? null : base;
}

/**
 * Can a source landing under this name make a credential path of a
 * directory that is not one (`.approval` + `env`, a Hermes home or profile +
 * `.env`)? A cheap test ahead of {@link isCredentialPathAsRead}, never in
 * place of it. The credential rows ({@link credentialSegments}) end a path at
 * a fixed name after `.approval` (`vault*`, `keys`, `env`, `env.*`) or below
 * a Hermes home (`.env`, `.env.*`, `auth.json`, `.op.env`, `.op.env.*`, and
 * those below `hermes-agent/`); a name that is none of these leaves the
 * directory's own answer, which the caller asks once. A name that is not
 * ASCII (folded spellings such as `ENſ`) or holds a backslash (a segment
 * separator to the rows) is always judged.
 */
/**
 * One name of each kind {@link mayEndCredentialPath} lets through, for the
 * test of the destination directory: where none of these lands as a
 * credential path, no name of their kinds can either (the rows read a fixed
 * name or a fixed prefix, folded).
 */
const CREDENTIAL_LANDING_NAMES: readonly string[] = ["vault", "keys", "env", "env.x", ".env", ".env.x", "auth.json", ".op.env", ".op.env.x"];

function mayEndCredentialPath(name: string): boolean {
  if (!/^[\x20-\x5b\x5d-\x7e]*$/u.test(name)) return true;
  return /^(?:vault|keys$|env$|env\.|\.env$|\.env\.|auth\.json$|\.op\.env$|\.op\.env\.)/u.test(name.toLowerCase());
}

interface CredentialSideScan {
  positionals: readonly string[];
  reads: readonly string[];
  /**
   * Is this argv word scanned beside the read? The positionals' rule: every
   * word of a binary that writes what it names, else every word that is not
   * the credential read. GLOB-WRITE's copy plan (destinations, sources,
   * landings) is read through it, so a scan of the same words leaves out the
   * same ones.
   */
  scans: (word: string) => boolean;
  named: ProtectedHit | null;
  fed: ProtectedHit | null;
  found: ProtectedHit | null;
}

/**
 * Is this word a credential READ rather than a protected path the segment
 * writes? ({@link credentialSideScan}.) A credential file is also a
 * protected path (`.approval/env` lies under the gate's directory), so the
 * protected scans leave out the words that are the credential read, or every
 * credential read would outrank itself.
 *
 * APRV-522: a credential word whose OWN protected class outranks
 * `policy.core` stays in the scan. Since `..` resolves in the credential
 * rule, a `..` spelling can name the environment map while its spelling also
 * names the log directory; the stricter of the two must not be dropped.
 */
function isCredentialReadWord(word: string, protectedPaths: readonly ProtectedPathEntry[]): boolean {
  return (
    isCredentialPathAsRead(word) &&
    protectedRank(protectedPathClass(word, protectedPaths) ?? "policy.core") >= protectedRank("policy.core")
  );
}

/**
 * Is this argument word a LITERAL credential read (build-1's S2 on #701, the
 * seat's ruling on the review)? Only then is it left out of the rule that a
 * word the shell still builds is an unknown write target: a credential file
 * path ({@link isCredentialReadWord}) in which nothing can vary but a
 * leading `~/`, alone or after a literal `key=` or `--opt=` prefix
 * (`.approval/env`, `~/.hermes/.env`, `--in=.approval/env`). Nothing with a
 * `$`, a backtick, a glob or a brace in it is ever left out, a secret-named
 * variable included: the name is the agent's to choose and to assign
 * (`X_TOKEN=.github/workflows/ci.yml; command cp .approval/env $X_TOKEN`),
 * and plain `cp` counts every variable word as an unknown target.
 *
 * One glob form is the read too (build-1's S3 on #706): a pattern that can
 * match only credential paths, handed to a program that only reads its
 * operands ({@link GLOB_READ_BINS}), so that the spelling alone does not move
 * the class (`less ~/.hermes/profiles/*\/auth.json` reads what `less
 * ~/.hermes/auth.json` reads). See {@link isCredentialGlobRead}. Anywhere
 * else a glob may put a credential path in a slot the program WRITES (`command
 * cp ~/.hermes/profiles/*\/auth.json` expands to `cp a/auth.json
 * b/auth.json`; `xxd in out` writes `out`): it stays a built target.
 */
function isCredentialArgWord(word: LexWord, protectedPaths: readonly ProtectedPathEntry[], readsEveryOperand: boolean): boolean {
  if (word.substitutions.length > 0 || word.splits) return false;
  const prefix = /^(?:--?[A-Za-z0-9][A-Za-z0-9_-]*|[A-Za-z_][A-Za-z0-9_]*)=/u.exec(word.text);
  const value = prefix === null ? word.text : word.text.slice(prefix[0].length);
  if (word.expands) return readsEveryOperand && isCredentialGlobRead(value, protectedPaths);
  return !/[$`~*?[\]{}]/u.test(value.replace(/^~(?=\/)/u, "")) && isCredentialReadWord(value, protectedPaths);
}

/**
 * Programs with no rule that only READ every operand they are handed (the
 * pagers and dumpers the credential tier names rather than refuses), for
 * {@link isCredentialArgWord}'s glob form. Not `xxd` (`xxd in out` writes
 * `out`), `base64` (GNU's takes one file, others an output operand), or any
 * copy, move, link or editor.
 */
const GLOB_READ_BINS: ReadonlySet<string> = new Set(["less", "more", "most", "hexdump", "od", "strings", "file"]);

/**
 * Can every match of this glob only be a credential read? (build-1's S3 on
 * #706.) Narrow by design, so a pattern that might match anything else stays
 * a target the shell builds: the only characters that may vary are `*` and
 * `?`, each in a segment of its own made of them alone (no `**`, which may
 * match no segment or several), and nothing else may (no `$`, backtick,
 * bracket, brace, `~` but a leading `~/`, backslash, or zsh and ksh pattern
 * syntax). Such a segment matches one name, never `.` or `..`, and a name
 * starting with a dot only under `dotglob`; so the word is the read when it
 * is a credential read with each such segment filled by an ordinary name and
 * by a dot name (`~/.hermes/profiles/x/auth.json` and
 * `~/.hermes/profiles/.x/auth.json`). `~/.hermes/*\/.env` (a match may be
 * any directory) and `.approval/env*` (a match may be `.approval/envoy`) are
 * not.
 */
function isCredentialGlobRead(value: string, protectedPaths: readonly ProtectedPathEntry[]): boolean {
  const rest = value.replace(/^~(?=\/)/u, "");
  if (/[$`~[\]{}()\\#^|<>!@+]/u.test(rest)) return false;
  const segments = value.split("/");
  let globbed = false;
  for (const segment of segments) {
    if (!/[*?]/u.test(segment)) continue;
    if (!/^[*?]+$/u.test(segment) || segment.includes("**")) return false;
    globbed = true;
  }
  if (!globbed) return false;
  const fill = (name: string): string => segments.map((segment) => (/[*?]/u.test(segment) ? name : segment)).join("/");
  return isCredentialReadWord(fill("x"), protectedPaths) && isCredentialReadWord(fill(".x"), protectedPaths);
}

/**
 * Is this word PROSE that merely spells a protected path, rather than a path?
 * (APRV-409.)
 *
 * The incident: a `backlog task create` whose acceptance-criterion argument
 * began with the literal text of a workflow path and continued into a sentence
 * classified `policy.edit.ci`, sat the full hook wait on the gate and was
 * denied on timeout. The command writes one task file and touches no workflow.
 * {@link pathSegments} splits on slashes only, so a word whose leading segments
 * are a protected DIRECTORY run prefix-matches whatever follows those slashes,
 * sentence included. An exact-file entry does not, because it matches on the
 * FINAL segment, which is why the same sentence beginning `CLAUDE.md` always
 * classified as an ordinary workspace write.
 *
 * The test drawn here is the narrow one, and it is narrow in a stated way: the
 * word is prose only when the protected match came ENTIRELY from a
 * whitespace-free head. Concretely, all three hold:
 *
 * 1. the word contains whitespace at all;
 * 2. the first of its segments carrying whitespace is not the first segment,
 *    so there is a head in front of it;
 * 3. that head, on its own, already classifies as the SAME surface the whole
 *    word did.
 *
 * When (3) fails the word is kept, which is the fail-closed direction and is
 * what keeps the shapes below unmoved:
 *
 * - `my notes/CLAUDE.md` and any other exact-file match at any depth: the match
 *   needs the final segment, the head classifies as nothing, and the word keeps
 *   `policy.edit`. A real file named with a space therefore stays protected.
 * - `my notes/.github/workflows/x.yml`: whitespace BEFORE the protected run,
 *   head `my notes` classifies as nothing, word unmoved.
 * - every word with no whitespace at all, which is the whole ordinary universe
 *   of paths: condition (1) fails before anything is computed.
 *
 * What does move is the one shape prose and a path share exactly: a
 * directory-prefix match whose remainder carries whitespace. `cp x
 * ".approval/my file.txt"` is a real path of that shape and now takes the
 * command's own class. That is a deliberate trade and not an oversight —
 * `my file.txt` and `ci.yml should not gate this task` are the same string
 * shape, and no pure, disk-free rule tells them apart. A threshold on how much
 * whitespace the remainder carries would have rescued the first, and it is
 * rejected: a number here is folklore a second implementation has to guess at,
 * and the conformance suite would be pinning it. The write itself is not
 * unguarded: `core/protected-path-guard.ts` judges what a commit actually
 * changed, from the log rather than from a session, and a `.approval/` file
 * with no authorization record still fails the pull request.
 *
 * Pure and disk-free like the rest of this file: no resolution, no stat, no
 * question about whether anything exists.
 */
function proseNamingProtectedPath(
  word: string,
  surface: string,
  protectedPaths: readonly ProtectedPathEntry[],
): boolean {
  if (!/\s/u.test(word)) return false;
  const segments = pathSegments(word);
  const firstSpaced = segments.findIndex((segment) => /\s/u.test(segment));
  // `-1` is a word whose whitespace survived no segment (nothing produces it
  // today) and `0` is whitespace in or before the first segment: both leave no
  // whitespace-free head to have matched, so both keep the word.
  if (firstSpaced <= 0) return false;
  const head = segments.slice(0, firstSpaced).join("/");
  return protectedPathClass(head, protectedPaths) === surface;
}

/**
 * How the shell may still change one argv word before the program sees it
 * (APRV-511 fix round 3, S(open)): `splits`, an unquoted variable or `$(…)` is
 * in it; `expands`, an unquoted brace or glob character is. A caller that
 * cannot say passes neither, and only the text is read.
 */
export interface ArgExpansion {
  splits: boolean;
  expands: boolean;
}

const LITERAL_ARG: ArgExpansion = { splits: false, expands: false };

/**
 * Could the shell turn this argv word into an option the program then obeys,
 * or into a different NUMBER of words (APRV-511 fix round 3, S(open), the class
 * rule)? For `curl`, `wget`, `cp`, `mv`, `ln` and `install`, an option may name
 * a write target (`-o`, `-O`, `-t`, `--output-dir`, `-P`), so a word whose
 * expansion this text cannot see makes the whole argv unknowable:
 *
 * - in a slot where the program reads OPTIONS (`option`): a word that begins
 *   with a variable or a substitution (`$OPTS`, `"$U"`, `${…}`), whose value
 *   may begin with `-`, quoted or not; an unquoted variable or substitution
 *   anywhere in it, whose value may split into `-o FILE`; an unquoted glob at
 *   its head, which may match a file named `-o…`; an unquoted brace group that
 *   makes a word beginning with `-` or `$`, or too many words to know
 *   (`curl {-o,~/.hermes/config.yaml}`);
 * - in an option's VALUE slot: an unquoted variable or substitution, or an
 *   unquoted brace or glob that may make other than one word, because the
 *   words after the first are read as options again.
 *
 * Words after `--` are operands and never reach this test.
 */
function argvWordUnknowable(word: string, flags: ArgExpansion, slot: "option" | "value"): boolean {
  if (flags.splits) return true;
  if (slot === "option" && word.startsWith("$")) return true;
  if (!flags.expands) return false;
  const words = braceExpansions(word);
  if (words === null) return true;
  if (slot === "value") return words.length !== 1 || /[*?[]/u.test(word);
  return words.some((each) => /^[-$*?[]/u.test(each));
}

/**
 * The first word of a `cp`, `mv`, `ln` or `install` argv that makes its write
 * targets unknowable (APRV-511 fix round 3, S(open)), or `null`. GNU permutes
 * options, so every word before `--` is in an option slot.
 */
export function copyArgvUnknown(args: readonly string[], flags: readonly ArgExpansion[] = []): string | null {
  for (const [at, arg] of args.entries()) {
    if (arg === "--") return null;
    if (argvWordUnknowable(arg, flags[at] ?? LITERAL_ARG, "option")) return arg;
  }
  return null;
}

/**
 * The destination directories a `cp`, `mv`, `ln` or `install` argv names by
 * flag (APRV-511 refuter S3, recheck S(open)): `-t DIR`, `-tDIR`, `-t` anywhere
 * in a short cluster (`-vtDIR`, `-rt DIR`, `-ftDIR`, `-stDIR`), and the long
 * option by any unique prefix GNU accepts (`--target-directory=DIR`,
 * `--target-dir=DIR`, `--t DIR`). A cluster is read from its first `t` even
 * where an earlier letter would have taken the rest as its own value: one more
 * target judged can only make the answer stricter. Words after `--` are
 * operands. An absent value is not returned (the operand scan judges the rest).
 */
export function copyTargetDirectories(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (name.length === 0 || !"target-directory".startsWith(name)) continue;
      const value = eq === -1 ? args[at + 1] : arg.slice(eq + 1);
      if (value !== undefined) out.push(value);
      continue;
    }
    if (!arg.startsWith("-") || arg.length < 2) continue;
    const t = arg.indexOf("t", 1);
    if (t === -1) continue;
    const value = t + 1 < arg.length ? arg.slice(t + 1) : args[at + 1];
    if (value !== undefined) out.push(value);
  }
  return out;
}

/**
 * What one `curl` or `wget` option does to the file system (APRV-511 review):
 * `safe` writes nothing (a value, if it takes one, is not an output path),
 * `file` names a file it writes, `dir` names the directory it writes
 * server-chosen names into, `remote` makes curl write the remote name into the
 * output directory, and `config` reads more options from a file or a string,
 * so its outputs cannot be known, and `format` is curl's `-w`/`--write-out`,
 * whose `%output{FILE}` writes FILE (recheck S(open)). `source` names a file
 * the program READS and sends or reads URLs from (fix round 4, M(L5f-1)): an
 * upload or request-body flag, judged by {@link uploadSourcePaths} with its
 * `source` reading. `value` says whether it takes an argument.
 */
interface FetchOption {
  value: boolean;
  effect: "safe" | "file" | "dir" | "remote" | "config" | "format" | "source";
  source?: UploadSourceKind;
}

/**
 * How an upload or request-body option names the file it reads (fix round 4,
 * M(L5f-1)): `file`, the value IS the path (`curl -T`, `--upload-file`; wget
 * `--post-file`, `--body-file`, `--input-file`/`-i`); `data`, a value that
 * begins with `@` reads the file after it (`-d`, `--data*`, `--json`);
 * `urlencode`, `@file` or `name@file` (`--data-urlencode`); `form`, `name=@file`
 * or `name=<file` (`-F`, `--form*`).
 */
type UploadSourceKind = "file" | "data" | "urlencode" | "form";

const bodySource = (kind: UploadSourceKind): FetchOption => ({ value: true, effect: "source", source: kind });

const safe = (value: boolean): FetchOption => ({ value, effect: "safe" });

/** curl's long options this classifier knows, by full name. */
const CURL_LONG_OPTIONS: Readonly<Record<string, FetchOption>> = ownTable({
  output: { value: true, effect: "file" },
  "dump-header": { value: true, effect: "file" },
  "cookie-jar": { value: true, effect: "file" },
  trace: { value: true, effect: "file" },
  "trace-ascii": { value: true, effect: "file" },
  stderr: { value: true, effect: "file" },
  "etag-save": { value: true, effect: "file" },
  hsts: { value: true, effect: "file" },
  "alt-svc": { value: true, effect: "file" },
  libcurl: { value: true, effect: "file" },
  "write-out": { value: true, effect: "format" },
  "output-dir": { value: true, effect: "dir" },
  "remote-name": { value: false, effect: "remote" },
  "remote-name-all": { value: false, effect: "remote" },
  config: { value: true, effect: "config" },
  // Fix round 4 (M(L5f-1)): the files a request body or an upload reads.
  "upload-file": bodySource("file"),
  data: bodySource("data"),
  "data-raw": bodySource("data"),
  "data-binary": bodySource("data"),
  "data-ascii": bodySource("data"),
  json: bodySource("data"),
  "data-urlencode": bodySource("urlencode"),
  form: bodySource("form"),
  "form-string": bodySource("form"),
  ...Object.fromEntries(
    [
      "silent", "show-error", "fail", "fail-with-body", "fail-early", "location", "location-trusted", "insecure",
      "verbose", "include", "head", "get", "compressed", "http1.0", "http1.1", "http2", "http2-prior-knowledge",
      "http3", "ipv4", "ipv6", "no-buffer", "no-progress-meter", "progress-bar", "globoff", "netrc",
      "netrc-optional", "no-keepalive", "raw", "tcp-nodelay", "ssl", "ssl-reqd", "tlsv1", "tlsv1.0", "tlsv1.1",
      "tlsv1.2", "tlsv1.3", "anyauth", "basic", "digest", "ntlm", "negotiate", "no-sessionid", "disable",
      "path-as-is", "create-dirs", "remote-header-name", "remote-time", "list-only", "append", "crlf",
      "ignore-content-length", "junk-session-cookies", "post301", "post302", "post303", "styled-output",
      "no-styled-output", "suppress-connect-headers", "false-start", "tr-encoding", "ssl-no-revoke",
      "proxy-insecure", "retry-all-errors", "retry-connrefused", "parallel", "parallel-immediate", "skip-existing",
      "no-clobber", "no-alpn", "no-npn", "manual", "help", "version", "disable-epsv", "disable-eprt",
    ].map((name) => [name, safe(false)]),
  ),
  ...Object.fromEntries(
    [
      "header", "request", "user-agent", "user", "referer", "max-time", "connect-timeout", "retry", "retry-delay",
      "retry-max-time", "range", "url", "proxy", "proxy-user", "resolve", "connect-to", "cacert", "capath", "cert",
      "key", "cert-type", "key-type", "pass", "cookie", "max-filesize", "max-redirs", "limit-rate", "speed-limit",
      "speed-time", "time-cond", "interface", "dns-servers", "oauth2-bearer", "aws-sigv4",
      "keepalive-time", "expect100-timeout", "local-port", "ciphers", "tls-max", "proto", "proto-redir",
      "proto-default", "request-target", "unix-socket", "url-query", "parallel-max", "quote", "mail-from",
      "mail-rcpt", "preproxy", "noproxy", "socks5", "socks5-hostname", "continue-at", "etag-compare", "variable",
    ].map((name) => [name, safe(true)]),
  ),
});

/** curl's short options this classifier knows. */
const CURL_SHORT_OPTIONS: Readonly<Record<string, FetchOption>> = ownTable({
  o: { value: true, effect: "file" },
  D: { value: true, effect: "file" },
  c: { value: true, effect: "file" },
  w: { value: true, effect: "format" },
  O: { value: false, effect: "remote" },
  K: { value: true, effect: "config" },
  T: bodySource("file"),
  d: bodySource("data"),
  F: bodySource("form"),
  ...Object.fromEntries(
    ["s", "S", "f", "L", "k", "v", "i", "I", "G", "N", "n", "q", "j", "J", "l", "R", "Z", "0", "1", "2", "3", "4", "6", "#", "a", "B", "M", "p", "g", "h", "V"].map(
      (letter) => [letter, safe(false)],
    ),
  ),
  ...Object.fromEntries(
    ["H", "X", "A", "u", "e", "m", "r", "x", "U", "E", "b", "Y", "y", "z", "Q", "C", "t", "P"].map(
      (letter) => [letter, safe(true)],
    ),
  ),
});

/** wget's long options this classifier knows, by full name. */
const WGET_LONG_OPTIONS: Readonly<Record<string, FetchOption>> = ownTable({
  "output-document": { value: true, effect: "file" },
  "output-file": { value: true, effect: "file" },
  "append-output": { value: true, effect: "file" },
  "save-cookies": { value: true, effect: "file" },
  "warc-file": { value: true, effect: "file" },
  "rejected-log": { value: true, effect: "file" },
  "directory-prefix": { value: true, effect: "dir" },
  execute: { value: true, effect: "config" },
  config: { value: true, effect: "config" },
  "post-file": bodySource("file"),
  "body-file": bodySource("file"),
  "input-file": bodySource("file"),
  ...Object.fromEntries(
    [
      "quiet", "verbose", "no-verbose", "server-response", "spider", "no-check-certificate", "continue",
      "timestamping", "no-clobber", "inet4-only", "inet6-only", "no-cache", "no-cookies", "ignore-length",
      "content-disposition", "trust-server-names", "show-progress", "no-dns-cache", "debug", "https-only",
      "no-parent", "no-directories", "force-directories", "no-host-directories", "adjust-extension",
      "recursive", "mirror", "page-requisites", "convert-links", "help", "version", "no-config", "keep-session-cookies",
      "auth-no-challenge", "no-http-keep-alive", "retry-connrefused", "force-html", "span-hosts", "relative",
    ].map((name) => [name, safe(false)]),
  ),
  ...Object.fromEntries(
    [
      "tries", "timeout", "wait", "user-agent", "header", "user", "password", "http-user", "http-password",
      "post-data", "method", "body-data", "limit-rate", "level", "accept", "reject",
      "domains", "exclude-domains", "referer", "max-redirect", "ca-certificate", "ca-directory", "certificate",
      "private-key", "base", "dns-timeout", "connect-timeout", "read-timeout", "waitretry", "quota",
      "restrict-file-names", "local-encoding", "remote-encoding", "progress", "bind-address", "cut-dirs",
      "load-cookies", "include-directories", "exclude-directories", "secure-protocol", "proxy-user",
      "proxy-password", "https-proxy", "http-proxy",
    ].map((name) => [name, safe(true)]),
  ),
});

/** wget's short options this classifier knows (`-n` takes its sub-letters). */
const WGET_SHORT_OPTIONS: Readonly<Record<string, FetchOption>> = ownTable({
  O: { value: true, effect: "file" },
  o: { value: true, effect: "file" },
  a: { value: true, effect: "file" },
  P: { value: true, effect: "dir" },
  e: { value: true, effect: "config" },
  // `-b` backgrounds and writes `wget-log` into the working directory.
  b: { value: false, effect: "remote" },
  i: bodySource("file"),
  ...Object.fromEntries(
    ["q", "v", "V", "h", "S", "c", "N", "r", "m", "p", "k", "K", "E", "H", "L", "x", "4", "6", "F"].map((letter) => [letter, safe(false)]),
  ),
  ...Object.fromEntries(
    ["t", "T", "w", "U", "l", "A", "R", "D", "B", "Q", "I", "X"].map((letter) => [letter, safe(true)]),
  ),
});

/**
 * A long option by its full name or by a unique prefix, as both tools accept
 * abbreviations (GNU wget always; curl's parser tries the same). `null` when
 * the name is unknown or ambiguous.
 */
function fetchLongOption(table: Readonly<Record<string, FetchOption>>, name: string): FetchOption | null {
  const exact = table[name];
  if (exact !== undefined) return exact;
  const matches = Object.keys(table).filter((known) => known.startsWith(name));
  return matches.length === 1 ? (table[matches[0] as string] as FetchOption) : null;
}

/**
 * Where `curl` and `wget` write (APRV-511 refuter S1 and review): `files`,
 * paths written by name (`curl -o F`, `-sSLoF`, `--output F`, `--outp=F`,
 * `-D`, `-c`, `--trace`, `--stderr`; `wget -O F`, `--output-doc=F`, `-o`/`-a`
 * logs), and `directories`, directories written with a name the server
 * chooses (`curl -O` into `--output-dir` or `.`; `wget` without `-O` into
 * `-P`/`--directory-p…` or `.`). `unknown` names the first option that makes
 * the outputs unknowable: one this table does not know, an ambiguous prefix,
 * or a config source (`curl -K`/`--config`, `wget -e`/`--execute`/`--config`).
 * `-` is standard output and writes nothing. Any other binary writes nothing.
 *
 * Fix round 4 (M(L5f-1)): `sources` are the files an upload or request-body
 * option READS ({@link uploadSourcePaths}), in every spelling: separated
 * (`-T F`, `--data @F`), joined by `=` (`--upload-file=F`, `--data=@F`) and
 * glued (`-TF`, `-sd@F`, `-Ff=@F`). `sourceUnknown` is the first option word
 * whose EMBEDDED value names a file this text cannot read (a variable, a
 * substitution, a glob or a brace in it). A separated value is a word of its
 * own and is judged as the positional it also is.
 */
export function fetchOutputs(
  bin: string,
  args: readonly string[],
  flags: readonly ArgExpansion[] = [],
): { files: string[]; directories: string[]; unknown: string | null; sources: string[]; sourceUnknown: string | null } {
  const files: string[] = [];
  const directories: string[] = [];
  let unknown: string | null = null;
  const sources: string[] = [];
  let sourceUnknown: string | null = null;
  if (bin !== "curl" && bin !== "wget") return { files, directories, unknown, sources, sourceUnknown };
  const longTable = bin === "curl" ? CURL_LONG_OPTIONS : WGET_LONG_OPTIONS;
  const shortTable = bin === "curl" ? CURL_SHORT_OPTIONS : WGET_SHORT_OPTIONS;
  let remote = false;
  let named = false;
  let directory: string | null = null;
  // curl's `-o`/`--output` values, which `--output-dir` places (recheck S(open)).
  const curlNamed: string[] = [];
  // Fix round 3 (S(open)): curl fills `#1`, `#2`… in an output name from the
  // URL's glob (`'https://e/{s}' -o ~/.hermes/plugin#1/x`), so a value holding
  // `#<digit>` names a file this text cannot place.
  const placeable = (value: string): boolean => !value.includes("$") && !/#\d/u.test(value);
  // `word` is the option word itself when the value is embedded in it.
  const apply = (option: FetchOption, value: string | undefined, spelled: string, word?: string): void => {
    if (option.effect === "config") unknown ??= spelled;
    else if (option.effect === "source") {
      if (value === undefined) return;
      const paths = uploadSourcePaths(option.source ?? "file", value);
      if (paths !== null) sources.push(...paths);
      else if (word !== undefined) sourceUnknown ??= word;
    }
    else if (option.effect === "file") {
      // Recheck S(open): an absent value, or one a variable or a substitution
      // decides, is a target this classifier cannot place: the stricter class.
      if (value === undefined || !placeable(value)) unknown ??= spelled;
      else {
        files.push(value);
        if (bin === "wget" && (spelled === "-O" || spelled.startsWith("--output-d"))) named = true;
        if (bin === "curl" && (spelled === "-o" || spelled === "--output")) curlNamed.push(value);
      }
    } else if (option.effect === "dir") {
      if (value === undefined || !placeable(value)) unknown ??= spelled;
      else directory = value;
    } else if (option.effect === "remote") remote = true;
    else if (option.effect === "format") {
      // `-w @FILE` (or `@-`) reads the format from elsewhere, so its
      // `%output{…}` targets are unknowable; otherwise each `%output{FILE}`
      // (`%output{>>FILE}` appends) is a file curl writes.
      if (value === undefined || value.startsWith("@")) {
        unknown ??= spelled;
        return;
      }
      // Both reads stop at the value's last `}`: a closed `%output{…}` ends
      // at one, and scanning past it from every unclosed `%output{` cost the
      // square of the value's length (the same shape as review-b's N6).
      const lastClose = value.lastIndexOf("}");
      for (const match of value.slice(0, lastClose + 1).matchAll(/%output\{(?:>>)?([^}]*)\}/gu)) {
        const target = match[1] ?? "";
        if (target.length === 0 || !placeable(target)) unknown ??= spelled;
        else files.push(target);
      }
      // A `%output{` without its closing brace still names some file: the
      // last one has no `}` after it.
      if (value.lastIndexOf("%output{") > lastClose) unknown ??= spelled;
    }
  };
  /** Fix round 3 (S(open)): the word at `at`, in `slot`, may become an option. */
  const unknowable = (at: number, slot: "option" | "value"): boolean =>
    at < args.length && argvWordUnknowable(args[at] as string, flags[at] ?? LITERAL_ARG, slot);
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") break;
    if (unknowable(at, "option")) {
      unknown ??= arg;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      // `--no-<option>` turns a boolean off and writes nothing more.
      const option = fetchLongOption(longTable, name) ?? (name.startsWith("no-") ? fetchLongOption(longTable, name.slice(3)) : null);
      if (option === null) {
        unknown ??= arg;
        continue;
      }
      let value: string | undefined;
      if (option.value) {
        value = eq === -1 ? args[at + 1] : arg.slice(eq + 1);
        if (eq === -1) {
          if (unknowable(at + 1, "value")) unknown ??= arg;
          at += 1;
        }
      }
      apply(
        option,
        value,
        `--${Object.keys(longTable).find((known) => longTable[known] === option) ?? name}`,
        eq === -1 ? undefined : arg,
      );
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const letters = arg.slice(1);
      for (let index = 0; index < letters.length; index += 1) {
        const letter = letters[index] as string;
        if (bin === "wget" && letter === "n") {
          // `-nv`, `-nc`, `-nd`, `-nH`, `-np`: wget reads every letter after
          // `n` as one of those; any other letter there is not a known form.
          if (!/^[vcdHp]+$/u.test(letters.slice(index + 1))) unknown ??= arg;
          break;
        }
        const option = shortTable[letter];
        if (option === undefined) {
          unknown ??= arg;
          break;
        }
        if (option.value) {
          const rest = letters.slice(index + 1);
          let value: string | undefined = rest;
          if (rest.length === 0) {
            value = args[at + 1];
            if (unknowable(at + 1, "value")) unknown ??= arg;
            at += 1;
          }
          apply(option, value, `-${letter}`, rest.length === 0 ? undefined : arg);
          break;
        }
        apply(option, undefined, `-${letter}`);
      }
    }
  }
  if (bin === "curl" && remote) directories.push(directory ?? ".");
  // Recheck S(open): curl stores every `-o` output in `--output-dir` too, so a
  // named output lands there (`--output-dir <organ> -o x.py`); fix round 3:
  // an ABSOLUTE one too, as curl joins the two strings whatever the value
  // (`--output-dir ~/.hermes -o /plugins/x.py` writes `~/.hermes/plugins/x.py`).
  // The value as spelled stays judged as well: the stricter of the two readings.
  // (`directory` is assigned inside `apply`, which the compiler cannot follow.)
  const outputDir = directory as string | null;
  if (bin === "curl" && outputDir !== null) {
    for (const value of curlNamed) {
      if (value !== "-") files.push(`${outputDir.replace(/\/+$/u, "")}/${value.replace(/^\/+/u, "")}`);
    }
  }
  if (bin === "wget" && (!named || remote)) directories.push(directory ?? ".");
  return { files: files.filter((file) => file !== "-"), directories, unknown, sources, sourceUnknown };
}

/**
 * The file an upload or request-body option value reads, for each reading of
 * it (fix round 4, M(L5f-1)): `[]` when the value reads no file (`--data=hello`,
 * `-F name=value`), `null` when the text cannot say which file it reads.
 *
 * curl reads a `--data`/`-d`/`--json` file only when the value begins with `@`;
 * `--data-urlencode` when an `@` comes before any `=` (`@F`, `name@F`); `-F`
 * when the part after the first `=` begins with `@` or `<`, and there the path
 * may be double-quoted and followed by `;type=…` or a `,` list, so the path is
 * judged whole, unquoted, and cut at each `;` and `,` (one more path judged can
 * only be stricter).
 * `--data-raw` and `--form-string` never read a file, and are read the same
 * way all the same: the stricter of two answers. The round-3 class rule, for a
 * value the option word carries: a variable or a substitution (`$`, which
 * the substitution sentinel also begins with), a glob (`*`, `?`, `[`; curl
 * globs `-T` itself) or a brace group (`{`) in the path, or a variable where
 * the `@` would be, makes the file unknowable.
 */
function uploadSourcePaths(kind: UploadSourceKind, value: string): string[] | null {
  const literal = (text: string): boolean => !/[$`*?[{]/u.test(text);
  if (kind === "file") return literal(value) ? [value] : null;
  if (kind === "data") {
    if (value.startsWith("$")) return null;
    if (!value.startsWith("@")) return [];
    const file = value.slice(1);
    return literal(file) ? [file] : null;
  }
  if (kind === "urlencode") {
    const at = value.search(/[@=$]/u);
    if (at === -1 || value[at] === "=") return [];
    if (value[at] === "$") return null;
    const file = value.slice(at + 1);
    return literal(file) ? [file] : null;
  }
  const eq = value.search(/[=$]/u);
  if (eq === -1) return [];
  if (value[eq] === "$") return null;
  const rest = value.slice(eq + 1);
  if (rest.startsWith("$")) return null;
  if (!rest.startsWith("@") && !rest.startsWith("<")) return [];
  const file = rest.slice(1);
  if (!literal(file)) return null;
  // curl lets the path be double-quoted (`f=@"x;y";type=…`): judged unquoted too.
  const unquoted = file.replaceAll('"', "");
  return [...new Set([file, unquoted, ...file.split(/[;,]/u), ...unquoted.split(/[;,]/u)])].filter(
    (path) => path.length > 0,
  );
}

/**
 * The strictest protected surface named by these words, with the word itself.
 *
 * `null` when none of them is protected. The word is returned verbatim, which
 * is what {@link ClassifiedSegment.path} carries to the approver.
 *
 * Among several words at the same rank the FIRST wins, which is what it always
 * did and is what keeps a bare-string policy byte-identical: two routed paths
 * in one segment are two equally consequential surfaces, and the segment's
 * class names one of them while `ClassifiedSegment.path` names the word.
 *
 * `skipProse` turns on {@link proseNamingProtectedPath} (APRV-409) and is
 * passed by the POSITIONAL scan alone. The other caller here is the
 * write-redirection targets, whose words are paths by construction — the shell
 * is about to create that file — and the same is true of the paths
 * `core/apply-patch.ts` and the hook's file-tool pass hand to
 * {@link protectedPathClass} directly. None of them is offered the skip.
 */
function strictestProtected(
  words: readonly string[],
  protectedPaths: readonly ProtectedPathEntry[],
  skipProse = false,
): ProtectedHit | null {
  let best: { surface: string; path: string } | null = null;
  const found: { surface: string; path: string }[] = [];
  for (const word of words) {
    const surface = protectedPathClass(word, protectedPaths);
    if (surface === null) continue;
    if (skipProse && proseNamingProtectedPath(word, surface, protectedPaths)) continue;
    if (!found.some((hit) => hit.surface === surface)) found.push({ surface, path: word });
    if (best === null || protectedRank(surface) < protectedRank(best.surface)) {
      best = { surface, path: word };
    }
  }
  if (best === null) return null;
  const answer = best.surface;
  return { ...best, others: foldedOnly(() => found.filter((hit) => hit.surface !== answer)) };
}

// ---------------------------------------------------------------------------
// A glob in a WRITE target (GLOB-WRITE ruling, 22 Nov 2026)
// ---------------------------------------------------------------------------

/** Builtins and wrappers that may set a shell option: a WHOLE folded word (lead allowlist, 22 Nov 2026). */
const DOTGLOB_SETTER_WORDS: readonly string[] = [
  "shopt", "setopt", "unsetopt", "set", "emulate", "eval", "source", "autoload", "typeset", "declare",
  "export", "local", "readonly", "read", "let", "printf", "builtin", "command", "exec", "enable",
];
/** Option names: a substring anywhere in the folded line. */
const DOTGLOB_OPTION_NAMES = /options|dotglob|globdots|globignore|bashopts|shellopts|bashenv|zdotdir/u;
/** Names whose assignment may set an option or load start-up files (folded, by prefix). */
const DOTGLOB_ASSIGNED = /^(?:options|bashopts|shellopts|globignore|bashenv|env|zdotdir)/u;
/** Programs that start a shell or run another command: any of them makes the line strict. */
const DOTGLOB_LAUNCHERS: readonly string[] = [
  "bash", "sh", "zsh", "dash", "ksh", "mksh", "yash", "posh", "fish", "env", "xargs", "sudo", "nohup", "timeout", "nice",
];

/**
 * May this command line turn on dot-name matching (bash `dotglob`, zsh
 * `GLOB_DOTS`)? An ALLOWLIST, fail closed (lead ruling, 22 Nov 2026): the
 * default reading, where a pattern reaches a dot-name only through an explicit
 * leading `.`, applies only to a PLAIN line. Anything else is `true`:
 *
 * - any `$` (expansion, ANSI-C `$'…'` and locale `$"…"` quoting), backtick,
 *   brace, or parenthesis anywhere;
 * - after removing quotes, backslashes and underscores and folding case: any
 *   option name as a substring (`options`, `dotglob`, `globdots`,
 *   `globignore`, `bashopts`, `shellopts`, `bashenv`, `zdotdir`); any WHOLE
 *   word that is a builtin which may set one ({@link DOTGLOB_SETTER_WORDS});
 *   an assignment to a name opening with `options`, `bashopts`, `shellopts`,
 *   `globignore`, `bashenv`, `env` or `zdotdir`;
 * - `.` as a command word; any word naming a shell or a launcher
 *   ({@link DOTGLOB_LAUNCHERS}); find's `-exec`, `-execdir`, `-ok`; a
 *   single-dash cluster holding `l` or `i` (a login or interactive shell).
 *
 * A user's own start-up file may set dotglob or globdots unseen, so every
 * write-target pattern is read with dot-names matched as well, whatever this
 * says (lead ruling, CLAIMS L61492 and L61497; {@link globGuardClass}). What
 * this still decides: whether `*` and `?` may also be read as `.` and `..`,
 * and whether zsh's extendedglob and braceccl forms are patterns.
 */
function lineMaySetDotglob(command: string): boolean {
  if (/[$`{}()]/u.test(command)) return true;
  // Shell option names, not file names: zsh folds ASCII case and drops
  // underscores, so this stays an ASCII lower case, not the guarded-name fold.
  const folded = command.replace(/['"\\_]/gu, "").toLowerCase();
  if (DOTGLOB_OPTION_NAMES.test(folded)) return true;
  for (const piece of folded.split(/[;&|\n]+/u)) {
    const words = piece.trim().split(/\s+/u).filter((word) => word.length > 0);
    if (words[0] === ".") return true;
    for (const word of words) {
      // A program named by an absolute path counts as its name (`/usr/bin/env`).
      const name = word.startsWith("/") ? (word.split("/").pop() ?? word) : word;
      if (DOTGLOB_SETTER_WORDS.includes(word) || DOTGLOB_SETTER_WORDS.includes(name)) return true;
      if (DOTGLOB_LAUNCHERS.includes(name.replace(/[0-9.]+$/u, ""))) return true;
      if (word === "-exec" || word === "-execdir" || word === "-ok" || word === "-okdir") return true;
      if (/^-[a-z0-9]*[li]/u.test(word) && !word.startsWith("--")) return true;
      const assigned = /^([a-z0-9[\]]+)\+?=/u.exec(word);
      if (assigned !== null && DOTGLOB_ASSIGNED.test(assigned[1] as string)) return true;
    }
  }
  return false;
}

/**
 * What the caller read of the disk for write-target patterns (GLOB-WRITE, lead
 * ruling L61167). `listings` maps an absolute directory to the names it holds,
 * or `"unreadable"` when the caller could not list it in full (an error, the
 * entry cap, the timeout): that directory keeps the over-approximated answer.
 * `cwd` and `home` place a relative or `~` prefix; `relativeOk` is set false by
 * {@link classifyCommand} on a line that may change directory first. `collect`,
 * when present, receives every directory a pattern asked for
 * ({@link globWriteListingDirs}).
 */
export interface GlobDisk {
  cwd: string;
  home: string | null;
  /** Directory listings by absolute path, and canonical paths keyed by {@link realpathKey}. */
  listings: ReadonlyMap<string, readonly string[] | "unreadable" | "missing">;
  /**
   * `false`: the line has more than one segment, so a directory that was not
   * there when listed (`"missing"`) may be made before the pattern runs
   * (`mkdir -p d && cp x d/*`): it is not read as empty (review of e6b7bf97, 4).
   */
  singleSegment?: boolean;
  /** `false`: a relative prefix is not placed (the line may change directory, or the caller is not sure `cwd` is the shell's). */
  relativeOk?: boolean;
  /** `false`: a `~` prefix is not placed (the line names `HOME`). */
  homeOk?: boolean;
  /** `false`: no listing is used (something else on the line may create, move, link or extract a file). */
  listingsOk?: boolean;
  /**
   * The session directories the hook's envelope names where they differ from
   * `cwd` (the reason `relativeOk` is `false`): the parents rule places a word
   * from each of them and from `cwd` (lead ruling L62435, S7). Set by the hook.
   */
  sessionCwds?: readonly string[];
  /** The line (or a line it sits in) may change directory: set per line by the classifier. */
  lineMovesDir?: boolean;
  collect?: Set<string>;
}

/**
 * The key under which the hook passes a path's canonical form (symlinks
 * resolved, letter case as on disk) in {@link GlobDisk.listings}: a
 * one-element listing. Directory keys are absolute, so the two never meet.
 */
export function realpathKey(path: string): string {
  return `realpath:${path}`;
}

/**
 * The key under which the hook passes the names found anywhere inside a
 * guarded folder it listed (lead ruling L62511, S-C): every entry, at every
 * depth, by basename, or `"unreadable"` past the walk's caps or deadline.
 */
export function guardedContentsKey(path: string): string {
  return `\u0000guarded-contents:${path}`;
}

/**
 * The first entry of a guarded folder's walk the hook cut short (lead ruling
 * L62511, S-C: past its limits, its timeout or the hook's deadline); the
 * names read before the cut follow it.
 */
export const GUARDED_WALK_CUT = "\u0000cut";

/**
 * Is a listed name one whose contents the hook walks for a narrowed `find …
 * -delete` (lead ruling L62511, S-C)? An organ directory, a guarded name or
 * `.git`, as {@link guardedEntryClass} reads a listing (any case it folds).
 */
export function guardedFolderName(name: string): boolean {
  const guarded = guardedEntryClass(name, []);
  return guarded.git || guarded.classes.length > 0;
}

/**
 * The names the caller listed in `dir`, or `undefined` (not listed, or not
 * listable in full). A directory that was not there is empty only to a glob on
 * a one-segment line (`missingIsEmpty`); to a contents copy it is never empty
 * (review of e6b7bf97, findings 2 and 4).
 */
function diskListing(disk: GlobDisk, dir: string, missingIsEmpty: boolean): readonly string[] | undefined {
  const listed = disk.listings.get(dir);
  if (Array.isArray(listed)) return listed;
  if (listed === "missing" && missingIsEmpty && disk.singleSegment === true) return [];
  return undefined;
}

/** Commands that create, move, link and extract nothing: the only company a listed pattern may keep on its line. */
const LISTING_SAFE_COMPANIONS: readonly string[] = [
  "ls", "cat", "echo", "true", "false", "pwd", "test", "[", "head", "tail", "wc", "grep", "date", "whoami",
];

/**
 * May a listing made before the line runs stand for what the pattern will
 * meet (review of 6e3cbc9e, M2)? Only on a line with no substitution, no
 * heredoc body to expand and no subshell, where at most one segment is
 * anything but a plain {@link LISTING_SAFE_COMPANIONS} command with no write
 * redirection: `touch dist/APPROVAL.md; rm -rf dist/*` creates the name the
 * listing never saw, and a pipeline or a background job runs beside it.
 */
function lineListingSafe(command: string, segments: readonly LexSegment[]): boolean {
  if (/[`]|\$\(|<\(|>\(/u.test(command)) return false;
  let others = 0;
  for (const segment of segments) {
    if (segment.subshell || segment.heredoc || segment.bodySubstitutions.length > 0 || segment.opaque !== null) return false;
    if (segment.words.some((word) => word.substitutions.length > 0)) return false;
    const head = segment.words.find((word) => !ASSIGNMENT.test(word.text));
    const plain =
      head !== undefined &&
      head.exact &&
      LISTING_SAFE_COMPANIONS.includes(head.text) &&
      segment.words.every((word) => !ASSIGNMENT.test(word.text) || word === head) &&
      segment.redirects.every((redirect) => redirect.op === "<");
    if (!plain) others += 1;
    if (others > 1) return false;
  }
  return true;
}

/**
 * The absolute directory a pattern's literal prefix names, or `null` when the
 * text cannot place it: a variable or a `..` in the prefix (a symlinked parent
 * makes `..` a disk question), `~user`, `~+`, `~-`, or a relative prefix on a
 * line that may change directory. Lexical, like everything in this file.
 */
function globListingDir(prefix: readonly string[], disk: GlobDisk): string | null {
  if (prefix.some((segment) => segment.includes("$") || segment.includes(PARAMETER_MARK) || segment === "..")) return null;
  const strip = (path: string): string => path.replace(/\/+$/u, "");
  const rest = (from: number): string[] => prefix.slice(from).filter((segment) => segment.length > 0 && segment !== ".");
  let base: string;
  let parts: string[];
  if (prefix.length > 0 && prefix[0] === "") {
    base = "";
    parts = rest(1);
  } else if (prefix[0] === "~") {
    if (disk.homeOk === false || disk.home === null || !disk.home.startsWith("/")) return null;
    base = strip(disk.home);
    parts = rest(1);
  } else if (prefix[0]?.startsWith("~") === true) {
    return null;
  } else {
    if (disk.relativeOk === false || !disk.cwd.startsWith("/")) return null;
    base = strip(disk.cwd);
    parts = rest(0);
  }
  const dir = [base, ...parts].join("/");
  return dir.length === 0 ? "/" : dir;
}

/**
 * The directories the hook lists before it classifies `command` (GLOB-WRITE,
 * lead ruling L61167): the directory of the first globbed component of every
 * write-target pattern the classifier reads, placed against `cwd` and `home`.
 * Pure; the listing itself is the caller's (`src/cli/glob-listing.ts`).
 */
export function globWriteListingDirs(command: string, cwd: string, home: string | null): string[] {
  const collect = new Set<string>();
  classifyCommand(command, [], { globDisk: { cwd, home, listings: new Map(), collect } });
  return [...collect];
}

/**
 * {@link strictestProtected} for words a command WRITES through, read the way
 * the shell may still read them. Nothing here may be looser than the shell.
 *
 * `echo x > ~/.hermes/auth.json` is `policy.core`, and `echo x >
 * ~/.hermes/[!Z]uth.json` was `files.write.workspace`: bash and zsh write
 * through a glob in a redirect target when it matches one file, and every shell
 * writes through one in a `cp`, `mv`, `tee` or `ln` operand, so the second
 * command overwrote the same organ with nothing gating it. Each word is judged
 * as written and in every reading of {@link writeWordReadings} (the default or
 * alternative text of a `${X:-…}` it carries, which the shell substitutes and
 * then globs), and each reading the shell may still glob (`inexact(word)`, the
 * lexer's verdict, and a glob construct in the reading) by every guarded path
 * its pattern could match ({@link globGuardClass}). The strictest class
 * answers; the path bound is the word as written.
 *
 * `skipProse` keeps its meaning (a positional with whitespace in it that names
 * a protected head is prose); a prose word is offered no other reading.
 *
 * `text` is the text answer, `strictestProtected(words, protectedPaths,
 * skipProse)`: a caller that already made that scan of the same words (the
 * credential tier's {@link credentialSideScan}) hands it in, so the segment's
 * protected scan is made once.
 */
function strictestProtectedWrite(
  words: readonly string[],
  protectedPaths: readonly ProtectedPathEntry[],
  inexact: (word: string) => boolean,
  skipProse = false,
  glob: GlobReading = defaultGlobReading(),
  text: ProtectedHit | null = strictestProtected(words, protectedPaths, skipProse),
  literals: readonly (WordFacts | undefined)[] = [],
): ProtectedHit | null {
  // The text answer (`text`) is kept, for the record of whether a reading raised it.
  let best = text;
  if (glob.off || mainRulesOnly) return best;
  // Every class a reading named, with the word that named it (#682's reader,
  // review-b N1 and codex's M1 at bcb1be08): a reading that names a class
  // below the answer's rank still has it judged, beside the answer (folded).
  const named: { surface: string; path: string }[] = [];
  const offerEach = (surfaces: readonly string[], word: string): void => {
    for (const surface of surfaces) offer(surface, word);
  };
  const offer = (surface: string | null, word: string): void => {
    if (surface !== null && !named.some((hit) => hit.surface === surface)) named.push({ surface, path: word });
    if (surface !== null && (best === null || protectedRank(surface) < protectedRank(best.surface))) {
      // Every class the words took so far rides beside the raise (#690: every
      // protected class a command writes is judged): main's text answer and
      // its others, and the answer this one replaces and its others
      // (automated security review of 79150dc4, b).
      const before = best;
      best = {
        surface,
        path: word,
        others: foldedOnly(() =>
          distinctOthers(surface, [...(text === null ? [] : [text, ...text.others]), ...(before === null ? [] : [before, ...before.others])]),
        ),
      };
    }
  };
  // The spliced reading's strictest class, and every other class it reached
  // beside it (the plain spelling's among them).
  const offerSpliced = (found: { surface: string | null; also: readonly string[] }, word: string): void => {
    offer(found.surface, word);
    if (best === null || found.also.length === 0) return;
    const current: ProtectedHit = best;
    const others = foldedOnly(() => distinctOthers(current.surface, [...current.others, ...found.also.map((surface) => ({ surface, path: word }))]));
    if (others.length !== current.others.length) {
      best = { ...current, others };
      markGlobWriteFired();
      if (glob.tracker !== undefined) glob.tracker.raised = true;
    }
  };
  // The matcher steps each word already judged here took. The same word again
  // (`rsync -aR s0/*/./a* … s45/*/./a* d/` lands every source as `d/a*`, and
  // 46 sources made 46 walks of one pattern) offers exactly what it offered
  // the first time, none of it stricter than `best` now, so it is not walked
  // again. It still pays the steps it took, so the shared budget runs out
  // where it ran out before: a walk that would have exhausted it answers
  // `log.mutate`, as that walk did.
  const spent = new Map<string, number>();
  for (const [index, word] of words.entries()) {
    // Review-b M1: once the line's matcher budget is spent, every later word
    // answers the unknown classes ({@link globGuardUnknown}), which an earlier
    // word offered already, so stop there. (Before, the walk stopped at the
    // first `log.mutate`, and the classes of the words after it were not
    // judged.)
    if (glob.budget.left < 0 && named.some((hit) => hit.surface === "log.mutate")) break;
    // The word's own literal `$` (a lexed word's, where the caller has it); a
    // reading made from it carries none.
    const facts = literals[index];
    const literalAt = facts?.literalAt;
    if (!inexact(word)) {
      // A substitution leaves its word `exact` to the lexer, and its output is
      // an unread part all the same (`APPROVAL$(true).md`).
      if (word.includes(SUBSTITUTION_SENTINEL) && !(skipProse && /\s/u.test(word))) offerSpliced(splicedGuardClass(word, protectedPaths, glob.budget, glob.options, globLive(glob, word), literalAt, glob.homesAssigned), word);
      continue;
    }
    if (skipProse && /\s/u.test(word)) continue;
    // The same text with other literal `$` is another word here.
    const spentKey = literalAt === undefined ? word : `${literalAt.join(",")}\u0000${word}`;
    const steps = spent.get(spentKey);
    if (steps !== undefined) {
      glob.budget.left -= steps;
      if (steps > 0 && glob.budget.left < 0) offerEach(globGuardUnknown(protectedPaths), word);
      continue;
    }
    const budgetBefore = glob.budget.left;
    // A special parameter's name is not a glob, where the word's every `$` is real.
    const subject = glob.names?.(word) === true ? maskSpecialParameters(word) : word;
    const { readings, overflow } = writeWordReadings(subject);
    if (overflow) offerEach(globGuardUnknown(protectedPaths), word);
    for (const reading of readings) {
      if (reading !== subject) offer(protectedPathClass(reading, protectedPaths), word);
      // ONE matcher budget for the whole command line (review-b M1), shared
      // through the classifier context by every segment, word and reading.
      if (globLive(glob, word) && hasGlobConstruct(reading)) offerEach(globGuardClasses(reading, protectedPaths, glob.budget, glob.options, glob.disk), word);
      // An unread part spliced into literal text (lead ruling CLAIMS L62568):
      // `APPROVAL$E.md` is the policy file when E is empty, inside double
      // quotes too (the value is spliced in, only not globbed).
      offerSpliced(splicedGuardClass(reading, protectedPaths, glob.budget, glob.options, globLive(glob, word), reading === word ? literalAt : undefined, glob.homesAssigned), word);
    }
    spent.set(spentKey, budgetBefore - glob.budget.left);
  }
  // Each class a reading named that the answer and its others lack rides
  // beside it, as #690 reports every class a command writes (folded only).
  let widened = false;
  if (best !== null) {
    const answer: ProtectedHit = best;
    const beside = foldedOnly(() => distinctOthers(answer.surface, [...answer.others, ...named]));
    if (beside.length > answer.others.length) {
      best = { ...answer, others: beside };
      widened = true;
    }
  }
  if (best !== text || widened) markGlobWriteFired();
  if ((best !== text || widened) && glob.tracker !== undefined) glob.tracker.raised = true;
  return best;
}

/**
 * How the write-target pattern reading runs for one segment (GLOB-WRITE):
 * `options` true when the line may set shell options (dot matching, and the
 * zsh/bash forms that need an option: extendedglob's `#`, `^`, `~`, braceccl),
 * the caller's listings, the line's shared step budget, `off` for the plain
 * (text-only) pass, and the tracker that records a raise.
 */
interface GlobReading {
  /**
   * May the shell still glob this word? `false` when every glob character in
   * it was quoted or escaped (the lexer's `splits`, `expands` and, where the
   * line may set options, `zshGlob`).
   */
  live?: (word: string) => boolean;
  /** Is every `$` in this word a real expansion ({@link specialParametersOnly})? */
  names?: (word: string) => boolean;
  options: boolean;
  disk?: GlobDisk;
  budget: { left: number };
  off: boolean;
  tracker?: { raised: boolean; parent?: boolean };
  /**
   * The home variables ({@link HOME_VARIABLES}) the line assigns itself
   * (`HERMES_HOME=.claude; echo x > $HERMES_HOME/settings.json`): a word that
   * opens with one is read as the home AND as an unread part, the way `$D`
   * is read ({@link assignedHomeAsPart}; #709's owed row, S1).
   */
  homesAssigned?: ReadonlySet<string>;
}
/**
 * `(text) => words.some((word) => word.includes(text))`, the segment's
 * `inexact` and `glob.live` questions, answered once per text (review
 * A686-FOLD2, M2): the copy readers ask them of every source and destination,
 * so a scan of the segment's words per call made a line of many globbed
 * sources quadratic. A text that IS one of the words is contained in it, so
 * the set answers it at once. Any other text is looked for once, and
 * remembered, in the words joined by NUL: a text with no NUL in it lies in
 * that string exactly when it lies in one word, since an occurrence holds no
 * NUL and so crosses no join; a text with a NUL keeps the scan. The answer is
 * the scan's for every text (an empty text is in any word, and in none of no
 * words).
 */
export function containedInAny(words: readonly string[]): (text: string) => boolean {
  const whole = new Set(words);
  const seen = new Map<string, boolean>();
  let joined: string | null = null;
  return (text: string): boolean => {
    let hit = seen.get(text);
    if (hit === undefined) {
      if (whole.has(text)) hit = true;
      else if (words.length === 0) hit = false;
      else if (text.includes("\0")) hit = words.some((word) => word.includes(text));
      else {
        joined ??= words.join("\0");
        hit = joined.includes(text);
      }
      seen.set(text, hit);
    }
    return hit;
  };
}

/**
 * Could the shell expand this write target to a path through `.git` with
 * dotglob or globdots set where the line cannot show it (lead ruling, CLAIMS
 * L61492 and L61497)? {@link mayNameGitDirectory} keeps the rule that a
 * leading `*` or `?` never matches a leading dot, so only such segments are
 * read here, each against `.git`. With the caller's listing of the directory
 * before the segment, only a `.git` that is there counts (`rm -f *` in a
 * checkout's root, not in `dist/`); with none, the pattern decides. The plain
 * (text-only) pass reads no pattern; a hit is a raise (review-b S1).
 */
function dotGlobNamesGit(word: string, inexact: (word: string) => boolean, glob: GlobReading): boolean {
  if (mainRulesOnly) return false;
  const named = dotGlobNamesGitRule(word, inexact, glob);
  if (named) markGlobWriteFired();
  return named;
}

function dotGlobNamesGitRule(word: string, inexact: (word: string) => boolean, glob: GlobReading): boolean {
  if (glob.off || !inexact(word) || !globLive(glob, word)) return false;
  const hit = ((): boolean => {
    const alternatives = word.includes("{") ? expandBraces(word) : [word];
    if (alternatives === null) return true;
    for (const each of alternatives) {
      const segments = each.split("/");
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index] as string;
        if (!/^[*?]/u.test(segment)) continue;
        const match = globTokensMatch(globSegmentTokens(segment, glob.options), ".git", false, glob.budget);
        if (match === false) continue;
        if (match === null) return true;
        const prefix = segments.slice(0, index);
        const disk = glob.disk;
        if (disk !== undefined && disk.listingsOk !== false && !prefix.some((part) => hasGlobConstruct(part))) {
          const dir = globListingDir(prefix, disk);
          if (dir !== null) {
            disk.collect?.add(dir);
            const listing = diskListing(disk, dir, true);
            if (listing !== undefined) {
              // One fold for every guarded name (review-b A686-FOLD3 N2): the swap to
              // the shared helper reaches this comparison too.
              if (listing.some((name) => sameGuardedName(name, ".git"))) return true;
              continue;
            }
          }
        }
        return true;
      }
    }
    return false;
  })();
  if (hit && glob.tracker !== undefined) glob.tracker.raised = true;
  return hit;
}

/**
 * Could an unread part of this write target join its literal text into a
 * `.git` segment (lead ruling CLAIMS L62568)? `.gi${x}t/config` is `.git/config`
 * when x is empty. Each unread part is read as a substitution's output, any
 * text a `/` included, by the reader that already joins literal text and
 * outputs into `.git` ({@link wordJoinsGitAcrossSubstitution}): a `.git`
 * window must hold at least one literal character, so `$D/config` and
 * `out/$F` do not count. The plain (text-only) pass reads none; a hit is a
 * raise.
 */
function splicedNamesGit(word: string, inexact: (word: string) => boolean, glob: GlobReading): boolean {
  // Off in the seam's main rules. With dollar quotes kept, a kept quote's `$`
  // is text ({@link unreadParts}), not the parameter `$env` of `$'env'`.
  if (mainRulesOnly || glob.off || !inexact(word)) return false;
  const read = unreadParts(word);
  if (read === null) return false;
  // Quoted glob characters are text, as in {@link splicedGuardClass}.
  const text = globLive(glob, word) ? read.asOutputs : read.asOutputs.replace(/[*?[\]{}()#^<>|]|(?<=.)~/gu, SPLICED_INERT);
  const named = read.parts > SPLICED_PARTS_CAP || wordJoinsGitAcrossSubstitution(text);
  if (named) {
    markGlobWriteFired();
    if (glob.tracker !== undefined) glob.tracker.raised = true;
  }
  return named;
}

/** Unknown liveness is live: fail closed. */
function globLive(glob: GlobReading, word: string): boolean {
  return glob.live === undefined || glob.live(word);
}
function defaultGlobReading(): GlobReading {
  return { options: false, budget: { left: GLOB_GUARD_STEP_CAP }, off: false };
}

/**
 * The words a command WRITES through, for {@link strictestProtectedWrite}
 * (GLOB-WRITE). FAIL CLOSED: every operand of a command that is not a read is
 * a possible write target, unless a row says which operand it writes:
 *
 * - `cp`, `ln`, `install`: the destination, the last operand (`-t DIR` is
 *   judged with the download outputs). A glob in a SOURCE operand is a read
 *   (`cp ./*.md docs/` copies the policy file out, it does not write it), and a
 *   read through a glob is the read jail's question.
 *
 * Only WHOLE words. The shell globs a word as a whole, so the value inside an
 * option word (`--out=APPROVAL.m?`, `-oAPPROVAL.m?`, `of=APPROVAL.m?`) is
 * never a pattern on the path the program writes: the program receives it as
 * written. A read-class command's own outputs (`sort -o`, `uniq in out`,
 * sed's `w`) are {@link readWriteTargets}, judged where the read is answered.
 */
function globWriteOperands(basename: string, positionals: readonly string[]): string[] {
  if (basename === "cp" || basename === "ln" || basename === "install") {
    const last = positionals[positionals.length - 1];
    return last === undefined ? [] : [last];
  }
  return [...positionals];
}

/**
 * Are `a` and `b` one guarded name? The GLOB-WRITE code compares names
 * through the shared fold ({@link foldNameExact}, `name-fold.ts`; lead ruling
 * 04:11Z: one fold): folded in the folded reading, and EXACTLY in the
 * as-spelled one, as main compares a name there (main had no GLOB-WRITE rule,
 * so as spelled `.gItHuB` is not `.github`). A case variant then keeps the
 * class main gives that spelling beside the folded protected one, and the
 * strictest decision across the readings answers (review-b A686-FOLD5 M1).
 */
function sameGuardedName(a: string, b: string): boolean {
  return foldNameExact(a) === foldNameExact(b);
}

/**
 * Harness directories whose files are organs only when named (`.claude/settings*`,
 * `.cursor/hooks.json`, ...): a write that may land ANY name inside one is an
 * organ write (review of b402adec, M2). `.github` for its workflows. The
 * approval home, the Hermes home, `.codex` and `.git` are guarded bare already.
 */
const ORGAN_DIRECTORIES: Readonly<Record<string, string>> = {
  ".claude": "policy.core",
  ".cursor": "policy.core",
  ".grok": "policy.core",
  ".muse": "policy.core",
  ".github": "policy.edit",
};

/**
 * The class of a destination directory that a copy, move, link, sync or
 * extraction may fill with any name (review of b402adec M2; lead ruling on
 * the #686 split, CLAIMS L61320): the destination IS a guarded directory, or
 * a path under one, decided by its name alone and with no listing. Normalised
 * lexically first (`.claude/x/..`, `./.claude/.` and `.claude//` are
 * `.claude`); each component, case folded, that is an
 * {@link ORGAN_DIRECTORIES} name (or, in a word the shell may still
 * glob, could match one, dot-names always: dotglob and globdots may be set
 * where the line cannot show it) takes that class.
 */
function organDestination(dest: string, inexact: (word: string) => boolean, glob: GlobReading): { surface: string; path: string } | null {
  if (mainRulesOnly) return null;
  const hit = organDestinationRule(dest, inexact, glob);
  if (hit !== null) markGlobWriteFired();
  return hit;
}

function organDestinationRule(dest: string, inexact: (word: string) => boolean, glob: GlobReading): { surface: string; path: string } | null {
  const { parts } = lexicalParts(dest);
  // `.git` is #683's git-dir rule's, which keeps its own rule id: a landing's
  // `.git` component is spelled in its source word, which that rule reads.
  const guarded = Object.entries(ORGAN_DIRECTORIES);
  let best: string | null = null;
  // The answer by names alone, for the record of whether a pattern raised it.
  let named: string | null = null;
  // Asked once for the whole word, not per component (review A686-FOLD2, M1:
  // per component it was quadratic in the destination's length).
  const liveDest = inexact(dest) && globLive(glob, dest);
  for (const part of parts) {
    if (part === "..") continue;
    const pattern =
      // Every organ directory is a dot-name, which a pattern may reach under
      // dotglob or globdots set where the line cannot show it (lead ruling,
      // CLAIMS L61492 and L61497): any globbed component is read against them.
      // The plain pass keeps the reading from before that ruling (an explicit
      // leading `.` or group, or a line that may set options), so what it
      // carries beside a raised class is what it carried before.
      liveDest && hasGlobConstruct(part) && (!glob.off || glob.options || part.startsWith(".") || /^[(]/u.test(part))
        ? globSegmentTokens(part, glob.options)
        : null;
    for (const [name, cls] of guarded) {
      const spelled = sameGuardedName(part, name);
      if (spelled && (named === null || protectedRank(cls) < protectedRank(named))) named = cls;
      const hit = spelled || (pattern !== null && globTokensMatch(pattern, name, false, glob.budget) !== false);
      if (hit && (best === null || protectedRank(cls) < protectedRank(best))) best = cls;
    }
  }
  // A pattern reading never takes a class away (review-b S1): where one
  // raised the answer, the plain pass is classified too and rides beside it.
  if (best !== named && glob.tracker !== undefined) glob.tracker.raised = true;
  return best === null ? null : { surface: best, path: dest };
}

/**
 * A PARENT of an organ directory (lead ruling, CLAIMS L61587: "a recursive
 * delete, move, rename or chmod whose target IS a guarded organ directory (or
 * a parent of one, up to the workspace root: rm -rf . counts) takes that
 * directory's strictest class"). The operands it reads: a recursive `rm`'s, a
 * `mv`'s sources, a recursive `chmod`'s files. `chown`, `chgrp`, `rename`,
 * `find -delete` and `git clean` are not read here (refused, or a follow-up).
 */
function organParentOperands(
  basename: string,
  args: readonly string[],
  positionals: readonly string[],
  plan: CopyPlan | null,
  assignments: readonly LexWord[] = [],
  protectedPaths: readonly ProtectedPathEntry[] = [],
  argWords: readonly LexWord[] = [],
): string[] {
  const recursive = (...letters: string[]): boolean => hasFlag(args, ["--recursive"]) || hasShortFlag(args, letters);
  if (basename === "rm") return recursive("r", "R") ? [...positionals] : [];
  // `mv .`, `mv ./` and `mv sub/..` are refused by rename(2) (EINVAL in
  // bash, zsh and dash on macOS): a source whose last component is `.` or
  // `..` moves nothing, so only a parent spelled by name is read.
  if (basename === "mv") {
    return (plan?.sources ?? []).filter((source) => {
      const last = source.split("/").filter((part) => part.length > 0).pop();
      return last !== "." && last !== "..";
    });
  }
  if (basename === "chmod") return chmodFiles(args);
  // Security reviews of e9956c84 and 8fe15089: tools that delete what they
  // read, or every match they find. chown and chgrp have no rule and are
  // refused before this; were they classified, their files are every word
  // after the owner or group.
  if (basename === "chown" || basename === "chgrp") return positionals.slice(1);
  // find: any -exec, -execdir or -ok, and a `-delete` no test narrows (lead
  // ruling L62435, S7: `find . -name '*.tmp' -delete` is not a delete of
  // everything below, and keeps main's class; `find . -delete` and
  // `find . -type f -delete` are).
  if (basename === "find") {
    const runs = args.some((arg) => ["-exec", "-execdir", "-ok", "-okdir"].includes(arg));
    return runs || (args.includes("-delete") && !findDeleteNarrowed(args, protectedPaths, argWords)) ? findStartPaths(args) : [];
  }
  if (basename === "git") return gitRemovedPaths(args);
  // tar `--remove-files` (any unique prefix, `--rem` on), or an option from
  // the environment (`TAR_OPTIONS=` before it): every operand.
  if (basename === "tar") {
    const removes = args.some((arg) => /^--rem(?:o(?:v(?:e(?:-(?:f(?:i(?:l(?:es?)?)?)?)?)?)?)?)?$/u.test(arg.split("=")[0] as string));
    const fromEnvironment = assignments.some((word) => word.text.startsWith("TAR_OPTIONS="));
    return removes || fromEnvironment ? [...positionals, ...(plan?.anyName ?? [])] : [];
  }
  // rsync removing what it sent: its sources.
  if (basename === "rsync") {
    // `--remove-source-files`, the older `--remove-sent-files`, or any prefix
    // (openrsync on this Mac takes `--remov` and both spellings): fail closed.
    const removes = args.some((arg) => arg.startsWith("--remov"));
    // Lead ruling L62435 (S5): `--delete` and its spellings (`--del`,
    // `--delete-before`, `-during`, `-delay`, `-after`, `-excluded`, and any
    // other `--del…`) remove what is below the destination that the sources
    // lack: the destination is read by the parents rule. A remote one
    // (`host:path`) is not on this disk.
    const dests = rsyncDeletes(args) ? (plan === null || plan.dests.length === 0 ? positionals.slice(-1) : plan.dests).flatMap(rsyncLocalDest) : [];
    return [...(removes ? [...(plan?.sources ?? positionals)] : []), ...dests];
  }
  // zip `-m` / `--move`: deletes what it archives.
  if (basename === "zip") return hasShortFlag(args, ["m"]) || hasFlag(args, ["--move"]) ? positionals.slice(1) : [];
  return [];
}

/**
 * Does an rsync line delete under its destination (lead ruling L62435, S5;
 * automated security review of the fold, 7)? Fail closed: any long option
 * that is `--del…` or a prefix of `--delete` (rsync takes a unique prefix),
 * any `--remote-option` spelling or short `-M` (in any group, attached or
 * not: its value is an option the receiving side runs, which for a local
 * destination is this machine), and any `--read-batch`, `--write-batch` or
 * `--only-write-batch` spelling (a recorded transfer, deletes included).
 * Every word is read, after a `--` too (security review of the fold, 11: a
 * `--` may be an option's value); a positional spelled like one is stricter.
 */
function rsyncDeletes(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg.startsWith("--")) {
      const name = arg.split("=")[0] as string;
      if (name.length > 2 && (name.startsWith("--del") || "--delete".startsWith(name))) return true;
      if (name.length >= "--remot".length && "--remote-option".startsWith(name)) return true;
      if (["--read-batch", "--write-batch", "--only-write-batch"].some((option) => name.length >= 5 && option.startsWith(name))) return true;
      continue;
    }
    if (/^-[^-]/u.test(arg) && arg.slice(1).includes("M")) return true;
  }
  return false;
}

/**
 * The path an rsync destination names, for the parents rule (automated
 * security review of the fold, 8, 12 and 13). A path with no `:` before its
 * first `/` is local as written (`./a:b`, `/tmp/x:y`). Otherwise, WHATEVER
 * the host (no name is parsed or resolved: the host may be this machine by a
 * spelling no list can hold), the path part is placed as rsync's receiving
 * side reads it: an absolute or `~` path as written, a relative one or none
 * under the home (`host:`, `host:.` and `host:..` are parents;
 * `host:deploy/out/` and `host:/var/www/site/` are not). A daemon form
 * (`host::module/path`, `rsync://host/...`) names a module whose directory
 * the text cannot know, and a `~` that is not exactly `~` or `~/...`
 * (`host:~user`, `host:~+`) another directory: both unplaceable, strict
 * (security review of the fold, 16 and 17).
 */
function rsyncLocalDest(dest: string): string[] {
  const strict = "$(rsync-destination)";
  if (/^rsync:\/\//iu.test(dest)) return [strict];
  // A bracketed host (`[::1]:`, `u@[fe80::1]:`) holds colons of its own.
  const open = dest.indexOf("[");
  const close = dest.indexOf("]");
  const first = dest.indexOf(":");
  const colon = open !== -1 && open < first && close > open ? dest.indexOf(":", close) : first;
  const slash = dest.indexOf("/");
  if (colon === -1 || (slash !== -1 && slash < colon)) return [dest];
  const path = dest.slice(colon + 1);
  if (path.startsWith(":")) return [strict];
  if (path.startsWith("~") && path !== "~" && !path.startsWith("~/")) return [strict];
  if (path.startsWith("/") || path === "~" || path.startsWith("~/")) return [path];
  return [path.length === 0 ? "~" : `~/${path}`];
}

/**
 * What a `git rm` or `git clean` removes from the disk, fail closed (security
 * review of d3ecdd5e, 3). The subcommand is found past git's global options
 * (main refuses a valued one such as `-C`, `-c` or `--git-dir`, and one its
 * table does not know, so a line that reaches here has flags only). `git rm`
 * without `--cached` removes its pathspecs, `-r` or not (a symlink or a
 * submodule needs none); git expands a pathspec itself, so one with a glob
 * character or pathspec magic (`.cl*`, `:(glob).claude/**`) is `.`. With
 * `--cached` only the index changes: main's class. `git clean` removes
 * untracked files under its paths, `.` with none.
 */
export function gitRemovedPaths(args: readonly string[]): string[] {
  let at = 0;
  for (; at < args.length; at += 1) {
    const arg = args[at] as string;
    // Main refuses a global option that takes a value or that its table does
    // not know (gitGlobalRefusal), so a word here is a flag it knows.
    if (!arg.startsWith("-")) break;
  }
  const sub = args[at];
  if (sub !== "rm" && sub !== "clean") return [];
  // Each subcommand's options as `git <sub> -h` lists them on this Mac, spelled
  // in full (an abbreviation or an option not listed: `.`, fail closed). An
  // option is an option only before `--`; after it every word is a pathspec
  // (`git rm -r -- .claude --cached` removes `.claude` and a file `--cached`).
  const table =
    sub === "rm"
      ? { flags: "nqfr", valued: "", long: ["dry-run", "quiet", "cached", "force", "ignore-unmatch", "sparse", "pathspec-file-nul"], longValued: [] as string[] }
      : { flags: "dfinqxX", valued: "e", long: ["dry-run", "quiet", "force", "interactive"], longValued: ["exclude"] };
  const operands: string[] = [];
  let ended = false;
  let cached = false;
  let dryRun = false;
  const rest = args.slice(at + 1);
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (!ended && arg === "--") {
      ended = true;
      continue;
    }
    if (!ended && arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const full = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const negated = full.startsWith("no-") && (table.long.includes(full.slice(3)) || table.longValued.includes(full.slice(3)));
      const name = negated ? full.slice(3) : full;
      // Pathspecs read from a file: unknown, so `.`.
      if (sub === "rm" && name === "pathspec-from-file") {
        operands.push(".");
        if (eq === -1) index += 1;
        continue;
      }
      if (table.long.includes(name) && eq === -1) {
        if (name === "cached") cached = !negated;
        if (name === "dry-run") dryRun = !negated;
        continue;
      }
      if (table.longValued.includes(name) && !negated) {
        if (eq === -1) {
          if (index + 1 >= rest.length) return ["."];
          index += 1;
        }
        continue;
      }
      return ["."];
    }
    if (!ended && arg.startsWith("-") && arg.length > 1) {
      for (let letter = 1; letter < arg.length; letter += 1) {
        const char = arg[letter] as string;
        if (table.flags.includes(char)) {
          if (char === "n") dryRun = true;
          continue;
        }
        if (table.valued.includes(char)) {
          // `-e PAT` / `-ePAT`: an exclude pattern, never a path.
          if (letter === arg.length - 1) {
            if (index + 1 >= rest.length) return ["."];
            index += 1;
          }
          break;
        }
        return ["."];
      }
      continue;
    }
    operands.push(/[*?[]/u.test(arg) || arg.startsWith(":") ? "." : arg);
  }
  // A dry run removes nothing, and `--cached` only the index entries: main's class.
  if (dryRun) return [];
  if (sub === "rm") return cached ? [] : operands;
  return operands.length > 0 ? operands : ["."];
}

/**
 * find's start paths, fail closed (security review of d3ecdd5e, 1). Leading
 * options: BSD's `-E -X -d -s -x` and `-H -L -P` are skipped, `-f PATH` is a
 * start path, GNU's `-D OPTS` takes a value and `-O<n>` none. Then the words
 * before the expression. No start path means `.` to GNU find (this Mac's
 * /usr/bin/find, BSD, refuses it, as it refuses `-D` and `-O`: checked in a
 * fixture), so it is `.`; a leading option this list does not know may change
 * what is a path: `.`, the strict answer.
 */
function findStartPaths(args: readonly string[]): string[] {
  const paths: string[] = [];
  let at = 0;
  for (; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      at += 1;
      break;
    }
    if (!arg.startsWith("-") || arg.length < 2) break;
    if (/^-[EXdsxHLP]+$/u.test(arg)) continue;
    if (arg === "-f" || arg === "-D") {
      const value = args[at + 1];
      if (value === undefined) return ["."];
      if (arg === "-f") paths.push(value);
      at += 1;
      continue;
    }
    if (/^-O\d*$/u.test(arg)) continue;
    // An expression primary (`-delete`, `-name`): the paths are over.
    if (FIND_PRIMARY.test(arg)) break;
    return ["."];
  }
  for (; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg.startsWith("-") || arg === "(" || arg === "!") break;
    paths.push(arg);
  }
  return paths.length === 0 ? ["."] : paths;
}

/** A find expression word: a primary or an operator, never a leading option. */
const FIND_PRIMARY = /^-(?:[a-z]{2,}|a|o)$/u;

/** find primaries that take one value, read by {@link findDeleteNarrowed}. */
const FIND_VALUED = new Set(["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-type", "-maxdepth", "-mindepth", "-newer", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-size", "-user", "-group", "-perm", "-regextype"]);
/** find words that take no value and widen nothing. */
const FIND_BARE = new Set(["-depth", "-d", "-xdev", "-mount", "-x", "-print", "-print0", "-ls", "-a", "-and", "-follow", "-empty"]);

/**
 * Does a name test narrow what `find … -delete` removes away from every
 * guarded name (lead ruling L62435, S7; automated security review of the
 * fold, 1 and 2)? Only a plain AND of known primaries (no `!`, `-not`, `-o`,
 * `-or`, `,` or parenthesis anywhere, no primary outside the list), where
 * every `-delete` comes after a `-name` or `-iname` whose pattern can match
 * no guarded name ({@link findNameMissesGuarded}): `find . -name '*.tmp'
 * -delete`. `-path`, `-regex`, `-type`, `-empty` and the rest narrow nothing
 * here; `find . -delete -name x` deletes everything before the test. Anything
 * else: not narrowed, so the start paths are read by the parents rule.
 */
function findDeleteNarrowed(args: readonly string[], protectedPaths: readonly ProtectedPathEntry[], argWords: readonly LexWord[] = []): boolean {
  return findNarrowPatterns(args, protectedPaths, argWords) !== null;
}

/** A find name test that narrows (`-name` or `-iname`), as find receives it. */
interface FindNamePattern {
  pattern: string;
  caseless: boolean;
}

/**
 * {@link findDeleteNarrowed}'s reading: the name tests that narrow, every one
 * of which a file must match to be deleted, or `null` when the line is not
 * narrowed by its text. Lead ruling L62511 (S-C): the text is not the whole
 * proof; the parents rule then reads what the guarded folders below the
 * start path hold ({@link organParentClass}).
 */
function findNarrowPatterns(
  args: readonly string[],
  protectedPaths: readonly ProtectedPathEntry[],
  argWords: readonly LexWord[] = [],
): FindNamePattern[] | null {
  const start = args.findIndex((arg) => FIND_PRIMARY.test(arg) || arg === "!" || arg === "(");
  if (start === -1) return null;
  let narrowed = false;
  let deletes = false;
  const patterns: FindNamePattern[] = [];
  for (let at = start; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (FIND_VALUED.has(arg)) {
      const value = args[at + 1];
      if (value === undefined) return null;
      // The pattern as find receives it: after the shell's quotes, and only
      // where the shell passes exactly that text (security review of the
      // fold, 6 and 10: the gate the exact-word readers use; an unquoted
      // glob, `#`, `^` or `~`, a variable or a substitution narrows nothing).
      // Shell options (dotglob, extglob, zsh's) change only unquoted words,
      // which this gate already refuses; find reads its pattern by fnmatch.
      const word = argWords.length === args.length ? argWords[at + 1] : undefined;
      const asWritten =
        word !== undefined && word.text === value && word.exact && word.zshGlob === false && !word.expands && !word.splits && word.substitutions.length === 0;
      if ((arg === "-name" || arg === "-iname") && asWritten && findNameMissesGuarded(value, arg === "-iname", protectedPaths)) {
        narrowed = true;
        patterns.push({ pattern: value, caseless: arg === "-iname" });
      }
      at += 1;
      continue;
    }
    if (arg === "-delete") {
      if (!narrowed) return null;
      deletes = true;
    } else if (!FIND_BARE.has(arg)) return null;
  }
  return deletes ? patterns : null;
}

/**
 * Extensions a guarded folder ordinarily holds (lead ruling L62511, S-C):
 * where no listing shows what the folders hold (every caller but the hook),
 * a `find … -name '*.<ext>' -delete` with one of these is not narrowed.
 */
const FIND_GUARDED_EXTENSIONS: ReadonlySet<string> = new Set([
  "js", "mjs", "cjs", "ts", "py", "sh", "bash", "zsh", "json", "jsonc", "yml", "yaml", "toml", "md", "mdc", "txt", "lock", "env", "ini", "cfg", "conf", "xml",
]);

/** git's own extensions, added to {@link FIND_GUARDED_EXTENSIONS} for a `.git` folder (lead ruling L62511, S-C). */
const FIND_GIT_EXTENSIONS: ReadonlySet<string> = new Set(["pack", "idx", "rev", "bitmap", "keep", "mtimes", "promisor", "lock", "sample", "graph", "orig"]);

/**
 * The names git's object store holds, by shape (lead ruling L62511, S-C): the
 * hook does not walk `.git/objects`, so a find name reaches it where it may
 * match one of these. `H` is one lower-case hex digit, `A` one letter or
 * digit (git's temporary names, mkstemp's `XXXXXX`), every other character
 * itself.
 */
const GIT_OBJECT_SHAPES: readonly string[] = (() => {
  const hex = (count: number): string => "H".repeat(count);
  const packs = ["pack", "idx", "rev", "bitmap", "keep", "mtimes", "promisor"];
  return [
    hex(2),
    hex(38),
    hex(62),
    ...[40, 64].flatMap((count) => packs.map((ext) => `pack-${hex(count)}.${ext}`)),
    ...[40, 64].flatMap((count) => ["bitmap", "rev"].map((ext) => `multi-pack-index-${hex(count)}.${ext}`)),
    ...[40, 64].map((count) => `graph-${hex(count)}.graph`),
    `tmp_obj_${"A".repeat(6)}`,
    `tmp_objdir-incoming-${"A".repeat(6)}`,
    `tmp_pack_${"A".repeat(6)}`,
    `tmp_idx_${"A".repeat(6)}`,
    "multi-pack-index",
    "commit-graph",
    "commit-graphs",
    "commit-graph-chain",
    "info",
    "pack",
    "packs",
    "alternates",
    "http-alternates",
  ];
})();

/**
 * May a find name pattern (literals, `*`, `?`: brackets and backslashes never
 * narrow) match a name of this shape ({@link GIT_OBJECT_SHAPES})? A literal
 * matches `H` where it is a hex digit (any case under `-iname`), `A` where it
 * is a letter or digit, and any other shape character where it is that
 * character.
 */
function findPatternMatchesShape(pattern: string, caseless: boolean, shape: string): boolean {
  const lower = (char: string): string => (caseless ? char.toLowerCase() : char);
  const fits = (char: string, at: string): boolean =>
    at === "A" ? /^[A-Za-z0-9]$/u.test(char) : at === "H" ? /^[0-9a-f]$/u.test(lower(char)) : lower(char) === lower(at);
  // memo[i][j]: pattern from i matches shape from j.
  const memo = new Map<number, boolean>();
  const match = (i: number, j: number): boolean => {
    const key = i * (shape.length + 1) + j;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let result: boolean;
    if (i === pattern.length) result = j === shape.length;
    else if (pattern[i] === "*") result = match(i + 1, j) || (j < shape.length && match(i, j + 1));
    else if (j === shape.length) result = false;
    else if (pattern[i] === "?") result = match(i + 1, j + 1);
    else result = fits(pattern[i] as string, shape[j] as string) && match(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return match(0, 0);
}

/** Do all of find's name tests reach a name of git's object store ({@link GIT_OBJECT_SHAPES})? */
function findPatternsReachGitObjects(patterns: readonly FindNamePattern[]): boolean {
  return GIT_OBJECT_SHAPES.some((shape) => patterns.every(({ pattern, caseless }) => findPatternMatchesShape(pattern, caseless, shape)));
}

/**
 * Operating-system junk names (lead ruling L62546): a `find … -name` of one
 * is read as the ruled `*.<ext>` form is, wherever no listing (or a cut walk)
 * shows what a guarded folder holds. Spelled exactly (`-iname`: in any case);
 * `._*` (AppleDouble) only as that literal pattern.
 */
const FIND_JUNK_NAMES: readonly string[] = [".DS_Store", "Thumbs.db", "desktop.ini"];

/** Is this find name test one of {@link FIND_JUNK_NAMES}, or exactly `._*`? */
function findJunkPattern({ pattern, caseless }: FindNamePattern): boolean {
  if (pattern === "._*") return true;
  return FIND_JUNK_NAMES.some((name) => (caseless ? name.toLowerCase() === pattern.toLowerCase() : name === pattern));
}

/**
 * Without a listing (lead ruling L62511, S-C): narrowed only by the ruled form
 * `*.<ext>` with an extension no guarded folder ordinarily holds
 * ({@link FIND_GUARDED_EXTENSIONS}), or by a junk name (L62546,
 * {@link findJunkPattern}); any other plain name, `x.*` or other pattern is
 * not.
 */
function findPatternsNarrowWithoutListing(patterns: readonly FindNamePattern[], git = false): boolean {
  return patterns.some((each) => {
    if (findJunkPattern(each)) return true;
    const { pattern } = each;
    const match = /^\*\.([A-Za-z0-9]+)$/u.exec(pattern);
    const ext = (match?.[1] ?? "").toLowerCase();
    return match !== null && !FIND_GUARDED_EXTENSIONS.has(ext) && !(git && FIND_GIT_EXTENSIONS.has(ext));
  });
}

/**
 * May find's name tests all match `name` (lead ruling L62511, S-C)? Read with
 * the classifier's matcher as {@link findNameMissesGuarded} reads them; a spent
 * budget matches (fail closed).
 */
function findPatternsMatch(patterns: readonly FindNamePattern[], name: string, budget: { left: number }): boolean {
  return patterns.every(({ pattern, caseless }) => {
    const spellings = caseless ? [pattern, pattern.toLowerCase(), pattern.toUpperCase()] : [pattern];
    const names = caseless ? [name, name.toLowerCase(), name.toUpperCase()] : [name];
    return spellings.some((spelling) => {
      const tokens = globSegmentTokens(spelling, true);
      return names.some((each) => globTokensMatch(tokens, each, false, budget) !== false);
    });
  });
}

/**
 * Can the find `-name` pattern match no guarded name (automated security
 * review of the fold, 2, 5 and 6)? Read from the classifier's own registries:
 * every {@link ORGAN_DIRECTORIES} name, every name the guarded-path rules read
 * ({@link GLOB_GUARD_NAMES}, which holds {@link CORE_FILENAMES} and
 * {@link PROTECTED_FILENAMES}: `APPROVAL.md`, `CLAUDE.md`, `auth.json`,
 * `hooks.json`, `.env`, ...), `.git`, the settings files, and every part of
 * each of the policy's protected paths (`.github/workflows/ci.yml` gives
 * `.github`, `workflows` and `ci.yml`), matched with the classifier's own
 * reader and matcher ({@link globSegmentTokens}, {@link globTokensMatch},
 * folded in the folded reading; `-iname` in every case). Every pattern but
 * one of exactly `*.<letters or digits>` (the lead's ruling L62435 puts
 * `find . -name '*.tmp' -delete` back at main's class) is also matched
 * against each {@link GLOB_GUARD_PREFIXES} entry followed by any suffix
 * (`set*`, `.env*`, `*env*`, `*rc`, `*.t?p`). A backslash or a
 * bracket (fnmatch reads them in ways the shared matcher only
 * over-approximates), a match, or a spent budget: not narrowed.
 */
function findNameMissesGuarded(pattern: string, caseless: boolean, protectedPaths: readonly ProtectedPathEntry[]): boolean {
  if (pattern.length === 0 || /[/\\[\]]/u.test(pattern)) return false;
  const names = new Set<string>([...Object.keys(ORGAN_DIRECTORIES), ...GLOB_GUARD_NAMES, ".git", "settings.json", "settings.local.json"]);
  for (const entry of protectedPaths) {
    for (const part of (typeof entry === "string" ? entry : entry.path).split("/")) if (part.length > 0) names.add(part);
  }
  const budget = { left: GLOB_GUARD_STEP_CAP };
  const spellings = caseless ? [pattern, pattern.toLowerCase(), pattern.toUpperCase()] : [pattern];
  const variants = (name: string): string[] => (caseless ? [name, name.toLowerCase(), name.toUpperCase()] : [name]);
  for (const spelling of spellings) {
    const tokens = globSegmentTokens(spelling, true);
    for (const name of names) {
      for (const each of variants(name)) if (globTokensMatch(tokens, each, false, budget) !== false) return false;
    }
    // The one exception (lead ruling L62433/L62435: `find . -name '*.tmp'
    // -delete` keeps main's class): a pattern of exactly `*.<letters or
    // digits>` that matched no guarded name above is not matched against the
    // prefixes, though `*.tmp` could name `<guarded prefix>….tmp` (equal on
    // main). Every other pattern is (security review of the fold, 9).
    if (/^\*\.[A-Za-z0-9]+$/u.test(spelling)) continue;
    for (const prefix of GLOB_GUARD_PREFIXES) {
      for (const each of variants(prefix)) if (globTokensMatch(tokens, each, true, budget) !== false) return false;
    }
  }
  return true;
}

/**
 * chmod's files (security review of the parents rule, 1): its options are
 * `-R`, `-c`, `-f`, `-v`, `-h`, `-H`, `-L`, `-P` and long `--…` ones; the
 * first other word is the mode even when it starts with `-` (`chmod -R -w .`)
 * unless `--reference=` gives it, and every word after is a file. A chmod of a
 * parent counts with or without `-R`: `chmod 000 .` locks every organ
 * directory below it, as `chmod 000 .claude` locks that one.
 */
function chmodFiles(args: readonly string[]): string[] {
  const files: string[] = [];
  let mode = hasFlag(args, ["--reference"]);
  let ended = false;
  for (const arg of args) {
    if (!ended && arg === "--") {
      ended = true;
      continue;
    }
    if (!ended && (arg.startsWith("--") || /^-[RcfvhHLP]+$/u.test(arg))) continue;
    if (!mode) {
      mode = true;
      continue;
    }
    files.push(arg);
  }
  return files;
}

/** The most directories on one parent's chain that are listed before the parent is judged strict. */
const ORGAN_PARENT_CHAIN_CAP = 8;

/**
 * Variables whose value is a working directory, the project or the home:
 * never read as an ordinary variable (automated security review of the fold,
 * 3a: Claude Code's `CLAUDE_PROJECT_DIR`, npm's `INIT_CWD`).
 */
const PARENT_VARIABLES = new Set(["PWD", "OLDPWD", "HOME", "CLAUDE_PROJECT_DIR", "INIT_CWD"]);

/**
 * Is `part` unreadable only through ordinary variables (lead ruling L62435,
 * S6 and S7; security review of the fold, 23)? Exactly one plain reference
 * (`$X`, `${X}`, `$1`, `$@`), or plain references with a literal affix that
 * holds a character other than `.` (`build-$ID`, `$NAME.log`, `v$A.$B`). Not:
 * a part whose affix is only dots (`.$X`, `$X.`, `..$X`), two references
 * with nothing between (`$X$Y`), any `${…}` with an operator (`${X:-..}`,
 * `${PWD%/*}`), a substitution, a backtick, `~user`, `~+`, `~-`, or
 * `$PWD`, `$OLDPWD`, `$HOME`, `$CLAUDE_PROJECT_DIR`, `$INIT_CWD`: those stay
 * read as a parent may be.
 */
function ordinaryVariablePart(part: string, positionalsSet = false, nameref = false): boolean {
  // A nameref on the line may alias any name (security review of the fold, 28).
  if (nameref) return false;
  if (part.includes(SUBSTITUTION_SENTINEL) || part.includes(PARAMETER_MARK) || part.includes("`")) return false;
  const names: string[] = [];
  const left = part.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)|([0-9@*#?!_-]))/gu, (_whole: string, braced?: string, bare?: string, special?: string) => {
    names.push(braced ?? bare ?? special ?? "");
    return "";
  });
  if (names.length === 0 || /[$`]/u.test(left) || names.some((name) => PARENT_VARIABLES.has(name))) return false;
  // `$_` is the last word of the command before, which the line itself sets;
  // positionals where the line runs `set`, `shift` or `eval` (security
  // review of the fold, 27).
  if (names.includes("_")) return false;
  if (positionalsSet && names.some((name) => /^[0-9@*]$/u.test(name))) return false;
  if (left.length === 0) return names.length === 1;
  return !/^\.+$/u.test(left);
}

/**
 * The directories a relative word may start from (lead ruling L62435, S7):
 * the working directory where the caller is sure it is the shell's; with a
 * session directory the hook's envelope names that differs from the hook's
 * own (`sessionCwds`), both, on a line that does not change directory; else
 * none (the word cannot be placed).
 */
function parentStarts(disk: GlobDisk): string[] {
  if (disk.relativeOk !== false) return disk.cwd.startsWith("/") ? [disk.cwd] : [];
  if (disk.lineMovesDir === true) return [];
  return (disk.sessionCwds ?? []).length === 0 ? [] : [disk.cwd, ...(disk.sessionCwds ?? [])].filter((dir) => dir.startsWith("/"));
}

/** The working directories and the home a parent holds, by the caller's disk. */
function parentSides(disk: GlobDisk): string[] {
  const home = disk.homeOk === false || disk.home === null || !disk.home.startsWith("/") ? [] : [disk.home];
  return [...parentStarts(disk), ...home];
}

/** `path`'s canonical form as the hook resolved it ({@link realpathKey}), or `null`. */
function canonicalOnDisk(disk: GlobDisk, path: string): string | null {
  const resolved = disk.listings.get(realpathKey(path));
  return Array.isArray(resolved) && typeof resolved[0] === "string" && resolved[0].startsWith("/") ? resolved[0] : null;
}

/**
 * A word whose last part the text cannot read through ordinary variables
 * (lead ruling L62435, S6 and S7): is its READABLE part (`prefix`, the parts
 * before the first unreadable or glob part) proven to be a strict ancestor of
 * the working directory or the home, so the unreadable part may make the word
 * the workspace or an ancestor of it? `../$X`, `~/$X`, `/$X`, `$PWD/../$X`
 * are; `$X`, `"$OUT"`, `./$X`, `scripts/$NAME` (below the working directory)
 * and `/tmp/$name` (an absolute path that holds neither) are not, and keep
 * main's class. A readable part with names after the `..`s (`../../dev/$X`,
 * `~/dev/$X`, `/Users/$X`) is placed by the caller's disk, with symlinks and
 * letter case resolved as for a parent spelled in full; without the disk only
 * a `..` the names do not climb back from counts.
 */
function unreadableBelowParent(base: "cwd" | "home" | "root", prefix: readonly string[], disk: GlobDisk | undefined): boolean {
  let ups = 0;
  while (ups < prefix.length && prefix[ups] === "..") ups += 1;
  const names = prefix.slice(ups);
  if (names.length === 0 && (base !== "cwd" || ups > 0)) return true;
  if (base === "cwd" && ups === 0) return false;
  if (disk === undefined) return base === "cwd" && names.length < ups;
  const relative = parentStarts(disk);
  const starts =
    base === "cwd" ? relative : base === "home" ? (disk.homeOk === false || disk.home === null || !disk.home.startsWith("/") ? [] : [disk.home]) : relative.length === 0 ? [] : ["/"];
  if (starts.length === 0) return base === "cwd" ? names.length < ups : true;
  const sides = parentSides(disk);
  const fold = (path: string): string => foldNameExact(path);
  const strictlyUnder = (dir: string, top: string): boolean => dir !== top && (top === "/" || dir.startsWith(`${top}/`));
  for (const from of starts) {
    const kept = from.split("/").filter((part) => part.length > 0);
    const target = `/${[...kept.slice(0, Math.max(0, kept.length - ups)), ...names].join("/")}`;
    disk.collect?.add(target);
    if (sides.some((side) => strictlyUnder(fold(side), fold(target)))) return true;
    const canonicalTarget = canonicalOnDisk(disk, target);
    const canonicalSides = sides.map((side) => canonicalOnDisk(disk, side));
    if (canonicalTarget === null || canonicalSides.some((dir) => dir === null)) return true;
    if (canonicalSides.some((dir) => dir !== null && strictlyUnder(fold(dir), fold(canonicalTarget)))) return true;
  }
  return false;
}

/**
 * Is `operand` the working directory, an ancestor of it, the home or an
 * ancestor of the home (`.`, `./`, `sub/..`, `..`, `$PWD`, `"$PWD"`, `$(pwd)`,
 * `~`, `~/`, `$HOME`, `/`)? `null` when it is not such a word, or not one the
 * text can tell (an ordinary variable alone or below the working directory,
 * a glob: their own rules answer). Otherwise the absolute directories whose
 * listings decide (the operand and every directory from it down to the
 * working directory or home it holds), or `"unplaced"` when the caller cannot
 * place or list them.
 */
function organParentDirs(
  operand: string,
  pwdWord: boolean,
  disk: GlobDisk | undefined,
  cdParent = false,
  lineFlags: OrganParentFlags = {},
): string[] | "unplaced" | null {
  let base: "cwd" | "home" | "root";
  let rest: string;
  const home = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u.exec(operand);
  const pwd = /^(?:\$PWD|\$\{PWD\})(?=\/|$)/u.exec(operand);
  if (home !== null) [base, rest] = ["home", operand.slice(home[0].length)];
  else if (pwd !== null) [base, rest] = ["cwd", operand.slice(pwd[0].length)];
  else if (pwdWord && operand.startsWith(SUBSTITUTION_SENTINEL)) [base, rest] = ["cwd", operand.slice(SUBSTITUTION_SENTINEL.length)];
  else if (operand.startsWith("/")) [base, rest] = ["root", operand];
  else [base, rest] = ["cwd", operand];
  // Normalise lexically: `.` and empty parts go, a `..` removes the part
  // before it. A word the text cannot read (`$X`, `"$X"`, `${X}`, `$OLDPWD`,
  // a substitution, `~user`) may itself hold `..` or be the working
  // directory or the home (security review, 4 and 5). So: a `..` that would
  // remove such a word leaves the target unknown: fail closed. A readable
  // name after it (`$X/dist`, `"$TMPDIR"/x`) is not the directory itself: not
  // judged here, as on main. Such a word (or a glob after one) last: see
  // below.
  const unreadable = (part: string): boolean =>
    /[$`]/u.test(part) || part.includes(SUBSTITUTION_SENTINEL) || part.includes(PARAMETER_MARK);
  const globbed = (part: string): boolean => /[*?[\]{}~]/u.test(part);
  const parts = rest.split("/");
  // `~user` leads to a home, maybe this one: a word the text cannot read.
  if (base === "cwd" && /^~[^/]/u.test(parts[0] ?? "")) parts[0] = "$~user";
  const stack: string[] = [];
  // A `..` that removes a name (`link/..`): the kernel applies it after it
  // follows the name if that is a symlink, so the text alone cannot place it.
  let poppedName = false;
  for (const segment of parts) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === ".." && stack.length > 0 && stack[stack.length - 1] !== "..") {
      if (unreadable(stack.pop() as string)) return "unplaced";
      poppedName = true;
    } else if (segment === ".." && base === "root") continue;
    else stack.push(segment);
  }
  const firstUnread = stack.findIndex(unreadable);
  if (firstUnread >= 0) {
    const last = stack[stack.length - 1] as string;
    if (!unreadable(last) && !stack.slice(firstUnread + 1).some(globbed)) return null;
    // Lead ruling L62511 (S-D, the S6 lean): a recursive chmod reads a word
    // it cannot read as a parent may be (`chmod -R 000 $X`, `chmod -R 755
    // "$OUT"`); a plain chmod keeps main's class (`chmod u+x $1`).
    if (lineFlags.strictUnreadable === true) return "unplaced";
    // Lead ruling L62435 (S6, S7; it reverses part of security review 4): a
    // word whose unreadable parts are ordinary variables places as a parent
    // only when its readable part proves it may be one
    // ({@link unreadableBelowParent}). `$PWD`-, `$HOME`- and `$(pwd)`-led
    // words are read above; any other unreadable part (a substitution,
    // `${X%/*}`, `$OLDPWD`, `~user`) fails closed, as before.
    if (!stack.every((part) => !unreadable(part) || ordinaryVariablePart(part, lineFlags.positionalsSet === true, lineFlags.nameref === true))) return "unplaced";
    // After a `cd` to a parent (the narrow cd rule), a word below the shell's
    // directory names something in that parent (security review, 23).
    if (cdParent && base === "cwd") return "unplaced";
    const firstOpaque = stack.findIndex((part) => unreadable(part) || globbed(part));
    return unreadableBelowParent(base, stack.slice(0, firstOpaque), disk) ? "unplaced" : null;
  }
  // A glob that names what a directory holds (`dist/*`) is the glob rule's.
  if (stack.some(globbed)) return null;
  // Leading `..`s, then the names after them (security review, 2: `../w`,
  // `~/../other`). Names with no `..` before them stay inside the working
  // directory or the home (`./dist`, `~/build`): not a parent.
  let ups = 0;
  while (ups < stack.length && stack[ups] === "..") ups += 1;
  const names = stack.slice(ups);
  // Without the caller's disk: the working directory, the home, their
  // ancestors and `/` are parents of an organ directory the text cannot rule
  // out, and so is a path with a `..` after a name (security review, 7); any
  // other absolute path is not judged here.
  // Lead ruling L62435 (S2, narrow): after a `cd` to a parent spelling
  // (`cd .. && rm -rf proj`), a plain relative name may be the workspace.
  if (!poppedName && base !== "root" && ups === 0 && names.length > 0) return cdParent && base === "cwd" ? "unplaced" : null;
  if (disk === undefined) return !poppedName && base === "root" && stack.length > 0 ? null : "unplaced";
  const under = (dir: string, top: string): boolean => dir === top || top === "/" || dir.startsWith(`${top}/`);
  // Paths compare by the shared fold too (#688: one fold): folded in the
  // folded reading, exactly as spelled in the other (review-b A686-FOLD5 M1).
  const fold = (path: string): string => foldNameExact(path);
  // Lead ruling L62435 (S7): where the hook's envelope names a session
  // directory other than the hook's own, a word is placed from both, and is
  // a parent if it is one from either ({@link parentStarts}).
  const relative = parentStarts(disk);
  const sides = parentSides(disk);
  const placeable = relative.length > 0 && disk.homeOk !== false;
  const canonical = (path: string): string | null => canonicalOnDisk(disk, path);
  const judge = (from: string): string[] | "unplaced" | null => {
    let target: string;
    if (base === "root") {
      target = `/${stack.join("/")}`;
    } else {
      const parts = from.split("/").filter((part) => part.length > 0);
      target = `/${[...parts.slice(0, Math.max(0, parts.length - ups)), ...names].join("/")}`;
    }
    if (poppedName) {
      // Placed by the hook's resolution of the operand AS WRITTEN (the kernel's
      // reading, `..` after the symlink it follows), not by the text's. Not
      // resolved: fail closed. Holding neither the working directory nor the
      // home: judged by its own listing, read through the same spelling. Holding
      // one: only when it is the directory the text names, else fail closed.
      if (base === "root" && !placeable) return "unplaced";
      const written = base === "root" ? rest : `${from}/${rest.replace(/^\/+/u, "")}`;
      disk.collect?.add(written);
      disk.collect?.add(target);
      const physical = canonical(written);
      const physicalSides = sides.map(canonical);
      if (physical === null || physicalSides.some((dir) => dir === null)) return "unplaced";
      if (!physicalSides.some((dir) => dir !== null && under(fold(dir), fold(physical)))) {
        return disk.listingsOk === false ? "unplaced" : [written];
      }
      const lexical = canonical(target);
      if (lexical === null || fold(lexical) !== fold(physical)) return "unplaced";
      if (base !== "root" && ups === 0 && names.length > 0) return null;
    }
    const places = sides.filter((dir) => under(dir, target));
    if (places.length === 0) {
      // A path that holds neither the working directory nor the home as
      // written may still hold one by another spelling (security review, 6):
      // another letter case on a case-insensitive volume (`/Users/Me/Proj`
      // for /Users/me/proj), or a symlink on the way (`/tmp/x` for
      // /private/tmp/x). The chain cannot be named then: fail closed. It is
      // elsewhere only when the canonical paths the hook resolved (keyed by
      // {@link realpathKey}) show it, compared with letter case folded too;
      // then it is judged by its own listing (a sibling, `../other-project`;
      // `/tmp/build`). Without them nothing shows it: fail closed.
      if (base === "root" && !placeable) return "unplaced";
      disk.collect?.add(target);
      const canonicalTarget = canonical(target);
      const canonicalSides = sides.map(canonical);
      if (canonicalTarget === null || canonicalSides.some((dir) => dir === null)) return "unplaced";
      if (canonicalSides.some((dir) => dir !== null && under(fold(dir), fold(canonicalTarget)))) return "unplaced";
      return disk.listingsOk === false ? "unplaced" : [target];
    }
    if (disk.listingsOk === false) return "unplaced";
    const dirs = new Set<string>([target]);
    for (const place of places) {
      const below = place.slice(target === "/" ? 1 : target.length + 1).split("/").filter((part) => part.length > 0);
      let at = target === "/" ? "" : target;
      for (const part of below) {
        at = `${at}/${part}`;
        dirs.add(at);
      }
    }
    return dirs.size > ORGAN_PARENT_CHAIN_CAP ? "unplaced" : [...dirs];
  };
  if (base === "root") return judge("/");
  const starts = base === "home" ? (disk.homeOk === false || disk.home === null ? [] : [disk.home]) : relative;
  if (starts.length === 0 || starts.some((start) => !start.startsWith("/"))) return "unplaced";
  const all = new Set<string>();
  let parent = false;
  for (const start of starts) {
    const dirs = judge(start);
    if (dirs === "unplaced") return "unplaced";
    if (dirs === null) continue;
    parent = true;
    for (const dir of dirs) all.add(dir);
  }
  if (!parent) return null;
  return all.size > ORGAN_PARENT_CHAIN_CAP ? "unplaced" : [...all];
}

let guardedSpellings: Map<string, string[]> | null = null;

/** The guarded spellings by their case-folded form, built once (a listing may hold 2,000 names). */
function guardedSpellingsByFold(): Map<string, string[]> {
  if (guardedSpellings !== null) return guardedSpellings;
  const map = new Map<string, string[]>();
  for (const spelling of [...Object.keys(ORGAN_DIRECTORIES), ...GLOB_GUARD_NAMES, ...CORE_FILENAMES, ...PROTECTED_FILENAMES]) {
    // Candidates by the full fold, the same in both readings; each is then
    // compared in the current reading by sameGuardedName.
    const key = foldFileName(spelling);
    map.set(key, [...(map.get(key) ?? []), spelling]);
  }
  guardedSpellings = map;
  return map;
}

/**
 * The class a listed name gives the directory that holds it: an organ
 * directory ({@link ORGAN_DIRECTORIES}), a guarded name the path rule knows
 * (`.approval`, `.codex`, `.hermes`, `APPROVAL.md`, `CLAUDE.md`, ...), or `.git`
 * (`vcs.history.rewrite`, the git-dir rule's). The table is read directly, so
 * the parent rule does not depend on how the bare-directory rule is scoped.
 */
function guardedEntryClass(
  name: string,
  protectedPaths: readonly ProtectedPathEntry[],
  dir = "",
): { protectedClass: string | null; classes: string[]; git: boolean } {
  // Every guarded spelling that is this name in the current reading (security
  // review, 3; #688; review-b A686-FOLD5 M1): folded, `.Claude` and
  // `.mu<U+017F>e` are the guarded names, as APFS opens them; as spelled they
  // are other names, so the segment's own class answers there too.
  const spellings = [name, ...(guardedSpellingsByFold().get(foldFileName(name)) ?? []).filter((spelling) => sameGuardedName(spelling, name))];
  let best: string | null = null;
  const classes: string[] = [];
  const add = (cls: string | null): void => {
    if (cls === null) return;
    if (!classes.includes(cls)) classes.push(cls);
    if (best === null || protectedRank(cls) < protectedRank(best)) best = cls;
  };
  for (const spelling of spellings) {
    const organ = Object.hasOwn(ORGAN_DIRECTORIES, spelling) ? (ORGAN_DIRECTORIES[spelling] as string) : null;
    // The name's own class, then (lead ruling L62013, S1) the class of every
    // guarded path inside the folder it names, routed ones included: a parent
    // takes the classes of the folders it holds, each by that rule.
    // The name's own claims (main's tier 3 may give several, #690).
    const own = protectedClaimsOfWord(spelling, protectedPaths);
    add(organ);
    for (const cls of own) add(cls);
    const first = own.length > 0 ? own : organ === null ? [] : [organ];
    if (first.length > 0) for (const cls of folderContentClaims(`${dir.replace(/\/+$/u, "")}/${spelling}`, first, protectedPaths)) add(cls);
  }
  return { protectedClass: best, classes, git: sameGuardedName(name, ".git") };
}

/**
 * The parent rule for one segment: the strictest protected class among the
 * operands that are parents of an organ directory (`path` the operand), and
 * the operands whose directories hold only `.git` (judged by the git-dir rule).
 * A parent the caller cannot place or list is `policy.core`, fail closed; one
 * whose listings hold no guarded name keeps the segment's own class.
 */
/** What the line and the segment tell {@link organParentClass} and {@link organParentDirs} beside the operands. */
interface OrganParentFlags {
  positionalsSet?: boolean;
  nameref?: boolean;
  /**
   * Lead ruling L62511 (S-D): a recursive `chmod` (`-R`, `--recursive`, a
   * bundled `-Rv`) reads a word it cannot read as a parent may be.
   */
  strictUnreadable?: boolean;
  /** Lead ruling L62511 (S-C): the name tests of a `find … -delete` its text narrows. */
  findPatterns?: readonly FindNamePattern[];
}

function organParentClass(
  operands: readonly string[],
  words: readonly LexWord[],
  protectedPaths: readonly ProtectedPathEntry[],
  disk: GlobDisk | undefined,
  assigned: ReadonlyMap<string, readonly string[]> | undefined = undefined,
  cdParent = false,
  lineFlags: OrganParentFlags = {},
): { named: { surface: string; path: string } | null; git: Set<string> } {
  let named: { surface: string; path: string } | null = null;
  const git = new Set<string>();
  // Lead ruling L62511 (S-C): a `find … -delete` its name tests narrow by
  // text. With no listing, only the ruled `*.<ext>` form stays narrowed; any
  // other is read as the delete of everything below its start paths.
  let findPatterns = lineFlags.findPatterns;
  if (findPatterns !== undefined && disk === undefined) {
    if (findPatternsNarrowWithoutListing(findPatterns)) return { named: null, git };
    findPatterns = undefined;
  }
  // Every class a held folder gives (lead ruling L62013, S1): the classifier
  // cannot rank routed classes, so each is a claim and the gate judges all.
  const claims: string[] = [];
  const offer = (surface: string, path: string): void => {
    if (!claims.includes(surface)) claims.push(surface);
    if (named === null || protectedRank(surface) < protectedRank(named.surface)) named = { surface, path };
  };
  // `$(pwd)`, `$(pwd -P)`, `$(builtin pwd)`, `$(command pwd -L)` (security
  // review, 4), found once for the segment (review N3: once per operand was
  // operands x words).
  const pwdWords = new Set(
    words
      .filter((word) => word.substitutions.length === 1 && /^(?:(?:builtin|command)\s+)?pwd(?:\s+-[LP]+)*$/u.test(word.substitutions[0]?.trim() ?? ""))
      .map((word) => word.text),
  );
  // What each listed directory gives, read once (review N3: a repeated
  // parent was operands x entries). The same classes in the same order.
  const held = new Map<string, { classes: string[]; git: boolean }>();
  const readDir = (dir: string): { classes: string[]; git: boolean } | undefined => {
    if (disk === undefined) return undefined;
    disk.collect?.add(dir);
    let entry = held.get(dir);
    if (entry !== undefined) return entry;
    // A directory that is not there holds nothing, on a line where nothing before it may make it.
    const listing = diskListing(disk, dir, true);
    if (listing === undefined) return undefined;
    entry = { classes: [], git: false };
    for (const name of listing) {
      const guarded = guardedEntryClass(name, protectedPaths, dir);
      for (const cls of guarded.classes) if (!entry.classes.includes(cls)) entry.classes.push(cls);
      if (guarded.git) entry.git = true;
    }
    held.set(dir, entry);
    return entry;
  };
  const findBudget = { left: GLOB_GUARD_STEP_CAP };
  const seen = new Set<string>();
  for (const operand of operands) {
    if (seen.has(operand)) continue;
    seen.add(operand);
    // Lead ruling L62435 (S1): each word a brace makes is judged
    // (`{../proj,x}` is `../proj` and `x`); past the cap, a word that spells
    // any part of a parent is strict.
    const braced = braceReadings(operand);
    if (braced === null) {
      offer("policy.core", operand);
      continue;
    }
    const readings: string[] = [];
    const assignedOnes = new Set<string>();
    for (const each of braced) {
      const assignedEach = assignedReadings(each, assigned);
      if (assignedEach === null) {
        readings.length = 0;
        break;
      }
      readings.push(...assignedEach);
      for (const reading of assignedEach) if (reading !== each) assignedOnes.add(reading);
    }
    if (readings.length === 0) {
      offer("policy.core", operand);
      continue;
    }
    for (const reading of readings) {
      // Lead ruling L62511 (S-A): a reading the line's own assignment gives
      // that NAMES a guarded target takes that target's class, as the word
      // spelled so would (`D=.claude; rm -rf $D` is `rm -rf .claude`).
      if (assignedOnes.has(reading)) {
        for (const cls of assignedTargetClaims(reading, protectedPaths)) offer(cls, operand);
        if (lastNameIsGit(reading)) {
          git.add(operand);
          offer("vcs.history.rewrite", operand);
        }
      }
      const dirs = organParentDirs(reading, reading === operand && pwdWords.has(operand), disk, cdParent, lineFlags);
      if (dirs === null) continue;
      if (dirs === "unplaced" || disk === undefined) {
        offer("policy.core", operand);
        // Lead ruling L62483 (true class): a word that cannot be placed may
        // be the working directory or the home, so the classes of what they
        // hold ride beside policy.core (`mv "$PWD" /tmp/x` on a line that
        // moves, `cd .. && rm -rf proj`), never only the first one found.
        if (disk !== undefined) {
          const home = disk.homeOk === false || disk.home === null ? [] : [disk.home];
          for (const dir of [disk.cwd, ...(disk.sessionCwds ?? []), ...home].filter((at) => at.startsWith("/"))) {
            const entry = readDir(dir);
            if (entry === undefined) continue;
            for (const cls of entry.classes) offer(cls, operand);
            if (entry.git) git.add(operand);
          }
        }
        continue;
      }
      for (const dir of dirs) {
        if (findPatterns !== undefined) {
          // Lead ruling L62511 (S-C): a narrowed find deletes what its names
          // match INSIDE the guarded folders below its start, so each folder
          // whose contents (walked by the hook) a match may reach gives its
          // classes; one the hook did not walk, could not read or walk to the
          // end, or a routed folder it does not walk, fails closed.
          disk.collect?.add(dir);
          const listing = diskListing(disk, dir, true);
          if (listing === undefined) {
            offer("policy.core", operand);
            continue;
          }
          for (const name of listing) {
            const guarded = guardedEntryClass(name, protectedPaths, dir);
            const routed = guarded.classes.length === 0 && !guarded.git ? routedFolderClasses(name, protectedPaths) : [];
            if (guarded.classes.length === 0 && !guarded.git && routed.length === 0) continue;
            const inside = routed.length > 0 ? undefined : disk.listings.get(guardedContentsKey(`${dir.replace(/\/+$/u, "")}/${name}`));
            const patterns = findPatterns;
            const reached = findReachesInside(inside, patterns, guarded.git, findBudget);
            if (!reached) continue;
            for (const cls of [...guarded.classes, ...routed]) offer(cls, operand);
            if (guarded.git) {
              git.add(operand);
              offer("vcs.history.rewrite", operand);
            }
          }
          continue;
        }
        const entry = readDir(dir);
        if (entry === undefined) {
          offer("policy.core", operand);
          continue;
        }
        for (const cls of entry.classes) offer(cls, operand);
        if (entry.git) git.add(operand);
      }
    }
  }
  // Lead ruling L62483 (true class): `.git` beside an organ directory is
  // claimed too (vcs.history.rewrite), not left to the git-dir rule the
  // protected class answers before.
  if (git.size > 0 && claims.length > 0 && !claims.includes("vcs.history.rewrite")) claims.push("vcs.history.rewrite");
  const strictest = named as { surface: string; path: string } | null;
  if (strictest === null || claims.length <= 1) return { named: strictest, git };
  const ordered = [strictest.surface, ...claims.filter((cls) => cls !== strictest.surface)];
  return { named: { surface: takeAmongEqual(ordered), path: strictest.path }, git };
}

/**
 * Does a narrowed find reach inside a guarded folder, by what the hook's walk
 * of it shows (lead ruling L62511, S-C)? Not walked or unreadable: yes. Gone:
 * no. Cut short by a limit: a name read before the cut that matches, or the
 * rule used with no listing ({@link findPatternsNarrowWithoutListing}, git's
 * own extensions too for `.git`). A `.git` whose `objects` the walk lists
 * (it does not walk it): also where a name may match git's object store
 * ({@link findPatternsReachGitObjects}).
 */
function findReachesInside(
  inside: readonly string[] | "unreadable" | "missing" | undefined,
  patterns: readonly FindNamePattern[],
  git: boolean,
  budget: { left: number },
): boolean {
  if (inside === undefined || inside === "unreadable") return true;
  if (inside === "missing") return false;
  const cut = inside[0] === GUARDED_WALK_CUT;
  const names = cut ? inside.slice(1) : inside;
  if (names.some((each) => findPatternsMatch(patterns, each, budget))) return true;
  if (git && names.includes("objects") && findPatternsReachGitObjects(patterns)) return true;
  return cut && !findPatternsNarrowWithoutListing(patterns, git);
}

/**
 * The classes a path a line assigns takes as a write target (lead ruling
 * L62511, S-A): the word's own protected claims and, for an organ folder,
 * those of every guarded path inside it (routed ones too), as the word
 * spelled so takes them ({@link folderContentClaims}).
 */
function assignedTargetClaims(reading: string, protectedPaths: readonly ProtectedPathEntry[]): string[] {
  const path = reading.length > 1 ? reading.replace(/\/+$/u, "") : reading;
  if (path.length === 0) return [];
  const own = protectedClaimsOfWord(path, protectedPaths);
  return own.length === 0 ? [] : folderContentClaims(path, own, protectedPaths);
}

/** Is the last name of `path` `.git` (any case the fold reads), so the git-dir rule's class applies? */
function lastNameIsGit(path: string): boolean {
  const last = path.replace(/\/+$/u, "").split("/").pop() ?? "";
  return last.length > 0 && sameGuardedName(last, ".git");
}

/**
 * The classes of the policy's routed DIRECTORY entries whose first name is
 * `name` (lead ruling L62511, S-C): the hook walks only the guarded folders
 * it knows, so a routed folder outside them (`design/` routed to
 * `policy.edit.design`) is read as reached.
 */
function routedFolderClasses(name: string, protectedPaths: readonly ProtectedPathEntry[]): string[] {
  const out: string[] = [];
  for (const raw of protectedPaths) {
    const entry = parseProtectedEntry(raw);
    if (entry === null) continue;
    const first = entry.segments[0];
    if (first === undefined || foldNameExact(first) !== foldNameExact(name)) continue;
    if (!entry.directory && entry.segments.length < 2) continue;
    const cls = typeof raw === "string" ? "policy.edit" : raw.class;
    if (!out.includes(cls)) out.push(cls);
  }
  return out;
}

/**
 * Does `segment` move the shell to a parent spelling (lead ruling L62435, S2,
 * narrow)? A `cd`, `chdir` or `pushd` (bare: the home) whose target is `..`
 * (any number), `/`, `~`, `$HOME`, `"$PWD/.."`, or, by the caller's disk, an
 * absolute directory above the working directory (or the home itself). A
 * target the text cannot read (`"$DIR"`, `-`), or a name below the working
 * directory (`build`, `src`), is not proven a parent: main's class after it.
 */
function segmentCdsToParent(segment: LexSegment, disk: GlobDisk | undefined, cdpath = false): boolean {
  const at = segment.words.findIndex((word) => !word.assignment);
  const command = segment.words[at];
  if (command === undefined || !["cd", "chdir", "pushd"].includes(command.text.split("/").pop() ?? "")) return false;
  const rest = segment.words.slice(at + 1);
  let index = 0;
  while (index < rest.length && /^-[LPe@]+$/u.test(rest[index]?.text ?? "")) index += 1;
  if (rest[index]?.text === "--") index += 1;
  const target = rest[index];
  if (target === undefined) return true;
  const pwdWord = target.substitutions.length === 1 && /^(?:(?:builtin|command)\s+)?pwd(?:\s+-[LP]+)*$/u.test(target.substitutions[0]?.trim() ?? "");
  const word = target.text;
  let base: "cwd" | "home" | "root";
  let tail: string;
  const home = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u.exec(word);
  const pwd = /^(?:\$PWD|\$\{PWD\})(?=\/|$)/u.exec(word);
  if (home !== null) [base, tail] = ["home", word.slice(home[0].length)];
  else if (pwd !== null) [base, tail] = ["cwd", word.slice(pwd[0].length)];
  else if (pwdWord && word.startsWith(SUBSTITUTION_SENTINEL)) [base, tail] = ["cwd", word.slice(SUBSTITUTION_SENTINEL.length)];
  else if (word.startsWith("/")) [base, tail] = ["root", word];
  else [base, tail] = ["cwd", word];
  // Security review of the fold, 15 and 18: with `CDPATH` on the line, any
  // target that does not start with `/`, `./` or `../` (and is not placed
  // as `~`, `$HOME` or `$PWD` below) may land anywhere CDPATH names, a
  // parent included: a glob, a brace or an expansion too.
  // Skipped only for a word that STARTS with an anchor (security review of
  // the fold, 21): `x/$(pwd)` is a relative target.
  const anchored = home !== null || pwd !== null || (pwdWord && word.startsWith(SUBSTITUTION_SENTINEL)) || word.startsWith("/") || /^\.{1,2}(?:\/|$)/u.test(word);
  if (cdpath && !anchored) return true;
  // An indirect expansion (`${!NAME}`) may name any variable's value: a
  // possible parent (security review of the fold, 28).
  if (word.includes("${!")) return true;
  if (/[$`*?[\]{}~]/u.test(tail) || tail.includes(SUBSTITUTION_SENTINEL) || tail.includes(PARAMETER_MARK)) return false;
  const stack: string[] = [];
  for (const part of tail.split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === ".." && stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
    else if (part === ".." && base === "root") continue;
    else stack.push(part);
  }
  const names = stack.filter((part) => part !== "..");
  if (base === "cwd") return names.length === 0 && stack.length > 0;
  if (base === "home") return names.length === 0;
  if (stack.length === 0) return true;
  if (disk === undefined) return false;
  const target_ = `/${stack.join("/")}`;
  const fold = (path: string): string => foldNameExact(path);
  const strictlyUnder = (dir: string, top: string): boolean => dir !== top && dir.startsWith(`${top}/`);
  const cwds = [disk.cwd, ...(disk.sessionCwds ?? [])].filter((dir) => dir.startsWith("/"));
  if (cwds.some((dir) => strictlyUnder(fold(dir), fold(target_)))) return true;
  const home_ = disk.home;
  return home_ !== null && home_.startsWith("/") && (fold(home_) === fold(target_) || strictlyUnder(fold(home_), fold(target_)));
}

/** Most words one operand's braces make before it is judged by its text alone. */
const PARENT_BRACE_CAP = 64;

/**
 * The words brace expansion makes of `operand` (lead ruling L62435, S1), or
 * the operand alone when it has none. Past {@link PARENT_BRACE_CAP}: `null`
 * (strict) when the word holds a `.`, `~`, `/`, `$` or backtick, else (only
 * literal names) the operand alone (main's class, as before).
 */
function braceReadings(operand: string): string[] | null {
  if (!operand.includes("{")) return [operand];
  const words = expandBraces(operand, PARENT_BRACE_CAP);
  if (words !== null) return words.length === 0 ? [operand] : words;
  // Automated security review of the fold, 4: only a word of literal names
  // falls back; one with a `.`, `~`, `/`, an expansion or a backtick (an
  // assigned `$X`, `$(pwd)`, `$CLAUDE_PROJECT_DIR`) is strict.
  return /[.~/$`]/u.test(operand) || operand.includes(SUBSTITUTION_SENTINEL) || operand.includes(PARAMETER_MARK) ? null : [operand];
}

/** Most readings one operand takes from the line's own assignments before it is judged strict. */
const ASSIGNED_READINGS_CAP = 16;

/**
 * The operand read through the line's own assignments (lead ruling L62435,
 * S7; security review of the fold, 22 and 24): the word as written, and the
 * word with each variable the line assigns replaced by each value it is
 * given, again and again to a fixpoint (`A=..; B=$A; rm -rf $B` is also
 * `rm -rf ..`); a substituted reading is kept once it names no variable the
 * line assigns. `null` (the strict answer)
 * when a value is one the text cannot read (a substitution, a backtick, a
 * binding {@link UNREAD_BINDING}), an assigned variable is read with an
 * operator (`${X:-…}`), the readings never stop naming one (`A=$A/..`, a
 * cycle), or they pass {@link ASSIGNED_READINGS_CAP}. A variable the line
 * never assigns is left as written (main's class alone, as ruled).
 */
function assignedReadings(operand: string, assigned: ReadonlyMap<string, readonly string[]> | undefined): string[] | null {
  if (assigned === undefined || assigned.size === 0 || !operand.includes("$")) return [operand];
  const reference = /\$\{?([A-Za-z_][A-Za-z0-9_]*)(\}?)/gu;
  // Every reading is kept: the word as written (security review of the fold,
  // 24: an assignment may not reach the use, `(X=dist); rm -rf ../$X`), each
  // partial one (26: `A=..; (B=x); rm -rf $A/$B` is also `../$B`), each
  // variable substituted on its own in every order, and the full ones; the
  // strictest answers. A reading that never stops naming an assigned
  // variable (a cycle, a self-reference) runs out the rounds: strict.
  const all = new Set<string>([operand]);
  let pending = [operand];
  for (let round = 0; pending.length > 0; round += 1) {
    if (round > ASSIGNED_READINGS_CAP) return null;
    const next: string[] = [];
    for (const reading of pending) {
      const found = [...reading.matchAll(reference)].filter((match) => assigned.has(match[1] as string));
      if (found.some((match) => match[0].startsWith("${") && match[2] !== "}")) return null;
      for (const name of new Set(found.map((match) => match[1] as string))) {
        for (const value of assigned.get(name) ?? []) {
          if (value === UNREAD_BINDING || value.includes("`") || value.includes(SUBSTITUTION_SENTINEL) || value.includes(PARAMETER_MARK)) return null;
          next.push(reading.replace(new RegExp(`\\$(?:\\{${name}\\}|${name}(?![A-Za-z0-9_]))`, "gu"), () => value));
        }
      }
    }
    pending = [...new Set(next)];
    for (const reading of pending) all.add(reading);
    if (all.size > ASSIGNED_READINGS_CAP) return null;
  }
  return [...all];
}

/** The value {@link lineAssignments} records for a variable the line binds in a way the text cannot read. */
const UNREAD_BINDING = "\u0000unread";

/**
 * Does `segment` run a binding builtin (or `printf -v`) on a variable name the
 * text cannot read (`read "$v"`, `printf -v "$n" ..`; security review of the
 * fold, 20)? Such a line may set CDPATH.
 */
function bindsUnreadableName(segment: LexSegment): boolean {
  const at = builtinWordAt(segment.words);
  const command = at === -1 ? "" : (segment.words[at]?.text.split("/").pop() ?? "");
  const rest = at === -1 ? [] : segment.words.slice(at + 1).map((word) => word.text);
  const unreadable = (text: string): boolean => /[$`]/u.test(text) || text.includes(SUBSTITUTION_SENTINEL) || text.includes(PARAMETER_MARK);
  if (BINDING_BUILTINS.has(command)) return rest.some((text) => !text.startsWith("-") && unreadable(text.split("=")[0] as string));
  if (command === "printf") {
    const flag = rest.findIndex((text) => text.startsWith("-v"));
    if (flag === -1) return false;
    const name = rest[flag] === "-v" ? rest[flag + 1] : rest[flag]?.slice(2);
    return name === undefined || unreadable(name);
  }
  return false;
}

/**
 * The index of the word a segment runs, past its assignments and any
 * wrapper that runs the next word in this shell ({@link SAME_SHELL_WRAPPERS}:
 * `command -p declare X=..`, `time -p read CDPATH`, `noglob declare -n R=X`;
 * security review of the fold, 25), with its flags, or -1. `eval`, `source`
 * and `.` are not looked through.
 */
function builtinWordAt(words: readonly LexWord[]): number {
  let at = words.findIndex((word) => !word.assignment);
  while (at !== -1 && at < words.length && SAME_SHELL_WRAPPERS.has(words[at]?.text ?? "")) {
    const wrapper = words[at]?.text;
    at += 1;
    while (at < words.length && (words[at]?.text ?? "").startsWith("-") && words[at]?.text !== "-") {
      // `exec -a NAME`: the value is not the command.
      if (wrapper === "exec" && words[at]?.text === "-a") at += 1;
      at += 1;
    }
  }
  return at < words.length ? at : -1;
}

/** Words that run the next word in the current shell (security review of the fold, 25 and its follow-up). */
const SAME_SHELL_WRAPPERS = new Set(["command", "builtin", "time", "noglob", "nocorrect", "-", "exec", "nohup"]);

/** Builtins that bind the variables they name (automated security review of the fold, 3b). */
const BINDING_BUILTINS = new Set(["read", "mapfile", "readarray", "getopts", "declare", "typeset", "local", "export", "readonly"]);

/**
 * What the line binds each variable to, by name (for {@link assignedReadings}):
 * `NAME=value` and `NAME+=value` words, `declare`/`local`/`export`/... with
 * `NAME=value`, and `printf -v NAME FORMAT` with a plain format, as written;
 * a variable bound any other way (`read d`, `mapfile`, `printf -v d %s`,
 * `declare d`) as {@link UNREAD_BINDING}, which is read strictly.
 */
function lineAssignments(segments: readonly LexSegment[], outer: ReadonlyMap<string, readonly string[]> | undefined): ReadonlyMap<string, readonly string[]> {
  const assigned = new Map<string, string[]>();
  for (const [name, values] of outer ?? []) assigned.set(name, [...values]);
  // Appended in place: each list is this map's own (`outer`'s are copied
  // above). Copying a name's list on every binding made a line of N
  // assignments to one name cost N squared (20,000 `A=1` words copied about
  // 200 million entries).
  const bind = (name: string, value: string): void => {
    const values = assigned.get(name);
    if (values === undefined) assigned.set(name, [value]);
    else values.push(value);
  };
  const named = /^([A-Za-z_][A-Za-z0-9_]*)(?:\+?=([\s\S]*))?$/u;
  // Lead ruling L62511 (S-B): `${X:=word}` and `${X=word}` in any word of the
  // line bind X to `word` (`echo ${X:=..}; rm -rf $X` is `rm -rf ..`); a
  // word the text cannot read binds X unreadably, read strictly.
  const assigning = /\$\{([A-Za-z_][A-Za-z0-9_]*):?=([^}]*)\}/gu;
  for (const segment of segments) {
    for (const word of segment.words) {
      for (const match of word.text.matchAll(assigning)) {
        const value = match[2] as string;
        const opaque = /[$`{]/u.test(value) || value.includes(SUBSTITUTION_SENTINEL) || value.includes(PARAMETER_MARK);
        bind(match[1] as string, opaque ? UNREAD_BINDING : value);
      }
    }
    for (const word of segment.words) {
      if (!word.assignment) continue;
      const match = /^([A-Za-z_][A-Za-z0-9_]*)\+?=([\s\S]*)$/u.exec(word.text);
      if (match !== null) bind(match[1] as string, match[2] as string);
    }
    const commandAt = builtinWordAt(segment.words);
    const command = commandAt === -1 ? undefined : (segment.words[commandAt]?.text.split("/").pop() ?? "");
    const rest = commandAt === -1 ? [] : segment.words.slice(commandAt + 1).map((word) => word.text);
    if (command !== undefined && BINDING_BUILTINS.has(command)) {
      for (const text of rest) {
        const match = named.exec(text);
        if (match === null) continue;
        bind(match[1] as string, match[2] === undefined || command === "read" ? UNREAD_BINDING : match[2]);
      }
    }
    if (command === "printf") {
      const at = rest.findIndex((text) => text === "-v" || (text.startsWith("-v") && text.length > 2));
      if (at !== -1) {
        const name = rest[at] === "-v" ? rest[at + 1] : rest[at]?.slice(2);
        const format = rest[at] === "-v" ? rest[at + 2] : rest[at + 1];
        if (name !== undefined && named.test(name)) bind(name, format !== undefined && rest.length <= at + 3 && !/[%\\$`]/u.test(format) ? format : UNREAD_BINDING);
      }
    }
  }
  return assigned;
}

/**
 * How one copy, move, link or sync tool reads its argv (review of 039b840a,
 * finding 2): which short letters and long options it knows, and which take a
 * value. A letter one platform reads as a flag and another as taking a value
 * is `ambiguous`. GNU accepts a unique prefix of a long option.
 */
interface CopyOptionTable {
  short: string;
  shortValue: string;
  ambiguous: string;
  long: Readonly<Record<string, "none" | "req" | "opt">>;
  /** rsync: `--no-OPTION` for any option it knows. */
  negates?: boolean;
}

const COPY_LONG_COMMON: Readonly<Record<string, "none" | "req" | "opt">> = {
  backup: "opt",
  force: "none",
  interactive: "none",
  suffix: "req",
  "target-directory": "req",
  "no-target-directory": "none",
  verbose: "none",
  help: "none",
  version: "none",
  debug: "none",
};

const COPY_OPTION_TABLES: Readonly<Record<string, CopyOptionTable>> = ownTable({
  // GNU and BSD cp; `-S` is GNU's suffix and not every BSD's.
  cp: {
    short: "abcdfHiLlNnPpRrsTuvXxZ",
    shortValue: "t",
    ambiguous: "S",
    long: ownTable({
      ...COPY_LONG_COMMON,
      archive: "none",
      "attributes-only": "none",
      "copy-contents": "none",
      dereference: "none",
      link: "none",
      "no-dereference": "none",
      "no-clobber": "none",
      "no-preserve": "req",
      parents: "none",
      preserve: "opt",
      recursive: "none",
      reflink: "opt",
      "remove-destination": "none",
      sparse: "req",
      "strip-trailing-slashes": "none",
      "symbolic-link": "none",
      update: "opt",
      "one-file-system": "none",
      context: "opt",
      "keep-directory-symlink": "none",
    }),
  },
  mv: {
    short: "bfhinTuvZ",
    shortValue: "St",
    ambiguous: "",
    long: ownTable({
      ...COPY_LONG_COMMON,
      "no-clobber": "none",
      "no-copy": "none",
      "strip-trailing-slashes": "none",
      update: "opt",
      context: "none",
      exchange: "none",
    }),
  },
  ln: {
    short: "bdFfhiLnPrsTvw",
    shortValue: "St",
    ambiguous: "",
    long: ownTable({
      ...COPY_LONG_COMMON,
      directory: "none",
      logical: "none",
      "no-dereference": "none",
      physical: "none",
      relative: "none",
      symbolic: "none",
    }),
  },
  // GNU and BSD install: `-S` and `-T` take a value on one and not the other.
  install: {
    short: "bcCdDMpsUvZ",
    shortValue: "BfglmNot",
    ambiguous: "ST",
    long: ownTable({
      ...COPY_LONG_COMMON,
      compare: "none",
      directory: "none",
      group: "req",
      mode: "req",
      owner: "req",
      "preserve-timestamps": "none",
      strip: "none",
      "strip-program": "req",
      "preserve-context": "none",
      context: "opt",
    }),
  },
  rsync: {
    short: "vqcarRbulLkKHpEAXogDtUNOJmnWxCySzPhi8s0Fd46I",
    shortValue: "efTBM@",
    ambiguous: "",
    negates: true,
    long: ownTable({
      ...Object.fromEntries(
        [
          "verbose", "quiet", "no-motd", "checksum", "archive", "recursive", "relative", "no-implied-dirs", "backup",
          "update", "inplace", "append", "append-verify", "dirs", "mkpath", "links", "copy-links", "copy-unsafe-links",
          "safe-links", "munge-links", "copy-dirlinks", "keep-dirlinks", "hard-links", "perms", "executability", "acls",
          "xattrs", "owner", "group", "devices", "copy-devices", "write-devices", "specials", "times", "atimes",
          "open-noatime", "crtimes", "omit-dir-times", "omit-link-times", "super", "fake-super", "sparse", "preallocate",
          "dry-run", "whole-file", "one-file-system", "existing", "ignore-existing", "remove-source-files", "delete",
          "delete-before", "delete-during", "delete-delay", "delete-after", "delete-excluded", "ignore-missing-args",
          "delete-missing-args", "ignore-errors", "force", "partial", "progress", "delay-updates", "prune-empty-dirs",
          "numeric-ids", "ignore-times", "size-only", "compress", "cvs-exclude", "from0", "protect-args",
          "secluded-args", "trust-sender", "stats", "8-bit-output", "human-readable", "itemize-changes", "list-only",
          "blocking-io", "fuzzy", "old-args", "old-dirs", "ipv4", "ipv6", "help", "version", "fsync", "copy-as",
        ].map((name) => [name, "none" as const]),
      ),
      ...Object.fromEntries(
        [
          "rsh", "rsync-path", "filter", "exclude", "include", "exclude-from", "include-from", "files-from", "temp-dir",
          "partial-dir", "backup-dir", "suffix", "compare-dest", "copy-dest", "link-dest", "block-size", "max-size",
          "min-size", "max-delete", "timeout", "contimeout", "port", "sockopts", "chmod", "chown", "usermap", "groupmap",
          "log-file", "log-file-format", "out-format", "password-file", "bwlimit", "write-batch", "only-write-batch",
          "read-batch", "protocol", "iconv", "checksum-choice", "compress-choice", "compress-level", "skip-compress",
          "remote-option", "info", "debug", "stop-after", "stop-at", "modify-window", "address", "outbuf",
          "max-alloc", "checksum-seed", "early-input",
        ].map((name) => [name, "req" as const]),
      ),
      "copy-as": "req",
    }),
  },
  scp: { short: "346ABCOpqRrTv", shortValue: "cDFiJlmoPSX", ambiguous: "", long: ownTable({}) },
});

/** What {@link parseCopyArgv} read: the operands, the options seen by name, their values, and the first option it does not know. */
interface CopyArgv {
  operands: string[];
  seen: Set<string>;
  values: { name: string; value: string }[];
  unknown: string | null;
}

/**
 * A copy tool's argv read by its {@link CopyOptionTable} (review of 039b840a,
 * finding 2): an option's value is never an operand (`rsync -a src/ .claude/
 * --exclude x` writes `.claude/`, not `x`). An option the table does not know,
 * an ambiguous long prefix and an ambiguous letter are `unknown`: the caller
 * then takes every operand as a possible destination.
 */
function parseCopyArgv(args: readonly string[], table: CopyOptionTable): CopyArgv {
  const operands: string[] = [];
  const seen = new Set<string>();
  const values: { name: string; value: string }[] = [];
  let unknown: string | null = null;
  const flag = (word: string): void => {
    if (unknown === null) unknown = word;
  };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") {
      operands.push(...args.slice(at + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      operands.push(arg);
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      let name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (table.negates === true && name.startsWith("no-") && table.long[name] === undefined && table.long[name.slice(3)] !== undefined) {
        seen.add(name);
        if (eq !== -1) flag(arg);
        continue;
      }
      const names = Object.keys(table.long);
      const matches = table.long[name] !== undefined ? [name] : names.filter((candidate) => candidate.startsWith(name));
      if (name.length === 0 || matches.length !== 1) {
        flag(arg);
        continue;
      }
      name = matches[0] as string;
      const kind = table.long[name] as "none" | "req" | "opt";
      seen.add(name);
      if (eq !== -1) {
        if (kind === "none") flag(arg);
        values.push({ name, value: arg.slice(eq + 1) });
      } else if (kind === "req") {
        const value = args[at + 1];
        if (value !== undefined) values.push({ name, value });
        at += 1;
      }
      continue;
    }
    for (let k = 1; k < arg.length; k += 1) {
      const letter = arg[k] as string;
      if (table.shortValue.includes(letter)) {
        seen.add(letter);
        const rest = arg.slice(k + 1);
        if (rest.length > 0) values.push({ name: letter, value: rest });
        else {
          const value = args[at + 1];
          if (value !== undefined) values.push({ name: letter, value });
          at += 1;
        }
        break;
      }
      if (table.short.includes(letter)) seen.add(letter);
      else flag(arg);
    }
  }
  return { operands, seen, values, unknown };
}

/**
 * Where a copy, move, link, sync or extraction may put names its text does not
 * show (review of b402adec M2; review of 039b840a findings 1 to 3):
 *
 * - `dests`, `sources`: each source lands as `<dest>/<basename>` ({@link copyLandings});
 * - `anyName`: a directory any name may land in, judged by
 *   {@link organDestination} (a guarded directory itself, or under one);
 * - `files`: files an option writes (`rsync --log-file`).
 *
 * A contents copy or extraction into an ORDINARY directory, or into an
 * ancestor of a guarded one (`tar -xf a.tar`, `cp -r src/. .`), keeps main's
 * class here: its names come from its source, which is the follow-up's
 * question (lead ruling on the #686 split, CLAIMS L61320).
 *
 * An option a tool's table does not know makes every operand each of these.
 * `null` for a command that is none of these tools.
 */
interface CopyPlan {
  dests: string[];
  sources: string[];
  anyName: string[];
  /** The destination is implied (`ln -s target` links into `.`). */
  implicitDest?: boolean;
  /**
   * The copy may keep each source's path under the destination (`cp
   * --parents`, rsync's `-R`/`--relative` anywhere on the line, with a `/./`
   * cutting the kept path): `<dest>/<the source's relative path>` is judged
   * beside the basename landing (reviews of 8e1e84ae (3) and 4f0169ec).
   */
  preserve?: boolean;
  files: string[];
  unknown: string | null;
  operands: string[];
  /**
   * Where `unknown` is set, the `-t`/`--target-directory` values (they are
   * also among `dests`, with every operand): the destinations the argv names
   * as such (review-b's M2 on #714).
   */
  targets?: string[];
}

/**
 * The texts a word of a copy program's argv may be read as by its table: the
 * word itself and, for an option, the value it carries in the same word
 * (`--target-directory=V`, `--log-file=V`, a unique prefix such as
 * `--target=V`, `-tV`), as {@link parseCopyArgv} reads that value. Behind a
 * wrapper a target the shell builds is matched to the plan's written words
 * by these (review-b's M1 on #714: `nice cp .approval/env
 * --target-directory=${X:-.approval/log}` writes the value).
 */
function copyWordReadings(text: string, table: CopyOptionTable | undefined): string[] {
  if (table === undefined || !isFlag(text) || text === "--") return [text];
  return [text, ...parseCopyArgv([text], table).values.map((entry) => entry.value)];
}

/**
 * Archive and copy tools this classifier has no argv table for (most have no
 * rule and are refused): every operand and option value is a possible
 * destination of any name (finding 3, the backstop).
 */
const UNTABLED_COPY_TOOLS: ReadonlySet<string> = new Set([
  "unzip", "ditto", "cpio", "pax", "bsdtar", "gtar", "star", "7z", "7za", "7zr", "7zz", "unar", "unrar", "xar", "jar",
  "ar", "rclone", "gcp", "gmv", "gln", "ginstall", "sftp", "lftp", "unxz", "bsdcpio", "rpm2cpio", "dpkg-deb", "lha",
]);

/** A `host:path` rsync or scp operand names a remote path, never a local one. */
function remoteOperand(word: string): boolean {
  return /^[^/]*:/u.test(word);
}

function copyPlan(basename: string, args: readonly string[]): CopyPlan | null {
  const empty = (operands: string[]): CopyPlan => ({ dests: [], sources: [], anyName: [], files: [], unknown: null, operands });
  if (basename === "tar") return tarPlan(args);
  if (UNTABLED_COPY_TOOLS.has(basename)) {
    const words = args.flatMap((arg) => {
      if (!arg.startsWith("-")) return [arg];
      const eq = arg.indexOf("=");
      if (eq !== -1) return [arg.slice(eq + 1)];
      // An attached short value (`-o.claude`, `-d.claude`): every tail counts.
      return arg.startsWith("--") ? [] : Array.from({ length: arg.length - 2 }, (_, k) => arg.slice(k + 2));
    });
    return { ...empty(words), anyName: [...words], unknown: basename };
  }
  const table = COPY_OPTION_TABLES[basename];
  if (table === undefined) return null;
  const parsed = parseCopyArgv(args, table);
  const remote = basename === "rsync" || basename === "scp";
  const operands = parsed.operands;
  const local = (words: readonly string[]): string[] => (remote ? words.filter((word) => !remoteOperand(word)) : [...words]);
  if (basename === "install" && (parsed.seen.has("d") || parsed.seen.has("directory"))) return empty(operands);
  const targets = parsed.values.filter((entry) => entry.name === "t" || entry.name === "target-directory").map((entry) => entry.value);
  if (parsed.unknown !== null) {
    const all = local([...operands, ...targets]);
    return { dests: all, sources: [...operands], anyName: [...all], files: [], unknown: parsed.unknown, operands, targets: local(targets) };
  }
  // rsync with one operand lists it; every tool needs a source and a destination.
  // Review of e6b7bf97 (1): `ln TARGET` links into the working directory,
  // named by the target's basename.
  const implicit = basename === "ln" && targets.length === 0 && operands.length === 1;
  const dests = implicit ? ["."] : local(targets.length > 0 ? targets : operands.length >= 2 ? operands.slice(-1) : []);
  const sources = targets.length > 0 || implicit ? [...operands] : operands.slice(0, -1);
  // Lead ruling on the split (L61320): a copy, move, link or sync INTO a
  // guarded directory is judged by the directory's name alone, whatever it
  // copies.
  const has = (...names: string[]): boolean => names.some((name) => parsed.seen.has(name));
  // Review of 4f0169ec (1, 2): rsync's relative mode follows option order
  // (`--no-relative` after `-R` turns it off) and a `/./` matters only with it
  // on. Wherever it may be on, the path-preserving landing is judged BESIDE
  // the basename landing, which is always judged: the stricter answers.
  const preserve = (basename === "cp" && has("parents")) || (basename === "rsync" && has("R", "relative"));
  const plan: CopyPlan = {
    ...empty(operands),
    dests,
    sources,
    anyName: [...dests],
    ...(implicit ? { implicitDest: true } : {}),
    ...(preserve ? { preserve: true } : {}),
  };
  if (basename === "rsync") {
    // Directories rsync writes any name into; relative ones are relative to the destination.
    for (const entry of parsed.values) {
      if (!["T", "temp-dir", "partial-dir", "backup-dir"].includes(entry.name)) continue;
      plan.anyName.push(entry.value);
      if (!entry.value.startsWith("/")) for (const dest of dests) plan.anyName.push(`${dest.replace(/\/+$/u, "")}/${entry.value}`);
    }
    plan.files = parsed.values.filter((entry) => ["log-file", "write-batch", "only-write-batch"].includes(entry.name)).map((entry) => entry.value);
  }
  return plan;
}

/**
 * tar's extraction destinations in every spelling GNU tar and bsdtar accept
 * (finding 3): `-C DIR`, `-CDIR`, a cluster ending in `C` or carrying it with
 * its value attached, `--directory`/`--cd` by any prefix with or without `=`,
 * and the dashless first-word bundle (`tar xCf .claude a.tar`), whose letters
 * take the following words in order: a bundle carrying `C` and other value
 * letters offers each of those words. An extraction with no `-C` writes into
 * the working directory, an ordinary place: main's class (the follow-up's).
 */
const TAR_ALL_VALUE_LETTERS = "bfgCFHIKLNTVX";
function tarPlan(args: readonly string[]): CopyPlan {
  const letters = tarModeLetters(args);
  const extracting = letters.includes("x") || args.some((arg) => /^--(?:ex|ext|extr|extra|extrac|extract|get?)$/u.test(arg));
  const plan: CopyPlan = { dests: [], sources: [], anyName: [], files: [], unknown: null, operands: [] };
  if (!extracting) return plan;
  const dirs: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (name === "cd" || (name.length >= 2 && "directory".startsWith(name))) {
        const value = eq === -1 ? args[at + 1] : arg.slice(eq + 1);
        if (value !== undefined) dirs.push(value);
      }
      continue;
    }
    const bundle = arg.startsWith("-") ? arg.slice(1) : at === 0 && /^[A-Za-z]+$/u.test(arg) ? arg : null;
    if (bundle === null || bundle.length === 0) continue;
    const c = bundle.indexOf("C");
    if (c === -1) continue;
    if (arg.startsWith("-") && c + 1 < bundle.length && !/^[A-Za-z]*$/u.test(bundle.slice(c + 1))) {
      dirs.push(bundle.slice(c + 1));
      continue;
    }
    // Attached letters may be a value (`-C.claude` is above; `-xCclaude`) or more
    // letters; every reading counts.
    if (arg.startsWith("-") && c + 1 < bundle.length) dirs.push(bundle.slice(c + 1));
    const takers = [...bundle].filter((letter) => TAR_ALL_VALUE_LETTERS.includes(letter)).length;
    for (let k = 1; k <= takers; k += 1) {
      const next = args[at + k];
      if (next !== undefined) dirs.push(next);
    }
  }
  plan.anyName = [...dirs];
  return plan;
}

/**
 * A path normalised lexically (finding 1): empty and `.` components dropped,
 * `name/..` collapsed. `null` for a word that does not name one path (a
 * variable, a substitution, a pattern the shell may still glob).
 */
function lexicalParts(path: string): { absolute: boolean; parts: string[] } {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== ".." && parts[parts.length - 1] !== "~") {
      parts.pop();
      continue;
    }
    if (part === ".." && absolute) continue;
    parts.push(part);
  }
  return { absolute, parts };
}

/**
 * The files a `cp`, `mv`, `ln` or `install` would create inside a directory
 * destination (lead ruling L61195 (b)): `<dest>/<basename>` for each source,
 * the destination being every `-t` directory, or else the last operand. A
 * source the shell may still glob is expanded from the caller's listing of
 * its own directory where there is one (`plain`), and otherwise judged as a
 * pattern under the destination (`patterns`, read with no listing: the names
 * come from the source, not the destination). `install -d` creates
 * directories only. Lexical: whether the destination IS a directory is not
 * asked; a file destination makes a path that names nothing new.
 *
 * Cost: an option a tool's table does not know makes every operand a source
 * AND a destination ({@link copyPlan}), so the landings are the square of the
 * operands (`cp --zzz w1 … wN`: 16 KiB of words was 7 million paths, 13 CPU s
 * and 1.6 GB). A landing whose every component is inert
 * ({@link InertLandings}) answers nothing in either scan that reads `plain`,
 * so it is left out, and a source with an inert name visits only the
 * destinations that are not: what the scans answer, in the order they answer
 * it, is the same, and an inert line is read in linear time. `quietFold` is
 * what the left-out scans would have recorded ({@link inertLandings}); the
 * caller hands it to {@link foldNameExact} where it scans `plain`.
 */
function copyLandings(
  plan: CopyPlan,
  inexact: (word: string) => boolean,
  glob: GlobReading,
  protectedPaths: readonly ProtectedPathEntry[],
): { plain: string[]; patterns: string[]; quietFold: string | null } | null {
  if (mainRulesOnly) return null;
  const { dests, sources } = plan;
  if (dests.length === 0 || sources.length === 0) return null;
  const plain: string[] = [];
  const patterns: string[] = [];
  const inert = inertLandings(protectedPaths);
  // Each destination's questions, asked once rather than once per source:
  // every one is a pure function of the destination (`inexact` and
  // `glob.live` are {@link containedInAny}'s remembered answers).
  const intos = dests.map((dest) => dest.replace(/\/+$/u, ""));
  const destPattern = dests.map((dest, at) => inexact(dest) && globLive(glob, dest) && hasGlobConstruct(intos[at] as string));
  const destInert = intos.map((into) => inert !== null && inertDirectory(into, inert));
  const every = dests.map((_, at) => at);
  // The destinations a source with an inert name must still visit: a pattern
  // one (its landing is a pattern whatever the name) or one that is not inert.
  // Every inert destination's plain landing of such a source is left out.
  const busy = every.filter((at) => destPattern[at] === true || destInert[at] !== true);
  const someInertDest = destInert.some((each) => each);
  // An inert destination spelled in upper case: its left-out scans would have
  // folded it, and so recorded that the name readings differ.
  const upperInertDest = intos.find((into, at) => destInert[at] === true && foldFileName(into) !== into) ?? null;
  let skipped = false;
  let quietFold: string | null = null;
  // A source with an inert name or kept path, `text`, whose landings in every
  // inert destination were left out.
  const leftOut = (text: string): void => {
    if (!someInertDest) return;
    skipped = true;
    quietFold ??= foldFileName(text) !== text ? text : upperInertDest;
  };
  for (const source of sources) {
    // rsync and scp: `host:path` lands by the path's basename.
    const local = source.replace(/^[^/]*:/u, "");
    if (plan.preserve === true) {
      // `cp --parents a/b d` makes `d/a/b`; rsync `-R` keeps the path after a
      // `/./` (else the whole path), a leading `/` dropped.
      const cut = local.indexOf("/./");
      const kept = (cut === -1 ? local : local.slice(cut + 3)).replace(/^\/+/u, "");
      const keptPattern = inexact(source) && globLive(glob, source) && hasGlobConstruct(kept);
      const keptInert = inert !== null && !keptPattern && inertTail(kept, inert);
      for (const at of keptInert ? busy : every) {
        const into = intos[at] as string;
        const landing = `${into}/${kept}`;
        if (keptPattern) patterns.push(landing);
        else if (!keptInert || destInert[at] !== true) plain.push(landing);
        // A destination the shell may still glob is a pattern too (review of 4f0169ec, 3).
        if (destPattern[at] === true) patterns.push(landing);
      }
      if (keptInert) leftOut(kept);
    }
    const parts = local.split("/").filter((part) => part.length > 0);
    const base = parts[parts.length - 1];
    if (base === undefined || base === "." || base === "..") continue;
    const globbed = inexact(source) && globLive(glob, source) && hasGlobConstruct(base);
    const listed = globbed ? listedMatches(source, base, glob) : null;
    const baseInert = inert !== null && !globbed && inertName(base, inert);
    for (const at of baseInert ? busy : every) {
      const into = intos[at] as string;
      // A destination the shell may still glob is a pattern too.
      if (destPattern[at] === true) patterns.push(`${into}/${base}`);
      if (!globbed) {
        if (!baseInert || destInert[at] !== true) plain.push(`${into}/${base}`);
      } else if (listed !== null) for (const name of listed) plain.push(`${into}/${name}`);
      else patterns.push(`${into}/${base}`);
    }
    if (baseInert) leftOut(base);
  }
  // Where a file lands is GLOB-WRITE's reading (main judges the destination
  // as written): the main pass joins the line. A landing left out as inert
  // was a landing.
  if (plain.length > 0 || patterns.length > 0 || skipped) markGlobWriteFired();
  return { plain, patterns, quietFold: skipped && inert !== null ? (inert.divergent ?? quietFold) : null };
}

/**
 * A path component that no rule {@link protectedPathClass} or
 * {@link organDestination} applies can turn on, whatever surrounds it: ASCII
 * letters, digits, `_`, `-` and `.`, NOT opening with a `.`, and judged by its
 * folded spelling (ASCII lower case) against the names below.
 *
 * Why that is enough, rule by rule (keep this in step with those rules: a rule
 * that turns on a component that does not open with a dot, anywhere in a path,
 * must be added here, and `tests/command-class-copy-unknown-cost.test.ts`
 * holds the pairs against {@link protectedPathClass}):
 *
 * - every guarded directory the walk of {@link protectedClassOfWord} starts
 *   from opens with a dot (`.approval`, `.claude`, `.claude-<x>`, `.cursor`,
 *   `.grok`, `.muse`, `.hermes`, `.codex`, `.github`), and the names it reads
 *   after one (`log`, `settings*`, `hooks`, `workflows`, ...) are read only
 *   after one;
 * - a Hermes home is `.hermes` or a segment holding a `$`
 *   ({@link hermesHomeKind});
 * - the guarded file names read anywhere are read on the LAST segment only
 *   ({@link CORE_FILENAMES}, {@link PROTECTED_FILENAMES}): {@link inertName}
 *   leaves those out;
 * - the policy's own entries match a run of segments
 *   ({@link matchesEntry}): a component equal to any entry's segment, folded,
 *   is not inert;
 * - {@link organDestination} reads the {@link ORGAN_DIRECTORIES}, each a
 *   dot-name, and a plain landing is never read as a pattern;
 * - no brace, `$`, `~`, `\`, `:`, glob character, private-use mark or
 *   character outside ASCII: the word is its own single brace candidate,
 *   splits only at `/`, and folds to its lower case. As spelled every compare
 *   is exact, and a name equal as spelled is equal folded, so a component
 *   inert folded is inert as spelled. Folding one in upper case records that
 *   the readings differ; {@link copyLandings} records that for the landings
 *   it leaves out.
 */
const INERT_COMPONENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;

/** What {@link inertName} and {@link inertDirectory} read of the policy's entries. */
interface InertLandings {
  /** Every segment of every entry {@link parseProtectedEntry} reads, folded. */
  entrySegments: ReadonlySet<string>;
  /** The guarded file names, folded. */
  fileNames: ReadonlySet<string>;
  /**
   * An entry segment that folds to another spelling, or `null`. A scan of any
   * path that reaches the entries folds every entry segment
   * ({@link matchesEntry}), and folding this one records that the readings
   * differ: a landing left out must record it too.
   */
  divergent: string | null;
}

/**
 * The entries' segments for the inert test, or `null` where landings are not
 * left out: where the protected-path tier settles its own readings
 * ({@link localReadingsSettling}), every landing is scanned as before.
 */
function inertLandings(protectedPaths: readonly ProtectedPathEntry[]): InertLandings | null {
  if (localReadingsSettling()) return null;
  const entrySegments = new Set<string>();
  let divergent: string | null = null;
  for (const raw of protectedPaths) {
    const entry = parseProtectedEntry(raw);
    if (entry === null) continue;
    for (const segment of entry.segments) {
      const folded = foldFileName(segment);
      entrySegments.add(folded);
      if (divergent === null && folded !== segment) divergent = segment;
    }
  }
  const fileNames = new Set([...CORE_FILENAMES, ...PROTECTED_FILENAMES].map(foldFileName));
  return { entrySegments, fileNames, divergent };
}

/** An inert component ({@link INERT_COMPONENT}) that is no entry's segment, folded. */
function inertComponent(part: string, inert: InertLandings): boolean {
  return INERT_COMPONENT.test(part) && !inert.entrySegments.has(foldFileName(part));
}

/** An inert component that may also be a path's LAST segment: no guarded file name, folded. */
function inertName(name: string, inert: InertLandings): boolean {
  return inertComponent(name, inert) && !inert.fileNames.has(foldFileName(name));
}

/**
 * A component every scan of a plain landing drops before any rule reads it:
 * empty (`a//b`, a leading `/`) or `.` (`./a`, `a/./b`, `a/.`). Both scans
 * read a landing through {@link lexicalParts}, which drops them:
 * {@link organDestinationRule} its parts, and the protected scan the text
 * joined from them (so a hit's reported path never holds one), and
 * {@link pathSegments} drops them again. `..` is NOT one: it changes which
 * directory a landing names (`d/../.claude`), so it is never inert.
 */
function droppedComponent(part: string): boolean {
  return part.length === 0 || part === ".";
}

/** A destination (trailing `/` already gone) every component of which is inert or dropped ({@link droppedComponent}). */
function inertDirectory(into: string, inert: InertLandings): boolean {
  return into.split("/").every((part) => droppedComponent(part) || inertComponent(part, inert));
}

/**
 * Would {@link copyLandings} leave out the landing `<into>/<name>` under these
 * entries (outside a settling reading)? Exported for its test, which holds
 * every such landing to no class in {@link protectedPathClass}.
 */
export function inertLandingPair(into: string, name: string, protectedPaths: readonly ProtectedPathEntry[] = []): boolean {
  const inert = inertLandings(protectedPaths);
  return inert !== null && inertDirectory(into.replace(/\/+$/u, ""), inert) && inertName(name, inert);
}

/**
 * The class {@link organDestination} reads for a PLAIN landing (no pattern:
 * the reading `plain` is given where {@link copyLandings}' answer is
 * scanned), without marking the GLOB-WRITE flag. Exported for the inert
 * test's harvest, which holds every left-out landing to no class here too.
 */
export function organDestinationOfLanding(path: string): string | null {
  return organDestinationRule(path, () => false, defaultGlobReading())?.surface ?? null;
}

/**
 * A kept path (`cp --parents`) with at least one component that is not
 * dropped ({@link droppedComponent}), every such one inert, the last of them
 * an inert name: the last segment a scan reads. A kept path of `.` alone
 * lands as the destination itself, whose last component is no name this
 * tests, so it is not inert.
 */
function inertTail(kept: string, inert: InertLandings): boolean {
  const parts = kept.split("/").filter((part) => !droppedComponent(part));
  const last = parts[parts.length - 1];
  return last !== undefined && inertName(last, inert) && parts.every((part) => inertComponent(part, inert));
}

/**
 * The names in a source pattern's own directory that its last component
 * matches, from the caller's listing (GLOB-WRITE, L61167), or `null` when
 * there is no listing to read (the pattern is then judged as a pattern).
 */
function listedMatches(source: string, base: string, glob: GlobReading): string[] | null {
  const disk = glob.disk;
  if (disk === undefined || disk.listingsOk === false) return null;
  const segments = source.split("/");
  const prefix = segments.slice(0, -1);
  if (prefix.some((segment) => hasGlobConstruct(segment))) return null;
  const dir = globListingDir(prefix, disk);
  if (dir === null) return null;
  disk.collect?.add(dir);
  const listing = diskListing(disk, dir, true);
  if (listing === undefined) return null;
  const pattern = globSegmentTokens(base, glob.options);
  const out: string[] = [];
  // Dot-names too: dotglob or globdots may be set where the line cannot show
  // it (lead ruling, CLAIMS L61492 and L61497). A listing holds no `.` or `..`.
  for (const name of listing) {
    const hit = globTokensMatch(pattern, name, false, glob.budget);
    if (hit === null) return null;
    if (hit) out.push(name);
  }
  return out;
}

/** The private-use character {@link maskParameters} marks a placeholder with. */
const PARAMETER_MARK = "";

/**
 * Could the shell still glob part of this reading? Any of `*`, `?`, `[`, zsh's
 * `(…)`, `#`, `^`, `<…>`, `|`, a brace (one {@link braceCandidates} leaves is
 * zsh's `braceccl` class), or a `~` after the first character (zsh's
 * exclusion), outside a `${…}` parameter expansion, whose operators are not a
 * pattern on the path (its default text is a reading of its own,
 * {@link writeWordReadings}). Read on the dequoted text, so a quoted
 * metacharacter in a word that is otherwise inexact counts too: the stricter
 * reading. A word holding {@link PARAMETER_MARK} counts, and fails closed.
 */
function hasGlobConstruct(word: string): boolean {
  if (word.includes(PARAMETER_MARK) || word.includes(UNREAD_MARK)) return true;
  const outside = maskParameters(word).text;
  return /[*?[\]{}()#^<>|]/u.test(outside) || outside.slice(1).includes("~");
}

/**
 * Read on a word's SOURCE spelling: does it expand a special parameter, and is
 * every `$` in it a real expansion (none inside single quotes, escaped by a
 * backslash, or opening `$'…'`)? Only then may {@link maskSpecialParameters}
 * read the character after each `$` in its text as a name.
 */
function specialParametersOnly(raw: string): boolean {
  let quote: "" | "'" | '"' = "";
  let special = false;
  for (let at = 0; at < raw.length; at += 1) {
    const ch = raw[at] as string;
    if (quote === "'") {
      if (ch === "'") quote = "";
      else if (ch === "$") return false;
      continue;
    }
    if (ch === "\\") {
      if (raw[at + 1] === "$") return false;
      at += 1;
      continue;
    }
    if (quote === '"' && ch === '"') {
      quote = "";
      continue;
    }
    if (quote === "" && (ch === "'" || ch === '"')) {
      quote = ch;
      continue;
    }
    if (ch === "$") {
      const next = raw[at + 1];
      // `$'…'`, `$"…"`, `$\x`, a `$` at the end: not an expansion of a name.
      if (next === undefined || !/[?#*@!$\-0-9A-Za-z_{(]/u.test(next)) return false;
      if (/[?#*@!$\-0-9]/u.test(next)) {
        special = true;
        at += 1;
      }
    }
  }
  return special;
}

/**
 * `$?`, `$#`, `$*`, `$@`, `$!`, `$$`, `$-` and `$0`..`$9` name a parameter:
 * the character after the `$` is its name, never a glob (`exit-$?.txt`). Each
 * is read as `$0`, an unknown value like any other. `${…}` is masked first.
 */
function maskSpecialParameters(text: string): string {
  return text.replace(/\$[?#*@!$\-0-9]/gu, "$$0");
}

/**
 * The word with each `${…}` (nesting counted) replaced by a placeholder, `$`
 * then {@link PARAMETER_MARK}, its index and the mark again, and the
 * expansions it stands for. An unclosed `${` runs to the end of the word.
 */
function maskParameters(word: string): { text: string; held: string[] } {
  const held: string[] = [];
  let text = "";
  for (let at = 0; at < word.length; at += 1) {
    if (word[at] === "$" && word[at + 1] === "{") {
      const end = parameterEnd(word, at);
      held.push(word.slice(at, end + 1));
      text += `$${PARAMETER_MARK}${String(held.length - 1)}${PARAMETER_MARK}`;
      at = end;
    } else {
      text += word[at];
    }
  }
  return { text, held };
}

/** The index of the `}` closing the `${` at `at` (nesting counted), or the last index. */
function parameterEnd(word: string, at: number): number {
  let depth = 0;
  for (let end = at + 1; end < word.length; end += 1) {
    if (word[end] === "{") depth += 1;
    else if (word[end] === "}") {
      depth -= 1;
      if (depth === 0) return end;
    }
  }
  return word.length - 1;
}

/** Most `${…}` operator texts one word is read through; past it the word is `log.mutate`. */
const PARAMETER_READINGS_CAP = 8;
/**
 * How deep a default inside a default is followed; deeper is `log.mutate`. The
 * `.git` reader's depth (32 levels of `${`).
 */
const PARAMETER_READINGS_DEPTH = 32;

/** The `${X<op>WORD}` spans of a word (top level), with their WORD texts. */
function parameterOperatorSpans(word: string): { at: number; end: number; text: string }[] {
  const spans: { at: number; end: number; text: string }[] = [];
  for (let at = 0; at < word.length; at += 1) {
    if (word[at] !== "$" || word[at + 1] !== "{") continue;
    const end = parameterEnd(word, at);
    const inner = word.slice(at + 2, end);
    const operator = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(:?[-=+?])([\s\S]*)$/u.exec(inner);
    if (operator !== null) spans.push({ at, end, text: operator[2] as string });
    at = end;
  }
  return spans;
}

/**
 * The texts the shell may make of a write-target word through its `${…}`
 * operators: the word itself, and the word with the WORD of each `${X:-WORD}`,
 * `${X-WORD}`, `${X:=WORD}`, `${X=WORD}`, `${X:+WORD}` and `${X+WORD}` (and
 * `:?`, `?`) in place of the expansion: one at a time and all at once, and a
 * default inside a default followed {@link PARAMETER_READINGS_DEPTH} deep (the
 * reading with every span replaced holds exactly the nested ones).
 * bash and zsh substitute that text and then glob it (`${X:-~/.h*}` is
 * `~/.hermes` when X is unset). A value the text does not hold (`${X}`,
 * `${X#…}`, zsh's `${~X}`) stays as written, as {@link protectedPathClass}
 * reads every variable.
 *
 * FAIL CLOSED: more than {@link PARAMETER_READINGS_CAP} operator spans in one
 * word, or an operator span left past the depth, is `overflow`, and the word
 * is then the strictest class, never the readings made so far.
 */
function writeWordReadings(word: string, depth = 0): { readings: string[]; overflow: boolean } {
  if (!word.includes("${")) return { readings: [word], overflow: false };
  const spans = parameterOperatorSpans(word);
  if (spans.length === 0) return { readings: [word], overflow: false };
  if (spans.length > PARAMETER_READINGS_CAP || depth >= PARAMETER_READINGS_DEPTH) {
    return { readings: [word], overflow: true };
  }
  const replace = (chosen: readonly number[]): string => {
    let out = "";
    let from = 0;
    for (const index of chosen) {
      const span = spans[index] as { at: number; end: number; text: string };
      out += word.slice(from, span.at) + span.text;
      from = span.end + 1;
    }
    return out + word.slice(from);
  };
  const all = replace(spans.map((_, index) => index));
  const readings = new Set<string>([word, all]);
  for (let index = 0; index < spans.length; index += 1) readings.add(replace([index]));
  // The reading with every span replaced holds exactly the nested defaults.
  const nested = writeWordReadings(all, depth + 1);
  for (const each of nested.readings) readings.add(each);
  return { readings: [...readings], overflow: nested.overflow };
}

/**
 * Segment names the guarded-path rules read ({@link protectedPathClass},
 * {@link credentialSegments}, {@link hermesOrganClass}). A pattern segment that
 * could match one of these (case folded) is judged with that name in its
 * place. A rule added to those functions that reads a new segment name must
 * add it here, or a pattern for it would be judged by its text alone; the
 * glob-write tests pin one path per row.
 */
const GLOB_GUARD_NAMES: readonly string[] = [
  ".",
  "..",
  ".approval",
  "log",
  "env",
  "keys",
  "vault",
  ".hermes",
  "profiles",
  "auth.json",
  ".env",
  ".op.env",
  "config.yaml",
  "config.yml",
  "agent-hooks",
  "approval",
  "hooks",
  "hooks.json",
  "hermes-agent",
  "plugins",
  "scripts",
  "shell-hooks-allowlist.json",
  ".claude",
  ".cursor",
  "agents",
  ".grok",
  ".muse",
  ".codex",
  "config.toml",
  ".github",
  "workflows",
  ...CORE_FILENAMES,
  ...PROTECTED_FILENAMES,
];

/**
 * Prefixes the guarded-path rules match with `startsWith` (`.claude/settings*`,
 * `.env.*`, `vault*`, `hooks*`, ...). A pattern segment that could match SOME
 * name beginning with one is judged with the prefix itself in its place, which
 * the same `startsWith` accepts.
 */
const GLOB_GUARD_PREFIXES: readonly string[] = [
  "settings",
  ".env.",
  ".op.env.",
  "env.",
  "vault",
  "hooks",
  "shell-hooks-allowlist.json",
];

/** Most candidate paths one reading is judged as before it is judged `log.mutate`. */
const GLOB_GUARD_CANDIDATE_CAP = 4096;
/** Most segments one reading is read as before it is judged `log.mutate`. */
const GLOB_GUARD_SEGMENTS_CAP = 32;
/**
 * Most matcher steps one reading may take, over every segment and name, before
 * it is judged `log.mutate`. A step is one memoized state or one bracket end
 * tried, so the work is bounded whatever the pattern holds.
 */
const GLOB_GUARD_STEP_CAP = 2_000_000;

type GlobToken =
  | { kind: "lit"; ch: string }
  | { kind: "one" }
  | { kind: "run" }
  | { kind: "rest" }
  | { kind: "bracket" }
  | { kind: "set"; chars: string };

/**
 * One path segment of a pattern as an over-approximating token list, and the
 * token indices of its `]` characters. `spans` is true when the segment may
 * stand for more than one directory.
 *
 * - `*` is any run (a run of them is one), `?` any one character.
 * - `[` is EITHER a literal `[` (an unclosed bracket is literal in every shell)
 *   OR one character of any kind, the class ending at ANY later `]`: every
 *   shell ends a class at one of them, so the union holds each shell's parse
 *   (`[!]]`, `[]c]`, `[\]c]`, `[[:alpha:]]`, `[[!Z]]` all included).
 * - `(…)` (zsh groups and qualifiers, bash extglob with its `?*+@!` prefix) and
 *   `<…>` (zsh numeric ranges) are any run.
 * - `#` (zsh extendedglob: zero or more of the atom before it) turns that atom
 *   into a run; `^` (zsh negation) leaves the rest of the segment free. Both,
 *   and braceccl below, only with `options` (the line may set one); otherwise
 *   they are literal characters, as every shell reads them by default.
 * - `{…}` left by brace expansion is zsh's `braceccl`: from the `{` to the last
 *   `}`, a run of the characters inside, a range `a-z` counting every character
 *   between; a range over `/` may make several directories (`spans`).
 */
function globSegmentTokens(segment: string, options = true): { tokens: GlobToken[]; closes: number[]; spans: boolean } {
  const tokens: GlobToken[] = [];
  const closes: number[] = [];
  let spans = false;
  const pushRun = (): void => {
    if (tokens[tokens.length - 1]?.kind !== "run") tokens.push({ kind: "run" });
  };
  const lastClose = segment.lastIndexOf("}");
  for (let at = 0; at < segment.length; at += 1) {
    const ch = segment[at] as string;
    if (ch === "*" || ch === UNREAD_MARK) pushRun();
    else if (ch === "?") tokens.push({ kind: "one" });
    else if (ch === "^" && options) tokens.push({ kind: "rest" });
    else if (ch === "#" && options) {
      tokens.pop();
      pushRun();
    } else if (ch === "(" || ch === "<") {
      const close = ch === "(" ? ")" : ">";
      const previous = segment[at - 1];
      if (ch === "(" && previous !== undefined && "?*+@!".includes(previous) && tokens.length > 0) tokens.pop();
      let depth = 1;
      let end = at + 1;
      for (; end < segment.length && depth > 0; end += 1) {
        if (segment[end] === ch) depth += 1;
        else if (segment[end] === close) depth -= 1;
      }
      pushRun();
      at = end - 1;
    } else if (ch === "{" && options && lastClose > at) {
      const inside = segment.slice(at + 1, lastClose).replace(/[{},]/gu, "");
      const chars = new Set(foldNameExact(inside));
      let wide = false;
      for (let k = 1; k + 1 < inside.length && !wide; k += 1) {
        if (inside[k] !== "-") continue;
        const low = Math.min(inside.charCodeAt(k - 1), inside.charCodeAt(k + 1));
        const high = Math.max(inside.charCodeAt(k - 1), inside.charCodeAt(k + 1));
        if (low <= 0x2f && high >= 0x2f) spans = true;
        // A range wider than ASCII may be any character.
        if (high - low > 0x80) wide = true;
        else for (let code = low; code <= high; code += 1) for (const folded of foldNameExact(String.fromCharCode(code))) chars.add(folded);
      }
      if (wide) pushRun();
      else tokens.push({ kind: "set", chars: [...chars].join("") });
      at = lastClose;
    } else if (ch === "[") {
      tokens.push({ kind: "bracket" });
    } else {
      if (ch === "]") closes.push(tokens.length);
      // The matcher compares one character at a time against the whole name
      // folded first. A character whose fold is not one character (`ß` is
      // `ss`, a ligature two or three letters, a combining mark split off by
      // NFD, an HFS+-ignored code point none) cannot be one token: it is read
      // as any run, which is strict (it may match more, never less).
      const folded = foldNameExact(ch);
      if ([...folded].length === 1) tokens.push({ kind: "lit", ch: folded });
      else pushRun();
    }
  }
  return { tokens, closes, spans };
}

/**
 * Could `tokens` match `name` (case folded)? With `prefix`, could it match some
 * name BEGINNING with `name`: every token can match some text, so reaching the
 * end of `name` anywhere is enough. Memoized; each state and each bracket end
 * tried costs one of `budget.left`, and an exhausted budget answers `null`.
 * Every path consumes a character at least every second token (runs collapse),
 * so the recursion is no deeper than twice the name.
 */
function globTokensMatch(
  pattern: { tokens: readonly GlobToken[]; closes: readonly number[] },
  name: string,
  prefix: boolean,
  budget: { left: number },
): boolean | null {
  const { tokens, closes } = pattern;
  // The whole name folded before it is matched: a fold may change its length.
  // Exact as spelled, as bash matches a pattern without nocaseglob.
  const text = foldNameExact(name);
  const memo = new Map<number, boolean>();
  let exhausted = false;
  const match = (ti: number, si: number): boolean => {
    if (exhausted) return false;
    if (si === text.length && prefix) return true;
    if (ti === tokens.length) return si === text.length;
    const key = ti * (text.length + 1) + si;
    const seen = memo.get(key);
    if (seen !== undefined) return seen;
    if ((budget.left -= 1) < 0) {
      exhausted = true;
      return false;
    }
    const token = tokens[ti] as GlobToken;
    const ch = text[si];
    let result = false;
    switch (token.kind) {
      case "lit":
        result = ch === token.ch && match(ti + 1, si + 1);
        break;
      case "one":
        result = ch !== undefined && match(ti + 1, si + 1);
        break;
      case "run":
        result = match(ti + 1, si) || (ch !== undefined && match(ti, si + 1));
        break;
      case "rest":
        result = true;
        break;
      case "set":
        result = match(ti + 1, si) || (ch !== undefined && token.chars.includes(ch) && match(ti, si + 1));
        break;
      case "bracket":
        if (ch === undefined) break;
        if (ch === "[" && match(ti + 1, si + 1)) {
          result = true;
          break;
        }
        for (const end of closes) {
          if (end <= ti) continue;
          if ((budget.left -= 1) < 0) {
            exhausted = true;
            break;
          }
          if (match(end + 1, si + 1)) {
            result = true;
            break;
          }
        }
        break;
    }
    memo.set(key, result);
    return result;
  };
  const found = match(0, 0);
  return exhausted ? null : found;
}

/** The private-use character an unread part of a word stands as in a spliced pattern ({@link splicedGuardClass}). */
const UNREAD_MARK = "\uE001";
/** A name no guarded-path rule reads: the stand-in for literal text in the spliced reading's check. */
const SPLICED_NEUTRAL = "__neutral__";
/** A character no guarded name holds: a quoted glob character's stand-in in the spliced reading. */
const SPLICED_INERT = "\uE002";
/** Most unread parts one word is read through; past it the word could be any path, and answers `log.mutate`. */
const SPLICED_PARTS_CAP = 8;

/**
 * The unread parts of a word's text: each parameter expansion (`$X`, `${…}`,
 * `$1`, `$?`; a substitution's output and an unread dollar-quote escape are
 * `${…}` placeholders too). `null` when there is none, or when the word has
 * no literal text: every component is unread parts alone, or `.` or `..`
 * (`$OUT`, `$D/$F`, `./$X`, `../$X`), and keeps main's answer for an unknown
 * word. A `.` inside a component is literal text like any other (`.$X` may
 * be `.approval`, `$A.$B` may be `.git`). Otherwise the word with each run of
 * unread parts as one {@link UNREAD_MARK} (`marked`), and as one
 * {@link SUBSTITUTION_SENTINEL} (`asOutputs`, for the `.git` reader), and how
 * many parts it holds. A `$` that opens no expansion is literal, and a `$`
 * at one of `literalAt` (the lexed word's own {@link LexWord.literalDollars},
 * handed in only for that word's own text) is text no guarded name holds
 * ({@link SPLICED_INERT}).
 */
function unreadParts(text: string, literalAt?: readonly number[]): { marked: string; asOutputs: string; parts: number } | null {
  if (!text.includes("$")) return null;
  // The same word is read in every pass over a line (each name and
  // dollar-quote reading, main's rules, the hook's landing pass): the last
  // few answers are remembered (a pure function of the text and positions).
  const literalKey = literalAt === undefined ? "" : literalAt.join(",");
  for (const entry of unreadPartsRecent) if (entry.text === text && entry.literalKey === literalKey) return entry.read;
  const read = unreadPartsOf(text, literalAt);
  unreadPartsRecent.unshift({ text, literalKey, read });
  if (unreadPartsRecent.length > UNREAD_PARTS_RECENT) unreadPartsRecent.pop();
  return read;
}

/** {@link unreadParts}'s last answers, newest first: at most {@link UNREAD_PARTS_RECENT}. */
const unreadPartsRecent: { text: string; literalKey: string; read: { marked: string; asOutputs: string; parts: number } | null }[] = [];
const UNREAD_PARTS_RECENT = 4;

function unreadPartsOf(text: string, literalAt?: readonly number[]): { marked: string; asOutputs: string; parts: number } | null {
  // A word whose dollar quotes ran past their placeholders could be any path.
  if (text.includes(DOLLAR_QUOTE_REST)) return { marked: UNREAD_MARK, asOutputs: SUBSTITUTION_SENTINEL, parts: SPLICED_PARTS_CAP + 1 };
  let marked = "";
  let asOutputs = "";
  let parts = 0;
  let afterPart = false;
  // `literalAt` ascends: the next literal `$` at or after `at`.
  let nextLiteral = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    let end = -1;
    if (char === "$" && literalAt !== undefined) {
      while (nextLiteral < literalAt.length && (literalAt[nextLiteral] as number) < at) nextLiteral += 1;
    }
    if (char === "$" && literalAt !== undefined && literalAt[nextLiteral] === at) {
      // A `$` the shell reads as text (single-quoted, escaped, a dollar
      // quote's). A text no guarded name holds.
      marked += SPLICED_INERT;
      asOutputs += SPLICED_INERT;
      afterPart = false;
      continue;
    }
    if (char === "$") {
      const next = text[at + 1];
      if (next === "{") end = parameterEnd(text, at);
      else if (next !== undefined && /[A-Za-z_]/u.test(next)) {
        end = at + 1;
        while (end + 1 < text.length && /[A-Za-z0-9_]/u.test(text[end + 1] as string)) end += 1;
      } else if (next !== undefined && /[0-9?#*@!$-]/u.test(next)) end = at + 1;
    }
    // The home variables are read as the home, as the organ and credential
    // rows read them (`$HERMES_HOME/workspace/x` is the home's workspace):
    // text here, not an unread part. A default (`${HERMES_HOME:-/x}`,
    // `${HOME-x}`) is the home where the variable is set, as
    // {@link collapseBracedVariables} reads it for those rows; the default's
    // own reading is judged beside ({@link homeDefaultReading}). Any other
    // operator (`${HOME%/*}`, `${HOME:+x}`, `${HOME/x/y}`) is an unread part.
    // A default holding an expansion of its own is an unread part. Only as
    // the word's FIRST component (followed by `/`, or the whole word): an
    // unset HERMES_HOME is empty, so `APPROVAL${HERMES_HOME}.md` is the
    // policy file, and anywhere else a home variable is an unread part
    // (review of b58db9ec, M2).
    const homePlace = at === 0 && (end + 1 === text.length || text[end + 1] === "/");
    const homeOperator = end === -1 || !homePlace ? null : /^\$\{(HOME|HERMES_HOME):?-[^$}]*\}$/u.exec(text.slice(at, end + 1));
    if (homeOperator !== null || (end !== -1 && homePlace && /^\$(?:HOME|HERMES_HOME|\{HOME\}|\{HERMES_HOME\})$/u.test(text.slice(at, end + 1)))) {
      const spelled = homeOperator === null ? text.slice(at, end + 1) : `\${${homeOperator[1] as string}}`;
      marked += spelled;
      asOutputs += spelled;
      afterPart = false;
      at = end;
      continue;
    }
    if (end === -1) {
      marked += char;
      asOutputs += char;
      afterPart = false;
      continue;
    }
    parts += 1;
    // A flag, not `endsWith`: a string built a character at a time is a rope,
    // and reading its end flattens it each time (a 256 KB word took 3 s).
    if (!afterPart) {
      marked += UNREAD_MARK;
      asOutputs += SUBSTITUTION_SENTINEL;
    }
    afterPart = true;
    at = end;
  }
  if (parts === 0) return null;
  // No literal text: every component unread parts alone, or a `.` or `..` step.
  let literal = false;
  for (const component of marked.split("/")) {
    if (component === "." || component === "..") continue;
    for (const char of component) {
      if (char !== UNREAD_MARK) {
        literal = true;
        break;
      }
    }
    if (literal) break;
  }
  if (!literal) return null;
  return { marked, asOutputs, parts };
}

/**
 * The strictest protected class a write target with an UNREAD PART spliced
 * into literal text could reach, or `null` (lead ruling CLAIMS L62568, on
 * review-b's FINDING L61530): `echo x > APPROVAL$E.md` writes the policy file
 * when E is empty, and was a workspace write. Each unread part counts as any
 * text, a `/` included, and the word is matched against every guarded path by
 * the write-target pattern reader ({@link globGuardClass}, the `spliced`
 * reading), through the name fold. {@link splicedCredential} is the same
 * reading for a credential read.
 *
 * The edge: a candidate counts only where the word's literal text takes part
 * in it (see the walk in {@link globGuardClass}). `$D/APPROVAL.md`,
 * `.approval/$F`, `.claude$S/settings.json`, `.appro${x}val/env`,
 * `.github/$W/ci.yml`, `.$X` and `notes-$F.md`'s `APPROVAL.md`-shaped reading
 * do; `$D/notes.md` (as `.approval/notes.md`) and `out/$F` (as
 * `out/APPROVAL.md`) do not, and keep the answer they have: main's for an
 * unknown directory or name. A word with no literal text ({@link unreadParts}:
 * `$OUT`, `$D/$F`, `./$X`) is not read here at all.
 */
function splicedGuardClass(
  word: string,
  protectedPaths: readonly ProtectedPathEntry[],
  budget: { left: number },
  options: boolean,
  live: boolean,
  literalAt?: readonly number[],
  homesAssigned?: ReadonlySet<string>,
): { surface: string | null; also: readonly string[] } {
  // Every class a counted candidate takes, not only the strictest: the plain
  // spelling's class rides beside a stricter one (`.$X/settings.json` may be
  // `.approval/log/settings.json` or `.claude/settings.json`).
  const also = new Set<string>();
  const surface = splicedClass(word, budget, options, live, (path) => protectedPathClass(path, protectedPaths), protectedPaths, "log.mutate", false, also, literalAt, homesAssigned);
  // A word whose literal text and unread parts may join into `.git` (`.$X/hooks/x`)
  // is a git-dir write as well, as {@link splicedNamesGit} reads it alone.
  if (surface !== null) {
    const read = unreadParts(word, literalAt);
    const text = read === null ? null : live ? read.asOutputs : read.asOutputs.replace(/[*?[\]{}()#^<>|]|(?<=.)~/gu, SPLICED_INERT);
    if (read !== null && text !== null && (read.parts > SPLICED_PARTS_CAP || wordJoinsGitAcrossSubstitution(text))) also.add("vcs.history.rewrite");
  }
  return { surface, also: [...also].filter((cls) => cls !== surface) };
}

/**
 * Could a word with an unread part spliced into literal text be a credential
 * file (lead ruling CLAIMS L62542, "for writes AND reads (the credential read
 * too)", and L62568's `.appro${x}val/env`)? `cat .approval/$F` reads the
 * environment map when F is `env`, as `cat .approval/env` does. The reading
 * of {@link splicedGuardClass}, judged by the credential rows
 * ({@link isCredentialPathPlain}); past the parts bound, or where the matcher
 * runs out, it may be one. Where it is one, main's answer for the line joins
 * (the seam), so a line main refuses stays refused. Remembered per text and
 * reading. A glob
 * character in it is text here, as the credential rows read a glob in a read
 * (the hook judges a glob against the listing): only the unread parts are
 * read as any text.
 */
function splicedCredential(word: string, literalAt?: readonly number[]): boolean {
  if (mainRulesOnly || !word.includes("$")) return false;
  return (
    foldedOnlyQuietly(() => {
      // Keyed by which `$` in it are text, too.
      // A long word is not remembered: the memo holds at most
      // SPLICED_CREDENTIAL_MEMO_CAP keys of a bounded size.
      const key = word.length > SPLICED_CREDENTIAL_MEMO_TEXT ? null : `${dollarQuotesKept ? "k" : "d"}${literalAt?.join(",") ?? "-"}|${word}`;
      const known = key === null ? undefined : splicedCredentialMemo.get(key);
      if (known !== undefined) return known;
      const found =
        splicedClass(word, { left: SPLICED_CREDENTIAL_STEP_CAP }, true, false, (path) => (isCredentialPathPlain(path) ? CREDENTIAL_CLASS : null), [], CREDENTIAL_CLASS, true, undefined, literalAt) !== null;
      if (key === null) return found;
      if (splicedCredentialMemo.size >= SPLICED_CREDENTIAL_MEMO_CAP) {
        splicedCredentialMemo.clear();
        splicedCredentialMemoChars = 0;
      }
      splicedCredentialMemo.set(key, found);
      splicedCredentialMemoChars += key.length;
      return found;
    }) === true &&
    // Main's answer for the line joins this one (the seam): the credential
    // tier answers before a command's own rules, and where main refuses the
    // line (`awk '{print $3,…}'` has no rule), the refusal stands.
    (markGlobWriteFired(), true)
  );
}

/** {@link splicedCredential}'s answers by text and reading (it reads no policy and no disk). */
const splicedCredentialMemo = new Map<string, boolean>();
let splicedCredentialMemoChars = 0;

/** For tests: the characters {@link splicedCredentialMemo}'s keys hold now. */
export function splicedCredentialMemoHeld(): number {
  return splicedCredentialMemoChars;
}
/** Most texts {@link splicedCredentialMemo} holds before it starts again. */
const SPLICED_CREDENTIAL_MEMO_CAP = 4096;
/** The longest word {@link splicedCredentialMemo} remembers (its literal positions are shorter). */
const SPLICED_CREDENTIAL_MEMO_TEXT = 4096;
/** Most backslashes a spliced word holds before it could be any path (cost: the judge splits on each). */
const SPLICED_BACKSLASH_CAP = 1024;
/** Matcher steps one credential reading may take; past them the word may be one. */
const SPLICED_CREDENTIAL_STEP_CAP = 200_000;

/**
 * The spliced reading under `judge` (a path's class, or `null`): the
 * strictest class a candidate the word's literal text takes part in has, or
 * `null`. `wide` answers past {@link SPLICED_PARTS_CAP} parts, where the word
 * could be any path, and where the brace groups are too many to expand.
 *
 * Readings, after brace expansion (each word a brace makes is read on its
 * own, so `{x,.github}/$W/ci.yml` is `.github/$W/ci.yml` too): a run of
 * unread parts that fills whole components is any one guarded name or
 * nothing; one inside a component is a `*` there, and, one part at a time,
 * also `*` then a component of its own then `*` (the part holding a `/`).
 */
function splicedClass(
  word: string,
  budget: { left: number },
  options: boolean,
  live: boolean,
  judge: (path: string) => string | null,
  protectedPaths: readonly ProtectedPathEntry[],
  wide: string,
  directoryKeeps = false,
  also?: Set<string>,
  literalAt?: readonly number[],
  homesAssigned?: ReadonlySet<string>,
): string | null {
  let answer = splicedClassOf(word, budget, options, live, judge, protectedPaths, wide, directoryKeeps, also, literalAt);
  const join = (other: string | null): void => {
    if (other !== null) also?.add(other);
    if (other !== null && (answer === null || protectedRank(other) < protectedRank(answer))) answer = other;
  };
  // A home variable's default (`${HOME:-/x}`), read as the home in the first
  // answer, is read as its default too: the strictest of the two answers,
  // every class either reached beside (review of the home-operator reading).
  const defaulted = mainRulesOnly ? null : homeDefaultReading(word);
  if (defaulted !== null) {
    join(
      unreadParts(defaulted) === null
        ? judge(defaulted)
        : splicedClassOf(defaulted, budget, options, live, judge, protectedPaths, wide, directoryKeeps, also),
    );
  }
  // A home variable the line assigns itself, read as the home above, is read
  // as an unread part too, as `$D` is (#709's owed row, S1): the union of the
  // two readings, never one in place of the other.
  const asPart = mainRulesOnly || homesAssigned === undefined ? null : assignedHomeAsPart(word, homesAssigned);
  if (asPart !== null) join(splicedClassOf(asPart, budget, options, live, judge, protectedPaths, wide, directoryKeeps, also));
  return answer;
}

/** The variables the spliced reading takes as a home when they open a word (the list {@link unreadPartsOf} reads). */
const HOME_VARIABLES: readonly string[] = ["HOME", "HERMES_HOME"];

/**
 * The home variables ({@link HOME_VARIABLES}) a line assigns itself in a
 * segment of assignments alone (`HERMES_HOME=.claude;`, `HERMES_HOME=a
 * HOME=b &&`), with the ones a line it sits in assigns (`outer`), as a
 * {@link ClassifierContext} field. A prefix assignment (`HERMES_HOME=. tee
 * $HERMES_HOME/x`) is not one: the shell expands the command's own words
 * before it applies, so that word keeps its answer. Any other binding of a
 * home variable (`export`, `read`, `for`, `${NAME:=…}`) is refused before
 * this reading. Wherever on the line, before or after the word: `$D` is an
 * unread part with no assignment at all, so this reading is never wider than
 * D's. None, no field.
 */
function homesAssignedBare(segments: readonly LexSegment[], outer: ReadonlySet<string> | undefined): { lineAssignedHomes?: ReadonlySet<string> } {
  let names: Set<string> | null = outer === undefined ? null : new Set(outer);
  for (const segment of segments) {
    if (segment.words.length === 0 || !segment.words.every((word) => word.assignment)) continue;
    for (const word of segment.words) {
      const name = assignedName(word.text);
      if (HOME_VARIABLES.includes(name)) (names ??= new Set()).add(name);
    }
  }
  return names === null || names.size === 0 ? {} : { lineAssignedHomes: names };
}

/**
 * A word that opens with a home variable the line assigns (`$HERMES_HOME/x`,
 * `${HERMES_HOME}/x`, `${HERMES_HOME:-d}/x`, as the word's first component:
 * the place {@link unreadPartsOf} reads as the home) with that variable as an
 * unread part, the way `$D/x` is read, or `null`. The line's value may not be
 * what the operator set, so the word is any path that ends as it does: the
 * spliced reading of an unread part (#709).
 */
function assignedHomeAsPart(word: string, homes: ReadonlySet<string>): string | null {
  if (!word.startsWith("$")) return null;
  const opening = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(?::?-[^$}]*)?\}|([A-Za-z_][A-Za-z0-9_]*))(?=\/|$)/u.exec(word);
  const name = opening?.[1] ?? opening?.[2];
  if (opening === null || name === undefined || !homes.has(name)) return null;
  return `${SUBSTITUTION_SENTINEL}${word.slice(opening[0].length)}`;
}

/**
 * The word with each home variable's default (`${HOME:-w}`, `${HOME-w}`,
 * `HERMES_HOME` the same) replaced by its default text `w`, or `null` when it
 * has none. A default holding a `}` or a `$` is not read here (it stays the
 * home, and its own expansions are judged as the word's other readings).
 */
function homeDefaultReading(word: string): string | null {
  if (!word.includes("HOME")) return null;
  const read = word.replace(/\$\{(?:HOME|HERMES_HOME):?-([^}$]*)\}/gu, (_, value: string) => value);
  return read === word ? null : read;
}

function splicedClassOf(
  word: string,
  budget: { left: number },
  options: boolean,
  live: boolean,
  judge: (path: string) => string | null,
  protectedPaths: readonly ProtectedPathEntry[],
  wide: string,
  directoryKeeps = false,
  also?: Set<string>,
  literalAt?: readonly number[],
): string | null {
  // Off in main's passes, as {@link splicedNamesGit} is.
  if (mainRulesOnly) return null;
  const read = unreadParts(word, literalAt);
  if (read === null) return null;
  if (read.parts > SPLICED_PARTS_CAP) return wide;
  // Past the pattern reader's segments bound the word could be any path. The
  // judge also reads a `\` as a separator, and each candidate costs it a walk
  // of every segment (`tee $a'a\qa\q…'`, 33,000 of them): past
  // {@link SPLICED_BACKSLASH_CAP} of them, too.
  let slashes = 0;
  let backslashes = 0;
  for (const char of read.marked) {
    if (char === "/") slashes += 1;
    else if (char === "\\") backslashes += 1;
  }
  if (slashes >= GLOB_GUARD_SEGMENTS_CAP || backslashes >= SPLICED_BACKSLASH_CAP) return wide;
  // A word the shell does not glob (every glob character in it quoted, as in
  // `"$f[1,4]/out"`) has those characters as text: no guarded name holds one,
  // so each stands as a character that matches nothing guarded. A word it may
  // glob keeps them as patterns, as the glob reading does, and its brace
  // groups are expanded first (automated security review of the spliced
  // reading, b: the `/` reading was skipped beside a brace).
  const literal = live ? read.marked : read.marked.replace(/[*?[\]{}()#^<>|]|(?<=.)~/gu, SPLICED_INERT);
  const expansions = braceCandidates(literal);
  if (expansions === null) return wide;
  let strictest: string | null = null;
  for (const expansion of new Set(expansions)) {
    const pieces = expansion.split(UNREAD_MARK);
    if (pieces.length < 2) continue;
    // Which marks sit inside a component (literal text beside them in it).
    const inside: number[] = [];
    for (let at = 0; at + 1 < pieces.length; at += 1) {
      const before = pieces[at] as string;
      const after = pieces[at + 1] as string;
      const whole = (before.length === 0 || before.endsWith("/")) && (after.length === 0 || after.startsWith("/"));
      if (!whole) inside.push(at);
    }
    // The part at `slashed` holding a `/`: the literal text before it ends a
    // component, a component of the part's own stands between, and the text
    // after it begins one (on a side with no literal text beside it, no piece).
    const slashedMark = (at: number): string => {
      const before = pieces[at] as string;
      const after = pieces[at + 1] as string;
      const left = before.length === 0 || before.endsWith("/") ? "" : `${UNREAD_MARK}/`;
      const right = after.length === 0 || after.startsWith("/") ? "" : `/${UNREAD_MARK}`;
      return `${left}${UNREAD_MARK}${right}`;
    };
    const reading = (slashed: number): string =>
      pieces.reduce((out, piece, at) => (at === 0 ? piece : `${out}${at - 1 === slashed ? slashedMark(at - 1) : UNREAD_MARK}${piece}`), "");
    // A wholly unread directory: every component before the word's last, as
    // written, is unread parts, `.` or `..` alone (`$D/x`, `./$D/x`).
    const components = expansion.split("/");
    const directory = components.slice(0, -1);
    const unreadDirectory =
      directory.some((component) => component.includes(UNREAD_MARK)) &&
      directory.every((component) => component === "." || component === ".." || component.replaceAll(UNREAD_MARK, "").length === 0);
    // A credential read under a wholly unread directory (`cat $D/env`) keeps
    // main's answer: the hook already judges that tail by its name
    // (`credential-path-resolved`), and the pure answer is main's, as `echo x
    // > $D/env` keeps it.
    if (directoryKeeps && unreadDirectory) continue;
    for (const slashed of [-1, ...inside]) {
      // The folded reading's alone, and quietly: the guarded names it walks fold
      // (`APPROVAL.md`), and a word whose own names do not fold keeps its one
      // name reading; an equal claim it meets still counts. Main's answer, as
      // spelled, has no spliced reading.
      // Equal claims a candidate meets are each taken here, the walk once per
      // claim, never by turning the whole line ({@link eachEqualClaim}).
      const founds = foldedOnlyQuietly(() =>
        eachEqualClaim(() => globGuardClass(reading(slashed), protectedPaths, budget, options, undefined, { unreadDirectory, judge, also })),
      );
      for (const found of founds ?? []) {
        if (found !== null && (strictest === null || protectedRank(found) < protectedRank(strictest))) strictest = found;
      }
      if (strictest === "log.mutate" && also === undefined) return strictest;
    }
  }
  return strictest;
}

/**
 * What a write-target pattern this reader cannot finish (past a cap, the step
 * budget, a placeholder) may name: the log and the gate's own organs, each
 * judged (#682's cap rule; review-b N1 and codex's M1 at bcb1be08). A policy
 * may hold `log.mutate` looser than `policy.core` (it is unlisted in
 * `approval init`'s policy), so the log alone is not the strict answer.
 */
const GLOB_GUARD_UNKNOWN: readonly string[] = ["log.mutate", "policy.core"];

/**
 * What a write-target pattern this reader cannot finish may name, under one
 * policy's routes (build-1's M2 at 64c43399, lead ruling L62483): the log and
 * the gate's organs ({@link GLOB_GUARD_UNKNOWN}), and the class of every other
 * guarded name such a pattern could match: the instructions and release files
 * (`policy.edit`), each organ folder's contents ({@link FOLDER_CONTENTS}: the
 * workflows, which a policy may route to `policy.edit.ci`; Hermes' scripts,
 * `cron.manage`) and each of the policy's own entries (`SPEC.md` routed to
 * `policy.edit.spec`, `.claude/agents/` to its class). Past a cap no candidate
 * was judged, so every class one could have named is judged. Kept per entry
 * list.
 */
function globGuardUnknown(protectedPaths: readonly ProtectedPathEntry[]): readonly string[] {
  // The answer depends on the reading it is asked in, not on the entries
  // alone (automated security review of 16426b38): as spelled, entries tied on
  // one path answer with the first declared only, and the folded reading
  // takes each; main's pass and the organ-verb rule change what a folder
  // claims. One memo per reading, so no reading reuses another's answer.
  const mode = `${namesReadAsSpelled() ? "spelled" : "folded"}|${mainRulesOnly ? "main" : "all"}|${organVerbs ? "verbs" : "released"}`;
  let memo = GLOB_GUARD_UNKNOWN_MEMO.get(mode);
  if (memo === undefined) {
    memo = new WeakMap();
    GLOB_GUARD_UNKNOWN_MEMO.set(mode, memo);
  }
  const known = memo.get(protectedPaths);
  if (known !== undefined) return known;
  const paths = [...CORE_FILENAMES, ...PROTECTED_FILENAMES];
  for (const [folder, tails] of Object.entries(FOLDER_CONTENTS)) for (const tail of tails) paths.push(`${folder}/${tail}`);
  for (const raw of protectedPaths) {
    const entry = parseProtectedEntry(raw);
    if (entry !== null) paths.push(`${entry.segments.join("/")}${entry.directory ? "/x" : ""}`);
  }
  const out = [...GLOB_GUARD_UNKNOWN];
  // protectedPathClasses joins each path's readings itself (its folded answer
  // holds its as-spelled one), so a name of the list that folds is no reason
  // to read the caller's whole line again as spelled: the list leaves the
  // caller's reading as it found it, as a memo hit always did (build-1's
  // VERDICT on A682 queue red 3). A line whose own names diverge still does.
  apartFromCallerReading(() => {
    for (const path of paths) for (const cls of protectedPathClasses(path, protectedPaths)) if (!out.includes(cls)) out.push(cls);
  });
  memo.set(protectedPaths, out);
  return out;
}

/** {@link globGuardUnknown}'s answers, one memo per reading (a handful of keys). */
const GLOB_GUARD_UNKNOWN_MEMO = new Map<string, WeakMap<readonly ProtectedPathEntry[], readonly string[]>>();

/**
 * Most candidate paths one word's expansions are walked over together. Each
 * expansion is judged on its own (build-1's M2 at 64c43399: one expansion past
 * a cap no longer ends the word), so this bounds the walk of a word of many
 * expansions; an expansion past it is judged unknown, as one past its own cap.
 */
const GLOB_GUARD_WALK_CAP = 16 * GLOB_GUARD_CANDIDATE_CAP;

/**
 * Every protected class a write-target pattern could reach, empty when no
 * guarded path is within its reach (`out/*.log`). FAIL CLOSED.
 *
 * The reading is brace-expanded first ({@link braceCandidates}; a group too
 * large to expand is `policy.core`, as {@link protectedPathClass} answers it).
 * A `~` after the first character may be zsh's exclusion, which drops the rest
 * of the pattern, so the reading cut there is judged as well. Each expansion is
 * split into segments, and each segment stands for a set of names:
 *
 * - a segment with no construct: itself, and any guarded name equal to it with
 *   case folded (a case-folding volume, `nocaseglob`);
 * - a segment holding a variable and no construct: itself, as
 *   {@link protectedPathClass} reads every variable;
 * - a pattern segment: itself, and every guarded name or prefix
 *   ({@link GLOB_GUARD_NAMES}, {@link GLOB_GUARD_PREFIXES}, and the segments of
 *   the policy's own entries) its tokens could match;
 * - a segment that may stand for SEVERAL directories (a whole `**` or `***`
 *   component; a variable beside a construct, whose value may hold a `/`; a
 *   `braceccl` range over `/`): nothing, any one name, or any two names.
 *
 * Every combination is a candidate path, judged by {@link protectedPathClass};
 * every class a candidate names is returned, each judged by the policy (#682's
 * reader; review-b N1 at bcb1be08: the classifier's rank is not a policy's
 * order). More combinations than {@link GLOB_GUARD_CANDIDATE_CAP}, more
 * segments than {@link GLOB_GUARD_SEGMENTS_CAP}, more matcher steps than
 * {@link GLOB_GUARD_STEP_CAP} (one budget over every reading of a word), a
 * reading that already holds {@link PARAMETER_MARK}, or a placeholder that
 * cannot be restored, adds {@link globGuardUnknown}: a pattern that wide
 * could name the log, the gate's organs or any other guarded name. A cap
 * applies to one brace expansion at a time, and the word's other expansions
 * are still walked (build-1's M2 at 64c43399), {@link GLOB_GUARD_WALK_CAP}
 * candidates over all of them.
 */
function globGuardClasses(
  word: string,
  protectedPaths: readonly ProtectedPathEntry[],
  budget: { left: number } = { left: GLOB_GUARD_STEP_CAP },
  options = false,
  disk?: GlobDisk,
): readonly string[] {
  // zsh's extendedglob forms (`#`, `^`, the `~` exclusion) and braceccl need an
  // option; with none possibly set on the line they are literal text (lead
  // ruling L60846; review-b S2: `rm -f *~` is the files ending in `~`).
  if (word.includes(PARAMETER_MARK)) return globGuardUnknown(protectedPaths);
  const extraNames = protectedPaths.flatMap((entry) => parseProtectedEntry(entry)?.segments ?? []);
  const names = [...new Set([...GLOB_GUARD_NAMES, ...extraNames])];
  const words = [word];
  if (options) for (let at = 1; at < word.length; at += 1) if (word[at] === "~") words.push(word.slice(0, at));
  // Every class a candidate names (#682's reader; review-b N1 and codex's M1
  // at bcb1be08): the classifier's rank is not a policy's order, so a
  // candidate naming a class below another's is judged too. The walk goes on
  // past `log.mutate`; the caps and the step budget bound it.
  const found: string[] = [];
  const consider = (surface: string | null): boolean => {
    if (surface !== null && !found.includes(surface)) found.push(surface);
    return false;
  };
  // An expansion this reader cannot finish (past a cap, the step budget, a
  // placeholder it cannot restore) adds every class a guarded name it could
  // match carries, and the walk goes on to the word's other expansions
  // (build-1's M2 at 64c43399: `tee {*/*/*/x,CLAUDE.m?}` writes CLAUDE.md
  // whatever the first expansion names).
  const unknown = (): void => {
    for (const cls of globGuardUnknown(protectedPaths)) consider(cls);
  };
  // Candidates walked over every expansion, against GLOB_GUARD_WALK_CAP.
  let walked = 0;
  for (const each of words) {
    const expansions = braceCandidates(each);
    if (expansions === null) {
      consider("policy.core");
      continue;
    }
    for (const expansion of expansions) {
      const masked = maskParameters(expansion);
      let lost = false;
      const unmask = (path: string): string =>
        path.replace(new RegExp(`\\$${PARAMETER_MARK}(\\d+)${PARAMETER_MARK}`, "gu"), (_, index: string) => {
          const held = masked.held[Number(index)];
          if (held === undefined) lost = true;
          return held ?? "";
        });
      const segments = masked.text.split("/");
      // Past the segment cap, or with the line's step budget already spent
      // (each name tried would fail at once), the expansion is unknown.
      if (segments.length > GLOB_GUARD_SEGMENTS_CAP || budget.left < 0) {
        unknown();
        continue;
      }
      // The caller's listing of the directory a prefix names, or `undefined`.
      const listingFor = (prefix: readonly string[]): readonly string[] | undefined => {
        if (disk === undefined || disk.listingsOk === false) return undefined;
        const dir = globListingDir(prefix, disk);
        if (dir === null) return undefined;
        disk.collect?.add(dir);
        return diskListing(disk, dir, true);
      };
      // Dot matching (lead ruling, CLAIMS L61492 and L61497): bash's dotglob
      // and zsh's globdots may be set in the user's own profile, where no
      // setter on the line shows, so a pattern is read with dot-names matched
      // as well as hidden, and the stricter reading answers. Matched, a `*`,
      // `?` or class at a segment's start reaches every dot-name but `.` and
      // `..`, which no option lets them match; an explicit leading `.` (or a
      // leading group or `.` class) reaches those too, as does any segment on
      // a line that may set options (as before). The dot-matched reading
      // holds every candidate the hidden one does, so it alone is judged.
      const notDots = names.filter((name) => name !== "." && name !== "..");
      const spanning = (segment: string, dotted: boolean): string[][] => {
        const pool = dotted ? names : notDots;
        const out: string[][] = [[], [segment]];
        for (const first of pool) {
          out.push([first]);
          for (const second of pool) out.push([first, second]);
        }
        return out;
      };
      let exhausted = false;
      // GLOB-WRITE (L61167): the first component holding a construct is matched
      // against what is THERE when the caller listed its directory.
      let firstGlobSeen = false;
      const choices: string[][][] = segments.map((segment, index) => {
        const listing = firstGlobSeen || !hasGlobConstruct(segment) ? undefined : listingFor(segments.slice(0, index));
        if (hasGlobConstruct(segment)) firstGlobSeen = true;
        if (segment.length === 0) return [[segment]];
        // globstar and zsh's `**/` descend into dot-directories only with dot
        // matching on; a variable's value and a braceccl range are literal text,
        // which may hold a dot-name.
        if (segment === "**" || segment === "***") return spanning(segment, options);
        const glob = hasGlobConstruct(segment.split(PARAMETER_MARK).join(""));
        if (segment.includes("$")) return glob ? spanning(segment, true) : [[segment]];
        const pattern = globSegmentTokens(segment, options);
        if (pattern.spans) return spanning(segment, true);
        // An explicit leading `.`, a leading group (zsh `(.a|b)`, bash
        // extglob `!(x)`, which matches a dot-name), or a leading braceccl
        // class holding `.` may reach a dot-name with no option set.
        const first = pattern.tokens[0];
        const dotted =
          options ||
          /^[.(]|^[!@?*+]\(/u.test(segment) ||
          (first?.kind === "set" && first.chars.includes("."));
        const test = (name: string, prefix: boolean): boolean => {
          const hit = globTokensMatch(pattern, name, prefix, budget);
          if (hit === null) exhausted = true;
          return hit !== false;
        };
        if (listing !== undefined) {
          // The names the directory holds that the pattern could match, each
          // also under any guarded spelling equal to it with case folded
          // (`apprOVAL.MD` is the policy file on a case-insensitive volume).
          // No match: the pattern names no file there, so no candidate.
          const listed: string[][] = [];
          // A listing never holds `.` or `..`; every name in it is read, dot-names too.
          const present = dotted ? [...listing, ".", ".."] : listing;
          for (const name of present) {
            if (!test(name, false)) continue;
            listed.push([name]);
            for (const guard of names) if (guard !== name && sameGuardedName(guard, name)) listed.push([guard]);
          }
          return listed;
        }
        const out: string[][] = [[segment]];
        for (const name of dotted ? names : notDots) if (name !== segment && test(name, false)) out.push([name]);
        for (const name of GLOB_GUARD_PREFIXES) if (test(name, true)) out.push([name]);
        return out;
      });
      let total = 1;
      for (const choice of choices) total *= choice.length;
      if (exhausted || total > GLOB_GUARD_CANDIDATE_CAP || walked + total > GLOB_GUARD_WALK_CAP) {
        unknown();
        continue;
      }
      walked += total;
      const walk = (index: number, parts: string[]): boolean => {
        if (index === choices.length) {
          const path = unmask(parts.join("/"));
          if (lost) {
            unknown();
            return false;
          }
          return consider(protectedPathClass(path, protectedPaths));
        }
        for (const choice of choices[index] as string[][]) {
          if (walk(index + 1, [...parts, ...choice])) return true;
        }
        return false;
      };
      walk(0, []);
    }
  }
  return found;
}

/**
 * The strictest protected class a write-target pattern could reach, or `null`
 * when no guarded path is within its reach (`out/*.log`). FAIL CLOSED.
 *
 * Merged beside #682's {@link globGuardClasses} (build-5's merge of main
 * 2ac58ec5): the write-target pattern reading itself is that reader's, which
 * returns every class and adds {@link globGuardUnknown} past its caps. This
 * one is kept as #709 made it for the SPLICED reading alone
 * ({@link splicedClass}, `spliced` set, `also` gathering every class), so an
 * unread part's answers are #709's to the byte.
 *
 * The reading is brace-expanded first ({@link braceCandidates}; a group too
 * large to expand is `policy.core`, as {@link protectedPathClass} answers it).
 * A `~` after the first character may be zsh's exclusion, which drops the rest
 * of the pattern, so the reading cut there is judged as well. Each expansion is
 * split into segments, and each segment stands for a set of names:
 *
 * - a segment with no construct: itself, and any guarded name equal to it with
 *   case folded (a case-folding volume, `nocaseglob`);
 * - a segment holding a variable and no construct: itself, as
 *   {@link protectedPathClass} reads every variable;
 * - a pattern segment: itself, and every guarded name or prefix
 *   ({@link GLOB_GUARD_NAMES}, {@link GLOB_GUARD_PREFIXES}, and the segments of
 *   the policy's own entries) its tokens could match;
 * - a segment that may stand for SEVERAL directories (a whole `**` or `***`
 *   component; a variable beside a construct, whose value may hold a `/`; a
 *   `braceccl` range over `/`): nothing, any one name, or any two names.
 *
 * Every combination is a candidate path, judged by {@link protectedPathClass};
 * the strictest answers. More combinations than
 * {@link GLOB_GUARD_CANDIDATE_CAP}, more segments than
 * {@link GLOB_GUARD_SEGMENTS_CAP}, more matcher steps than
 * {@link GLOB_GUARD_STEP_CAP} (one budget over every reading of a word), a reading that already holds
 * {@link PARAMETER_MARK}, or a placeholder that cannot be restored, is the
 * strictest class there is, `log.mutate`: a pattern that wide could name the
 * log.
 */
function globGuardClass(
  word: string,
  protectedPaths: readonly ProtectedPathEntry[],
  budget: { left: number } = { left: GLOB_GUARD_STEP_CAP },
  options = false,
  disk?: GlobDisk,
  spliced: false | { unreadDirectory: boolean; judge: (path: string) => string | null; also?: Set<string> | undefined } = false,
): string | null {
  // zsh's extendedglob forms (`#`, `^`, the `~` exclusion) and braceccl need an
  // option; with none possibly set on the line they are literal text (lead
  // ruling L60846; review-b S2: `rm -f *~` is the files ending in `~`).
  if (word.includes(PARAMETER_MARK)) return "log.mutate";
  const extraNames = protectedPaths.flatMap((entry) => parseProtectedEntry(entry)?.segments ?? []);
  const names = [...new Set([...GLOB_GUARD_NAMES, ...extraNames])];
  const words = [word];
  if (options) for (let at = 1; at < word.length; at += 1) if (word[at] === "~") words.push(word.slice(0, at));
  let strictest: string | null = null;
  // Spliced with `also`: every class is gathered, so the walk does not stop at the log.
  const gather = spliced === false ? undefined : spliced.also;
  const consider = (surface: string | null): boolean => {
    if (surface !== null && (strictest === null || protectedRank(surface) < protectedRank(strictest))) strictest = surface;
    if (surface !== null) gather?.add(surface);
    return strictest === "log.mutate" && gather === undefined;
  };
  for (const each of words) {
    const expansions = braceCandidates(each);
    if (expansions === null) {
      if (consider("policy.core")) return strictest;
      continue;
    }
    for (const expansion of expansions) {
      const masked = maskParameters(expansion);
      let lost = false;
      const unmask = (path: string): string =>
        path.replace(new RegExp(`\\$${PARAMETER_MARK}(\\d+)${PARAMETER_MARK}`, "gu"), (_, index: string) => {
          const held = masked.held[Number(index)];
          if (held === undefined) lost = true;
          return held ?? "";
        });
      const segments = masked.text.split("/");
      if (segments.length > GLOB_GUARD_SEGMENTS_CAP) return "log.mutate";
      // The caller's listing of the directory a prefix names, or `undefined`.
      const listingFor = (prefix: readonly string[]): readonly string[] | undefined => {
        if (disk === undefined || disk.listingsOk === false) return undefined;
        const dir = globListingDir(prefix, disk);
        if (dir === null) return undefined;
        disk.collect?.add(dir);
        return diskListing(disk, dir, true);
      };
      // Dot matching (lead ruling, CLAIMS L61492 and L61497): bash's dotglob
      // and zsh's globdots may be set in the user's own profile, where no
      // setter on the line shows, so a pattern is read with dot-names matched
      // as well as hidden, and the stricter reading answers. Matched, a `*`,
      // `?` or class at a segment's start reaches every dot-name but `.` and
      // `..`, which no option lets them match; an explicit leading `.` (or a
      // leading group or `.` class) reaches those too, as does any segment on
      // a line that may set options (as before). The dot-matched reading
      // holds every candidate the hidden one does, so it alone is judged.
      const notDots = names.filter((name) => name !== "." && name !== "..");
      const spanning = (segment: string, dotted: boolean): string[][] => {
        const pool = dotted ? names : notDots;
        const out: string[][] = [[], [segment]];
        for (const first of pool) {
          out.push([first]);
          for (const second of pool) out.push([first, second]);
        }
        return out;
      };
      let exhausted = false;
      // GLOB-WRITE (L61167): the first component holding a construct is matched
      // against what is THERE when the caller listed its directory.
      let firstGlobSeen = false;
      const choices: string[][][] = segments.map((segment, index) => {
        // A component made only of unread parts ({@link splicedGuardClass}):
        // nothing, or any one guarded name. Its value is no pattern, and the
        // disk does not bound it.
        if (spliced !== false && segment.includes(UNREAD_MARK) && segment.replaceAll(UNREAD_MARK, "").length === 0) {
          return [[], ...names.map((name) => [name])];
        }
        const listing = firstGlobSeen || !hasGlobConstruct(segment) ? undefined : listingFor(segments.slice(0, index));
        if (hasGlobConstruct(segment)) firstGlobSeen = true;
        if (segment.length === 0) return [[segment]];
        // globstar and zsh's `**/` descend into dot-directories only with dot
        // matching on; a variable's value and a braceccl range are literal text,
        // which may hold a dot-name.
        if (segment === "**" || segment === "***") return spanning(segment, options);
        const glob = hasGlobConstruct(segment.split(PARAMETER_MARK).join(""));
        // Spliced, every parameter is already a mark ({@link unreadParts}): a
        // `$` left in the text is text.
        if (spliced === false && segment.includes("$")) return glob ? spanning(segment, true) : [[segment]];
        const pattern = globSegmentTokens(segment, options);
        if (pattern.spans) return spanning(segment, true);
        // An explicit leading `.`, a leading group (zsh `(.a|b)`, bash
        // extglob `!(x)`, which matches a dot-name), or a leading braceccl
        // class holding `.` may reach a dot-name with no option set.
        const first = pattern.tokens[0];
        const dotted =
          options ||
          /^[.(]|^[!@?*+]\(/u.test(segment) ||
          (first?.kind === "set" && first.chars.includes(".")) ||
          segment.includes(UNREAD_MARK);
        const test = (name: string, prefix: boolean): boolean => {
          const hit = globTokensMatch(pattern, name, prefix, budget);
          if (hit === null) exhausted = true;
          return hit !== false;
        };
        if (listing !== undefined) {
          // The names the directory holds that the pattern could match, each
          // also under any guarded spelling equal to it with case folded
          // (`apprOVAL.MD` is the policy file on a case-insensitive volume).
          // No match: the pattern names no file there, so no candidate.
          const listed: string[][] = [];
          // A listing never holds `.` or `..`; every name in it is read, dot-names too.
          const present = dotted ? [...listing, ".", ".."] : listing;
          for (const name of present) {
            if (!test(name, false)) continue;
            listed.push([name]);
            for (const guard of names) if (guard !== name && sameGuardedName(guard, name)) listed.push([guard]);
          }
          return listed;
        }
        const out: string[][] = [[segment]];
        for (const name of dotted ? names : notDots) if (name !== segment && test(name, false)) out.push([name]);
        // Spliced: a component opening with an unread part reaches a name
        // BEGINNING with a guarded prefix (`.env.`, `settings`, `vault`)
        // through that part alone, unless its literal text opens the name
        // with the part empty: only that reading takes part.
        const opening = spliced !== false && segment.startsWith(UNREAD_MARK) ? globSegmentTokens(segment.replace(/^\uE001+/u, ""), options) : pattern;
        for (const name of GLOB_GUARD_PREFIXES) {
          const hit = globTokensMatch(opening, name, true, budget);
          if (hit === null) exhausted = true;
          if (hit !== false) out.push([name]);
        }
        return out;
      });
      if (exhausted) return "log.mutate";
      let total = 1;
      for (const choice of choices) total *= choice.length;
      // Spliced: an unread part that is the whole LAST component may hold a
      // `/` as well (`.claude/$F` as `.claude/hooks/x.sh`): nothing, one or
      // two guarded names there. Only a component of unread marks alone (a
      // `$` that opens no parameter is text, never a mark). Past the
      // candidate bound the word fails closed below, never the one-name
      // reading.
      const tail = segments.length - 1;
      if (spliced !== false && tail > 0 && (segments[tail] as string).includes(UNREAD_MARK) && (segments[tail] as string).replaceAll(UNREAD_MARK, "").length === 0) {
        // Two names are two real names: a `..` that climbs out of the literal
        // directory and back down is the reading of `..` the text does not
        // follow (as {@link credentialSegmentsAsWrittenOrResolved} reads one
        // the line spells), not a part's own.
        const spans: string[][] = [[], ...names.map((name) => [name]), ...notDots.flatMap((first) => notDots.map((second) => [first, second]))];
        total = (total / (choices[tail] as string[][]).length) * spans.length;
        choices[tail] = spans;
      }
      if (total > GLOB_GUARD_CANDIDATE_CAP) return "log.mutate";
      // Spliced (lead ruling CLAIMS L62568): a candidate counts only where the
      // word's LITERAL text takes part in it. The same candidate with every
      // component that holds literal text replaced by a name no rule guards is
      // judged too, and when that is as strict, the class came from the
      // unread parts alone (`$D/notes.md` as `.approval/notes.md`, `out/$F` as
      // `out/APPROVAL.md`), which a word with no literal text would reach as
      // well: main's answer for an unknown word stands there. A component of
      // only `.` or `..` is a step, not literal text; any other `.` is.
      // Where the word's directory is WHOLLY unread (`$D/tail`), the tail is
      // its only literal text, so this same test asks the tail to end a
      // guarded path by name, as the brief's edge has it (`$D/APPROVAL.md`,
      // `$D/settings.json` count; `$D/env` as `.approval/env` comes from the
      // directory the unread part names, not the tail). A directory with
      // literal text in it (`.github/$W/ci.yml`) is read as any other part.
      // (A second test of the tail alone was the same path, and is gone: the
      // second lane's B3, 16,660 probes, no difference.)
      const judge = spliced === false ? (path: string): string | null => protectedPathClass(path, protectedPaths) : spliced.judge;
      const bearing = segments.map(
        (segment) => spliced !== false && segment !== "." && segment !== ".." && segment.replaceAll(UNREAD_MARK, "").length > 0,
      );
      const lighterWithout = (found: string, path: string): boolean => {
        const without = judge(path);
        return without === null || protectedRank(without) > protectedRank(found);
      };
      const walk = (index: number, parts: string[], neutral: string[]): boolean => {
        if (index === choices.length) {
          const path = unmask(parts.join("/"));
          if (lost) return consider("log.mutate");
          const found = judge(path);
          if (spliced !== false && found !== null) {
            if (!lighterWithout(found, neutral.join("/"))) return false;
            // A candidate inside a `.git` is a write to git's own files, as
            // the plain spelling's git-dir rule reads it: that class rides beside.
            if (gather !== undefined && path.split("/").includes(".git")) gather.add("vcs.history.rewrite");
          }
          return consider(found);
        }
        for (const choice of choices[index] as string[][]) {
          const stand = bearing[index] === true ? choice.map(() => SPLICED_NEUTRAL) : choice;
          if (walk(index + 1, [...parts, ...choice], [...neutral, ...stand])) return true;
        }
        return false;
      };
      if (walk(0, [], [])) return strictest;
    }
  }
  return strictest;
}

/**
 * The protected word that answers for a list of words, and every OTHER
 * protected class a word of the list takes (`others`, each with the first
 * word that takes it). `tee design/x .github/workflows/ci.yml` writes two
 * files, and one class answered for both: under a policy that holds the
 * second class the stricter, the workflow was written on the first one's
 * terms. The classifier's precedence is not a policy's order, so the other
 * classes are reported beside the answer and the gate judges each. Reported
 * by the folded name reading only (`name-fold.ts`): as spelled `others` is
 * empty and the answer is exactly what it was.
 */
interface ProtectedHit {
  surface: string;
  path: string;
  others: readonly { surface: string; path: string }[];
}

/**
 * The positional answer and the redirect-fed one, as one answer: the stricter
 * rank wins, the positional on equal rank, and the other one (with both
 * lists' other classes) rides in `others`.
 */
function strongerProtected(named: ProtectedHit | null, fed: ProtectedHit | null): ProtectedHit | null {
  const first = fed === null || (named !== null && protectedRank(named.surface) <= protectedRank(fed.surface)) ? named : fed;
  if (first === null) return null;
  const second = first === named ? fed : named;
  if (second === null) return first;
  return {
    surface: first.surface,
    path: first.path,
    others: foldedOnly(() => distinctOthers(first.surface, [...first.others, second, ...second.others])),
  };
}

/** `hits` without repeats of a class, and without `answer`'s. */
function distinctOthers(
  answer: string,
  hits: readonly { surface: string; path: string }[],
): { surface: string; path: string }[] {
  const out: { surface: string; path: string }[] = [];
  for (const hit of hits) {
    if (hit.surface === answer || out.some((have) => have.surface === hit.surface)) continue;
    out.push({ surface: hit.surface, path: hit.path });
  }
  return out;
}

/**
 * The `more` field of a segment's protected answer: every other protected
 * class its targets take, as `protected-path` entries (or `rule`'s). Empty
 * as spelled, and `{}` when there is none, so an answer with one class is
 * the object it always was.
 */
function besideProtected(
  answer: string,
  hits: readonly ({ surface: string; path: string; others?: readonly { surface: string; path: string }[] } | null)[],
  rule = "protected-path",
  further: readonly ProtectedBeside[] = [],
): { more?: ProtectedBeside[] } {
  const more = foldedOnly(() => {
    const flat: { surface: string; path: string }[] = [];
    for (const hit of hits) if (hit !== null) flat.push(hit, ...(hit.others ?? []));
    const out: ProtectedBeside[] = distinctOthers(answer, flat).map((hit) => ({ class: hit.surface, rule, path: hit.path }));
    for (const entry of further) {
      if (entry.class !== answer && !out.some((have) => have.class === entry.class)) out.push(entry);
    }
    return out;
  });
  return more.length === 0 ? {} : { more: [...more] };
}

/**
 * The protected classes a segment's answer reports, as `more` entries: the
 * answer itself where it is a protected path's class, then its own `more`. A
 * credential answer carries the classes of the segment's protected targets
 * in its `more` (the credential tier in {@link classifySegment}), and hands
 * those on. Nothing for a refusal or for any other answer.
 */
function protectedBeside(answer: SegmentOutcome): ProtectedBeside[] {
  if (!answer.ok) return [];
  const own: ProtectedBeside[] = PROTECTED_ANSWER_RULES.has(answer.rule)
    ? [{ class: answer.class, rule: answer.rule, ...(answer.path === undefined ? {} : { path: answer.path }) }]
    : [];
  return [...own, ...(answer.more ?? [])];
}

/** The rules under which a segment's answer is a protected path's class. */
const PROTECTED_ANSWER_RULES: ReadonlySet<string> = new Set([
  "redirect-protected",
  "protected-path",
  "copy-target-unknown",
  "fetch-output-unknown",
]);

/**
 * The rules whose commands RUN CODE THIS RUNTIME DID NOT AUTHOR (APRV-193).
 *
 * Rule ids rather than classes, because the class does not separate them: `npm
 * test`, `node build.mjs`, `tsc` and `mkdir` all resolve to
 * `files.write.workspace`, and only the first three execute a file an agent may
 * have written a minute ago. That is the whole distinction laundering turns on
 * — the command's NAME stops describing its effect exactly when the effect is
 * in a file the name does not mention — so it is drawn here, once, where a
 * future rule's author will see it.
 *
 * Read by `APPROVAL_HOOK_REQUIRE_SANDBOX` (`src/cli/hook.ts`) and by nothing
 * else. It grants nothing and denies nothing on its own: it says which commands
 * the hook may be asked to require a sandbox for, and the requirement is off
 * unless an operator turns it on.
 */
export const CODE_EXECUTING_RULES: readonly string[] = [
  /** `npm test`, `npm run <script>`, `npm exec` and the pnpm/yarn/bun spellings. */
  "npm-script",
  /** `node <script>` — the plainest spelling of "run what I just wrote". */
  "node-script",
  /**
   * `bun` / `python3` / `node` running `skills/<skill>/scripts/<file>`
   * (APRV-502). A skill script is a file in the workspace an agent may have
   * written a minute ago, exactly as `node x.mjs` is.
   */
  SKILL_SCRIPT_RULE,
  NODE_SKILL_SCRIPT_RULE,
  /**
   * `python3 -c`, `node -e` and kin, and an interpreter running a file that is
   * not a skill script, once a policy opens `exec.code` (APRV-510).
   */
  EXEC_CODE_INLINE_RULE,
  EXEC_CODE_FILE_RULE,
  /** `npx`, `tsx`, `tsc`, `vitest`, `jest`, `make`, and kin. */
  "workspace-tool",
  /**
   * `npm pack` and `npm init <initializer>` (APRV-397).
   *
   * Both run code the runtime did not author, for different reasons. `npm pack`
   * runs the package's own `prepack` and `prepare` scripts, which are files in
   * the workspace an agent may have written a minute ago, exactly as `npm test`
   * is. `npm init <pkg>` downloads an initializer and runs it, which is
   * `npm exec` wearing another name. A bare `npm init` writes `package.json` and
   * runs nothing, so it is absent.
   */
  "npm-pack",
  "npm-init-create",
  /**
   * Launching an agent harness, and probing one (APRV-354).
   *
   * Every spelling is here, the probe included. A launch hands control to a
   * whole second agent, which is the most complete form of "code the runtime
   * did not author"; a probe still executes the same binary. The list is
   * matched against a segment's RULE, so the generated launch ids and the two
   * ids a refinement can return on its own — the probe and the Muse
   * contributor id — all have to be named, or `npx @openai/codex` would have
   * quietly stopped requiring a sandbox by gaining a better class.
   */
  ...HARNESS_RULES.map((rule) => rule.id),
  HARNESS_PROBE_RULE,
  MUSE_CONTRIBUTOR_RULE,
];

/**
 * Every class the table can emit, for docs and for the dogfood test.
 *
 * Fixed, and it does not include the `policy.edit` sub-classes (APRV-266): a
 * routed class is emitted only because a particular policy named it, so the set
 * of them is a property of that file rather than of this table. A reader
 * asking "can the classifier ever emit this class?" of a routed name must ask
 * it WITH the policy in hand — {@link emittableClass} is that question.
 */
export const CLASSIFIER_CLASSES: readonly string[] = (() => {
  const seen = new Set<string>();
  for (const rule of COMMAND_RULES) {
    seen.add(rule.class);
    for (const extra of rule.emits ?? []) seen.add(extra);
  }
  // Emitted outside the binary table: the three protected-path classes
  // (APRV-198), the credential overrides (APRV-194: a credential path named by
  // a binary the table does not know, a secret-named variable expansion, a
  // bare `env`), the redirect-write override, and the bare-assignment segment.
  for (const surface of PROTECTED_PRECEDENCE) seen.add(surface);
  seen.add(CREDENTIAL_CLASS);
  seen.add("files.write.workspace");
  seen.add("read.shell");
  // APRV-347: emitted from `classifySegment`'s tail rather than from a row of
  // the table, because it is a refinement of `read.shell` against roots the
  // CALLER resolved and no binary implies it on its own.
  seen.add(READ_OUT_OF_SCOPE_CLASS);
  return [...seen].sort();
})();

/**
 * The class the DAEMON's own cadence advance is gated as (APRV-382).
 *
 * The sub-class exists because the policy grammar has no actor condition and
 * this repository wanted one: an advance publishes records the log already
 * holds, so the daemon may make it unattended, while the same act from a
 * session in a worktree or a human terminal stays supervised. Two classes are
 * how that is written down, and which of them a cycle asks under is decided by
 * `core/advance-cycle.ts` from the running process, never from an argument.
 *
 * NO COMMAND SPELLS IT, on purpose. `approval log advance` classifies
 * `log.advance` whoever types it, so the looser line is unreachable from a
 * shell an agent can drive: it is reached only from inside the daemon process,
 * which an agent cannot become without a `gate.self` command this policy holds
 * at the manual default.
 */
export const ADVANCE_DAEMON_CLASS = "log.advance.daemon";

/**
 * Classes this RUNTIME emits for its own gated actions, which no command spells.
 *
 * Separate from {@link CLASSIFIER_CLASSES}, which is the binary table's own set
 * and is what `docs/claude-code-hook.md` documents row by row. A class here is
 * emitted by a runtime cycle that registers and requests it directly — the
 * daemon's advance is the first — so a policy declaring it is declaring a line
 * that CAN fire, and the reachability check `core/policy-expectations.ts` runs
 * at the amendment ceremony must say so. Without this list that ceremony would
 * refuse the line `unreachable`, which is a true statement about the command
 * classifier and a false one about the runtime.
 *
 * Adding a name here is a claim that some path in this codebase asks the gate
 * for that class, and widening it is a reviewable diff.
 */
export const RUNTIME_CLASSES: readonly string[] = [ADVANCE_DAEMON_CLASS];

/**
 * Can the classifier emit `actionClass` for a project whose policy carries
 * these `protected_paths`? (APRV-266.)
 *
 * {@link CLASSIFIER_CLASSES} answers for the binary table, which is fixed. A
 * routed class is not in that table and never will be: it exists because one
 * policy wrote it beside one path, and the same name in another project's
 * policy would be a different class over different files. So the reachability
 * question — the one `core/policy-expectations.ts` asks of every class a policy
 * declares, so that a policy line nobody can ever fire is caught at the
 * ceremony rather than believed for a year — takes the policy's own entries.
 *
 * A routed name is reachable exactly when some entry routes to it. A
 * `policy.edit.spec` rule in a policy whose `protected_paths` routes nothing to
 * it is a line that will never fire, and saying so is the whole point.
 *
 * {@link RUNTIME_CLASSES} is the third answer (APRV-382): a class no command
 * spells and a runtime cycle asks for directly is reachable in every project,
 * with no policy entry needed, because the path that emits it is in this
 * codebase rather than in the operator's file.
 */
export function emittableClass(
  actionClass: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
): boolean {
  if (CLASSIFIER_CLASSES.includes(actionClass)) return true;
  if (RUNTIME_CLASSES.includes(actionClass)) return true;
  if (!POLICY_EDIT_SUBCLASS.test(actionClass)) return false;
  return protectedPaths.some((entry) => parseProtectedEntry(entry)?.routed === actionClass);
}

// ---------------------------------------------------------------------------
// Sandbox wrappers (APRV-193)
// ---------------------------------------------------------------------------

/** How many nested wrappers are unwrapped before the classifier gives up. */
const SANDBOX_WRAPPER_DEPTH = 4;

type SandboxWrapperFound =
  | { kind: "wrapper"; skip: number; wrapper: SandboxWrapper }
  | { kind: "unreadable"; detail: string };

/**
 * `sandbox-exec [-f <profile>]… [--] <argv…>`.
 *
 * Only `-f` is modelled. `-p` takes a profile inline, `-n` names a built-in
 * one, `-D` binds a parameter the profile reads: each changes what the room
 * allows, and a rule that skipped them would be reading past the part that
 * matters. So they are `unreadable` rather than guessed at, which denies.
 */
function seatbeltWrapper(words: readonly string[], start: number): SandboxWrapperFound {
  let index = start + 1;
  while (index < words.length) {
    const word = words[index] as string;
    if (word === "--") {
      index += 1;
      break;
    }
    if (word === "-f") {
      if (words[index + 1] === undefined) {
        return { kind: "unreadable", detail: "sandbox-exec -f names no profile" };
      }
      index += 2;
      continue;
    }
    if (!isFlag(word)) break;
    return {
      kind: "unreadable",
      detail: `sandbox-exec flag ${word} is not modelled; only -f <profile> is read, because -p, -n and -D change what the profile allows`,
    };
  }
  if (words[index] === undefined) {
    return { kind: "unreadable", detail: "sandbox-exec runs no command" };
  }
  return { kind: "wrapper", skip: index - start, wrapper: "external" };
}

/**
 * `approval sandbox [flags…] -- <argv…>`, and its `node cli.js` spelling.
 *
 * `sandbox` is the wrapper only where the CLI's own dispatcher reads its verb:
 * the first word before the separator once `--no-color` is taken out, the one
 * word it strips (src/cli/main.ts, {@link cliReading}). Anywhere else the word
 * is an argument of some other verb (`grant --note sandbox -- x`, `policy apply
 * --dir sandbox -- x`), and reading past it would skip that verb's own
 * refinement, a human-only verb's included. A word before the verb
 * (`approval --log x sandbox -- …`) is the dispatcher's verb and names no
 * command, so nothing runs, and the `approval` row classes it as unlisted.
 *
 * No separator means nothing runs — `approval sandbox --help` prints text — so
 * that falls through to the ordinary `approval` row rather than refusing.
 */
function approvalSandboxWrapper(
  words: readonly string[],
  from: number,
  start: number,
): SandboxWrapperFound | null {
  const separator = words.indexOf("--", from);
  if (separator === -1) return null;
  if (words.slice(from, separator).find((word) => word !== "--no-color") !== "sandbox") return null;
  if (words[separator + 1] === undefined) return null;
  return { kind: "wrapper", skip: separator + 1 - start, wrapper: "runtime" };
}

/**
 * The wrapper standing at `start`, if any. `named` says whether the word at an
 * index is the program its last path part names (the classifier's one
 * decision, {@link commandWordProgram}). A wrapper word that is not, such as a
 * workspace `./approval` or `node_modules/.bin/approval`, is no wrapper: the
 * segment is then the script it is, so a workspace file never meets the
 * sandbox requirement (APRV-542, the lead's ruling on #731). With no `named`
 * (the pure classifier, `gitPushSegmentClass`), every word is read by its
 * last path part, as before.
 */
function sandboxWrapper(
  words: readonly string[],
  start: number,
  named: (index: number) => boolean = () => true,
  /**
   * Is the gate CLI standing at this index trusted as the gate's own
   * ({@link isTrustedGateCli})? Without it (the pure push reader), the CLI is
   * read by its spelling, as before.
   */
  gateCli?: (index: number) => boolean,
): SandboxWrapperFound | null {
  const bin = words[start];
  if (bin === undefined) return null;
  const base = pathSegments(bin).slice(-1)[0] ?? bin;
  if (base === "sandbox-exec" && !named(start)) return null;
  if (base === "sandbox-exec") return seatbeltWrapper(words, start);
  if (base !== "approval" && base !== "node") return null;
  if (base === "node") {
    const script = words[start + 1];
    if (script === undefined || !isGateEntrypoint(script)) return null;
  }
  const found = approvalSandboxWrapper(words, start + (base === "node" ? 2 : 1), start);
  // The runtime's own wrapper is a room only when it IS the runtime. A
  // spelling that has the wrapper's shape but fails the trust test is refused
  // rather than read past: its inner command is not judged as sandboxed, and
  // it is not dropped either.
  if (found !== null && (!named(start) || (gateCli !== undefined && !gateCli(start)))) {
    return {
      kind: "unreadable",
      detail: `${bin} is the runtime's sandbox wrapper only as the gate's own CLI (the bare \`approval\`, or \`node\` running this installation's entry point, nothing assigned in front); the command inside it is not read as sandboxed`,
    };
  }
  return found;
  // bwrap and unshare are deliberately absent: this build has no Linux
  // mechanism, so a rule for their wrappers would read commands nothing here
  // can produce (`docs/sandboxed-exec.md`, and APRV-193's Linux follow-up).
  return null;
}

/**
 * Does this `NAME=value` set a variable that steers which program runs, what
 * it loads, which file it reads as a zone, locale or converter, or where `cd`
 * goes? (APRV-508 refutation S1; `HOME` and `CDPATH` from the recheck.)
 */
function isSteeringAssignment(word: string): boolean {
  const name = assignedName(word);
  if (["TZ", "TZDIR", "PATH", "LOCPATH", "GCONV_PATH", "LANG", "LANGUAGE", "HOME", "CDPATH"].includes(name)) {
    return true;
  }
  // APRV-518's `GIT_CONFIG_GLOBAL=/tmp/g; git push origin` (a configuration
  // the hook never read) and `XDG_CONFIG_HOME=/tmp/x; git push` (git's user
  // config moved) are refused by APRV-521's bare-assignment rule below
  // ({@link isGitInheritedName}, less {@link isHarmlessGitAssignment}) and by
  // its line scan ({@link gitEnvironmentWrite}), not here: naming every
  // `GIT_*` here would also refuse the harmless `GIT_PAGER=cat` APRV-521 admits.
  return name.startsWith("LC_") || name.startsWith("LD_");
}

/**
 * The directories a shape row's binary (APRV-508) and an `exec.code`
 * interpreter (APRV-510, {@link isExecCodeInterpreter}) may be spelled from,
 * besides a bare name. The classifier's one system-bin list.
 */
const SYSTEM_BIN_DIRS: readonly string[] = ["/bin/", "/usr/bin/", "/usr/local/bin/", "/sbin/", "/usr/sbin/"];

/**
 * Is this command word the system's binary rather than a file the agent can
 * place? A bare name is looked up on PATH; a path in a system directory names
 * that file. `./date` or `/tmp/x/date` is whatever program sits there, and a
 * shape row (APRV-508) does not vouch for it.
 *
 * Only a word whose `text` is the bytes bash runs can be judged by its text
 * (APRV-523 fix round 2, review-b S1-R and N6). A word that is not
 * {@link LexWord.exact} still changes under expansion, and bash may then see a
 * slash this text does not show; a backslash in `text` is a path separator to
 * {@link pathSegments} but a plain character to bash, so the basename read
 * from it is not the program's name. Either is refused here, before the bare
 * name is admitted. Callers holding only a string pass no flag: theirs is
 * already exact ({@link isExecCodeInterpreter} runs on the exact-only shape).
 */
function isSystemBinWord(word: string, exact = true): boolean {
  if (!exact || word.includes("\\")) return false;
  if (!word.includes("/")) return true;
  if (word.includes("..") || word.includes("//")) return false;
  return SYSTEM_BIN_DIRS.some((dir) => word.startsWith(dir) && !word.slice(dir.length).includes("/"));
}

/**
 * Find the first table row matching this binary, subcommand and argv.
 *
 * The argv is read for two purposes only: a `probe` row matches an argv that
 * is nothing but version or help flags (APRV-397), and a `skillScript` row
 * matches an argv that runs a skill script (APRV-502). No other row reads it.
 *
 * `substituted` and `assigned` are read by the `skillScript` row alone: a
 * substituted word is a hole in the text, and an assignment prefix is a flag
 * spelled through the environment (`BUN_OPTIONS='--cwd ../x'` makes bun read
 * a different directory's file), so either one means the shape is not matched
 * and the segment keeps the answer it had before (fail closed).
 *
 * A `shape` row (APRV-508) reads the argv through its own predicate, which is
 * handed the assignment words so it can admit the harmless ones (`TZ=Zone`)
 * and decline the rest; a substituted word declines it outright.
 */
function matchRule(
  bin: string,
  sub: string | null,
  args: readonly string[],
  substituted = false,
  assigned = false,
  assignments: readonly string[] = [],
  binWord: string = bin,
  /**
   * Did the caller open `exec.code` AND does this segment have the shape?
   * (APRV-510.) Computed by `classifySegment`, which holds the words.
   */
  execShaped = false,
  /** Is `binWord` the bytes bash runs ({@link LexWord.exact})? (APRV-523 fix round 2, review-b N6.) */
  binExact = true,
): CommandRule | null {
  for (const rule of COMMAND_RULES) {
    if (!rule.bins.includes(bin)) continue;
    if (rule.probe === true && !isVersionProbe(args)) continue;
    if (
      rule.shape !== undefined &&
      (substituted || !isSystemBinWord(binWord, binExact) || !rule.shape(args, assignments))
    ) {
      continue;
    }
    if (rule.execCode === true && !execShaped) continue;
    // APRV-502: see the doc comment above; any of the three declines the row.
    if (
      rule.skillScript === true &&
      (substituted || assigned || skillScriptArg(bin, args) === null)
    ) {
      continue;
    }
    if (rule.subs !== undefined) {
      if (sub === null || !rule.subs.includes(sub)) continue;
    }
    return rule;
  }
  return null;
}

type SegmentOutcome =
  | {
      ok: true;
      class: string;
      rule: string;
      path?: string;
      sandbox?: SandboxWrapper;
      /**
       * A credential touch the segment ALSO makes, beside a protected class
       * that outranks it in the classifier's own precedence (APRV-503 recheck,
       * SHOULD-FIX-R1). Reported as a second classified segment over the same
       * text, so the command's `classes` carries both and a policy that holds
       * `account.credential` stricter than `policy.core` or `log.mutate` still
       * sees it: the hook refuses when ANY class is human-only.
       */
      also?: CredentialOutcome;
      /**
       * The plain (text-only) class of a segment a write-target pattern raised,
       * where it differs (review-b S1): the raised class answers and this rides
       * beside it as a second segment, so no class is taken away.
       */
      patternAlso?: CredentialOutcome;
      /**
       * The segment's class without the parents rule (lead ruling L61587),
       * where the rule changed it: it rides beside the parent's class as one
       * more segment, ordinary classes too, so the rule never takes away the
       * class main gives the line (review-b A686-FOLD5 M1's bar).
       */
      parentAlso?: CredentialOutcome;
      /**
       * Every OTHER protected class the segment's targets take, beside the one
       * that answers ({@link ProtectedHit}): `tee design/x
       * .github/workflows/ci.yml` is `policy.edit.design` and, here,
       * `policy.edit.ci`. Reported like `also`, each as its own classified
       * segment over the same text, so the gate judges every class and the
       * strictest decision answers. Absent as spelled (`name-fold.ts`).
       */
      more?: readonly ProtectedBeside[];
      /** The program an `exec.code` answer runs (APRV-510). */
      execCode?: ExecCodeSource;
    }
  | {
      ok: false;
      code: ClassifierFailureCode;
      detail: string;
      noRule?: true;
      /**
       * The segment failed ONLY because no built-in rule names its binary (the
       * `matchRule` miss), guarded or not. Read by {@link tailReachesRule}: a
       * tail of a no-rule segment that fails any other way (opaque, a refusal
       * of its own) is a command the table has an opinion on.
       */
      ruleless?: true;
    };

/**
 * Ordinary classes this per-segment join leaves to the seam: main's answer
 * for the whole line, these classes included, joins every line a GLOB-WRITE
 * rule fired on ({@link classifyCommandAsRead}, lead ruling L61926).
 */
function ordinaryPlainClass(cls: string): boolean {
  return cls === "files.write.workspace" || cls === "files.delete.out_of_scope" || cls.startsWith("read.");
}

/**
 * The raised outcome with the plain one beside it (review-b S1). A refusal on
 * the plain pass stands (a refusal is the stricter answer under every policy);
 * a plain class that differs and is not an ordinary write or read rides beside
 * the raised class as `patternAlso`, so `.approval/*` is `log.mutate` AND
 * `policy.core`, and `$'\x2e'g?t/config` is `log.mutate` AND
 * `vcs.history.rewrite`. The ordinary ones ride beside through the seam.
 */
function besidePlain(raised: SegmentOutcome, plain: SegmentOutcome): SegmentOutcome {
  if (!plain.ok) return plain;
  if (!raised.ok) return raised;
  // #690: the plain pass's other protected classes ride beside as well.
  const more = [...(raised.more ?? [])];
  for (const entry of plain.more ?? []) {
    if (entry.class !== raised.class && !more.some((have) => have.class === entry.class)) more.push(entry);
  }
  const withMore: SegmentOutcome = more.length === 0 ? raised : { ...raised, more };
  if (plain.class === raised.class || ordinaryPlainClass(plain.class)) return withMore;
  return {
    ...withMore,
    patternAlso: { class: plain.class, rule: plain.rule, ...(plain.path === undefined ? {} : { path: plain.path }) },
  };
}

/**
 * The outcome with the parents rule, and the class the segment takes without
 * it beside (lead ruling L61587). A refusal without the rule stands; a class
 * that differs rides beside, ordinary classes included.
 */
function besideParent(withRule: SegmentOutcome, without: SegmentOutcome): SegmentOutcome {
  if (!without.ok) return without;
  if (!withRule.ok) return withRule;
  // #690: the other protected classes without the rule ride beside as well.
  const more = [...(withRule.more ?? [])];
  for (const entry of without.more ?? []) {
    if (entry.class !== withRule.class && !more.some((have) => have.class === entry.class)) more.push(entry);
  }
  const withMore: SegmentOutcome = more.length === 0 ? withRule : { ...withRule, more };
  if (without.class === withRule.class) return withMore;
  return { ...withMore, parentAlso: { class: without.class, rule: without.rule, ...(without.path === undefined ? {} : { path: without.path }) } };
}

/** One further protected class of a segment: see `more` on {@link SegmentOutcome}. */
interface ProtectedBeside {
  class: string;
  rule: string;
  path?: string;
}

/**
 * The directories a package manager puts its packages' tools in, as spelled
 * (the lead's ruling on node_modules/.bin). ONE constant.
 */
const PACKAGE_TOOL_DIRS: readonly (readonly string[])[] = [["node_modules", ".bin"]];

/**
 * The characters a shell may read as a pattern in a path part: bash's glob and
 * brace characters, and zsh's `^` and `#` under EXTENDED_GLOB. A package-tool
 * spelling holding one names whatever the pattern expands to, so it is a
 * script (security review of 9f693619, finding 5).
 */
const PACKAGE_TOOL_PATTERN = /[*?[\]{}^#]/u;

/**
 * Is a RELATIVE command word spelled as a package's tool: `[./]<dirs>/
 * node_modules/.bin/<name>`, with no `..` and no empty part? Read from the
 * spelling alone, with no directory and no disk: the word names the tool a
 * package runner would run from where the shell stands, which is workspace
 * code wherever that is, so neither a `cd` the hook cannot follow nor a swap
 * earlier on the line makes the answer lighter than the runner's. A part
 * holding a pattern character ({@link PACKAGE_TOOL_PATTERN}) is never this
 * form, even quoted: the caller also asks for an exact word (finding 5).
 */
function isPackageToolSpelling(bin: string): boolean {
  if (bin.startsWith("/")) return false;
  const parts = (bin.startsWith("./") ? bin.slice(2) : bin).split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || PACKAGE_TOOL_PATTERN.test(part))) return false;
  return PACKAGE_TOOL_DIRS.some(
    (dirs) => parts.length > dirs.length && dirs.every((dir, at) => parts[parts.length - 1 - dirs.length + at] === dir),
  );
}

/**
 * What a segment's command word `bin` runs, for the tables (lead ruling
 * L67606): `"named"` when the tables may read it by its last path part (a bare
 * name, a classifier with no {@link ClassifierContext.programAt}, or an
 * absolute word the hook found to be the system program it is named),
 * `"package-tool"` for a relative word spelled as a package's tool ({@link
 * isPackageToolSpelling}), `"script"` for any other word holding a slash.
 * ONE place, so a further kind of command word is added here and nowhere else.
 */
function commandWordProgram(word: LexWord | undefined, bin: string, context: ClassifierContext): "named" | "script" | "package-tool" {
  if (context.programAt === undefined || !bin.includes("/")) return "named";
  // Exact, or inexact only as a pattern the program finder reads as one (`/bin/[`).
  const readable =
    word !== undefined &&
    word.text === bin &&
    (word.exact || (!word.splits && word.substitutions.length === 0 && !/[$`~\\]/u.test(bin)));
  if (!readable) return "script";
  // A relative word must be exactly the bytes the shell hands over (finding 5):
  // the inexact allowance above is for an absolute `/bin/[` only.
  if (!bin.startsWith("/")) return word.exact && isPackageToolSpelling(bin) ? "package-tool" : "script";
  return context.programAt(bin) ? "named" : "script";
}

/**
 * The runner a package's tool answers through: `node_modules/.bin/cat`
 * answers as `npx cat` does (the lead's ruling on node_modules/.bin).
 */
const PACKAGE_TOOL_RUNNER = "npx";

/** The row whose tools a package installs (tsc, eslint, vitest, …): theirs keep main's answer. */
const PACKAGE_TOOL_ROW = "workspace-tool";

/**
 * Does a package's tool of this name keep the answer main gives it (the lead's
 * bar: the workspace-tool row's names, `tsc`, `eslint`, `vitest`, `oxlint`,
 * `tsx` and kin, answer line for line as on main)? Every other name a list
 * holds (a reader, a writer, git) answers through {@link PACKAGE_TOOL_RUNNER}.
 */
function packageToolKeepsItsRow(name: string): boolean {
  return COMMAND_RULES.some((rule) => rule.id === PACKAGE_TOOL_ROW && rule.bins.includes(name));
}

/**
 * A package tool's answer when its name is not the workspace-tool row's (the
 * lead's ruling on node_modules/.bin): the segment as `npx <name> …`, the
 * same words around it, with the class the bare name gives on main beside it.
 * A refusal from either stands; a class the runner's answer lacks rides beside
 * it as one more classified segment over the same text. So
 * `node_modules/.bin/cat f` is `npx cat f`'s class with read.shell beside it,
 * never read.shell alone, and `node_modules/.bin/git push origin main` keeps
 * the `vcs.push.main` main gives it.
 *
 * `null` when either answer carries what a merge cannot carry faithfully: an
 * `exec.code` answer (its row, or the program it binds, which names the
 * interpreter on PATH and not the one in node_modules/.bin), or a sandbox
 * marker the two answers do not share (security review of 9f693619, finding
 * 6). The caller then answers the word as the script it is, a refusal, which
 * is never lighter than main nor than `npx <name>`. No binding is invented.
 */
function packageToolOutcome(
  segment: LexSegment,
  cursor: number,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): SegmentOutcome | null {
  const word = segment.words[cursor] as LexWord;
  const name = pathSegments(word.text).slice(-1)[0] ?? word.text;
  const around = (...replacement: LexWord[]): LexSegment => ({
    ...segment,
    words: [...segment.words.slice(0, cursor), ...replacement, ...segment.words.slice(cursor + 1)],
  });
  const runner = classifySegmentWithVerb(around({ ...word, text: PACKAGE_TOOL_RUNNER }, { ...word, text: name }), protectedPaths, context);
  const own = classifySegmentWithVerb(around({ ...word, text: name }), protectedPaths, context);
  if (!runner.ok) return runner;
  if (!own.ok) return own;
  const unmergeable = (outcome: SegmentOutcome & { ok: true }): boolean =>
    outcome.execCode !== undefined || outcome.rule === EXEC_CODE_ROW || outcome.class === EXEC_CODE_CLASS;
  if (unmergeable(own) || unmergeable(runner) || own.sandbox !== runner.sandbox) return null;
  const more = [...(runner.more ?? [])];
  const beside = (entry: { class: string; rule: string; path?: string }): void => {
    if (entry.class === runner.class || more.some((have) => have.class === entry.class)) return;
    more.push({ class: entry.class, rule: entry.rule, ...(entry.path === undefined ? {} : { path: entry.path }) });
  };
  beside(own);
  for (const entry of [own.also, own.patternAlso, own.parentAlso]) if (entry !== undefined) beside(entry);
  for (const entry of own.more ?? []) beside(entry);
  return more.length === 0 ? runner : { ...runner, more };
}

function classifySegment(
  segment: LexSegment,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): SegmentOutcome {
  // This segment's own release, not one around it (a substitution is a segment too).
  const outerVerbs = organVerbs;
  organVerbs = true;
  // Each segment collects its own gate-CLI classes ({@link gateBesideFor}).
  const outerSlot = gateBesideSlot;
  const slot: ProtectedBeside[] = [];
  gateBesideSlot = slot;
  try {
    return withGateBeside(classifySegmentWithVerb(segment, protectedPaths, context), slot);
  } finally {
    organVerbs = outerVerbs;
    gateBesideSlot = outerSlot;
  }
}

function classifySegmentWithVerb(
  segment: LexSegment,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): SegmentOutcome {
  if (segment.opaque !== null) {
    return { ok: false, code: "opaque", detail: segment.opaque };
  }

  // `$(…)` is classified recursively. A substitution that only reads is inert;
  // anything else taints the segment, because its effect happens before the
  // outer command even starts and the outer class would not describe it.
  //
  // Redirection targets are words too, and the shell expands them the same
  // way (APRV-508 recheck M-R1): `cat a < "x$(rm -rf y)"` runs the `rm` before
  // `cat` opens anything. Until this loop read them, a substitution in a
  // target ran with no class of its own, under `read.shell` for a `<` and
  // under the write class for a `>`, on 0.4.3 as well.
  const expanded = [
    ...segment.words,
    ...segment.redirects.map((redirect) => redirect.target),
    // APRV-504: the `$(…)` of an unquoted heredoc body run when it is read.
    { text: "", quoted: false, substitutions: segment.bodySubstitutions, splits: false, expands: false },
  ];
  // APRV-522 (S2): the first read inside a substitution that the read scope
  // places outside every root. A substitution that only reads is inert, and its
  // out-of-scope read used to vanish with it, and the outer segment was
  // `read.shell`. It tightens a `read.shell` answer below, as a named target
  // would.
  let substitutedEscape: { path: string; rule: string } | null = null;
  // Review of the substitution fold, M1: a body the line's reading already
  // went through, on a line that spells no `.git`, is not read again.
  const bodyAlreadyRead = context.lineNamesGit === false && context.spelledSegments?.has(segment) === true;
  const substitutionDepth = (context.substitutionDepth ?? 0) + 1;
  for (const word of expanded) {
    for (const inner of word.substitutions) {
      // Review of the substitution fold: past this depth the recursion is
      // refused, not run until the call stack gives out (which it did near
      // 1,250 levels, on main too, with a thrown error instead of an answer).
      if (substitutionDepth > SUBSTITUTION_NESTING_LIMIT) {
        return {
          ok: false,
          code: "opaque",
          detail: `command substitutions nested more than ${String(SUBSTITUTION_NESTING_LIMIT)} deep are not read by this classifier`,
        };
      }
      // A substitution keeps today's refusal: the no-rule stand-in is for the
      // command's own segments only.
      const nested = classifyCommandAsRead(inner, protectedPaths, {
        ...context,
        ...(context.noRuleSegments === true ? { noRuleSegments: false } : {}),
        bodyAlreadyRead,
        substitutionDepth,
      });
      if (!nested.ok) {
        return {
          ok: false,
          code: nested.code === "unparseable" ? "unparseable" : nested.code,
          detail: `command substitution $(${inner}): ${nested.detail}`,
        };
      }
      const effectful = nested.classes.filter((cls) => !cls.startsWith("read."));
      if (effectful.length > 0) {
        return {
          ok: false,
          code: "opaque",
          detail: `command substitution $(${inner}) is ${effectful.join(", ")}; only read.* substitutions run unattended`,
        };
      }
      if (substitutedEscape === null) {
        const escaped = nested.segments.find((found) => found.class === READ_OUT_OF_SCOPE_CLASS);
        if (escaped !== undefined) {
          substitutedEscape = { path: escaped.path ?? inner, rule: escaped.rule };
        }
      }
    }
  }

  const words = segment.words.map((word) => word.text);
  let cursor = 0;
  while (cursor < words.length && ASSIGNMENT.test(words[cursor] as string)) cursor += 1;
  // APRV-502: read by the skill-script shape only ({@link matchRule}).
  const assigned = cursor > 0;
  // APRV-508: the same words, for a `shape` row that admits some.
  const assignments = words.slice(0, cursor);
  // APRV-521 (review-b M1): the word after the assignments, before a sandbox
  // wrapper moves the cursor. Judged below the protected-redirect answer.
  const afterAssignments = words[cursor];

  // APRV-193. A sandbox wrapper is not a command: it is a room, and what
  // matters is what runs inside it. `approval sandbox -- npm install` is
  // `deps.add`, and it has to be, in both directions.
  //
  // If the wrapper kept a class of its own it would be a laundering device —
  // wrap anything, get `gate.self`, run unapproved. And if it stayed
  // unclassified (which is where `sandbox-exec` sat until this task) the hook
  // would DENY the safe spelling of a command it allows unwrapped, which is a
  // gate that punishes protection. So the cursor is advanced past the wrapper
  // and everything below decides on the inner argv, rule id included.
  //
  // A wrapper this rule cannot read in full is `unclassified`: it never softens
  // anything, and a flag the rule does not model could change what runs.
  let sandbox: SandboxWrapper | null = null;
  const wrapperNamed = (index: number): boolean => commandWordProgram(segment.words[index], words[index] as string, context) === "named";
  // The runtime's wrapper is trusted as the gate's own CLI ({@link
  // isTrustedGateCli}). An `approval` the disk check above already named a
  // system program (an absolute spelling) stands as itself; nothing may be
  // assigned in front of either.
  const wrapperTrusted = (index: number): boolean => {
    const word = cliWordOf(segment.words[index]);
    if (word.literal && !assigned && (pathSegments(word.text).slice(-1)[0] ?? word.text) === "approval") return true;
    return isTrustedGateCli(word, cliWordOf(segment.words[index + 1]), assigned, context);
  };
  for (let depth = 0; depth < SANDBOX_WRAPPER_DEPTH; depth += 1) {
    const found = sandboxWrapper(words, cursor, wrapperNamed, wrapperTrusted);
    if (found === null) break;
    if (found.kind === "unreadable") {
      return { ok: false, code: "unclassified", detail: found.detail };
    }
    // The strictest marker wins over nesting: an `approval sandbox` inside a
    // hand-written `sandbox-exec` is still, at the outermost layer, a profile
    // this runtime did not write.
    if (sandbox === null) sandbox = found.wrapper;
    cursor += found.skip;
  }

  // Review of b58db9ec (M1, c): a flag or subcommand of git or gh that holds
  // a dollar-quote escape the shells read differently may be any flag or
  // subcommand (`git reset $'\q'-hard`): refused, not read as an unknown word.
  const verbWord = words[cursor];
  const verbName = verbWord === undefined ? null : (pathSegments(verbWord).slice(-1)[0] ?? verbWord);
  if (verbName === "git" || verbName === "gh") {
    let operands = 0;
    for (const word of segment.words.slice(cursor + 1)) {
      const flagLike = word.text.startsWith("-") || word.text.startsWith(SUBSTITUTION_SENTINEL);
      if (word.dollarUnread === true && (flagLike || operands < (verbName === "gh" ? 2 : 1))) {
        return { ok: false, code: "unclassified", detail: `a ${verbName} flag or subcommand holds a dollar-quote escape the shells read differently` };
      }
      if (!flagLike) operands += 1;
    }
  }
  const everyWriteTarget = segment.redirects
    .filter((redirect) => redirect.op !== "<")
    .map((redirect) => redirect.target.text)
    // APRV-283: a redirection to a discard device creates nothing, so it is not
    // a write. `2>/dev/null` is the suffix an agent writes on half its reads,
    // and until this it turned every one of them into `files.write.workspace`.
    .filter((target) => !isDiscardTarget(target));
  // APRV-503: the paths this segment READS through `<`, at any descriptor. They
  // are judged where a named argument is judged, below: a credential target is
  // `account.credential` and a protected one joins the effectful scan.
  const everyReadTarget = segment.redirects
    .filter((redirect) => redirect.op === "<")
    .map((redirect) => redirect.target.text);
  // Each word's and read target's literal `$` (the lexed word's own, by index).
  const wordLiterals = segment.words.map(wordFacts);
  const everyReadLiterals = segment.redirects.filter((redirect) => redirect.op === "<").map((redirect) => wordFacts(redirect.target));
  const everyWriteLiterals = segment.redirects
    .filter((redirect) => redirect.op !== "<" && !isDiscardTarget(redirect.target.text))
    .map((redirect) => wordFacts(redirect.target));
  const everyRedirectTarget = segment.redirects.map((redirect) => redirect.target.text);
  // A redirection onto a protected path is a write to that path, whatever the
  // command in front of it was going to do. The CLASS says which surface was
  // aimed at (APRV-198); the RULE stays `redirect-protected`, because the
  // mechanism is unchanged and the hook's tiers and the channel's protected-path
  // view are keyed on the rule.
  //
  // GLOB-WRITE (22 Nov 2026): a target the shell may still glob is judged by
  // every guarded path its pattern could match ({@link strictestProtectedWrite}),
  // so `> ~/.hermes/[!Z]uth.json` is the organ write `> ~/.hermes/auth.json` is.
  // `inexact` reads the lexer's own verdict: a word whose text is exactly what
  // the shell hands over (`exact`) is never a pattern or a `${…}` default; any
  // other word may be, and a text only contained in one (an option's attached
  // value) counts with it.
  // zsh's `#` and `^` leave a word `exact` to the lexer; where the line may set
  // options they are pattern characters, so such a word is not exact here.
  const lineOptions = context.lineSetsDotglob === true;
  const inexactWords = [...segment.words, ...segment.redirects.map((redirect) => redirect.target)]
    .filter((word) => !word.exact || (lineOptions && word.zshGlob !== false))
    .map((word) => word.text);
  const inexact = containedInAny(inexactWords);
  // Only an UNQUOTED glob character, or an unquoted `$` whose value or `${…}`
  // default the shell may still glob, makes a word a pattern: `"exit-$?.txt"`
  // and `'a*'` are their text (the #683 gate M3 spellings in double quotes).
  // zsh's `#`, `^` and `~` count only where the line may set options.
  const liveWords = [...segment.words, ...segment.redirects.map((redirect) => redirect.target)]
    .filter((word) => word.splits || word.expands || (lineOptions && word.zshGlob !== false))
    .map((word) => word.text);
  const namedWords = new Set(
    [...segment.words, ...segment.redirects.map((redirect) => redirect.target)].filter((word) => word.paramNames === true).map((word) => word.text),
  );
  const glob: GlobReading = {
    live: containedInAny(liveWords),
    names: (text: string): boolean => namedWords.has(text),
    options: context.lineSetsDotglob === true,
    ...(context.globDisk === undefined ? {} : { disk: context.globDisk }),
    budget: context.globBudget ?? { left: GLOB_GUARD_STEP_CAP },
    off: context.globPatternsOff === true,
    ...(context.globTracker === undefined ? {} : { tracker: context.globTracker }),
    ...(context.lineAssignedHomes === undefined ? {} : { homesAssigned: context.lineAssignedHomes }),
  };
  const redirected = strictestProtectedWrite(
    everyWriteTarget,
    protectedPaths,
    inexact,
    false,
    glob,
    strictestProtected(everyWriteTarget, protectedPaths, false),
    everyWriteLiterals,
  );
  const bin = words[cursor];
  if (redirected !== null) {
    // APRV-503 recheck (SHOULD-FIX-R1): a segment that writes a protected path
    // AND reads credential material (`cat .approval/env > APPROVAL.md`, `cat <
    // ~/.hermes/.env > APPROVAL.md`) carries both classes. The protected class
    // still answers the segment; the credential touch rides beside it.
    const writerArgs = bin === undefined ? [] : words.slice(cursor + 1);
    const writer = bin === undefined ? null : (pathSegments(bin).slice(-1)[0] ?? bin);
    const touched =
      (writer === null
        ? null
        : credentialTouch(writer, writerArgs, wordLiterals.slice(cursor + 1))) ??
      redirectCredentialTouch(everyReadTarget, everyRedirectTarget, everyReadLiterals);
    // The command in front of the redirect may write protected paths of its
    // own (`tee .github/workflows/ci.yml > design/x`): its own answer, the
    // write redirections set aside, is judged beside the redirect's. A reader
    // (`cat SPEC.md > design/x`) earns no protected answer and adds nothing.
    // The segment is still walked once: this is the walk every other segment
    // takes ({@link commandAnswer}), not a second classification.
    // A credential read in front of the redirection (`cp .approval/env
    // .github/workflows/ci.yml > design/x`) answers the credential class, and
    // its own protected targets ride in its `more`: those are judged too.
    // An opaque refusal of the command's own walk (a shell string, a runner's
    // refusal) stands, fail closed: dropping it would also drop the protected
    // classes its words earn (`bun exec x APPROVAL.md > CLAUDE.md`). Any other
    // refusal (a program no rule names) keeps the redirect's answer, as before.
    const commandRefused: { outcome?: SegmentOutcome } = {};
    const own = foldedOnly((): ProtectedBeside[] => {
      const answer = commandAnswer(segment.redirects.filter((redirect) => redirect.op === "<"));
      if (!answer.ok && answer.code === "opaque") commandRefused.outcome = answer;
      return protectedBeside(answer);
    });
    if (commandRefused.outcome !== undefined) return commandRefused.outcome;
    return {
      ok: true,
      class: redirected.surface,
      rule: "redirect-protected",
      path: redirected.path,
      ...(touched === null ? {} : { also: touched }),
      ...besideProtected(redirected.surface, [redirected], "redirect-protected", own),
    };
  }

  return commandAnswer(segment.redirects);

  /**
   * The segment's answer from its command and the redirections given: every
   * redirection of the segment, or, beside a protected redirection's answer
   * above, the `<` ones alone (the command's own answer). One walk either way.
   * Its body keeps the indentation it had as the tail of this function, so the
   * change that made it a function moves no line.
   */
  function commandAnswer(redirects: LexSegment["redirects"]): SegmentOutcome {
  const writeTargets = redirects
    .filter((redirect) => redirect.op !== "<")
    .map((redirect) => redirect.target.text)
    .filter((target) => !isDiscardTarget(target));
  const readTargets = redirects.filter((redirect) => redirect.op === "<").map((redirect) => redirect.target.text);
  const readLiterals = redirects.filter((redirect) => redirect.op === "<").map((redirect) => wordFacts(redirect.target));
  const redirectTargets = redirects.map((redirect) => redirect.target.text);
  // APRV-521 (review-b M1). Every spelling of bash's assignment word is read
  // past by the cursor above ({@link ASSIGNMENT}), and only the plain one is
  // judged by the rules below. An append (`NAME+=v`) or a subscripted write
  // (`NAME[i]=v`) leaves the segment `unclassified`, in front of git or any
  // other program and on its own: its text does not say what value the
  // command inherits. So does a command word that opens like a subscripted
  // assignment the grammar cannot read in full ({@link ASSIGNMENT_LIKE}).
  //
  // APRV-523. The cursor above reads past every assignment-SHAPED word, judged
  // on its dequoted text. bash reads past only the words it accepts as
  // assignments as written ({@link LexWord.assignment}): a word whose name is
  // quoted or escaped is the program bash runs, named by the whole word, and
  // the word after it is that program's argument. Where the two stop at
  // different words this classifier would judge a program that does not run,
  // so the segment is `unclassified`. No program this table admits is named
  // like an assignment, so the word is refused, not resolved.
  const bashCursor = bashAssignmentCount(segment.words);
  if (bashCursor !== assignments.length) {
    const runs = words[Math.min(bashCursor, assignments.length)] as string;
    return {
      ok: false,
      code: "unclassified",
      detail: `no rule for ${assignmentHead(runs)}…: a word whose name is quoted or escaped is a command word to bash, not an assignment`,
    };
  }
  const unplain = assignments.find((word) => !PLAIN_ASSIGNMENT.test(word));
  if (unplain !== undefined) {
    return {
      ok: false,
      code: "unclassified",
      detail: `no rule for ${assignmentHead(unplain)}…: an append or subscripted assignment, whose value the text does not settle`,
    };
  }
  if (afterAssignments !== undefined && ASSIGNMENT_LIKE.test(afterAssignments)) {
    return {
      ok: false,
      code: "unclassified",
      detail: `no rule for ${afterAssignments.slice(0, afterAssignments.indexOf("[") + 1)}…: a subscripted assignment this classifier cannot read in full`,
    };
  }

  if (bin === undefined) {
    // A bare input redirection opens its target, and inside `$(…)` it IS the
    // read: `$(< ~/.hermes/.env)` is bash for "the file's contents" (APRV-503).
    // Nothing here can outrank it: there are no positionals, and a protected
    // write target has already answered above, so the precedence rule the
    // binary path applies below has nothing to defer to.
    const bareCredential = redirectCredentialTouch(readTargets, redirectTargets, readLiterals);
    if (bareCredential !== null) return { ok: true, ...bareCredential };
    // APRV-508 refutation S1: an assignment on its own sets a shell variable,
    // and when that variable is already exported (PATH and LANG always are)
    // the new value reaches every later command on the line. `TZ=/etc/x;
    // date` opens the file the date row refuses to let `TZ=/etc/x date`
    // open, and `PATH=/tmp/x; cat f` runs whatever `cat` sits there. So the
    // variables that pick which program runs, which libraries it loads, or
    // which file it reads as a zone, a locale or a charset converter are not
    // answered as reads.
    // APRV-521: a variable git or its pager, editor, ssh or hooks read joins
    // them, unless the word is one git(1) shows to be harmless.
    const steering =
      assignments.find((word) => isSteeringAssignment(word)) ??
      segment.words
        .slice(0, cursor)
        .find((word) => isGitInheritedName(assignedName(word.text)) && !isHarmlessGitAssignment(word))
        ?.text;
    if (steering !== undefined) {
      return {
        ok: false,
        code: "unclassified",
        detail: `no rule for the assignment ${assignmentHead(steering)}…: it steers which program or file later commands use`,
      };
    }
    // `VAR=value` alone, or a bare redirection. `> file` truncates, so it is a
    // write; an assignment on its own touches nothing. A bare redirection into
    // `.git` or a git configuration file is that write (APRV-518, S1).
    if (writeTargets.length > 0) {
      const gitWrite = gitWriteRefinement(writeTargets, [], context.shellDir, true, context.lineNamesGit === true, (word) =>
        dotGlobNamesGit(word, inexact, glob) || splicedNamesGit(word, inexact, glob),
      );
      if (gitWrite !== null) return { ok: true, ...gitWrite };
      return { ok: true, class: "files.write.workspace", rule: "redirect-write" };
    }
    // APRV-522 (S2): inside a substitution, a bare `<` redirection IS the
    // read, and an assignment reads through its substitution, so both take
    // the read scope a named target takes.
    const bareEscape =
      (context.readRoots ?? []).length > 0
        ? (redirectReadEscape(readTargets, context.readRoots ?? []) ?? substitutedEscape)
        : null;
    if (bareEscape !== null) {
      return { ok: true, class: READ_OUT_OF_SCOPE_CLASS, rule: bareEscape.rule, path: bareEscape.path };
    }
    return { ok: true, class: "read.shell", rule: "assignment" };
  }

  // Lead ruling L67606: a command word holding a slash is the listed program
  // its last path part names only when the hook finds that program there (a
  // system program directory, by real path); otherwise it is the script it is,
  // and the spelled path, which no table holds, stands as its name, so the
  // segment answers as `./foo` does. A word the shell may still change
  // (`"$PWD/cat"`, `~/bin/cat`) is never looked up: it is a script.
  const spelledName = pathSegments(bin).slice(-1)[0] ?? bin;
  let program = commandWordProgram(segment.words[cursor], bin, context);
  // The lead's bar on node_modules/.bin: a tool the workspace-tool row names
  // (tsc, eslint, vitest, …) answers as main answers it; any other listed
  // name answers through its runner ({@link packageToolOutcome}), or, where
  // the bare name's answer carries what the merge cannot, as the script.
  if (program === "package-tool" && !packageToolKeepsItsRow(spelledName)) {
    const outcome = packageToolOutcome(segment, cursor, protectedPaths, context);
    if (outcome !== null) return outcome;
    program = "script";
  }
  const scriptPath = program === "script";
  const basename = scriptPath ? bin : spelledName;
  const args = words.slice(cursor + 1);

  // `env` with nothing to run prints the whole environment, secrets included,
  // and it is checked HERE, above the opaque table, because `env <command>` is
  // opaque for a different reason (it re-launches something else with a
  // modified environment) and the dump would otherwise be denied as
  // unreadable rather than named for what it is (APRV-194).
  if (basename === "env" && args.filter((arg) => !isFlag(arg)).length === 0) {
    return { ok: true, class: CREDENTIAL_CLASS, rule: "env-dump" };
  }

  // A script named like a program main refuses as opaque (`./env cat f`,
  // `<gate>/bin/python3 -c …`) keeps that refusal: it is refused either way,
  // and main's reason is the one a reader recognises.
  const opaqueName = scriptPath ? spelledName : basename;
  const opaqueReason = OPAQUE_BINS[opaqueName];
  if (opaqueReason !== undefined) {
    return { ok: false, code: "opaque", detail: `${opaqueName} ${opaqueReason}` };
  }

  // APRV-510. The `exec.code` shape, read only when the caller opened the
  // class, and declined by anything that would make the hashed words differ
  // from the program that runs: an assignment prefix (`PYTHONSTARTUP`,
  // `NODE_OPTIONS`), a substitution anywhere in the segment, a heredoc, any
  // redirection other than a write to a discard device (stdin is a second
  // program, a write target is a second effect), a segment inside a subshell
  // (a redirection after its `)` feeds the program's stdin; refuter rS2), an
  // interpreter spelled by a relative path, or a source word the shell would
  // still change.
  const execWords = segment.words.slice(cursor + 1);
  const execShape =
    context.execCode === true &&
    !assigned &&
    !segment.heredoc &&
    !segment.stdinFed &&
    !segment.subshell &&
    segment.words.every((word) => word.substitutions.length === 0) &&
    redirects.every((redirect) => redirect.op !== "<" && isDiscardTarget(redirect.target.text)) &&
    (segment.words[cursor]?.exact ?? false) &&
    isExecCodeInterpreter(bin)
      ? execCodeShape(basename, args, execWords)
      : null;

  const inlineName = scriptPath ? spelledName : basename;
  const inlineFlags = INLINE_SOURCE_BINS[inlineName];
  if (inlineFlags !== undefined && hasFlag(args, inlineFlags) && execShape === null) {
    return { ok: false, code: "opaque", detail: `${inlineName} runs inline source` };
  }

  const positionals = args.filter((arg) => !isFlag(arg));
  // Each positional's literal `$` (its lexed word's own, by index).
  const positionalLiterals = args.flatMap((arg, index) => (isFlag(arg) ? [] : [wordLiterals[cursor + 1 + index]]));
  // Lead ruling L62013 (S2), fail closed: the organ-directory rule holds for
  // every command but the release list (redirects above were judged with it).
  organVerbs = !releasedFromOrganRule(segment);

  // APRV-520: a git global option that takes a value, or one this table does
  // not know, leaves the segment unclassified ({@link gitGlobalRefusal}). It is
  // checked before the credential and table reads below, because the first
  // positional they would read may be the option's value rather than the
  // subcommand, and refused rather than parsed so no spelling of it can turn
  // into an answer.
  //
  // APRV-521: so does an environment assignment in front of git that is not on
  // the closed list git(1) shows to be harmless ({@link gitAssignmentRefusal};
  // the words before a sandbox wrapper count, since the wrapper passes the
  // environment on), and a variable git could inherit that the line's own
  // shell sets ({@link gitEnvironmentWrite}). `GIT_PAGER=<cmd> git log` runs
  // `<cmd>`, and `GIT_DIR=x git status` reads another repository.
  if (basename === "git") {
    const assignmentRefusal = gitAssignmentRefusal(segment.words.slice(0, assignments.length));
    if (assignmentRefusal !== null) return { ok: false, code: "unclassified", detail: assignmentRefusal };
    if (context.shellEnvWrite !== undefined) {
      return {
        ok: false,
        code: "unclassified",
        detail: `no rule for git after ${context.shellEnvWrite} is set on the same command line: git and the programs it starts inherit the shell's exported environment`,
      };
    }
    const refusal = gitGlobalRefusal(args);
    if (refusal !== null) return { ok: false, code: "unclassified", detail: refusal };
  }

  // APRV-508 recheck S-R1: `printf -v NAME` assigns NAME, so `printf -v PATH
  // %s /tmp/x; cat f` is the bare `PATH=/tmp/x` the assignment rule above
  // refuses, spelled through a builtin. A steering NAME (a subscript stripped:
  // `PATH[0]` is PATH), or a NAME the text cannot read, is refused.
  if (basename === "printf") {
    for (let at = 0; at < args.length; at += 1) {
      const arg = args[at] as string;
      if (arg === "--") break;
      const name = arg === "-v" ? args[at + 1] : arg.startsWith("-v") ? arg.slice(2) : undefined;
      if (name === undefined) continue;
      const bare = name.replace(/\[.*$/su, "");
      if (/[$`]/u.test(name) || isSteeringAssignment(`${bare}=`)) {
        return {
          ok: false,
          code: "unclassified",
          detail: `no rule for printf -v ${name}: it sets a variable that steers which program or file later commands use`,
        };
      }
    }
  }

  // APRV-508 refutation S3: `test -v 'a[$(id)]'` evaluates the subscript as
  // arithmetic, and bash expands a `$(…)` inside it, so the operand runs a
  // command. `[` is `test`; both refuse a `-v`/`-R` operand carrying `[`, and
  // an unquoted substitution, whose output the shell would split into words
  // (a `-v` and a subscript among them) that this text never shows.
  if (basename === "test" || basename === "[") {
    const operandWords = segment.words.slice(cursor + 1);
    const probe = args.findIndex(
      (arg, at) => (arg === "-v" || arg === "-R") && (args[at + 1] ?? "").includes("["),
    );
    if (probe !== -1 || operandWords.some((word) => word.substitutions.length > 0 && !word.quoted)) {
      return {
        ok: false,
        code: "unclassified",
        detail: `no rule for ${basename} with an array subscript or an unquoted substitution: the shell may evaluate it as a command`,
      };
    }
  }

  // Credential material, below the opaque checks so `sudo cat .approval/env`
  // stays opaque (a refusal) rather than being softened into a request, and
  // above the binary table so a reader the table does not know (`base64`,
  // `xxd`, `less`) is named rather than answered `unclassified` (APRV-194).
  // APRV-503: the same tier read from the redirection targets, at the same
  // place in the order (`sudo cat < .approval/env` stays a refusal, and `less
  // < .approval/env` is named rather than `unclassified`).
  //
  // A credential path, named or redirected, never lowers a `log.mutate` or
  // `policy.core` answer (APRV-503 refutation, BLOCKING-1 and its named-argument
  // twin). Both classes outrank `account.credential` ({@link
  // outranksCredential}), and the open window refuses `log.mutate` with no
  // policy consulted while it bypasses `account.credential` under a policy that
  // does not load: `rm -rf .approval/log < .approval/env` and `cp .approval/env
  // .approval/log/events.jsonl` were both relabelled `account.credential` by an
  // early return here, and so both reached the log through a window. So the
  // credential answer is taken HERE only when the segment names no protected
  // path that outranks it. When one is named the answer is DEFERRED: the
  // segment goes on through the table and the protected scan exactly as it
  // would without the credential word, a protected class or a refusal stands,
  // and the credential class answers only where that walk ends on an answer it
  // is stricter than (a read, `gate.self`). Where the walk ends on the
  // protected class, the credential touch is carried beside it as a second
  // class of the command (`also`), never dropped. Write targets need no check
  // here: a protected one has already answered above, carrying it the same way.
  //
  // Fix round 4 (M(L5f-1)): the file a curl or wget upload or request-body
  // option reads is judged with the positionals, so `--upload-file=F`, `-TF`,
  // `--data=@F`, `-Ff=@F`, wget `--post-file=F`, `--body-file=F` and
  // `--input-file=F` take the class `-T F` and `--data @F` take (a credential
  // file `account.credential`, an organ its class). An embedded value whose
  // file the text cannot read is a credential read of an unknown file. The
  // upload's answer never displaces a download output that outranks the
  // credential class (`policy.core`, `fetch-output-unknown`): those answer below.
  const argFlags: ArgExpansion[] = segment.words
    .slice(cursor + 1)
    .map((word) => ({ splits: word.splits, expands: word.expands }));
  const fetched = fetchOutputs(basename, args, argFlags);
  const judged = fetched.sources.length === 0 ? positionals : [...positionals, ...fetched.sources];
  const fetchedOutputProtected = strictestProtected(
    [...fetched.files, ...fetched.directories.filter((directory) => directory !== ".")],
    protectedPaths,
  );
  const fetchOutranksCredential =
    fetched.unknown !== null || (fetchedOutputProtected !== null && outranksCredential(fetchedOutputProtected.surface));
  const uploadCredential = fetchOutranksCredential ? null : uploadCredentialTouch(fetched.sources, fetched.sourceUnknown);
  // Merge of APRV-511 and APRV-522: APRV-522's credential read words (option
  // and redirect targets, git's readers) and APRV-511's upload sources. An
  // upload option word APRV-522 also reads is named by the file it sends, as
  // APRV-511 names it; a positional or an environment reference keeps its own.
  const argCredential = credentialTouch(basename, args, wordLiterals.slice(cursor + 1));
  const credential =
    argCredential === null
      ? uploadCredential
      : uploadCredential !== null && argCredential.path !== undefined && !positionals.includes(argCredential.path)
        ? uploadCredential
        : argCredential;
  const redirectCredential = redirectCredentialTouch(readTargets, redirectTargets, readLiterals);
  // The copy table's reading of the argv and the copy family's unknown-word
  // test, made once for the credential tier and the walk (build-1's S5 on
  // #706: the credential copy read the argv a second time).
  let planMemo: { value: CopyPlan | null } | undefined;
  const argsPlan = (): CopyPlan | null => (planMemo ??= { value: copyPlan(basename, args) }).value;
  let unknownMemo: { value: string | null } | undefined;
  const argvUnknown = (): string | null => (unknownMemo ??= { value: copyArgvUnknown(args, argFlags) }).value;
  // The credential paths a copy WRITES ({@link credentialWrites}): folded
  // reading only, as the rest of this tier's additions (as spelled, main's).
  // Behind a wrapper the classifier has no rule for (`nice cp README.md
  // .approval/env`), the copy program's own table reads the words after it
  // ({@link wrappedProgram}; build-1's S1 on #706): the write's class is
  // added to main's answer as for plain `cp`. Only a copy program is read
  // so: behind a wrapper, a reader or a program with no table is left as main
  // answers it (`nice cat .approval/env`, `nice frobnicate README.md
  // .approval/env`).
  const wrapped = credential === null && redirectCredential === null ? null : wrappedProgram(basename, args);
  const peeled = wrapped !== null && wrapped.kind === "copy" && wrapped.at !== -1 ? wrapped : null;
  // The copy program's table reading of the words after it, made once.
  let peeledPlanMemo: { value: CopyPlan | null } | undefined;
  const peeledPlan = (): CopyPlan | null =>
    (peeledPlanMemo ??= { value: peeled === null ? null : copyPlan(peeled.basename, args.slice(peeled.at + 1)) }).value;
  const copyWrites =
    wrapped === null
      ? NO_CREDENTIAL_WRITES
      : peeled === null
        ? (foldedOnly(() => [credentialWrites(basename, args, argFlags, argsPlan, argvUnknown)])[0] ?? NO_CREDENTIAL_WRITES)
        : (foldedOnly(() => {
            const innerArgs = args.slice(peeled.at + 1);
            const innerFlags = argFlags.slice(peeled.at + 1);
            let innerUnknownMemo: { value: string | null } | undefined;
            const innerUnknown = (): string | null => (innerUnknownMemo ??= { value: copyArgvUnknown(innerArgs, innerFlags) }).value;
            // Cost (review-b's N1 on #714): where the table cannot read the
            // argv, {@link credentialWrites} reads EVERY word for a credential
            // path (`possible`), and behind a wrapper only the last slot's is
            // kept (below). So here only the last slot is read: the same
            // answer, without a spliced reading of every other word (`command
            // cp .approval/env -t $A1-$B1 …` read each `$Ai-$Bi` here and
            // again in the side scan, and past the spliced memo's size each
            // second read was made from nothing).
            const innerPlan = peeledPlan();
            if (innerPlan === null || innerPlan.unknown !== null || innerUnknown() !== null) {
              const innerOperands = innerArgs.filter((arg) => !isFlag(arg));
              const innerLast = innerOperands.length < 2 ? undefined : innerOperands[innerOperands.length - 1];
              const kept =
                innerLast === undefined
                  ? []
                  : innerArgs.flatMap((arg) => {
                      const equals = arg.indexOf("=");
                      return [arg, ...(equals === -1 ? [] : [arg.slice(equals + 1)])].filter((word) => word === innerLast);
                    });
              return [
                kept.length > 0 && isCredentialPathAsRead(innerLast as string) ? { words: new Set<string>(), landings: [], possible: kept } : NO_CREDENTIAL_WRITES,
              ];
            }
            const read = credentialWrites(peeled.basename, innerArgs, innerFlags, peeledPlan, innerUnknown);
            // The paths the table reads as WRITTEN (a destination word, a
            // landing). Where it cannot read the argv (`possible`: an option
            // it does not know, a word that may become one), only a credential
            // path in the copy's last slot is taken as written (`command cp
            // '$X' .approval/env`, `command cp --frob README.md .approval/env`);
            // any other credential path behind a wrapper is the read, as on
            // main (build-1's S2 on #701, the seat's ruling): `command cp
            // .approval/env '$X'`, `command cp --in=.approval/env notes.txt`,
            // and a lone operand (`command cp .approval/env -oX`).
            const operands = innerArgs.filter((arg) => !isFlag(arg));
            const last = operands.length < 2 ? undefined : operands[operands.length - 1];
            const possible = read.possible.filter((word) => word === last);
            return [
              read.words.size === 0 && read.landings.length === 0 && possible.length === 0 ? NO_CREDENTIAL_WRITES : { ...read, possible },
            ];
          })[0] ?? NO_CREDENTIAL_WRITES);
  const sideScan =
    credential === null && redirectCredential === null
      ? null
      : credentialSideScan(
          judged,
          readTargets,
          credentialWritesOnly(basename, args) || credentialProtectedScanKeeps(basename),
          protectedPaths,
        );
  const outranking =
    sideScan !== null && sideScan.found !== null && outranksCredential(sideScan.found.surface) ? sideScan.found : null;
  // Merge of APRV-511 and APRV-522: APRV-522's credential read words include
  // an upload's option words, so a credential answer is deferred, never taken
  // here, while a download output outranks it (`policy.core`,
  // `fetch-output-unknown` answer below), as APRV-511 keeps the upload's own.
  //
  // The credential answer taken here ends the walk, and the segment may still
  // WRITE protected paths that rank below the credential class (`cp
  // .approval/env .github/workflows/ci.yml`, `cp .approval/env CLAUDE.md`,
  // `tee .github/workflows/ci.yml < .approval/env`). The classifier's rank is
  // not a policy's order, so those classes are reported beside the credential
  // class as `more`, the way every other protected answer reports its other
  // targets: the protected answer the rest of this walk gives, the credential
  // words left out of its scans (they are the read: {@link
  // isCredentialReadWord}). The credential class still answers, first. The
  // walk goes on from here, so the segment is walked once, and the protected
  // scan of its words is the one already made ({@link credentialSideScan});
  // an unprotected answer further on adds nothing. Folded reading only
  // (`foldedOnly`): as spelled the credential answer is returned here, alone,
  // as it was.
  //
  // Where the rest of the walk REFUSES (`command cp .approval/env
  // .github/workflows/ci.yml`, `nice cp …`, `ditto …`, `python3 x.py …`: a
  // wrapper or a program with no rule), the credential class still answers,
  // as it did, and nobody can say what that program writes. So the protected
  // paths its words name are reported beside the credential class, from the
  // scan already made ({@link credentialSideScan}): otherwise one word in
  // front of `cp` took the workflow write off the answer again. The value of
  // an option or of a `key=value` word (`--out=.github/workflows/ci.yml`,
  // `of=.github/workflows/ci.yml`) is a word of such a program too, so it is
  // read with them; a credential file there is the read.
  //
  // Two more (build-1's S2 on #701, the lead's ruling CLAIMS L62362), after
  // those, one entry per class. The values attached to a short option
  // (`-o.github/workflows/ci.yml`, `-xo.github/workflows/ci.yml`) are read
  // as words the same way, every tail ({@link attachedOptionValues}: a tail
  // that names nothing protected adds nothing, so `-rf` adds nothing), the
  // credential reads among them left out. An `=` value or an attached value
  // that OUTRANKS the credential class (`-oAPPROVAL.md`, `--out=APPROVAL.md`,
  // `-t.approval/log`) leaves the line refused, as the same path as its own
  // word does (`frobnicate .approval/env APPROVAL.md` defers the credential
  // and the walk refuses): never less strict than that line. And a target
  // the shell still builds fails closed as `cp .approval/env $X` does,
  // `policy.core` `copy-target-unknown`: the first argument word whose value
  // the text cannot settle, by the flags the copy family's test reads
  // (`splits`, `expands`), the lexer's `exact` (a `$` inside double quotes,
  // an unquoted `~`) and its substitutions (`"$(…)"`). An option word over
  // {@link ATTACHED_TAIL_SCAN_BYTES} is not scanned tail by tail (the scan is
  // quadratic in the word): the line is refused. Every word counts,
  // `--` or not: nobody knows this program's operands, and a secret-named
  // variable is a word the shell builds like any other. Only a literal
  // credential path is left out as the read ({@link isCredentialArgWord});
  // `'$X'` is a literal.
  const answered = outranking === null && !fetchOutranksCredential ? (credential ?? redirectCredential) : null;
  if (answered !== null) {
    const refused: { outcome?: SegmentOutcome } = {};
    const more = foldedOnly((): ProtectedBeside[] => {
      const rest = restOfWalk();
      if (rest.ok) return protectedBeside(rest);
      // An opaque refusal of the walk (a shell string, a runner's refusal)
      // stands, fail closed: the credential answer alone would drop the
      // protected classes the walk's words earn. A wrapper no rule names keeps
      // main's answer, below.
      if (rest.code === "opaque") {
        refused.outcome = rest;
        return [];
      }
      // A copy that WRITES a credential path, and whose walk refuses: the
      // refusal stands (the review of the M1 fold on #706). Its answer at
      // dbebd65d was that walk, deferred; a refusal is the strictest answer,
      // so the union of main's answer and the write's class is the refusal.
      // Behind a wrapper the walk refuses for the wrapper (`no rule for
      // nice`), and main answered with the credential class and the branch
      // below: that answer is the one the write's class is added to.
      if (peeled === null && (copyWrites.words.size > 0 || copyWrites.landings.length > 0)) {
        refused.outcome = rest;
        return [];
      }
      const optionValues = args.flatMap((arg) => {
        const equals = arg.indexOf("=");
        if (equals === -1) return [];
        const value = arg.slice(equals + 1);
        return value.length === 0 || isCredentialReadWord(value, protectedPaths) ? [] : [value];
      });
      // An option word too long to scan tail by tail may carry any path, one
      // that outranks the credential among them: the line is refused, as a
      // short one that outranks it is (below).
      if (args.some(isLongAttachedOption)) {
        refused.outcome = rest;
        return [];
      }
      const attached = args.flatMap(attachedOptionValues).filter((value) => !isCredentialReadWord(value, protectedPaths));
      const optionHit = strictestProtected(optionValues, protectedPaths);
      const attachedHit = strictestProtected(attached, protectedPaths);
      if ([optionHit, attachedHit].some((hit) => hit !== null && outranksCredential(hit.surface))) {
        refused.outcome = rest;
        return [];
      }
      const builtAt = segment.words
        .slice(cursor + 1)
        .flatMap((word, at) =>
          (word.splits || word.expands || !word.exact || word.substitutions.length > 0) &&
          !isCredentialArgWord(word, protectedPaths, GLOB_READ_BINS.has(basename))
            ? [cursor + 1 + at]
            : [],
        );
      const built = builtAt.length === 0 ? undefined : segment.words[builtAt[0] as number];
      const named = [sideScan?.found ?? null, optionHit, attachedHit];
      const unknown: ProtectedBeside[] =
        built === undefined ? [] : [{ class: "policy.core", rule: "copy-target-unknown", path: built.text }];
      // build-1's S2 on #706: behind a wrapper, a target the shell builds
      // that the copy program writes is read as GLOB-WRITE reads plain
      // `cp`'s ({@link strictestProtectedWrite}: the `${X:-…}` default, every
      // guarded path a pattern may match), and each class a reading names
      // rides beside, after the unknown target (`command cp .approval/env
      // .gith*/workflows/ci.yml` names the workflow, as plain `cp` does). The
      // words read are the ones plain `cp`'s walk reads as written (its
      // `writtenOperands`): its sources are not. Only for a copy program
      // ({@link wrappedProgram}), behind a wrapper or not (`install`, which
      // has no rule, refuses its walk too): what a program with no table
      // writes is unknown, and a reader writes none of its operands.
      const copying = wrapped !== null && wrapped.kind === "copy" && builtAt.length > 0 ? wrapped : null;
      const copyArgs = copying === null ? [] : copying.at === -1 ? args : args.slice(copying.at + 1);
      const plan = copying === null ? null : copying.at === -1 ? argsPlan() : peeledPlan();
      const copyPositionals = copyArgs.filter((arg) => !isFlag(arg));
      // The words the copy writes. Beside its operands, the files an option
      // writes and the directories an option names (`rsync --log-file=V`,
      // `--write-batch=V`, `--backup-dir=V`, `--temp-dir=V`; the plan's
      // `files` and `anyName`), as plain `rsync`'s walk reads them
      // (review-b's M1 on #714): the same value as its own word (`--log-file
      // V`) was already read, as an operand.
      const written = ((): ReadonlySet<string> | null => {
        if (copying === null) return null;
        if (plan === null || !["cp", "ln", "install"].includes(copying.basename)) {
          return new Set([...globWriteOperands(copying.basename, copyPositionals), ...(plan === null ? [] : [...plan.files, ...plan.anyName])]);
        }
        if (plan.unknown !== null) return new Set([...plan.operands, ...plan.dests]);
        return new Set(plan.dests.length === 0 || plan.implicitDest === true ? [...copyPositionals, ...plan.dests] : plan.dests);
      })();
      // A built word that may also spell a credential path (`$A-$B` may
      // spell `.approval/env`, {@link isCredentialReadWord}) may be the read
      // or the write. In the copy's DESTINATION it takes both readings: the
      // credential class stays, and the write's classes ride beside it (the
      // automated security review of #714: a union, never one reading in
      // place of the other). The destination is the plan's when its argv
      // reads (`-t` included), else the last operand, as an unreadable argv's
      // credential path is read (S1 of #706), with the `-t` values such an
      // argv still names as destinations (review-b's M2 on #714: `nice cp
      // --frob -t $A-$B .approval/env`). Elsewhere (an `rsync` or `scp`
      // source, which `writtenOperands` counts as written) it stays the read,
      // as plain `cp`'s scans leave it, so a read through a wrapper takes no
      // write class (the read-only bar). A program that writes every path it
      // names keeps them all, as plain `mv` does ({@link credentialSideScan}'s
      // rule).
      const lastOperand = copyPositionals.length >= 2 ? copyPositionals.slice(-1) : [];
      const destination = new Set(
        plan !== null && plan.unknown === null && plan.dests.length > 0 && plan.implicitDest !== true
          ? plan.dests
          : [...lastOperand, ...(plan !== null && plan.unknown !== null ? (plan.targets ?? []) : [])],
      );
      const writesOnly = copying !== null && (credentialWritesOnly(copying.basename, copyArgs) || credentialProtectedScanKeeps(copying.basename));
      // Each built word is matched by its text and, for an option, by the
      // value it carries ({@link copyWordReadings}; review-b's M1 on #714):
      // `--target-directory=${X:-.approval/log}` writes its value, as the
      // same value as a word of its own does.
      const table = copying === null ? undefined : COPY_OPTION_TABLES[copying.basename];
      const builtWritten =
        written === null
          ? []
          : builtAt.flatMap((at) =>
              copyWordReadings((segment.words[at] as LexWord).text, table).filter(
                (text) => written.has(text) && (writesOnly || destination.has(text) || !isCredentialReadWord(text, protectedPaths)),
              ),
            );
      const reading =
        builtWritten.length === 0
          ? null
          : strictestProtectedWrite(
              builtWritten,
              protectedPaths,
              inexact,
              false,
              glob,
              null,
            );
      // The copy fills a destination it may name with any name, as plain
      // `cp`'s does: where that destination is a built word, an organ
      // directory its pattern may match takes its class too ({@link
      // organDestination}: `.gith*/workflows/ci.yml` may be under `.github`).
      const anyName = new Set(plan?.anyName ?? []);
      const organ = builtWritten.flatMap((text) => {
        const hit = anyName.has(text) ? organDestination(text, inexact, glob) : null;
        return hit === null ? [] : [hit];
      });
      const readings: ProtectedBeside[] = [...(reading === null ? [] : [reading, ...reading.others]), ...organ].map((hit) => ({
        class: hit.surface,
        rule: "protected-path",
        path: hit.path,
      }));
      return besideProtected(answered.class, named, "protected-path", [...unknown, ...readings]).more ?? [];
    });
    if (refused.outcome !== undefined) return refused.outcome;
    return addNamed(addWritten(addPossible({ ok: true, ...answered, ...(more.length === 0 ? {} : { more: [...more] }) })));
  }
  return addNamed(addWritten(addPossible(restOfWalk())));

  /**
   * #729's name rule (lead ruling L67634; the coordinator's read of the first
   * build): the classes a guarded name in a sed or git-output segment's words
   * takes ({@link guardedNameWrite}: the protected list and the credential
   * rows; and a `.git`, read as main reads a sed name, literally
   * ({@link sedLiteralGitWrite}) and, where the shell may glob the word, as
   * its pattern ({@link gitWriteRefinement}), from the line's own cd), ADDED beside the
   * answer the walk gives, never in its place: every class the walk reports
   * stays. A rule main has not: main's pass joins the line where it adds. A
   * refusal stays.
   */
  function addNamed(outcome: SegmentOutcome): SegmentOutcome {
    if (!outcome.ok || mainRulesOnly || outcome.class === GATE_SELF_CLASS) return outcome;
    // A piece is a pattern only inside a word with an UNQUOTED glob or brace
    // character (the lexer's `expands`; zsh's where the line may set options):
    // a quoted `.*` beside an unquoted `$V` is text. A `$` or a substitution
    // is never read as a name (a computed name stays open, N6).
    const globWord = containedInAny(
      segment.words.filter((word) => word.expands || (lineOptions && word.zshGlob !== false)).map((word) => word.text),
    );
    const patterned = (path: string): boolean => globWord(path) && !/[$`]/u.test(path) && !path.includes(SUBSTITUTION_SENTINEL);
    const named = guardedNameWrite(basename, args, protectedPaths, patterned, glob, context.shellDir);
    // Read as main reads a sed name: literally (sed expands nothing in a
    // name), and, where the shell may still glob the word, as its pattern.
    const gitPaths = guardedNameGitPaths(basename, args);
    const globbed = gitPaths.filter(patterned);
    // Main's S3 reading on a line that spells `.git` indirectly: a relative
    // name after a `cd` the text cannot place counts on that alone, as in
    // main. A piece holding a `$` or backtick counts as a name the shell may
    // still expand only where this segment expands something (a parameter or
    // command substitution, an unquoted leading `~`, zsh's `=cmd`): a `$` the
    // shell reads as text (`'s/\.git$//'`) expands nothing. Every piece is
    // also read literally first. Read only for a sed or git-output segment
    // with a name path, once per word, linear in it (a Set of the literal
    // dollars): an echo of a long run of quoted `${` pays nothing here.
    const shellExpands = (): boolean =>
      segment.words.some((word) => {
        if (word.substitutions.length > 0 || word.text.includes("`")) return true;
        if ((word.text.startsWith("~") && !word.exact) || (word.text.startsWith("=") && !word.quoted)) return true;
        if (!word.text.includes("$")) return false;
        const literal = new Set(word.literalDollars ?? []);
        for (let at = word.text.indexOf("$"); at !== -1; at = word.text.indexOf("$", at + 1)) if (!literal.has(at)) return true;
        return false;
      });
    // Placed from the line's `cd` and read through main's S3 rule: only the
    // paths of a word that may name a file (review-a's B and D at 10459164:
    // `sed -n "$V p"`, `sed -E 's#\.git$##'` after `cd $V` name none).
    const fileGitPaths = gitPaths.length === 0 ? [] : guardedNameScan(basename, args, [".git"], false, guardedNameFileWords(basename, args)).paths;
    const git =
      gitPaths.length === 0
        ? null
        : (sedLiteralGitWrite(gitPaths, undefined, false) ??
          sedLiteralGitWrite(
            context.lineNamesGit === true && !shellExpands() ? fileGitPaths.filter((path) => !/[$`]/u.test(path)) : fileGitPaths,
            context.shellDir,
            context.lineNamesGit === true,
          ) ??
          (globbed.length === 0 ? null : gitWriteRefinement([], globbed, context.shellDir, true, context.lineNamesGit === true)));
    // M3 (the coordinator's bar: an in-place spelling carries every class its
    // `-i` twin carries): where main reads the line as a read (`-Ei`, `-I`, a
    // `--in-place` prefix), its words are judged as main's `-i` operand scan
    // judges them, beside the walk's answer (main's credential read stays).
    const mainInPlace = hasFlag(args, ["--in-place"]) || args.some((arg) => arg.startsWith("-i") && !arg.startsWith("--"));
    const twin =
      basename === "sed" && !mainInPlace && sedEditsInPlace(args)
        ? strictestProtectedWrite([...new Set([...positionals, ...sedFileOperands(args)])], protectedPaths, inexact, true, glob)
        : null;
    const found: ProtectedBeside[] = [
      ...(twin === null ? [] : [twin, ...twin.others].map((hit) => ({ class: hit.surface, rule: "protected-path", path: hit.path }))),
      ...(named === null ? [] : [named, ...named.others].map((hit) => ({ class: hit.surface, rule: "protected-path", path: hit.path }))),
      ...(git === null ? [] : [{ class: git.class, rule: git.rule, ...(git.path === undefined ? {} : { path: git.path }) }]),
    ];
    if (found.length === 0) return outcome;
    markGlobWriteFired();
    const have = new Set([
      outcome.class,
      ...[outcome.also, outcome.patternAlso, outcome.parentAlso].flatMap((each) => (each === undefined ? [] : [each.class])),
      ...(outcome.more ?? []).map((entry) => entry.class),
    ]);
    const added: ProtectedBeside[] = [];
    for (const entry of found) {
      if (have.has(entry.class)) continue;
      have.add(entry.class);
      added.push(entry);
    }
    return added.length === 0 ? outcome : { ...outcome, more: [...(outcome.more ?? []), ...added] };
  }

  /**
   * The answer main gives a copy that writes a credential path ({@link
   * credentialWrites}: a credential destination word, or a source landing as
   * one), with the class each written path takes ADDED (build-1's M1 on #706,
   * the lead's ruling CLAIMS L62686: a union, never a swap). The line is
   * walked as main walks it, so every class main reports stays, in main's
   * order (`rsync -a --log-file=.approval/log/events.jsonl README.md
   * .approval/env` keeps `log.mutate`). Where main answered with the
   * credential class itself (`cp README.md .approval/env`), the write's class
   * answers first and the credential touch rides beside it, as for any path
   * that outranks the credential (`cp .approval/env APPROVAL.md`); elsewhere
   * the write's classes main lacks are added after main's. Where main's walk
   * ended on a branch that does not carry the credential touch (`cp -t
   * .approval/env APPROVAL.md`), it is carried. A refusal stays.
   */
  function addWritten(outcome: SegmentOutcome): SegmentOutcome {
    const touch = credential ?? redirectCredential;
    if (!outcome.ok || touch === null || (copyWrites.words.size === 0 && copyWrites.landings.length === 0)) return outcome;
    const hit = strictestProtected([...copyWrites.words, ...copyWrites.landings], protectedPaths);
    const written: ProtectedBeside[] = hit === null ? [] : [hit, ...hit.others].map((each) => ({ class: each.surface, rule: "protected-path", path: each.path }));
    if (hit !== null && outcome.class === touch.class && outcome.also === undefined && outranksCredential(hit.surface)) {
      const more: ProtectedBeside[] = [];
      for (const entry of [...(outcome.more ?? []), ...written.slice(1)]) {
        if (entry.class === hit.surface || entry.class === touch.class || more.some((have) => have.class === entry.class)) continue;
        more.push(entry);
      }
      return {
        ok: true,
        class: hit.surface,
        rule: "protected-path",
        path: hit.path,
        also: { class: outcome.class, rule: outcome.rule, ...(outcome.path === undefined ? {} : { path: outcome.path }) },
        ...(more.length === 0 ? {} : { more }),
      };
    }
    const have = new Set([outcome.class, ...(outcome.also === undefined ? [] : [outcome.also.class]), ...(outcome.more ?? []).map((entry) => entry.class)]);
    const also = outcome.also ?? (have.has(touch.class) ? undefined : touch);
    if (also !== undefined) have.add(also.class);
    const added: ProtectedBeside[] = [];
    for (const entry of [...written, { class: touch.class, rule: touch.rule, ...(touch.path === undefined ? {} : { path: touch.path }) }]) {
      if (have.has(entry.class)) continue;
      have.add(entry.class);
      added.push(entry);
    }
    if (also === outcome.also && added.length === 0) return outcome;
    return {
      ...outcome,
      ...(also === undefined ? {} : { also }),
      ...(added.length === 0 && outcome.more === undefined ? {} : { more: [...(outcome.more ?? []), ...added] }),
    };
  }

  /**
   * The answer with the protected class of each credential path an
   * unreadable copy may write ({@link CredentialWrites.possible}) added after
   * every class it already reports, one entry per class. A refusal stays.
   */
  function addPossible(outcome: SegmentOutcome): SegmentOutcome {
    if (copyWrites.possible.length === 0 || !outcome.ok) return outcome;
    const hit = strictestProtected(copyWrites.possible, protectedPaths);
    if (hit === null) return outcome;
    const have = new Set([outcome.class, ...(outcome.also === undefined ? [] : [outcome.also.class]), ...(outcome.more ?? []).map((entry) => entry.class)]);
    const added: ProtectedBeside[] = [];
    for (const each of [hit, ...hit.others]) {
      if (have.has(each.surface)) continue;
      have.add(each.surface);
      added.push({ class: each.surface, rule: "protected-path", path: each.path });
    }
    return added.length === 0 ? outcome : { ...outcome, more: [...(outcome.more ?? []), ...added] };
  }

  /**
   * The walk from the credential tier on. Its body keeps the indentation it
   * had as the tail of {@link commandAnswer}, so the change that made it a
   * function moves no line.
   */
  function restOfWalk(): SegmentOutcome {
  // Where the credential answer was taken above, the protected scans below
  // read the words {@link credentialSideScan} read, the credential read left
  // out, and the effectful scan's text answer IS that scan (GLOB-WRITE's
  // readings, landings and destinations judge the same words, and the copy
  // plan without the read). Otherwise every word, as before.
  const besideRead = answered === null ? null : sideScan;
  const deferredCredential = credential ?? redirectCredential;
  const sub = positionals[0] ?? null;
  const substituted = segment.words
    .slice(cursor + 1)
    .some((word) => word.substitutions.length > 0);
  const binExact = (segment.words[cursor] as LexWord).exact;
  const rule = matchRule(basename, sub, args, substituted, assigned, assignments, bin, execShape !== null, binExact);
  if (rule === null) {
    // `defaults.unclassified_command: abstain` (ClassifierContext.noRuleSegments).
    // FAIL CLOSED. The segment stands in as no-rule only when no word of it
    // (the binary, assignments, flags with their dashes stripped, positionals,
    // redirect targets) looks like a path or carries anything the shell would
    // still change: no `/`, no leading `~` or `.`, no glob or brace character,
    // no `$`, no `=` or `:`, no substitution, no single-dash word longer than
    // two characters; when it has no heredoc, here-string or other stdin-fed
    // body; when no cwd it is judged from is inside a dot-directory, a
    // protected path or a credential home; and when no word, as written or
    // resolved against each of those cwds, names a protected path or a
    // credential. Anything else keeps the refusal.
    const lexWords = [...segment.words, ...redirects.map((redirect) => redirect.target)];
    const cwds = (context.noRuleCwds ?? []).map((dir) => dir.replace(/\/+$/u, ""));
    const resolvedWords = lexWords.flatMap((word) => cwds.map((dir) => `${dir}/${word.text}`));
    const cwdRefused = cwds.some(
      (dir) =>
        dir.split("/").some((part) => part.startsWith(".")) ||
        strictestProtected([dir, `${dir}/`], protectedPaths) !== null ||
        isCredentialPathAsRead(dir) ||
        isCredentialPathAsRead(`${dir}/`),
    );
    const guarded =
      cwdRefused ||
      segment.heredoc ||
      segment.stdinFed ||
      segment.bodySubstitutions.length > 0 ||
      redirects.some((redirect) => redirect.op === "<") ||
      lexWords.some((word) => !word.exact || word.substitutions.length > 0 || noRuleWordRefused(word.text)) ||
      deferredCredential !== null ||
      fetched.unknown !== null ||
      fetchedOutputProtected !== null ||
      strictestProtected([...lexWords.map((word) => word.text), ...resolvedWords], protectedPaths) !== null ||
      lexWords.some((word) => isCredentialPathAsRead(word.text, wordFacts(word))) ||
      resolvedWords.some((word) => isCredentialPathAsRead(word)) ||
      // F-12 fold (review-b N2): APFS and the default macOS volume are case-
      // insensitive, so `>> approval.md` is the policy file. Fail closed: a bare
      // word that names a protected file or a credential in ANY case refuses.
      lexWords.some((word) => protectedNameFolded(word.text, protectedPaths) || isCredentialPathAsRead(foldNameLower(word.text))) ||
      // F-12 fold (review-b M1, laundering): a known command behind a word the
      // table does not know (`uv run npm publish`, `caffeinate -i npm publish`,
      // `su x -c 'npm publish'`) is not a no-rule segment. Last, so it runs
      // only for a segment every other guard let through.
      // F-12 fold (SEC-4): a binary the rule table KNOWS, with a subcommand no
      // row lists (`npm pub`, a git or gh alias, `make <target>`), is a miss on
      // a known program, not a no-rule segment: today's deny.
      knownRuleBin(basename) ||
      // F-12 fold round 2 (review-b CS2): a harness name or an alias of one
      // (`claude-bountify`, `claude-b1`, `claude-edge`, `claude-crash`) is
      // never a no-rule segment: today's deny.
      harnessNamed(basename) ||
      // F-12 fold (SEC-2, SEC-3): APFS folds case and Unicode, so `NPM
      // publish`, `ｎｐｍ publish` or a lookalike letter may run a real binary.
      // An ALLOWLIST: the command word and every later word (each is read as a
      // command by the tail check below) must be lower-case ASCII.
      (context.noRuleSegments === true && segment.words.slice(cursor).some((word) => !NO_RULE_COMMAND_WORD.test(word.text))) ||
      (context.noRuleSegments === true && tailReachesRule(segment, protectedPaths, context, 0));
    return {
      ok: false,
      code: "unclassified",
      // SEC-4: only a binary no row names is a plain no-rule miss for the tail check
      // (CS2: nor is a harness name, so `frobnicate claude-b1 -p hi` keeps the deny).
      ...(knownRuleBin(basename) || harnessNamed(basename) ? {} : { ruleless: true as const }),
      ...(guarded ? {} : { noRule: true as const }),
      detail:
        sub === null
          ? `no rule for ${basename}`
          : `no rule for ${basename} ${sub}`,
    };
  }

  const ctx: RuleContext = {
    bin: basename,
    binWord: cliWordOf(segment.words[cursor]),
    args,
    argWords: segment.words.slice(cursor + 1).map(cliWordOf),
    positionals,
    sub,
    substituted,
    assigned,
    assignments,
    context,
  };
  if (gateBesideSlot !== null) gateBesideSlot.push(...gateBesideFor(ctx));
  const refined = rule.refine === undefined ? null : rule.refine(ctx);
  if (rule.refine !== undefined && refined === null) {
    return { ok: false, code: "opaque", detail: `${basename} runs inline source` };
  }
  // APRV-283: a refinement that carries its own reason for being unreadable.
  if (refined !== null && "opaque" in refined) {
    return { ok: false, code: "opaque", detail: refined.opaque };
  }
  if (refined !== null && "unclassified" in refined) {
    return { ok: false, code: "unclassified", detail: refined.unclassified };
  }
  let cls = refined === null ? rule.class : refined.class;
  let ruleId = refined === null ? rule.id : refined.rule;
  // The value a refinement bound, when one did (APRV-352). Same field and same
  // meaning as the protected-path binding above: the words the classifier
  // matched, verbatim, so an approver is told WHICH refs a deletion names
  // rather than being handed a class and left to re-read the command.
  const boundPath = refined !== null && "path" in refined ? refined.path : undefined;

  // APRV-540: a reader is classified by the assignments in front of it, not
  // only by its verb. Once the table names the command a read, an assignment
  // off the closed admitted lists ({@link readerAssignmentRefusal}; the words
  // before a sandbox wrapper count, as for git) leaves the segment
  // `unclassified`, and so does a steering name the line's own shell sets
  // ({@link ClassifierContext.readerEnvWrite}). `PATH=. cat f` runs `./cat`,
  // and `GH_PAGER=./x gh pr diff 1` runs `./x`. Here, ahead of every
  // protected, write and scope answer below, so no later answer softens it:
  // the refusal is a deny under every policy, and every answer it replaces is
  // an allow, an ask or a deny.
  //
  // `cd`, spelled bare, is the one reader left to its own rules: POSIX's
  // intrinsic utility, never looked up on PATH, it runs and loads nothing, and
  // the two variables it reads from a prefix (`CDPATH`, `HOME`) are already
  // modelled where it lands (APRV-508's recheck, fix M-B of the credential
  // pass, fold 15 of the parents rule), which answer more exactly than a
  // refusal here would. Bare means the word right after the assignments, not
  // the command behind a sandbox wrapper: there the assignment steers the
  // wrapper (`PATH=. approval sandbox -- cd x` runs `./approval`).
  if (cls.startsWith("read.") && afterAssignments !== "cd") {
    const readerRefusal = readerAssignmentRefusal(segment.words.slice(0, assignments.length), basename);
    if (readerRefusal !== null) return { ok: false, code: "unclassified", detail: readerRefusal };
    if (context.readerEnvWrite !== undefined) {
      return {
        ok: false,
        code: "unclassified",
        detail: readerEnvWriteRefusal(context.readerEnvWrite, basename),
      };
    }
  }

  // APRV-511 refuter S1: a download's output file is a write target, whatever
  // class the fetch earned (`curl -o ~/.hermes/plugins/x/__init__.py URL` is
  // `read.web` by its method). A protected output answers with its class, as a
  // redirection onto it would.
  // Refuter S3: the destination directory a copy, move, link or install names
  // in a flag (`-t<dir>`, `--target-directory=<dir>`) is a write target too;
  // `-t <dir>` already reaches the positional scan below.
  const copyFamily = ["cp", "mv", "ln", "install"].includes(basename);
  // GLOB-WRITE: the words this command writes through, read as the shell may
  // still read them ({@link globWriteOperands}).
  // Review of 039b840a (finding 2): a copy tool's argv read by its option
  // table, so an option's value is never taken for the destination.
  const plan = argsPlan();
  // Lead ruling L61587: a recursive delete, move or chmod of a PARENT of an
  // organ directory (`rm -rf .`, `mv "$PWD" ../x`, `chmod -R 000 ~`), decided
  // by the hook's listing of it ({@link organParentClass}).
  // Review of e6b7bf97 (1): with no destination read, or an implied one,
  // every positional is judged, as main judged them.
  const writtenOperands =
    plan !== null && ["cp", "ln", "install"].includes(basename)
      ? plan.unknown !== null
        ? [...plan.operands, ...plan.dests]
        : plan.dests.length === 0 || plan.implicitDest === true
          ? [...positionals, ...plan.dests]
          : plan.dests
      : globWriteOperands(basename, positionals);
  // Lead ruling L62013 (S2): the parents rule reads the operands of the
  // commands that remove, move or change access to everything below them
  // ({@link organParentOperands}); a released plain `mkdir` or `touch` has none.
  // Not every command's: an operand the text cannot place is `policy.core`
  // here, fail closed, so reading every command's operands would make
  // `git push origin $BRANCH` and `rm ../sibling/file` policy.core.
  // Lead ruling L62511 (S-C): a `find … -delete` its name tests narrow by
  // text is still read from its start paths, by what the guarded folders
  // below them hold ({@link organParentClass}).
  const findNarrowed =
    organVerbs && basename === "find" && args.includes("-delete") && !args.some((arg) => ["-exec", "-execdir", "-ok", "-okdir"].includes(arg))
      ? findNarrowPatterns(args, protectedPaths, segment.words.slice(cursor + 1))
      : null;
  const parentOperands = !organVerbs
    ? []
    : findNarrowed !== null
      ? findStartPaths(args)
      : organParentOperands(basename, args, positionals, plan, segment.words.slice(0, cursor), protectedPaths, segment.words.slice(cursor + 1));
  const organParent =
    context.organParentsOff === true || mainRulesOnly
      ? { named: null, git: new Set<string>() }
      : organParentClass(parentOperands, segment.words, protectedPaths, glob.disk, context.lineAssigned, context.organCdParent === true, {
          ...(findNarrowed === null ? {} : { findPatterns: findNarrowed }),
          strictUnreadable: basename === "chmod" && (hasFlag(args, ["--recursive"]) || hasShortFlag(args, ["R"])),
          positionalsSet: context.organPositionalsSet === true,
          nameref: context.organNameref === true,
        });
  // A `.git` the parents rule found below an operand, as a hit of its own
  // where nothing else names it (lead ruling L62511, S-E part 2: `mv "$PWD"
  // /tmp/zz` in a workspace holding only `.git`).
  const organParentGit: { surface: string; path: string } | null =
    organParent.git.size > 0 ? { surface: "vcs.history.rewrite", path: [...organParent.git][0] as string } : null;
  if (organParent.named !== null || organParent.git.size > 0) {
    // A GLOB-WRITE-family rule (main has none): the main pass joins the line
    // (lead ruling L61926), as it does for #686's rules.
    markGlobWriteFired();
    if (glob.tracker !== undefined) glob.tracker.parent = true;
  }
  // A set, not a scan per word (review A686-FOLD2, M2): the same answer.
  const writtenSet = new Set(writtenOperands);
  const writtenInexact = (text: string): boolean => writtenSet.has(text) && inexact(text);
  const targetDirectories = copyFamily ? copyTargetDirectories(args) : [];
  // Fix round 3 (S(open)): what the shell may still do to each argv word
  // (`argFlags`, and `fetched` from it, are read above the credential tier).
  // A directory a download writes server-chosen names into is judged as the
  // directory: an organ directory, or the home root, is an organ write.
  const fetchedDirectories = fetched.directories.filter((directory) => directory !== ".");
  const fetchedProtected = strictestProtectedWrite(
    [...fetched.files, ...targetDirectories, ...fetchedDirectories],
    protectedPaths,
    inexact,
    false,
    glob,
  );
  const copyUnknown = copyFamily ? argvUnknown() : null;
  // The effectful scan by text, as `laterProtected` reads it: the positionals
  // (and an upload's sources) with the prose skip, and the `<` targets.
  // Beside a credential answer taken above it is the scan {@link
  // credentialSideScan} already made of the same words. (The effectful answer
  // below adds GLOB-WRITE's readings and landings to the same words.)
  const effectfulProtected = (): ProtectedHit | null =>
    besideRead !== null
      ? besideRead.found
      : strongerProtected(strictestProtected(judged, protectedPaths, true), strictestProtected(readTargets, protectedPaths));
  // The copy-unknown scan's words: every positional and `<` target, no prose
  // skip. A copy has no upload sources, so the side scan's words are its
  // positionals.
  const copyWords = besideRead !== null ? [...besideRead.positionals, ...besideRead.reads] : [...positionals, ...readTargets];
  const copyNamed = (): ProtectedHit | null => strictestProtected(copyWords, protectedPaths);
  // GLOB-WRITE's copy plan for the landing and destination scans below:
  // beside a credential answer taken above, a word that is the credential
  // read is not a place anything lands ({@link CredentialSideScan.scans}), as
  // it is out of every other protected scan: it leaves the destinations, the
  // directories any name may land in and the files written
  // (`cp .github/workflows/ci.yml .approval/env` lands no
  // `.approval/env/ci.yml`). A credential SOURCE still lands in the other
  // destinations: `<dest>/<its basename>` is a path in the destination, not
  // the read (`cp .approval/env .github/workflows/` writes
  // `.github/workflows/env`), so a copy answers as the same copy of an
  // ordinary file does. `writtenOperands` above keeps the whole plan: which
  // word is the destination does not change.
  const landingPlan: CopyPlan | null =
    plan === null || besideRead === null
      ? plan
      : {
          ...plan,
          dests: plan.dests.filter(besideRead.scans),
          anyName: plan.anyName.filter(besideRead.scans),
          files: plan.files.filter(besideRead.scans),
        };
  // What the scans below this point answer with when an earlier answer does
  // not end the walk first: the copy-unknown scan, or the effectful scan. An
  // earlier answer reports these classes beside its own.
  const laterProtected = (): ProtectedHit | null => {
    if (copyUnknown !== null) return copyNamed();
    if (cls.startsWith("read.") || cls === GATE_SELF_CLASS) return null;
    if (deferredCredential !== null && outranking !== null) return outranking;
    return effectfulProtected();
  };
  if (fetchedProtected !== null) {
    return {
      ok: true,
      class: fetchedProtected.surface,
      rule: "protected-path",
      path: fetchedProtected.path,
      ...besideProtected(fetchedProtected.surface, foldedOnly(() => [fetchedProtected, laterProtected()])),
    };
  }
  // APRV-511 review: a download whose output this table cannot know (an
  // option it does not know, an ambiguous prefix, a config file or string) is
  // a write to an unknown target, and an unknown target may be an organ.
  if (fetched.unknown !== null) {
    return {
      ok: true,
      class: "policy.core",
      rule: "fetch-output-unknown",
      path: fetched.unknown,
      ...besideProtected("policy.core", foldedOnly(() => [laterProtected()])),
    };
  }
  // Fix round 3 (S(open)): a copy, move or link argv word the shell may still
  // turn into an option (`cp $X f`, `cp *.md d/`, `mv {-t,DIR} f`) may name
  // the destination, so the destination is unknown: `policy.core`, unless a
  // named path already earns a class at least as strict (the log).
  if (copyUnknown !== null) {
    const named = strictestProtectedWrite(
      copyWords,
      protectedPaths,
      writtenInexact,
      false,
      glob,
      strictestProtected(copyWords, protectedPaths, false),
      besideRead === null ? [...positionalLiterals, ...readLiterals] : [],
    );
    if (named !== null && protectedRank(named.surface) <= protectedRank("policy.core")) {
      return {
        ok: true,
        class: named.surface,
        rule: "protected-path",
        path: named.path,
        // Lead ruling L62483 (true class): the parents rule's classes ride
        // beside, `.git` alone below the parent too (L62511, S-E part 2).
        ...besideProtected(named.surface, [named, organParent.named, organParentGit]),
      };
    }
    return {
      ok: true,
      class: "policy.core",
      rule: "copy-target-unknown",
      path: copyUnknown,
      ...besideProtected("policy.core", [named, organParent.named, organParentGit]),
    };
  }

  // GLOB-WRITE: a command that writes a file through its own words (`sort -o
  // F`, `uniq in F`, sed's `w F`, `tar --file=F`; {@link readWriteTargets})
  // or through git's (`git log --output=F`; {@link gitWriteTargets}) writes
  // that file, so a protected one, spelled plainly, by a pattern or by a
  // `${…}` default, takes its class as a redirection onto it would. Whatever
  // the segment's class (build-2, review-a's M2 and M3 on #721): `sed -i`
  // is a workspace write and `git stash show` a commit, and each still
  // writes the file it names. A read answers with it here; any other class
  // takes it beside its own protected scan below.
  // A sed script's `w` files are read as main reads them, wherever main
  // reads the line as a read (lead ruling L67634): a read, and an in-place
  // spelling main took for one (`-Ei`, `-I`: M1's twins keep main's reading).
  // A guarded name on a sed line, or on a git line with an output option, is
  // {@link guardedNameWrite}'s, added beside the walk's answer ({@link addNamed}).
  const mainReadsSed = basename === "sed" && !(hasFlag(args, ["--in-place"]) || args.some((arg) => arg.startsWith("-i") && !arg.startsWith("--")));
  const outputs =
    mainRulesOnly || cls === GATE_SELF_CLASS
      ? []
      : [
          ...(basename === "sed" && !cls.startsWith("read.") && !mainReadsSed ? sedOwnWrites(args) : readWriteTargets(basename, args)),
          ...(basename === "git" ? gitWriteTargets(args) : []),
        ];
  const outputWritten = outputs.length === 0 ? null : strictestProtectedWrite(outputs, protectedPaths, inexact, false, glob);
  if (outputWritten !== null) markGlobWriteFired();
  if (outputWritten !== null && cls.startsWith("read.")) {
    // This answer comes before main's `.git` reading of git's own words
    // (below), which main reaches for a git read: its class rides beside
    // (review-a's N1 on #729: `git log --output .approval/log/*` kept
    // `vcs.history.rewrite`, from a glob that may name `.git`).
    const gitDir =
      basename === "git"
        ? gitWriteRefinement(writeTargets, gitWriteTargets(args), context.shellDir, true, context.lineNamesGit === true, (word) =>
            organParent.git.has(word) || dotGlobNamesGit(word, inexact, glob) || splicedNamesGit(word, inexact, glob),
          )
        : null;
    if (gitDir !== null && protectedRank(gitDir.class) < protectedRank(outputWritten.surface)) {
      return { ok: true, class: gitDir.class, rule: gitDir.rule, path: gitDir.path, ...besideProtected(gitDir.class, [outputWritten]) };
    }
    const besideGit = gitDir === null ? [] : [{ class: gitDir.class, rule: gitDir.rule, path: gitDir.path }];
    return { ok: true, class: outputWritten.surface, rule: "protected-path", path: outputWritten.path, ...besideProtected(outputWritten.surface, [outputWritten], "protected-path", besideGit) };
  }
  // A writer's `--option=value` (`eslint --output-file=F`, `tsc --outFile=F`,
  // `tar --create --file=F`): the value is judged as the same word spelled
  // after the option is (`--output-file F`, a positional), with the prose skip.
  // The shell globs the whole word, `--opt=` and all, so a `*` or `?` in the
  // value expands to nothing (`npm test -- --grep=*`); a brace does expand.
  const joinedValues = mainRulesOnly || !cls.startsWith("files.write.") ? [] : args.filter((arg) => arg.startsWith("--") && arg.includes("=")).map((arg) => arg.slice(arg.indexOf("=") + 1));
  const joinedWritten = joinedValues.length === 0 ? null : strictestProtectedWrite(joinedValues, protectedPaths, (word) => /[{$`]/u.test(word) && inexact(word), true, glob);
  if (joinedWritten !== null) markGlobWriteFired();
  const ownWritten = strongerProtected(outputWritten, joinedWritten);

  // A protected path anywhere in an effectful segment takes that path's class:
  // the command is editing the gate, whatever else it is doing. Every
  // positional is scanned, source and destination alike, so `cp` stays
  // direction-blind — a copy OUT of the policy directory is as gated as a copy
  // into it, because the classifier cannot tell which argument the binary will
  // treat as the destination and guessing would be the ungated direction.
  //
  // This is the ONE scan that skips prose (APRV-409, `skipProse`): a positional
  // is whatever the author quoted, and an acceptance criterion that opens with
  // a directory path is a sentence rather than a file. Redirection targets
  // above, and the apply-patch and file-tool paths elsewhere, are paths by
  // construction and are not offered the skip.
  //
  // APRV-503: an INPUT redirection's target is scanned here too, as the named
  // argument it stands in for (`node x.js < APPROVAL.md` is `node x.js
  // APPROVAL.md` with the file on stdin), and without the prose skip, because a
  // redirection target is a path by construction. Its direction is known to be a
  // read, so this is the stricter of two defensible answers, which is the one
  // the protected tier takes everywhere else. A read segment keeps `read.*`
  // either way: `cat < APPROVAL.md` reads the policy as `cat APPROVAL.md` does.
  //
  // The rule, stated exactly. The strictest surface among the positionals and
  // the `<` targets answers; on equal rank the positional's path is the one
  // bound. So a `<` target can move an effectful segment only to a STRICTER
  // protected class than its positionals earned (`node CLAUDE.md < APPROVAL.md`
  // is `policy.core`), never to a looser one, and a segment whose positionals
  // earn no protected class can only move from its own class to a protected one.
  if (!cls.startsWith("read.") && cls !== GATE_SELF_CLASS) {
    // A deferred credential answer (above) names the path that outranked it,
    // which is the strictest protected path among the words that are not the
    // credential read itself: the segment's answer without that word.
    //
    // The credential touch is NOT dropped (APRV-503 recheck, SHOULD-FIX-R1): it
    // rides beside the protected class as a second class of the command, so
    // the precedence above decides what the segment is called and never what a
    // policy gets to see. A policy holding `account.credential` stricter than
    // `policy.core` still refuses `cp .approval/env APPROVAL.md`, and SPEC.md
    // §7's "a copy is classified `account.credential` in either direction"
    // holds as written.
    if (deferredCredential !== null && outranking !== null) {
      // GLOB-WRITE here too (#682; codex's HOLD at d24f98ab): a word the
      // command writes that the shell may still glob is judged by every
      // guarded path it could name, as the operand scan below judges it.
      // `rm -rf .approval/* < .approval/env` deletes `.approval/log`, so
      // `log.mutate` answers, `policy.core` and the credential read beside
      // it. Only a raise changes the answer: with none it is `outranking`.
      const patterned = judged.filter(writtenInexact);
      const plain = patterned.length === 0 ? null : strictestProtected(patterned, protectedPaths, true);
      const read = patterned.length === 0 ? null : strictestProtectedWrite(patterned, protectedPaths, writtenInexact, true, glob);
      const raised = read !== null && (plain === null || protectedRank(read.surface) < protectedRank(plain.surface));
      const answer = strongerProtected(raised ? (strongerProtected(outranking, read) ?? outranking) : outranking, ownWritten) ?? outranking;
      return {
        ok: true,
        class: answer.surface,
        rule: "protected-path",
        path: answer.path,
        also: deferredCredential,
        ...besideProtected(answer.surface, [answer]),
      };
    }
    // GLOB-WRITE: a word the command WRITES that the shell may still glob, or
    // fill from a `${…}` default, is judged by every guarded path it could name
    // ({@link globWriteOperands}).
    // Beside a credential answer taken above, the words are the ones
    // {@link credentialSideScan} read, the credential read left out, and its
    // text answer of them is handed in: the protected scan is made once.
    const operandNamed =
      besideRead === null
        ? strictestProtectedWrite(judged, protectedPaths, writtenInexact, true, glob, strictestProtected(judged, protectedPaths, true), positionalLiterals)
        : strictestProtectedWrite(besideRead.positionals, protectedPaths, writtenInexact, true, glob, besideRead.named);
    // Lead ruling L61195 (b): a copy, move, link or install into a DIRECTORY
    // writes `<dir>/<basename of each source>`, so that file is judged too
    // (`cp evil/settings.json .claude/` is `.claude/settings.json`).
    const landed = landingPlan === null ? null : copyLandings(landingPlan, inexact, glob, protectedPaths);
    // Review of b402adec (M2): a destination any name may land in that is a
    // guarded directory or under one, and a source landing AS one
    // (`cp -r evil/.claude .`). The ancestor rule is the follow-up's (L61320).
    const organDest = [
      // A destination is a path by construction, whitespace and all (review of 8e1e84ae, 4).
      ...(landingPlan?.anyName ?? []).map((dest) => organDestination(dest, inexact, glob)),
      ...(landed?.plain ?? []).map((path) => organDestination(path, () => false, glob)),
      // A landing the shell may still glob (`ln -s ../evil/.git?ub`), as a pattern.
      ...(landed?.patterns ?? []).map((path) =>
        organDestination(path, () => true, {
          options: glob.options,
          budget: glob.budget,
          off: glob.off,
          ...(glob.tracker === undefined ? {} : { tracker: glob.tracker }),
        }),
      ),
      ...(landingPlan?.files.length ? [strictestProtectedWrite(landingPlan.files, protectedPaths, inexact, false, glob)] : []),
    ].reduce<{ surface: string; path: string } | null>(
        (best, hit) => (hit !== null && (best === null || protectedRank(hit.surface) < protectedRank(best.surface)) ? hit : best),
        null,
      );
    const landedNamed =
      landed === null
        ? organDest
        : (() => {
            // The inert landings copyLandings left out fold the policy's entry
            // segments here, as their scans would have ({@link copyLandings}).
            if (landed.quietFold !== null) foldNameExact(landed.quietFold);
            // Landings are paths by construction, judged after lexical normalisation.
            const plainText = strictestProtected(
              landed.plain.map((path) => {
                const { absolute, parts } = lexicalParts(path);
                return (absolute ? "/" : "") + parts.join("/");
              }),
              protectedPaths,
              false,
            );
            const plainHit =
              organDest !== null && (plainText === null || protectedRank(organDest.surface) < protectedRank(plainText.surface)) ? organDest : plainText;
            const patternHit = strictestProtectedWrite(landed.patterns, protectedPaths, () => true, false, {
              options: glob.options,
              budget: glob.budget,
              off: glob.off,
              ...(glob.tracker === undefined ? {} : { tracker: glob.tracker }),
            });
            return plainHit === null || (patternHit !== null && protectedRank(patternHit.surface) < protectedRank(plainHit.surface)) ? patternHit : plainHit;
          })();
    // The operands', the landing's and the parents rule's answers, as one
    // answer: a landing or a parent answers only where it is stricter, and
    // every other class always rides beside (#690; automated security review
    // of 79150dc4, a).
    const namedOperand = strongerProtected(operandNamed, landedNamed === null ? null : { ...landedNamed, others: [] });
    const parentNamed = organParent.named;
    const named = strongerProtected(strongerProtected(namedOperand, parentNamed === null ? null : { ...parentNamed, others: [] }), ownWritten);
    const touched = strongerProtected(named, besideRead === null ? strictestProtected(readTargets, protectedPaths) : besideRead.fed);
    if (touched !== null) {
      return {
        ok: true,
        class: touched.surface,
        rule: "protected-path",
        path: touched.path,
        ...besideProtected(touched.surface, [touched]),
      };
    }
  }

  // APRV-503: a credential answer deferred above, because the segment also
  // names a protected path that outranks it. The walk did not end on that
  // protected class (a reader, or the gate's own CLI, is not scanned), so it
  // ended on an answer the credential class is stricter than, and the credential
  // class answers: `cat .approval/log/events.jsonl < .approval/env` reads the
  // environment map. A named credential is reported ahead of a redirected one.
  if (deferredCredential !== null) return { ok: true, ...deferredCredential };

  // A read command with a write redirection writes. `ls > out.txt` creates a
  // file, and the class has to say so.
  const readBeforeRedirect = cls.startsWith("read.") && basename !== "curl" && basename !== "wget" && basename !== "git";
  if (cls.startsWith("read.") && writeTargets.length > 0) {
    cls = "files.write.workspace";
    ruleId = "redirect-write";
  }

  // APRV-518. A write into a git directory can arm a push: `printf '[remote
  // "origin"]\n\tpush = :refs/heads/lane\n' >> .git/config && git push origin`
  // deleted `lane` on git 2.50.1 while it read as a workspace write and an
  // implicit trunk push. The configuration is `.git/config`, and a hook under
  // `.git/hooks/` runs on the next push, so ANY write whose target has a
  // `.git` segment (any case: `.GIT/config` is the same file on a
  // case-insensitive filesystem) takes the class of the strictest push it can
  // arm. Redirection targets always; positionals (and `--flag=value` values)
  // of a segment that is not a read, since the text cannot say which one the
  // binary writes, except `git`'s own. A word with whitespace in it is prose,
  // not a path.
  // `curl -o` / `wget -O` write a file while reading as `read.web`, so their
  // words are scanned too.
  // Follow-up, item B: a read-class command that writes a file through one
  // of its own words (`sort -o`, `uniq in out`, sed's `w`).
  const readOutputs = readWriteTargets(basename, args);
  if (
    (!cls.startsWith("read.") || basename === "curl" || basename === "wget" || basename === "git" || readOutputs.length > 0) &&
    cls !== GATE_SELF_CLASS
  ) {
    const flagValues = args
      .filter((arg) => isFlag(arg) && arg.includes("="))
      .map((arg) => arg.slice(arg.indexOf("=") + 1));
    // `git`'s own words are not file writes: `--git-dir=x/.git` names the
    // repository it runs against, and the git rows classify what git writes
    // (a `git config` write has no row and stays refused).
    // S2: an attached short option's value (`-o.git/config`, `-t.git/hooks`,
    // `-C.git`) and an operand's `key=value` value (`dd of=.git/config`) name
    // where the binary writes as surely as a separate word does.
    const attached = args.flatMap(attachedOptionValues);
    const operandValues = args
      .filter((arg) => !isFlag(arg) && arg.includes("="))
      .map((arg) => arg.slice(arg.indexOf("=") + 1));
    // Second review, S2: git's own words are judged only where git writes a
    // file through them ({@link gitWriteTargets}).
    // Follow-up, item A: a read whose only write is its redirection writes
    // nothing through its own words (`cat .git/HEAD > /tmp/x` reads `.git`
    // and writes `/tmp/x`), so only the redirection targets and the outputs
    // the read names itself (item B) are judged.
    // A sed name is judged BOTH ways, a hit from either counting: as its
    // literal text, since sed expands nothing in a `w` name
    // ({@link sedLiteralGitWrite}), and as a shell word, since the shell
    // expands an unquoted script word before sed sees it (`-e
    // w.g{i,}t/config` reaches sed as `w.git/config`).
    const sedLiteral = basename === "sed" && readBeforeRedirect;
    const named =
      basename === "git"
        ? gitWriteTargets(args)
        : readBeforeRedirect
          ? sedLiteral
            ? []
            : readOutputs
          : [...positionals, ...flagValues, ...attached, ...operandValues];
    const gitWrite =
      gitWriteRefinement(writeTargets, named, context.shellDir, true, context.lineNamesGit === true, (word) =>
        // Lead ruling L61587: a parent whose listing holds `.git`.
        organParent.git.has(word) || dotGlobNamesGit(word, inexact, glob) || splicedNamesGit(word, inexact, glob),
      ) ??
      (sedLiteral
        ? (sedLiteralGitWrite(readOutputs, context.shellDir, context.lineNamesGit === true) ??
          gitWriteRefinement([], readOutputs, context.shellDir, true, context.lineNamesGit === true))
        : null);
    if (gitWrite !== null) {
      // Through an output main's table has not, main's pass must join the line.
      if (readOutputs.length > 0) markGlobWriteFired();
      return { ok: true, ...gitWrite, ...(sandbox === null ? {} : { sandbox }) };
    }
  }

  // APRV-347, last because it is the narrowest: a read whose target the TEXT
  // places outside every root the caller named. Only `read.shell` is scoped —
  // `read.web` reaches no file, and a segment that has already taken a
  // protected, credential or write class is not a read at all. The relative
  // and symlinked cases are deliberately NOT decided here; they are left at
  // `read.shell` for the hook's disk pass, which tightens and never loosens.
  if (cls === "read.shell" && (context.readRoots ?? []).length > 0) {
    // APRV-522 (S2): a `<` target is opened for reading whatever the binary
    // is, so it is scoped for every binary, and a substitution's escaped read
    // counts as the segment's own.
    const escaped =
      escapedReadTarget(basename, positionals, args, context.readRoots ?? []) ??
      redirectReadEscape(readTargets, context.readRoots ?? []) ??
      substitutedEscape;
    if (escaped !== null) {
      return {
        ok: true,
        class: READ_OUT_OF_SCOPE_CLASS,
        rule: escaped.rule,
        path: escaped.path,
        ...(sandbox === null ? {} : { sandbox }),
      };
    }
  }

  // APRV-510: the program, for the hook to hash. Attached only when the
  // segment's FINAL class is `exec.code`: a protected or credential answer
  // above has already replaced it, and carries no program.
  const execCode: ExecCodeSource | null =
    cls === EXEC_CODE_CLASS && rule.id === EXEC_CODE_ROW && execShape !== null
      ? {
          interpreter: basename,
          mode: execShape.mode,
          source: args[execShape.index] as string,
          argv: words.slice(cursor),
          sourceIndex: execShape.index + 1,
        }
      : null;

  return {
    ok: true,
    class: cls,
    rule: ruleId,
    ...(boundPath === undefined ? {} : { path: boundPath }),
    ...(sandbox === null ? {} : { sandbox }),
    ...(execCode === null ? {} : { execCode }),
  };
  }
  }
}

/**
 * Classify a shell command line into the classes it would produce.
 *
 * Every segment must classify: one unreadable segment refuses the whole
 * command, because a command line's effect is the union of its parts and a
 * partial answer would authorize the parts we happened to understand.
 *
 * `protectedPaths` is `policy.protected_paths` (APRV-107), added to the
 * built-in protected set rather than replacing it. Omitting it classifies
 * against the built-ins alone, which is the strictly narrower answer, so a
 * caller that forgets it under-reports the protected classes rather than inventing an
 * authorization; every enforcement path passes the loaded policy's list.
 *
 * Since APRV-266 an entry may be `{path, class}`, routing that path family to a
 * `policy.edit` sub-class. The classifier stays what it was: the entry's class
 * is DATA it copies out of the policy, matched by the same segment matcher as
 * every other entry, so this resolves no autonomy at all.
 *
 * `context` (APRV-267) carries the machine facts a caller has resolved: today
 * only `scratchRoots`. It behaves exactly as `protectedPaths` does: omitting it
 * yields the strictly narrower answer, because every rule that reads it can only
 * ever LOOSEN a class, and no rule reads it to loosen a protected or credential
 * one.
 */
/**
 * A word a no-rule stand-in may not carry (`defaults.unclassified_command:
 * abstain`): anything that looks like a path or that the shell would still
 * change. `/`, `$`, `=`, `:`, a glob or brace character anywhere, or a leading
 * `~` or `.` once a flag's dashes are stripped.
 */
function noRuleWordRefused(text: string): boolean {
  const bare = text.replace(/^-+/u, "");
  const joinedShortFlag = text.startsWith("-") && !text.startsWith("--") && text.length > 2;
  return joinedShortFlag || /[/$=:*?[\]{}]/u.test(text) || bare.startsWith("~") || bare.startsWith(".");
}

/**
 * The command words that change the shell's directory: bash's three and zsh's
 * `chdir` (F-12 fold, review-b M2b: Claude Code runs Bash commands in $SHELL,
 * zsh on macOS). No other bash, zsh, dash or ksh builtin changes it; an alias,
 * a function or `AUTO_CD` can (Known limits).
 */
const DIRECTORY_VERBS: ReadonlySet<string> = new Set(["cd", "pushd", "popd", "chdir"]);

/**
 * The only spelling a word the no-rule guard reads as a command may have (F-12
 * fold, SEC-2/SEC-3): lower-case ASCII letters, digits and `_ . + / -`. An
 * allowlist, because APFS folds case and Unicode (`NPM`, `ｎｐｍ`, a letter with
 * a diacritic, a Cyrillic lookalike may all reach a real binary).
 */
const NO_RULE_COMMAND_WORD = /^[a-z0-9_.+/-]+$/u;

/** Every binary some row of {@link COMMAND_RULES} names (F-12 fold, SEC-4). */
let KNOWN_RULE_BINS: ReadonlySet<string> | null = null;
function knownRuleBin(basename: string): boolean {
  KNOWN_RULE_BINS ??= new Set(COMMAND_RULES.flatMap((rule) => rule.bins));
  return KNOWN_RULE_BINS.has(basename);
}

/**
 * A command word that names an agent harness or an alias of one (F-12 fold
 * round 2, review-b CS2): `claude`, `codex`, `hermes`, `cursor`, `muse`,
 * `grok`, alone or followed by `-` or `_` and anything (`claude-bountify`,
 * `claude-b1`, `claude-edge`, `claude-crash`, `cursor-agent`). Claude Code's
 * Bash tool keeps the user's shell aliases, and a text classifier cannot see
 * an alias, so such a word never stands in as a no-rule segment: today's deny.
 */
const HARNESS_NAMED = /^(?:claude|codex|hermes|cursor|muse|grok)(?:[-_].*)?$/u;
function harnessNamed(basename: string): boolean {
  return HARNESS_NAMED.test(basename);
}

/** Words past which the no-rule tail check refuses outright (fail closed). */
const NO_RULE_TAIL_WORDS = 64;
/** Nesting of quoted scripts the tail check reads before it refuses. */
const NO_RULE_TAIL_DEPTH = 3;

/**
 * Does a no-rule segment hand any of its later words to a command the rule
 * table knows (F-12 fold, review-b M1: laundering)? Every tail `words[i..]`
 * (i >= `from`) is classified as a segment of its own with the stand-in OFF;
 * any answer other than the plain no-rule miss (a class, an opaque or any
 * other refusal) answers yes. This is also where `command` and `builtin` are
 * TRANSPARENT, as bash reads them: `command npm publish` runs `npm publish`,
 * so its tail is classified and the segment keeps today's deny. Deliberately
 * not a classified answer for the whole segment: the classifier without the
 * key stays as it was, and a runner never earns an allow its bare form would
 * need a policy row for. A word carrying a space or a shell operator
 * (`su x -c 'npm publish'`, `osascript -e 'do shell script "…"'`) is read as
 * the script a runner may hand to a shell: it must lex, and each of its
 * segments is judged the same way from its first word. Fail closed: too many
 * words, too deep a nesting, a script that does not lex or carries an opaque
 * construct answers yes.
 */
function tailReachesRule(
  segment: LexSegment,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
  depth: number,
  from = 1,
): boolean {
  if (depth > NO_RULE_TAIL_DEPTH || segment.words.length > NO_RULE_TAIL_WORDS) return true;
  const off: ClassifierContext = { ...context, noRuleSegments: false, execCode: false };
  for (let at = from; at < segment.words.length; at += 1) {
    const words = segment.words.slice(at);
    // SEC-2/SEC-3: a word read as a command is lower-case ASCII or refused.
    if (!NO_RULE_COMMAND_WORD.test((words[0] as LexWord).text)) return true;
    const outcome = classifySegment({ ...segment, words }, protectedPaths, off);
    if (outcome.ok || outcome.ruleless !== true) return true;
  }
  for (const word of segment.words) {
    if (!/[\s;&|<>()`'"\\]/u.test(word.text)) continue;
    if (quotedScriptRefused(word.text, protectedPaths, context, depth)) return true;
  }
  return false;
}

/**
 * SEC-1: a quoted script stands in only as ONE plain segment that passes the
 * no-rule guard itself; anything else is today's deny. Defence in depth (F-12
 * fold round 2, review-b CN1): through {@link classifyCommand} every word that
 * carries a space or a quote is refused first by the SEC-3 allowlist, so this
 * check is reached today only by its unit test (tests/cli-hook-abstain.test.ts
 * (z7)). It stays so that a later widening of the allowlist cannot open it.
 */
export function quotedScriptRefused(
  script: string,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
  depth: number,
): boolean {
  const inner = lex(script);
  if (!inner.ok || inner.segments.length !== 1) return true;
  const part = inner.segments[0] as LexSegment;
  return innerPartRefused(part, protectedPaths) || tailReachesRule(part, protectedPaths, context, depth + 1, 0);
}

/**
 * The no-rule guard applied to a script lexed out of a quoted word (F-12 fold,
 * SEC-1): no redirection, heredoc, stdin feed, subshell, substitution or
 * opaque construct; no word that is not a literal, looks like a path, changes
 * directory, or names a protected file or a credential in any case; and a
 * command word of lower-case ASCII only (SEC-2, SEC-3).
 */
function innerPartRefused(part: LexSegment, protectedPaths: readonly ProtectedPathEntry[]): boolean {
  return (
    part.opaque !== null ||
    part.heredoc ||
    part.stdinFed ||
    part.subshell ||
    part.redirects.length > 0 ||
    part.bodySubstitutions.length > 0 ||
    !NO_RULE_COMMAND_WORD.test(part.words[0]?.text ?? "") ||
    part.words.some(
      (word) =>
        !word.exact ||
        word.substitutions.length > 0 ||
        noRuleWordRefused(word.text) ||
        DIRECTORY_VERBS.has(word.text.split("/").pop() ?? "") ||
        protectedNameFolded(word.text, protectedPaths) ||
        strictestProtected([word.text], protectedPaths) !== null ||
        isCredentialPathAsRead(word.text, wordFacts(word)) ||
        isCredentialPathAsRead(foldNameLower(word.text)),
    )
  );
}

/**
 * Does `text`, compared without case, name a protected file by its basename
 * (F-12 fold, review-b N2)? The built-in names and the policy's own entries.
 * Read only by the no-rule guard, where rule (1) has already refused any word
 * with a `/` or a leading `.`, so a bare name is the whole question.
 */
function protectedNameFolded(text: string, protectedPaths: readonly ProtectedPathEntry[]): boolean {
  const folded = foldNameLower(text);
  if (folded.length === 0) return false;
  const names = [
    ...CORE_FILENAMES,
    ...PROTECTED_FILENAMES,
    ...protectedPaths.map((entry) => (typeof entry === "string" ? entry : entry.path)),
  ];
  return names.some((name) => foldNameLower(name.split("/").filter((part) => part.length > 0).pop() ?? "") === folded);
}

/**
 * May any segment change the shell's directory (`defaults.unclassified_command:
 * abstain`)? Judged from the LEXED words, every word of every segment (so a
 * runner, `builtin`, a shell keyword like `if`, `while` or `!` in front of it
 * changes nothing): any word whose dequoted basename is `cd`, `pushd` or `popd`
 * answers yes. Every substitution body (in a word, a redirection or a heredoc
 * body) is lexed and judged the same way. Fail closed: a command word (the
 * first after the assignments) that is not a literal, or a body that does not
 * lex, answers yes.
 */
function segmentsMayChangeDirectory(segments: readonly LexSegment[], depth = 0): boolean {
  if (depth > 8) return true;
  for (const segment of segments) {
    const bodies = [
      ...segment.bodySubstitutions,
      ...segment.words.flatMap((word) => word.substitutions),
      ...segment.redirects.flatMap((redirect) => redirect.target.substitutions),
    ];
    for (const body of bodies) {
      const inner = lex(body);
      if (!inner.ok || segmentsMayChangeDirectory(inner.segments, depth + 1)) return true;
    }
    const commandWord = segment.words.find((word) => !word.assignment);
    if (commandWord !== undefined && !commandWord.exact) return true;
    if (segment.words.some((word) => DIRECTORY_VERBS.has(word.text.split("/").pop() ?? ""))) return true;
  }
  return false;
}

/**
 * Classify a command line, in both name readings (`name-fold.ts`).
 *
 * The line is classified with guarded names folded (how APFS opens them), and
 * again as spelled (how every guard read names before they folded) whenever
 * the two readings can differ. The answer is the folded one, plus every class
 * the as-spelled answer gives a segment that the folded answer for the same
 * segment text lacks, as its own entry over that text (the shape a pipeline
 * and APRV-503's `also` entry already have), so a reader of `segments` and
 * `classes` judges both without learning a new field. A refusal in either
 * reading refuses the line, the folded one first. So the classes this
 * returns always contain the classes the as-spelled reading alone returns,
 * and a policy that judges each class cannot answer a folded spelling more
 * lightly than it answered that spelling before names folded.
 */
export function classifyCommand(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  context: ClassifierContext = {},
): CommandClassification {
  return withClassifyCall(() => unionNameReadings(eachNameReading(() => classifyCommandAsRead(command, protectedPaths, context))));
}

/**
 * {@link classifyCommand} in the CURRENT name reading only. For a caller that
 * runs a larger chain in both readings and joins them with
 * {@link unionNameReadings} itself (the hook's `classifyForHook`); anything
 * else asks {@link classifyCommand}.
 */
export function classifyCommandInThisReading(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  context: ClassifierContext = {},
): CommandClassification {
  return withClassifyCall(() => classifyCommandAsRead(command, protectedPaths, context));
}

/**
 * {@link classifyCommandInThisReading} with every GLOB-WRITE rule off: the
 * row main's own classifier gives a segment, before #686 raises a write
 * pattern to the class it may reach. Read by the hook's write pass to pick
 * how a segment's words are read; never a decision on its own.
 */
export function classifyCommandInThisReadingWithMainRules(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[] = [],
  context: ClassifierContext = {},
): CommandClassification {
  return withMainRules(() => classifyCommandAsRead(command, protectedPaths, context));
}

/**
 * Join a classification's name readings (`[folded]`, `[folded, asSpelled]`,
 * or the folded answer once per equal claim and then the as-spelled one) as
 * {@link classifyCommand} states: the folded answer, then each later
 * reading's segment whose class the answer so far lacks for that segment
 * text; a refusal in any reading refuses, the folded one first.
 */
export function unionNameReadings(readings: readonly CommandClassification[]): CommandClassification {
  const [folded, ...others] = readings;
  if (folded === undefined) throw new TypeError("unionNameReadings needs the folded reading");
  if (!folded.ok) return folded;
  for (const other of others) if (!other.ok) return other;
  if (others.length === 0) return folded;
  const segments = [...folded.segments];
  const classes = [...folded.classes];
  // Keyed, so a line of many segments joins in linear time.
  const key = (segment: ClassifiedSegment): string => `${segment.class}\u0000${segment.text}`;
  const have = new Set(segments.map(key));
  const known = new Set(classes);
  for (const other of others) {
    if (!other.ok) continue;
    for (const segment of other.segments) {
      if (have.has(key(segment))) continue;
      have.add(key(segment));
      segments.push({ ...segment });
      if (!known.has(segment.class)) {
        known.add(segment.class);
        classes.push(segment.class);
      }
    }
  }
  return { ok: true, segments, classes };
}

function classifyCommandAsRead(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): CommandClassification {
  // Dollar quotes read, and where one was, main's reading beside (see `withDollarQuotesKept`).
  const readings = eachDollarQuoteReading(() => classifyCommandAsReadBeside(command, protectedPaths, context));
  return readings.length === 1 ? readings[0] : unionNameReadings(readings);
}

function classifyCommandAsReadBeside(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): CommandClassification {
  if (mainRulesOnly) return classifyCommandAsReadWithRules(command, protectedPaths, context);
  // THE SEAM (lead ruling L61926): where a GLOB-WRITE rule fired, main's
  // answer for the line joins this one; a refusal in it refuses.
  const outer = globWriteFired;
  globWriteFired = false;
  try {
    const result = classifyCommandAsReadWithRules(command, protectedPaths, context);
    if (!globWriteFired) return result;
    const outerRefused = mainClobberRefused;
    mainClobberRefused = false;
    try {
      let main = withMainRules(() => classifyCommandAsReadWithRules(command, protectedPaths, context));
      // Lead ruling L62319: main refused a zsh clobber redirect that this
      // reading read at the word zsh writes (a form it does not read refused
      // `result` above). Main's pass runs again reading the form as bash
      // does, and that answer joins, so the file bash writes rides beside and
      // any other refusal main has still refuses the line.
      if (!main.ok && result.ok && mainClobberRefused) main = withClobberAsBash(() => withMainRules(() => classifyCommandAsReadWithRules(command, protectedPaths, context)));
      return unionNameReadings([result, main]);
    } finally {
      mainClobberRefused = outerRefused;
    }
  } finally {
    globWriteFired = outer;
  }
}

function classifyCommandAsReadWithRules(
  command: string,
  protectedPaths: readonly ProtectedPathEntry[],
  context: ClassifierContext,
): CommandClassification {
  const lexed = lex(command);
  if (!lexed.ok) {
    return { ok: false, code: "unparseable", segment: command.trim(), detail: lexed.detail };
  }
  if (lexed.segments.length === 0) {
    return { ok: false, code: "unclassified", segment: command.trim(), detail: "empty command" };
  }

  // APRV-521: a variable git could inherit, set by this line's own shell,
  // reaches every git segment on the line and in its substitutions.
  const shellEnvWrite = context.shellEnvWrite ?? gitEnvironmentWrite(lexed.segments) ?? undefined;
  if (shellEnvWrite !== undefined) context = { ...context, shellEnvWrite };
  // APRV-540: a name that steers a reader, set the same way, reaches every
  // reader on the line and in its substitutions.
  const readerEnvWrite =
    context.readerEnvWrite ?? gitEnvironmentWrite(lexed.segments, isReaderSteeringName, isHarmlessReaderAssignment) ?? undefined;
  if (readerEnvWrite !== undefined) context = { ...context, readerEnvWrite };

  const segments: ClassifiedSegment[] = [];
  const classes: string[] = [];
  // APRV-510 (security review, finding 1): once a segment may have changed
  // what a bare name resolves to, `exec.code` is closed for the rest of the
  // line, so a later `python3 -c` keeps its pre-APRV-510 refusal.
  let execContext = context;
  // `defaults.unclassified_command: abstain`: a command that changes directory
  // anywhere, judged from its lexed command words (subshells and every
  // substitution body included, fail closed on a word that is not a literal),
  // moves where a no-rule segment's words land, so no segment of it stands in.
  const movesDirectory = context.noRuleSegments === true && segmentsMayChangeDirectory(lexed.segments);
  // APRV-518 (S1): where the line's literal `cd`s have moved the shell, so a
  // relative write after `cd .git` is judged where it lands.
  let shellDir: ShellDir | null = context.shellDir === undefined ? SHELL_DIR_START : context.shellDir;
  // Second review, S3: the line may carry `.git` to a write through a variable
  // or a substitution it sets itself. An inner script (`bash -c '…'`, a
  // substitution body) reads its own text too, on top of what its line
  // spells: a spelling inside single quotes is no substitution to the outer
  // line, and is one to the script (substitution fold).
  // A substitution body the line's reading already went through is not read
  // again (review of the substitution fold, M1): that reading found nothing,
  // and this one would find the same.
  const lineNamesGit =
    context.lineNamesGit === true || (context.bodyAlreadyRead !== true && lineSpellsGitIndirectly(lexed.segments));
  const spelledSegments = new WeakSet<LexSegment>(lexed.segments);
  // GLOB-WRITE (lead ruling L60846): an option this line (or a script inside
  // it) may set is read. Dot matching set earlier or in a profile is read on
  // every line (L61492, L61497).
  const lineSetsDotglob = context.lineSetsDotglob === true || lineMaySetDotglob(command);
  // GLOB-WRITE (L61167): a relative pattern is placed by the caller's cwd only
  // on a line that cannot move the shell first.
  // Review of 6e3cbc9e: listings are used only on a line where nothing else
  // can create, move, link or extract a file before or beside the pattern
  // (M2), and a `~` prefix only on a line that names no `HOME` (M3).
  const lineMovesDir = context.globDisk !== undefined && segmentsMayChangeDirectory(lexed.segments);
  const globDisk =
    context.globDisk === undefined
      ? undefined
      : {
          ...context.globDisk,
          relativeOk: context.globDisk.relativeOk !== false && !lineMovesDir,
          lineMovesDir: context.globDisk.lineMovesDir === true || lineMovesDir,
          homeOk: context.globDisk.homeOk !== false && !command.includes("HOME"),
          listingsOk: context.globDisk.listingsOk !== false && lineListingSafe(command, lexed.segments),
          singleSegment: context.globDisk.singleSegment !== false && lexed.segments.length === 1,
        };
  const diskField = {
    ...(globDisk === undefined ? {} : { globDisk }),
    // Review-b M1: ONE matcher budget for the whole line and every script read inside it.
    globBudget: context.globBudget ?? { left: GLOB_GUARD_STEP_CAP },
  };
  const lineAssigned = lineAssignments(lexed.segments, context.lineAssigned);
  const homesField = homesAssignedBare(lexed.segments, context.lineAssignedHomes);
  context = { ...context, lineNamesGit, lineSetsDotglob, ...diskField, spelledSegments, bodyAlreadyRead: false, lineAssigned, ...homesField };
  execContext = { ...execContext, lineNamesGit, lineSetsDotglob, ...diskField, spelledSegments, bodyAlreadyRead: false, lineAssigned, ...homesField };
  // Lead ruling L62435 (S2, narrow): a `cd` to a parent spelling earlier on the line.
  let cdParent = context.organCdParent === true;
  // Security review of the fold, 15, 19 and 20: the token `CDPATH` anywhere
  // on the line, in the raw text or in a word after the shell's quoting
  // (`C"D"PATH=..`), or a binding builtin that names a variable the text
  // cannot read (`read "$v"`), counts as setting it.
  const cdpathToken = /(?:^|[^A-Za-z0-9_])CDPATH(?![A-Za-z0-9_])/u;
  // Security review of the fold, 27 and 28: `set`, `shift` or `eval` may set
  // the positionals; a `declare`/`typeset`/`local` nameref may alias any
  // variable, CDPATH included.
  const runs = (segment: LexSegment): string => {
    const at = builtinWordAt(segment.words);
    return at === -1 ? "" : (segment.words[at]?.text.split("/").pop() ?? "");
  };
  // 28b: any word of the segment the text cannot read may be `-n`.
  const declaresNameref = (segment: LexSegment): boolean => {
    const at = builtinWordAt(segment.words);
    const opaque = (text: string): boolean => /[$`]/u.test(text) || text.includes(SUBSTITUTION_SENTINEL) || text.includes(PARAMETER_MARK);
    return ["declare", "typeset", "local"].includes(runs(segment)) && segment.words.slice(at + 1).some((word) => /^[-+][A-Za-z]*n/u.test(word.text) || opaque(word.text));
  };
  const lineNameref = context.organNameref === true || lexed.segments.some(declaresNameref);
  // 27b: a function definition, `source`/`.` with arguments, a zsh `argv`
  // assignment or a numeric name assigned also set the positionals.
  const setsPositionals = (segment: LexSegment): boolean => {
    const name = runs(segment);
    if (["set", "shift", "eval", "function"].includes(name)) return true;
    const at = builtinWordAt(segment.words);
    return (name === "source" || name === ".") && segment.words.length > at + 2;
  };
  const linePositionals =
    context.organPositionalsSet === true ||
    lexed.segments.some(setsPositionals) ||
    /(?:^|[^A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_-]*\s*\(\s*\)/u.test(command) ||
    /(?:^|[\s;&|(])function\s/u.test(command) ||
    /(?:^|[^A-Za-z0-9_])argv(?:\[[^\]]*\])?\+?=/u.test(command) ||
    /(?:^|[\s;&|(])[0-9]+\+?=/u.test(command);
  const lineSetsCdpath =
    context.organCdpath === true ||
    lineNameref ||
    cdpathToken.test(command) ||
    lexed.segments.some((segment) => segment.words.some((word) => cdpathToken.test(word.text)) || bindsUnreadableName(segment));
  execContext = { ...execContext, organCdpath: lineSetsCdpath, organPositionalsSet: linePositionals, organNameref: lineNameref };
  for (const segment of lexed.segments) {
    if (execContext.execCode === true && movesNameResolution(segment)) {
      execContext = { ...execContext, execCode: false };
    }
    execContext = { ...execContext, shellDir, organCdParent: cdParent };
    shellDir = nextShellDir(segment, shellDir);
    if (!cdParent && segmentCdsToParent(segment, globDisk, lineSetsCdpath)) cdParent = true;
    // APRV-380. A LOGIN-SHELL WRAPPER is classified by the script it runs.
    // `loginShellScript` states the exact shape and why this is not the second
    // parser `OPAQUE_BINS` refuses; the inner classification is run with
    // `unwrapShell: false`, so a shell nested inside the script stays opaque
    // and the recursion is one level deep by construction.
    const script = context.unwrapShell === false ? null : loginShellScript(segment);
    if (script !== null) {
      // APRV-510: and with `exec.code` closed. `bash -c` and `sh -c` stay out of
      // the class's scope, so a program inside an unwrapped shell script keeps
      // the refusal it had before the class existed.
      // F-12 fold (review-b M2a): the inner script runs in the directory the
      // OUTER command moved to, which the inner scan cannot see, so after an
      // outer cd/pushd/popd/chdir no inner segment stands in.
      // Lead ruling L62319: a script bash or sh runs reads `>!` as bash
      // does, so there the zsh clobber forms keep main's refusal.
      const savedShell = clobberShellNotZsh;
      clobberShellNotZsh = loginShellName(segment) !== "zsh";
      let inner: CommandClassification;
      try {
        inner = classifyCommandAsRead(script, protectedPaths, {
          ...context,
          shellDir: execContext.shellDir ?? null,
          unwrapShell: false,
          execCode: false,
          noRuleSegments: context.noRuleSegments === true && !movesDirectory,
        });
      } finally {
        clobberShellNotZsh = savedShell;
      }
      if (!inner.ok) {
        // The refusal is the INNER one, reported against the inner segment: an
        // operator told `hook-opaque` for `zsh` learns nothing, and one told
        // which part of their script could not be read can rewrite it.
        return inner;
      }
      // Spliced rather than collapsed into one segment: a script is a command
      // line and its parts have their own classes, which is the thing a
      // one-class answer would lose.
      for (const found of inner.segments) {
        segments.push(found);
        if (!classes.includes(found.class)) classes.push(found.class);
      }
      continue;
    }
    // Review-b S1: a pattern reading never takes a class AWAY. Where it raised
    // the segment, the plain (text-only) answer is classified too, and a
    // different one rides beside the raised class (`patternAlso`), so a policy
    // that prices the plain class stricter than the raised one still sees it.
    const tracker: { raised: boolean; parent?: boolean } = { raised: false };
    const raisedOutcome = classifySegment(segment, protectedPaths, { ...execContext, globTracker: tracker });
    const patterned = tracker.raised
      ? besidePlain(raisedOutcome, classifySegment(segment, protectedPaths, { ...execContext, globPatternsOff: true }))
      : raisedOutcome;
    // Lead ruling L61587: the parents rule adds its class and never takes one
    // away. Where it fired, the segment is classified without it too, and that
    // class (an ordinary write included) rides beside: under a policy that
    // holds files.write.workspace stricter than policy.edit, `chmod -R 000 .`
    // in a tree holding `.github` keeps main's answer.
    const outcome = tracker.parent === true ? besideParent(patterned, classifySegment(segment, protectedPaths, { ...execContext, organParentsOff: true })) : patterned;
    if (!outcome.ok && outcome.noRule === true && context.noRuleSegments === true && !movesDirectory) {
      segments.push({ text: segment.text, class: NO_RULE_CLASS, rule: "no-rule", noRule: outcome.detail });
      if (!classes.includes(NO_RULE_CLASS)) classes.push(NO_RULE_CLASS);
      continue;
    }
    if (!outcome.ok) {
      return { ok: false, code: outcome.code, segment: segment.text, detail: outcome.detail };
    }
    segments.push({
      text: segment.text,
      class: outcome.class,
      rule: outcome.rule,
      ...(outcome.path === undefined ? {} : { path: outcome.path }),
      ...(outcome.sandbox === undefined ? {} : { sandbox: outcome.sandbox }),
      ...(outcome.execCode === undefined ? {} : { execCode: outcome.execCode }),
    });
    if (!classes.includes(outcome.class)) classes.push(outcome.class);
    // APRV-503 recheck: the credential touch a protected answer outranked, as
    // its own entry over the same segment text. The shape a pipeline already
    // has (one entry per class-bearing part), so every reader of `segments`
    // and `classes` sees it without learning a new field.
    if (outcome.also !== undefined) {
      segments.push({
        text: segment.text,
        class: outcome.also.class,
        rule: outcome.also.rule,
        ...(outcome.also.path === undefined ? {} : { path: outcome.also.path }),
      });
      if (!classes.includes(outcome.also.class)) classes.push(outcome.also.class);
    }
    if (outcome.patternAlso !== undefined) {
      segments.push({
        text: segment.text,
        class: outcome.patternAlso.class,
        rule: outcome.patternAlso.rule,
        ...(outcome.patternAlso.path === undefined ? {} : { path: outcome.patternAlso.path }),
      });
      if (!classes.includes(outcome.patternAlso.class)) classes.push(outcome.patternAlso.class);
    }
    if (outcome.parentAlso !== undefined && outcome.parentAlso.class !== outcome.class && outcome.parentAlso.class !== outcome.patternAlso?.class) {
      segments.push({
        text: segment.text,
        class: outcome.parentAlso.class,
        rule: outcome.parentAlso.rule,
        ...(outcome.parentAlso.path === undefined ? {} : { path: outcome.parentAlso.path }),
      });
      if (!classes.includes(outcome.parentAlso.class)) classes.push(outcome.parentAlso.class);
    }
    // Every other protected class the segment's targets take, the same way.
    for (const beside of outcome.more ?? []) {
      segments.push({
        text: segment.text,
        class: beside.class,
        rule: beside.rule,
        ...(beside.path === undefined ? {} : { path: beside.path }),
      });
      if (!classes.includes(beside.class)) classes.push(beside.class);
    }
  }
  return { ok: true, segments, classes };
}

// ===========================================================================
// Segment words (APRV-144)
// ===========================================================================

/** One segment's words, as the classifier's own tokenizer read them. */
export interface CommandSegmentWords {
  /** The segment's source text, as written. */
  text: string;
  /** The binary, `VAR=value` prefixes already skipped, quotes already removed. */
  bin: string;
  /** Every word after the binary, flags included, in order. */
  args: string[];
}

/**
 * The words of each segment, from the SAME parse {@link classifyCommand} uses.
 *
 * Exported for the channel-side command breakdown (APRV-144): a prompt that
 * says what a compound command does needs the verb and the arguments of each
 * segment, and a display layer that re-split the string itself would be a
 * second tokenizer, free to disagree with the one that chose the class. This
 * runs {@link lex} — the tokenizer — and applies the same assignment-prefix
 * skip `classifySegment` applies, and stops there: it classifies nothing and
 * decides nothing.
 *
 * `null` when the tokenizer refuses the string, which is the same input
 * `classifyCommand` answers `unparseable` for. Segments carrying no binary (a
 * bare assignment, a lone redirection) are omitted: they have no verb to show.
 */
/**
 * The paths each segment WRITES through a redirection, from the same parse
 * (APRV-445). `<` is a read and is left out, as are the discard devices.
 * `null` when the tokenizer refuses the string.
 */
export function commandSegmentWriteTargets(command: string): string[][] | null {
  const lexed = lex(command);
  if (!lexed.ok) return null;
  return lexed.segments.map((segment) =>
    segment.redirects
      .filter((redirect) => redirect.op !== "<")
      .map((redirect) => redirect.target.text)
      .filter((target) => !isDiscardTarget(target)),
  );
}

/**
 * How many words open the segment that bash takes as assignments, judged on
 * each word as written ({@link LexWord.assignment}, APRV-523). The word after
 * them is the program bash runs: a word whose name is quoted or escaped is
 * that program, not an assignment, so the shapes below name it as the binary.
 * On a line the classifier answers the count equals its own cursor's, because
 * {@link classifySegment} refuses any segment where the two differ.
 */
function bashAssignmentCount(words: readonly LexWord[]): number {
  let cursor = 0;
  while (cursor < words.length && (words[cursor] as LexWord).assignment) cursor += 1;
  return cursor;
}

/**
 * Every segment of `command` with its binary (or `null`), its arguments and the
 * paths it writes through a redirection, from ONE lex of the whole command
 * (APRV-445 recheck). Lexing a segment's text on its own fails for a heredoc,
 * whose body lives outside the segment's text; this keeps the body attached.
 */
export interface CommandSegmentShape {
  text: string;
  bin: string | null;
  args: string[];
  /** What the shell may still do to each of `args` (APRV-511 fix round 3). */
  argFlags: ArgExpansion[];
  writes: string[];
  /** Paths read through `<` (APRV-445 recheck 3, SF3c). */
  reads: string[];
  /**
   * Could the shell make a write target, or a word after the binary, into
   * text this shape does not show (a `$`, a backtick, or a `$(…)` whose text
   * the lexer set aside)? Read by the push-repository pass (APRV-518).
   */
  expands: { writes: boolean; args: boolean };
  /** Is this segment's stdin the previous segment's output? (APRV-522.) */
  stdinFed: boolean;
  /**
   * Is this segment's run conditional, or separate from the line's own shell
   * (after `&&`, `||`, `|`, `&` or `(`, or inside a subshell)? Design v4: the
   * write pass trusts no variable assigned in such a segment.
   */
  conditional: boolean;
  /** Is this segment inside a subshell `( … )`? ({@link LexSegment.subshell}; cd-guarded-write.) */
  subshell: boolean;
  /** The and-or operator this segment follows, or `|` in a pipeline ({@link LexSegment.listOp}; cd-guarded-write). */
  listOp: "&&" | "||" | "|" | null;
  /** Which outermost subshell group this segment is in, 0 for none ({@link LexSegment.subshellGroup}; review-b's S3). */
  subshellGroup: number;
  /**
   * The inner text of every `$(…)` this segment expands: in its words, its
   * redirection targets and an unquoted heredoc's body (APRV-522), so the
   * hook's disk pass judges the reads a substitution makes.
   */
  substitutions: string[];
  /**
   * The `NAME=value` words before the binary (APRV-522 fix round 1, M-B): a
   * prefix such as `CDPATH=` or `HOME=` steers where a `cd` lands.
   */
  assignments: string[];
  /**
   * The script of a login-shell wrapper, exactly as {@link loginShellScript}
   * reads it for `classifyCommand` (APRV-522 fix round 1, M-A), or `null`.
   */
  script: string | null;
  /**
   * A known shell handed an inline-script flag in a shape
   * {@link loginShellScript} does not unwrap (APRV-522 fix round 1, M-A): what
   * its script reads cannot be judged, so the hook's disk pass fails closed.
   */
  opaqueShell: boolean;
  /**
   * The redirect targets and words after the binary that open with an
   * unquoted `=` and a name character (zsh's equals expansion, S2 N1), as
   * their text: the hook's write pass cannot read where they land.
   */
  equalsWords?: string[];
  /** The `NAME=value` words before the binary whose value zsh equals-expands as it assigns (S2, N1). */
  equalsAssignments?: string[];
  /**
   * What bash writes for each zsh clobber redirect of the segment (`>!`,
   * `>>!`, `>&!`, read at zsh's target in {@link writes}): a file named `!`
   * in the segment's directory. Claude Code runs bash where zsh is not the
   * shell, and #686's classifier joins bash's reading too. Read by the hook's
   * write pass alone.
   */
  clobberBashWrites?: string[];
}

export function commandSegmentShapes(command: string): CommandSegmentShape[] | null {
  return shapesOf(lex(command));
}

/**
 * {@link commandSegmentShapes} of ONE classified segment's text, which ends
 * where its line ends and so leaves out the body of a heredoc it opens:
 * `cat > .git/c* <<'EOF'` is read as the segment it is, where lexing it as a
 * whole command refuses it as a heredoc never terminated (review-b's M2 at
 * 3774fdd4: the git-directory pass skipped every heredoc segment, so
 * `cat > .git/c* <<'EOF' … EOF` lost the `vcs.history.rewrite` that
 * `echo x > .git/c*` kept). The body is data, or a substitution the
 * classifier read from the whole line; nothing here reads it.
 */
export function classifiedSegmentShapes(text: string): CommandSegmentShape[] | null {
  return shapesOf(lex(text, true));
}

function shapesOf(lexed: LexResult): CommandSegmentShape[] | null {
  if (!lexed.ok) return null;
  const expands = (word: LexWord): boolean => word.substitutions.length > 0 || /[$`]/u.test(word.text);
  return lexed.segments.map((segment) => {
    const words = segment.words.map((word) => word.text);
    const cursor = bashAssignmentCount(segment.words);
    const script = loginShellScript(segment);
    return {
      expands: {
        writes: segment.redirects.some((redirect) => redirect.op !== "<" && expands(redirect.target)),
        args: segment.words.slice(cursor + 1).some(expands),
      },
      text: segment.text,
      bin: words[cursor] ?? null,
      args: words.slice(cursor + 1),
      argFlags: segment.words.slice(cursor + 1).map((word) => ({ splits: word.splits, expands: word.expands })),
      writes: segment.redirects
        .filter((redirect) => redirect.op !== "<")
        .map((redirect) => redirect.target.text)
        .filter((target) => !isDiscardTarget(target)),
      reads: segment.redirects
        .filter((redirect) => redirect.op === "<")
        .map((redirect) => redirect.target.text),
      stdinFed: segment.stdinFed,
      conditional: segment.conditional || segment.subshell,
      subshell: segment.subshell,
      listOp: segment.listOp,
      subshellGroup: segment.subshellGroup,
      substitutions: [
        ...segment.words.flatMap((word) => word.substitutions),
        ...segment.redirects.flatMap((redirect) => redirect.target.substitutions),
        ...segment.bodySubstitutions,
      ],
      assignments: words.slice(0, cursor),
      script,
      opaqueShell: script === null && inlineShellFlagged(words[cursor] ?? null, words.slice(cursor + 1)),
      equalsWords: [
        ...segment.redirects.filter((redirect) => redirect.target.equalsHead === true).map((redirect) => redirect.target.text),
        ...segment.words.slice(cursor + 1).filter((word) => word.equalsHead === true).map((word) => word.text),
      ],
      equalsAssignments: segment.words.slice(0, cursor).filter((word) => word.assignmentEquals === true).map((word) => word.text),
      clobberBashWrites: segment.redirects.filter((redirect) => redirect.clobber === true).map(() => "!"),
    };
  });
}

/**
 * Is this a known shell handed an inline-script flag anywhere in its argv?
 * (APRV-522 fix round 1, M-A.) Broader than {@link INLINE_SCRIPT_FLAG} on
 * purpose: any short bundle carrying `c` counts, wherever it sits.
 */
function inlineShellFlagged(bin: string | null, args: readonly string[]): boolean {
  if (bin === null) return false;
  const base = pathSegments(bin).slice(-1)[0] ?? bin;
  if (!UNWRAPPABLE_SHELLS.has(base)) return false;
  return args.some((arg) => /^-[A-Za-z]*c[A-Za-z]*$/u.test(arg) || arg === "--command");
}

export function commandSegmentWords(command: string): CommandSegmentWords[] | null {
  const lexed = lex(command);
  if (!lexed.ok) return null;

  const out: CommandSegmentWords[] = [];
  for (const segment of lexed.segments) {
    const words = segment.words.map((word) => word.text);
    const cursor = bashAssignmentCount(segment.words);
    const bin = words[cursor];
    if (bin === undefined) continue;
    out.push({ text: segment.text, bin, args: words.slice(cursor + 1) });
  }
  return out;
}
