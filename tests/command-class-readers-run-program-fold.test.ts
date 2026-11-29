/**
 * The fold of review-a's verdict on #721 (L67451, RULED L67453).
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
 * S1, as ruled: a sed script holding a shell expansion is refused only where
 * the expansion could change what the script runs. A value the line cannot
 * read may hold the delimiter, a `;` or a newline, so it can end a regex or a
 * replacement and add `e`, `w` or `r` (`B='x/e;#'; sed "s/a/$B/" f` runs the
 * pattern space): refused wherever it sits, in the s command too, where the
 * PR read it as text. An expansion the shell can only fill with digits (`$#`,
 * `$?`, `$$`, `$!`, `${#name}`) is read as a number. A `$` the shell leaves
 * as it is (single-quoted, escaped, or before a character that starts no
 * expansion: `/foo$/`) is sed's own.
 *
 * S2: the three lines review-a's survivors asked for. N5: the reason a line
 * is refused for, pinned where the verdict alone did not tell the branches
 * apart.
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
import { cpuSeconds, runner } from "./cost-runner.js";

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
  // S2 (review-a's m10 and m08): `--` does not end sed's script reading, and -provider-path alone loads a module.
  "sed -- '1e ./x' README.md",
  "openssl dgst -provider-path ./d README.md",
];

/** S1: a value the line cannot read, in a sed script: it may end a regex or a text and add e, w or r. */
const EXPANDED: readonly string[] = [
  'sed -n "${A},${B}p" README.md',
  'sed -n "${n}p" README.md',
  'A=3; sed -n "${A}p" README.md',
  'sed -n "48097,${N}p" README.md',
  'sed -n "$(grep -n x README.md | cut -d: -f1),+30p" README.md',
  'sed "s/a/$B/" README.md',
  'sed "s/$A/b/" README.md',
  'sed "s/a/${B}/g" README.md',
  'sed -n "/$A/p" README.md',
  'sed "a $T" README.md',
  'sed "w $F" README.md',
  'sed -e "s/x/y/" -e "$S" README.md',
  'sed -n "$1p" README.md',
  'sed -n "$@p" README.md',
  // Digits spliced where the delimiter is a digit: the value's digits can end the regex (planted fault f06).
  'sed "s1$#1x1" README.md',
  'sed "s1${#A}1x1" README.md',
];

/** Lines whose answer is pinned: S1's numbers read again, `$` that is sed's own, the tools without a program word. */
const PINNED: readonly (readonly [string, string])[] = [
  // An expansion the shell fills with digits only is read as a number.
  ['sed -n "$#p" README.md', "read.shell sed-read"],
  ['sed -n "$?p" README.md', "read.shell sed-read"],
  ['sed -n "1,$$p" README.md', "read.shell sed-read"],
  ['sed -n "${#x}p" README.md', "read.shell sed-read"],
  ['sed "s/a/b/$#" README.md', "read.shell sed-read"],
  // A `$` the shell leaves as it is.
  ["sed -n '$p' README.md", "read.shell sed-read"],
  ['sed -n "1,\\$p" README.md', "read.shell sed-read"],
  ['sed -n "/foo$/p" README.md', "read.shell sed-read"],
  ['sed "s/x$/y/" README.md', "read.shell sed-read"],
  ["sed 's/$foo/x/' README.md", "read.shell sed-read"],
  ["sed \"s/a\\\\$/b/\" README.md", "read.shell sed-read"],
  // An expansion outside the script (a file operand) is not the script.
  ['sed -n 1p "$f"', "read.shell sed-read"],
  ['sed "s/a/b/" "$F"', "read.shell sed-read"],
  // S2 (review-a's m13): an escaped delimiter keeps the e after it in the regex.
  ["sed 's/a\\/e/x/' README.md", "read.shell sed-read"],
  // The tools with no program word.
  ["git ls-remote origin", "read.vcs.remote git-remote-read"],
  ["git ls-remote --exit-code origin", "read.vcs.remote git-remote-read"],
  ["npm config get registry", "read.shell npm-list"],
  ["npm config list", "read.shell npm-list"],
  ["npm config ls", "read.shell npm-list"],
  ["npm help install", "read.shell npm-list"],
  ["npm ls", "read.shell npm-list"],
  ["pnpm config get registry", "read.shell npm-list"],
];

