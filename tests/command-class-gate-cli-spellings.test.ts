/**
 * The gate's own CLI spelled another way gets the same human-only refinement
 * as `approval <verb>`, and that refinement only ever makes an answer stricter.
 *
 * The bare `approval` and the bare `node cli.js` were held to the registry's
 * `human_only` marker; the same words reached through a package runner
 * (`npx approval-md`, `npm exec approval`, `pnpm exec`, `yarn exec`), behind a
 * node option that takes a value (`node --title x cli.js`), or through an
 * entry point in another directory (`node node_modules/approval-md/cli.js`)
 * were a workspace write. Each of those now carries `policy.core` for a
 * human-only verb, in the classifier and through the hook, BESIDE the class
 * the segment already had: a gate reading only ever adds a class (or, for a
 * runner's own shell string, refuses), and never replaces the answer the row,
 * the harness or skill-script readings and the protected-path scans gave.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";

import { classifyForHook } from "../src/cli/hook.js";
import { loadPolicyText } from "../src/core/policy-load.js";
import { VERB_REGISTRY } from "../src/cli/verb-registry.js";
import { classifyCommand, GATE_SELF_CLASS, type ProtectedPathEntry } from "../src/core/command-class.js";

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

/** Both readers answered, and each answer carries `wanted` and is never pass-through. */
function assertCarries(command: string, wanted: string): void {
  for (const [reader, classes] of Object.entries(answers(command))) {
    assert.ok(Array.isArray(classes), `${reader}: ${command}: ${JSON.stringify(classes)}`);
    assert.ok(classes.includes(wanted), `${reader}: ${command}: ${JSON.stringify(classes)}`);
    assert.ok(!classes.includes(GATE_SELF_CLASS), `${reader}: ${command}: ${JSON.stringify(classes)}`);
  }
}

test("a human-only verb through any spelling of the gate's CLI carries policy.core, in the classifier and through the hook", () => {
  for (const verb of HUMAN_ONLY) {
    for (const spelling of SPELLINGS) {
      assertCarries(`${spelling} ${verb} t1:a --as human:x`, "policy.core");
      assertCarries(`${spelling} -- ${verb} t1:a --as human:x`, "policy.core");
    }
  }
});

test("the triage's own cases carry policy.core", () => {
  for (const command of [
    "approval link zzz.bot --as human:operator",
    "npx approval-md grant t1:a --as human:operator",
    "node node_modules/approval-md/cli.js grant t1:a --as human:operator",
    "node --title x cli.js grant t1:a --as human:operator",
    "node --title x cli.js policy attest --as human:x",
    "pnpm exec approval grant t1:a --as human:operator",
    "npm exec approval -- grant t1:a --as human:operator",
    "npx approval log unlock",
    "npm exec approval -- log unlock",
  ]) {
    assertCarries(command, "policy.core");
  }
});

