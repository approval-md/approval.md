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
 * S1, as ruled after the measurement: each shell expansion in a sed script is
 * read as a placeholder that is neither a delimiter, `;`, `}`, a newline nor a
 * command letter (a number in an address, text elsewhere). A script that so
 * reads to its end with no e command and no s///e flag answers exactly as
 * main does; one with them is refused, as a literal one is; one the reading
 * cannot finish (the expansion is the script, stands where a command must
 * start, or could be a digit delimiter) is refused, and that is the residue.
 * What a hostile VALUE could do is not modelled here, as for every other
 * reader (review-a's N6). A `$` the shell leaves as it is (single-quoted,
 * escaped, or before a character that starts no expansion: `/foo$/`) is
 * sed's own.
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

import { classifyCommand, commandSegmentShapes } from "../src/core/command-class.js";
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

/**
 * S1 as ruled (coordinator, after the lead's words): each expansion in a sed script is read as a placeholder that is
 * neither a delimiter, `;`, `}`, a newline nor a command letter; a script that so reads to its end with no e command
 * and no s///e flag answers exactly as main does. Each line here, with main's (defb3f70) pure answer.
 */
const AS_MAIN: readonly (readonly [string, string])[] = [
  // The forms 7261cee1 refused by accident (review-a's S1 shapes).
  ['sed -n "${A},${B}p" README.md', "read.shell sed-read"],
  ['sed -n "${n}p" README.md', "read.shell sed-read"],
  ['A=3; sed -n "${A}p" README.md', "read.shell assignment | read.shell sed-read"],
  ['sed -n "48097,${N}p" README.md', "read.shell sed-read"],
  ['sed -n "$(grep -n x README.md | cut -d: -f1),+30p" README.md', "read.shell sed-read"],
  ['sed -n "$1p" README.md', "read.shell sed-read"],
  ['sed -n "$@p" README.md', "read.shell sed-read"],
  ['sed -n "${A}~2p" README.md', "read.shell sed-read"],
  ['sed "${LINE}d" README.md', "read.shell sed-read"],
  ['sed -n "${A:-3}p" README.md', "read.shell sed-read"],
  // A default of digits is a placeholder.
  ['sed -n "${N:-10}p" README.md', "read.shell sed-read"],
  ['sed -n "p;${A}p" README.md', "read.shell sed-read"],
  ['sed "s/a/b/;${N}q" README.md', "read.shell sed-read"],
  // `{1}`: an address on `}`, which GNU sed refuses to compile, so it runs nothing; main reads it.
  ['sed "{$A}" README.md', "read.shell sed-read"],
  // A value the line assigns or spells, read as the shell hands it: no e, so main's answer (fold item B).
  ['V=1.2.3; sed -i "s/version = .*/version = $V/" README.md', "read.shell assignment | files.write.workspace sed-in-place"],
  ['OLD=foo NEW=bar; sed "s/$OLD/$NEW/" README.md', "read.shell assignment | read.shell sed-read"],
  // A computed value keeps the placeholder: what it could hold is not modelled.
  ['V=$(git describe); sed "s/x/$V/" README.md', "read.shell assignment | read.shell sed-read"],
  ['A=$B; sed -n "${A}p" README.md', "read.shell assignment | read.shell sed-read"],
  // Other braced forms with no name the line assigns, and no word but digits: a placeholder, as main.
  ['sed -n "${V:-3}p" README.md', "read.shell sed-read"],
  ['sed "s/x/${V%.*}/" README.md', "read.shell sed-read"],
  // Operator forms on a name the line does not assign stay read.
  ['sed -n "${#A}p" README.md', "read.shell sed-read"],
  ['sed "s/x/${A%.*}/" README.md', "read.shell sed-read"],
  // The positions 7261cee1 read and 88bd908b refused.
  ['sed "s/a/$B/" README.md', "read.shell sed-read"],
  ['sed "s/$A/b/" README.md', "read.shell sed-read"],
  ['sed "s/a/${B}/g" README.md', "read.shell sed-read"],
  ['sed "s/$OLD/$NEW/" README.md', "read.shell sed-read"],
  ['sed "s/x/$(date)/" README.md', "read.shell sed-read"],
  ['sed "s-a-$B-" README.md', "read.shell sed-read"],
  ['sed -n "/$A/p" README.md', "read.shell sed-read"],
  ['sed "a $T" README.md', "read.shell sed-read"],
  ['sed "1i $HEADER" README.md', "read.shell sed-read"],
  ['sed "b $L" README.md', "read.shell sed-read"],
  ['sed "y/$A/xyz/" README.md', "read.shell sed-read"],
  // w and r with an expansion take main's own reading of the target (the hook adds its write pass, as on main).
  ['sed "w $F" README.md', "read.shell sed-read"],
  ['sed "r $F" README.md', "read.shell sed-read"],
  ['D=.git; sed -n "w $D/config" README.md', "read.shell assignment | vcs.history.rewrite git-dir-write"],
  // A literal guarded w target beside an expansion keeps its class (M2 not made worse).
  ['sed -n "s/$A/b/w APPROVAL.md" README.md', "policy.core protected-path | read.shell sed-read"],
];

