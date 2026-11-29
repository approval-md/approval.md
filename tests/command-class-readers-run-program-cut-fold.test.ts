/**
 * The fold of claude-plan@2's read of the cut #721 (READ-APRV721-27e0e41f,
 * L67599): HOLDS 0M/3S/7N.
 *
 * S1: the npm reader refused every option of unknown arity before the
 * subcommand or verb, so `pnpm -r ls`, `npm --silent ls` and `npm -ws ls`
 * (main: `read.shell npm-list`) were refused. Now each option word is read by
 * how many words it takes, from npm's and pnpm's own option tables
 * (src/core/reader-option-arity.ts), and an option whose arity is not known is
 * read both ways. Every word that some reading makes the subcommand must be
 * `ls` or `list`, `config` with a verb that only reads (under every reading),
 * or `help` without a viewer: `npm --tag ls exec ./x` ran `./x` on npm 11.19.1
 * (`--tag` took `ls`), so a reading that reaches any other subcommand is
 * refused too, not only `config` and `help`. A Boolean given `=value` leaves
 * the value a positional (`npm config --json=edit get` ran the editor).
 *
 * S2: `git grep`, `rg` and `sort` read every word as an option. Now the value
 * of an option that takes one is not an option (`git grep -e -O2`,
 * `rg -e --pre`, `sort -t --compress-program=x`), and no word after `--` is one
 * (git grep also stops at its first non-option and at `--end-of-options`).
 *
 * S3: `git ls-remote -u` is no option of git 2.50.1 (`unknown switch u`, rc
 * 129, no marker ran): its rows return to main's answer. N4: `npm help
 * --browser=<prog>` alone is refused (it killed no mutant before).
 *
 * Pure classifier and the built hook (`hook claude-code`, spawned) under a
 * policy whose default and `read.*` are autonomous. No line is run.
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-readers-cut-fold-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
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

const NPM_LIST = "read.shell npm-list";
const GIT_READ = "read.shell git-read";
const READ_SHELL = "read.shell read-shell";

/** Lines whose answer is main's again (S1, S2, S3), pinned whole. */
const MAIN: readonly (readonly [string, string])[] = [
  // S1: plan's lines.
  ["pnpm -r ls", NPM_LIST],
  ["pnpm -r list --depth 0", NPM_LIST],
  ["pnpm --recursive ls", NPM_LIST],
  ["npm --silent ls", NPM_LIST],
  ["npm -s ls", NPM_LIST],
  ["npm --no-color ls", NPM_LIST],
  ["npm --offline ls", NPM_LIST],
  ["npm -ws ls", NPM_LIST],
  ["npm --workspaces ls", NPM_LIST],
  ["yarn --silent list", NPM_LIST],
  // S1: everyday lines.
  ["npm ls --all", NPM_LIST],
  ["npm --json ls", NPM_LIST],
  ["npm -g ls --depth 0", NPM_LIST],
  ["npm --global --json ls", NPM_LIST],
  ["npm -gl ls", NPM_LIST],
  ["npm --prefer-offline ls", NPM_LIST],
  ["npm --json config get registry", NPM_LIST],
  ["npm --json config list", NPM_LIST],
  ["npm config --json get registry", NPM_LIST],
  ["npm config -- get edit", NPM_LIST],
  ["npm --tag ls", NPM_LIST],
  // A Boolean given `=value` leaves the value a positional: `npm config ls edit` reads.
  ["npm --json=config ls edit", NPM_LIST],
  ["pnpm -r --json ls", NPM_LIST],
  ["pnpm --json ls --depth 0", NPM_LIST],
  ["yarn --json list", NPM_LIST],
  ["yarn list", NPM_LIST],
  ["bun list", NPM_LIST],
  // S2: the value of an option, and the words after `--`.
  ["git grep -n -e -O2 Makefile", GIT_READ],
  ["git grep -e -O2 .", GIT_READ],
  ["git grep -n -- -O2", GIT_READ],
  ["git grep -- -O", GIT_READ],
  ["git grep -m 1 -e -O2 .", GIT_READ],
  ["git grep -f -O2 .", GIT_READ],
  ["git grep pat -O./x", GIT_READ],
  ["git grep -e pat --end-of-options -O./x", GIT_READ],
  ["rg -n -- --pre src", READ_SHELL],
  ["rg -e --pre src", READ_SHELL],
  ["rg -- --pre ./x", READ_SHELL],
  ["rg -- --pre f", READ_SHELL],
  ["rg -e --pre=./x f", READ_SHELL],
  ["rg -g --pre=./x pat f", READ_SHELL],
  ["rg --regexp --pre f", READ_SHELL],
  ["rg pat -- --pre", READ_SHELL],
  ["rg -e --hostname-bin f", READ_SHELL],
  ["sort -t --compress-program=./x f", READ_SHELL],
  ["sort -- --compress-program=./x", READ_SHELL],
  ["sort -o --compress-program f", READ_SHELL],
  // A long option by prefix (the automated read of 250b0b15): getopt and git take a prefix, rg does not.
  ["sort -o out -- f", READ_SHELL],
  ["sort --output=out f", READ_SHELL],
  ["sort --ou=out f", READ_SHELL],
  ["sort --output out -- --compress-program=./x", READ_SHELL],
  ["git grep -e x -- path", GIT_READ],
  ["git grep --max-depth 1 -e x -- path", GIT_READ],
  ["rg --regex -- --pre f", READ_SHELL],
  // S3: ls-remote has no -u.
  ["git ls-remote -u ./x origin", "read.vcs.remote git-remote-read"],
  ["git ls-remote -u./x origin", "read.vcs.remote git-remote-read"],
  ["git ls-remote -qu./x origin", "read.vcs.remote git-remote-read"],
];

