/**
 * A segment after a followed `cd` costs what the same segment costs with no
 * `cd`, within a small factor, and grows linearly with its words.
 *
 * Why. After a `cd`, the credential-read pass (`credentialReadLandings`)
 * records each relative word a recursive reader or a copier names (`cp`,
 * `rsync -a`, `scp`, `grep -r`). It kept the set of what it had recorded
 * keyed by the segment's whole text joined to the path, so every word built
 * and hashed the whole segment again: the square of the segment. On main
 * 11d2c212, through the built `hook classify --json`, `cd src && cp f0 … fN
 * /tmp/x/` read 0.56 CPU s at 2,000 words, 6.7 at 4,000 and 67.9 at 8,000,
 * where the line with no `cd` read 0.66 at 8,000. Through `hook claude-code`
 * the 8,000-word line was refused `hook-deadline` after 15 s, an ordinary
 * copy the hook could not read in time. The lead's words: "a line of 4,000
 * words after a followed cd holds a ratio to the same line with no cd".
 *
 * How, as #719 holds the glob-write lines on main: by RATIO, never by a
 * fixed bound read on one machine. Each line is read once untimed, then
 * {@link ROUNDS} times, controls first, and the least reading of each is
 * judged:
 * - against the same line with no `cd` (the lead's control): at most
 *   {@link CD_RATIO_BOUND} times;
 * - against the same `cd` line at an eighth of the words: at most
 *   {@link RATIO_BOUND} times (linear is 8, quadratic 64), so a square in a
 *   pass that runs with or without the `cd` is caught too;
 * - the eighth-size control keeps a bound of its own, {@link CONTROL_MOST}
 *   CPU s stretched by the runner's factor, so a change that slows a line and
 *   its control together still reds.
 * CPU time, not wall-clock time. Through the in-process hook chain
 * (classifyForHook) in a scratch checkout under a scratch HOME. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { cpuSeconds, runner } from "./cost-runner.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-cd-credential-record-cost-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});
// HOME is a fixture folder, and the checkout sits under it: nothing here reads the real one.
process.env["HOME"] = join(base, "home");
delete process.env["HERMES_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];
delete process.env["CLAUDE_CONFIG_DIR"];
delete process.env["CLAUDE_PROJECT_DIR"];
delete process.env["CLAUDE_SCRATCHPAD_DIR"];
delete process.env["CLAUDE_CODE_SCRATCHPAD_DIR"];
const ws = join(base, "home", "ws");
mkdirSync(ws, { recursive: true });
// Where the copies land: beside HOME, outside the checkout and every scratch root, wherever the
// temp folder is. Not `/tmp/x/`: `/tmp` is a scratch root only while the checkout is not under it,
// so that line answered `files.write.workspace` with macOS's default TMPDIR (/var/folders/…) and
// `files.delete.out_of_scope` with the checkout under /tmp (Linux CI, TMPDIR=/tmp).
const landing = `${join(base, "out", "x")}/`;
mkdirSync(landing, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
for (const path of ["README.md", "src/a.ts", ".claude/settings.json"]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}

/** The hook chain's classes, joined, or `REF:<code>`: what a line answers. */
function answer(command: string): string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes.join(",") : `REF:${result.code}`;
}

/**
 * How many times each line and its controls are read; the least reading of
 * each is judged. Five, as the assignment lines read theirs: `grep -r`'s
 * eighth-size control is two CPU ms, where one round's noise moves a ratio.
 */
const ROUNDS = 5;

/** The words of each line, and the eighth of them its size control is built with. */
const WORDS = 4_000;
const CONTROL_DIVISOR = 8;

/**
 * The most a `cd` line may cost of the same line with no `cd`. A laptop (node
 * 26, two runs of this file): 0.19 to 1.27 at 4,000 words after the fix; on
 * main 11d2c212 before it, 11.4 to 41.8. About five times the largest reading
 * after, and half the least before.
 */
const CD_RATIO_BOUND = 6;

/**
 * The most a line may cost of itself at an eighth of the words. Eight times
 * the words at a linear cost is 8; the square this file exists to catch gives
 * 64 in the limit. A laptop (node 26, two runs): 4.3 to 9.1 after the fix; on
 * main before it, 73 to 1,877. As #719's lines and the assignment lines hold.
 */