/** An expansion beside an e command or an s///e flag: refused, as a literal script with them is. */
const RUNS_WITH_EXPANSION: readonly string[] = [
  'sed "${N}e ./x" README.md',
  'sed "s/$A/b/e" README.md',
  'sed "s/a/$B/e" README.md',
  'sed -n "${A}e" README.md',
  'sed "1e $CMD" README.md',
  'sed -e "s/x/y/" -e "${N}e ./x" README.md',
  'sed "${A}{e ./x\n}" README.md',
];

/**
 * The residue: an expansion that is the script, stands where a command must start, or could be the delimiter.
 * Refused; main reads each as `read.shell sed-read`.
 */
const RESIDUE: readonly string[] = [
  'sed "$S" README.md',
  'sed -n "$A" README.md',
  'sed -n "$Ap" README.md',
  'sed -e "s/x/y/" -e "$S" README.md',
  'sed "p;$A" README.md',
  'sed "s${D}a${D}b${D}" README.md',
  // Digits at a digit delimiter: the placeholder could be the delimiter (planted fault f06).
  'sed "s1$A1x1" README.md',
  'sed "s1$#1x1" README.md',
  'sed "s1${#A}1x1" README.md',
  // Fold item C: an expansion where s takes its flags; its value is a flag, and `e` needs no delimiter.
  'sed "s/a/b/$A" README.md',
  'sed "s/a/b/g$F" README.md',
  'sed "s/a/b/${N}" README.md',
  'sed "s/a/b/$#" README.md',
  'sed "s/a/b/$N" README.md',
];

/**
 * Fold items A and B: each runs ./x in bash 5.2 with GNU sed 4.9 (marker, a local Debian container), and
 * 9d73939e allowed each. A: bash ends `${A:-{}` at its first `}` and hands sed `s/a/{/e;#}/`. B: a value on
 * the line (an assignment, every one of them, or a default form's word), `$'…'` decoded.
 */
const VISIBLE_VALUE_RUNS: readonly string[] = [
  'sed "s/a/${A:-{}/e;#}/" README.md',
  // A with no default word for B to read: bash ends `${A/{/x}` at its first `}` (planted fault h02).
  'sed "s/a/${A/{/x}/e;#}/" README.md',
  "A='1e ./x;#'; sed -n \"${A}p\" README.md",
  "A=$'1e ./x\\n1'; sed -n \"${A}p\" README.md",
  'A=e; sed "s/x/x/$A" README.md',
  'A=x; A=e; sed "s/a/b/;${A}p" README.md',
  // A literal beside a computed value: the literal is still read.
  'A=$(date); A=e; sed "s/a/b/;${A}p" README.md',
  // Any braced form outside the allowlist: refused, not computed.
  "B='x/e;#'; sed \"s/a/${X:-$B}/\" README.md",
  'B=e; sed "s/a/b/;${X:-$B}p" README.md',
  'A=1; sed -n "${!A}p" README.md',
  'A=1; sed -n "${A[0]}p" README.md',
  'A=1; sed -n "${A[@]}p" README.md',
  // A braced form that can insert a word other than digits: refused, not computed (`:=` also assigns).
  'sed -n "${A:-1e ./x;#}p" README.md',
  'sed -n "${A:=1e ./x;#}p" README.md',
  'sed -n "${A[0]:-1e ./x;#}p" README.md',
  'sed "s/a/${X:-$B}/" README.md',
  'sed "s/x/${A//x/y}/" README.md',
  // The allowlist (coordinator's last word): any body outside it is refused, assigned or not.
  'sed -n "${A@Q}p" README.md',
  'sed -n "${!A}p" README.md',
  'sed -n "${A[0]}p" README.md',
  'sed -n "${A[@]}p" README.md',
  'sed -n "${A[$(date)]}p" README.md',
  'sed "s/x/${A/x/y}/" README.md',
  'sed -n "${A:-${B}}p" README.md',
  'sed -n "${A%${B}}p" README.md',
  'sed -n "${A%x;y}p" README.md',
  'sed -n "${#A}e ./x" README.md',
  'sed -n "${#A[0]}p" README.md',
  'sed -n "${!A}e ./x" README.md',
];

