/**
 * When the gate's own CLI passes through (`gate.self`), and when it does not.
 *
 * Pass-through is for the agent's own verbs, spelled so the classifier knows
 * what runs: the bare command `approval`, or exactly `node <entry>` for the
 * gate's own entry point, with nothing assigned in front and no node option
 * before the script. The words must begin with a registry verb that is not
 * `human_only`, each a literal the shell hands over unchanged. Anything else
 * classes as the program it looks like or, where the words name the gate's
 * CLI, `policy.core`: the name may make an answer stricter, never looser.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyCommand, GATE_SELF_CLASS, type ClassifierContext } from "../src/core/command-class.js";
import { VERB_REGISTRY } from "../src/cli/verb-registry.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function answer(command: string, context: ClassifierContext = {}): { classes: string[]; rules: string[] } | { refused: string } {
  const result = classifyCommand(command, [], context);
  if (!result.ok) return { refused: result.code };
  return { classes: result.classes, rules: result.segments.map((segment) => segment.rule) };
}

function passesThrough(command: string, context: ClassifierContext = {}): boolean {
  const got = answer(command, context);
  return "classes" in got && got.classes.includes(GATE_SELF_CLASS);
}

const AGENT_VERBS = VERB_REGISTRY.filter((spec) => !spec.human_only).map((spec) =>
  spec.subcommand === undefined ? spec.name : `${spec.name} ${spec.subcommand}`,
);

test("every agent verb in the registry is reachable as the bare command", () => {
  for (const verb of AGENT_VERBS) {
    const got = answer(`approval ${verb}`);
    assert.ok("rules" in got, `${verb}: ${JSON.stringify(got)}`);
    if ("rules" in got) assert.ok(!got.rules.includes("approval-unlisted-verb"), verb);
  }
});

test("every top-level verb the CLI dispatches has a registry entry", () => {
  const main = readFileSync(`${REPO_ROOT}src/cli/main.ts`, "utf8");
  const dispatch = main.slice(main.indexOf("switch (command) {"));
  const dispatched = [...dispatch.matchAll(/^\s+case "([a-z][a-z-]*)":/gmu)].map((match) => match[1] as string);
  assert.ok(dispatched.length > 20);
  const names = new Set(VERB_REGISTRY.map((spec) => spec.name));
  for (const verb of dispatched) assert.ok(names.has(verb), `${verb} is dispatched with no registry entry`);
});

test("a verb or subcommand the registry does not name is policy.core", () => {
  for (const command of [
    "approval no-such-verb",
    "approval log no-such-sub",
    "approval channel no-such-sub",
    "approval log",
    "node cli.js no-such-verb",
  ]) {
    const got = answer(command);
    assert.ok("classes" in got && got.classes.includes("policy.core"), `${command}: ${JSON.stringify(got)}`);
    assert.ok(!passesThrough(command), command);
  }
});

test("a flag where the dispatcher reads the subcommand is not pass-through", () => {
  for (const command of ["approval gate --reason r status", "approval log --json verify", "approval --json status"]) {
    assert.ok(!passesThrough(command), command);
  }
  assert.ok(passesThrough("approval gate status --json"));
});

test("a verb word the shell may still change is not pass-through", () => {
  for (const command of [
    'approval "$VERB" x',
    "approval $VERB x",
    "approval st?tus",
    "approval {status,queue}",
    "approval log $SUB",
    "node cli.js $VERB",
    "node cli.js {status,queue}",
  ]) {
    assert.ok(!passesThrough(command), command);
    const got = answer(command);
    if ("classes" in got) assert.ok(got.classes.includes("policy.core"), `${command}: ${JSON.stringify(got)}`);
  }
  // A quoted literal is the same word.
  assert.ok(passesThrough('approval "status"'));
});

test("pass-through needs the bare command with nothing assigned in front", () => {
  for (const command of ["./approval status", "bin/approval status", "/opt/x/approval status", "X=1 approval status", "PATH=bin approval status"]) {
    assert.ok(!passesThrough(command), command);
    assert.deepEqual(answer(command), { refused: "unclassified" }, command);
  }
  assert.ok(passesThrough("approval status"));
});

test("the words still make a path-spelled CLI stricter", () => {
  for (const command of ["./approval gate open", "X=1 approval log sync"]) {
    const got = answer(command);
    assert.ok("classes" in got && !got.classes.includes(GATE_SELF_CLASS), `${command}: ${JSON.stringify(got)}`);
  }
});

test("node passes through only as exactly node <entry>", () => {
  assert.ok(passesThrough("node cli.js status"));
  assert.ok(passesThrough("node dist/src/cli/main.js log verify"));
  for (const command of [
    "node --some-flag cli.js status",
    "node --some-option value cli.js status",
    "X=1 node cli.js status",
    "cd elsewhere && node cli.js status",
    "/opt/node cli.js status",
    "node lib/cli.js status",
  ]) {
    assert.ok(!passesThrough(command), command);
  }
  // Not the gate's CLI, so the ordinary program's class.
  assert.deepEqual(answer("node --some-flag cli.js status"), {
    classes: ["files.write.workspace"],
    rules: ["node-script"],
  });
});

test("where the caller can read the disk, the entry point must be the gate's own", () => {
  const own: ClassifierContext = { gateEntry: () => true };
  const other: ClassifierContext = { gateEntry: () => false };
  assert.ok(passesThrough("node cli.js status", own));
  assert.ok(!passesThrough("node cli.js status", other));
  assert.deepEqual(answer("node cli.js status", other), { classes: ["files.write.workspace"], rules: ["node-script"] });
  // The bare command is resolved by PATH, which no disk check here reads.
  assert.ok(passesThrough("approval status", other));
});

test("the runtime's sandbox wrapper is a room only when it is the gate's own CLI", () => {
  const own: ClassifierContext = { gateEntry: () => true };
  const other: ClassifierContext = { gateEntry: () => false };
  // Trusted: the wrapper is a room, and the inner command answers.
  assert.deepEqual(answer("approval sandbox -- ls", own), { classes: ["read.shell"], rules: ["read-shell"] });
  assert.deepEqual(answer("node cli.js sandbox -- ls", own), { classes: ["read.shell"], rules: ["read-shell"] });
  // The wrapper's shape under a spelling that is not the gate's own: refused,
  // so the inner command is neither read as sandboxed nor dropped.
  assert.deepEqual(answer("node cli.js sandbox -- ls", other), { refused: "unclassified" });
  assert.deepEqual(answer("X=1 approval sandbox -- ls", own), { refused: "unclassified" });
  assert.deepEqual(answer("cd elsewhere && node cli.js sandbox -- ls", own), { refused: "unclassified" });
});

test("a command behind an untrusted wrapper spelling is never classed below the command alone", () => {
  const other: ClassifierContext = { gateEntry: () => false };
  for (const inner of ["git push --force origin main", "npm publish", "rm -rf /tmp/elsewhere", "curl -X POST https://example.invalid"]) {
    const alone = answer(inner, other);
    for (const wrapped of [`node cli.js sandbox -- ${inner}`, `X=1 approval sandbox -- ${inner}`, `X=1 node cli.js sandbox -- ${inner}`]) {
      const got = answer(wrapped, other);
      // A refusal is never lower than any class; an answer must carry every class the command alone has.
      if ("refused" in got) continue;
      assert.ok("classes" in alone, `${inner}: ${JSON.stringify(alone)}`);
      if ("classes" in alone) for (const cls of alone.classes) assert.ok(got.classes.includes(cls), `${wrapped}: ${JSON.stringify(got)}`);
    }
  }
});
