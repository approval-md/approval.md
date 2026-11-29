/**
 * The fold of review-a's verdict on #721 (L67451, RULED L67453), with the sed
 * script reader taken out (RULED L67565: it becomes its own PR; sed answers as
 * main here).
 *
 * M1: `git ls-remote --exec=<prog>` is git's hidden alias of `--upload-pack`
 * for ls-remote (git 2.50.1 ran a marker through `--exec=P`, `--exec P` and
 * the prefix `--exe=P`); it stayed `read.vcs.remote`. The sweep for the rest
 * of its kind found `npm config edit` (it runs the editor, `--editor=<prog>`
 * naming it on the line) and `npm help --viewer=browser` / `--browser=<prog>`
 * under the read row `npm-list`, and `npm config set` / `delete`, which
 * write the configuration npm takes those programs from (`editor`,
 * `script-shell`, `browser`), read as `read.shell` too. Each is opaque now.
 *
 * S2: `-provider-path` alone loads a module (review-a's m08). N5: the reason a
 * line is refused for, pinned where the verdict alone did not tell the
 * branches apart.
 *
 * Pure classifier and the built hook (`hook claude-code`, spawned) under a
 * policy whose default and `read.*` are autonomous, in a gate root under a
 * fixture HOME. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyCommand } from "../src/core/command-class.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-readers-run-program-fold-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
// HOME is a fixture folder and the gate root sits under it: nothing here reads the real one.
const HOME = join(scratch, "home");
mkdirSync(HOME, { recursive: true });
process.env["HOME"] = HOME;
for (const name of ["CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "APPROVAL_HUMAN"]) delete process.env[name];

/** Every segment as `class rule`, joined; a refusal as `refused <code>`. */
function answer(command: string): string {
  const result = classifyCommand(command);
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`).join(" | ") : `refused ${result.code}`;
}

/** The refusal's reason, or the answer when the line is not refused. */
function reason(command: string): string {
  const result = classifyCommand(command);
  return result.ok ? answer(command) : String(result.detail);
}

/** M1 and the sweep: each runs, or writes the configuration of, a program the line can name. */
const RUNS: readonly string[] = [
  "git ls-remote --exec=./x origin",
  "git ls-remote --exec ./x origin",
  "git ls-remote --exe=./x origin",
  "git ls-remote --exec=./x .",
  "git ls-remote -q --exec=./x origin",
  "git ls-remote origin --exec=./x",
  'git ls-remote "--exec=./x" origin',
  "npm config edit --editor=./x",
  "npm config edit --editor ./x",
  "npm --editor=./x config edit",
  "npm config edit",
  "npm config set editor ./x",
  "npm config set script-shell ./x",
  "npm config delete registry",
  "pnpm config set registry https://r.invalid",
  "yarn config set registry https://r.invalid",
  "npm help --viewer=browser install",
  "npm help --browser=./x --viewer=browser install",
  "npm help --viewer browser install",
  // N4 on the cut (plan's m19): --browser alone names the program npm opens.
  "npm help --browser=./x install",
  // S2 (review-a's m08): -provider-path alone loads a module.
  "openssl dgst -provider-path ./d README.md",
];

/** The npm config verb (fold): an option word of unknown arity before the subcommand or the verb may take the next word. */
const NPM_SHIFTED: readonly string[] = [
  "npm config --tag get edit",
  "npm config --registry list edit",
  "npm --registry help config edit",
  "pnpm config --tag get edit",
  "yarn config --tag get edit",
  "bun config --tag get edit",
];

/** Lines whose answer is pinned: the tools without a program word. */
const PINNED: readonly (readonly [string, string])[] = [
  // The tools with no program word.
  ["git ls-remote origin", "read.vcs.remote git-remote-read"],
  ["git ls-remote --exit-code origin", "read.vcs.remote git-remote-read"],
  ["npm config get registry", "read.shell npm-list"],
  ["npm config list", "read.shell npm-list"],
  ["npm config ls", "read.shell npm-list"],
  ["npm help install", "read.shell npm-list"],
  ["npm ls", "read.shell npm-list"],
  ["pnpm config get registry", "read.shell npm-list"],
  // Known flags before the verb, and any option after it (npm 11.19.1: an option after the verb never moved it).
  ["npm config get --global prefix", "read.shell npm-list"],
  ["npm config -g list", "read.shell npm-list"],
  ["npm config --json list", "read.shell npm-list"],
  ["npm -g config get prefix", "read.shell npm-list"],
  ["npm config ls -l", "read.shell npm-list"],
  ["npm config get --tag edit", "read.shell npm-list"],
  // After `--` npm takes no option: `edit` is the key `get` reads (npm 11.19.1 ran no editor).
  ["npm config -- get edit", "read.shell npm-list"],
];

for (const command of RUNS) {
  test(`runs a program, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const command of NPM_SHIFTED) {
  test(`npm: an option before the subcommand or the verb, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const [command, expected] of PINNED) {
  test(`pinned: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}

test("N5: each refusal says which reading refused it", () => {
  assert.match(reason("git ls-remote --exec=./x origin"), /--upload-pack|--exec/u);
  assert.match(reason("npm config edit --editor=./x"), /config edit runs the editor/u);
  assert.match(reason("npm config set editor ./x"), /config set writes the configuration/u);
});

// ---------------------------------------------------------------------------
// The built hook
// ---------------------------------------------------------------------------

function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const childEnv = { ...process.env };
  delete childEnv["APPROVAL_HUMAN"];
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env: childEnv, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function gateRoot(): string {
  const dir = join(HOME, "gate");
  mkdirSync(dir, { recursive: true });
  const policy = [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: autonomous",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    "classes:",
    "  read.*:",
    "    autonomy: autonomous",
    "  files.write.workspace:",
    "    autonomy: autonomous",
    "  policy.core:",
    "    autonomy: human-only",
    "```",
    "",
  ].join("\n");
  writeFileSync(join(dir, "APPROVAL.md"), policy, "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

let calls = 0;

function hookVerdict(dir: string, command: string): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "rrp-fold", tool_use_id: `rrpf-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body);
  assert.equal(run.code, 0, run.stderr);
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

test("the built hook refuses each line that runs a program, and answers the pinned reads as main", () => {
  const dir = gateRoot();
  const wrong: string[] = [];
  for (const command of [...RUNS, ...NPM_SHIFTED]) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-opaque") wrong.push(`${command}: ${verdict}`);
  }
  for (const [command, expected] of PINNED) {
    if (!expected.split(" | ").every((part) => part.startsWith("read."))) continue;
    const verdict = hookVerdict(dir, command);
    if (verdict !== "allow") wrong.push(`${command}: ${verdict}, expected allow`);
  }
  assert.deepEqual(wrong, []);
});
