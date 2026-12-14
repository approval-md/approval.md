/**
 * The gate's own CLI spelled another way gets the same human-only refinement
 * as `approval <verb>`, and that refinement only ever makes an answer stricter.
 *
 * The bare `approval` and the bare `node cli.js` were held to the registry's
 * `human_only` marker; the same words reached through a package runner
 * (`npx approval-md`, `npm exec approval`, `pnpm exec`, `yarn exec`), behind a
 * node option that takes a value (`node --title x cli.js`), or through an
 * entry point in another directory (`node node_modules/approval-md/cli.js`)
 * were a workspace write. Each of those now classes `policy.core` for a
 * human-only verb, in the classifier and through the hook; nothing else they
 * spell changes class, and none of them becomes pass-through.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";
import { VERB_REGISTRY } from "../src/cli/verb-registry.js";
import { classifyCommand, GATE_SELF_CLASS } from "../src/core/command-class.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The spellings that reach the gate's CLI without being the trusted bare forms. */
const SPELLINGS: readonly string[] = [
  "npx approval-md",
  "npx approval",
  "npx -y approval-md",
  "npx --yes approval-md@0.4.10",
  "npx approval-md@latest",
  "npx -p approval-md approval",
  "npx --package=approval-md approval",
  "npm exec approval",
  "npm exec approval-md",
  "npm exec --yes approval-md",
  "npm exec -- approval",
  "npm exec --package=approval-md -- approval",
  "pnpm exec approval",
  "yarn exec approval",
  "node --title x cli.js",
  "node --stack-size 100 cli.js",
  "node -r ./x.js cli.js",
  "node --import x cli.js",
  "node --title x dist/src/cli/main.js",
  "node --enable-source-maps /x/dist/src/cli/main.js",
  "node node_modules/approval-md/cli.js",
  "node node_modules/approval-md/dist/src/cli/main.js",
  "node /abs/path/to/cli.js",
  "node ../approval.md/cli.js",
  "node CLI.JS",
  "node cli",
  "node dist/src/cli/main",
  "node node_modules/.bin/approval",
  "node /usr/local/bin/Approval",
  "npx npm:approval-md",
  "npx gate@npm:approval-md@0.4.10",
  "npx file:../approval.md",
  "npx ../approval.md",
  "npx github:approval-md/approval.md",
  "npx --prefix approval",
  "yarn exec -F approval",
  "npm run approval",
  "npm run-script approval",
  "yarn run approval",
  "pnpm run approval",
  "bun run approval",
];

const HUMAN_ONLY = VERB_REGISTRY.filter((spec) => spec.human_only).map((spec) =>
  spec.subcommand === undefined ? spec.name : `${spec.name} ${spec.subcommand}`,
);

/** The classes both readers give, or the refusal code. */
function answers(command: string): { classifier: string[] | string; hook: string[] | string } {
  const pure = classifyCommand(command);
  const hooked = classifyForHook(command, [], REPO_ROOT).result;
  return {
    classifier: pure.ok ? pure.classes : pure.code,
    hook: hooked.ok ? hooked.classes : hooked.code,
  };
}

test("the spellings list is not empty and the registry marks verbs human_only", () => {
  assert.ok(HUMAN_ONLY.length > 0);
  assert.ok(SPELLINGS.length > 0);
});

test("a human-only verb through any spelling of the gate's CLI classes policy.core, in the classifier and through the hook", () => {
  for (const verb of HUMAN_ONLY) {
    for (const spelling of SPELLINGS) {
      for (const command of [`${spelling} ${verb} t1:a --as human:x`, `${spelling} -- ${verb} t1:a --as human:x`]) {
        const got = answers(command);
        for (const [reader, classes] of Object.entries(got)) {
          assert.ok(Array.isArray(classes), `${reader}: ${command}: ${JSON.stringify(classes)}`);
          assert.ok(classes.includes("policy.core"), `${reader}: ${command}: ${JSON.stringify(classes)}`);
          assert.ok(!classes.includes("files.write.workspace"), `${reader}: ${command}: ${JSON.stringify(classes)}`);
          assert.ok(!classes.includes("read.shell"), `${reader}: ${command}: ${JSON.stringify(classes)}`);
          assert.ok(!classes.includes(GATE_SELF_CLASS), `${reader}: ${command}: ${JSON.stringify(classes)}`);
        }
      }
    }
  }
});

