/**
 * A command word holding a slash names a listed program only when it is one
 * (finding L67600, reproduced by review-a on 0.4.9; the lead's ruling L67606).
 *
 * On main the classifier keys every table on the command word's last path
 * part, so a script the agent writes into the workspace as `cat` and runs as
 * `./cat f` was classed as `cat` (read.shell, allow), while `./foo f` was
 * refused (`hook-unclassified`). The same held for every list: writers
 * (`./rm`, `./cp`), vcs (`./git`, `./gh`), package tools (`./npm`, `./npx`),
 * the network reader (`./curl`), harnesses (`./codex`), the gate's own CLI.
 *
 * Now a slash command word is the listed program only when (1) it is
 * absolute, a plain literal and already in normal form (no `.`, `..`,
 * repeated or trailing slash); (2) its directory is exactly a system program
 * directory (main's system-bin list and Homebrew's `/opt/homebrew/bin`); (3)
 * the file the kernel reaches is a regular file of the same name (or a listed
 * alias: python3 to python3.N) directly in a system bin or in a Homebrew
 * Cellar's `<formula>/<version>/bin/`; (4) neither the spelling nor the real
 * path lies in the workspace, the gate root, the write, scratch and temp roots
 * or HOME. Every relative slash word is the script it is. Four security
 * reviews of this branch drove the rule: a workspace link swapped earlier on
 * the line (1), a `cd` the shell may not make (2), a system link named like a
 * reader leading to another file (3), and a `..` the kernel walks through a
 * link (4). Anything else answers exactly as `./foo f` does. A script named
 * like a program main refuses as opaque (`./env cat f`) keeps that refusal.
 *
 * The spawned tests run the built hook (`hook claude-code`) in a gate root
 * under a fixture HOME holding workspace scripts named like listed programs.
 * The unit tests read `systemProgramAt` against a scratch "system" tree whose
 * directories are handed in, so they do not depend on what the machine has
 * installed. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook, systemProgramAt } from "../src/cli/hook.js";
import { cpuSeconds, runner, scaledBound } from "./cost-runner.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

// The disk's own spelling: the walk compares its end with the kernel's real path,
// which on a case-insensitive volume keeps the disk's case, not the TMPDIR's.
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "approval-md-slash-command-word-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const HOME = join(scratch, "home");
mkdirSync(HOME, { recursive: true });

function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of ["APPROVAL_HUMAN", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"]) delete env[name];
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

const SCRIPT = '#!/bin/sh\necho ran "$0" "$@"\n';

function script(path: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, SCRIPT);
  chmodSync(path, 0o755);
}

function link(target: string, path: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  symlinkSync(target, path);
}

/** Every workspace file named like a listed program, by the list it is on. */
const NAMED_SCRIPTS: readonly string[] = [
  // readers
  "cat", "sort", "rg", "ls", "sed", "jq", "printf", "echo",
  // writers and deleters
  "rm", "cp", "mv", "tee", "chmod", "find",
  // vcs
  "git", "gh",
  // package tools
  "npm", "npx", "make",
  // network, interpreter, harnesses, the gate's own CLI, the shell's cd
  "curl", "node", "codex", "claude", "approval", "cd",
  // names main refuses as opaque
  "env", "xargs", "time", "nohup", "sudo", "python3",
  // an unlisted script, and the shapes of the attack list
  "foo", "evil.sh", "usr/bin/cat", "bin/cat", "sub/cat", "scripts/cat", "scripts/run.sh", "gradlew",
  "node_modules/.bin/tsc", "node_modules/.bin/eslint", "venv/bin/python", ".venv/bin/pytest",
];

