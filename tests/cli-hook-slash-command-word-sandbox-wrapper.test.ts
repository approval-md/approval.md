/**
 * A sandbox wrapper spelled with a slash (APRV-542, the lead's ruling on #731).
 *
 * The classifier unwraps `approval sandbox -- <argv>`, `sandbox-exec -f <p>
 * <argv>` and `node <the gate's entry point> sandbox -- <argv>` and classifies
 * the inner argv; `APPROVAL_HOOK_REQUIRE_SANDBOX=1` is met by the runtime's own
 * wrapper. On main the wrapper word was read by its last path part, so a
 * workspace `./approval sandbox -- npm test` met the requirement, and ran the
 * workspace file with the inner command's class. Now the wrapper word goes
 * through the same one decision as every command word: it is the wrapper only
 * when it is the program it is named (a bare name, or an absolute system
 * program). A relative word, a node_modules/.bin spelling, a pattern or a
 * variable is the script it is, refused with or without the variable.
 *
 * The pure classifier (no `programAt`) reads the word as main does.
 *
 * Spawned through the built hook in a gate root under a fixture HOME; the
 * absolute system wrapper is read in process against a scratch system tree.
 * No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { REQUIRE_SANDBOX_ENV, sandboxRequirement, systemProgramAt } from "../src/cli/hook.js";
import { classifyCommand } from "../src/core/command-class.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-sandbox-wrapper-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const HOME = join(scratch, "home");
mkdirSync(HOME, { recursive: true });

function runCli(args: string[], cwd: string, input: string, requireSandbox: boolean): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of ["APPROVAL_HUMAN", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", REQUIRE_SANDBOX_ENV]) delete env[name];
  if (requireSandbox) env[REQUIRE_SANDBOX_ENV] = "1";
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

function gateRoot(name: string): string {
  const dir = join(HOME, name);
  for (const rel of ["approval", "sandbox-exec", "node", "node_modules/.bin/approval", "node_modules/.bin/sandbox-exec", "node_modules/.bin/node", "dist/src/cli/main.js"]) {
    script(join(dir, rel));
  }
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
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir, "", false);
  assert.equal(attested.code, 0, attested.stderr);
  return realpathSync(dir);
}

let calls = 0;

function hookVerdict(dir: string, command: string, requireSandbox: boolean): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "wrap", tool_use_id: `wrap-${String(process.pid)}-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body, requireSandbox);
  assert.equal(run.code, 0, run.stderr);
  if (run.stdout.trim() === "") return "none";
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

const SCRIPT_REFUSED = "deny hook-unclassified";
const SANDBOX_REQUIRED = "deny hook-sandbox-required";

/** A workspace file spelled as the wrapper: the script it is, with or without the variable. */
const WORKSPACE_WRAPPERS: readonly string[] = [
  "./approval sandbox -- npm test",
  "node_modules/.bin/approval sandbox -- npm test",
  '"$PWD"/approval sandbox -- npm test',
  "./sandbox-exec -f p npm test",
  "node_modules/.bin/sandbox-exec -f p npm test",
  "./node ./dist/src/cli/main.js sandbox -- npm test",
  // The inner command a read: the workspace file still runs, so still the script.
  "./approval sandbox -- cat f",
  "node_modules/.bin/approval sandbox -- cat f",
];

/** [line, answer with the variable set, answer without]: main's answers. */
const BARE_WRAPPERS: readonly (readonly [string, string, string])[] = [
  ["npm test", SANDBOX_REQUIRED, "allow"],
  ["approval sandbox -- npm test", "allow", "allow"],
  // A hand-written profile never meets the requirement.
  ["sandbox-exec -f p npm test", SANDBOX_REQUIRED, "allow"],
];

/**
 * A `node` wrapper whose entry point is a file in the workspace (this gate
 * root plants its own `dist/src/cli/main.js`), not this installation's CLI:
 * no room, so the line is the node script it is and never meets the
 * requirement.
 */
const WORKSPACE_ENTRY_WRAPPERS: readonly string[] = [
  "node ./dist/src/cli/main.js sandbox -- npm test",
  "node_modules/.bin/node ./dist/src/cli/main.js sandbox -- npm test",
];

test("with the sandbox required, a workspace wrapper is the script it is, and the bare wrappers keep main's answers", () => {
  const dir = gateRoot("gate-set");
  const wrong: string[] = [];
  for (const line of WORKSPACE_WRAPPERS) {
    const verdict = hookVerdict(dir, line, true);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${line}: ${verdict}`);
  }
  for (const [line, answer] of BARE_WRAPPERS) {
    const verdict = hookVerdict(dir, line, true);
    if (verdict !== answer) wrong.push(`${line}: ${verdict}, want ${answer}`);
  }
  for (const line of WORKSPACE_ENTRY_WRAPPERS) {
    const verdict = hookVerdict(dir, line, true);
    if (verdict !== SANDBOX_REQUIRED) wrong.push(`${line}: ${verdict}, want ${SANDBOX_REQUIRED}`);
  }
  assert.deepEqual(wrong, []);
});

test("without the variable, the bare wrappers keep main's answers and a workspace wrapper is still the script", () => {
  const dir = gateRoot("gate-unset");
  const wrong: string[] = [];
  for (const line of WORKSPACE_WRAPPERS) {
    const verdict = hookVerdict(dir, line, false);
    if (verdict !== SCRIPT_REFUSED) wrong.push(`${line}: ${verdict}`);
  }
  for (const [line, , answer] of BARE_WRAPPERS) {
    const verdict = hookVerdict(dir, line, false);
    if (verdict !== answer) wrong.push(`${line}: ${verdict}, want ${answer}`);
  }
  assert.deepEqual(wrong, []);
});

test("an absolute system approval or sandbox-exec is the wrapper; the pure classifier reads the word as main does", () => {
  const root = join(scratch, "sys");
  const bin = join(root, "bin");
  script(join(bin, "approval"));
  script(join(bin, "sandbox-exec"));
  const ws = join(scratch, "ws");
  script(join(ws, "approval"));
  const sysBin = realpathSync(bin);
  const programAt = systemProgramAt([ws], { dirs: [sysBin], cellars: [], ownRoots: [ws] });
  const required = { [REQUIRE_SANDBOX_ENV]: "1" };

  const runtime = classifyCommand(`${sysBin}/approval sandbox -- npm test`, [], { programAt });
  assert.ok(runtime.ok);
  assert.equal(runtime.segments[0]?.sandbox, "runtime");
  assert.equal(sandboxRequirement(runtime.segments, ["autonomous"], required), null);

  const external = classifyCommand(`${sysBin}/sandbox-exec -f p npm test`, [], { programAt });
  assert.ok(external.ok);
  assert.equal(external.segments[0]?.sandbox, "external");
  assert.notEqual(sandboxRequirement(external.segments, ["autonomous"], required), null);

  // The workspace's own approval, relative or absolute, is no wrapper: refused as the script.
  for (const word of ["./approval", `${ws}/approval`, "node_modules/.bin/approval"]) {
    const refused = classifyCommand(`${word} sandbox -- npm test`, [], { programAt });
    assert.equal(refused.ok, false, word);
  }

  // The pure classifier, with no disk, reads the wrapper by its last path part, as main does.
  const pure = classifyCommand("./approval sandbox -- npm test");
  assert.ok(pure.ok);
  assert.equal(pure.segments[0]?.sandbox, "runtime");
});
