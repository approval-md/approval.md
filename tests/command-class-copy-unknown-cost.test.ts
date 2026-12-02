/**
 * A copy with an option its table does not know, then many plain words, is
 * read in linear time (backlog row 31, seen in the review of #706).
 *
 * Why. An unknown option makes every operand of `cp`, `mv`, `ln` or `rsync`
 * both a source and a destination (`copyPlan`), and `copyLandings` judged
 * `<dest>/<basename of source>` for every pair: the square of the words. On
 * main 5c7b9a03, `cp --zzz w0 w1 … ` at 16 KiB built about 7 million landing
 * paths: 13.6 CPU s and 1.6 GB peak RSS through `classifyCommand` and 26 CPU s
 * and 1.9 GB through the hook (`classifyForHook`), doubling the bytes taking
 * about 3.7 times as long. A landing whose components are all inert (no
 * guarded name, no entry's segment, nothing the shell expands) answers
 * nothing in either scan that reads it, so it is now left out and never
 * built: what the classifier answers is the same, and the line is read in
 * linear time (0.06 CPU s through `classifyCommand`, 0.4 through the hook).
 *
 * How it is held: each line at 16 KiB under a fixed bound stretched by the
 * runner's factor (main is past it by a wide margin, the fix far under it),
 * and the same line at 64 KiB at most {@link GROWTH_BOUND} times the 16 KiB
 * line: two doublings, so linear is 4 and the square 16. Each size is read
 * once untimed and then in rounds, the 16 KiB and the 64 KiB readings taking
 * turns so a slow spell of the runner falls on both, each round a distinct
 * spelling of the option, and the least reading of each size is judged. CPU
 * time, not wall-clock time. Hermetic: HOME and the project are fixture
 * folders; no line is run.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook, WRITE_SCOPE_OFF } from "../src/cli/hook.js";
import {
  classifyCommand,
  inertLandingPair,
  protectedPathClassReadings,
  type ProtectedPathEntry,
} from "../src/core/command-class.js";
import { withNamesAsSpelled } from "../src/core/name-fold.js";
import { cpuSeconds, runner, scaledBound, spelling } from "./cost-runner.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-copy-unknown-cost-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
// HOME is the scratch folder and the project sits inside it. The hook's write
// pass guards a write into ANOTHER user's home (`guardedEntryOf` in
// `core/write-scope.ts`: a path under a child of `/Users` or `/home` that is
// not under HOME), so with HOME elsewhere the answer followed where the
// temporary folder is: `files.write.guarded` beside the workspace write where
// it is under `/Users/<name>` or `/home/<name>` (a TMPDIR set there), not
// where it is `/tmp` or `/var/folders` (CI). With the project under HOME
// every runner reads the same line, and main 5c7b9a03 answers it as this does.
process.env["HOME"] = scratch;
mkdirSync(join(scratch, "home"), { recursive: true });
delete process.env["CDPATH"];
const PROJECT = join(scratch, "proj");
mkdirSync(join(PROJECT, ".github", "workflows"), { recursive: true });

const PROTECTED: readonly ProtectedPathEntry[] = [{ path: ".github/workflows/", class: "policy.edit.ci" }, "design/"];

/**
 * The most CPU seconds the 16 KiB line may take, before the runner's factor.
 * A laptop (node 26 and node 20, five runs each): `classifyCommand` 0.06 with
 * this fix and 13.6 on main 5c7b9a03; the hook 0.4 with this fix and 26 on
 * main. Each bound is at least ten times the fix's figure at factor 1 and
 * under a sixth of main's.
 */
const BOUND_CLASSIFY_S = 1.5;
const BOUND_HOOK_S = 4;

/**
 * The most the 64 KiB line may cost of the 16 KiB line: four times the bytes,
 * so linear is 4 and the square 16. One doubling against a bound of 2.5 read
 * up to 2.46 on CI's shared runner for a linear line (#732's runs).
 *
 * Measured, six lines, ten runs of this file each (min to max of a line's
 * ratio): a laptop on node 26, 3.62 to 4.43; on node 20, 2.67 to 4.65; Linux
 * node 22 in a container beside a busy `yes`, 3.19 to 4.71, and limited to two
 * CPUs, 3.20 to 4.78. Main read the same lines from 4 to 16 KiB at 12.0 to
 * 14.8 (5c7b9a03, all three shapes; 710d7966, the two `.` shapes), where the
 * quadratic part is smaller than at 16 to 64 KiB. Eight sits 40% above the
 * largest linear reading and a third under main's least.
 */