/** The npm config verb (fold): an option word of unknown arity before the subcommand or the verb may take the next word. */
const NPM_SHIFTED: readonly string[] = [
  "npm config --tag get edit",
  "npm config --registry list edit",
  "npm --registry help config edit",
  "npm config -- get edit",
  "pnpm config --tag get edit",
  "yarn config --tag get edit",
  "bun config --tag get edit",
];

/** Lines whose answer is pinned: S1's numbers read again, `$` that is sed's own, the tools without a program word. */
const PINNED: readonly (readonly [string, string])[] = [
  // An expansion the shell fills with digits only is read as a number.
  ['sed -n "$#p" README.md', "read.shell sed-read"],
  ['sed -n "$?p" README.md', "read.shell sed-read"],
  ['sed -n "1,$$p" README.md', "read.shell sed-read"],
  ['sed -n "${#x}p" README.md', "read.shell sed-read"],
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
  // Known flags before the verb, and any option after it (npm 11.19.1: an option after the verb never moved it).
  ["npm config get --global prefix", "read.shell npm-list"],
  ["npm config -g list", "read.shell npm-list"],
  ["npm config --json list", "read.shell npm-list"],
  ["npm -g config get prefix", "read.shell npm-list"],
  ["npm config ls -l", "read.shell npm-list"],
  ["npm config get --tag edit", "read.shell npm-list"],
];

