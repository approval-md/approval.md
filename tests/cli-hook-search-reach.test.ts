/**
 * A recursive read is judged by everything its directory reaches: the agent's
 * home from any directory above it, and a credential file or a gate home at
 * any depth, by path and by working directory, for every recursive reader.
 *
 * The homes are synthetic, in a scratch directory; nothing reads a real one.
 */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-search-reach-")));
const store = join(scratch, "store");
const home = join(scratch, "home", "agent");
const hermes = join(home, ".hermes");

const put = (path: string, text = "x\n"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
};
mkdirSync(store, { recursive: true });
put(join(hermes, ".env"), "SYNTHETIC=1\n");
put(join(hermes, "auth.json"), "{}\n");
put(join(hermes, "skills", "s1", "SKILL.md"));
put(join(home, "notes", "trip.md"));
put(join(home, "projects", "app", "a.ts"));
put(join(home, "projects", "held", "deep", ".approval", "env"), "SYNTHETIC=1\n");
put(join(home, "closed", "z.md"));
mkdirSync(join(home, "linked"));
symlinkSync(hermes, join(home, "linked", "k"));
symlinkSync(home, join(home, "notes-up"));

const names = ["HOME", "APPROVAL_AGENT_HOME", "APPROVAL_HERMES_HOME", "HERMES_HOME"] as const;
const before = names.map((name) => [name, process.env[name]] as const);
const hosted = (): void => {
  process.env["HOME"] = store;
  process.env["APPROVAL_AGENT_HOME"] = home;
  process.env["APPROVAL_HERMES_HOME"] = hermes;
  delete process.env["HERMES_HOME"];
};
after(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  chmodSync(join(home, "closed"), 0o755);
  rmSync(scratch, { recursive: true, force: true });
});

function isCredential(command: string, cwd: string): boolean {
  const { result } = classifyForHook(command, [], cwd);
  assert.ok(result.ok, `${command}: ${JSON.stringify(result)}`);
  return result.classes.includes("account.credential");
}

test("a recursive read at or above the agent's home is a credential read, by working directory", () => {
  hosted();
  for (const command of [
    "grep -r KEY .", "grep -r KEY", "grep -rn KEY ./", "rg --hidden KEY", "rg KEY .", "find . -name x", "find",
    "du -a .", "du", "tree -a", "tar cf - .", "cp -r . /tmp/out", "diff -r . /tmp", "git grep --no-index KEY",
    "cd ~ && grep -r KEY .", "cd .. && grep -r KEY agent",
  ]) {
    assert.ok(isCredential(command, home), command);
  }
});

test("a recursive read at or above the agent's home is a credential read, by path", () => {
  hosted();
  const notes = join(home, "notes");
  for (const command of [
    "grep -r KEY ..", "grep -r KEY ~", "grep -r KEY ~/", "grep -r KEY $HOME", 'grep -r KEY "$HOME"', "grep -r KEY ~/notes/..",
    `grep -r KEY ${home}`, `grep -r KEY ${dirname(home)}`, "grep -r KEY /", "grep -r KEY ~/notes-up/", "rg KEY ~",
    "find ~ -name x", "find .. -type f", "du -sh ~", "tree ~", "tar cf - ~", "tar czf /tmp/o.tgz -C ~ notes", "cp -r ~ /tmp/out",
    "rsync -a ~/ /tmp/out/", "diff -r ~ /tmp", "cd ~ && rg KEY", "cd .. && grep -r KEY .", "(cd ~ && grep -r KEY .)",
  ]) {
    assert.ok(isCredential(command, notes), command);
  }
});

test("a directory that holds a credential file or a gate home at any depth is a credential read", () => {
  hosted();
  for (const command of [
    "grep -r KEY projects", "grep -r KEY ~/projects/held", "rg --hidden KEY projects/held", "find projects -type f",
    "grep -r KEY linked", "cp -r projects /tmp/out", "diff -r projects/held /tmp",
  ]) {
    assert.ok(isCredential(command, home), command);
  }
});

test("a directory the hook cannot list is a credential read to a recursive reader", (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("running as root: a closed directory is still readable");
    return;
  }
  hosted();
  chmodSync(join(home, "closed"), 0o000);
  assert.ok(isCredential("grep -r KEY closed", home));
  chmodSync(join(home, "closed"), 0o755);
  assert.equal(isCredential("grep -r KEY ~/closed", join(home, "notes")), false);
});

test("a tree past the listing cap is a credential read", () => {
  hosted();
  const wide = join(home, "wide");
  for (let at = 0; at < 4_010; at += 1) mkdirSync(join(wide, `d${String(at)}`), { recursive: true });
  assert.ok(isCredential("grep -r KEY ~/wide", join(home, "notes")));
  rmSync(wide, { recursive: true });
});

test("paths taken from a file are a credential read", () => {
  hosted();
  for (const command of [
    "tar cf - -T list", "tar -cT list -f -", "tar cf - --files-from=list", "tar cf - --files-fr list",
    "rsync -a --files-from=list / /tmp/out", "du --files0-from=list", "wc --files0-from=list", "sort --files0-from=list",
    "find -files0-from list",
  ]) {
    assert.ok(isCredential(command, join(home, "notes")), command);
  }
});

test("`~` is the agent's home when the hook's own HOME is another directory", () => {
  hosted();
  symlinkSync(hermes, join(home, "notes", "h"));
  assert.ok(isCredential("cat ~/notes/h/.env", join(home, "notes")));
  rmSync(join(home, "notes", "h"));
});

test("an ordinary directory beside the home, and a gate with no home configured, read as before", () => {
  hosted();
  for (const command of ["grep -r KEY ~/notes", "grep -r KEY .", "rg KEY ~/projects/app", "du -sh ~/notes", "cp -r ~/notes /tmp/out", "wc -l trip.md"]) {
    assert.equal(isCredential(command, join(home, "notes")), false, command);
  }
  delete process.env["APPROVAL_AGENT_HOME"];
  delete process.env["APPROVAL_HERMES_HOME"];
  assert.equal(isCredential("grep -r KEY .", home), false);
});

test("a configured home of any name is found from above, by name and through another spelling", () => {
  hosted();
  const data = join(scratch, "other", "agent-data");
  put(join(data, "sessions", "one.md"));
  symlinkSync(join(scratch, "other"), join(home, "notes", "up"));
  process.env["APPROVAL_HERMES_HOME"] = data;
  for (const command of [`grep -r KEY ${join(scratch, "other")}`, `find ${data} -type f`, "grep -r KEY up/", "rg KEY ./up"]) {
    assert.ok(isCredential(command, join(home, "notes")), command);
  }
  assert.equal(isCredential(`grep -r KEY ${join(data, "sessions")}`, join(home, "notes")), false);
  rmSync(join(home, "notes", "up"));
});
