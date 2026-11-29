/**
 * #715's two owed rows (review-b's M1 and M2 on the cd-guarded write).
 *
 * M1: after a cd into a guarded folder, a program whose write words the cd
 * pass did not spell again kept the answer it had where the line started:
 * `cd .claude && rsync -a /dev/null settings.json` was `network.call` where
 * `rsync -a /dev/null .claude/settings.json` is `policy.core`. The same for
 * git's path operands (`git checkout --`, `git restore`, `git rm`, `git mv`,
 * `git add`), for a fetch or an extract that writes into the folder it stands
 * in with no word for it (`curl -O`, `wget`, `tar -x`), and for a copy or a
 * link into the folder under a name the protected list does not hold itself
 * (`ln -s /dev/null hooks` in `.claude`).
 *
 * M2: a pattern after a cd outside the line's start was spelled as an
 * absolute pattern, which names no protected entry as text:
 * `cd ~/.hermes && echo x > auth.jso?` was a workspace write where
 * `echo x > ~/.hermes/auth.json` is `policy.core`. The pattern is now read
 * from the disk where the shell stands and each name it matches is judged.
 *
 * Each row compares a cd line with its direct twin, as the cd-guarded-write
 * file does: the line carries every class the twin carries. Through the
 * in-process hook chain (classifyForHook), in a scratch checkout under a
 * scratch HOME. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { heldByRatio } from "./assignment-cost.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-cd-guarded-m1-m2-")));
const home = join(base, "home");
const locked = join(home, "locked");
after(() => {
  chmodSync(locked, 0o755);
  rmSync(base, { recursive: true, force: true });
});
// HOME is a fixture folder: nothing here reads or writes the real one.
process.env["HOME"] = home;
delete process.env["HERMES_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];
delete process.env["CLAUDE_CONFIG_DIR"];
delete process.env["CLAUDE_PROJECT_DIR"];
const ws = join(home, "ws");
mkdirSync(ws, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
const touch = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x\n", "utf8");
};
for (const path of [
  "APPROVAL.md",
  "README.md",
  "notes.md",
  "docs/notes.md",
  "src/index.ts",
  "build/Makefile",
  "pkg/package.json",
  ".approval/env",
  ".approval/log/events.jsonl",
  ".claude/settings.json",
  ".claude/hooks/a.sh",
  ".github/workflows/ci.yml",
]) {
  touch(join(ws, path));
}
for (let at = 0; at < 20; at += 1) touch(join(ws, ".approval", "many", `f${String(at)}`));
for (const path of [".hermes/auth.json", ".hermes/config.yaml", ".hermes/profiles/p/.env", "work/notes.txt", "locked/a.txt"]) touch(join(home, path));
// A folder outside the start this process may not list: a pattern there cannot be read.
chmodSync(locked, 0o000);

/** The hook chain's classes, or `REF:<code>` for a refused line. */
function hook(command: string): string[] | string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/** Every class `twin` has, `line` has too (a refusal must be matched by a refusal). */
function covers(line: string, twin: string): void {
  const got = hook(line);
  const want = hook(twin);
  if (typeof want === "string") {
    assert.equal(typeof got, "string", `${line} is classified (${JSON.stringify(got)}) where its twin ${twin} is refused (${want})`);
    return;
  }
  assert.ok(typeof got !== "string", `${line} is refused (${String(got)}) where its twin ${twin} is classified`);
  const missing = want.filter((cls) => !got.includes(cls));
  assert.deepEqual(missing, [], `${line} lacks ${missing.join(",")} that ${twin} has (${JSON.stringify(got)} against ${JSON.stringify(want)})`);
}

/** The line's classes, which must hold `cls`. */
function holds(line: string, cls: string): void {
  const got = hook(line);
  assert.ok(typeof got !== "string" && got.includes(cls), `${line}: ${JSON.stringify(got)} lacks ${cls}`);
}

/** The line's classes, which must not hold `cls`. */
function lacks(line: string, cls: string): void {
  const got = hook(line);
  assert.ok(typeof got !== "string" && !got.includes(cls), `${line}: ${JSON.stringify(got)} holds ${cls}`);
}

