/**
 * The agent's home where the hook runs as another user (APPROVAL_AGENT_HOME).
 *
 * A hosted daemon runs the hook as its own user with `HOME` at its store, while
 * the agent it gates lives in `/home/hermes`. With `HOME` the only home, every
 * path there is "another user's home" to the guarded list, so the agent's own
 * `bun skills/<name>/scripts/<x>.ts`, run from its own folder, was
 * `files.write.guarded` (floor manual, no policy lifts it): two cards on every
 * first message on such a box. The operator names the agent's home; it is a
 * home in full, so its guarded places stay guarded, and a third user's home is
 * still another user's home.
 *
 * Never looser than without the name, except for that one home's unguarded
 * paths: a value that is not one user's home names none; the daemon's own
 * `HOME` stays a home in full; a hook script the agent's own settings name
 * stays guarded; and nothing the agent's line sets moves either home.
 *
 * Path strings and environments only, and the in-process hook chain on lines
 * that are never run. Nothing outside a scratch folder is read or written.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook, currentHomes, hookSettingsHomes, hookSettingsReads, judgeWriteLanding, namedHookScripts, WRITE_SCOPE_OFF, type LandingGuard } from "../src/cli/hook.js";
import { guardedEntryOf } from "../src/core/write-scope.js";

const STORE = "/run/approvald-store";
const AGENT = "/home/hermes";
const DAEMON = { HOME: STORE };
const NAMED = { HOME: STORE, APPROVAL_AGENT_HOME: AGENT };
const GUARDED = "files.write.guarded";

const SKILL = `${AGENT}/.hermes/skills/agent-profile/scripts/profile.ts`;

/** Paths whose answer must not move unless they sit in the agent's home on no guarded entry. */
const PROBES: readonly string[] = [
  SKILL,
  `${AGENT}/.hermes/notes.md`,
  `${AGENT}/.ssh/authorized_keys`,
  `${AGENT}/.bashrc`,
  `${AGENT}/.gitconfig`,
  `${AGENT}/.claude/settings.json`,
  `${AGENT}/.hermes/.git/hooks/pre-commit`,
  `${STORE}/.ssh/authorized_keys`,
  `${STORE}/.bashrc`,
  `${STORE}/.approval/env`,
  "/home/someone/notes.txt",
  "/home/hermesx/notes.txt",
  "/Users/someone/notes.txt",
  "/root/notes.txt",
  "/var/root/notes.txt",
  "/etc/sudoers",
  "/usr/local/bin/x",
  "/tmp/x",
];

test("without the agent's home named, the agent's skill script is another user's home (the box's two cards)", () => {
  assert.equal(guardedEntryOf(SKILL, currentHomes(DAEMON)), "another user's home");
});

test("with the agent's home named, the agent's own skill script is on no guarded entry", () => {
  assert.equal(guardedEntryOf(SKILL, currentHomes(NAMED)), null);
  assert.equal(guardedEntryOf(`${AGENT}/.hermes/skills/index-network/scripts/welcome.ts`, currentHomes(NAMED)), null);
});

test("the agent's home is a home in full: its guarded places stay guarded", () => {
  const homes = currentHomes(NAMED);
  assert.equal(guardedEntryOf(`${AGENT}/.ssh/authorized_keys`, homes), "~/.ssh");
  assert.equal(guardedEntryOf(`${AGENT}/.bashrc`, homes), "~/.bashrc");
  assert.equal(guardedEntryOf(`${AGENT}/.profile`, homes), "~/.profile");
  assert.equal(guardedEntryOf(`${AGENT}/.gitconfig`, homes), "~/.gitconfig");
  assert.equal(guardedEntryOf(`${AGENT}/.config/systemd/user/x.service`, homes), "~/.config/systemd/user");
});

test("a third user's home is still another user's home, and the root's home still guarded", () => {
  const homes = currentHomes(NAMED);
  assert.equal(guardedEntryOf("/home/someone/notes.txt", homes), "another user's home");
  assert.equal(guardedEntryOf("/home/hermesx/notes.txt", homes), "another user's home");
  assert.notEqual(guardedEntryOf("/root/notes.txt", homes), null);
});

test("each path in the agent's home or another's gets the answer the hook gives when it runs as the agent itself", () => {
  const asAgent = currentHomes({ HOME: AGENT });
  const named = currentHomes(NAMED);
  for (const path of [
    SKILL,
    `${AGENT}/.ssh/id_ed25519`,
    `${AGENT}/.zshrc`,
    `${AGENT}/.hermes/notes.md`,
    "/home/someone/x",
    "/etc/sudoers",
    "/tmp/x",
  ]) {
    assert.equal(guardedEntryOf(path, named), guardedEntryOf(path, asAgent), path);
  }
});

