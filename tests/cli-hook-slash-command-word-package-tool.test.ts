/**
 * A package's tool spelled into node_modules/.bin (the lead's ruling and bar
 * on node_modules/.bin, on top of L67606).
 *
 * Under L67606 every relative slash command word is the script it is, which
 * made `node_modules/.bin/eslint` (allowed on main as eslint) a refusal. The
 * ruling and its bar: a RELATIVE word spelled `[./]<dirs>/node_modules/.bin/
 * <name>`, with no `..`, is a package's tool. A name the workspace-tool row
 * holds (tsc, eslint, vitest, oxlint, tsx and kin) answers as main answers it,
 * line for line. Any other listed name (a reader, a writer, git) answers as
 * `npx <name>` does on main, never as its own list entry alone: the class the
 * bare name gives rides beside the runner's and a refusal from either stands,
 * so the answer is never lighter than `npx <name>` and never lighter than
 * main.
 *
 * The form is read from the spelling alone. The word names what a package
 * runner would run from where the shell stands, workspace code wherever that
 * is, so a `cd` the hook cannot follow, a swap earlier on the line, a missing
 * file or a link out of node_modules gives the same answer the runner form
 * gives on the same line (both security reviews' shapes, below). Behind a
 * variable or a tilde, spelled absolute, or holding a `..`, it is a script.
 * So is a word the shell would still change, or one with a glob or brace
 * character in any part (security review of 9f693619, finding 5). A name whose
 * bare answer is `exec.code` (an interpreter, under custody attested) answers
 * as the script too: the merge cannot carry the program binding, which would
 * name the interpreter on PATH (finding 6).
 *
 * Spawned through the built hook in a gate root under a fixture HOME, and
 * read in process for the classes. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-package-tool-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const HOME = join(scratch, "home");
mkdirSync(HOME, { recursive: true });
// The in-process reads take the fixture HOME too. Under the runner's own HOME
// the gate (a temp folder) can lie outside it, and npx's landing class
// (files.write.guarded) then reads differently from the spawned hook's.
process.env["HOME"] = HOME;

function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of ["APPROVAL_HUMAN", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"]) delete env[name];
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const SCRIPT = '#!/bin/sh\necho ran "$0" "$@"\n';

function file(path: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, SCRIPT);
  chmodSync(path, 0o755);
}

function link(target: string, path: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  symlinkSync(target, path);
}

/** npm's layout: each `.bin` entry a link into its package's own folder. */
function npmTool(root: string, name: string): void {
  file(join(root, "node_modules", name, "bin", `${name}.js`));
  link(`../${name}/bin/${name}.js`, join(root, "node_modules", ".bin", name));
}

/** `exec.code` opened: the policy states custody (APRV-510) and lets the class run. */
const CUSTODY = ["exec:", "  code:", "    custody: attested"];
const EXEC_CODE_AUTONOMOUS = ["  exec.code:", "    autonomy: autonomous"];