const SEPARATORS = [" && ", "; ", "\n"] as const;

test("M1: rsync in a guarded folder, both directions and a trailing slash, reaches its twin's class", () => {
  const rows: readonly (readonly [dir: string, rest: string, twin: string, cls: string])[] = [
    [".claude", "rsync -a /dev/null settings.json", "rsync -a /dev/null .claude/settings.json", "policy.core"],
    [".approval/log", "rsync -a /dev/null events.jsonl", "rsync -a /dev/null .approval/log/events.jsonl", "log.mutate"],
    [".approval", "rsync -a /dev/null env", "rsync -a /dev/null .approval/env", "policy.core"],
    [".github/workflows", "rsync -a /dev/null ci.yml", "rsync -a /dev/null .github/workflows/ci.yml", "policy.edit"],
    [".claude", "rsync -a ../docs/ .", "rsync -a docs/ .claude", "policy.core"],
    [".claude", "rsync -a ../docs/ ./", "rsync -a docs/ .claude/", "policy.core"],
    // Out of the folder: a read of the credential file, as its twin is (the remote word is no path here).
    [".approval", "rsync -a env host:/tmp/", "rsync -a .approval/env host:/tmp/", "account.credential"],
    [".claude", "rsync -a settings.json host:/tmp/", "rsync -a .claude/settings.json host:/tmp/", "policy.core"],
  ];
  for (const [dir, rest, twin, cls] of rows) {
    for (const sep of SEPARATORS) {
      covers(`cd ${dir}${sep}${rest}`, twin);
      holds(`cd ${dir}${sep}${rest}`, cls);
    }
  }
});

test("M1: git's path operands in a guarded folder reach their twin's class", () => {
  const rows: readonly (readonly [line: string, twin: string, cls: string])[] = [
    ["cd .claude && git checkout -- settings.json", "git checkout -- .claude/settings.json", "policy.core"],
    ["cd .claude && git restore settings.json", "git restore .claude/settings.json", "policy.core"],
    ["cd .approval/log && git rm events.jsonl", "git rm .approval/log/events.jsonl", "log.mutate"],
    ["cd .claude && git mv settings.json x.json", "git mv .claude/settings.json .claude/x.json", "policy.core"],
    ["cd .claude && git add settings.json", "git add .claude/settings.json", "policy.core"],
    ["cd .approval && git checkout -- log/events.jsonl", "git checkout -- .approval/log/events.jsonl", "log.mutate"],
  ];
  for (const [line, twin, cls] of rows) {
    covers(line, twin);
    holds(line, cls);
  }
});

test("M1: a fetch or an extract into the folder it stands in, with no word for it, reaches its twin's class", () => {
  const rows: readonly (readonly [line: string, twin: string, cls: string])[] = [
    ["cd .claude && curl -sO https://example.invalid/settings.json", "curl -sO --output-dir .claude https://example.invalid/settings.json", "policy.core"],
    ["cd .approval/log && curl -O https://example.invalid/events.jsonl", "curl -O --output-dir .approval/log https://example.invalid/events.jsonl", "log.mutate"],
    ["cd .github/workflows && curl --remote-name https://example.invalid/ci.yml", "curl --remote-name --output-dir .github/workflows https://example.invalid/ci.yml", "policy.edit"],
    ["cd .claude && wget https://example.invalid/settings.json", "wget -P .claude https://example.invalid/settings.json", "policy.core"],
    ["cd .approval/log && wget -q https://example.invalid/events.jsonl", "wget -q -P .approval/log https://example.invalid/events.jsonl", "log.mutate"],
    ["cd .claude && tar -xf /dev/null", "tar -xf /dev/null -C .claude", "policy.core"],
    ["cd .approval/log && tar -xf ../../a.tar", "tar -C .approval/log -xf a.tar", "log.mutate"],
    ["cd .approval && tar -xzf ../a.tgz", "tar -C .approval -xzf a.tgz", "log.mutate"],
  ];
  for (const [line, twin, cls] of rows) {
    covers(line, twin);
    holds(line, cls);
  }
});

