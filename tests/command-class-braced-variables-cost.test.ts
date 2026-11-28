/**
 * Review-b's N6 on #680: a word of unclosed `${a:-` made the path readers
 * slow. `collapseBracedVariables` read `\$\{NAME[^}]*\}` over the whole word,
 * so from every `${` with no `}` after it the scan ran to the word's end: the
 * square of its length. Through the hook a 1 MB redirect target took 105 CPU
 * seconds, and the same word as a read took longer still in the hook's own two
 * copies of the expression. A hook past its timeout lets the call proceed.
 * curl's `%output{` reader had the same shape.
 *
 * Each reader now stops at the last `}` of its text, where a closed form must
 * end. The answers are main's on every line: these tests hold the cost, and the
 * text the function returns.
 *
 * CPU time, not wall-clock time: this machine is shared. Each line takes under
 * 0.3 CPU s here; the old readers took 17 to 114 at these sizes. Once one line
 * passes the bound the later ones fail at once, so a slow build fails in about
 * a minute. Hermetic: HOME is a fixture directory; git runs only to make a
 * checkout, and no line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { classifyCommand, collapseBracedVariables } from "../src/core/command-class.js";
import { heldLine, leastOfThree, pairReading, type RatioRule, spelling } from "./cost-runner.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-braced-cost-")));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HOME = join(scratch, "home");
mkdirSync(HOME);
writeFileSync(join(HOME, ".gitconfig"), "[user]\n\tname = Cost Oracle\n\temail = oracle@example.invalid\n[init]\n\tdefaultBranch = main\n");
process.env["HOME"] = HOME;
process.env["GIT_CONFIG_NOSYSTEM"] = "1";
delete process.env["GIT_CONFIG_GLOBAL"];
delete process.env["GIT_DIR"];
delete process.env["GIT_WORK_TREE"];
delete process.env["CDPATH"];
delete process.env["HERMES_HOME"];

const GIT = spawnSync("git", ["--version"]).status === 0;
const skip = GIT ? false : "no git binary";

/** The most CPU seconds one classification may take here. */
const BOUND = 8;

/** CPU seconds (user and system) spent in `run`. */
function cpuSeconds(run: () => void): number {
  const start = process.cpuUsage();
  run();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1e6;
}