function gateRoot(name: string, custody = false): string {
  const dir = join(HOME, name);
  mkdirSync(dir, { recursive: true });
  for (const tool of ["eslint", "tsc", "cat", "rm", "git", "vitest", "env", "node", "python3", "perl", "ruby", "bun", "deno"]) npmTool(dir, tool);
  npmTool(join(dir, "packages", "a"), "tsc");
  file(join(dir, "scripts", "lint"));
  // A .bin entry linked OUT of node_modules, to a workspace script.
  link("../../scripts/lint", join(dir, "node_modules", ".bin", "prettier"));
  for (const name of ["f", "x.js", "x.py", "x.ts"]) writeFileSync(join(dir, name), "x\n");
  const policy = [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: autonomous",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    ...(custody ? CUSTODY : []),
    "classes:",
    "  read.*:",
    "    autonomy: autonomous",
    "  files.write.workspace:",
    "    autonomy: autonomous",
    ...(custody ? EXEC_CODE_AUTONOMOUS : []),
    "  policy.core:",
    "    autonomy: human-only",
    "```",
    "",
  ].join("\n");
  writeFileSync(join(dir, "APPROVAL.md"), policy, "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return realpathSync(dir);
}

let calls = 0;

function hookVerdict(dir: string, command: string): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "pkg", tool_use_id: `pkg-${String(process.pid)}-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body);
  assert.equal(run.code, 0, run.stderr);
  if (run.stdout.trim() === "") return "none";
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

/** The classes in process, or the refusal's code. */
function classes(dir: string, command: string): string[] {
  const result = classifyForHook(command, [], dir).result;
  return result.ok ? [...new Set(result.classes)].sort() : [`refused:${result.code}`];
}

const SCRIPT_REFUSED = "deny hook-unclassified";

/** [tool path line, the same line with the bare name]: a workspace-tool name keeps main's answer. */
const KEEPS_MAINS_ANSWER: readonly (readonly [string, string])[] = [
  ["node_modules/.bin/eslint .", "eslint ."],
  ["./node_modules/.bin/tsc --noEmit", "tsc --noEmit"],
  ["node_modules/.bin/vitest run", "vitest run"],
  ["packages/a/node_modules/.bin/tsc", "tsc"],
  // A missing tool, and an entry linked out of node_modules: the same spelling.
  ["node_modules/.bin/jest", "jest"],
  ["node_modules/.bin/prettier --check .", "prettier --check ."],
  // Security review 2's shapes: a cd the hook does not follow.
  ["cd packages/a && node_modules/.bin/tsc", "cd packages/a && tsc"],
  ["(cd packages/a); node_modules/.bin/tsc", "(cd packages/a); tsc"],
  ["cd /bin & node_modules/.bin/tsc", "cd /bin & tsc"],
  ["CDPATH=/ cd bin && node_modules/.bin/tsc", "CDPATH=/ cd bin && tsc"],
  // Security review 1's shapes: the tool swapped earlier on the same line.
  ["cp scripts/lint node_modules/.bin/tsc && node_modules/.bin/tsc", "cp scripts/lint node_modules/.bin/tsc && tsc"],
  ["ln -sf ../../scripts/lint node_modules/.bin/eslint; node_modules/.bin/eslint .", "ln -sf ../../scripts/lint node_modules/.bin/eslint; eslint ."],
];

/** [tool path line, runner line, bare line]: a reader, writer or vcs name answers as npx <name>. */
const THROUGH_THE_RUNNER: readonly (readonly [string, string, string])[] = [
  ["node_modules/.bin/cat f", "npx cat f", "cat f"],
  ["node_modules/.bin/rm f", "npx rm f", "rm f"],
  ["node_modules/.bin/git status", "npx git status", "git status"],
  ["node_modules/.bin/git push origin main", "npx git push origin main", "git push origin main"],
  ["cd packages/a && node_modules/.bin/cat f", "cd packages/a && npx cat f", "cd packages/a && cat f"],
  ["ln -sf ../../scripts/lint node_modules/.bin/cat && node_modules/.bin/cat f", "ln -sf ../../scripts/lint node_modules/.bin/cat && npx cat f", "ln -sf ../../scripts/lint node_modules/.bin/cat && cat f"],
];

test("a workspace-tool name in node_modules/.bin keeps main's answer, line for line", () => {
  const dir = gateRoot("gate-keep");
  const wrong: string[] = [];
  for (const [line, bare] of KEEPS_MAINS_ANSWER) {
    const verdict = hookVerdict(dir, line);
    const expected = hookVerdict(dir, bare);
    if (verdict !== expected) wrong.push(`${line}: ${verdict}, ${bare}: ${expected}`);
    const got = classes(dir, line).join("+");
    const want = classes(dir, bare).join("+");
    if (got !== want) wrong.push(`${line}: ${got}, ${bare}: ${want}`);
  }
  assert.deepEqual(wrong, []);
});

test("a reader, writer or vcs name in node_modules/.bin answers as npx <name> does, the bare name's class beside", () => {
  const dir = gateRoot("gate");
  const wrong: string[] = [];
  for (const [line, runner, bare] of THROUGH_THE_RUNNER) {
    const verdict = hookVerdict(dir, line);
    const expected = hookVerdict(dir, runner);
    if (verdict !== expected) wrong.push(`${line}: ${verdict}, ${runner}: ${expected}`);
    const got = classes(dir, line);
    for (const cls of [...classes(dir, runner), ...classes(dir, bare)]) {
      if (!got.includes(cls)) wrong.push(`${line}: ${got.join("+")} lacks ${cls}`);
    }
  }
  // The reader's own answer is never the one it takes alone.
  assert.notDeepEqual(classes(dir, "node_modules/.bin/cat f"), classes(dir, "cat f"));
  assert.deepEqual(wrong, []);
});

test("a refusal or a class the bare name gives stands beside the runner's", () => {
  const dir = gateRoot("gate-env");
  // `env cat f` is refused as opaque on main and `npx env cat f` is not: the refusal stands.
  assert.equal(hookVerdict(dir, "npx env cat f"), "allow");
  assert.equal(hookVerdict(dir, "node_modules/.bin/env cat f"), "deny hook-opaque");
  // `env` alone is the environment dump (account.credential): it rides beside npx's class.
  assert.deepEqual(classes(dir, "npx env"), ["files.write.workspace"]);
  assert.deepEqual(classes(dir, "node_modules/.bin/env"), ["account.credential", "files.write.workspace"]);
  assert.ok(classes(dir, "node_modules/.bin/git push origin main").includes("vcs.push.main"));
  // A name no list holds is refused, as on main.
  assert.equal(hookVerdict(dir, "node_modules/.bin/next build"), SCRIPT_REFUSED);
});

test("any other spelling of a node_modules/.bin path is the script it is", () => {
  const dir = gateRoot("gate-script");
  const wrong: string[] = [];
  for (const line of [
    "../node_modules/.bin/tsc",
    "node_modules/../node_modules/.bin/tsc",
    "node_modules/.bin/../.bin/tsc",
    '"$PWD"/node_modules/.bin/tsc',
    "$HOME/gate-script/node_modules/.bin/tsc",
    "~/gate-script/node_modules/.bin/tsc",
    `${dir}/node_modules/.bin/tsc`,
    "node_modules/eslint/bin/eslint.js .",
    "./node_modules/tsc",
  ]) {
    const verdict = hookVerdict(dir, line);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${line}: ${verdict}`);
  }
  assert.deepEqual(wrong, []);
});

