/**
 * The built-in class minimums answer only for their own entries, and an
 * autonomy level the resolver does not recognise is read as manual.
 *
 * A class name is text an envelope supplies, so the table it indexes must not
 * answer for a name that merely exists on every object. And `supervisionOf`
 * names each level it collapses: a value outside that set lands on the stricter
 * side, never on supervised-retro by elimination.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadPolicyText, type DeclaredAutonomy } from "../src/core/policy-load.js";
import { CLASS_MINIMUMS, resolve, supervisionOf } from "../src/core/policy-match.js";

const policy = (body: string): string => "# p\n\n```yaml approval-policy\n" + body + "```\n";

function loaded(body: string) {
  const load = loadPolicyText("/x/APPROVAL.md", policy(body));
  assert.equal(load.ok, true, load.ok ? "" : JSON.stringify(load));
  return load;
}

/** Names every plain object carries, none of them a class anybody declared. */
const INHERITED_NAMES = Object.getOwnPropertyNames(Object.prototype);

test("the minimums table carries no inherited entries", () => {
  assert.equal(Object.getPrototypeOf(CLASS_MINIMUMS), null);
  assert.ok(Object.isFrozen(CLASS_MINIMUMS));
  for (const name of INHERITED_NAMES) {
    assert.equal(CLASS_MINIMUMS[name], undefined, name);
  }
});

test("an undeclared class resolves to the defaults whatever its name", () => {
  for (const autonomy of ["manual", "human-only"] as const) {
    const load = loaded(`version: "0.1"\ndefaults:\n  autonomy: ${autonomy}\n`);
    const control = resolve(load, "some.undeclared.class");
    assert.equal(control.autonomy, autonomy);
    for (const name of INHERITED_NAMES) {
      for (const options of [{}, { reversible: false }]) {
        const resolution = resolve(load, name, options);
        assert.equal(resolution.autonomy, autonomy, `${name} ${JSON.stringify(options)}`);
        assert.equal(resolution.declaredAutonomy, autonomy, name);
      }
    }
  }
});

test("a class declared under any name keeps its declared level", () => {
  // Only the inherited names the policy schema admits as a class segment.
  const declarable = INHERITED_NAMES.filter((name) => /^[a-z0-9][a-z0-9_-]*$/u.test(name));
  assert.ok(declarable.length > 0);
  for (const name of declarable) {
    const load = loaded(
      `version: "0.1"\ndefaults:\n  autonomy: manual\nclasses:\n  ${JSON.stringify(name)}:\n    autonomy: human-only\n`,
    );
    assert.equal(resolve(load, name).autonomy, "human-only", name);
  }
});

test("supervisionOf names the three supervised levels and reads anything else as manual", () => {
  assert.equal(supervisionOf("supervised", null).supervision, "retro");
  assert.equal(supervisionOf("supervised-retro", null).supervision, "retro");
  assert.equal(supervisionOf("supervised-live", null).supervision, "live");
  for (const level of ["human-only", "manual", "autonomous"] as const) {
    assert.equal(supervisionOf(level, null).autonomy, level);
  }
  for (const unknown of ["", "supervised-other", "Supervised", "retro", "live"]) {
    const answer = supervisionOf(unknown as DeclaredAutonomy, null);
    assert.equal(answer.autonomy, "manual", unknown);
    assert.equal(answer.supervision, null, unknown);
  }
});
