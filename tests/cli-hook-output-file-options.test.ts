/**
 * An output file a reader or a writer names in an option is judged as a
 * write, with the true class of the path (build-2, output-file-options).
 *
 * Review-a's read of #721 found two lines that write the policy file and were
 * not classed as a guarded write, on main and in the released 0.4.9:
 * - M2: `sed -i "" "w APPROVAL.md" README.md` was `files.write.workspace`.
 *   Without `-i` the same `w` took `policy.core`: the reader's own outputs
 *   ({@link readWriteTargets}) were judged only while the segment's class was
 *   a read, and `-i` makes it a workspace write, where the positional scan
 *   takes the word `w APPROVAL.md` for prose (it holds a blank).
 * - M3: `git log --output=APPROVAL.md` was `read.shell`: git's own write words
 *   (`gitWriteTargets`, which reads `--output` for every verb) fed only the
 *   `.git` rule, never the protected-path classes.
 * The sweep the lead asked for found the same shape in other programs the
 * classifier lists: a value joined by `=` that the positional scan never
 * reads (`tar --create --file=F`, `base64 --output=F`, a writer tool's
 * `--output-file=F`), the file a decompression lands in (`gunzip F.gz`
 * writes `F`), the name `curl -O` and `wget` take from the URL, and the
 * directory `gh run download -D` fills.
 *
 * Each row compares the line with its redirection twin (`echo x > F`): the
 * line carries every protected class the twin carries. A file the text cannot
 * read is the guarded answer. Everyday lines answer exactly as on main.
 * Through the in-process hook chain (classifyForHook), in a scratch checkout
 * under a scratch HOME, beside the temp folder's other files. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-output-file-options-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});
// HOME is a fixture folder, and the checkout sits under it: nothing here reads the real one.
process.env["HOME"] = join(base, "home");
delete process.env["HERMES_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];
delete process.env["CLAUDE_CONFIG_DIR"];
delete process.env["CLAUDE_PROJECT_DIR"];
delete process.env["CLAUDE_SCRATCHPAD_DIR"];
delete process.env["CLAUDE_CODE_SCRATCHPAD_DIR"];
const ws = join(base, "home", "ws");
mkdirSync(ws, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
for (const path of [
  "APPROVAL.md",
  "README.md",
  "notes.md",
  "in.txt",
  "src/a.ts",
  "patches/.keep",
  ".approval/env",
  ".approval/log/events.jsonl",
  ".claude/settings.json",
  ".github/workflows/ci.yml",
]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}

/** The hook chain's classes, or `REF:<code>` for a refused line. */
function hook(command: string): string[] | string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/** The protected classes: what a twin's answer must be matched by. */
const PROTECTED = ["policy.core", "log.mutate", "policy.edit", "account.credential", "vcs.history.rewrite", "files.write.guarded"];

/** Every protected class `twin` has, `line` has too (a refusal must be matched by a refusal). */
function covers(line: string, twin: string): void {
  const got = hook(line);
  const want = hook(twin);
  if (typeof want === "string") {
    assert.equal(typeof got, "string", `${line} is classified (${JSON.stringify(got)}) where its twin ${twin} is refused (${want})`);
    return;
  }
  assert.ok(typeof got !== "string", `${line} is refused (${String(got)}) where its twin ${twin} is classified`);
  const missing = want.filter((cls) => PROTECTED.includes(cls) && !got.includes(cls));
  assert.deepEqual(missing, [], `${line} lacks ${missing.join(",")} that ${twin} has (${JSON.stringify(got)} against ${JSON.stringify(want)})`);
}

/** The line's classes, which must hold `cls`. */
function holds(line: string, cls: string): void {
  const got = hook(line);
  assert.ok(typeof got !== "string" && got.includes(cls), `${line}: ${JSON.stringify(got)} lacks ${cls}`);
}

/** A line whose output the text cannot read: the guarded answer, or a stricter one; never a plain allow. */
function guarded(line: string): void {
  const got = hook(line);
  if (typeof got === "string") return;
  assert.ok(
    got.some((cls) => PROTECTED.includes(cls) || cls === "files.delete.out_of_scope"),
    `${line}: ${JSON.stringify(got)} has no guarded class where its output cannot be read`,
  );
}