const RATIO_BOUND = 20;

/** The most CPU seconds an eighth-size control may take, before the runner's factor. */
const CONTROL_MOST = 1.5;

/** The four shapes measured: a copier, a tree copier, a recursive reader, a remote copier. */
const SHAPES: readonly (readonly [name: string, cd: string, line: (words: string) => string])[] = [
  ["cp", "cd src && ", (words) => `cp ${words} ${landing}`],
  ["rsync", "cd .claude && ", (words) => `rsync -a ${words} host:/tmp/`],
  ["grep -r", "cd src && ", (words) => `grep -r x ${words}`],
  ["scp", "cd src && ", (words) => `scp ${words} host:/tmp/`],
];

const words = (count: number): string => Array.from({ length: count }, (_, at) => `f${String(at)}`).join(" ");

/** The least of {@link ROUNDS} readings of each line, the first reading of each untimed. */
function least(commands: readonly string[]): number[] {
  for (const command of commands) answer(command);
  const out = commands.map(() => Number.POSITIVE_INFINITY);
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const [at, command] of commands.entries()) out[at] = Math.min(out[at] as number, cpuSeconds(() => void answer(command)));
  }
  return out;
}

for (const [name, cd, line] of SHAPES) {
  test(`cost: ${name} after a cd holds a ratio to the same line with no cd, and to itself at an eighth of the words`, () => {
    const full = `${cd}${line(words(WORDS))}`;
    const noCd = line(words(WORDS));
    const small = `${cd}${line(words(Math.floor(WORDS / CONTROL_DIVISOR)))}`;
    const [noCdSeconds, smallSeconds, fullSeconds] = least([noCd, small, full]) as [number, number, number];
    const factor = runner().factor;
    const cdRatio = fullSeconds / noCdSeconds;
    const sizeRatio = fullSeconds / smallSeconds;
    console.log(
      `# cost-line: CDREC ${name}: ${fullSeconds.toFixed(3)} CPU s at ${String(WORDS)} words after a cd (the least of ${String(ROUNDS)}); ` +
        `no cd ${noCdSeconds.toFixed(3)}, ratio ${cdRatio.toFixed(2)} of ${String(CD_RATIO_BOUND)}; an eighth ${smallSeconds.toFixed(4)}, ratio ${sizeRatio.toFixed(2)} of ${String(RATIO_BOUND)}; ${runner().line}`,
    );
    assert.ok(cdRatio < CD_RATIO_BOUND, `${name}: ${fullSeconds.toFixed(3)} CPU s after a cd is ${cdRatio.toFixed(2)} times the line with no cd (${noCdSeconds.toFixed(3)}), bound ${String(CD_RATIO_BOUND)}; ${runner().line}`);
    assert.ok(sizeRatio < RATIO_BOUND, `${name}: ${fullSeconds.toFixed(3)} CPU s is ${sizeRatio.toFixed(2)} times the line at an eighth of the words (${smallSeconds.toFixed(4)}), bound ${String(RATIO_BOUND)}; ${runner().line}`);
    assert.ok(smallSeconds < CONTROL_MOST * factor, `${name}'s eighth-size control: ${smallSeconds.toFixed(4)} CPU s, its own bound ${(CONTROL_MOST * factor).toFixed(2)}; ${runner().line}`);
  });
}

test("the lines answer as they did: each shape after its cd, at two words, as main 11d2c212 gave it", () => {
  // The change is to how the credential pass remembers what it recorded, not to what it records.
  const before: Readonly<Record<string, string>> = {
    [`cd src && cp f0 f1 ${landing}`]: "read.shell,files.delete.out_of_scope,account.credential",
    "cd .claude && rsync -a f0 f1 host:/tmp/": "read.shell,network.call,account.credential",
    "cd src && grep -r x f0 f1": "read.shell,account.credential",
    "cd src && scp f0 f1 host:/tmp/": "read.shell,network.call,account.credential",
  };
  for (const [line, classes] of Object.entries(before)) assert.equal(answer(line), classes, line);
});