/**
 * Everyday lines main already refuses: the table reads the first word that is
 * no option as the subcommand (`warn`, `app`, `.`), which no row holds. Pinned
 * as main's answer: this fold moves no line that main refuses.
 */
const MAIN_REFUSED: readonly string[] = [
  "npm --loglevel warn ls",
  "pnpm --filter app ls",
  "pnpm -F app list",
  "pnpm --dir . ls",
  "yarn --cwd app list",
];

/** Lines that still run a program, or may: refused as opaque. */
const REFUSED: readonly string[] = [
  // S1: a reading where an option takes the next word reaches a subcommand that runs one.
  "npm config --tag get edit",
  "npm config --registry list edit",
  "npm --registry help config edit",
  "npm --tag help config edit",
  "npm --tag ls exec ./x",
  "npm --tag ls c edit",
  "npm --tag ls --json exec ./x",
  "npm -w ls config edit",
  "npm config --browser get edit",
  "npm config --color edit get",
  "npm config --json=edit get",
  "npm config --tag -- edit",
  "npm config --x get edit",
  "pnpm --filter ls exec ./x",
  "pnpm config --location get edit",
  "pnpm config --tag get edit",
  "yarn config --tag get edit",
  "bun config --tag get edit",
  "bun --silent ls exec ./x",
  // S2: the option is an option.
  "git grep -O./x pat",
  "git grep --max-count 1 -O./x pat",
  "git grep -m1 -O./x pat",
  "git grep -e pat -O./x",
  "git grep -nO2 pat",
  "git grep '(' -e a ')' -O./x",
  "git grep -e a --and -e b -O./x",
  "git grep -C 2 -O./x pat",
  "git -P grep -O./x pat",
  "rg --pre ./x pat",
  "rg pat f --pre ./x",
  "rg -g x --pre ./x pat",
  "rg -e a --pre=./x f",
  "rg pat --hostname-bin ./x",
  "rg -ne a --pre ./x f",
  "sort f --compress-program ./x",
  "sort -o -- --compress-program=./x f",
  "sort -k1 --compress-program ./x f",
  "sort -t, --compress-program=./x f",
  "sort --output out --compress-program=./x f",
  // A value option given by prefix takes the next word, `--` included (GNU sort 9.7 ran the
  // marker for `--ou -- --compress-program=./x`; git 2.50.1 for `--max-d 1 -O./x`).
  "sort --ou -- --compress-program=./x f",
  "sort --temp -- --compress-program=./x f",
  "sort --field-sep -- --compress-program=./x f",
  "sort --k 1 --compress-program ./x f",
  "sort --key -- --compress-program ./x f",
  "git grep --max-d 1 -O./x pat",
  "git grep --max-c 1 -O./x pat",
  "git grep --cont 1 -O./x pat",
  "git grep --thr 1 -O./x pat",
  "rg --regexp -- --pre ./x f",
  // git grep stops at its first operand: a long option it may not know is read as taking the next word too.
  "git grep --frobnicate 1 -O./x pat",
  // yarn and bun: `--` before the subcommand is no measured end (bun -- ls ran the package
  // script "ls"; yarn -- list ran yarn's install), and yarn with no subcommand installs
  // (its preinstall script ran for yarn --silent).
  "yarn -- list",
  "bun -- ls",
  "yarn --frobnicate list",
  // yarn ls and bun ls run the package script named ls (yarn 1.22.22, bun 1.4.2 ran it).
  "yarn ls",
  "bun ls",
  // S3: the long form stays.
  "git ls-remote --upload-pack=./x origin",
  // N4: --browser alone names the program npm help opens.
  "npm help --browser=./x install",
  // N2 (in part): nopt takes the viewer with one dash, or a prefix.
  "npm help -viewer=browser install",
  "npm help --view=browser install",
];