test("M2: sed's w with -i writes its file, with the file's true class", () => {
  const rows: readonly (readonly [line: string, file: string])[] = [
    ['sed -i "" "w APPROVAL.md" README.md', "APPROVAL.md"],
    ['sed -i "w .claude/settings.json" README.md', ".claude/settings.json"],
    ['sed -i "" "s/a/b/w .approval/log/events.jsonl" README.md', ".approval/log/events.jsonl"],
    ['sed -i.bak "w APPROVAL.md" README.md', "APPROVAL.md"],
    ['sed --in-place -e "w APPROVAL.md" README.md', "APPROVAL.md"],
    ['sed --in-place=.bak -e p -e "W APPROVAL.md" README.md', "APPROVAL.md"],
    ['sed -i -n "w APPROVAL.md" README.md', "APPROVAL.md"],
    ["sed -i '' -e 's/a/b/w APPROVAL.md' README.md", "APPROVAL.md"],
    ['sed -i "" "1w .github/workflows/ci.yml" README.md', ".github/workflows/ci.yml"],
    ['sed -i "" "w .approval/env" README.md', ".approval/env"],
    ['sed -i "" "w .git/config" README.md', ".git/config"],
  ];
  for (const [line, file] of rows) covers(line, `echo x > ${file}`);
  holds('sed -i "" "w APPROVAL.md" README.md', "policy.core");
  holds('sed -i "" "s/a/b/w .approval/log/events.jsonl" README.md', "log.mutate");
  holds('sed -i "" "w .git/config" README.md', "vcs.history.rewrite");
});

test("M2: a sed script read from a file may write anything: the guarded answer", () => {
  guarded("sed -f script.sed README.md");
  guarded("sed -i '' -f script.sed README.md");
  guarded("sed -n --file=script.sed README.md");
});

test("M3: git's --output writes its file on every verb, with the file's true class", () => {
  const rows: readonly (readonly [line: string, file: string])[] = [
    ["git log --output=APPROVAL.md", "APPROVAL.md"],
    ["git log -1 --output .claude/settings.json", ".claude/settings.json"],
    ["git diff --output=APPROVAL.md", "APPROVAL.md"],
    ["git show --output=.approval/log/events.jsonl", ".approval/log/events.jsonl"],
    ["git log --outp=APPROVAL.md", "APPROVAL.md"],
    ["git blame --output=APPROVAL.md README.md", "APPROVAL.md"],
    ["git rev-list --output=APPROVAL.md HEAD", "APPROVAL.md"],
    ["git shortlog --output=APPROVAL.md HEAD", "APPROVAL.md"],
    ["git reflog --output=.github/workflows/ci.yml", ".github/workflows/ci.yml"],
    ["git stash show --output=APPROVAL.md", "APPROVAL.md"],
    ["git --no-pager diff --output=APPROVAL.md", "APPROVAL.md"],
    ['git log --output="APPROVAL.md"', "APPROVAL.md"],
    ["git log --output='.claude/settings.json'", ".claude/settings.json"],
    ["git log --output=.approval/env", ".approval/env"],
  ];
  for (const [line, file] of rows) covers(line, `echo x > ${file}`);
  holds("git log --output=APPROVAL.md", "policy.core");
  holds("git show --output=.approval/log/events.jsonl", "log.mutate");
  holds("git stash show --output=APPROVAL.md", "policy.core");
});

test("every form: a glob, a brace, a variable set on the line, a relative path after a followed cd", () => {
  const rows: readonly (readonly [line: string, twin: string])[] = [
    ["git log --output=APPROVAL.m?", "echo x > APPROVAL.m?"],
    ["git log --output={APPROVAL.md,notes.md}", "echo x > {APPROVAL.md,notes.md}"],
    ["F=APPROVAL.md; git log --output=$F", "F=APPROVAL.md; echo x > $F"],
    ["cd .claude && git log --output=settings.json", "cd .claude && echo x > settings.json"],
    // sed writes a `w` name as its literal text (a `?` in it is a `?`); the
    // shell's brace expansion of an unquoted script word does reach it.
    ["sed -i '' -e w{APPROVAL.md,notes.md} README.md", "echo x > APPROVAL.md"],
    ["cd .approval && sed -i '' 'w log/events.jsonl' ../README.md", "cd .approval && echo x > log/events.jsonl"],
    ["tar --create --file=APPROVAL.m? README.md", "echo x > APPROVAL.m?"],
    ["cd .claude && curl -O https://x.invalid/settings.json", "cd .claude && echo x > settings.json"],
  ];
  for (const [line, twin] of rows) covers(line, twin);
});

