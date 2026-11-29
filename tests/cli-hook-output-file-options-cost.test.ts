/**
 * The output-file reading grows linearly with a line's words (build-2,
 * output-file-options).
 *
 * The change reads more of each segment: the outputs a command names by
 * option (`readWriteTargets`, now judged whatever the segment's class), a
 * writer's `--option=value` words, `gunzip`'s landing per operand, sed's
 * backups, and, after a followed `cd`, a sed `w` name inside its script and
 * each output no argv word spells. Each line is
 * held by RATIO, never by a fixed bound read on one machine, as #719 and
 * #725 hold theirs: read once untimed, then {@link ROUNDS} times, controls
 * first, and the least reading of each is judged against the same line at an
 * eighth of the words (linear is 8, quadratic 64), and the eighth-size
 * control against its own bound stretched by the runner's factor. CPU time.
 * Through the in-process hook chain (classifyForHook) in a scratch checkout
 * under a scratch HOME. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { cpuSeconds, runner } from "./cost-runner.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-output-file-options-cost-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});
process.env["HOME"] = join(base, "home");
delete process.env["HERMES_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];
delete process.env["CLAUDE_CONFIG_DIR"];
delete process.env["CLAUDE_PROJECT_DIR"];
delete process.env["CLAUDE_SCRATCHPAD_DIR"];
delete process.env["CLAUDE_CODE_SCRATCHPAD_DIR"];
const ws = join(base, "home", "ws");
mkdirSync(ws, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
for (const path of ["README.md", "src/a.ts", ".claude/settings.json"]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}

/** The hook chain's classes, joined, or `REF:<code>`. */
function answer(command: string): string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes.join(",") : `REF:${result.code}`;
}

const ROUNDS = 5;
const WORDS = 4_000;
const CONTROL_DIVISOR = 8;
/** Eight times the words at a linear cost is 8; a square gives 64 in the limit. As #719's and #725's lines hold. */
const RATIO_BOUND = 20;
/** The most CPU seconds an eighth-size control may take, before the runner's factor. */
const CONTROL_MOST = 1.5;

/** The shapes: each new reading, at many words. */
const SHAPES: readonly (readonly [name: string, line: (count: number) => string])[] = [
  ["gunzip operands", (n) => `gunzip -S .x ${range(n, (at) => `f${String(at)}.gz.x`)}`],
  ["a writer's --opt=value", (n) => `npx eslint ${range(n, (at) => `--output-file=r${String(at)}.txt`)} src`],
  ["sed -i, a w script", (n) => `sed -i '' -e 'w notes.md' ${range(n, (at) => `f${String(at)}`)}`],
  ["cd, sed -i w names", (n) => `cd .claude && sed -i '' ${range(n, (at) => `-e 'w o${String(at)}'`)} f`],
  ["git log --output", (n) => `git log --output=out.txt ${range(n, (at) => `p${String(at)}`)}`],
  ["tar --create --file", (n) => `tar --create --file=out.tar ${range(n, (at) => `f${String(at)}`)}`],
  ["gh run download", (n) => `gh run download 1 ${range(n, (at) => `--dir=d${String(at)}`)}`],
  // Review-a's S1 on #729: half -i suffixes, half operands (34 s at 1,000 words before the fold).
  // Review-a's N2 on ba3e8b88: the -l closed answer hands every word to the write pass's list.
  ["sed -l, every word a script", (n) => `sed -l 5 ${range(n, (at) => `w${String(at)}`)}`],
  ["sed -i suffixes and operands", (n) => `sed ${range(n / 2, (at) => `-i.b${String(at)}`)} -e s/a/b/ ${range(n / 2, (at) => `f${String(at)}`)}`],
];

function range(count: number, word: (at: number) => string): string {
  return Array.from({ length: count }, (_, at) => word(at)).join(" ");
}

/** The least of {@link ROUNDS} readings of each line, the first reading of each untimed. */
function least(commands: readonly string[]): number[] {
  for (const command of commands) answer(command);
  const out = commands.map(() => Number.POSITIVE_INFINITY);
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const [at, command] of commands.entries()) out[at] = Math.min(out[at] as number, cpuSeconds(() => void answer(command)));
  }
  return out;
}

for (const [name, line] of SHAPES) {
  test(`cost: ${name} holds a ratio to itself at an eighth of the words`, () => {
    const small = line(Math.floor(WORDS / CONTROL_DIVISOR));
    const full = line(WORDS);
    const [smallSeconds, fullSeconds] = least([small, full]) as [number, number];
    const factor = runner().factor;
    const ratio = fullSeconds / smallSeconds;
    console.log(
      `# cost-line: OUTFILE ${name}: ${fullSeconds.toFixed(3)} CPU s at ${String(WORDS)} words (the least of ${String(ROUNDS)}); ` +
        `an eighth ${smallSeconds.toFixed(4)}, ratio ${ratio.toFixed(2)} of ${String(RATIO_BOUND)}; ${runner().line}`,
    );
    assert.ok(ratio < RATIO_BOUND, `${name}: ${fullSeconds.toFixed(3)} CPU s is ${ratio.toFixed(2)} times the line at an eighth (${smallSeconds.toFixed(4)}), bound ${String(RATIO_BOUND)}; ${runner().line}`);
    assert.ok(smallSeconds < CONTROL_MOST * factor, `${name}'s eighth-size control: ${smallSeconds.toFixed(4)} CPU s, its own bound ${(CONTROL_MOST * factor).toFixed(2)}; ${runner().line}`);
  });
}