const GROWTH_BOUND = 8;

/** Timed readings of the 16 KiB line after one untimed; the least is judged. */
const ROUNDS = 5;

/**
 * Timed readings of the 64 KiB line, taken in the first rounds beside the
 * 16 KiB ones: all of them through `classifyCommand`, fewer through the hook,
 * whose 64 KiB reading takes about a CPU second.
 */
const ROUNDS_LARGE_CLASSIFY = 5;
const ROUNDS_LARGE_HOOK = 3;

/**
 * The shapes held, each `head(option)` then `word(i)` for i = 0, 1, … while
 * the line stays within the bytes, with its own bounds (CPU s at 16 KiB,
 * before the runner's factor) for `classifyCommand` and for the hook.
 *
 * - `cp --zzz w0 w1 …`: see {@link BOUND_CLASSIFY_S}.
 * - `cp --zzz ./w0 ./w1 …` and `cp --parents --zzz d0/./f0.txt …`: a `.`
 *   component, which every scan of a landing drops, made every operand a
 *   destination that was not inert, and the landings the square of the
 *   words again (review-a's lane on #732). A laptop, node 26, 16 KiB: `./w`
 *   0.05 and 0.49 (classifyCommand, hook) with the fix, 10.4 and 11.0 on
 *   main 710d7966; `--parents d/./f` 0.04 and 0.31 with the fix, 3.07 and
 *   3.23 on main. The `--parents` hook bound is under main's figure by
 *   less than the others, so its doubling check is what holds it there.
 */
const SHAPES: readonly {
  label: string;
  head: (option: string) => string;
  word: (index: number) => string;
  classify: number;
  hook: number;
}[] = [
  { label: "cp --zzz w0 w1 …", head: (option) => `cp ${option}`, word: (index) => ` w${String(index)}`, classify: BOUND_CLASSIFY_S, hook: BOUND_HOOK_S },
  { label: "cp --zzz ./w0 ./w1 …", head: (option) => `cp ${option}`, word: (index) => ` ./w${String(index)}`, classify: 1.5, hook: 4 },
  {
    label: "cp --parents --zzz d0/./f0.txt …",
    head: (option) => `cp --parents ${option}`,
    word: (index) => ` d${String(index)}/./f${String(index)}.txt`,
    classify: 1,
    hook: 2,
  },
];

/** A shape's line at `bytes`, its unknown option spelled `--zz<letter>` for round `k`. */
function line(bytes: number, k: number, shape: (typeof SHAPES)[number] = SHAPES[0]!): string {
  let text = shape.head(`--zz${spelling("z", k)}`);
  for (let index = 0; ; index += 1) {
    const word = shape.word(index);
    if (Buffer.byteLength(text + word) > bytes) return text;
    text += word;
  }
}

function classifyAnswer(command: string): string {
  const result = classifyCommand(command, PROTECTED);
  return result.ok ? result.classes.join(",") : `REF:${result.code}`;
}

function hookAnswer(command: string): string {
  const result = classifyForHook(command, PROTECTED, PROJECT, [], false, [], false, WRITE_SCOPE_OFF).result;
  return result.ok ? result.classes.join(",") : `REF:${result.code}`;
}

/**
 * The least reading, per call, of the shape's line at 16 KiB and at 64 KiB,
 * and every answer. Each size is read once untimed; then each round reads the
 * 16 KiB line and, in the first `largeRounds` rounds, the 64 KiB line beside
 * it, so the two sizes share whatever the runner is doing. A reading is
 * `batch` calls of the round's line, timed together: a call that takes a few
 * CPU ms alone (the `.` shapes through `classifyCommand` take about 10) would
 * let a collection or a scheduler tick move the ratio by a quarter.
 */
