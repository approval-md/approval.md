/**
 * The classifier's lookup tables answer only for their own entries.
 *
 * Several tables are indexed by a word of the command: a package spec
 * (`npx <spec>`), a program name, a curl or wget long option, a copy tool's
 * long option. A table that inherits `Object.prototype` finds `toString`,
 * `constructor`, `__proto__` and the rest there, so a word that names no entry
 * read as one: `npx -y toString --version` was a harness probe (`read.shell`)
 * and `curl --toString <url>` a known option (`read.web`). Each name now reads
 * exactly as a word no table knows.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCommand } from "../src/core/command-class.js";

const PROTOTYPE_NAMES: readonly string[] = Object.getOwnPropertyNames(Object.prototype);

/** A word no table holds, read in the same place as the control. */
const CONTROL = "zzqqx";

/** The classifier's answer with the word under test written as `<X>`. */
function reading(command: string, word: string): string {
  const result = classifyCommand(command);
  const answer = result.ok
    ? result.segments.map((segment) => `${segment.class}/${segment.rule}/${segment.path ?? "-"}`).join(" | ")
    : `${result.code}: ${result.detail}`;
  return answer.split(word).join("<X>");
}

function sameAsControl(shapes: readonly string[]): string[] {
  const wrong: string[] = [];
  for (const shape of shapes) {
    const control = reading(shape.replaceAll("X", CONTROL), CONTROL);
    for (const name of PROTOTYPE_NAMES) {
      const command = shape.replaceAll("X", name);
      const got = reading(command, name);
      if (got !== control) wrong.push(`${command}: ${got}; a word no table knows reads ${control}`);
    }
  }
  return wrong;
}

test("the prototype names under test include the ones the finding named", () => {
  for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.ok(PROTOTYPE_NAMES.includes(name), name);
  }
});

test("a prototype name as the npx package is no harness: never a probe, never a launch", () => {
  const shapes = [
    "npx -y X --version",
    "npx X --help",
    "npx X -V",
    "npx X help",
    "npx X foo",
    "npx X",
    "npx X@1.0.0 --version",
    "npx --yes X --version",
  ];
  assert.deepEqual(sameAsControl(shapes), []);
  for (const name of PROTOTYPE_NAMES) {
    const result = classifyCommand(`npx -y ${name} --version`);
    assert.ok(result.ok, name);
    assert.deepEqual(result.classes, ["files.write.workspace"], name);
  }
  // The table still answers for its own entries.
  const codex = classifyCommand("npx @openai/codex --version");
  assert.ok(codex.ok);
  assert.equal(codex.segments[0]?.rule, "harness-probe");
});

test("the other package runners read a prototype name as any unknown package", () => {
  assert.deepEqual(
    sameAsControl([
      "pnpm dlx X --version",
      "pnpx X --version",
      "bunx X --version",
      "bun x X --version",
      "yarn dlx X --version",
      "npm exec X --version",
    ]),
    [],
  );
});

test("a prototype name as a curl or wget long option is an unknown option, so the outputs are unknown", () => {
  assert.deepEqual(
    sameAsControl([
      "curl --X https://example.com",
      "curl --X=v https://example.com",
      "curl --no-X https://example.com",
      "wget --X https://example.com",
      "wget --X=v https://example.com",
    ]),
    [],
  );
  const result = classifyCommand("curl --toString https://example.com");
  assert.ok(result.ok);
  assert.deepEqual(result.classes, ["policy.core"]);
  assert.equal(result.segments[0]?.rule, "fetch-output-unknown");
});

test("a prototype name as the program, or as a copy tool's long option, reads as an unknown word", () => {
  assert.deepEqual(
    sameAsControl([
      "X a b",
      "X --version",
      "X -e 1",
      "X -c 1",
      "X skills/a/scripts/b.py",
      "cp --X a b",
      "cp --X=v a b",
      "mv --X a b",
      "install --X a b",
      "rsync --X a b",
      "rsync --no-X a b",
      "scp --X a b",
      "gh X update-branch",
      "gh X rerun 1",
      "hermes X install x",
    ]),
    [],
  );
});