for (const [command, expected] of MAIN) {
  test(`main's answer: ${command}`, () => {
    assert.equal(answer(command), expected, command);
  });
}

for (const command of MAIN_REFUSED) {
  test(`main refuses it too: ${command}`, () => {
    assert.equal(answer(command), "refused unclassified", command);
  });
}

for (const command of REFUSED) {
  test(`refused: ${command}`, () => {
    assert.equal(answer(command), "refused opaque", command);
  });
}

/**
 * The real-npm matrix (npm 11.19.1, `npm --editor=<marker> config <option>
 * {get|list} edit`): the marker ran for none of these options that take no
 * value, and for every option below that takes one (or would have, but for
 * the word `get`). Each first set answers as main; each second is refused.
 */
const NPM_NO_VALUE: readonly string[] = [
  "--all", "--allow-same-version", "--allow-scripts-pending", "--allow-scripts-pin", "--audit",
  "--bin-links", "--bypass-2fa", "--commit-hooks", "--dangerously-allow-all-scripts", "--description",
  "--dev", "--diff-ignore-all-space", "--diff-name-only", "--diff-no-prefix", "--diff-text", "--dry-run",
  "--engine-strict", "--expect-results", "--force", "--foreground-scripts", "--format-package-lock",
  "--fund", "--git-tag-version", "--global", "--global-style", "--if-present", "--ignore-scripts",
  "--include-attestations", "--include-staged", "--include-workspace-root", "--init-private",
  "--install-links", "--json", "--legacy-bundling", "--legacy-peer-deps", "--link", "--long", "--offline",
  "--omit-lockfile-registry-resolved", "--optional", "--package-lock", "--package-lock-only",
  "--packages-all", "--parseable", "--prefer-dedupe", "--prefer-offline", "--prefer-online", "--production",
  "--progress", "--provenance", "--read-only", "--rebuild-bundle", "--save", "--save-bundle", "--save-dev",
  "--save-exact", "--save-optional", "--save-peer", "--save-prod", "--shrinkwrap", "--sign-git-commit",
  "--sign-git-tag", "--strict-allow-scripts", "--strict-peer-deps", "--strict-ssl", "--timing", "--unicode",
  "--update-notifier", "--usage", "--version", "--versions", "--workspaces", "--workspaces-update", "--yes",
  "-?", "-B", "-D", "-E", "-H", "-O", "-P", "-S", "-a", "-d", "-dd", "-ddd", "-desc", "-f", "-g", "-h",
  "-help", "-iwr", "-l", "-local", "-n", "-no", "-p", "-porcelain", "-q", "-quiet", "-readonly", "-s",
  "-silent", "-v", "-verbose", "-ws", "-y",
];

