/**
 * The cost lines of the assignment rule (APRV-540, APRV-541), held as #719
 * holds the glob-write lines on main: by a RATIO to a control measured in the
 * same test, not by a fixed bound read on one machine.
 *
 * Why. These lines were first held by a fixed 1.5 CPU s (stretched by the
 * runner's factor), set beside the readers-run-program lines. A laptop read
 * the 20,000-assignment lines at 0.15 to 0.21 CPU s, and GitHub's node 22
 * runner at 2.27 to 2.72 (runs 46161048884 and 46161052267, runner factor
 * 1.00): red. The lines were quadratic, not the runner slow: the line's
 * table of what each name is bound to copied a name's list on every binding,
 * so 20,000 `A=1` words copied about 200 million entries, and the garbage of
 * that weighed most on the runner's busier heap. The table is main's
 * (`lineAssignments`, since c81bd1f4); these are the first lines that bind
 * one name thousands of times. At 5,000, 10,000, 20,000 and 40,000 `A=1`
 * words in front of cat a laptop read 11, 35, 187 and 931 CPU ms before the
 * fix, and 3, 6, 13 and 26 after it.
 *
 * How. Each line is built at `count` words and, as its control, at an
 * {@link CONTROL_DIVISOR}th of them. Each is read once untimed, then
 * {@link ROUNDS} times, control first, and the least reading of each is
 * judged:
 * - the line may cost at most {@link RATIO_BOUND} times its control;
 * - the control may cost at most {@link CONTROL_MOST} CPU s, stretched by
 *   the runner's factor ({@link scaledBound}): the fixed bound the whole line
 *   held before, now on an eighth of it, so no bound is raised, and a change
 *   that slows line and control together still reds.
 * The line's old fixed bound is printed beside it, not asserted. CPU time,
 * not wall-clock time: the machine is shared.
 */

import assert from "node:assert/strict";

import { cpuSeconds, runner, scaledBound } from "./cost-runner.js";

/**
 * How many times each line and its control are read; the least reading of
 * each is judged. Five, where #719 has three: these lines are tens of CPU ms,
 * and at three rounds a laptop read one line's ratio at 13.1 to 13.6 (its
 * control still warming), at five 8.4 to 8.8.
 */
export const ROUNDS = 5;

/** The control is the same line built with this fraction of its words. */
export const CONTROL_DIVISOR = 8;

/**
 * The most a line may cost of its control. Eight times the words at a linear
 * cost is 8; the quadratic table these lines caught gives 64 in the limit.
 * A laptop, five rounds, the eight 20,000-word shapes of the three env test
 * files: 29.1 to 39.6 before the fix, 7.7 to 10.1 after it (a line of 20,000
 * distinct names, never quadratic, 8.6 to 9.1). Inside this test file, three
 * runs, every line: 7.7 to 12.6 after the fix. 20 is about 1.6 times the
 * largest reading after the fix and two thirds of the least before it; CI's
 * figures print on every run (`# cost-line: ASSIGN`).
 */
export const RATIO_BOUND = 20;

/** The most CPU seconds a control may take, before the runner's factor: the bound the whole line held before. */
export const CONTROL_MOST = 1.5;

/** One line judged with its control (`runnerFactor` is {@link runner}'s, passed in so the rule can be tested with figures). */
export function judged(lineSeconds: number, controlSeconds: number, runnerFactor: number): { ratio: number; controlBound: number; lineOver: boolean; controlOver: boolean } {
  const ratio = lineSeconds / controlSeconds;
  const controlBound = CONTROL_MOST * runnerFactor;
  return { ratio, controlBound, lineOver: !(ratio < RATIO_BOUND), controlOver: !(controlSeconds < controlBound) };
}

/**
 * The line `build(count)` held by its ratio to `build(count / CONTROL_DIVISOR)`
 * under `answer`. Returns the line's answer, which the caller may pin.
 */
export function heldByRatio(label: string, build: (count: number) => string, count: number, answer: (command: string) => string): string {
  const command = build(count);
  const controlCommand = build(Math.floor(count / CONTROL_DIVISOR));
  let line = Number.POSITIVE_INFINITY;
  let control = Number.POSITIVE_INFINITY;
  // Once each first, untimed, as hook-glob-cost's pairs: the first call pays
  // for compiling the paths this shape takes, which is not the cost judged.
  answer(controlCommand);
  let result = answer(command);
  for (let round = 0; round < ROUNDS; round += 1) {
    control = Math.min(control, cpuSeconds(() => void answer(controlCommand)));
    line = Math.min(
      line,
      cpuSeconds(() => {
        result = answer(command);
      }),
    );
  }
  const { ratio, controlBound, lineOver, controlOver } = judged(line, control, runner().factor);
  console.log(
    `# cost-line: ASSIGN ${label}: ${line.toFixed(3)} CPU s (the least of ${String(ROUNDS)}; control ${control.toFixed(4)}, ratio ${ratio.toFixed(2)} of ${String(RATIO_BOUND)}; ` +
      `the control's own bound ${controlBound.toFixed(2)}; the old fixed ${scaledBound(CONTROL_MOST).toFixed(2)} on the line is printed, not asserted; ${runner().line})`,
  );
  assert.ok(!lineOver, `${label}: ${line.toFixed(3)} CPU s is ${ratio.toFixed(2)} times its control (${control.toFixed(4)} at an eighth of the words), bound ${String(RATIO_BOUND)}; ${runner().line}`);
  assert.ok(!controlOver, `${label}'s control: ${control.toFixed(4)} CPU s, its own bound ${controlBound.toFixed(2)}; ${runner().line}`);
  return result;
}