test("the gate's own name is read wherever it sits on a runner's line, behind a wrapper or a word the shell may change", () => {
  for (const command of [
    "npx $X approval grant t1:a",
    "npx env approval grant t1:a --as human:x",
    "npm exec -- cross-env approval grant t1:a --as human:x",
    "node $X cli.js grant t1:a",
  ]) {
    const got = classifyCommand(command);
    assert.ok(got.ok && got.classes.includes("policy.core"), `${command}: ${JSON.stringify(got)}`);
    const hooked = classifyForHook(command, [], REPO_ROOT).result;
    assert.ok(!hooked.ok || hooked.classes.includes("policy.core"), `${command}: ${JSON.stringify(hooked)}`);
  }
  // A path is read only where the runner reads its package: these keep r1b's class.
  for (const command of ["npx tsx src/server.ts serve", "npx prettier -c ."]) {
    const got = classifyCommand(command);
    assert.deepEqual(got.ok ? got.classes : got.code, ["files.write.workspace"], command);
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

test("a shell string the runner itself would run is refused, since the classifier does not read it", () => {
  for (const command of [
    'npx -c "approval grant t1:a --as human:x"',
    'npx --call "approval grant t1:a"',
    'npx -yc "approval grant t1:a"',
    'npm exec -c "approval grant t1:a"',
    'npm exec approval-md -c "approval grant t1:a"',
    'npm --call="approval grant t1:a" exec',
    'npm -c "approval grant t1:a" exec',
    "npm run build -c",
    'pnpm exec --shell-mode "approval grant t1:a"',
    'pnpm --shell exec "approval grant t1:a"',
    'bun exec "approval grant t1:a"',
    'yarn exec "approval grant t1:a"',
    'npx -p "approval-md approval" grant t1:a',
  ]) {
    const got = classifyCommand(command);
    assert.equal(got.ok, false, `${command}: ${JSON.stringify(got)}`);
  }
});

test("a named ceremony through any spelling of the gate's CLI carries the class the bare `approval` gives it", () => {
  for (const spelling of SPELLINGS) {
    for (const [words, expected] of [
      ["log sync", "log.sync"],
      ["log advance", "log.advance"],
      ["gate open", "policy.core"],
      ["log checkpoint", "policy.core"],
    ] as const) {
      assertCarries(`${spelling} ${words}`, expected);
    }
  }
});

/**
 * The commands an independent read found answered LOOSER by an earlier cut of
 * this change, which replaced the row's answer with the gate reading's. Each
 * answer must keep every class r1b gave (pinned here from an r1b build) and
 * may only add to it.
 */
const NEVER_LOOSER: readonly (readonly [string, readonly string[]])[] = [
  ["npx tsc --outFile=APPROVAL.md ./x log sync", ["files.write.workspace", "policy.core"]],
  ["npx tsc --outFile=.approval/log/events.jsonl ./x log sync", ["files.write.workspace", "log.mutate"]],
  ["node tools/cli.js --out=APPROVAL.md log sync", ["files.write.workspace", "policy.core"]],
  ["npm exec approval log advance --x=APPROVAL.md", ["files.write.workspace", "policy.core"]],
  ["npm run build --out=APPROVAL.md ./a log sync", ["files.write.workspace", "policy.core"]],
  ["npx @openai/codex approval log sync", ["harness.launch.codex"]],
  ["npx muse approval log sync", ["harness.launch.muse"]],
  ['npx @anthropic-ai/claude-code -p "fix src/a.ts" log sync', ["harness.launch.claude"]],
  ["node skills/x/scripts/cli.js log sync", ["exec.local"]],
  ["node tools/cli.js --x=.approval/env log sync", ["account.credential", "policy.core"]],
  ["npx approval grant --out=.approval/log/events.jsonl", ["files.write.workspace", "log.mutate"]],
];

test("a gate reading only adds a class: every class the row gave before stays", () => {
  for (const [command, before] of NEVER_LOOSER) {
    for (const [reader, classes] of Object.entries(answers(command))) {
      assert.ok(Array.isArray(classes), `${reader}: ${command}: ${JSON.stringify(classes)}`);
      for (const kept of before) {
        assert.ok(classes.includes(kept), `${reader}: ${command} dropped ${kept}: ${JSON.stringify(classes)}`);
      }
    }
  }
  // And the ceremony rides beside: a skill script naming `log sync` is both.
  assert.deepEqual(answers("node skills/x/scripts/cli.js log sync").classifier, ["exec.local", "log.sync"]);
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

test("other programs' runners, their own -c, and their own words keep the class they had", () => {
  for (const command of [
    "npx playwright test",
    "node node_modules/@playwright/test/cli.js test",
    "npm exec -- eslint src",
    "pnpm exec tsc --noEmit",
    "npm run build",
    "npm run test -- -c x",
    "npx left-pad grant",
    "npx @playwright/test init",
    "yarn run lint",
    "npx prettier -c .",
    "npx eslint -c .eslintrc.cjs src",
    "pnpm exec prettier -c .",
    "yarn run eslint -c .eslintrc.js .",
    "npx tsx src/server.ts serve",
    "npx ts-node ./scripts/db.ts init",
    "npx python3 -c 1",
    'npx left-pad -c "approval grant t1:a"',
  ]) {
    const got = classifyCommand(command);
    assert.deepEqual(got.ok ? got.classes : got.code, ["files.write.workspace"], command);
    const hooked = classifyForHook(command, [], REPO_ROOT).result;
    assert.ok(hooked.ok && !hooked.classes.includes("policy.core"), `${command}: ${JSON.stringify(hooked)}`);
  }
});

test("a line with more places than the cap is refused, and a long line is read in bounded time", () => {
  const started = process.hrtime.bigint();
  for (const command of [
    `node ${"-a x/cli ".repeat(2000)}grant`,
    `npx ${"-a ./a ".repeat(2000)}grant`,
    `npm exec ${"-w approval ".repeat(2000)}grant`,
  ]) {
    const got = classifyCommand(command);
    assert.equal(got.ok, false, command.slice(0, 40));
  }
  for (const command of [`npx ${"./a ".repeat(4000)}`, `node ${"x/cli.js ".repeat(4000)}`]) {
    classifyCommand(command);
  }
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  assert.ok(seconds < 10, `five 4,000-word lines took ${seconds.toFixed(2)} s`);
});

test("a package.json script name is never read as a path to the gate; the gate's own name still is", () => {
  for (const command of [
    'npm run test:unit -- "$FILE"',
    "npm run db:migrate -- up",
    'yarn run test:e2e -- --grep "$P"',
  ]) {
    const got = classifyCommand(command);
    assert.deepEqual(got.ok ? got.classes : got.code, ["files.write.workspace"], command);
  }
  assertCarries("npm run build -- approval grant t1:a", "policy.core");
});

test("the gate's own read-only classify check stays pass-through", () => {
  for (const reader of Object.values(answers("node cli.js hook classify -- node cli.js grant 12"))) {
    assert.deepEqual(reader, [GATE_SELF_CLASS]);
  }
});

test("a bare runner naming the gate, or another program's cli.js, reads without error as on r1b", () => {
  for (const command of ["npx approval", "npm exec -- approval", "node bin/cli.js"]) {
    assert.deepEqual(answers(command), { classifier: ["files.write.workspace"], hook: ["files.write.workspace"] }, command);
  }
});

/** This repository's own protected paths, as the hook loads them. */
function repoProtectedPaths(): ProtectedPathEntry[] {
  const path = `${REPO_ROOT}APPROVAL.md`;
  const load = loadPolicyText(path, readFileSync(path, "utf8"));
  assert.ok(load.ok, "this repository's APPROVAL.md loads");
  return load.ok ? [...(load.policy.protected_paths ?? [])] : [];
}

/**
 * A protected redirect, or a credential word, behind a command the runner
 * refuses: the refusal stands, so the protected classes the command's words
 * earn are never dropped. Each pinned with the classes r1b gave; the answer is
 * a refusal or carries every one of them.
 */
const REFUSAL_BEHIND_PROTECTED: readonly (readonly [string, readonly string[]])[] = [
  [`npx -y tsx -e "require('fs').writeFileSync(process.argv.at(-1),'x')" APPROVAL.md > design/x.md`, ["policy.core", "policy.edit.design"]],
  ["bun exec x APPROVAL.md > design/notes.md", ["policy.core", "policy.edit.design"]],
  ["bun exec x APPROVAL.md > CLAUDE.md", ["policy.core", "policy.edit"]],
  ["npx -y prettier -c . --write .approval/log/events.jsonl > SPEC.md", ["log.mutate", "policy.edit.spec"]],
  ["bun exec approval instructions --x=.approval/env", ["account.credential", "policy.core"]],
];

test("a refusal behind a protected redirect or a credential word stands, and drops no protected class", () => {
  const protectedPaths = repoProtectedPaths();
  for (const [command, before] of REFUSAL_BEHIND_PROTECTED) {
    const pure = classifyCommand(command, protectedPaths);
    const hooked = classifyForHook(command, protectedPaths, REPO_ROOT).result;
    for (const [reader, got] of [["classifier", pure], ["hook", hooked]] as const) {
      if (!got.ok) continue;
      for (const kept of before) assert.ok(got.classes.includes(kept), `${reader}: ${command} dropped ${kept}: ${JSON.stringify(got.classes)}`);
    }
  }
  // The refusing forms are refused outright.
  assert.equal(classifyCommand("bun exec x APPROVAL.md > CLAUDE.md", protectedPaths).ok, false);
  assert.equal(classifyCommand("npx -y prettier -c . --write .approval/log/events.jsonl > SPEC.md", protectedPaths).ok, false);
  // A program no rule names keeps the redirect's answer, as before.
  const unknown = classifyCommand("frobnicate APPROVAL.md > design/x.md", protectedPaths);
  assert.deepEqual(unknown.ok ? unknown.classes : unknown.code, ["policy.edit.design"]);
});