function leastPair(
  answer: (command: string) => string,
  shape: (typeof SHAPES)[number],
  batch: number,
  largeRounds: number,
): { small: number; large: number; answers: Set<string> } {
  const answers = new Set([answer(line(SMALL, 0, shape)), answer(line(LARGE, 0, shape))]);
  const reading = (command: string): number =>
    cpuSeconds(() => {
      for (let call = 0; call < batch; call += 1) answers.add(answer(command));
    }) / batch;
  let small = Number.POSITIVE_INFINITY;
  let large = Number.POSITIVE_INFINITY;
  for (let k = 1; k <= ROUNDS; k += 1) {
    small = Math.min(small, reading(line(SMALL, k, shape)));
    if (k <= largeRounds) large = Math.min(large, reading(line(LARGE, k, shape)));
  }
  return { small, large, answers };
}

/** The two sizes judged. */
const SMALL = 16 * 1024;
const LARGE = 64 * 1024;

/** Calls per timed reading: `classifyCommand` reads these lines in a few CPU ms, the hook in tenths of a second. */
const BATCH_CLASSIFY = 4;
const BATCH_HOOK = 1;

for (const shape of SHAPES) {
  for (const [name, answer, bound, expected, batch, largeRounds] of [
    ["classifyCommand", classifyAnswer, shape.classify, "files.write.workspace", BATCH_CLASSIFY, ROUNDS_LARGE_CLASSIFY],
    // Main's answer for each line, with the project under HOME, on macOS and on Linux
    // (5c7b9a03 for the first shape, 710d7966 for the others).
    ["the hook", hookAnswer, shape.hook, "files.write.workspace", BATCH_HOOK, ROUNDS_LARGE_HOOK],
  ] as const) {
    // The first shape keeps its cost-line label as it was, so CI's figures can be read across runs.
    const id = shape === SHAPES[0] ? name : `${shape.label} through ${name}`;
    test(`cost: \`${shape.label}\` at 16 KiB through ${name} is within its bound, and 64 KiB costs at most ${String(GROWTH_BOUND)} times as much`, () => {
      const { small, large, answers } = leastPair(answer, shape, batch, largeRounds);
      const ratio = large / small;
      console.log(
        `# cost-line: CPUNKNOWN ${id}: ${small.toFixed(3)} CPU s at 16 KiB (a call, the least of ${String(ROUNDS)} readings of ${String(batch)}; bound ${scaledBound(bound).toFixed(2)}); ` +
          `64 KiB ${large.toFixed(3)} (the least of ${String(largeRounds)}), ratio ${ratio.toFixed(2)} of ${String(GROWTH_BOUND)}; ${runner().line}`,
      );
      assert.deepEqual([...answers].filter((each) => each !== expected), []);
      assert.ok(small < scaledBound(bound), `${shape.label} through ${name}: ${small.toFixed(3)} CPU s at 16 KiB, bound ${scaledBound(bound).toFixed(2)}; ${runner().line}`);
      assert.ok(
        ratio < GROWTH_BOUND,
        `${shape.label} through ${name}: 64 KiB is ${ratio.toFixed(2)} times 16 KiB (${large.toFixed(3)} and ${small.toFixed(3)} CPU s), bound ${String(GROWTH_BOUND)}`,
      );
    });
  }
}

const words = (count: number, word: (index: number) => string = (index) => `a${String(index)}`): string =>
  Array.from({ length: count }, (_, index) => word(index)).join(" ");