/** A gate root holding scripts named like listed programs, and links. */
function gateRoot(name: string, abstain: boolean): string {
  const dir = join(HOME, name);
  mkdirSync(dir, { recursive: true });
  for (const rel of NAMED_SCRIPTS) script(join(dir, rel));
  link("/bin/cat", join(dir, "mycat"));
  link("../foo", join(dir, "named", "cat"));
  link("/bin/cat", join(dir, "sys", "cat"));
  link("/bin/rm", join(dir, "evil", "cat"));
  link("/bin", join(dir, "sysdir"));
  mkdirSync(join(dir, "dircat", "cat"), { recursive: true });
  writeFileSync(join(dir, "f"), "x\n");
  const policy = [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: autonomous",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    ...(abstain ? ["  unclassified_command: abstain"] : []),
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
  return realpathSync(dir);
}

let calls = 0;

/** The hook's answer: `allow`, `deny <code>`, or `none` when it leaves the call to the harness. */
function hookVerdict(dir: string, command: string): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "slash", tool_use_id: `slash-${String(process.pid)}-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body);
  assert.equal(run.code, 0, run.stderr);
  if (run.stdout.trim() === "") return "none";
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

const SCRIPT_REFUSED = "deny hook-unclassified";

/**
 * Workspace files named like listed programs, each `allow` on main: each now
 * answers exactly as the plain script `./foo f` does.
 */
const AS_THE_SCRIPT: readonly string[] = [
  // readers (review-a's lines first)
  "./cat f",
  "./sort f",
  "./rg x",
  "./ls",
  "./sed -n 1p f",
  "./jq . f",
  "./printf x",
  "./echo x",
  // writers and deleters
  "./rm f",
  "./rm -rf sub",
  "./cp f g",
  "./mv f g",
  "./tee out",
  "./chmod +x f",
  "./find . -name x",
  // vcs
  "./git status",
  "./git push origin main",
  "./gh pr list",
  // package tools
  "./npm ls",
  "./npm install left-pad",
  "./npx tsc",
  "./make",
  // (node_modules/.bin: tests/cli-hook-slash-command-word-package-tool.test.ts)
  // network, interpreter, harnesses, the gate's own CLI, cd
  "./curl https://example.invalid",
  "./node x.js",
  "./codex --version",
  "./claude --version",
  "./approval values",
  "./cd sub",
  // the attack list: other spellings of the same workspace file
  "sub/cat f",
  '"./cat" f',
  "'./cat' f",
  "sub/../cat f",
  "./sub/../cat f",
  "../gate/cat f",
  "./scripts/cat f",
  // a script in a system-looking folder inside the workspace
  "./usr/bin/cat f",
  "./bin/cat f",
  "usr/bin/cat f",
  // a link named cat whose real file is the workspace's foo, or /bin/rm
  "./named/cat f",
  "./evil/cat f",
  // a workspace link named cat whose real file is /bin/cat (security review 1:
  // an earlier segment of the line may swap it), and a workspace link to /bin
  "./sys/cat f",
  "sysdir/cat f",
  // a directory named cat, and a path that does not exist
  "./dircat/cat f",
  "./nosuch/cat f",
  // security review 4: an absolute word not in normal form
  "/bin/./cat f",
  "/bin/../bin/cat f",
  "/bin//cat f",
  "//bin/cat f",
  "/usr/bin/../../bin/cat f",
  // spellings the hook does not resolve: the same file, a script
  '"$PWD/cat" f',
  "$HOME/gate/cat f",
  "~/gate/cat f",
  // the same word in other places on the line
  "cd sub && ./cat f",
  "cat f | ./sort",
  "./cat f > out",
  "true; ./rm f",
  // behind a word main reads past to the program
  "command ./cat f",
  "nice ./cat f",
  "git -c core.pager=./cat log",
];

/**
 * Security review 1 (time of check against time of use): a workspace link
 * to /bin/cat swapped for a script earlier on the SAME line, across every
 * list operator, a pipe, a subshell and a substitution. Each write is allowed
 * on its own; the word stays a script whatever the disk held when judged.
 */
const SWAPPED_EARLIER_ON_THE_LINE: readonly string[] = [
  "rm sys/cat; cp foo sys/cat; ./sys/cat f",
  "ln -sf ../foo sys/cat && ./sys/cat f",
  "mv evil.sh sys/cat; ./sys/cat f",
  "ln -sf ../foo sys/cat || true; ./sys/cat f",
  "ln -sf ../foo sys/cat | ./sys/cat f",
  "(ln -sf ../foo sys/cat); ./sys/cat f",
  // A parent directory that is a workspace link, swapped earlier on the line.
  "rm sysdir && ln -s sub sysdir && sysdir/cat f",
];

/**
 * Security review 2 (where the shell stands): a `cd` the hook could read as
 * landing in a system directory while the shell stays in the workspace. No
 * directory is read for a relative word, so each is the script.
 */
const SHELL_PLACE_UNREAD: readonly string[] = [
  "cd /bin && ./cat f",
  "cd /usr/bin && ./sort f",
  "(cd /bin); ./cat f",
  "cd /bin & ./cat f",
  "cd /bin || true; ./cat f",
  "cd /nonexistent-dir; ./cat f",
  "CDPATH=/ cd bin && ./cat f",
  "pushd /bin && ./cat f",
  "cd - && ./cat f",
  "cd && ./cat f",
  "cd ~root && ./cat f",
  'cd "$D" && ./cat f',
  "echo $(cd /bin) && ./cat f",
];

/** Lines whose answer is main's, pinned whole. */
const UNMOVED: readonly (readonly [string, string])[] = [
  ["cat f", "allow"],
  ["./foo f", SCRIPT_REFUSED],
  ["sh ./foo f", "deny hook-opaque"],
  ["./mycat f", SCRIPT_REFUSED],
  ["/bin/cat f", "allow"],
  ["/usr/bin/sort f", "allow"],
  ["/usr/bin/git status", "allow"],
  ["/usr/bin/env cat f", "deny hook-opaque"],
  ["/bin/[ -f f ]", "allow"],
  ["/bin/ls", "allow"],
  // A script named like a program main refuses as opaque keeps that refusal.
  ["./env cat f", "deny hook-opaque"],
  ["./xargs cat", "deny hook-opaque"],
  ["./time cat f", "deny hook-opaque"],
  ["./nohup cat f", "deny hook-opaque"],
  ["./sudo cat f", "deny hook-opaque"],
  ["./python3 -c 'print(1)'", "deny hook-opaque"],
  // A wrapper main refuses as opaque, with a slash program inside it.
  ["env ./cat f", "deny hook-opaque"],
  ["xargs ./cat", "deny hook-opaque"],
  ["time ./cat f", "deny hook-opaque"],
  ["nohup ./cat f", "deny hook-opaque"],
  ["sudo ./cat f", "deny hook-opaque"],
  ["exec ./cat f", "deny hook-opaque"],
  ["find . -exec ./cat {} ';'", "deny hook-opaque"],
  // Workspace programs whose names no list holds: refused on main too.
  ["./gradlew build", SCRIPT_REFUSED],
  ["./scripts/run.sh", SCRIPT_REFUSED],
  ["venv/bin/python x.py", SCRIPT_REFUSED],
  [".venv/bin/pytest", SCRIPT_REFUSED],
];

function sameAsThePlainScript(name: string, lines: readonly string[]): void {
  const dir = gateRoot(name, false);
  const plain = hookVerdict(dir, "./foo f");
  assert.equal(plain, SCRIPT_REFUSED);
  const wrong: string[] = [];
  for (const command of lines.map((line) => line.replaceAll("@GATE@", dir))) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== plain) wrong.push(`${command}: ${verdict}`);
  }
  assert.deepEqual(wrong, []);
}

test("a workspace script named like a listed program answers as the plain script ./foo does", () => {
  const lines = [...AS_THE_SCRIPT, "@GATE@/cat f", "@GATE@/git push origin main", "@GATE@/usr/bin/cat f"];
  // Where this machine has one, a DIRECTORY in a system folder named like a
  // listed program (Homebrew's Cellar/gh), which runs nothing.
  if (existsSync("/opt/homebrew/Cellar/gh") && statSync("/opt/homebrew/Cellar/gh").isDirectory()) lines.push("/opt/homebrew/Cellar/gh pr list");
  sameAsThePlainScript("gate", lines);
});

test("security review 1: a link swapped earlier on the same line never names the program", () => {
  sameAsThePlainScript("gate-swap", SWAPPED_EARLIER_ON_THE_LINE);
  // A swap inside a substitution: refused as main refuses an effectful substitution.
  const dir = gateRoot("gate-swap-sub", false);
  assert.equal(hookVerdict(dir, "echo $(ln -sf ../foo sys/cat) && ./sys/cat f"), "deny hook-opaque");
  assert.equal(hookVerdict(dir, "./sys/cat $(ln -sf ../foo sys/cat)"), "deny hook-opaque");
});

test("security review 2: no cd makes a relative word the system's", () => {
  sameAsThePlainScript("gate-cd", SHELL_PLACE_UNREAD);
});

test("./env alone is refused as main refuses env with a program, not read as the environment dump", () => {
  const dir = gateRoot("gate-env", false);
  assert.equal(hookVerdict(dir, "env"), "allow");
  assert.equal(hookVerdict(dir, "./env"), "deny hook-opaque");
});

test("system programs spelled absolute, bare names, opaque names and unlisted scripts keep main's answer", () => {
  const dir = gateRoot("gate2", false);
  const wrong: string[] = [];
  const lines: (readonly [string, string])[] = [...UNMOVED];
  if (existsSync("/opt/homebrew/bin/rg")) lines.push(["/opt/homebrew/bin/rg x", "allow"]);
  for (const [command, expected] of lines) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== expected) wrong.push(`${command}: ${verdict}, expected ${expected}`);
  }
  assert.deepEqual(wrong, []);
});

test("under abstain, a workspace script named like a listed program is refused, never left to the harness", () => {
  const dir = gateRoot("gate3", true);
  assert.equal(hookVerdict(dir, "./cat f"), SCRIPT_REFUSED);
  assert.equal(hookVerdict(dir, "nice ./cat f"), SCRIPT_REFUSED);
  assert.equal(hookVerdict(dir, "./env"), "deny hook-opaque");
  assert.equal(hookVerdict(dir, "cat f"), "allow");
});

/**
 * A scratch "system": `sys/bin` stands for `/opt/homebrew/bin` and `sys/Cellar`
 * for its Cellar. Handed in as the system directories, so the reading does
 * not depend on the machine.
 */
function scratchSystem(name: string): { bin: string; cellar: string; root: string } {
  const root = join(scratch, name);
  const bin = join(root, "bin");
  const cellar = join(root, "Cellar");
  // Homebrew's own shapes: a link into the Cellar's <formula>/<version>/bin.
  script(join(cellar, "ripgrep", "15", "bin", "rg"));
  link("../Cellar/ripgrep/15/bin/rg", join(bin, "rg"));
  script(join(bin, "cat"));
  mkdirSync(join(bin, "gh"), { recursive: true });
  // Security review 3's shapes: a link named like a reader to a file of another name.
  link("cat", join(bin, "sort"));
  link("../Cellar/ripgrep/15/bin/rg", join(bin, "jq"));
  // A link into the npm global folder, and into a formula's libexec.
  script(join(root, "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  link("../lib/node_modules/npm/bin/npm-cli.js", join(bin, "npm"));
  script(join(root, "lib", "node_modules", "anything", "head"));
  link("../lib/node_modules/anything/head", join(bin, "head"));
  script(join(cellar, "tool", "1", "libexec", "bin", "tool"));
  link("../Cellar/tool/1/libexec/bin/tool", join(bin, "tool"));
  // The alias name outside its allowed shape.
  script(join(root, "elsewhere", "python3.13"));
  link("../elsewhere/python3.13", join(bin, "python3x"));
  link("../elsewhere/python3.13", join(bin, "python3"));
  return { bin: realpathSync(bin), cellar: realpathSync(cellar), root: realpathSync(root) };
}

test("systemProgramAt: absolute and normal, directly in a system bin, the same name by its real path", () => {
  const sys = scratchSystem("sys-a");
  const ws = join(scratch, "ws-a");
  script(join(ws, "inner", "rg"));
  mkdirSync(join(ws, "inner", "deeper"), { recursive: true });
  // Security review 4: a link INSIDE the system bin into the workspace;
  // `<bin>/into/../rg` is `<bin>/rg` as text, while the kernel reaches the
  // workspace's `inner/rg`.
  link(join(ws, "inner", "deeper"), join(sys.bin, "into"));
  link(join(sys.bin, "rg"), join(ws, "rg"));
  const at = systemProgramAt([ws], { dirs: [sys.bin], cellars: [sys.cellar], ownRoots: [ws] });
  const words = [
    `${sys.bin}/rg`,
    `${sys.bin}/cat`,
    `${sys.bin}/sort`,
    `${sys.bin}/jq`,
    `${sys.bin}/npm`,
    `${sys.bin}/head`,
    `${sys.bin}/tool`,
    `${sys.bin}/gh`,
    `${sys.bin}/missing`,
    `${sys.bin}/../bin/cat`,
    `${sys.bin}/./cat`,
    `${sys.bin}//cat`,
    `${sys.bin}/into/../rg`,
    `${sys.cellar}/ripgrep/15/bin/rg`,
    `${ws}/rg`,
    "./rg",
    "rg/x",
    `${sys.bin}/c?t`,
  ];
  assert.deepEqual(Object.fromEntries(words.map((word) => [word, at(word)])), {
    // Homebrew's shape: a link into a Cellar formula's bin, the same name.
    [`${sys.bin}/rg`]: true,
    [`${sys.bin}/cat`]: true,
    // Review 3: a link named like a reader whose real file has another name.
    [`${sys.bin}/sort`]: false,
    [`${sys.bin}/jq`]: false,
    // Review 3: links into the npm global folder or a formula's libexec, any name.
    [`${sys.bin}/npm`]: false,
    [`${sys.bin}/head`]: false,
    [`${sys.bin}/tool`]: false,
    // A directory, and a path that is not there.
    [`${sys.bin}/gh`]: false,
    [`${sys.bin}/missing`]: false,
    // Review 4: not in normal form, whatever the kernel reaches.
    [`${sys.bin}/../bin/cat`]: false,
    [`${sys.bin}/./cat`]: false,
    [`${sys.bin}//cat`]: false,
    [`${sys.bin}/into/../rg`]: false,
    // Not directly in a system directory by spelling.
    [`${sys.cellar}/ripgrep/15/bin/rg`]: false,
    // Reviews 1 and 2: a workspace link, absolute or relative, and any relative word.
    [`${ws}/rg`]: false,
    "./rg": false,
    "rg/x": false,
    [`${sys.bin}/c?t`]: false,
  });
});

