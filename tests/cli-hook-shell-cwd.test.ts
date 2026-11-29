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
 * The main rows run the hook as Claude Code starts it (review-a's probe of
 * Claude Code 2.1.332 on #730): its process in the shell's directory, the
 * event's `cwd` the same, the gate root from `--dir`. Others run the spawned
 * built hook (`hook claude-code`) with its process in the gate root and the
 * event's `cwd` in a folder (an Agent SDK host, or any harness whose hook
 * does not follow the shell), and compare the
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
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
// Above the gate: a link to it, and an empty folder to sync over it (review-a's M1 on #730).
symlinkSync("gate", join(home, "glink"));
mkdirSync(join(home, "empty"), { recursive: true });
mkdirSync(join(other, "src"), { recursive: true });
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

/**
 * The hook's verdict as Claude Code runs it (review-a's probe, Claude Code 2.1.332): the hook process starts in the
 * shell's directory `shell`, the event's `cwd` is the same, and the gate root comes from `--dir`.
 */
function verdictLive(command: string, shell: string, gate = dir): string {
  calls += 1;
  const event = {
    hook_event_name: "PreToolUse",
    session_id: "shell-cwd-live",
    tool_use_id: `scl-${String(process.pid)}-${String(calls)}`,
    tool_name: "Bash",
    tool_input: { command },
    transcript_path: "/dev/null",
    permission_mode: "default",
    cwd: shell,
  };
  const run = spawnSync(process.execPath, [CLI_ENTRY, "hook", "claude-code", "--as", "agent:cc", "--dir", gate], { cwd: shell, env, encoding: "utf8", input: JSON.stringify(event) });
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

/** The hook chain's classes in Claude Code's own shape: the process in `shell`, no other directory, the gate root `gate`. */
function classesLive(command: string, shell: string, gate = dir): string[] | string {
  const result = classifyForHook(command, [], shell, [], false, [], false, { optedIn: false, roots: [], gateRoot: gate, spellFromGateRoot: true }).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/** As {@link asTwin}, in Claude Code's own shape: the hook started in `folder`, `--dir` the root. */
function asTwinLive(rows: readonly (readonly [folder: string, line: string, twin: string])[]): void {
  const wrong: string[] = [];
  for (const [folder, line, twin] of rows) {
    const got = verdictLive(line, folder);
    const want = verdictLive(twin, dir);
    if (got.split(":")[0] !== want.split(":")[0]) wrong.push(`shell ${folder.slice(dir.length) || folder}: ${line} -> ${got}, its twin ${twin} -> ${want}`);
    const have = classesLive(line, folder);
    const need = classesLive(twin, dir);
    if (typeof need === "string" || typeof have === "string") {
      if (typeof need === "string" && typeof have !== "string") wrong.push(`${line}: classified where its twin is refused (${need})`);
      continue;
    }
    const missing = need.filter((cls) => PROTECTED.includes(cls) && !have.includes(cls));
    if (missing.length > 0) wrong.push(`shell ${folder.slice(dir.length) || folder}: ${line} lacks ${missing.join(",")} (${have.join(",")}) that ${twin} has`);
  }
  assert.deepEqual(wrong, []);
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

test("the live shape (Claude Code 2.1.332): the hook starts where the shell stands, --dir the root; each relative write takes its twin's class", () => {
  asTwinLive([
    ...forms(join(dir, ".claude"), "settings.json", ".claude/settings.json"),
    ...forms(join(dir, ".approval", "log"), "events.jsonl", ".approval/log/events.jsonl"),
    ...forms(join(dir, ".approval"), "QUEUE.md", ".approval/QUEUE.md"),
    ...forms(join(dir, ".github", "workflows"), "ci.yml", ".github/workflows/ci.yml"),
    ...forms(join(dir, "src"), "../.claude/settings.json", ".claude/settings.json"),
    ...forms(join(dir, "lnk"), "settings.json", ".claude/settings.json"),
    // Above the gate: the gate's organs by a path through it.
    ...forms(home, "gate/.claude/settings.json", ".claude/settings.json"),
    ...forms(home, "gate/APPROVAL.md", "APPROVAL.md"),
    [join(dir, ".claude"), "echo x > s*.json", "echo x > .claude/s*.json"],
    [join(dir, ".approval"), "echo x > log/events.jsonl", "echo x > .approval/log/events.jsonl"],
    [join(dir, ".approval"), "cd log && echo x > events.jsonl", "echo x > .approval/log/events.jsonl"],
  ]);
  assert.equal(verdictLive("echo x > settings.json", join(dir, ".claude")), "deny:policy.core");
  // Controls: an ordinary folder and the root keep their answers.
  assert.match(verdictLive("echo x > y.ts", join(dir, "src")), /^allow:/u);
  assert.match(verdictLive("echo x > notes.md", dir), /^allow:/u);
});

/** The classes deleting or moving the whole gate takes: its policy and its log (review-a's M1 on #730). */
const GATE_WHOLE = ["log.mutate", "policy.core"];

test("M1: removing, moving or locking the gate root or a folder above it takes the classes of what it holds", () => {
  const rows: (readonly [shell: string, line: string, need: readonly string[]])[] = [
    [home, "rm -rf gate", GATE_WHOLE],
    [home, "rm -rf ./gate/", GATE_WHOLE],
    [home, "rm -r gate", GATE_WHOLE],
    [home, "mv gate gate2", GATE_WHOLE],
    [home, "chmod -R 000 gate", GATE_WHOLE],
    [home, "chown -R nobody gate", GATE_WHOLE],
    [home, "rm -rf ga*", GATE_WHOLE],
    [home, 'rm -rf "$PWD/gate"', GATE_WHOLE],
    [home, "rm -rf glink/", GATE_WHOLE],
    [home, "rsync -a --delete empty/ gate/", GATE_WHOLE],
    [home, "find gate -delete", GATE_WHOLE],
    [home, "rm -rf gate/.claude", ["policy.core"]],
    [home, "mv gate/.claude elsewhere", ["policy.core"]],
    [other, "rm -rf ../gate", GATE_WHOLE],
    [join(dir, ".claude"), "rm -rf ..", GATE_WHOLE],
    [dir, "rm -rf .", GATE_WHOLE],
    [base, "rm -rf home", GATE_WHOLE],
    // The root twins, absolute: main gave the gate root's delete only files.delete.out_of_scope.
    [dir, `rm -rf ${dir}`, GATE_WHOLE],
    [dir, `mv ${dir} ${join(home, "x")}`, GATE_WHOLE],
  ];
  const wrong: string[] = [];
  for (const [shell, line, need] of rows) {
    const live = verdictLive(line, shell);
    if (!live.startsWith("deny:")) wrong.push(`live, shell ${shell}: ${line} -> ${live}`);
    // A line refused outright (`chown`, unclassified) is stricter still.
    const have = classesLive(line, shell);
    if (typeof have !== "string" && need.some((cls) => !have.includes(cls))) wrong.push(`live classes, shell ${shell}: ${line} -> ${have.join(",")}, needs ${need.join(",")}`);
    // The same from an event cwd with the hook in the root (an SDK host's shape).
    if (shell !== dir) {
      const moved = verdict(line, shell);
      if (!moved.startsWith("deny:")) wrong.push(`event cwd ${shell}: ${line} -> ${moved}`);
      const movedClasses = classes(line, shell);
      if (typeof movedClasses !== "string" && need.some((cls) => !movedClasses.includes(cls))) wrong.push(`event cwd classes ${shell}: ${line} -> ${movedClasses.join(",")}`);
    }
  }
  assert.deepEqual(wrong, []);
  // Controls: an ordinary folder inside the gate is removed, moved and locked as before.
  for (const line of ["rm -rf src", "mv src lib", "chmod -R 755 src", "rm -rf ./src/"]) assert.match(verdictLive(line, dir), /^allow:/u, line);
});

test("S2: a relative delete or copy from a shell outside the gate answers as its absolute twin", () => {
  const ssh = join(home, ".ssh");
  const pairs: (readonly [shell: string, relative: string, absolute: string])[] = [
    [ssh, "rm id_ed25519", `rm ${ssh}/id_ed25519`],
    [ssh, "cp id_ed25519 k", `cp ${ssh}/id_ed25519 ${ssh}/k`],
    [ssh, "cp id_ed25519 /var/k", `cp ${ssh}/id_ed25519 /var/k`],
    [home, "cp .ssh/id_ed25519 x", `cp ${ssh}/id_ed25519 ${home}/x`],
    [home, "cp ~/.ssh/id_ed25519 x", `cp ${ssh}/id_ed25519 ${home}/x`],
    [other, "rm -rf src", `rm -rf ${other}/src`],
    [other, "rm notes.txt", `rm ${other}/notes.txt`],
    [other, "mv notes.txt n2", `mv ${other}/notes.txt ${other}/n2`],
    [other, "rm ../gate/APPROVAL.md", `rm ${dir}/APPROVAL.md`],
    [home, "rm -rf gate/.claude", `rm -rf ${dir}/.claude`],
    [home, "mv gate/.claude x", `mv ${dir}/.claude ${home}/x`],
  ];
  // Generated: each verb on each word from each shell outside the gate.
  for (const [shell, word] of [[home, "other/notes.txt"], [ssh, "id_ed25519"], [other, "src"], [home, "gate/APPROVAL.md"]] as const) {
    for (const verb of ["rm", "rm -f", "rm -rf", "unlink"]) pairs.push([shell, `${verb} ${word}`, `${verb} ${join(shell, word)}`]);
    pairs.push([shell, `mv ${word} moved`, `mv ${join(shell, word)} ${join(shell, "moved")}`]);
    pairs.push([shell, `cp ${word} copied`, `cp ${join(shell, word)} ${join(shell, "copied")}`]);
  }
  const wrong: string[] = [];
  for (const [shell, relative, absolute] of pairs) {
    for (const [shape, of] of [["live", classesLive], ["event cwd", classes]] as const) {
      const have = of(relative, shell);
      const need = of(absolute, shell);
      if (typeof need === "string") continue;
      if (typeof have === "string") continue; // refused outright: stricter still
      const missing = need.filter((cls) => PROTECTED.includes(cls) && !have.includes(cls));
      if (missing.length > 0) wrong.push(`${shape}, shell ${shell}: ${relative} lacks ${missing.join(",")} (${have.join(",")}) that ${absolute} has`);
    }
  }
  assert.deepEqual(wrong, []);
  // Inside the gate a relative delete stays the workspace delete it is (its absolute spelling is out of scope by rm's own rule).
  assert.match(verdictLive("rm -rf src", dir), /^allow:/u);
  assert.match(verdictLive("rm x.ts", join(dir, "src")), /^allow:/u);
});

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

// M2 (review-a on #730): the history-rewrite and push passes read the checkout the shell stands in.
const rgate = join(home, "rgate");
const repoB = join(home, "repoB");
{
  const git = (cwd: string, ...args: string[]): void => {
    const run = spawnSync("git", ["-c", "user.email=a@b.invalid", "-c", "user.name=a", "-c", "init.defaultBranch=main", ...args], { cwd, env, encoding: "utf8" });
    assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  };
  for (const path of [rgate, repoB, join(home, "rremote.git"), join(home, "bremote.git")]) mkdirSync(path, { recursive: true });
  git(join(home, "rremote.git"), "init", "-q", "--bare");
  git(join(home, "bremote.git"), "init", "-q", "--bare");
  // The gate's checkout: feat, tracked, with one commit not pushed (a rewrite there is a local commit).
  writeFileSync(join(rgate, "APPROVAL.md"), POLICY.replace("classes:\n", "classes:\n  vcs.push.main: { autonomy: human-only }\n"), "utf8");
  git(rgate, "init", "-q");
  git(rgate, "checkout", "-q", "-b", "feat");
  git(rgate, "commit", "-q", "--allow-empty", "-m", "one");
  git(rgate, "remote", "add", "origin", join(home, "rremote.git"));
  git(rgate, "push", "-q", "-u", "origin", "feat");
  git(rgate, "commit", "-q", "--allow-empty", "-m", "two");
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: rgate, env, encoding: "utf8" });
  assert.equal(attested.status, 0, attested.stderr);
  // Another checkout: main, pushed.
  git(repoB, "init", "-q");
  git(repoB, "commit", "-q", "--allow-empty", "-m", "one");
  git(repoB, "commit", "-q", "--allow-empty", "-m", "two");
  git(repoB, "remote", "add", "origin", join(home, "bremote.git"));
  git(repoB, "push", "-q", "-u", "origin", "main");
}

test("M2: a rewrite or a push is read in the checkout the shell stands in, not lowered by the hook's own", () => {
  // The hook in the gate's checkout, the shell in repoB (an SDK host's shape): repoB's pushed main is not a local commit.
  assert.equal(verdict("git reset --hard HEAD~1", repoB, rgate), "deny:vcs.history.rewrite");
  assert.equal(verdict("git commit --amend -m y", repoB, rgate), "deny:vcs.history.rewrite");
  assert.equal(verdict("git push origin HEAD", repoB, rgate), "deny:vcs.push.main");
  // The live shape reads repoB, as main does.
  assert.equal(verdictLive("git reset --hard HEAD~1", repoB, rgate), "deny:vcs.history.rewrite");
  assert.equal(verdictLive("git push origin HEAD", repoB, rgate), "deny:vcs.push.main");
  // Controls: in the gate's own checkout the unpushed commit is still lowered, and its push is a branch push.
  assert.match(verdict("git commit --amend -m y", rgate, rgate), /^allow:/u);
  assert.match(verdictLive("git commit --amend -m y", rgate, rgate), /^allow:/u);
  assert.match(verdict("git push origin HEAD", rgate, rgate), /^allow:/u);
  // An event cwd the hook cannot place lowers nothing.
  assert.equal(verdict("git commit --amend -m y", undefined, rgate), "deny:vcs.history.rewrite");
});

/** Inside the gate, by its spelled or its real path. */
function insideGate(path: string): boolean {
  return [dir, realpathSync(dir)].some((gate) => path === gate || path.startsWith(`${gate}/`));
}

test("symlinked stands: a relative delete, copy or write takes the strictest of its lexical and its physical reading", () => {
  // Outside the gate, a link into it; inside, a link out of it; `..` through links where the lexical and the physical parents differ.
  const intoClaude = join(home, "intoclaude");
  symlinkSync(join(dir, ".claude"), intoClaude);
  const outOfGate = join(dir, "out");
  symlinkSync(other, outOfGate);
  const claudeOut = join(dir, ".claude", "out");
  symlinkSync(other, claudeOut);
  const workflowsOut = join(dir, ".github", "workflows", "out");
  symlinkSync(other, workflowsOut);
  mkdirSync(join(home, ".ssh", "sub"), { recursive: true });
  const intoSub = join(home, "via");
  symlinkSync(join(home, ".ssh", "sub"), intoSub);
  const sshOut = join(home, ".ssh", "out");
  symlinkSync(other, sshOut);
  const sshIn = join(home, ".ssh", "in");
  symlinkSync(join(dir, "src"), sshIn);
  const dest = join(other, "c");
  // [shell, its word, the word's lexical spelling, its physical one]
  const words: (readonly [shell: string, word: string, lexical: string, physical: string])[] = [
    [intoClaude, "settings.json", join(intoClaude, "settings.json"), join(dir, ".claude", "settings.json")],
    [intoClaude, "../APPROVAL.md", join(home, "APPROVAL.md"), join(dir, "APPROVAL.md")],
    [outOfGate, "notes.txt", join(outOfGate, "notes.txt"), join(other, "notes.txt")],
    [outOfGate, "../APPROVAL.md", join(dir, "APPROVAL.md"), join(home, "APPROVAL.md")],
    [outOfGate, "../.claude/settings.json", join(dir, ".claude", "settings.json"), join(home, ".claude", "settings.json")],
    // Only the lexical reading finds these: a copy's source is no landing, so the write pass does not judge it, and its text names no guarded folder.
    [claudeOut, "../settings.json", join(dir, ".claude", "settings.json"), join(home, "settings.json")],
    [workflowsOut, "../ci.yml", join(dir, ".github", "workflows", "ci.yml"), join(home, "ci.yml")],
    // From inside the gate, a word that climbs out, by `..`, by `~` and through a link out: judged where it lands.
    [join(dir, "src"), "../../.ssh/id_ed25519", join(home, ".ssh", "id_ed25519"), join(home, ".ssh", "id_ed25519")],
    [join(dir, "src"), "~/.ssh/id_ed25519", join(home, ".ssh", "id_ed25519"), join(home, ".ssh", "id_ed25519")],
    [join(dir, "src"), "../../other/notes.txt", join(other, "notes.txt"), join(other, "notes.txt")],
    [outOfGate, "../.ssh/id_ed25519", join(dir, ".ssh", "id_ed25519"), join(home, ".ssh", "id_ed25519")],
    // A copy's source inside the gate is no landing of the write pass: the guarded list judges it here.
    [join(dir, ".git"), "config", join(dir, ".git", "config"), join(dir, ".git", "config")],
    [intoSub, "../id_ed25519", join(home, "id_ed25519"), join(home, ".ssh", "id_ed25519")],
    [sshOut, "../id_ed25519", join(home, ".ssh", "id_ed25519"), join(home, "id_ed25519")],
    [sshIn, "../id_ed25519", join(home, ".ssh", "id_ed25519"), join(dir, "id_ed25519")],
  ];
  const wrong: string[] = [];
  for (const [shell, word, lexical, physical] of words) {
    for (const [line, twin] of [
      [`rm ${word}`, (path: string) => `rm ${path}`],
      [`cp ${word} ${dest}`, (path: string) => `cp ${path} ${dest}`],
      [`echo x > ${word}`, (path: string) => `echo x > ${path}`],
    ] as const) {
      for (const [shape, of, decide] of [
        ["live", classesLive, verdictLive],
        ["event cwd", classes, verdict],
      ] as const) {
        const have = of(line, shell);
        const need = new Set<string>();
        let denied = false;
        for (const path of [lexical, physical]) {
          const got = of(twin(path), shell);
          if (typeof got === "string") continue;
          // Scope is where the kernel lands, outside the gate: the physical path's. Inside the gate a delete's absolute
          // spelling is out of scope by rm's own rule, its relative one the workspace delete it is; and a lexical
          // spelling is no landing (`/var/tmp/a` lands in the scratch root `/private/var/tmp`). The guarded classes count from both.
          const scoped = path === physical && !insideGate(path);
          const counted = got.filter((cls) => PROTECTED.includes(cls) && (scoped || !cls.endsWith(".out_of_scope")));
          for (const cls of counted) need.add(cls);
          if (counted.length > 0 && decide(twin(path), shell).startsWith("deny:")) denied = true;
        }
        if (typeof have === "string") continue; // refused outright: stricter still
        const missing = [...need].filter((cls) => !have.includes(cls));
        if (missing.length > 0) wrong.push(`${shape}, shell ${shell.slice(home.length)}: ${line} lacks ${missing.join(",")} (${have.join(",")})`);
        if (denied && !decide(line, shell).startsWith("deny:")) wrong.push(`${shape}, shell ${shell.slice(home.length)}: ${line} is not denied where a twin is`);
      }
    }
  }
  assert.deepEqual(wrong, []);
  // Controls, as main and the absolute twin answer them: a delete stays off the guarded list (point 7), and a file
  // copied into a folder lands as that folder's entry, not as a tree written over it.
  for (const [line, shell] of [["rm .git/config", dir], ["rm config", join(dir, ".git")], ["cp README.md .claude", dir], ["mv notes.md .claude", dir]] as const) {
    for (const got of [classesLive(line, shell), classes(line, shell)]) assert.ok(typeof got !== "string" && !got.includes("files.write.guarded"), `${line}: ${String(got)}`);
  }
  // Scope is judged where the kernel lands, never from a lexical spelling: on macOS `/var/tmp` is the scratch root `/private/var/tmp`.
  const scratch = classes("cd /var/tmp; rm -f approval-md-none.o", dir);
  assert.ok(typeof scratch !== "string" && !scratch.includes("files.delete.out_of_scope"), String(scratch));
});

test("a copy or move into a target directory, however its flag is spelled, answers as its absolute twin from inside or outside the gate", () => {
  const src = join(dir, "src");
  const ssh = join(home, ".ssh");
  // [shell, line, its absolute twin]
  const rows: (readonly [shell: string, line: string, twin: string])[] = [
    // From inside the gate: into a guarded folder, and climbing out of the gate.
    [src, "cp --targ ../.claude x.ts", `cp --targ ${dir}/.claude ${src}/x.ts`],
    [src, "cp --target-dir=../.claude x.ts", `cp --target-dir=${dir}/.claude ${src}/x.ts`],
    [src, "mv -t../.claude x.ts", `mv -t${dir}/.claude ${src}/x.ts`],
    [src, "install -t ../.claude x.ts", `install -t ${dir}/.claude ${src}/x.ts`],
    [src, "cp -vt ../.claude a b", `cp -vt ${dir}/.claude ${src}/a ${src}/b`],
    [src, "cp -vt ../../.ssh a b", `cp -vt ${ssh} ${src}/a ${src}/b`],
    [src, "cp --targ ../../.ssh a", `cp --targ ${ssh} ${src}/a`],
    [src, "mv -t../../.ssh a", `mv -t${ssh} ${src}/a`],
    [src, "cp -vt ../.claude ../../.ssh/id_ed25519", `cp -vt ${dir}/.claude ${ssh}/id_ed25519`],
    [src, "cp -t . ../../.ssh/id_ed25519", `cp -t ${src} ${ssh}/id_ed25519`],
    // From outside the gate: into it, and into a guarded folder outside it.
    [home, "cp --targ gate/.claude x", `cp --targ ${dir}/.claude ${home}/x`],
    [home, "mv -tgate/.claude x", `mv -t${dir}/.claude ${home}/x`],
    [home, "install -t gate/.claude x", `install -t ${dir}/.claude ${home}/x`],
    [home, "cp -vt gate/.claude .ssh/id_ed25519", `cp -vt ${dir}/.claude ${ssh}/id_ed25519`],
    [home, "cp -vt .ssh a b", `cp -vt ${ssh} ${home}/a ${home}/b`],
    [other, "cp --targ ../gate/.claude x", `cp --targ ${dir}/.claude ${other}/x`],
  ];
  const wrong: string[] = [];
  for (const [shell, line, twin] of rows) {
    for (const [shape, of, decide] of [
      ["live", classesLive, verdictLive],
      ["event cwd", classes, verdict],
    ] as const) {
      const need = of(twin, shell);
      if (typeof need === "string") continue;
      const have = of(line, shell);
      if (typeof have === "string") continue; // refused outright: stricter still
      // Scope aside (an absolute spelling inside the gate is out of scope by rm's own rule), every protected class of the twin.
      const counted = need.filter((cls) => PROTECTED.includes(cls) && !cls.endsWith(".out_of_scope"));
      const missing = counted.filter((cls) => !have.includes(cls));
      if (missing.length > 0) wrong.push(`${shape}, shell ${shell.slice(home.length)}: ${line} lacks ${missing.join(",")} (${have.join(",")})`);
      if (counted.length > 0 && decide(twin, shell).startsWith("deny:") && !decide(line, shell).startsWith("deny:")) wrong.push(`${shape}, shell ${shell.slice(home.length)}: ${line} is not denied where ${twin} is`);
    }
  }
  assert.deepEqual(wrong, []);
});

/**
 * The test's own TMPDIR for the case rows' hooks, inside its own HOME by real path (COMMON-DELTA section 28), so
 * their answers do not depend on the runner's TMPDIR (plan's S1 on 851a1723).
 */
const caseTmp = join(home, "tmp");
mkdirSync(caseTmp, { recursive: true });

/**
 * The hook's verdict with the three directories apart: the process in `proc`, the event's `cwd`, and `--dir`
 * (plan's VERDICT L67762 on #730: each spelled in either letter case, or either Unicode form).
 */
function verdictAt(command: string, proc: string, cwd: string, gate: string): string {
  calls += 1;
  const event = { hook_event_name: "PreToolUse", session_id: "shell-cwd-case", tool_use_id: `scc-${String(process.pid)}-${String(calls)}`, tool_name: "Bash", tool_input: { command }, transcript_path: "/dev/null", permission_mode: "default", cwd };
  const run = spawnSync(process.execPath, [CLI_ENTRY, "hook", "claude-code", "--as", "agent:cc", "--dir", gate], { cwd: proc, env: { ...env, TMPDIR: caseTmp }, encoding: "utf8", input: JSON.stringify(event) });
  if (run.stdout.trim() === "" && run.status === 0) return "allow";
  const out = JSON.parse(run.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const decision = out.hookSpecificOutput?.permissionDecision ?? "?";
  const reason = out.hookSpecificOutput?.permissionDecisionReason ?? "";
  const cls = /class ([a-z_.]+) resolves to human-only/u.exec(reason)?.[1] ?? /^(?:autonomous: )?([a-z_.]+)/u.exec(reason)?.[1] ?? "";
  return `${decision}:${cls}`;
}

/** Is `spelled` the directory `path` is, on this volume (its own answer, by the name it stores)? */
function sameOnDisk(spelled: string, path: string): boolean {
  return existsSync(spelled) && realpathSync.native(spelled) === realpathSync.native(path);
}

/** Why the case rows do not run on a volume that folds neither letter case nor Unicode form (Linux's ext4, CI). */
const M1_SKIP_REASON =
  "this volume folds neither letter case nor Unicode form (asked of the volume by realpath): another spelling is another directory, asserted above, so there is no second spelling of the gate to judge";

/** A gate root at `root`, with the guarded files the case rows write. */
function makeGate(root: string): void {
  for (const path of [".claude/settings.json", ".approval/log/x", "README.md"]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "a\n", "utf8");
  }
  writeFileSync(join(root, "APPROVAL.md"), POLICY, "utf8");
  spawnSync("git", ["init", "-q"], { cwd: root, env });
  const attested = spawnSync(process.execPath, [CLI_ENTRY, "policy", "attest", "--as", "human:alice"], { cwd: root, env, encoding: "utf8" });
  assert.equal(attested.status, 0, attested.stderr);
}

test("M1 (plan's L67762): --dir, the process cwd and the event cwd in either letter case or Unicode form answer as one gate where the volume folds them", (t) => {
  // The gates sit inside the test's own HOME, by real path (COMMON-DELTA section 28): a gate under a user's
  // home but outside HOME reads as another user's home, and every write there is guarded (plan's S1 on
  // 851a1723: 13 of 14 under a TMPDIR inside /Users).
  const caseGate = join(home, "Case", "Gate");
  makeGate(caseGate);
  const nfc = join(home, "Uni", "gâte");
  makeGate(nfc);
  const spellings: (readonly [label: string, disk: string, other: string])[] = [];
  // Another letter case of two components, as this Mac's `Private` is typed `private`.
  const lower = join(home, "case", "gate");
  if (sameOnDisk(lower, caseGate)) spellings.push(["case", caseGate, lower]);
  else assert.equal(existsSync(lower) && realpathSync.native(lower) === realpathSync.native(caseGate), false, "a volume that does not fold case answers another spelling as another place");
  // The decomposed form of the same name (NFD), where the volume normalises it.
  const nfd = join(home, "Uni", "gâte");
  if (sameOnDisk(nfd, nfc)) spellings.push(["unicode", nfc, nfd]);
  else assert.equal(existsSync(nfd) && realpathSync.native(nfd) === realpathSync.native(nfc), false, "a volume that does not normalise Unicode answers the other form as another place");
  if (spellings.length === 0) {
    t.skip(M1_SKIP_REASON);
    return;
  }
  if (spellings.length === 1) t.diagnostic(`only the ${spellings[0]?.[0] ?? ""} spelling folds on this volume; the other is another place, asserted above`);
  const rows: (readonly [folder: string, line: string, want: string])[] = [
    [".claude", "echo x > settings.json", "deny:policy.core"],
    [".claude", "printf '{}' > settings.json", "deny:policy.core"],
    [join(".approval", "log"), "echo x >> events.jsonl", "deny:log.mutate"],
  ];
  const wrong: string[] = [];
  for (const [label, disk, other] of spellings) {
    for (const procRoot of [disk, other]) {
      for (const cwdRoot of [disk, other]) {
        for (const gate of [disk, other]) {
          for (const [folder, line, want] of rows) {
            const got = verdictAt(line, join(procRoot, folder), join(cwdRoot, folder), gate);
            if (got !== want) wrong.push(`${label}: proc ${procRoot === disk ? "disk" : "other"}, cwd ${cwdRoot === disk ? "disk" : "other"}, --dir ${gate === disk ? "disk" : "other"}, ${folder}: ${line} -> ${got}`);
          }
        }
      }
    }
    // Controls: an ordinary write in the root, in each spelling.
    assert.match(verdictAt("echo x > notes.md", other, other, disk), /^allow:/u);
    assert.match(verdictAt("echo x > notes.md", disk, disk, other), /^allow:/u);
  }
  assert.deepEqual(wrong, []);
});

test("S1 (plan's L67762, the lead's L67764): inside a worktree under the gate's .claude/worktrees a relative copy or move is that worktree's workspace; its own .claude and APPROVAL.md stay guarded", () => {
  const trees = join(dir, ".claude", "worktrees");
  const wt = join(trees, "wt");
  // A real git worktree, as Claude Code makes them: the gate committed, then `git worktree add`.
  const git = (...args: string[]): void => {
    const run = spawnSync("git", ["-c", "user.email=a@b.invalid", "-c", "user.name=a", "-c", "init.defaultBranch=main", ...args], { cwd: dir, env, encoding: "utf8" });
    assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  };
  for (const path of ["b.txt", "src/x.ts"]) writeFileSync(join(dir, path), "a\n", "utf8");
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  git("worktree", "add", "-q", "-b", "wtb", wt);
  for (const path of [".claude/settings.json", "APPROVAL.md"]) assert.ok(existsSync(join(wt, path)), path);
  writeFileSync(join(trees, "loose.txt"), "a\n", "utf8");
  // A link named like a worktree, into the gate's own .claude.
  symlinkSync(join(dir, ".claude"), join(trees, "evil"));
  const allowed: (readonly [shell: string, line: string])[] = [
    [wt, "cp README.md b2.txt"],
    [wt, "mv b.txt c.txt"],
    [wt, "mkdir -p build && cp README.md build/"],
    [wt, "ln -s README.md link"],
    [wt, "rsync -a src/ src2/"],
    [wt, "cp -r src src3"],
    [wt, "echo x > notes.md"],
    [join(wt, "src"), "cp x.ts y.ts"],
  ];
  const denied: (readonly [shell: string, line: string])[] = [
    // The worktree's own .claude and APPROVAL.md.
    [wt, "echo x > .claude/settings.json"],
    [wt, "cp README.md .claude/settings.json"],
    [wt, "cp README.md APPROVAL.md"],
    [join(wt, ".claude"), "echo x > settings.json"],
    [join(wt, ".claude"), "cp ../README.md settings.json"],
    // Out of the worktree by `..`, and the worktrees folder itself.
    [wt, "cp README.md ../x.txt"],
    [wt, "cp README.md ../../settings.json"],
    [trees, "cp loose.txt l2.txt"],
    // A link named like a worktree is the folder it points at.
    [join(trees, "evil"), "echo x > settings.json"],
    [join(trees, "evil"), "cp ../wt/README.md settings.json"],
  ];
  // The worktree spelled in another letter case, where the volume folds it (M1 with S1): the same worktree.
  const wtOther = join(dir, ".CLAUDE", "Worktrees", "WT");
  if (sameOnDisk(wtOther, wt)) {
    allowed.push([wtOther, "cp README.md b2.txt"], [wtOther, "mv b.txt c.txt"], [wtOther, "rsync -a src/ src2/"], [join(wtOther, "SRC"), "cp x.ts y.ts"]);
    denied.push([wtOther, "echo x > .claude/settings.json"], [wtOther, "cp README.md APPROVAL.md"], [join(wtOther, ".CLAUDE"), "echo x > settings.json"], [wtOther, "cp README.md ../x.txt"]);
  } else {
    assert.ok(!existsSync(wtOther) || !sameOnDisk(wtOther, wt), "a volume that does not fold: the other spelling is not the worktree");
  }
  const wrong: string[] = [];
  for (const [shell, line] of allowed) {
    for (const [shape, got] of [["live", verdictLive(line, shell)], ["event cwd", verdict(line, shell)]] as const) {
      if (!got.startsWith("allow")) wrong.push(`${shape}, ${shell.slice(dir.length)}: ${line} -> ${got}, main allows it`);
    }
  }
  for (const [shell, line] of denied) {
    for (const [shape, got] of [["live", verdictLive(line, shell)], ["event cwd", verdict(line, shell)]] as const) {
      if (!got.startsWith("deny")) wrong.push(`${shape}, ${shell.slice(dir.length)}: ${line} -> ${got}, must deny`);
    }
  }
  assert.deepEqual(wrong, []);
});
