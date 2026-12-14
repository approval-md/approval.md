/**
 * The gate's own CLI is pass-through, except for the verbs that record or
 * establish a human's authority.
 *
 * `src/cli/verb-registry.ts` marks those verbs `human_only`, and the MCP
 * wrapper already publishes none of them. The classifier reads the same
 * marker: such a verb classes `policy.core`, the class of the gate's other
 * ceremonies, so the policy decides it like any other act and it is never
 * `gate.self`. These tests read the registry rather than a list, so a verb
 * marked tomorrow is held to the rule the day it is marked.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCommand, GATE_SELF_CLASS } from "../src/core/command-class.js";
import { VERB_REGISTRY } from "../src/cli/verb-registry.js";

function wordsOf(spec: { name: string; subcommand?: string }): string {
  return spec.subcommand === undefined ? spec.name : `${spec.name} ${spec.subcommand}`;
}

function classesOf(command: string): string[] {
  const result = classifyCommand(command);
  assert.equal(result.ok, true, result.ok ? "" : `${command}: ${result.code}: ${result.detail}`);
  return result.ok ? result.classes : [];
}

const HUMAN_ONLY = VERB_REGISTRY.filter((spec) => spec.human_only);
const AGENT_VERBS = VERB_REGISTRY.filter((spec) => !spec.human_only);

test("the registry still marks verbs human_only, so the rule below has something to hold", () => {
  assert.ok(HUMAN_ONLY.length > 0);
});

test("every human_only verb classes policy.core and is never pass-through", () => {
  for (const spec of HUMAN_ONLY) {
    const verb = wordsOf(spec);
    for (const command of [
      `approval ${verb}`,
      `approval ${verb} --json`,
      `approval --no-color ${verb}`,
      `approval ${verb} --as human:someone`,
      `node cli.js ${verb}`,
      `node dist/src/cli/main.js ${verb}`,
    ]) {
      const classes = classesOf(command);
      assert.ok(classes.includes("policy.core"), `${command}: ${JSON.stringify(classes)}`);
      assert.ok(!classes.includes(GATE_SELF_CLASS), `${command}: ${JSON.stringify(classes)}`);
    }
  }
});

test("a flag between the words does not hide a human_only verb", () => {
  for (const spec of HUMAN_ONLY.filter((each) => each.subcommand !== undefined)) {
    const [first, ...rest] = wordsOf(spec).split(" ");
    const command = `approval ${first as string} --json ${rest.join(" ")}`;
    assert.ok(classesOf(command).includes("policy.core"), command);
  }
});

test("the agent's own verbs stay pass-through", () => {
  for (const command of [
    "approval status",
    "approval queue --json",
    "approval request t1 --action t1:a",
    "approval wait t1:a --json",
    "approval register task.md",
    "approval withdraw t1:a",
    "approval log verify",
    "approval policy check network.call",
    "approval token t1:a",
    "approval instructions",
    "node cli.js status",
  ]) {
    assert.deepEqual(classesOf(command), [GATE_SELF_CLASS], command);
  }
});

test("every verb the registry does not mark human_only keeps the answer it had", () => {
  // The verbs some other rule already names (log sync, log advance, the gate
  // window's report) are allowed their own classes; none of them becomes
  // policy.core by way of the human_only rule.
  for (const spec of AGENT_VERBS) {
    const result = classifyCommand(`approval ${wordsOf(spec)}`);
    if (!result.ok) continue;
    for (const segment of result.segments) {
      assert.notEqual(segment.rule, "approval-human-only-verb", wordsOf(spec));
    }
  }
});