for (const command of RUNS) {
  test(`runs a program, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const command of EXPANDED) {
  test(`a sed script holding a value the line cannot read, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const [command, expected] of PINNED) {
  test(`pinned: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}

test("N5 and S1: each refusal says which reading refused it", () => {
  assert.match(reason("sed 's/a/b/e' README.md"), /the e flag of sed's s/u);
  assert.match(reason("sed '1e ./x' README.md"), /sed's e command runs a command/u);
  assert.match(reason("sed 'k' README.md"), /cannot read to its end/u);
  assert.match(reason('sed "s/a/$B/" README.md'), /shell expansion/u);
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

test("the built hook refuses each line that runs a program, and allows S1's numbers and sed's own $", () => {
  const dir = gateRoot();
  const wrong: string[] = [];
  for (const command of [...RUNS, ...EXPANDED]) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-opaque") wrong.push(`${command}: ${verdict}`);
  }
  for (const [command, expected] of PINNED) {
    if (!expected.startsWith("read.")) continue;
    const verdict = hookVerdict(dir, command);
    if (verdict !== "allow") wrong.push(`${command}: ${verdict}, expected allow`);
  }
  assert.deepEqual(wrong, []);
});

// ---------------------------------------------------------------------------
// Cost: the expansion reading is one pass, held by its ratio to an eighth
// ---------------------------------------------------------------------------

/** Linear is 8 times at eight times the words; a square gives 64. */
const RATIO_BOUND = 20;

/** The least of five readings of each line, its eighth-size control read first each round. */
function heldByRatio(label: string, build: (count: number) => string, count: number): string {
  const line = build(count);
  const control = build(Math.floor(count / 8));
  answer(control);
  let result = answer(line);
  let lineLeast = Number.POSITIVE_INFINITY;
  let controlLeast = Number.POSITIVE_INFINITY;
  for (let round = 0; round < 5; round += 1) {
    controlLeast = Math.min(controlLeast, cpuSeconds(() => void answer(control)));
    lineLeast = Math.min(
      lineLeast,
      cpuSeconds(() => {
        result = answer(line);
      }),
    );
  }
  const ratio = lineLeast / Math.max(controlLeast, 1e-6);
  console.log(`# cost-line: RRPF ${label}: ${lineLeast.toFixed(3)} CPU s (least of 5); an eighth ${controlLeast.toFixed(4)}, ratio ${ratio.toFixed(2)} of ${String(RATIO_BOUND)}; ${runner().line}`);
  assert.ok(ratio < RATIO_BOUND, `${label}: ratio ${ratio.toFixed(2)} to an eighth of the words, bound ${String(RATIO_BOUND)}; ${runner().line}`);
  return result;
}

test("cost: a sed script of many digit expansions and many sed-own $ reads linearly", () => {
  // (Thousands of `$#` in one word also take the credential reading's class for a word it cannot read: not this reading's.)
  assert.ok(heldByRatio("sed, 16,000 $# addresses", (count) => `sed -n "${"$#p;".repeat(count)}" README.md`, 16_000).endsWith("read.shell sed-read"));
  assert.equal(heldByRatio("sed, 16,000 regex anchors $/", (count) => `sed -n "${"/a$/p;".repeat(count)}" README.md`, 16_000), "read.shell sed-read");
  assert.equal(heldByRatio("sed, 16,000 values the line cannot read", (count) => `sed -n "${"/a/p;".repeat(count)}$B" README.md`, 16_000), "refused opaque");
});