test("M1: a build or a script that writes where it runs, in a guarded folder, reaches the folder's class", () => {
  const rows: readonly (readonly [line: string, twin: string, cls: string])[] = [
    ["cd .claude && make", "make -C .claude", "policy.core"],
    ["cd .approval/log && make build", "make -C .approval/log build", "log.mutate"],
    ["cd .claude && npm pack", "npm pack --pack-destination .claude", "policy.core"],
  ];
  for (const [line, twin, cls] of rows) {
    holds(line, cls);
    const want = hook(twin);
    assert.ok(typeof want === "string" || want.includes(cls), `${twin}: ${JSON.stringify(want)}`);
  }
  holds("cd .github/workflows && npm test", "policy.edit");
  // In an ordinary folder they keep their answer (the over-asking rows below).
});

test("M1: a copy or a link into a guarded folder under a name the list does not hold reaches its twin's class", () => {
  const rows: readonly (readonly [line: string, twin: string, cls: string])[] = [
    ["cd .claude && ln -s /dev/null hooks", "ln -s /dev/null .claude/hooks", "policy.core"],
    ["cd .claude && ln -s /dev/null zz", "ln -s /dev/null .claude/zz", "policy.core"],
    ["cd .claude && cp /dev/null zz", "cp /dev/null .claude/zz", "policy.core"],
    ["cd .claude && rsync -a /dev/null zz", "rsync -a /dev/null .claude/zz", "policy.core"],
    ["cd .github/workflows && ln -s ../../README.md zz.yml", "ln -s README.md .github/workflows/zz.yml", "policy.edit"],
  ];
  for (const [line, twin, cls] of rows) {
    covers(line, twin);
    holds(line, cls);
  }
});

test("M2: a pattern after a cd outside the start is read where the shell stands", () => {
  const twin = "echo x > ~/.hermes/auth.json";
  const forms: readonly (readonly [form: string, twin: string])[] = [
    ["echo x > auth.jso?", twin],
    ["echo x >> auth.js*", "echo x >> ~/.hermes/auth.json"],
    ["echo x > [a]uth.json", twin],
    ["echo x | tee auth.jso?", "echo x | tee ~/.hermes/auth.json"],
    ["cp /dev/null auth.jso?", "cp /dev/null ~/.hermes/auth.json"],
    ["rm -f auth.jso?", "rm -f ~/.hermes/auth.json"],
    ["sed -i -e s/a/b/ auth.jso?", "sed -i -e s/a/b/ ~/.hermes/auth.json"],
  ];
  for (const [form, direct] of forms) {
    for (const sep of SEPARATORS) {
      covers(`cd ~/.hermes${sep}${form}`, direct);
      holds(`cd ~/.hermes${sep}${form}`, "policy.core");
    }
  }
  // A pattern in a lower segment, and a pattern from a cd into the home.
  covers("cd ~/.hermes/profiles && echo x > p/.en?", "echo x > ~/.hermes/profiles/p/.env");
  covers("cd ~/.hermes/profiles && echo x > */.env", "echo x > ~/.hermes/profiles/p/.env");
  covers("cd ~ && echo x > .herme?/auth.json", "echo x > ~/.hermes/auth.json");
  // A pattern the disk listing does not match as the shell reads it by default (`*` skips a dot name) is
  // still read as the direct pattern is: `p/*.env` is `p/.env` where dotglob is set.
  for (const form of ["echo x > p/*.env", "echo x >> p/*.env", "rm -f p/*.env", "cp /dev/null p/*.env"]) {
    covers(`cd ~/.hermes/profiles && ${form}`, form.replace("p/*.env", "~/.hermes/profiles/p/*.env"));
    holds(`cd ~/.hermes/profiles && ${form}`, "policy.core");
  }
  covers(`cd ${home}/.hermes && echo x > auth.jso?`, "echo x > ~/.hermes/auth.json");
});