test("the triage's own cases class policy.core", () => {
  for (const command of [
    "npx approval-md grant t1:a --as human:operator",
    "node node_modules/approval-md/cli.js grant t1:a --as human:operator",
    "node --title x cli.js grant t1:a --as human:operator",
    "node --title x cli.js policy attest --as human:x",
    "pnpm exec approval grant t1:a --as human:operator",
    "npm exec approval -- grant t1:a --as human:operator",
    "npx approval log unlock",
    "npm exec approval -- log unlock",
  ]) {
    assert.deepEqual(answers(command), { classifier: ["policy.core"], hook: ["policy.core"] }, command);
  }
});

test("a word the shell may still expand in the script or package place is read as possibly the gate's CLI", () => {
  for (const command of [
    'node "$X" grant t1:a --as human:x',
    'npx "$P" grant t1:a --as human:x',
    "node --title x cli.js $V t1:a",
  ]) {
    const got = classifyCommand(command);
    assert.ok(!got.ok || got.classes.includes("policy.core"), `${command}: ${JSON.stringify(got)}`);
  }
});

test("a package runner handed a shell string is refused, since the classifier does not read it", () => {
  for (const command of [
    'npx -c "approval grant t1:a --as human:x"',
    'npx --call "approval grant t1:a"',
    'npm exec -c "approval grant t1:a"',
    'pnpm exec --shell-mode "approval grant t1:a"',
    'bun exec "approval grant t1:a"',
    'yarn exec "approval grant t1:a"',
    'npx left-pad -c "approval grant t1:a --as human:x"',
    'npx approval-md --cal "approval grant t1:a"',
    'npx -yc "approval grant t1:a"',
    'npm --call="approval grant t1:a" exec',
    'npm -c "approval grant t1:a" exec',
    'pnpm --shell exec "approval grant t1:a"',
    'npx -p "approval-md approval" grant t1:a',
  ]) {
    const got = classifyCommand(command);
    assert.equal(got.ok, false, `${command}: ${JSON.stringify(got)}`);
  }
});

test("a named ceremony through any spelling of the gate's CLI takes the class the bare `approval` gives it", () => {
  for (const spelling of SPELLINGS) {
    for (const [words, expected] of [
      ["log sync", "log.sync"],
      ["log advance", "log.advance"],
      ["gate open", "policy.core"],
      ["log checkpoint", "policy.core"],
    ] as const) {
      const command = `${spelling} ${words}`;
      // Another reading may add a class of its own (a word that names a
      // protected or guarded path); none drops the ceremony's, and none answers
      // workspace or pass-through.
      for (const [reader, classes] of Object.entries(answers(command))) {
        assert.ok(Array.isArray(classes) && classes.includes(expected), `${reader}: ${command}: ${JSON.stringify(classes)}`);
        assert.ok(!classes.includes("files.write.workspace") && !classes.includes(GATE_SELF_CLASS), `${reader}: ${command}`);
      }
    }
  }
});

test("a lighter ceremony at one reading never hides a human-only verb at another", () => {
  for (const command of [
    "npx approval-md log sync approval grant t1:a --as human:x",
    "npx --package approval-md log sync approval grant t1:a",
    "npm exec approval-md log advance -- approval grant t1:a",
  ]) {
    assert.deepEqual(answers(command), { classifier: ["policy.core"], hook: ["policy.core"] }, command);
  }
});

test("the gate's agent verbs through a runner keep the workspace class and never become pass-through", () => {
  for (const command of [
    "npx approval-md status",
    "npx -y approval-md@0.1.0 --version",
    "npx -p approval-md approval status",
    "npm exec approval -- queue --json",
    "node --title x cli.js status",
    "node node_modules/approval-md/cli.js status",
  ]) {
    assert.deepEqual(answers(command), { classifier: ["files.write.workspace"], hook: ["files.write.workspace"] }, command);
  }
});

test("other programs' runners and entry points keep the class they had", () => {
  for (const command of [
    "npx playwright test",
    "node node_modules/@playwright/test/cli.js test",
    "node build.js cli.js grant",
    "npm exec -- eslint src",
    "pnpm exec tsc --noEmit",
    "npm run build",
    "npm run test -- -c x",
    "npx left-pad grant",
    "npx @playwright/test init",
    "yarn run lint",
  ]) {
    assert.deepEqual(answers(command), { classifier: ["files.write.workspace"], hook: ["files.write.workspace"] }, command);
  }
});
