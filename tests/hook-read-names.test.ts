/**
 * What a read's words reach when a name is not what it spells: a name that is
 * not UTF-8, a pattern matched by bytes, a process's own names under `/proc`
 * and `/dev`, and a directory opened with `<`.
 *
 * Everything is synthetic, in a scratch directory; the commands are
 * classified, and those that a shell reads apart are run for real there.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { globSegmentMatches, isCredentialPath, processEnvironment } from "../src/core/command-class.js";
import { bytesOf, globPattern } from "../src/core/glob-match.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-read-names-")));
const store = join(scratch, "store");
const hermes = join(scratch, "home", "agent", ".hermes");
const work = join(scratch, "work");
const MARKER = "SYNTHETIC_MARKER";

const put = (path: string, text = "x"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${text}\n`, "utf8");
};
mkdirSync(store);
put(join(hermes, ".env"), `${MARKER}=KEY`);
put(join(hermes, "logs", "gateway.log"), "KEY");
put(join(work, "notes.md"), "KEY");
put(join(work, "src", "a.ts"), "KEY");
put(join(work, "wide", "d\u00e9", ".hermes", ".env"), `${MARKER}=KEY`);
mkdirSync(join(work, "links"));
symlinkSync(hermes, join(work, "links", "l\u00e9"));

/** A path under `work` whose name ends in a byte that is not UTF-8. */
const raw = (before: string, below = ""): Buffer => Buffer.concat([Buffer.from(join(work, before)), Buffer.from([0xff]), Buffer.from(below)]);
/** Does this volume hold such a name? APFS refuses it. */
const HOLDS_BYTES = ((): boolean => {
  for (const folder of ["held", "linked", "plain", "beside"]) mkdirSync(join(work, folder));
  put(join(work, "plain", "a.md"));
  put(join(work, "beside", "a.md"));
  try {
    mkdirSync(raw("held/x", "/.hermes"), { recursive: true });
    writeFileSync(raw("held/x", "/.hermes/.env"), `${MARKER}=KEY\n`);
    symlinkSync(hermes, raw("linked/l"));
    writeFileSync(raw("plain/x"), "KEY\n");
    mkdirSync(raw("beside/x"));
    return true;
  } catch {
    return false;
  }
})();
const BYTES = { skip: HOLDS_BYTES ? false : "this volume holds no name that is not UTF-8" };
const PROC = { skip: process.platform === "linux" ? false : "no /proc here" };