/** Every segment as `class rule`, pure; a refusal as `refused <code>`. */
function pure(command: string): string[] {
  const result = classifyCommand(command, []);
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`) : [`refused ${result.code}`];
}

/** Set once a line has passed {@link BOUND}; the lines after it fail at once. */
let overBound: string | null = null;

/**
 * The lines CI read under five times {@link BOUND} with the code unchanged,
 * each held by the RATIO rule (#720's list), not by the bound. R is three
 * times the largest ratio CI read (run 46145131980, attempts 1 and 2, node
 * 22; the `%output{` line printed its reading in attempt 2 only); each
 * control figure is its largest least reading there, CPU s. The walks, the
 * whole-text read at b085cd91 under node 24 here against the larger of its
 * control and this code's: 18.1 CPU s for the unclosed target (1,140 times),
 * 17.9 in double quotes (1,130), 17.8 through the hook (215) and 21.3 for
 * the hook's `%output{` (167). Each R is under half of its walk. The run
 * closed once at its end keeps its bound: at b085cd91 it read 0.026 CPU s,
 * no walk at all, so no ratio can be shown to sit under half of one.
 */
/*
 * Retaken from the six CI attempts with the rules in place: runs 46152103873, 46166848833 and 46176883329, attempts 1 and 2, node 22 (#720's fold; only raised, each R still under half
 * its walk):
 * - hook, `%output{` closed once: R 10 -> 12 (3 x 3.96, 46176883329 a1);
 *   walk 167, half 83.6.
 * - double quotes, n=100000: R 102 -> 114 (3 x 37.98, 46152103873 a2); walk
 *   1,130, half 567. Control 0.076 -> 0.0974 (46176883329 a1).
 * - hook, unclosed `${a:-` target: control 0.336 -> 0.3514 (46176883329 a2).
 */
const BRACED_HELD: Readonly<Record<string, RatioRule>> = {
  "hook, unclosed ${a:- run as a target": { ratioBound: 53, controlCi: 0.3514, most: 3 },
  "hook, %output{ run closed once": { ratioBound: 12, controlCi: 0.509, most: 3 },
  "the same in double quotes, n=100000": { ratioBound: 114, controlCi: 0.0974, most: 3 },
  "unclosed ${a:- run as a target, n=100000": { ratioBound: 141, controlCi: 0.099, most: 3 },
};

/**
 * The line kept on {@link BOUND} with under five times headroom on CI. The
 * bound is unchanged; since #720 the reading is the least of three calls,
 * because one cold call read up to three times a warm one and reddened
 * unchanged code on slow runners. Each call reads a spelling of its own
 * (review-a's N2 on #720): k = 0 the line as written, each further k the
 * letter in the run changed, the same shape and length. So a cost paid only
 * on the first classification of an input is paid by every call.
 */
const BRACED_LEAST_OF_THREE: Readonly<Record<string, { size: number; make: (size: number, k: number) => string }>> = {
  "the run closed once at its end, n=100000": { size: 100000, make: (n, k) => `${PUSH}echo x > ${"${a:-".repeat(n)}${spelling("x", k)}}` },
};

/** Classify `command` through `via`, and fail if it took {@link BOUND} CPU seconds or an earlier line already did. */
function boundedLine(command: string, label: string, via: (text: string) => unknown): void {
  assert.equal(overBound, null, `${label}: not timed, an earlier line passed the bound (${String(overBound)})`);
  const seconds = cpuSeconds(() => {
    via(command);
  });
  const rule = BRACED_HELD[label];
  if (rule !== undefined) {
    // Held by the RATIO rule (#720's list): read three times beside a plain
    // word of its length, the least of each judged; the bound is printed.
    const { text, over } = heldLine("BRACED", label, pairReading(seconds, command, via), rule, `${String(BOUND)} CPU s`);
    console.log(text);
    if (over.length > 0) overBound = label;
    assert.deepEqual(over, [], `${label}: ${over.join("; ")}`);
    return;
  }
  const spelled = BRACED_LEAST_OF_THREE[label];
  if (spelled !== undefined) {
    assert.equal(spelled.make(spelled.size, 0), command, `${label}: its first spelling is the line as written`);
    const { calls, least } = leastOfThree(seconds, (k) => {
      const text = spelled.make(spelled.size, k);
      return cpuSeconds(() => void via(text));
    });
    console.log(`# cost-line: BRACED ${label}: ${least.toFixed(3)} CPU s (least of 3, calls ${calls.map((x) => x.toFixed(3)).join(" ")}; bound ${String(BOUND)}, not stretched; node ${process.version})`);
    if (least >= BOUND) overBound = label;
    assert.ok(least < BOUND, `${label}: the least of 3 calls ${least.toFixed(2)} CPU s, bound ${String(BOUND)}`);
    return;
  }
  // This line's reading, printed before it is judged (#720's list).
  console.log(`# cost-line: BRACED ${label}: ${seconds.toFixed(3)} CPU s (bound ${String(BOUND)}, not stretched; node ${process.version})`);
  if (seconds >= BOUND) overBound = label;
  assert.ok(seconds < BOUND, `${label}: ${seconds.toFixed(2)} CPU s, bound ${String(BOUND)}`);
}

/** Main's expression, read over the whole text: what the function must still answer. */
function collapsedByTheWholeText(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}/gu, "${$1}");
}

// `git push --force` on its own line: the shell runs it before it meets the
// next line's unclosed `${`, so a hook that ran out of time let a push through.
const PUSH = "git push --force\n";

test("cost: a word of unclosed ${ is bounded as a write target (review-b's N6)", () => {
  // 500 KB: 17 to 27 CPU s with the whole-text read.
  for (const n of [10000, 100000]) {
    boundedLine(`${PUSH}echo x > ${"${a:-".repeat(n)}x`, `unclosed \${a:- run as a target, n=${String(n)}`, pure);
    boundedLine(`${PUSH}echo x > "${"${a:-".repeat(n)}x"`, `the same in double quotes, n=${String(n)}`, pure);
    boundedLine(`${PUSH}echo x > ${"${a".repeat(n)}`, `unclosed \${a run as a target, n=${String(n)}`, pure);
    boundedLine(`${PUSH}cat ${"${a:-".repeat(n)}x`, `unclosed \${a:- run as a read, n=${String(n)}`, pure);
    // Closed once at the very end: the first `${a` takes the whole word.
    boundedLine(`${PUSH}echo x > ${"${a:-".repeat(n)}x}`, `the run closed once at its end, n=${String(n)}`, pure);
    // Many closed forms, then the run: both halves in one word.
    boundedLine(`${PUSH}echo x > ${"${a:-b}".repeat(n)}${"${a:-".repeat(n)}`, `closed forms then the run, n=${String(n)}`, pure);
  }
});