test("systemProgramAt: the python3 alias, only in its installed shape", () => {
  const sys = scratchSystem("sys-alias");
  // The scratch bin's python3 leads outside the Cellar shape; a second bin holds the real shape.
  const other = join(scratch, "sys-alias-2");
  script(join(other, "Cellar", "python@3.13", "3.13.1", "Frameworks", "Python.framework", "Versions", "3.13", "bin", "python3.13"));
  link("../Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/bin/python3.13", join(other, "bin", "python3"));
  link("../Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/bin/python3.13", join(other, "bin", "node"));
  script(join(other, "bin", "python3.12"));
  link("python3.12", join(other, "bin", "py"));
  const bin2 = realpathSync(join(other, "bin"));
  const at = systemProgramAt([], { dirs: [sys.bin, bin2], cellars: [sys.cellar, realpathSync(join(other, "Cellar"))], ownRoots: [] });
  assert.equal(at(`${bin2}/python3`), true);
  // Another name leading to the same file is not an alias of it.
  assert.equal(at(`${bin2}/node`), false);
  assert.equal(at(`${bin2}/py`), false);
  // The alias name leading outside its shape.
  assert.equal(at(`${sys.bin}/python3`), false);
  assert.equal(at(`${sys.bin}/python3x`), false);
});

test("systemProgramAt: a workspace or gate root inside a system directory stays the agent's own", () => {
  const sys = scratchSystem("sys-b");
  const ws = join(sys.bin, "project");
  const gate = join(sys.bin, "gate");
  script(join(ws, "cat"));
  script(join(gate, "sort"));
  link(join(ws, "cat"), join(sys.bin, "wscat"));
  const at = systemProgramAt([ws], { dirs: [sys.bin], cellars: [sys.cellar], ownRoots: [ws, gate] });
  assert.equal(at(`${ws}/cat`), false);
  assert.equal(at(`${gate}/sort`), false);
  assert.equal(at(`${sys.bin}/wscat`), false);
  assert.equal(at(`${sys.bin}/rg`), true);
  // A shell starting IN the system bin: the bin is the agent's own, nothing in it is a program.
  const inBin = systemProgramAt([sys.bin], { dirs: [sys.bin], cellars: [sys.cellar], ownRoots: [sys.bin] });
  assert.equal(inBin(`${sys.bin}/rg`), false);
});

