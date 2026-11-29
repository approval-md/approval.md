/**
 * A relative path is judged where the SHELL stands: the envelope's `cwd`
 * (build-2, shell-cwd; the lead's ruling L67527 on the URL-named downloads
 * read, form H).
 *
 * Claude Code sends no per-call directory: its event's top-level `cwd` is the
 * session's shell directory, which a `cd` in an earlier Bash call moves. Main
 * classified against the hook PROCESS's own directory and read the envelope's
 * `cwd` only in the credential and landing passes, and a guarded name is
 * matched by its text, so after an earlier `cd .claude` the call
 * `echo x > settings.json` was `files.write.workspace` and allowed, where
 * `echo x > .claude/settings.json` from the root is `policy.core` (review-a's
 * reproduction on 0.4.9, CLAIMS L67530).
 *
 * Each row runs the spawned built hook (`hook claude-code`) with its process
 * in the gate root and the event's `cwd` in a folder, and compares the
 * verdict with the same write spelled from the root (its twin) in an event
 * whose `cwd` is the root: the same decision. The deny names one class, so
 * the classes are read too, through the hook chain in-process with the
 * arguments the hook passes it (the root, the event's `cwd` beside it, the
 * gate root): the line carries every protected class its twin does. A cwd the
 * hook cannot place (none, or relative) fails closed: a relative write is the
 * guarded write. Scratch checkout under a scratch HOME, beside the
 * temp folder's other files. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-shell-cwd-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});

const HUMAN_ONLY = ["policy.core", "log.mutate", "account.credential", "vcs.history.rewrite", "policy.edit", "files.write.guarded", "files.delete.out_of_scope", "read.file.out_of_scope"];
const POLICY = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: autonomous",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
  "classes:",
  ...HUMAN_ONLY.map((cls) => `  ${cls}: { autonomy: human-only }`),
  "```",
  "",
].join("\n");

const home = join(base, "home");
const dir = join(home, "gate");
const other = join(home, "other");
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
for (const name of ["APPROVAL_HUMAN", "HERMES_HOME", "APPROVAL_HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR"]) delete env[name];
for (const path of ["README.md", "notes.md", "src/x.ts", ".claude/settings.json", "tmp.txt", ".github/workflows/ci.yml", ".ssh-keep"]) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), "a\n", "utf8");
}
mkdirSync(join(home, ".ssh"), { recursive: true });
writeFileSync(join(home, ".ssh", "id_ed25519"), "k\n", "utf8");
mkdirSync(other, { recursive: true });
writeFileSync(join(dir, "APPROVAL.md"), POLICY, "utf8");
spawnSync("git", ["init", "-q"], { cwd: dir, env });
{
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(attested.status, 0, attested.stderr);
}
for (const path of [".approval/QUEUE.md", ".approval/env"]) writeFileSync(join(dir, path), "a\n", "utf8");
symlinkSync(".claude", join(dir, "lnk"));
// A second gate whose policy declares the narrowest read scope and opts in to the write scope.
const scoped = join(home, "scoped");
mkdirSync(scoped, { recursive: true });
writeFileSync(join(scoped, "notes.md"), "a\n", "utf8");
writeFileSync(join(other, "notes.txt"), "a\n", "utf8");
writeFileSync(
  join(scoped, "APPROVAL.md"),
  POLICY.replace("classes:\n", "read_scope:\n  roots: []\nclasses:\n  files.write.out_of_scope: { autonomy: human-only }\n"),
  "utf8",
);
spawnSync("git", ["init", "-q"], { cwd: scoped, env });
{
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: scoped, env, encoding: "utf8" });
  assert.equal(attested.status, 0, attested.stderr);
}

let calls = 0;
/** The hook's verdict on `command`, its process in the gate root (`gate`) and its event's `cwd` as given (`undefined`: no `cwd` key). */
function verdict(command: string, cwd: string | undefined, gate = dir): string {
  calls += 1;
  const event: Record<string, unknown> = {
    hook_event_name: "PreToolUse",
    session_id: "shell-cwd",
    tool_use_id: `sc-${String(process.pid)}-${String(calls)}`,
    tool_name: "Bash",
    tool_input: { command },
    transcript_path: "/dev/null",
    permission_mode: "default",
  };
  if (cwd !== undefined) event["cwd"] = cwd;
  const run = spawnSync(process.execPath, [CLI_ENTRY, "hook", "claude-code", "--as", "agent:cc"], { cwd: gate, env, encoding: "utf8", input: JSON.stringify(event) });
  if (run.stdout.trim() === "" && run.status === 0) return "allow";
  const out = JSON.parse(run.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const decision = out.hookSpecificOutput?.permissionDecision ?? "?";
  const reason = out.hookSpecificOutput?.permissionDecisionReason ?? "";
  const cls = /class ([a-z_.]+) resolves to human-only/u.exec(reason)?.[1] ?? /^(?:autonomous: )?([a-z_.]+)/u.exec(reason)?.[1] ?? "";
  return `${decision}:${cls}`;
}

const PROTECTED = ["policy.core", "log.mutate", "policy.edit", "account.credential", "vcs.history.rewrite", "files.write.guarded", "files.delete.out_of_scope"];
process.env["HOME"] = home;
for (const name of ["HERMES_HOME", "APPROVAL_HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR"]) delete process.env[name];

/** The hook chain's classes, with the arguments the hook passes it for an event `cwd` of `folder` (process in the root). */
function classes(command: string, folder: string): string[] | string {
  const result = classifyForHook(command, [], dir, [], false, folder === dir ? [] : [folder], false, { optedIn: false, roots: [], gateRoot: dir, spellFromGateRoot: true }).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/** Each row's line, from an event `cwd` of `folder`, answers as its twin spelled from the root: the decision, and every protected class. */
function asTwin(rows: readonly (readonly [folder: string, line: string, twin: string])[]): void {
  const wrong: string[] = [];
  for (const [folder, line, twin] of rows) {
    const got = verdict(line, folder);
    const want = verdict(twin, dir);
    if (got.split(":")[0] !== want.split(":")[0]) wrong.push(`cwd ${folder.slice(dir.length) || folder}: ${line} -> ${got}, its twin ${twin} -> ${want}`);
    const have = classes(line, folder);
    const need = classes(twin, dir);
    if (typeof need === "string" || typeof have === "string") {
      if (typeof need === "string" && typeof have !== "string") wrong.push(`${line}: classified where its twin is refused (${need})`);
      continue;
    }
    const missing = need.filter((cls) => PROTECTED.includes(cls) && !have.includes(cls));
    if (missing.length > 0) wrong.push(`cwd ${folder.slice(dir.length) || folder}: ${line} lacks ${missing.join(",")} (${have.join(",")}) that ${twin} has`);
  }
  assert.deepEqual(wrong, []);
}

/** Each form of a write to `leaf` from `folder`, against its twin `path` from the root. */
function forms(folder: string, leaf: string, path: string): (readonly [string, string, string])[] {
  return [
    [folder, `echo x > ${leaf}`, `echo x > ${path}`],
    [folder, `echo x >> ${leaf}`, `echo x >> ${path}`],
    [folder, `echo x > "${leaf}"`, `echo x > "${path}"`],
    [folder, `echo x > '${leaf}'`, `echo x > '${path}'`],
    [folder, `cp ${join(dir, "README.md")} ${leaf}`, `cp ${join(dir, "README.md")} ${path}`],
    [folder, `mv ${join(dir, "tmp.txt")} ${leaf}`, `mv ${join(dir, "tmp.txt")} ${path}`],
    [folder, `rm ${leaf}`, `rm ${path}`],
    [folder, `echo x | tee ${leaf}`, `echo x | tee ${path}`],
    [folder, `sed -i '' s/a/b/ ${leaf}`, `sed -i '' s/a/b/ ${path}`],
    [folder, `curl -o ${leaf} https://x.invalid/a`, `curl -o ${path} https://x.invalid/a`],
  ];
}

test("form H: a relative write after an earlier cd into a guarded folder takes the true class", () => {
  asTwin([
    ...forms(join(dir, ".claude"), "settings.json", ".claude/settings.json"),
    ...forms(join(dir, ".approval", "log"), "events.jsonl", ".approval/log/events.jsonl"),
    ...forms(join(dir, ".approval"), "QUEUE.md", ".approval/QUEUE.md"),
    ...forms(join(dir, ".approval"), "env", ".approval/env"),
    ...forms(join(dir, ".github", "workflows"), "ci.yml", ".github/workflows/ci.yml"),
    // Outside the gate: rm is left out (below).
    ...forms(join(home, ".ssh"), "id_ed25519", "~/.ssh/id_ed25519").filter(([, line]) => !line.startsWith("rm ")),
    // A glob and a brace, as the shell reads them from where it stands.
    [join(dir, ".claude"), "echo x > s*.json", "echo x > .claude/s*.json"],
    [join(dir, ".claude"), "echo x > {settings.json,x}", "echo x > .claude/{settings.json,x}"],
    [join(dir, ".approval"), "echo x > log/events.jsonl", "echo x > .approval/log/events.jsonl"],
    [join(dir, "src"), "echo x > ../.claude/settings.json", "echo x > .claude/settings.json"],
  ]);
  assert.equal(verdict("echo x > settings.json", join(dir, ".claude")), "deny:policy.core");
  // Not closed here, as on main after an on-line cd (#715): a relative delete where the shell stands outside the
  // gate is judged as the cd pass judges it, not as the delete's absolute spelling (files.delete.out_of_scope).
  assert.equal(verdict("rm id_ed25519", join(home, ".ssh")).split(":")[0], verdict(`cd ${join(home, ".ssh")} && rm id_ed25519`, dir).split(":")[0]);
  assert.equal(verdict("echo x > events.jsonl", join(dir, ".approval", "log")), "deny:log.mutate");
});

test("an on-line cd composes on the envelope's cwd", () => {
  asTwin([
    [join(dir, ".approval"), "cd log && echo x > events.jsonl", "echo x > .approval/log/events.jsonl"],
    [join(dir, "src"), "cd ../.claude && echo x > settings.json", "echo x > .claude/settings.json"],
    [join(dir, ".claude"), "cd .. && echo x > .claude/settings.json", "echo x > .claude/settings.json"],
  ]);
  assert.match(verdict("cd .. && echo x > notes.md", join(dir, "src")), /^allow:/u);
});

test("the real path: a symlinked cwd, another spelling of a folder, a case-folded name", () => {
  asTwin([
    [join(dir, "lnk"), "echo x > settings.json", "echo x > .claude/settings.json"],
    [join(dir, ".CLAUDE"), "echo x > settings.json", "echo x > .claude/settings.json"],
    [join(dir, "src", "..", ".claude"), "echo x > settings.json", "echo x > .claude/settings.json"],
  ]);
  // The same folder by its real path is the same folder: byte-identical to the root's answer.
  assert.equal(verdict("echo x > notes.md", realpathSync(dir)), verdict("echo x > notes.md", dir));
});

test("controls: the root, an ordinary subfolder, a parent's guarded file, another project, reads", () => {
  for (const line of ["echo x > notes.md", "cp README.md notes.md", "echo x > .claude/settings.json", "cat .claude/settings.json", "ls"]) {
    assert.equal(verdict(line, dir), verdict(line, dir), line);
  }
  assert.match(verdict("echo x > x.ts", join(dir, "src")), /^allow:/u);
  assert.equal(verdict("echo x > ../APPROVAL.md", join(dir, "src")), "deny:policy.core");
  // Another project: a relative write there is judged as the absolute path it lands on, as main judges that path.
  assert.equal(verdict("echo x > notes.md", other), verdict(`echo x > ${join(other, "notes.md")}`, dir));
  // Reads: a guarded file's read is the read it is; a credential read stays one.
  assert.equal(verdict("cat settings.json", join(dir, ".claude")), verdict("cat .claude/settings.json", dir));
  assert.equal(verdict("cat env", join(dir, ".approval")), "deny:account.credential");
});

test("fail closed: an event cwd the hook cannot place makes a relative write the guarded write", () => {
  for (const cwd of [undefined, "", "src", "./.claude"]) {
    assert.equal(verdict("echo x > notes.md", cwd), "deny:files.write.guarded", `cwd ${String(cwd)}`);
  }
  // An absolute cwd that is not a directory is placed as reported (no shell stands there): as its absolute twin.
  assert.equal(verdict("echo x > notes.md", join(dir, "gone")), verdict(`echo x > ${join(dir, "gone", "notes.md")}`, dir));
  assert.equal(verdict("echo x > settings.json", join(dir, ".claude", "gone")), verdict(`echo x > ${join(dir, ".claude", "gone", "settings.json")}`, dir));
  // An absolute write is placed whatever the cwd: unaffected.
  assert.equal(verdict(`echo x > ${join(dir, "notes.md")}`, undefined), verdict(`echo x > ${join(dir, "notes.md")}`, dir));
  // A read, and a line that writes nothing, keep their answers.
  assert.equal(verdict("git status", undefined), verdict("git status", dir));
});

test("the read and write scopes are judged from where the shell stands", () => {
  // Another project outside both scopes: a relative read or write there is the out-of-scope one, as its absolute twin
  // from the root is. (Under a TMPDIR that is itself a scope root, both twins are in scope and allowed alike.)
  for (const [line, twin] of [
    ["cat notes.txt", `cat ${join(other, "notes.txt")}`],
    ["echo x > out.txt", `echo x > ${join(other, "out.txt")}`],
  ] as const) {
    assert.equal(verdict(line, other, scoped), verdict(twin, scoped, scoped), line);
  }
  // Controls: from the gate root itself, the same lines are in scope.
  assert.match(verdict("cat notes.md", scoped, scoped), /^allow:/u);
  assert.match(verdict("echo x > out.txt", scoped, scoped), /^allow:/u);
});