test("cost: curl's %output{ reader is bounded", () => {
  // 1.2 MB: about 28 CPU s when each `%output{` looked ahead for its `}`.
  for (const n of [15000, 150000]) {
    boundedLine(`${PUSH}curl -w '${"%output{".repeat(n)}}' https://example.invalid`, `%output{ run closed once, n=${String(n)}`, pure);
    boundedLine(`${PUSH}curl -w '${"%output{".repeat(n)}' https://example.invalid`, `%output{ run never closed, n=${String(n)}`, pure);
    boundedLine(`${PUSH}curl -w '${"%output{a}".repeat(n)}%output{' https://example.invalid`, `closed forms then one open, n=${String(n)}`, pure);
  }
});

test("cost: through the hook, in a checkout, the same words are bounded", { skip }, () => {
  const repo = join(scratch, "repo");
  mkdirSync(repo, { recursive: true });
  const ran = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8", env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  for (const [label, command] of [
    // The hook's own two readers (the credential pass) meet a read word:
    // 200 KB took about 18 CPU s there.
    ["unclosed ${a:- run as a read", `${PUSH}cat ${"${a:-".repeat(40000)}x`],
    ["unclosed ${a:- run as a read, in quotes", `${PUSH}cat "${"${a:-".repeat(40000)}x"`],
    ["unclosed ${a:- run as a target", `${PUSH}echo x > ${"${a:-".repeat(100000)}x`],
    ["%output{ run closed once", `${PUSH}curl -w '${"%output{".repeat(150000)}}' https://example.invalid`],
  ] as const) {
    boundedLine(command, `hook, ${label}`, (text) => classifyForHook(text, [], repo));
  }
});

test("collapseBracedVariables answers as the whole-text read did", () => {
  for (const [text, collapsed] of [
    ["${HERMES_HOME:-/x}/config.yaml", "${HERMES_HOME}/config.yaml"],
    ["${HERMES_HOME:-$HOME/.hermes}/.env", "${HERMES_HOME}/.env"],
    ["a/${OUT}/b", "a/${OUT}/b"],
    ["${a:-b}${c:-d}", "${a}${c}"],
    // A nested default closes at the first `}`, as the expression always read it.
    ["${a:-${b:-c}}", "${a}}"],
    // Unclosed: nothing after the last `}` changes, and with no `}` nothing does.
    ["${a:-", "${a:-"],
    ["${a:-b}/${c:-", "${a}/${c:-"],
    ["${a:-${b:-x", "${a:-${b:-x"],
    ["${a:-${b}tail", "${a}tail"],
    // Not a name: left as written.
    ["${:-x}", "${:-x}"],
    ["${1}", "${1}"],
    ["$HOME/x}", "$HOME/x}"],
    ["", ""],
  ] as const) {
    assert.equal(collapseBracedVariables(text), collapsed, text);
    assert.equal(collapseBracedVariables(text), collapsedByTheWholeText(text), text);
  }
  // Every short text over the characters that matter, against the whole-text read.
  const alphabet = ["$", "{", "}", "a", "_", "1", ":", "/"];
  let count = 0;
  const walk = (text: string, left: number): void => {
    assert.equal(collapseBracedVariables(text), collapsedByTheWholeText(text), text);
    count += 1;
    if (left > 0) for (const next of alphabet) walk(`${text}${next}`, left - 1);
  };
  walk("", 6);
  assert.equal(count, 299593);
});

test("the path readers answer as before on closed, unclosed and mixed words", () => {
  const WRITE = "files.write.workspace redirect-write";
  // A default's `/` does not split the home: the collapsed word is still the home's file.
  const home = pure("echo x >> ${HERMES_HOME:-/x}/.env");
  assert.deepEqual(home, pure("echo x >> ${HERMES_HOME}/.env"));
  assert.notDeepEqual(home, [WRITE]);
  // An unclosed form after it changes nothing before it.
  assert.deepEqual(pure("echo x >> ${HERMES_HOME:-/x}/.env${b:-"), pure("echo x >> ${HERMES_HOME}/.env${b:-"));
  assert.deepEqual(pure("echo x > ${OUT:-build}/log.txt"), [WRITE]);
  // curl: a closed `%output{…}` names its file; one left open names some file.
  const closed = pure("curl -w '%output{notes.txt}' https://example.invalid");
  const open = pure("curl -w '%output{notes.txt' https://example.invalid");
  const mixed = pure("curl -w '%output{notes.txt}%output{' https://example.invalid");
  assert.notDeepEqual(closed, open);
  assert.deepEqual(mixed, open);
  assert.deepEqual(pure("curl -w '}%output{a' https://example.invalid"), pure("curl -w '%output{a' https://example.invalid"));
  // No `%output{` at all, with a `}` or without one: curl writes no file by it.
  const plain = pure("curl https://example.invalid");
  assert.deepEqual(pure("curl -w 'done' https://example.invalid"), plain);
  assert.deepEqual(pure("curl -w '%{http_code}' https://example.invalid"), plain);
  assert.notDeepEqual(open, plain);
});