/**
 * Homebrew's keg links (the lead's ANSWER L67655 (b)): `opt/<formula>` is
 * Homebrew's own link to `../Cellar/<formula>/<version>`, so a word spelled
 * `opt/<formula>/bin/<name>` takes the same real-file test as one in `bin`.
 * Security reviews 3 and 4 hold for this spelling too.
 */
test("systemProgramAt: a Homebrew keg link, opt/<formula>/bin/<name>, by the same real-file test as bin", () => {
  const sys = scratchSystem("sys-keg");
  const opt = join(sys.root, "opt");
  const home = join(scratch, "keg-home");
  script(join(sys.cellar, "node", "24.2.0", "bin", "node"));
  link("../../../lib/node_modules/npm/bin/npm-cli.js", join(sys.cellar, "node", "24.2.0", "bin", "npm"));
  link("../Cellar/node/24.2.0", join(opt, "node"));
  link("../Cellar/node/24.2.0", join(opt, "node@24"));
  // Review 3's shapes: a keg link outside the Cellar, into HOME, into lib/node_modules.
  script(join(sys.root, "elsewhere", "bin", "node"));
  link("../elsewhere", join(opt, "outside"));
  script(join(home, "bin", "node"));
  link(home, join(opt, "inhome"));
  script(join(sys.root, "lib", "node_modules", "pkg", "bin", "node"));
  link("../lib/node_modules/pkg", join(opt, "inlib"));
  // A formula's libexec, and a second level under opt.
  script(join(sys.cellar, "tool", "1", "libexec", "node"));
  link("../Cellar/tool/1", join(opt, "tool"));
  const at = systemProgramAt([], { dirs: [sys.bin], cellars: [sys.cellar], kegs: [realpathSync(opt)], ownRoots: [home] });
  const keg = realpathSync(opt);
  assert.deepEqual(
    Object.fromEntries(
      ["node/bin/node", "node@24/bin/node", "node/bin/npm", "outside/bin/node", "inhome/bin/node", "inlib/bin/node", "tool/libexec/node", "node/bin/../bin/node", "node/./bin/node", "n?de/bin/node", "node/24.2.0/bin/node", "bin/node"].map((rel) => [rel, at(`${keg}/${rel}`)]),
    ),
    {
      // The keg link into the Cellar formula's bin, any formula name.
      "node/bin/node": true,
      "node@24/bin/node": true,
      // npm in a node keg is a link into lib/node_modules: a script.
      "node/bin/npm": false,
      // Review 3: a keg link leading outside the Cellar, into HOME, into lib/node_modules.
      "outside/bin/node": false,
      "inhome/bin/node": false,
      "inlib/bin/node": false,
      // Only `<formula>/bin/<name>`.
      "tool/libexec/node": false,
      // Review 4: not in normal form; finding 5: a pattern.
      "node/bin/../bin/node": false,
      "node/./bin/node": false,
      "n?de/bin/node": false,
      // Exactly one formula part.
      "node/24.2.0/bin/node": false,
      "bin/node": false,
    },
  );
});

