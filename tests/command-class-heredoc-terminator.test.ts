/**
 * A heredoc body ends only at a line that IS its terminator.
 *
 * The shell compares the line with the delimiter exactly (after stripping
 * leading tabs for `<<-`), so a line that carries anything more, trailing
 * blanks included, is still body. The classifier reads the body the same way:
 * whatever such a line is followed by is judged as body text, and the
 * command after the real terminator as a command.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCommand } from "../src/core/command-class.js";

function classes(command: string): string[] | string {
  const result = classifyCommand(command);
  return result.ok ? result.classes : `refused:${result.code}`;
}

test("a line that is the terminator plus trailing blanks does not end the body", () => {
  for (const blank of [" ", "\t", "  "]) {
    // The body runs on past the near-terminator, so its write substitution is
    // read as part of an unquoted body and is not a comment line after it.
    const command = `cat <<END\nEND${blank}\n$(mkdir made)\nEND`;
    const got = classes(command);
    assert.ok(Array.isArray(got) ? !got.every((cls) => cls.startsWith("read.")) : true, `${JSON.stringify(command)}: ${JSON.stringify(got)}`);
  }
});

test("a body that is never terminated exactly is refused", () => {
  assert.equal(typeof classes("cat <<END\nbody\nEND "), "string");
});

test("the exact terminator still ends the body", () => {
  assert.deepEqual(classes("cat <<END\nbody\nEND"), ["read.shell"]);
  assert.deepEqual(classes("cat <<END\nbody\nEND\necho after"), ["read.shell"]);
});

test("<<- strips leading tabs, and only tabs", () => {
  assert.deepEqual(classes("cat <<-END\n\tbody\n\tEND"), ["read.shell"]);
  assert.equal(typeof classes("cat <<-END\nbody\n  END"), "string");
});
