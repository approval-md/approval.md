/**
 * Plan's VERDICT L67811 on #723 (the lead's RULED L67813): `DEVELOPER_DIR`
 * picks the developer directory behind macOS's `/usr/bin` xcrun shims, so
 * `DEVELOPER_DIR=./d make --version` ran `./d/usr/bin/xcrun` (plan's marker);
 * its kin `SDKROOT` and `TOOLCHAINS` pick the SDK and the toolchain xcrun
 * looks tools up in. All three are steering names: refused in front of any
 * command, and set bare earlier on the line. xcrun's own switches
 * (`xcrun_verbose`, `xcrun_log`, `xcrun_nocache`) pick nothing and stay
 * unknown names. Plus the row plan's surviving mutant M02 needs: a GIT_*
 * steering name in front of, and before, a workspace-code command.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCommand } from "../src/core/command-class.js";

/** Every segment as `class rule`, joined; a refusal as `refused <code>`. */
function answer(command: string): string {
  const result = classifyCommand(command);
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`).join(" | ") : `refused ${result.code}`;
}

const REFUSED: readonly string[] = [
  // M1: plan's lines.
  "DEVELOPER_DIR=./d make --version",
  "DEVELOPER_DIR=./d make -n",
  "CI=1 DEVELOPER_DIR=./d make --version",
  "DEVELOPER_DIR=./d; git status",
  "DEVELOPER_DIR=./d; make --version",
  "DEVELOPER_DIR=./d && make",
  "DEVELOPER_DIR=./d npm test",
  "DEVELOPER_DIR=./d node -v",
  // Its kin.
  "SDKROOT=./s make",
  "SDKROOT=./s; npm test",
  "TOOLCHAINS=x make --version",
  "TOOLCHAINS=x; git status",
  // M02: a GIT_* steering name before a workspace-code command.
  "GIT_SSH_COMMAND=./x npm test",
  "CI=1 GIT_SSH_COMMAND=./x npm test",
  "GIT_SSH_COMMAND=./x; npm test",
];

for (const command of REFUSED) {
  test(`L67811: refused: ${command}`, () => {
    assert.equal(answer(command), "refused unclassified", command);
  });
}

/** An xcrun switch that picks nothing is an unknown name: kept where an unknown name is kept. */
const KEPT: readonly (readonly [command: string, bare: string])[] = [
  ["xcrun_verbose=1 make --version", "make --version"],
  ["xcrun_log=1 npm test", "npm test"],
  ["xcrun_nocache=1; make", "FOO=1; make"],
  ["CI=1 make --version", "make --version"],
];

for (const [command, bare] of KEPT) {
  test(`L67811: kept as its bare command: ${command}`, () => {
    const got = answer(command);
    assert.doesNotMatch(got, /^refused/u, command);
    assert.equal(got, answer(bare), command);
  });
}