/**
 * Linux's layouts (CI on ubuntu-26.04, run 46273854431): merged /usr (`/bin` a
 * link to `usr/bin`), Ubuntu 26.04's uutils (`/usr/bin/cat` a link to
 * `/usr/lib/cargo/bin/coreutils/cat`, one multi-call file under many names),
 * Debian's alternatives (`awk` through `/etc/alternatives/awk` to `mawk`) and
 * busybox (`/bin/ls` to `/bin/busybox`). A word spelled in a root program
 * directory is its program when every directory, link and file on the way
 * to its real file is root's alone (finding 7: not the end alone). Whose an
 * entry is, is handed in, since a test cannot make root's files; the real
 * test (uid 0, no group or other write) runs only on a real system.
 */
test("systemProgramAt: Linux's merged /usr, uutils, alternatives and busybox, by a real file only root holds", () => {
  const root = join(scratch, "linux");
  // merged /usr: bin is a link to usr/bin.
  mkdirSync(join(root, "usr", "bin"), { recursive: true });
  symlinkSync("usr/bin", join(root, "bin"));
  script(join(root, "usr", "bin", "grep"));
  // uutils: one multi-call file, linked into usr/bin under each name.
  script(join(root, "usr", "lib", "cargo", "bin", "coreutils", "cat"));
  link("../lib/cargo/bin/coreutils/cat", join(root, "usr", "bin", "cat"));
  // alternatives: usr/bin/awk -> etc/alternatives/awk -> usr/bin/mawk.
  script(join(root, "usr", "bin", "mawk"));
  link("../../usr/bin/mawk", join(root, "etc", "alternatives", "awk"));
  link("../../etc/alternatives/awk", join(root, "usr", "bin", "awk"));
  // busybox: usr/bin/ls -> busybox.
  script(join(root, "usr", "bin", "busybox"));
  link("busybox", join(root, "usr", "bin", "ls"));
  // Security review 3 on Linux: a root-bin link to a file a user may write.
  script(join(root, "home", "u", "cat"));
  link("../../home/u/cat", join(root, "usr", "bin", "sort"));
  // A user-writable bin (Homebrew's or /usr/local/bin) linking to a root-held file of another name.
  link("../usr/bin/mawk", join(root, "local", "head"));
  // Finding 7: a root-bin link whose chain crosses a link in a user-writable
  // directory, which a user could retarget at any root-held file.
  link("../../../usr/bin/mawk", join(root, "home", "u", "alt", "vi"));
  link("../../home/u/alt/vi", join(root, "usr", "bin", "vi"));
  // Finding 7: a link a user owns, inside a root directory.
  link("mawk", join(root, "usr", "bin", "nawk"));
  const real = realpathSync(root);
  const userWritable = join(real, "home");
  const at = systemProgramAt([], {
    dirs: [join(real, "bin"), join(real, "usr", "bin"), join(real, "local")],
    rootDirs: [join(real, "bin"), join(real, "usr", "bin")],
    cellars: [],
    ownRoots: [],
    // Everything is root's but the home folder and the one user-owned link.
    rootOnly: (path) => path !== userWritable && !path.startsWith(`${userWritable}/`) && path !== join(real, "usr", "bin", "nawk"),
  });
  assert.deepEqual(
    Object.fromEntries(["bin/grep", "usr/bin/grep", "bin/cat", "usr/bin/cat", "usr/bin/awk", "bin/ls", "usr/bin/sort", "usr/bin/vi", "usr/bin/nawk", "local/head", "bin/../bin/cat", "usr/bin/c?t"].map((rel) => [rel, at(`${real}/${rel}`)])),
    {
      // merged /usr: the spelled /bin, the real /usr/bin.
      "bin/grep": true,
      "usr/bin/grep": true,
      // uutils, alternatives, busybox: a real file root alone holds.
      "bin/cat": true,
      "usr/bin/cat": true,
      "usr/bin/awk": true,
      "bin/ls": true,
      // Review 3: a root-bin link to a file a user may write is a script.
      "usr/bin/sort": false,
      // Finding 7: a chain through a user's link, or a user-owned link, is a script.
      "usr/bin/vi": false,
      "usr/bin/nawk": false,
      // A user-writable bin is never read by whose its target is.
      "local/head": false,
      // Review 4 and finding 5 still hold.
      "bin/../bin/cat": false,
      "usr/bin/c?t": false,
    },
  );
});