for (const command of RUNS) {
  test(`runs a program, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const [command, expected] of AS_MAIN) {
  test(`a sed script holding an expansion and no e answers as main: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}

for (const command of RUNS_WITH_EXPANSION) {
  test(`a sed script holding an expansion and an e command or flag, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const command of [...VISIBLE_VALUE_RUNS, ...NPM_SHIFTED]) {
  test(`fold of the push read: refused, opaque: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

for (const command of RESIDUE) {
  test(`a sed script the placeholder reading cannot read, opaque: ${command}`, () => {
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
  assert.match(reason("sed 'k e' README.md"), /cannot read to its end/u);
  assert.match(reason('sed "s/$A/b/e" README.md'), /the e flag of sed's s/u);
  assert.match(reason('sed "${N}e ./x" README.md'), /sed's e command runs a command/u);
  assert.match(reason('sed "$S" README.md'), /cannot read to its end/u);
  assert.match(reason('sed "s1$A1x1" README.md'), /cannot read to its end/u);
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
  for (const command of [...RUNS, ...RUNS_WITH_EXPANSION, ...RESIDUE, ...VISIBLE_VALUE_RUNS, ...NPM_SHIFTED]) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-opaque") wrong.push(`${command}: ${verdict}`);
  }
  for (const [command, expected] of [...PINNED, ...AS_MAIN]) {
    // Reads only: a w or r target takes the hook's write pass, as on main.
    if (!expected.split(" | ").every((part) => part.startsWith("read.")) || /"[wr] /u.test(command)) continue;
    const verdict = hookVerdict(dir, command);
    // main's hook asks on this one too (measured on defb3f70): the ask times out here.
    const mainVerdict = command === 'sed "s/$OLD/$NEW/" README.md' ? "deny hook-timeout" : "allow";
    if (verdict !== mainVerdict) wrong.push(`${command}: ${verdict}, expected ${mainVerdict}`);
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
  assert.equal(heldByRatio("sed, 16,000 commands then an expansion where a command starts", (count) => `sed -n "${"/a/p;".repeat(count)}$B" README.md`, 16_000), "refused opaque");
  assert.ok(heldByRatio("sed, 16,000 expansions read as placeholders", (count) => `sed -n "${"${A}p;".repeat(count)}" README.md`, 16_000).endsWith("read.shell sed-read"));
  // Fold item B: one reading per name and value (every `$A` takes the same value), not per expansion.
  // (As with `$#` above, thousands of expansions in one word also take the credential reading's class: not this reading's.)
  assert.ok(heldByRatio("sed, 16,000 expansions of names the line assigns", (count) => `A=1; B=2; sed -n "${"${A}p;${B}p;".repeat(count / 2)}" README.md`, 16_000).endsWith("read.shell sed-read"));
});

test("fold item B: past 64 readings of one script, refused rather than read", () => {
  const values = Array.from({ length: 70 }, (_, index) => `A=${String(index + 1)}`).join("; ");
  assert.equal(answer(`${values}; sed -n "\${A}p" README.md`), "refused opaque");
  assert.match(reason(`${values}; sed -n "\${A}p" README.md`), /more values than this classifier reads/u);
  const few = Array.from({ length: 10 }, (_, index) => `A=${String(index + 1)}`).join("; ");
  assert.ok(answer(`${few}; sed -n "\${A}p" README.md`).endsWith("read.shell sed-read"));
});

// ---------------------------------------------------------------------------
// Review-a's second verdict on #721 (L67521, RULED L67522)
// ---------------------------------------------------------------------------

/** Each answers as main (defb3f70's pure answer, pinned). */
const SECOND_AS_MAIN: readonly (readonly [string, string])[] = [
  // M2's other side: a kept backslash read as the shell hands it makes a valid script readable.
  ['sed -e "s/a:\\/\\/b/c/" README.md', "read.shell sed-read"],
  // Unquoted, the shell removes the backslash: sed gets s/a/b/#/e, and # ends the flags.
  ["sed s/a\\/b/#/e README.md", "read.shell sed-read"],
  // S1: a change of quoting ends bash's name; a `$` just before one is text.
  ["sed -n '1,'\"$N\"'p' README.md", "read.shell sed-read"],
  ['sed -n "$A"p README.md', "read.shell sed-read"],
  ['sed -n "${A}"p README.md', "read.shell sed-read"],
  ["sed -n $A'p' README.md", "read.shell sed-read"],
  ['sed -n "$"p README.md', "read.shell sed-read"],
  // S2 as ruled: a computed assignment keeps the placeholder.
  ['A=$(date); Z=$(date); sed -n "${A#L},${Z#L}p" README.md', "read.shell assignment | read.shell assignment | read.shell sed-read"],
  ['R=$(date); C=README.md; sed -n "${R%-*},${R#*-}p" $C', "read.shell assignment | read.shell assignment | read.shell sed-read"],
  ['V=$(git describe); sed -n "${V:-3}p" README.md', "read.shell assignment | read.shell sed-read"],
  // A literal value holding a hyphen is a literal (the automated read of 1c67adef's class).
  ['V=1.2.3-rc1; sed -i "s/version = .*/version = $V/" README.md', "read.shell assignment | files.write.workspace sed-in-place"],
  // P1: an attached script's offset (`-e'$p'`, `--expression='$p'`).
  ["sed -n -e'$p' README.md", "read.shell sed-read"],
  ["sed -n --expression='$p' README.md", "read.shell sed-read"],
];

/** Each refused (opaque). */
const SECOND_REFUSED: readonly string[] = [
  // M2: GNU sed 4.9 ran ./x for each in bash 5.2 (marker); the shell keeps the backslash.
  'sed "s/a\\/b/#/e" README.md',
  'sed "s|a\\|b|#|e" README.md',
  "sed $'s/a\\\\/b/#/e' README.md",
  'sed "s/a\\/b"\'/#/e\' README.md',
  'sed "s/a\\\\/b/#/e" README.md',
  // S2: an allowlisted form other than $NAME of a name the line assigns a literal: refused, not computed.
  'R=1e; sed -n "${R%-*}p" README.md',
  'A=E; sed -n "1${A,,}p" README.md',
  'R=10-20; sed -n "${R%-*},${R#*-}p" README.md',
  'A=foo.txt; sed "s/x/${A%.*}/" README.md',
  'A=foo; sed -n "${#A}p" README.md',
  // S3: review-a's cross pair (A's first value with B's second); GNU sed ran ./xp.
  "A=$'i\\\\\\ns/x/y\\\\\\n/;e ./x'; [ -f z ] && A=1; B=1; [ -f z ] || B='s/a/b/w '; sed \"1${B}${A}p\" README.md",
  // A literal value with a hyphen, carrying e.
  "A='e rm -rf x'; sed \"1$A\" README.md",
  "A='1e ./x-y;#'; sed -n \"${A}p\" README.md",
  // The residue that stays: -f, and a literal script this reader does not read to its end.
  "sed -f script.sed README.md",
  "sed 'k e' README.md",
  "sed -n '1-5p' README.md",
  "sed -n '1,5px' README.md",
  "sed 'k' README.md",
  'sed -n "${V/-/,}p" README.md',
];

/** M1: each ALLOW through the built hook, as main: the resolved-word pass spells unchanged words as the line does. */
const SECOND_HOOK_ALLOW: readonly string[] = [
  'C=README.md; sed -n "1,${E}p" $C',
  'sed -n "1,${E}p" ~/README.md',
  'sed -n "${A},${B}p" "$PWD/README.md"',
  'C=README.md; sed -n "1,${V}p" "$C"',
  'sed -n "${V},\\$p" ~/README.md',
  'F=README.md sed -n "1,${N}p" $F',
  'N=40 C=README.md; sed -n "1,${N}p" $C',
  'C=README.md; sed -n "${V},\\$p" $C',
  'C=README.md; sed -n "$(wc -l < README.md)p" $C',
  'C=README.md; sed -n "${V}p" $C',
  'sed -n "1,${V}p" ~/README.md',
  'cd . && C=README.md; sed -n "1,${E}p" $C',
];

/** The reverse: a synthetic line does not make an e script readable. */
const SECOND_HOOK_DENY: readonly string[] = ['C=README.md; sed -n "${N}e ./x" $C', 'sed -n "${N}e ./x" ~/README.md'];

for (const [command, expected] of SECOND_AS_MAIN) {
  test(`second verdict, as main: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}

for (const command of SECOND_REFUSED) {
  test(`second verdict, refused: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

test("second verdict through the built hook: M1's lines allow, an e script stays refused, M2 refused, S1 allows", () => {
  const dir = gateRoot();
  const wrong: string[] = [];
  for (const command of SECOND_HOOK_ALLOW) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "allow") wrong.push(`${command}: ${verdict}, expected allow`);
  }
  for (const command of [...SECOND_HOOK_DENY, ...SECOND_REFUSED]) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-opaque") wrong.push(`${command}: ${verdict}, expected deny hook-opaque`);
  }
  for (const [command, expected] of SECOND_AS_MAIN) {
    if (!expected.split(" | ").every((part) => part.startsWith("read."))) continue;
    const verdict = hookVerdict(dir, command);
    if (verdict !== "allow") wrong.push(`${command}: ${verdict}, expected allow`);
  }
  assert.deepEqual(wrong, []);
});

test("second verdict: a word the shell may still glob or expand keeps its quoted spelling in a synthetic line", () => {
  // A raw `plain/*.md` beside a resolved word put a live glob back into the
  // resolved-word pass's line, where no listing narrows it (the write-landings
  // test "two glob readers on one line" caught it). Only a word with no
  // unquoted glob, brace or zsh pattern character is spelled as the line does.
  const shapes = commandSegmentShapes(`sed -n "1,\${E}p" plain/*.md ~/x '*.md' {a,b} x^y $C`);
  assert.ok(shapes !== null);
  assert.deepEqual(shapes[0]?.argSpellings, ["-n", '"1,${E}p"', null, null, "'*.md'", null, null, "$C"]);
});