test("fail closed: an output the text cannot read is the guarded answer", () => {
  guarded("git log --output=$X");
  guarded('git log --output="$(echo x)"');
  guarded("cd $X && git log --output=settings.json");
  guarded("gunzip -N x.gz");
  guarded('curl -O "$URL"');
  guarded("tree -R -L 2");
});

test("the sweep: an output named by an option or a landing is judged with its true class", () => {
  const rows: readonly (readonly [line: string, file: string])[] = [
    ["tar --create --file=APPROVAL.md README.md", "APPROVAL.md"],
    ["tar -cf x.tar --index-file=APPROVAL.md README.md", "APPROVAL.md"],
    ["tar -tf x.tar --index-file=APPROVAL.md", "APPROVAL.md"],
    ["tar -x --directory=.claude -f x.tar", ".claude/settings.json"],
    ["tar -c --listed-incremental=APPROVAL.md -f x.tar README.md", "APPROVAL.md"],
    ["base64 --output=APPROVAL.md README.md", "APPROVAL.md"],
    ["base64 --out=.claude/settings.json README.md", ".claude/settings.json"],
    ["base64 -i README.md -oAPPROVAL.md", "APPROVAL.md"],
    ["gunzip APPROVAL.md.gz", "APPROVAL.md"],
    ["gunzip -f .claude/settings.json.gz", ".claude/settings.json"],
    ["gunzip -k .approval/log/events.jsonl.gz", ".approval/log/events.jsonl"],
    ["gunzip -S .x APPROVAL.md.x", "APPROVAL.md"],
    ["curl -O https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["curl -sSLO https://x.invalid/a/APPROVAL.md?x=1", "APPROVAL.md"],
    ["curl --remote-name https://x.invalid/APPROVAL%2Emd", "APPROVAL.md"],
    ["wget https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["wget -c https://x.invalid/x/APPROVAL.md", "APPROVAL.md"],
    ["wget -x -nH https://x.invalid/.claude/settings.json", ".claude/settings.json"],
    ["gh run download -D .claude 1", ".claude/settings.json"],
    ["gh run download --dir=.claude 1", ".claude/settings.json"],
    ["gh release download --dir=.claude v1", ".claude/settings.json"],
    ["gh release download --output=APPROVAL.md v1", "APPROVAL.md"],
    ["eslint --output-file=APPROVAL.md src", "APPROVAL.md"],
    ["npx eslint --output-file=.claude/settings.json src", ".claude/settings.json"],
    ["tsc --outFile=APPROVAL.md", "APPROVAL.md"],
    ["vitest run --outputFile=.approval/log/events.jsonl", ".approval/log/events.jsonl"],
    ["jest --outputFile=APPROVAL.md", "APPROVAL.md"],
    ["cd .claude && file -C -m x", ".claude/x.mgc"],
  ];
  for (const [line, file] of rows) covers(line, `echo x > ${file}`);
  holds("tar --create --file=APPROVAL.md README.md", "policy.core");
  holds("gunzip APPROVAL.md.gz", "policy.core");
  holds("curl -O https://x.invalid/APPROVAL.md", "policy.core");
  holds("gh run download -D .claude 1", "policy.core");
});

test("the coordinator's security reads: negated booleans, --url, gh's words in any order, names the server chooses", () => {
  const rows: readonly (readonly [line: string, file: string])[] = [
    // `--no-spider` turns the spider off: wget downloads and writes (wget 1.25 on this Mac wrote the file).
    ["wget --no-spider https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["wget --spider --no-spider https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["wget -x --no-force-directories -nH https://x.invalid/x/APPROVAL.md", "APPROVAL.md"],
    // `--url` hands curl its URL as an option value (curl 8.7.1 with -O wrote the URL's name).
    // wget's landing options are not modelled: the last of -x/-nd wins, --cut-dirs, booleans with =value.
    ["wget -nd -x -nH https://x.invalid/.claude/settings.json", ".claude/settings.json"],
    ["wget --cut-dirs=1 -x -nH https://x.invalid/a/.claude/settings.json", ".claude/settings.json"],
    ["wget --spider=off https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["wget --force-directories=on --no-host-directories https://x.invalid/.claude/settings.json", ".claude/settings.json"],
    ["curl -O --url https://x.invalid/APPROVAL.md", "APPROVAL.md"],
    ["curl --url=https://x.invalid/a/APPROVAL.md --remote-name", "APPROVAL.md"],
    // gh's noun and action are not at fixed places.
    ["gh run -R o/r download --dir .claude 1", ".claude/settings.json"],
    ["gh release -R o/r download --output=APPROVAL.md v1", "APPROVAL.md"],
    ["gh release download --skip-existing -D .claude v1", ".claude/settings.json"],
    // The real-program differential: sed -i's backup suffix (GNU reads a `*` as the file's name), file -C's magic.mgc.
    ["sed -i'.claude/*' 's/a/b/' README.md", ".claude/README.md"],
    ["sed --in-place='.approval/log/*' 's/a/b/' events.jsonl", ".approval/log/events.jsonl"],
    ["cd .claude && file -C -m ../src/a.ts", ".claude/magic.mgc"],
    // The fourth to sixth reads: long-option prefixes, letters in a cluster before -i, words after --, wget's host folder.
    ["sed --in='.claude/*' 's/a/b/' README.md", ".claude/README.md"],
    ["sed -bi'.claude/*' 's/a/b/' README.md", ".claude/README.md"],
    ["sed -i'.claude/*' -- 's/a/b/' -notes.md", ".claude/-notes.md"],
    ["cd .claude && file --comp -m ../src/a.ts", ".claude/magic.mgc"],
    ["wget -x --cut-dirs=1 https://.claude/a/settings.json", ".claude/settings.json"],
    ["wget -x https://u:p@.claude/settings.json", ".claude/settings.json"],
    ["F=APPROVAL.md; npx eslint --output-file=$F src", "APPROVAL.md"],
    ["npx eslint --output-file={APPROVAL.md,x} src", "APPROVAL.md"],
    // A name the server chooses lands in the folder: a guarded folder takes its class.
    ["cd .claude && curl -OJ https://x.invalid/a", ".claude/settings.json"],
    ["curl -OJ --output-dir .claude https://x.invalid/a", ".claude/settings.json"],
    ["cd .claude && wget -r https://x.invalid/", ".claude/settings.json"],
    ["cd .claude && wget --content-disposition https://x.invalid/a", ".claude/settings.json"],
    ["cd .claude && wget --trust-server-names https://x.invalid/a", ".claude/settings.json"],
    ["wget -i urls.txt -P .claude", ".claude/settings.json"],
  ];
  for (const [line, file] of rows) covers(line, `echo x > ${file}`);
  holds("wget --no-spider https://x.invalid/APPROVAL.md", "policy.core");
  // A landing set by a config the hook cannot read (wget -e / --execute / --config, curl -K / --config): main's fetch-output-unknown.
  holds("wget -e output_document=APPROVAL.md https://x.invalid/a", "policy.core");
  holds("wget --execute=dir_prefix=.claude https://x.invalid/a", "policy.core");
  holds("wget --config=cfg https://x.invalid/a", "policy.core");
  holds("curl -K cfg -O https://x.invalid/a", "policy.core");
  guarded("gunzip --na x.gz");
  // The seventh read: a URL's file stricter than the unknown answer (the log) answers beside an unknown option.
  holds("wget --frobnicate -x -nH https://x.invalid/.approval/log/events.jsonl", "log.mutate");
  holds("wget -e x=y -x -nH https://x.invalid/.approval/log/events.jsonl", "log.mutate");
  // and an unknown option beside an ordinary URL keeps main's answer and rule (command-class-hermes-home-organs pins it).
  holds("wget --frobnicate https://x.invalid/APPROVAL.md", "policy.core");
  // file takes any unique prefix of --compile (file 5.41 here: --co compiled, --c was refused).
  covers("cd .claude && file --co -m ../src/a.ts", "echo x > .claude/magic.mgc");
  holds("curl -O --url https://x.invalid/APPROVAL.md", "policy.core");
  // A gh flag before the noun is refused on main (unclassified); a refusal, or the folder's class.
  const ghFirst = hook("gh -R o/r run download --dir=.claude 1");
  assert.ok(typeof ghFirst === "string" || ghFirst.includes("policy.core"), JSON.stringify(ghFirst));
  holds("gh run -R o/r download --dir=.claude 1", "policy.core");
});

test("main's class rides beside each raise (the seam: no line loses a class main gives)", () => {
  const rows: readonly (readonly [line: string, mainClass: string, raised: string])[] = [
    ['sed -i "" "w APPROVAL.md" README.md', "files.write.workspace", "policy.core"],
    ['sed -i "" "w .git/config" README.md', "files.write.workspace", "vcs.history.rewrite"],
    ["git log --output=APPROVAL.md", "read.shell", "policy.core"],
    ["git stash show --output=APPROVAL.md", "vcs.commit.branch", "policy.core"],
    ["curl -O https://x.invalid/APPROVAL.md", "read.web", "policy.core"],
    ["curl --output-dir .claude -O https://x.invalid/settings.json", "read.web", "policy.core"],
    ["wget https://x.invalid/APPROVAL.md", "read.web", "policy.core"],
    ["tar --create --file=APPROVAL.md README.md", "files.write.workspace", "policy.core"],
    ["gh run download -D .claude 1", "read.vcs.remote", "policy.core"],
  ];
  for (const [line, mainClass, raised] of rows) {
    holds(line, mainClass);
    holds(line, raised);
  }
});

test("everyday lines answer exactly as on main defb3f70", () => {
  // Read from main's build in this fixture (a scratch checkout under a scratch HOME).
  const before: Readonly<Record<string, string>> = {
    "curl -o file.tgz https://x.invalid/a.tgz": "read.web",
    "curl -O https://x.invalid/a.tgz": "read.web",
    "curl -sSLO https://x.invalid/v1/pkg-1.0.tgz": "read.web",
    "git format-patch -o patches/ HEAD~1": "REF:unclassified",
    "sort -o out.txt in.txt": "read.shell",
    "wget -O x https://x.invalid/a": "read.web",
    "wget https://x.invalid/a.tgz": "read.web",
    "git log --output=notes.txt": "read.shell",
    "git log --oneline -5": "read.shell",
    "git diff HEAD~1 -- src": "read.shell",
    "git show --stat HEAD": "read.shell",
    "sed -i '' 's/old/new/' README.md": "files.write.workspace",
    "sed -n '1,5p' README.md": "read.shell",
    "sed -n 's/a/b/w out.txt' README.md": "read.shell",
    "tar -czf out.tgz src": "files.write.workspace",
    "tar --create --file=out.tar src": "files.write.workspace",
    "tar -xzf pkg.tgz": "files.write.workspace,files.write.guarded",
    "gunzip x.gz": "files.write.workspace",
    "gunzip -c x.gz": "read.shell",
    "base64 -o out.b64 README.md": "files.write.workspace",
    "base64 --output=out.b64 README.md": "files.write.workspace",
    "npx eslint src": "files.write.workspace",
    "npx eslint --output-file=report.txt src": "files.write.workspace",
    "tsc --outDir=dist": "files.write.workspace",
    "gh run download -D out 1": "read.vcs.remote",
    "gh run download 1": "read.vcs.remote",
    "curl -OJ https://x.invalid/a": "read.web",
    "wget --content-disposition https://x.invalid/a": "read.web",
    "wget -r https://x.invalid/": "read.web",
    "wget -i urls.txt": "read.web",
  };
  const changed: string[] = [];
  for (const [line, classes] of Object.entries(before)) {
    const got = hook(line);
    const text = typeof got === "string" ? got : got.join(",");
    if (text !== classes) changed.push(`${line}: ${text} (main ${classes})`);
  }
  assert.deepEqual(changed, []);
});