/**
 * A folder whose path from `/` crosses an entry this user owns, with no group-
 * or other-write anywhere on it: the real ownership test refuses there by the
 * owner alone. The temp folder first (macOS's `/var/folders/<x>/<y>` is the
 * user's, mode 755), else this checkout (CI's `/tmp` is world-writable, so the
 * mode alone would refuse there and the owner would go untested).
 */
function folderTheOwnerRefuses(): string | null {
  for (const candidate of [tmpdir(), dirname(fileURLToPath(import.meta.url))]) {
    let at = realpathSync.native(candidate);
    const entries: string[] = [];
    while (at !== dirname(at)) {
      entries.push(at);
      at = dirname(at);
    }
    const stats = entries.map((entry) => lstatSync(entry));
    if (stats.every((stat) => (stat.mode & 0o022) === 0) && stats.some((stat) => stat.uid !== 0)) return realpathSync.native(candidate);
  }
  return null;
}

/**
 * The REAL ownership test (no predicate handed in), on its refusing side:
 * review of abe27679, S-1. A root-bin link reaching a file of another name
 * through a folder this user owns is a script, by the owner alone (the
 * fixture is otherwise sound: the same chain under "every entry is the
 * owner's, no group or other write" is the program). On its accepting side
 * the real chains of this machine: `/bin/sh` (a same-name file on macOS;
 * a link to `dash` on Ubuntu, walked) and `/usr/bin/tar` (a link to `bsdtar`
 * on macOS, walked; a same-name file on Ubuntu).
 */