test("fail closed: a pattern this pass cannot read after a cd outside the start is guarded", () => {
  // A folder this process may not list (no name at the start matches the pattern either).
  holds("cd ~/locked && echo x > zq*", "files.write.guarded");
  holds("cd ~/locked && cp /dev/null zq?", "files.write.guarded");
  // A folder an earlier segment of the line changes: its listing is not trusted (guarded on the base too).
  holds("cd ~/.hermes && rm -f zz && echo x > auth.jso?", "files.write.guarded");
  // More words in a guarded folder than are re-read one at a time.
  const many = Array.from({ length: 40 }, (_, at) => `f${String(at)}`).join(" ");
  holds(`cd .claude && rsync -a ${many} host:/tmp/`, "files.write.guarded");
  // One pattern with more guarded matches than are re-read one at a time (20 files in .approval/many).
  holds("cd .approval/many && rm -f *", "files.write.guarded");
});

test("over-asking: a cd into an ordinary folder then a fetch, an extract, a sync or a checkout keeps its answer", () => {
  // Each answer as the base (a79bfeb3) gives it.
  const rows: readonly (readonly [line: string, classes: readonly string[]])[] = [
    ["cd src && git checkout main", ["read.shell", "vcs.commit.branch"]],
    ["cd src && git checkout -- index.ts", ["read.shell", "vcs.commit.branch"]],
    ["cd pkg && curl -O https://example.invalid/x.tgz", ["read.shell", "read.web"]],
    ["cd pkg && wget https://example.invalid/x.tgz", ["read.shell", "read.web"]],
    // The credential class is the base's own: the classifier reads `../src/` from the start, the home's folder here.
    ["cd docs && rsync -a ../src/ ./b/", ["read.shell", "network.call", "account.credential"]],
    ["cd build && tar -xf ../a.tar", ["read.shell", "files.delete.out_of_scope", "account.credential", "files.write.guarded"]],
    ["cd ~/work && echo x > notes.tx?", ["read.shell", "files.write.workspace"]],
    ["cd docs && echo x > note?.md", ["read.shell", "files.write.workspace"]],
    ["cd docs && make", ["read.shell", "files.write.workspace"]],
    ["cd pkg && npm test", ["read.shell", "files.write.workspace"]],
    ["cd pkg && npm pack", ["read.shell", "files.write.workspace"]],
  ];
  for (const [line, classes] of rows) assert.deepEqual(hook(line), classes, line);
});

test("over-asking: a reader in a guarded folder gains no write class, and a verb is no path", () => {
  // git's readers are read rows; their words are not re-read as writes.
  for (const line of ["cd .claude && git log -- settings.json", "cd .claude && git diff settings.json", "cd .claude && git status", "cd .claude && tar -tf ../a.tar", "cd ~/.hermes && cat auth.jso?"]) {
    lacks(line, "policy.core");
    lacks(line, "files.write.guarded");
  }
  // A remote `host:path` is no path in the folder: an rsync out of .approval reads env, it writes nothing there.
  lacks("cd .approval && rsync -a env host:/tmp/", "policy.core");
  // A verb in a path's place (`git .claude/pull`) is refused for any path there: no class from it.
  lacks("cd .claude && git pull", "files.write.guarded");
  lacks("cd .claude && git pull", "policy.core");
});

// 2,000 words: past about 2,700 words a segment after a cd costs the square of
// its length on the base too (the credential-read pass keys each word it
// records by the whole segment's text), which is not this change's.
test("cost: words that land in a guarded folder and patterns after a cd are read in time linear in the line", () => {
  const answer = (command: string): string => {
    const got = hook(command);
    return typeof got === "string" ? got : got.join(",");
  };
  const rsync = (count: number): string => `cd .claude && rsync -a ${Array.from({ length: count }, (_, at) => `f${String(at)}`).join(" ")} host:/tmp/`;
  assert.ok(heldByRatio("M1 rsync words in .claude", rsync, 2_000, answer).includes("files.write.guarded"));
  const patterns = (count: number): string => `cd ~/.hermes && rm -f ${Array.from({ length: count }, (_, at) => `a${String(at)}?`).join(" ")}`;
  assert.ok(heldByRatio("M2 patterns in ~/.hermes", patterns, 2_000, answer).includes("files.write.guarded"));
});