test("an unknown option's landings answer as on main 5c7b9a03, where a landing is the only hit and where it is not", () => {
  // Each segment as main 5c7b9a03 classified it: [class, rule, path].
  const entries: readonly ProtectedPathEntry[] = [{ path: "d1/w1", class: "policy.edit.x" }, "design/"];
  const cases: (readonly [string, readonly ProtectedPathEntry[], readonly (readonly [string, string, string | null])[]])[] = [
    // `d1/w1` is no operand: only the landing of `w1` in `d1` names the entry.
    [`cp --zzz ${words(40)} w1 d1`, entries, [["policy.edit.x", "protected-path", "d1/w1"], ["files.write.workspace", "workspace-write", null]]],
    [`cp --zzz ${words(40)} W1 D1`, entries, [["policy.edit.x", "protected-path", "D1/W1"], ["files.write.workspace", "workspace-write", null]]],
    [`cp --zzz ${words(40)} CLAUDE.md`, entries, [["policy.edit", "protected-path", "CLAUDE.md"]]],
    [`cp --zzz ${words(40)} log .approval/`, entries, [["log.mutate", "protected-path", ".approval/log"], ["policy.core", "protected-path", ".approval/"]]],
    [`cp --zzz ${words(40)} Docs/X.md`, entries, [["files.write.workspace", "workspace-write", null]]],
    [`cp --zzz ${words(40)} .claude`, PROTECTED, [["policy.core", "protected-path", ".claude"], ["files.write.workspace", "workspace-write", null]]],
    [`cp --zzz ${words(40)} Design`, PROTECTED, [["policy.edit", "protected-path", "Design"], ["files.write.workspace", "workspace-write", null]]],
    [
      `mv --zzz ${words(40, (index) => `File${String(index)}.TXT`)} .github`,
      PROTECTED,
      [["policy.edit", "protected-path", ".github"], ["files.write.workspace", "workspace-write", null], ["policy.edit.ci", "protected-path", ".github"]],
    ],
    [`cp --parents --zzz ${words(40, (index) => `d${String(index)}/f${String(index)}.txt`)} .cursor`, PROTECTED, [["policy.core", "protected-path", ".cursor"], ["files.write.workspace", "workspace-write", null]]],
    [`rsync --zzz ${words(40)} .approval`, PROTECTED, [["policy.core", "protected-path", ".approval"], ["log.mutate", "protected-path", ".approval"]]],
    [`cp --zzz ${words(40)}`, PROTECTED, [["files.write.workspace", "workspace-write", null]]],
  ];
  // A `.` component beside a guarded name, among operands spelled `./a1` and
  // `d0/./a0.txt` (inert since the `.` shapes were made linear), as main
  // 710d7966 classified each line. The reported path is the word as written,
  // or for a landing that is the only hit, the landing with its `.` dropped
  // (`./w1` in `./d1/.` reports `d1/w1`).
  const dotted = words(40, (index) => (index % 2 === 1 ? `./a${String(index)}` : `d${String(index)}/./a${String(index)}.txt`));
  const workspace = ["files.write.workspace", "workspace-write", null] as const;
  cases.push(
    [`cp --zzz ${dotted} ./.claude`, PROTECTED, [["policy.core", "protected-path", "./.claude"], workspace]],
    [`cp --zzz ${dotted} a/./.github/workflows`, PROTECTED, [["policy.edit.ci", "protected-path", "a/./.github/workflows"]]],
    [`cp --zzz ${dotted} ./CLAUDE.md`, entries, [["policy.edit", "protected-path", "./CLAUDE.md"]]],
    [`cp --zzz ${dotted} d/./APPROVAL.md`, entries, [["policy.core", "protected-path", "d/./APPROVAL.md"]]],
    [`cp --zzz ${dotted} ./w1 ./d1/.`, entries, [["policy.edit.x", "protected-path", "d1/w1"], workspace]],
    [`cp --parents --zzz ${dotted} ./d1/./w1 ./x`, entries, [["policy.edit.x", "protected-path", "./d1/./w1"]]],
    [
      `cp --zzz ${dotted} ./workflows ./.github/.`,
      PROTECTED,
      [["policy.edit", "protected-path", "./.github/."], ["policy.edit.ci", "protected-path", ".github/workflows"], workspace],
    ],
    // `..` is never inert: it changes which directory a landing names.
    [`cp --zzz ${dotted} ../.claude`, PROTECTED, [["policy.core", "protected-path", "../.claude"], workspace]],
    [`cp --zzz ${dotted} ./settings.json d/../.claude`, PROTECTED, [["policy.core", "protected-path", "d/../.claude"], workspace]],
    [`mv --zzz ${dotted} ./Design/.`, PROTECTED, [["policy.edit", "protected-path", "./Design/."], workspace]],
    [`rsync -R --zzz ${dotted} ./.approval/./log`, PROTECTED, [["log.mutate", "protected-path", "./.approval/./log"]]],
    [`cp --zzz ${dotted}`, PROTECTED, [workspace]],
  );
  for (const [command, protectedPaths, segments] of cases) {
    const result = classifyCommand(command, protectedPaths);
    assert.ok(result.ok, command);
    assert.deepEqual(
      result.segments.map((segment) => [segment.class, segment.rule, segment.path ?? null]),
      segments,
      command,
    );
  }
});