test("finding 5: a package-tool spelling the shell would still expand is the script it is", () => {
  const dir = gateRoot("gate-pattern");
  const wrong: string[] = [];
  for (const line of [
    "node_modules/.bin/ts[c]",
    "node_modules/.bi*/tsc",
    "node_modules/.bin/t?c",
    "node_modules/.bin/{tsc,x}",
    "node_m*/.bin/tsc",
    "*/a/node_modules/.bin/tsc",
    "{packages/a,x}/node_modules/.bin/tsc",
    "*/node_modules/.bin/cat f",
    "node_modules/.bin/ca? f",
    "{packages/a,x}/node_modules/.bin/cat f",
    // Quoted, the pattern is literal, and still never this form.
    "'node_modules/.bin/ts[c]'",
    "'*/a/node_modules/.bin/tsc'",
    // zsh's EXTENDED_GLOB pattern characters.
    "a^b/node_modules/.bin/tsc",
    "a#/node_modules/.bin/tsc",
  ]) {
    const verdict = hookVerdict(dir, line);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${line}: ${verdict}`);
  }
  assert.deepEqual(wrong, []);
  // The plain spellings keep their answers.
  assert.equal(hookVerdict(dir, "node_modules/.bin/tsc"), hookVerdict(dir, "tsc"));
  assert.equal(hookVerdict(dir, "packages/a/node_modules/.bin/tsc"), hookVerdict(dir, "tsc"));
  assert.deepEqual(classes(dir, "node_modules/.bin/tsc"), classes(dir, "tsc"));
  // An absolute pattern is never looked up; `/bin/[` alone is no pattern.
  assert.equal(hookVerdict(dir, "/bin/c[a]t f"), SCRIPT_REFUSED);
  assert.equal(hookVerdict(dir, "/bin/[ -f x ]"), hookVerdict(dir, "[ -f x ]"));
});

/** [tool path line, bare line, runner line]: an interpreter whose bare answer is exec.code. */
const INTERPRETERS: readonly (readonly [string, string, string])[] = [
  ["node_modules/.bin/node -e 1", "node -e 1", "npx node -e 1"],
  ["node_modules/.bin/python3 -c 1", "python3 -c 1", "npx python3 -c 1"],
  ["node_modules/.bin/python3 x.py", "python3 x.py", "npx python3 x.py"],
  ["node_modules/.bin/perl -e 1", "perl -e 1", "npx perl -e 1"],
  ["node_modules/.bin/ruby -e 1", "ruby -e 1", "npx ruby -e 1"],
  ["node_modules/.bin/bun -e 1", "bun -e 1", "npx bun -e 1"],
  ["node_modules/.bin/bun x.ts", "bun x.ts", "npx bun x.ts"],
  ["node_modules/.bin/deno eval 1", "deno eval 1", "npx deno eval 1"],
];

test("finding 6: an interpreter whose bare answer binds a program is refused, never a merge without the binding", () => {
  for (const custody of [true, false]) {
    const dir = gateRoot(custody ? "gate-custody" : "gate-silent", custody);
    const wrong: string[] = [];
    for (const [line, bare, runner] of INTERPRETERS) {
      const verdict = hookVerdict(dir, line);
      if (!verdict.startsWith("deny ")) wrong.push(`${line}: ${verdict}`);
      // The bare and runner forms show what a merge would have answered.
      if (custody && hookVerdict(dir, bare) !== "allow") wrong.push(`${bare}: not allowed under custody`);
      // A runner handed `-c` before `--` is refused outright: the option runs a
      // shell string in npm's own reading, so it never reaches the merge.
      if (/ -c /u.test(runner)) {
        if (!hookVerdict(dir, runner).startsWith("deny ")) wrong.push(`${runner}: not refused`);
      } else if (hookVerdict(dir, runner) !== "allow") wrong.push(`${runner}: not allowed`);
    }
    assert.deepEqual(wrong, [], custody ? "custody attested" : "silent policy");
  }
  // A file run whose bare answer binds nothing still answers through the runner.
  const dir = gateRoot("gate-node-file", true);
  assert.equal(hookVerdict(dir, "node_modules/.bin/node x.js"), hookVerdict(dir, "npx node x.js"));
});
