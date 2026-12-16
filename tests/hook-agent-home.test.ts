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
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, type Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { PathEntry } from "../src/cli/git-dir-writes.js";
import { classifyForHook, currentHomes, hookSettingsReads, judgeWriteLanding, landingGuardOf, WRITE_SCOPE_OFF, type DiskReads } from "../src/cli/hook.js";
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

// Under no home: a scratch folder under /Users/<name> or /home/<name> is
// another user's home to the hook before anything else is read.
const scratchParent = guardedEntryOf(realpathSync(tmpdir()), []) === null ? tmpdir() : "/tmp";
const scratch = realpathSync(mkdtempSync(join(scratchParent, "approval-md-agent-home-")));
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

function settingsNaming(folder: string, ...commands: string[]): void {
  mkdirSync(join(folder, ".claude"), { recursive: true });
  writeFileSync(join(folder, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: commands.map((command) => ({ type: "command", command })) }] } }));
}

test("a hook script the agent's own settings name stays guarded once its home is named, and so do the daemon's own", () => {
  // In fixture folders: the agent's home is a home to the guarded list, so
  // only the settings read keeps a script it names guarded.
  const store = join(scratch, "s3-store");
  const agent = join(scratch, "s3-agent");
  settingsNaming(store, "sh ~/tools/daemon.sh");
  settingsNaming(agent, "sh ~/tools/guard.sh", `${agent}/tools/abs.sh`);
  const named = landingGuardOf([store, agent], [agent], [], []);
  const main = landingGuardOf([store], [], [], []);
  for (const script of [join(agent, "tools", "guard.sh"), join(agent, "tools", "abs.sh"), join(store, "tools", "daemon.sh")]) {
    assert.equal(judgeWriteLanding(script, WRITE_SCOPE_OFF, named).kind, "guarded", script);
  }
  // Read under HOME alone, the agent's own settings would leave it open.
  assert.notEqual(judgeWriteLanding(join(agent, "tools", "guard.sh"), WRITE_SCOPE_OFF, main).kind, "guarded");
  assert.notEqual(judgeWriteLanding(join(agent, "tools", "other.sh"), WRITE_SCOPE_OFF, named).kind, "guarded");
});

test("a settings file under the agent's home this hook cannot read keeps main's guard for the whole home", (t) => {
  if (process.getuid?.() === 0) {
    t.skip("root reads a file of mode 000");
    return;
  }
  const store = join(scratch, "m1-store");
  mkdirSync(store, { recursive: true });
  const unreadableFile = join(scratch, "m1-file");
  settingsNaming(unreadableFile, `${unreadableFile}/tools/guard.sh`);
  chmodSync(join(unreadableFile, ".claude", "settings.json"), 0o000);
  const unreadableFolder = join(scratch, "m1-folder");
  settingsNaming(unreadableFolder, `${unreadableFolder}/tools/guard.sh`);
  chmodSync(join(unreadableFolder, ".claude"), 0o000);
  try {
    for (const agent of [unreadableFile, unreadableFolder]) {
      const guard = landingGuardOf([store, agent], [agent], [], []);
      assert.deepEqual(guard.homes, [store], agent);
      assert.equal(guard.agent, undefined, agent);
    }
    const readable = join(scratch, "m1-readable");
    settingsNaming(readable, `${readable}/tools/guard.sh`);
    assert.deepEqual(landingGuardOf([store, readable], [readable], [], []).homes, [store, readable]);
  } finally {
    chmodSync(join(unreadableFile, ".claude", "settings.json"), 0o600);
    chmodSync(join(unreadableFolder, ".claude"), 0o700);
  }
});

/**
 * A disk that cannot look under the agent's home: every lstat there answers
 * `code`, as for a daemon outside a 0700 home. `/home/hermes` itself is seen.
 */