/**
 * Names every guarded rule reads, their case variants, the policy entries'
 * segments below, and plain names: each pair the inert test calls inert must
 * take no class.
 */
const NAMES: readonly string[] = [
  "log", "LOG", "env", "keys", "vault", "queue.md", "QUEUE.md", "payloads", "settings", "settings.json", "Settings.json", "settings.local.json",
  "hooks", "Hooks", "hooks.json", "agents", "config.toml", "workflows", "Workflows", "ci.yml", "config.yaml", "agent-hooks",
  "shell-hooks-allowlist.json", "shell-hooks-allowlist.json.lock", "auth.json", "approval", "scripts", "plugins", "hermes-agent", "worktrees",
  "approval.md", "APPROVAL.md", "approvals.md", "Approvals.MD", "claude.md", "CLAUDE.md", "agents.md", "AGENTS.md", "npmrc", "credentials",
  "id_rsa", "config", "profiles", "claude", "github", "codex", "cursor", "grok", "muse", "hermes", "git", "HERMES_HOME",
  "design", "Design", "src", "SRC", "docs", "Docs", "d1", "w1", "W1", "file", "spec.md", "SPEC.md",
  "w0", "a.txt", "File.TXT", "README.md", "Makefile", "x-y_z", "-", "a..b", "0",
];

const POLICIES: readonly (readonly ProtectedPathEntry[])[] = [
  [],
  PROTECTED,
  ["SPEC.md", "design/"],
  ["Design/", { path: "Docs/", class: "policy.edit.docs" }],
  ["w1/", "docs/README.md", "file", { path: "d1/w1", class: "policy.edit.x" }],
];

test("every landing the copy reader leaves out as inert takes no protected class, in either name reading", () => {
  const intos = [...NAMES, ...NAMES.map((name) => `x/${name}`), ...NAMES.map((name) => `${name}/x`), ...NAMES.map((name) => `/${name}/`)];
  let inert = 0;
  for (const protectedPaths of POLICIES) {
    for (const into of intos) {
      for (const name of NAMES) {
        if (!inertLandingPair(into, name, protectedPaths)) continue;
        inert += 1;
        const path = `${into.replace(/\/+$/u, "")}/${name}`;
        assert.deepEqual(
          protectedPathClassReadings(path, protectedPaths).filter((cls) => cls !== null),
          [],
          `${path} under ${JSON.stringify(protectedPaths)}`,
        );
        assert.deepEqual(withNamesAsSpelled(() => protectedPathClassReadings(path, protectedPaths)).filter((cls) => cls !== null), [], path);
      }
    }
  }
  // The test reads something: most pairs of plain names are inert.
  assert.ok(inert > 10_000, `${String(inert)} inert pairs`);
  // And the guarded names are not.
  for (const [into, name] of [
    [".claude", "x"], ["x", ".claude"], ["x", "APPROVAL.md"], ["x", "claude.md"], ["x", ".npmrc"], ["$X", "x"], ["~", "x"], ["x", "a*"],
    ["x", "{a,b}"], ["..", "x"], ["x/..", "x"], ["é", "x"], ["x", "host:y"], ["x\\y", "z"],
  ] as const) {
    assert.equal(inertLandingPair(into, name, []), false, `${into}/${name}`);
  }
  // A `.` or empty component is dropped by every scan; `..` is never inert, wherever it sits.
  for (const into of [".", "./d", "d/.", "./d/./e", "d//e", "/d"]) assert.equal(inertLandingPair(into, "w", []), true, into);
  for (const into of ["..", "./..", "d/..", "../d", "d/../e", "./.claude", "d/./.github"]) assert.equal(inertLandingPair(into, "w", []), false, into);
  assert.equal(inertLandingPair(".", "CLAUDE.md", []), false);
  assert.equal(inertLandingPair("design", "x", ["design/"]), false);
  assert.equal(inertLandingPair("x", "Design", ["design/"]), false);
  assert.equal(inertLandingPair("x", "design", ["Design/"]), false);
});
