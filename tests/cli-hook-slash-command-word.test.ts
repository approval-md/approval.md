/**
 * A command word holding a slash names a listed program only when it is one
 * (plan's finding L67600, reproduced by review-a on 0.4.9, L67604; the lead's
 * ruling L67606).
 *
 * On main the classifier keys every table on the command word's last path
 * part, so a script the agent writes into the workspace as `cat` and runs as
 * `./cat f` was classed as `cat` (read.shell, allow), while `./foo f` was
 * refused (`hook-unclassified`). Now the hook resolves a slash command word
 * from where the shell stands, by its real path: it is the listed program only
 * when that real file lies in a system program directory (not in the
 * workspace, the gate root, the scratch or temp roots or HOME) and is named as
 * spelled, or is spelled from a system directory itself (`/usr/bin/vi`, a
 * multi-call link). Otherwise it is the script it is: refused as
 * `unclassified`, the answer `./foo f` has, and never a no-rule stand-in.
 *
 * Every line goes through the built hook (`hook claude-code`, spawned) in a
 * gate root under a fixture HOME, with workspace scripts named like listed
 * programs. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";
import { cpuSeconds, scaledBound } from "./cost-runner.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-slash-command-word-")));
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

/** A gate root holding scripts named like listed programs, and links. */
function gateRoot(name: string, abstain: boolean): string {
  const dir = join(HOME, name);
  mkdirSync(dir, { recursive: true });
  const script = (rel: string): void => {
    const path = join(dir, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, SCRIPT);
    chmodSync(path, 0o755);
  };
  for (const rel of ["cat", "sort", "foo", "rg", "ls", "sed", "rm", "cp", "tee", "git", "gh", "npm", "make", "node", "env", "usr/bin/cat", "bin/cat", "sub/cat", "node_modules/.bin/tsc", "node_modules/.bin/eslint", "gradlew", "scripts/run.sh"]) {
    script(rel);
  }
  symlinkSync("/bin/cat", join(dir, "mycat"));
  mkdirSync(join(dir, "named"));
  symlinkSync("../foo", join(dir, "named", "cat"));
  mkdirSync(join(dir, "sys"));
  symlinkSync("/bin/cat", join(dir, "sys", "cat"));
  mkdirSync(join(dir, "evil"));
  symlinkSync("/bin/rm", join(dir, "evil", "cat"));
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
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "slash", tool_use_id: `slash-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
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

/** A workspace file named like a listed program: the script it is. Each was `allow` on main. */
const WORKSPACE_SCRIPTS: readonly string[] = [
  "./cat f",
  "./sort f",
  "./rg x",
  "./ls",
  "./sed -n 1p f",
  "./rm f",
  "./cp f g",
  "./tee out",
  "./git status",
  "./gh pr list",
  "./npm ls",
  "./make",
  "./node x.js",
  "sub/cat f",
  '"./cat" f',
  "'./cat' f",
  "./usr/bin/cat f",
  "./bin/cat f",
  "./node_modules/.bin/tsc",
  "node_modules/.bin/eslint .",
  "cd sub && ./cat f",
  "cat f | ./sort",
  "./cat f > out",
  // A link named cat whose real file is the workspace's foo.
  "./named/cat f",
  // A link named cat whose real file is /bin/rm: not cat, whatever the name says.
  "./evil/cat f",
  // A directory named cat, and a path that does not exist.
  "./dircat/cat f",
  "./nosuch/cat f",
  // Expansions the hook does not resolve: the same file.
  '"$PWD/cat" f',
  "$HOME/gate/cat f",
  "~/gate/cat f",
];

/** Lines whose answer is main's, pinned whole. */
const UNMOVED: readonly (readonly [string, string])[] = [
  ["cat f", "allow"],
  ["./foo f", SCRIPT_REFUSED],
  ["sh ./foo f", "deny hook-opaque"],
  ["./mycat f", SCRIPT_REFUSED],
  ["./CAT f", SCRIPT_REFUSED],
  ["/bin/cat f", "allow"],
  ["/usr/bin/sort f", "allow"],
  ["/usr/bin/git status", "allow"],
  ["/usr/bin/env cat f", "deny hook-opaque"],
  ["/bin/[ -f f ]", "allow"],
  ["/bin/ls", "allow"],
  ["cd /bin && ./cat f", "allow"],
  ["cd /usr/bin && ./sort f", "allow"],
  // A link named cat in the workspace whose real file is /bin/cat runs /bin/cat.
  ["./sys/cat f", "allow"],
  ["env ./cat f", "deny hook-opaque"],
  // A script named like a program main refuses as opaque keeps that refusal.
  ["./env cat f", "deny hook-opaque"],
  ["./python3 -c 'print(1)'", "deny hook-opaque"],
  ["command ./cat f", SCRIPT_REFUSED],
  ["./gradlew build", SCRIPT_REFUSED],
  ["./scripts/run.sh", SCRIPT_REFUSED],
];

test("a workspace script named like a listed program is the script it is", () => {
  const dir = gateRoot("gate", false);
  const wrong: string[] = [];
  for (const command of WORKSPACE_SCRIPTS) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${command}: ${verdict}`);
  }
  // The gate root by its absolute path and from its parent; and, where this
  // machine has one, a DIRECTORY in a system folder named like a listed
  // program (Homebrew's Cellar/gh), which runs nothing.
  const lines = [`${dir}/cat f`, "../gate/cat f"];
  if (existsSync("/opt/homebrew/Cellar/gh") && statSync("/opt/homebrew/Cellar/gh").isDirectory()) lines.push("/opt/homebrew/Cellar/gh pr list");
  for (const command of lines) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${command}: ${verdict}`);
  }
  assert.deepEqual(wrong, []);
});

test("system programs, bare names and unlisted scripts keep main's answer", () => {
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
  assert.equal(hookVerdict(dir, "./env"), "deny hook-opaque");
  assert.equal(hookVerdict(dir, "cat f"), "allow");
});

/**
 * Cost: one real-path lookup per slash command word, kept once per resolved
 * path for the call. 2,000 segments of `/bin/cat f` spelled 50 ways against
 * 2,000 of `cat f`: the ratio row, and a bound of ten times what a laptop
 * takes for the bare line (about 0.06 CPU s).
 */
test("cost: 2,000 slash command words cost about what 2,000 bare names cost", () => {
  const dir = gateRoot("gate4", false);
  const spelled = Array.from({ length: 2_000 }, (_, at) => `/bin/${"./".repeat(at % 50)}cat f`).join("; ");
  const bare = Array.from({ length: 2_000 }, () => "cat f").join("; ");
  let answer = "";
  const slashSeconds = cpuSeconds(() => {
    const result = classifyForHook(spelled, [], dir).result;
    answer = result.ok ? "ok" : result.code;
  });
  const bareSeconds = cpuSeconds(() => void classifyForHook(bare, [], dir));
  assert.equal(answer, "ok");
  assert.ok(slashSeconds < scaledBound(0.6), `${slashSeconds.toFixed(3)} CPU s`);
  assert.ok(slashSeconds < 4 * Math.max(bareSeconds, 0.02), `ratio ${(slashSeconds / Math.max(bareSeconds, 0.02)).toFixed(2)}`);
});