test("an empty or relative value names no home, and HOME alone is as before", () => {
  assert.deepEqual(currentHomes({ HOME: STORE, APPROVAL_AGENT_HOME: "" }), currentHomes(DAEMON));
  assert.deepEqual(currentHomes({ HOME: STORE, APPROVAL_AGENT_HOME: "home/hermes" }), currentHomes(DAEMON));
  assert.ok(currentHomes(DAEMON).includes(STORE));
});

test("only the one named home's unguarded paths are lifted: every other guarded probe stays guarded", () => {
  const without = currentHomes(DAEMON);
  const named = currentHomes(NAMED);
  const lifted = PROBES.filter((path) => guardedEntryOf(path, without) !== null && guardedEntryOf(path, named) === null);
  assert.deepEqual(lifted, [SKILL, `${AGENT}/.hermes/notes.md`]);
  for (const path of lifted) assert.equal(guardedEntryOf(path, without), "another user's home", path);
  // The agent's guarded places change their name ("~/.ssh" for "another
  // user's home"), never their guard; everywhere else the answer is the same.
  for (const path of PROBES) {
    if (path.startsWith(`${AGENT}/`)) continue;
    assert.equal(guardedEntryOf(path, named), guardedEntryOf(path, without), path);
  }
  const added = PROBES.filter((path) => guardedEntryOf(path, without) === null && guardedEntryOf(path, named) !== null);
  assert.deepEqual(added, []);
});

test("a value that is not one user's home names none: no root, no folder of homes, nothing inside a home", () => {
  for (const value of [
    "/",
    "/home",
    "/home/",
    "/Users",
    "/var",
    "/private/var",
    "/etc",
    "/usr/local/bin",
    "/tmp",
    "/Users/Shared",
    "/home/hermes/.ssh",
    "/home/hermes/.hermes",
    "/root/x",
    "/home/../etc",
    "/home/hermes/../someone/..",
  ]) {
    const env = { HOME: STORE, APPROVAL_AGENT_HOME: value };
    assert.deepEqual(currentHomes(env), currentHomes(DAEMON), value);
    for (const path of PROBES) assert.equal(guardedEntryOf(path, currentHomes(env)), guardedEntryOf(path, currentHomes(DAEMON)), `${value}: ${path}`);
  }
});

test("a user's home on either home parent, or a root home, is taken", () => {
  for (const value of ["/home/hermes", "/home/hermes/", "/Users/agent", "/root", "/var/root"]) {
    const homes = currentHomes({ HOME: STORE, APPROVAL_AGENT_HOME: value });
    assert.ok(homes.length > currentHomes(DAEMON).length && homes.includes(value), value);
  }
});

test("the daemon's own HOME stays first and a home in full beside the agent's", () => {
  const homes = currentHomes(NAMED);
  assert.equal(homes[0], STORE);
  assert.equal(guardedEntryOf(`${STORE}/.ssh/authorized_keys`, homes), "~/.ssh");
  assert.equal(guardedEntryOf(`${STORE}/.bashrc`, homes), "~/.bashrc");
  assert.equal(guardedEntryOf(`${STORE}/.claude/settings.json`, homes), guardedEntryOf(`${STORE}/.claude/settings.json`, currentHomes(DAEMON)));
});