const NPM_VALUE: readonly string[] = [
  "--_auth", "--access", "--allow-directory", "--allow-file", "--allow-git", "--allow-remote",
  "--allow-scripts", "--also", "--audit-level", "--auth-type", "--before", "--browser", "--ca", "--cache",
  "--cache-max", "--cache-min", "--cafile", "--call", "--cert", "--cidr", "--color", "--cpu", "--depth",
  "--diff", "--diff-dst-prefix", "--diff-src-prefix", "--diff-unified", "--editor", "--expect-result-count",
  "--expires", "--fetch-retries", "--fetch-retry-factor", "--fetch-retry-maxtimeout",
  "--fetch-retry-mintimeout", "--fetch-timeout", "--git", "--globalconfig", "--heading", "--https-proxy",
  "--include", "--init-author-email", "--init-author-name", "--init-author-url", "--init-license",
  "--init-module", "--init-type", "--init-version", "--init.author.email", "--init.author.name",
  "--init.author.url", "--init.license", "--init.module", "--init.version", "--install-strategy", "--key",
  "--libc", "--local-address", "--location", "--lockfile-version", "--loglevel", "--logs-dir", "--logs-max",
  "--maxsockets", "--message", "--min-release-age", "--min-release-age-exclude", "--name", "--node-gyp",
  "--node-options", "--noproxy", "--omit", "--only", "--orgs", "--orgs-permission", "--os", "--otp",
  "--pack-destination", "--package", "--packages", "--packages-and-scopes-permission", "--password",
  "--prefix", "--preid", "--provenance-file", "--proxy", "--registry", "--replace-registry-host",
  "--save-prefix", "--sbom-format", "--sbom-type", "--scope", "--scopes", "--script-shell",
  "--searchexclude", "--searchlimit", "--searchopts", "--searchstaleness", "--shell", "--tag",
  "--tag-version-prefix", "--token-description", "--umask", "--user-agent", "--userconfig", "--viewer",
  "--which", "--workspace", "-C", "-L", "-c", "-enjoy-by", "-m", "-reg", "-w",
];

test("the npm matrix: no-value options before the verb answer as main", () => {
  const wrong: string[] = [];
  for (const option of NPM_NO_VALUE) {
    for (const verb of ["get", "list"]) {
      const command = `npm config '${option}' ${verb} edit`;
      if (answer(command) !== NPM_LIST) wrong.push(`${command}: ${answer(command)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("the npm matrix: every value option before the verb is refused", () => {
  const wrong: string[] = [];
  for (const option of NPM_VALUE) {
    for (const verb of ["get", "list"]) {
      const command = `npm config '${option}' ${verb} edit`;
      if (answer(command) !== "refused opaque") wrong.push(`${command}: ${answer(command)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("each refusal says which reading refused it", () => {
  assert.match(reason("npm --tag ls exec ./x"), /may be exec/u);
  assert.match(reason("npm config --tag get edit"), /config edit runs the editor/u);
  assert.match(reason("rg pat f --pre ./x"), /rg --pre/u);
  assert.match(reason("sort f --compress-program ./x"), /compress-program/u);
});

/** A line whose options branch at every word: the reading stays bounded. */
test("cost: 30,000 options of unknown arity before the subcommand", () => {
  const started = process.cpuUsage();
  const result = answer(`npm ${"--x ls ".repeat(15_000)}ls`);
  const used = process.cpuUsage(started);
  assert.equal(result, "refused opaque");
  assert.ok((used.user + used.system) / 1e6 < 3, `${String((used.user + used.system) / 1e6)} CPU s`);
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
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "rrp-cut-fold", tool_use_id: `rrpc-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body);
  assert.equal(run.code, 0, run.stderr);
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

test("the built hook allows main's reads and refuses each line that runs a program", () => {
  const dir = gateRoot();
  const wrong: string[] = [];
  for (const [command] of MAIN) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "allow") wrong.push(`${command}: ${verdict}, expected allow`);
  }
  for (const command of MAIN_REFUSED) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-unclassified") wrong.push(`${command}: ${verdict}, expected deny hook-unclassified`);
  }
  for (const command of REFUSED) {
    const verdict = hookVerdict(dir, command);
    if (verdict !== "deny hook-opaque") wrong.push(`${command}: ${verdict}, expected deny hook-opaque`);
  }
  assert.deepEqual(wrong, []);
});
