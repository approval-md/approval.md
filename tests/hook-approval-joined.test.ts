/**
 * File tools, read tools and shell searches over the same agent home.
 *
 * Three passes answer for one home: a file tool's call takes the class of every
 * path it names (`hook-file-tool-paths.test.ts`), a write into an agent store
 * takes the class of the tool that writes it (`hook-agent-stores.test.ts`), and
 * a search is judged by the paths it names (`cli-hook-search-paths.test.ts`).
 * Here one home is asked about through each of them, so an answer of one does
 * not hide another's.
 *
 * Everything is synthetic, in a scratch directory; no tool runs.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-joined-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const store = join(scratch, "store");
const home = join(scratch, "home", "agent");
const hermes = join(home, ".hermes");
const put = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x\n", "utf8");
};
for (const file of [".hermes/.env", ".hermes/auth.json", ".hermes/cron/jobs.json", ".hermes/skills/s1/SKILL.md", ".hermes/memories/MEMORY.md", "notes/trip.md"]) put(join(home, file));
mkdirSync(store, { recursive: true });

function runCli(args: string[], input = ""): { code: number; text: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: store, APPROVAL_HERMES_HOME: hermes, APPROVAL_AGENT_HOME: home };
  for (const name of ["HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "APPROVAL_HUMAN"]) delete env[name];
  const run = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd: store, encoding: "utf8", env, input });
  assert.equal(run.error, undefined, String(run.error));
  return { code: run.status ?? -1, text: `${run.stdout}${run.stderr}` };
}

const HELD = ["account.credential", "policy.core", "cron.manage", "skill.manage"];
writeFileSync(
  join(store, "APPROVAL.md"),
  ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: autonomous", '  approval_ttl: "1h"', "  on_expiry: reject", "classes:", ...HELD.map((cls) => `  ${cls}: { autonomy: human-only }`), "```", ""].join("\n"),
  "utf8",
);
const attested = runCli(["policy", "attest", "--as", "human:alice"]);
assert.equal(attested.code, 0, attested.text);

let counter = 0;
/** `allow`, or the class or code the refusal names. */
function answer(tool: string, toolInput: Record<string, unknown>): string {
  counter += 1;
  const id = `t-${String(counter)}`;
  const run = runCli(
    ["hook", "hermes", "--as", "agent:hermes"],
    JSON.stringify({ hook_event_name: "pre_tool_call", session_id: id, tool_use_id: id, cwd: hermes, profile: "default", extra: {}, tool_name: tool, tool_input: toolInput }),
  );
  if (run.code === 0) return "allow";
  return /class ([a-z_.]+[a-z]) resolves to human-only/u.exec(run.text)?.[1] ?? /"message":"([a-z-]+)/u.exec(run.text)?.[1] ?? run.text;
}
const shell = (command: string): string => answer("terminal", { command, workdir: hermes });
const patched = (path: string, ...lines: string[]): string => answer("patch", { path, patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });

const notes = join(home, "notes", "trip.md");
const secret = join(hermes, ".env");
const jobs = join(hermes, "cron", "jobs.json");
const skill = join(hermes, "skills", "s1", "SKILL.md");

test("one credential file is held through a file tool, a patch text, a read tool and a search", () => {
  assert.equal(answer("write_file", { path: secret, content: "x" }), "policy.core");
  assert.equal(answer("write_file", { path: notes, file_path: secret, content: "x" }), "policy.core");
  assert.equal(patched(notes, `*** Update File: ${secret}`, "@@", "-x", "+y"), "policy.core");
  assert.equal(patched(notes, `*** Move File: ${secret} -> ${notes}`), "policy.core");
  assert.equal(answer("read_file", { path: secret }), "account.credential");
  assert.equal(answer("search_files", { path: hermes, pattern: "x" }), "account.credential");
  assert.equal(answer("search_files", { path: home, pattern: "x" }), "account.credential");
  for (const command of ["grep x .env", `grep x ${notes} .env`, "grep -r x .", "grep -r x ~", "rg x"]) assert.equal(shell(command), "account.credential", command);
});

test("an agent store is searched as a named path, and written as its tool writes it", () => {
  assert.equal(shell("grep name skills/s1/SKILL.md"), "allow");
  assert.equal(shell("grep -rn name ~/.hermes/skills"), "allow");
  assert.equal(shell("grep -c x cron/jobs.json"), "allow");
  assert.equal(answer("write_file", { path: jobs, content: "x" }), "cron.manage");
  assert.equal(answer("write_file", { path: skill, content: "x" }), "skill.manage");
  assert.equal(patched(notes, `*** Update File: ${jobs}`, "@@", "-x", "+y"), "cron.manage");
  assert.equal(patched(notes, `*** Move File: ${notes} -> ${skill}`), "skill.manage");
  // A search that names its path still answers for where its output goes.
  assert.equal(shell("grep x notes.md > cron/jobs.json"), "cron.manage");
  assert.equal(shell("grep x ~/notes/trip.md | tee skills/s1/SKILL.md"), "skill.manage");
  assert.equal(shell("find skills -name '*.md' -delete"), "account.credential");
});

test("a line with a search and a store write is judged for both", () => {
  assert.equal(shell("grep -r x . > cron/jobs.json"), "account.credential");
  assert.equal(shell("grep x .env | tee cron/jobs.json"), "account.credential");
  assert.equal(shell("grep x ~/notes/trip.md > .env"), "policy.core");
});

test("ordinary files stay ordinary through each", () => {
  assert.equal(answer("write_file", { path: notes, content: "x" }), "allow");
  assert.equal(patched(notes, `*** Update File: ${notes}`, "@@", "-x", "+y"), "allow");
  assert.equal(answer("read_file", { path: notes }), "allow");
  assert.equal(answer("search_files", { path: dirname(notes), pattern: "x" }), "allow");
  assert.equal(shell("grep x ~/notes/trip.md"), "allow");
  assert.equal(shell("grep -i x memories/MEMORY.md"), "allow");
});