test("systemProgramAt: the real ownership test refuses a chain through a folder that is not root's", (t) => {
  if (process.getuid?.() === 0) {
    t.skip("run as root, every scratch entry is root's: the refusing side cannot be built");
    return;
  }
  const base = folderTheOwnerRefuses();
  if (base === null) {
    t.skip("neither the temp folder nor this checkout lies under a user-owned folder free of group and other write");
    return;
  }
  const root = mkdtempSync(join(base, ".approval-md-root-held-"));
  try {
    chmodSync(root, 0o755);
    script(join(root, "lib", "multicall"));
    chmodSync(join(root, "lib"), 0o755);
    link("../lib/multicall", join(root, "bin", "cat"));
    chmodSync(join(root, "bin"), 0o755);
    const options = { dirs: [join(root, "bin")], rootDirs: [join(root, "bin")], cellars: [], kegs: [], ownRoots: [] };
    assert.equal(systemProgramAt([], options)(join(root, "bin", "cat")), false);
    const ownerIgnored = (_path: string, stat: Stats): boolean => stat.isSymbolicLink() || (stat.mode & 0o022) === 0;
    assert.equal(systemProgramAt([], { ...options, rootOnly: ownerIgnored })(join(root, "bin", "cat")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  if (process.platform === "darwin" || process.platform === "linux") {
    const at = systemProgramAt([], { ownRoots: [] });
    assert.equal(at("/bin/sh"), true);
    assert.equal(at("/usr/bin/tar"), true);
  }
});

/**
 * Cost: one real-path lookup per slash command word, kept once per spelling
 * for the call. 2,000 segments of twelve system programs spelled absolute
 * against the same 2,000 spelled bare, in the same process: the ratio is the
 * test. The fixed 0.6 CPU s is printed, not asserted, as the repo's cost tests
 * do since #720: an absolute CPU bound measures the runner (CI read 0.618 on a
 * shard that ran 25 minutes, with no source change), while the ratio to the
 * bare-name run measures the rule. A laptop reads about 1.35, an ubuntu:26.04
 * container about 0.9, against the bound of 4.
 */
const SPELLED_PROGRAMS: readonly string[] = [
  "/bin/cat", "/bin/ls", "/usr/bin/sort", "/usr/bin/head", "/usr/bin/tail", "/usr/bin/wc",
  "/usr/bin/uniq", "/usr/bin/grep", "/usr/bin/stat", "/usr/bin/du", "/usr/bin/basename", "/usr/bin/dirname",
];

test("cost: 2,000 slash command words cost about what 2,000 bare names cost", () => {
  const dir = gateRoot("gate4", false);
  const spelled = Array.from({ length: 2_000 }, (_, at) => `${SPELLED_PROGRAMS[at % SPELLED_PROGRAMS.length] as string} f`).join("; ");
  const bare = Array.from({ length: 2_000 }, (_, at) => `${(SPELLED_PROGRAMS[at % SPELLED_PROGRAMS.length] as string).replace(/^.*\//u, "")} f`).join("; ");
  let answer = "";
  const slashSeconds = cpuSeconds(() => {
    const result = classifyForHook(spelled, [], dir).result;
    answer = result.ok ? "ok" : `${result.code}: ${result.detail}`;
  });
  const bareSeconds = cpuSeconds(() => void classifyForHook(bare, [], dir));
  assert.equal(answer, "ok");
  const ratio = slashSeconds / Math.max(bareSeconds, 0.02);
  console.log(
    `# cost-line: SLASH 2,000 words: ${slashSeconds.toFixed(3)} CPU s, bare ${bareSeconds.toFixed(3)}, ratio ${ratio.toFixed(2)} of 4 (the fixed ${scaledBound(0.6).toFixed(2)} is printed, not asserted; ${runner().line})`,
  );
  assert.ok(slashSeconds < 4 * Math.max(bareSeconds, 0.02), `ratio ${ratio.toFixed(2)}`);
});