const names = ["HOME", "APPROVAL_AGENT_HOME", "APPROVAL_HERMES_HOME", "HERMES_HOME"] as const;
const before = names.map((name) => [name, process.env[name]] as const);
process.env["HOME"] = store;
process.env["HERMES_HOME"] = hermes;
delete process.env["APPROVAL_AGENT_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];
after(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

function credential(command: string, cwd = work): boolean {
  const { result } = classifyForHook(command, [], cwd);
  assert.ok(result.ok, `${command}: ${JSON.stringify(result)}`);
  return result.classes.includes("account.credential");
}

function printed(shell: string, command: string, cwd = work): string {
  return spawnSync(shell, ["-c", command], { cwd, encoding: "latin1", input: "", env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", LC_ALL: "C" } }).stdout ?? "";
}

// ---------------------------------------------------------------------------
// Names that are not UTF-8
// ---------------------------------------------------------------------------

test("a directory or a link whose name is not UTF-8 is unknown, so what reaches it is a credential read", BYTES, () => {
  for (const command of [
    "grep -r KEY held", "rg --hidden KEY held", "find held -name x", "grep -R KEY linked", "tar -chf - linked", "du -a .",
    "cat linked/*/.env", "cat linked/l?/.env", "cat linked/l[!a]/.env", "cat linked/l*/.e*", "head held/*/.h*/.e*", "cat < linked/l?/.env",
    "cd linked/l* && cat .env",
  ]) {
    assert.ok(credential(command), command);
  }
  assert.ok(printed("bash", "cat linked/l?/.env").includes(MARKER), "the marker is there to be found");
});

test("a plain file whose name is not UTF-8 holds nothing but itself, and a pattern that names neither is ordinary", BYTES, () => {
  for (const command of ["grep -r KEY plain", "cat plain/*", "cat plain/x*", "cat beside/*.md", "cat beside/a*", "cat notes.md"]) {
    assert.equal(credential(command), false, command);
  }
});

test("a pattern is matched by bytes as well, as a shell with no locale set does", () => {
  for (const command of ["cat links/l??/.env", "cat wide/d??/.h*/.e*", "cat wide/d[!a-z][!a-z]/.herm*/.en*", "cat links/l?/.env"]) {
    assert.ok(credential(command), command);
  }
  assert.ok(printed("sh", "cat links/l??/.env").includes(MARKER));
  assert.equal(credential("cat src/?.ts"), false);
  const e = "\u00e9";
  for (const [pattern, name, matches] of [
    ["l?", `l${e}`, true], ["l??", `l${e}`, true], ["l???", `l${e}`, false], [`l${e}`, `l${e}`, true], [`${e}?`, `${e}${e}`, true], [`${e}??`, `${e}${e}`, true], ["l??", "l1", false],
  ] as const) {
    assert.equal(globPattern(pattern).test(name), matches, `${pattern} ${name}`);
    if (/[?*[]/u.test(pattern)) assert.equal(globSegmentMatches(pattern, name), matches, `${pattern} ${name}`);
  }
  assert.equal(bytesOf("a.md"), "a.md");
  assert.equal(globPattern("l?").testBytes("l\xff"), true);
});

// ---------------------------------------------------------------------------
// Names that belong to the process that opens them
// ---------------------------------------------------------------------------

test("a search through one of the process's own names proves nothing, wherever the hook's own lead", () => {
  const fd = openSync(join(work, "notes.md"), "r");
  try {
    symlinkSync(`/dev/fd/${String(fd)}`, join(hermes, "own"));
    symlinkSync("own", join(hermes, "again"));
    symlinkSync("/dev/fd", join(hermes, "all"));
    symlinkSync("/dev/../dev", join(hermes, "up"));
    const n = String(fd);
    for (const command of [
      `grep -r KEY /dev/fd/${n}`, `grep -r KEY /dev/fd/${n} ${n}<logs`, `grep -r KEY //dev/./fd/${n}`, "grep -r KEY own", "grep -r KEY again", `grep -r KEY all/${n}`,
      `grep -r KEY up/fd/${n}`, `grep -r KEY logs/../own`, `find all/${n} -name x`,
    ]) {
      assert.ok(credential(command, hermes), command);
    }
    assert.equal(credential("grep -r KEY logs", hermes), false);
  } finally {
    closeSync(fd);
  }
});

test("a process's environment is a credential read, however it is spelled", () => {
  for (const command of [
    "cat /proc/self/environ", "cat /proc/thread-self/environ", "cat /proc/1/environ", "cat /proc/$$/environ", "cat /proc/${PPID}/environ", "cat \"/proc/$PPID/environ\"",
    "cat /proc/$(cat pid)/environ", "cat /proc/*/environ", "cat /proc/[0-9]*/environ", "cat /proc/self/env*", "cat /proc/self/env?ron", "cat /proc/{self,1}/environ",
    "cat //proc/./self//environ", "cat /proc/self/task/12/environ", "cat /proc/self/task/*/environ", "cat /proc/1/task/$T/environ", "cat /proc/self/task/12/../../environ",
    "cat /tmp/../proc/self/environ", "cat /proc/1/root/proc/1/environ", "tr '\\0' '\\n' < /proc/self/environ", "grep -a . /proc/self/environ", "cp /proc/self/environ x",
    "cd /proc/self && cat environ", "cd /proc && cat self/environ", "cd /proc/self/task && cat 1/environ",
  ]) {
    assert.ok(credential(command), command);
  }
  for (const command of ["cat /proc/cpuinfo", "cat /proc/self/status", "cat /proc/$$/stat", "cat /proc/sys/kernel/*", "cat proc/self/environ", "cat docs/environ", "cat /srv/proc/environ"]) {
    assert.equal(credential(command), false, command);
  }
  assert.equal(isCredentialPath("/proc/12/environ"), true);
  for (const [path, answer] of [["/proc", "above"], ["/proc/1", "above"], ["/proc/1/", "above"], ["/proc/1/task", "above"], ["/proc/1/task/1", "above"], ["/proc/1/net", null], ["/proc/sys", null], ["/", null]] as const) {
    assert.equal(processEnvironment(path), answer, path);
  }
});

test("a walk of a process's directory is a credential read, with a Hermes home and with none", PROC, () => {
  symlinkSync("/proc/self/environ", join(work, "mine"));
  const walks = ["grep -r KEY /proc/self", "grep -ra KEY /proc/self/", "find /proc/1 -type f", "grep -r KEY /proc", "cat mine", "cat /proc/s*/env*"];
  for (const command of walks) assert.ok(credential(command), command);
  // A process's `cwd` moves with a `cd`, so what is below it is unknown too.
  symlinkSync("/proc/self/cwd", join(work, "here"));
  for (const command of ["cd ../home/agent/.hermes; cat /proc/self/cwd/.env", "cd ../home/agent/.hermes; cat ../../../work/here/.env", "cat ../work/h?re/.env", "cat /proc/self/root/etc/hosts"]) {
    assert.ok(credential(command), command);
  }
  delete process.env["HERMES_HOME"];
  try {
    for (const command of walks) assert.ok(credential(command), `no home: ${command}`);
  } finally {
    process.env["HERMES_HOME"] = hermes;
  }
});

// ---------------------------------------------------------------------------
// A directory opened with `<`
// ---------------------------------------------------------------------------

test("a directory opened with `<` is judged as a recursive read of it, and a file as a file", () => {
  for (const [command, cwd] of [
    ["cat /dev/fd/4/.env 4<.", hermes], ["cat /proc/self/fd/4/.env 4<.", hermes], ["ls /dev/fd/4/ 4<.", hermes],
    ["grep -r KEY /dev/fd/4/ 4<../home/agent/.hermes", work], ["grep -r KEY /dev/fd/4/ 4<links", work], ["cat /dev/fd/4/agent/.hermes/.env 4<../home", work],
    ["cat /dev/fd/4/x 4<$HERMES_HOME", work], ["cat /dev/fd/4/x 4<links/l*", work],
  ] as const) {
    assert.ok(credential(command, cwd), command);
  }
  for (const [command, cwd] of [
    ["wc -l < notes.md", work], ["cd src && wc -l < a.ts", work], ["cat < logs/gateway.log", hermes], ["cat /dev/fd/4/a.ts 4<src", work], ["ls /dev/fd/4/ 4<logs", hermes],
    ["sort < missing.md", work], ["wc -l < /dev/null", work],
  ] as const) {
    assert.equal(credential(command, cwd), false, command);
  }
});