// ---------------------------------------------------------------------------
// Through the hook chain: the hook's own environment decides, the line never
// ---------------------------------------------------------------------------

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-agent-home-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const HOOK_NAMES = ["HOME", "APPROVAL_AGENT_HOME", "HERMES_HOME", "APPROVAL_HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"];
const saved = new Map(HOOK_NAMES.map((name) => [name, process.env[name]]));
after(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** The hook chain's classes for `command` from `cwd`, with exactly `env` as the hook's own location names. */
function hookWith(env: Record<string, string>, command: string, cwd = `${AGENT}/.hermes`): string[] | string {
  for (const name of HOOK_NAMES) delete process.env[name];
  Object.assign(process.env, env);
  const result = classifyForHook(command, [], cwd).result;
  return result.ok ? [...result.classes].sort() : `REF:${result.code}`;
}

test("through the hook: the box's first-message gate and a note in the agent's folder lose guarded once the home is named", () => {
  for (const command of ["bun skills/agent-profile/scripts/profile.ts", "echo x > /home/hermes/.hermes/notes.md"]) {
    const without = hookWith(DAEMON, command);
    const named = hookWith(NAMED, command);
    assert.ok(Array.isArray(without) && without.includes(GUARDED), `${command}: ${String(without)}`);
    assert.ok(Array.isArray(named) && !named.includes(GUARDED), `${command}: ${String(named)}`);
    assert.deepEqual(named, (without as string[]).filter((each) => each !== GUARDED), command);
  }
});

test("through the hook: what the agent's line sets moves no home, and every guarded write stays guarded", () => {
  for (const command of [
    "echo x > /home/hermes/.ssh/authorized_keys",
    "echo x > /home/hermes/.bashrc",
    "echo x > /home/someone/notes.md",
    "echo x > /run/approvald-store/.ssh/authorized_keys",
    "echo x > /run/approvald-store/.bashrc",
    "echo x > ~/.ssh/authorized_keys",
    "echo x > $APPROVAL_AGENT_HOME/notes.md",
    "APPROVAL_AGENT_HOME=/home/someone; echo x > /home/someone/notes.md",
    "APPROVAL_AGENT_HOME=/ echo x > /home/someone/notes.md",
    "export APPROVAL_AGENT_HOME=/home; echo x > /home/someone/notes.md",
    "HOME=/home/someone; echo x > /home/someone/notes.md",
    "env HOME=/home/someone APPROVAL_AGENT_HOME=/home/someone sh -c 'echo x > /home/someone/notes.md'",
    "export HOME=/home/hermes; echo x > /run/approvald-store/.bashrc",
  ]) {
    const without = hookWith(DAEMON, command);
    const named = hookWith(NAMED, command);
    assert.deepEqual(named, without, command);
    assert.ok(typeof named === "string" || named.includes(GUARDED), `${command}: ${String(named)}`);
  }
});

test("through the hook: a chmod of the name itself is never relaxed, as for HOME", () => {
  for (const command of ["chmod +x $APPROVAL_AGENT_HOME", 'chmod 777 "$APPROVAL_AGENT_HOME"', "chmod +x ${APPROVAL_AGENT_HOME}"]) {
    for (const env of [DAEMON, NAMED]) {
      const classes = hookWith(env, command);
      assert.ok(typeof classes === "string" || classes.includes(GUARDED), `${command}: ${String(classes)}`);
    }
  }
});

test("the hook reads Claude Code settings under HOME as on main, and under the agent's home where it is named", () => {
  assert.deepEqual(hookSettingsHomes(DAEMON), [STORE]);
  assert.deepEqual(hookSettingsHomes(NAMED), [STORE, AGENT]);
  assert.deepEqual(hookSettingsHomes({ APPROVAL_AGENT_HOME: AGENT }), [null, AGENT]);
  assert.deepEqual(hookSettingsHomes({ HOME: STORE, APPROVAL_AGENT_HOME: "/home" }), [STORE]);
  assert.deepEqual(hookSettingsHomes({ HOME: STORE, APPROVAL_AGENT_HOME: "/home/hermes/.claude" }), [STORE]);
});

test("a hook script the agent's own settings name stays guarded once its home is named", () => {
  // The box after the name, in fixture folders: the agent's home is a home to
  // the guarded list, so only the settings read keeps its hook script guarded.
  const store = join(scratch, "store");
  const agent = join(scratch, "agent");
  mkdirSync(join(store, ".claude"), { recursive: true });
  mkdirSync(join(agent, ".claude"), { recursive: true });
  mkdirSync(join(agent, "tools"), { recursive: true });
  writeFileSync(join(agent, ".claude", "settings.json"), JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "sh ~/tools/guard.sh" }, { type: "command", command: `${agent}/tools/abs.sh` }] }] },
  }));
  const homes = [store, agent];
  const guardWith = (settingsHomes: readonly string[]): LandingGuard => ({
    homes,
    configDirs: [],
    hookScripts: () => new Set(settingsHomes.flatMap((home) => [...namedHookScripts(home, [], [])])),
  });
  for (const script of [join(agent, "tools", "guard.sh"), join(agent, "tools", "abs.sh")]) {
    const read = judgeWriteLanding(script, WRITE_SCOPE_OFF, guardWith([store, agent]));
    assert.equal(read.kind, "guarded", script);
    // Read under HOME alone, the agent's own settings would leave it open.
    assert.notEqual(judgeWriteLanding(script, WRITE_SCOPE_OFF, guardWith([store])).kind, "guarded", script);
  }
  assert.notEqual(judgeWriteLanding(join(agent, "tools", "other.sh"), WRITE_SCOPE_OFF, guardWith([store, agent])).kind, "guarded");
});

test("through the hook: naming the agent's home reads its settings too", () => {
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });
  const line = "echo x > notes.txt";
  hookWith({ HOME: home }, line, scratch);
  const before = hookSettingsReads.count;
  // HOME's settings are read already; the agent's are a folder not read yet.
  hookWith({ HOME: home, APPROVAL_AGENT_HOME: "/home/approval-md-agent-home-test" }, line, scratch);
  assert.ok(hookSettingsReads.count > before);
});