function diskUnderAgent(entry: (path: string) => PathEntry, list: (path: string) => Dirent[] | string): DiskReads {
  const under = (path: string): boolean => path.startsWith(`${AGENT}/`);
  return {
    realpath: (path) => (under(path) ? null : path === AGENT || AGENT.startsWith(`${path}/`) || path === "/" ? path : null),
    link: (path) => {
      const found = under(path) ? entry(path) : { link: null };
      return "link" in found ? found.link : undefined;
    },
    entry: (path) => (under(path) ? entry(path) : path === AGENT || AGENT.startsWith(`${path}/`) || path === "/" ? { link: null } : { error: "ENOENT" }),
    list: (path) => (under(path) || path === AGENT ? list(path) : "ENOENT"),
  };
}

const EACCES_UNDER = diskUnderAgent(() => ({ error: "EACCES" }), () => "EACCES");
const NOTHING_UNDER = diskUnderAgent(() => ({ error: "ENOENT" }), () => "ENOENT");

test("a lookup under the agent's home this hook cannot make keeps main's answer: a link mid-path, a link at the end", () => {
  const named = landingGuardOf([STORE, AGENT], [AGENT], [], []);
  const main = landingGuardOf([STORE], [], [], []);
  for (const path of [`${AGENT}/k/authorized_keys`, `${AGENT}/.hermes/k`, `${AGENT}/.hermes/notes.md`]) {
    const read = judgeWriteLanding(path, WRITE_SCOPE_OFF, named, false, EACCES_UNDER);
    assert.equal(read.kind, "guarded", path);
    assert.deepEqual(read, judgeWriteLanding(path, WRITE_SCOPE_OFF, main, false, EACCES_UNDER), path);
    // Not there is not "cannot": a path nothing is under is lifted.
    assert.notEqual(judgeWriteLanding(path, WRITE_SCOPE_OFF, named, false, NOTHING_UNDER).kind, "guarded", path);
  }
  // A link whose target cannot be read, with its folder seen.
  const linkUnread = diskUnderAgent((path) => (path === `${AGENT}/k` ? { unreadableLink: "EACCES" } : { link: null }), () => []);
  assert.equal(judgeWriteLanding(`${AGENT}/k/authorized_keys`, WRITE_SCOPE_OFF, named, false, linkUnread).kind, "guarded");
});

test("a tree written at a checkout under the agent's home this hook cannot list keeps main's answer", () => {
  const named = landingGuardOf([STORE, AGENT], [AGENT], [], []);
  const checkout = `${AGENT}/.hermes/repo`;
  assert.equal(judgeWriteLanding(checkout, WRITE_SCOPE_OFF, named, true, EACCES_UNDER).kind, "guarded");
  // Searchable, not readable: every lstat answers, but `.git` and the listing do not.
  const unlisted = diskUnderAgent((path) => (path.endsWith("/.git") ? { error: "EACCES" } : { link: null }), (path) => (path === checkout ? "EACCES" : []));
  assert.equal(judgeWriteLanding(checkout, WRITE_SCOPE_OFF, named, true, unlisted).kind, "guarded");
  const listed = diskUnderAgent((path) => (path.endsWith("/.git") ? { error: "ENOENT" } : { link: null }), () => []);
  assert.notEqual(judgeWriteLanding(checkout, WRITE_SCOPE_OFF, named, true, listed).kind, "guarded");
});

test("the agent's home is taken as given and as resolved", (t) => {
  // A home slot whose resolved spelling differs (macOS: /var/root is /private/var/root).
  const slot = ["/var/root", "/root"].find((each) => {
    try {
      return realpathSync(each) !== each;
    } catch {
      return false;
    }
  });
  if (slot === undefined) {
    t.skip("no home slot on this machine resolves to another spelling");
    return;
  }
  const homes = currentHomes({ HOME: STORE, APPROVAL_AGENT_HOME: slot });
  assert.ok(homes.includes(slot) && homes.includes(realpathSync(slot)), String(homes));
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
