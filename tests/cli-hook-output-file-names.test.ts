/**
 * #729's new shape (lead ruling L67634, L67637): a guarded name on a sed
 * line, or on a git line with an output option, takes that file's class. No
 * sed script is parsed.
 *
 * - sed: the name counts in any word that is a script under BSD's or GNU's
 *   reading of the options (the first word that is no option, each `-e` /
 *   `--expression` value, attached forms), and anywhere on an in-place line
 *   (`-i`, `-Ei`, `-I`, `--in-place` prefixes). A name that is only an input
 *   file of a sed that edits nothing answers as main (`sed -n 1,40p
 *   APPROVAL.md` is a read).
 * - git with `--output` (any verb): a name in any word.
 * - "Appears in": the word's text, the text with the shell's backslashes
 *   taken out, `$'…'` decoded; folded as the protected list folds; a glob or
 *   brace piece read by the write-pattern machinery; a piece placed from the
 *   line's own `cd`; and, in the hook, a piece that is a symbolic link, by its
 *   real path.
 * - The names come from every list the gate guards with (the coordinator's
 *   read of the first build): the protected list, the credential rows, a git
 *   directory, and the hook's guarded write list. Their classes ride beside
 *   the segment's own: nothing the walk gives is taken away.
 *
 * Plan's read of e4870f19 (READ-APRV729-e4870f19): M1 (a GNU label ended by a
 * blank hid a `w`), M2 (a `w` inside a `bash -c` string), M3 (`-Ei` on the
 * approval home's env file lost policy.core), and the three shapes of plan's
 * answer L67635.
 *
 * In-process hook chain (classifyForHook) in a scratch checkout under a
 * scratch HOME; and the spawned built hook for the decisions. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";
import { classifyCommand } from "../src/core/command-class.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-output-file-names-")));
after(() => rmSync(base, { recursive: true, force: true }));
const HOME = join(base, "home");
process.env["HOME"] = HOME;
for (const name of ["HERMES_HOME", "APPROVAL_HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "APPROVAL_HUMAN"]) delete process.env[name];
const ws = join(HOME, "ws");
mkdirSync(ws, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
for (const path of ["APPROVAL.md", "README.md", "f", ".approval/env", ".claude/settings.json", "../.ssh/authorized_keys"]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}
// A link whose own name is not guarded (the lead's link close, L67637), one
// sed takes attached to its letter (`wx`), and two dangling ones (a target
// that does not exist yet: a settings file, a policy file in a new folder).
symlinkSync("APPROVAL.md", join(ws, "lnk"));
symlinkSync("APPROVAL.md", join(ws, "x"));
symlinkSync(".claude/settings.local.json", join(ws, "dang"));
symlinkSync("newdir/APPROVAL.md", join(ws, "dang2"));
// A two-hop chain through a linked folder: `chain` -> `linkdir/hop`, `linkdir`
// -> `deep/realdir`, `hop` -> `../../APPROVAL.md` (read from the folder's real
// path it is the policy file; from `linkdir` as spelled it is outside the checkout).
mkdirSync(join(ws, "deep", "realdir"), { recursive: true });
symlinkSync("../../APPROVAL.md", join(ws, "deep", "realdir", "hop"));
symlinkSync("deep/realdir", join(ws, "linkdir"));
symlinkSync("linkdir/hop", join(ws, "chain"));
// A link that never ends (a loop).
symlinkSync("loop", join(ws, "loop"));
// A `..` through a linked folder: `sub2` -> `elsewhere/inner`, so the kernel
// reads `sub2/../../gate/APPROVAL.md` as `gate/APPROVAL.md` in the checkout,
// and `sub2/../../nogate/x.md` as a folder that does not exist.
mkdirSync(join(ws, "elsewhere", "inner"), { recursive: true });
mkdirSync(join(ws, "gate"), { recursive: true });
writeFileSync(join(ws, "gate", "APPROVAL.md"), "x\n", "utf8");
symlinkSync("elsewhere/inner", join(ws, "sub2"));
symlinkSync("sub2/../../gate/APPROVAL.md", join(ws, "glink"));
symlinkSync("sub2/../../nogate/x.md", join(ws, "glink2"));
// A link to the git directory, and a folder link into the approval home
// (`sub3/../env` is `.approval/env` to the kernel, `env` to the text).
symlinkSync(".git", join(ws, "lngit"));
mkdirSync(join(ws, ".approval", "inner"), { recursive: true });
symlinkSync(".approval/inner", join(ws, "sub3"));
// A folder link into the agent's settings folder, and a link to that link
// (plan's M1 at 10459164: `cd cl` lands the shell in `.claude/`).
symlinkSync(".claude", join(ws, "cl"));
symlinkSync("cl", join(ws, "cl2"));
const WS = realpathSync(ws);

/** The hook chain's classes, or `REF:<code>` for a refused line. */
function classes(command: string): string[] {
  const result = classifyForHook(command, [], WS).result;
  return result.ok ? [...result.classes] : [`REF:${result.code}`];
}

/** Each line takes policy.core (a guarded write the line names). */
const CORE: readonly string[] = [
  // M1: a GNU label ended by a blank.
  "sed -i 'b x w APPROVAL.md' README.md",
  "sed -Ei 'b x w APPROVAL.md' README.md",
  "sed -Ei 'b x w .claude/settings.json' README.md",
  "sed -Ei -e 'b x w APPROVAL.md' -e ':x' README.md",
  "sed -i -e 'b x w APPROVAL.md' -e ':x' README.md",
  "sed --in-place 't x w APPROVAL.md' README.md",
  "sed -i 's/a/b/;t x w APPROVAL.md' README.md",
  // M2: inside a -c string, the dropped backslash.
  "bash -c \"sed -i '' 's/a\\/b/w/;w APPROVAL.md' README.md\"",
  "bash -c \"sed -Ei 's/a\\/b/w/;w APPROVAL.md' README.md\"",
  "sh -c \"sed -Ei '/a\\/b/s/x/y/w APPROVAL.md' README.md\"",
  // M3: the approval home's env file, in place by a cluster.
  "sed -Ei s/a/b/ .approval/env",
  "sed -nEi s/a/b/ .approval/env",
  // Plan's three shapes (L67635): case, a split inside -c, a glob or brace piece.
  "sed -n 'w approval.md' f",
  "bash -c \"sed -i '' 'w APPR''OVAL.md' f\"",
  "sed -n w\\ {APPROVAL,x}.md f",
  // S3's two survivors at e4870f19.
  'sed -i "s/a/b/;1a $T;w APPROVAL.md" README.md',
  "sed -i '' $'1a\\\\\\nfoo\\nw APPROVAL.md' README.md",
  // Escapes and splits.
  "sed -n $'w \\x41PPROVAL.md' f",
  "sed -n 'w APPR''OVAL.md' f",
  'sed -n "w APPROVAL\\.md" f',
  // A name completed by the line's own cd.
  "cd .claude && sed -n 'w settings.json' f",
  "cd .claude && sed -i 'b x w settings.json' ../README.md",
  // A name glued to the letter before it, or with a backslash sed is handed.
  "sed -n 'wAPPROVAL.md' f",
  "sed -i '' 's/a/b/w.claude/settings.json' README.md",
  "sed -n 'w APPROVAL\\.md' f",
  // A name in the text, where the path it opens names nothing: the name's own class.
  "sed -n 's/APPROVAL.md/x/p' f",
  // git with an output option: a name in any word.
  "git log --output=APPROVAL.md",
  "git log -p --output=out.txt -- APPROVAL.md",
];

/** Lines that answer as main does (reads of a guarded file, git without an output option). */
const AS_MAIN: readonly (readonly [string, string[]])[] = [
  ["sed -n 1,40p APPROVAL.md", ["read.shell"]],
  ["sed -n 5p .claude/settings.json", ["read.shell"]],
  ["git log -p -- APPROVAL.md", ["read.shell"]],
  ["git diff --stat APPROVAL.md", ["read.shell"]],
  ["sed -n 'p' README.md", ["read.shell"]],
  // A remote URL trimmed: `.git` in a script's text with a `$` the shell reads as text.
  ["git remote get-url origin | sed 's/\\.git$//'", ["read.vcs.remote", "read.shell"]],
  ["sed -e 's/\\.git$//' f", ["read.shell"]],
  ['sed -n "s/\\.git\\$//p" f', ["read.shell"]],
];

test("a guarded name in a script word, or anywhere on an in-place line, takes policy.core", () => {
  const wrong: string[] = [];
  for (const line of CORE) {
    const got = classes(line);
    if (!got.includes("policy.core") && !got.includes("REF:unclassified")) wrong.push(`${line}: ${got.join(",")}`);
  }
  assert.deepEqual(wrong, []);
});

/** Each line, and the class it must carry beside its own (the coordinator's rows: `.git`, a credential, the guarded list). */
const LISTS: readonly (readonly [string, string])[] = [
  ["sed -i '' 'w .git/config' README.md", "vcs.history.rewrite"],
  ["sed -i '' 's/a/b/w .git/hooks/pre-commit' README.md", "vcs.history.rewrite"],
  ["bash -c \"sed -i '' 'w .git/config' README.md\"", "vcs.history.rewrite"],
  ["cd .git && sed -i '' 'w config' ../README.md", "vcs.history.rewrite"],
  ["sed -Ei '' 'w .git/config' README.md", "vcs.history.rewrite"],
  ["sed -i '' 'w ~/.ssh/authorized_keys' f", "files.write.guarded"],
  ["bash -c \"sed -i '' 'w ~/.ssh/authorized_keys' f\"", "files.write.guarded"],
  ["sed -n 'r .approval/env' f", "account.credential"],
  ["sed -i '' 'r .approval/env' f", "account.credential"],
  // The segment's own class stays beside the name's.
  ["sed -Ei '' 'w .git/config' README.md", "files.write.workspace"],
  ["sed -i 'b x w APPROVAL.md' README.md", "files.write.workspace"],
  ["sed -i 'b x w APPROVAL.md' README.md", "policy.core"],
];

test("a name from the git directory, the credential rows or the guarded list takes its class, beside the segment's own", () => {
  const wrong: string[] = [];
  for (const [line, cls] of LISTS) {
    const got = classes(line);
    if (!got.includes(cls)) wrong.push(`${line}: ${got.join(",")} lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
});

test("the classifier alone gives a .git name its class, and an in-place line's option word counts too", () => {
  // Without the hook's git-dir pass: the classifier's own `.git` reading of the name rule.
  for (const line of ["sed -i '' 'w .git/config' README.md", "sed -i '' 's/a/b/w .git/hooks/pre-commit' README.md"]) {
    const result = classifyCommand(line, []);
    assert.ok(result.ok && result.classes.includes("vcs.history.rewrite"), `${line}: ${JSON.stringify(result)}`);
  }
  // "Anywhere on an in-place line" (L67634): a word that is no script and no file, a backup suffix here.
  assert.ok(classes("sed -i.APPROVAL.md p README.md").includes("policy.core"));
});

test("on a line that spells .git indirectly, both layers carry main 03c106ba's classes (an unfollowable cd, ~, =cmd)", () => {
  // Each row: the line, main's hook classes, main's classifier classes (03c106ba, measured).
  const rows: readonly (readonly [string, string[], string[]])[] = [
    [`echo '.git'; cd "$D" && sed -i '' 'w config' f`, ["read.shell", "vcs.history.rewrite", "files.write.guarded"], ["read.shell", "vcs.history.rewrite"]],
    [`echo '.git'; cd "$D" && sed -n 'w config' f`, ["read.shell", "vcs.history.rewrite", "account.credential", "files.write.guarded"], ["read.shell", "vcs.history.rewrite"]],
    ["D=.git; cd $D && sed -i '' 'w config' f", ["read.shell", "vcs.history.rewrite"], ["read.shell", "vcs.history.rewrite"]],
    ["echo '.git'; sed -i '' 's/a$/b/' f", ["read.shell", "vcs.history.rewrite", "files.write.guarded"], ["read.shell", "vcs.history.rewrite"]],
    ["echo '.git'; cd ~/x && sed -i '' 'w config' f", ["read.shell", "vcs.history.rewrite"], ["read.shell", "vcs.history.rewrite"]],
    ["echo '.git'; sed -i '' 'w ~/config' f", ["read.shell", "files.write.workspace"], ["read.shell", "files.write.workspace"]],
    ["echo '.git'; sed -n 'w config' =ls", ["read.shell"], ["read.shell"]],
  ];
  const wrong: string[] = [];
  for (const [line, hook, pure] of rows) {
    const got = classes(line);
    const result = classifyCommand(line, []);
    const gotPure = result.ok ? [...result.classes] : [`REF:${result.code}`];
    for (const cls of hook) if (!got.includes(cls)) wrong.push(`${line}: hook lacks ${cls}`);
    for (const cls of pure) if (!gotPure.includes(cls)) wrong.push(`${line}: classifier lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
  // A name the shell expands keeps the git-dir class on such a line.
  assert.ok(classes(`echo '.git'; sed -i '' "w $D/config" f`).includes("vcs.history.rewrite"));
});

test("an in-place spelling main reads as a read keeps main's every-word reading of its script", () => {
  // Main defb3f70's classes for these lines (main reads `-Ei` as a read): each is kept.
  const main: readonly (readonly [string, string[]])[] = [
    ["sed -Ei $'1b x\\nw APPROVAL.md' README.md", ["policy.core", "read.shell", "policy.edit"]],
    ["sed -Ei $'1b x\\x0aw APPROVAL.md' README.md", ["policy.core", "read.shell", "policy.edit"]],
  ];
  const wrong: string[] = [];
  for (const [line, want] of main) {
    const got = classes(line);
    for (const cls of want) if (!got.includes(cls)) wrong.push(`${line}: ${got.join(",")} lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
});

test("one reading in place, the other a read: the classes of both (main's read classes kept)", () => {
  // Main defb3f70's classes in this fixture; each line keeps them, and its in-place classes ride beside.
  const main: readonly (readonly [string, string[]])[] = [
    ["sed -I '' p .approval/env", ["account.credential"]],
    ["sed -Ei '' s/a/b/ .approval/env", ["account.credential"]],
    ["sed -n p -i .approval/env", ["policy.core"]],
    ["sed -- -i .approval/env", ["policy.core"]],
    ["sed -I '' s/a/b/ README.md", ["read.shell"]],
  ];
  const wrong: string[] = [];
  for (const [line, want] of main) {
    const got = classes(line);
    for (const cls of want) if (!got.includes(cls)) wrong.push(`${line}: ${got.join(",")} lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(classes("sed -I '' p .approval/env").includes("policy.core"));
});

test("a write main gives its own class keeps it (a workspace .env is no credential path)", () => {
  assert.deepEqual(classes("sed -i '' 'w .env' f"), ["files.write.workspace"]);
});

test("a glob piece that can name a guarded file takes the guarded answer", () => {
  const got = classes("sed -n w\\ APPROV* f");
  assert.ok(got.includes("policy.core") || got.includes("files.write.guarded"), got.join(","));
});

test("a piece that is a link takes its real file's class (hook), an attached name and a dangling link's target too", () => {
  const wrong: string[] = [];
  const rows: readonly (readonly [string, string])[] = [
    ["sed -n 'w lnk' f", "policy.core"],
    ["sed -n 'wx' f", "policy.core"],
    ["sed -i '' 's/a/b/wx' f", "policy.core"],
    ["sed -n 'w dang' f", "policy.core"],
    ["sed -i '' 'w dang2' f", "policy.core"],
    ["sed -n 'w.git/config' f", "vcs.history.rewrite"],
    // A flag before the letter: the text after every w is a name.
    ["sed -i '' 's/a/b/gwx' f", "policy.core"],
    ["sed -n '1!wx' f", "policy.core"],
    ["sed -n 'w chain' f", "policy.core"],
    // A link that cannot be read does not stop the pass: the policy file later on the line still counts.
    ["sed -n 'w loop' f", "files.write.guarded"],
    ["sed -n 'w loop;s/a/b/' f; sed -n 'w lnk' f", "policy.core"],
    // Nine and more w letters in one piece: the last names are still read (and the line also asks).
    ["sed -n 's/wwwwwwwwww/x/wx' f", "policy.core"],
    ["sed -n 's/wwwwwwwwww/x/wx' f", "files.write.guarded"],
    ["cd .claude && sed -n 's/wwwwwwwwww/x/wsettings.json' ../f", "policy.core"],
    // A `..` through a linked folder: by the real path, else the ask.
    ["sed -n 'w glink' f", "policy.core"],
    ["sed -n 'w glink2' f", "files.write.guarded"],
    // A link into .git: main's read-mode reading (the git-dir pass's own walk) and, in place, the link pass.
    ["sed -n 'w lngit/config' f", "vcs.history.rewrite"],
    ["sed -i '' 'w lngit/config' f", "vcs.history.rewrite"],
    // A `..` after a linked folder: the kernel's path is judged, existing or not.
    ["sed -n 'w sub3/../env' f", "policy.core"],
    ["sed -i '' 'w sub3/../newfile' f", "policy.core"],
    // Past an unfollowable cd an absolute link is still read.
    [`cd "$D" && sed -n 'w ${WS}/lnk' f`, "policy.core"],
    // Past a cd the pass cannot follow, a relative name is not left unchecked.
    ['cd "$D" && sed -n \'w out\' f', "files.write.guarded"],
    ["cd $D && sed -i '' 's/a/b/' f", "files.write.guarded"],
    // ... where main's own answer has no ask (the link pass's own; planted fault n19).
    ["D=.claude; cd $D && sed -i -e s/a/b/ settings.json", "files.write.guarded"],
    ["cd -P .claude && sed -i -e s/a/b/ settings.json", "files.write.guarded"],
    // A cd INTO a linked folder (plan's M1 at 10459164): the name lands where the kernel puts it.
    ["cd cl && sed -i '' 'w settings.json' ../f", "policy.core"],
    ["cd cl && sed -i '' 's/a/b/w settings.json' ../f", "policy.core"],
    ["cd cl; sed -i '' '1w settings.local.json' ../f", "policy.core"],
    ["(cd cl && sed -i '' 'w settings.json' ../f)", "policy.core"],
    ["cd cl && sed -i.bak 'w settings.json' ../f", "policy.core"],
    ["cd ./cl/ && sed -n 'w settings.json' ../f", "policy.core"],
    ["cd ./cl/ && sed -I '' 'w settings.json' ../f", "policy.core"],
    ["cd cl2 && sed -i '' 'w settings.json' ../f", "policy.core"],
    ["cd ./sub3/ && sed -n 'w ../env' ../f", "policy.core"],
    ["cd lngit && sed -i '' 'w config' ../f", "vcs.history.rewrite"],
  ];
  for (const [line, cls] of rows) {
    const got = classes(line);
    if (!got.includes(cls)) wrong.push(`${line}: ${got.join(",")} lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
});

test("plan's three surviving mutants at 10459164: a glued lower-case name, the link cap, a glued home path", () => {
  // mu01: letter case folded inside a glued piece (BSD wrote APPROVAL.md on this case-folding volume).
  assert.ok(classes("sed -i '' 's/a/b/wapproval.md' f").includes("policy.core"));
  assert.ok(classes("sed -i '' 's/x/y/;wagents.md' f").includes("policy.edit"));
  // mu07: past the link pass's cap the line is the guarded ask, never an allow.
  const many = Array.from({ length: 300 }, (_, at) => `s/a/a${String(at)}/`).join(";");
  assert.ok(classes(`sed -i '' '${many};w lnk' f`).includes("files.write.guarded"));
  // mu17: the hook's home anchors read inside a glued piece.
  assert.ok(classes(`sed -i '' 's/a/b/w${HOME}/.zshrc' f`).includes("files.write.guarded"));
});

test("review-a's real-line causes A to D (RULED L67821): a word that names no file adds nothing, wherever the shell stands", () => {
  // Each line holds no guarded name and no word sed opens a file through: no class main does not give.
  const rows: readonly (readonly [string, readonly string[]])[] = [
    // A: a cd the hook cannot place, then a print or a plain in-place edit.
    ["cd $V && sed -n 10,20p notes.md", ["files.write.guarded"]],
    ["V=/Users/x/proj; cd $V; sed -n 1,40p notes.md", ["files.write.guarded"]],
    [`V=${WS}/sub; cd $V; sed -n 5p notes.md`, ["files.write.guarded"]],
    // B: a variable address on a line that spells nothing of .git.
    ['sed -n "${V%-*},${V#*-}p" CLAIMS.md', ["vcs.history.rewrite"]],
    ['sed -n "$V p" CLAIMS.md', ["vcs.history.rewrite"]],
    // C: a print after a cd into a protected tree.
    ["cd .hermes/hermes-agent && sed -n 10,20p run_agent.py", ["policy.core"]],
    ["cd .claude/commands && sed -n 1,5p x.md", ["policy.core"]],
    // D: the remote's name trimmed inside a substitution after a cd the hook cannot place.
    ["cd $V && R=$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\\.git$##')", ["REF:opaque", "vcs.history.rewrite"]],
  ];
  const wrong: string[] = [];
  for (const [line, never] of rows) {
    const got = classes(line);
    for (const cls of never) if (got.includes(cls)) wrong.push(`${line}: ${got.join(",")} has ${cls}`);
  }
  assert.deepEqual(wrong, []);
  // ... while a line that carries a guarded name, or a word that may name a file, still asks or takes its class.
  assert.ok(classes("D=.claude; cd $D && sed -i -e s/a/b/ settings.json").includes("files.write.guarded"));
  assert.ok(classes("cd .claude && sed -n 'w settings.json' f").includes("policy.core"));
  assert.ok(classes("cd .approval && sed -n 'r env' f").includes("account.credential"));
});

test("main's every-word reading of a read's script stays (the boundary: main's passes unchanged, the name rule beside)", () => {
  // Main defb3f70's answers in this fixture, each kept whole.
  const main: readonly (readonly [string, string[]])[] = [
    ["sed -n 'w .git/config' f", ["vcs.history.rewrite", "files.write.guarded"]],
    ["sed -n 'w ~/.ssh/authorized_keys' f", ["read.shell", "files.write.guarded"]],
    ["sed -n 'w out.txt' f", ["read.shell"]],
    ["sed -e 's/a/b/' -e 'w x2' f", ["read.shell"]],
  ];
  const wrong: string[] = [];
  for (const [line, want] of main) {
    const got = classes(line);
    for (const cls of want) if (!got.includes(cls)) wrong.push(`${line}: ${got.join(",")} lacks ${cls}`);
  }
  assert.deepEqual(wrong, []);
});

test("M3: every in-place spelling carries what its -i twin carries (the env file, a computed name)", () => {
  for (const file of [".approval/env", '"APPROVAL$S"', ".claude/settings.json"]) {
    const twin = classes(`sed -i s/a/b/ ${file}`);
    for (const spelling of ["-Ei", "-nEi", "-ri", "-zi", "-I", "-E -i", "--in-place -E"]) {
      const got = classes(`sed ${spelling} s/a/b/ ${file}`);
      for (const cls of twin) assert.ok(got.includes(cls), `${spelling} ${file}: ${got.join(",")} lacks ${cls}`);
    }
  }
});

test("reads of a guarded file and git without an output option answer as main", () => {
  for (const [line, expected] of AS_MAIN) assert.deepEqual(classes(line), expected, line);
});

// The spawned built hook: decisions under a policy whose default and read.* are autonomous.
function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  delete env["APPROVAL_HUMAN"];
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

let calls = 0;
function hookVerdict(dir: string, command: string): string {
  calls += 1;
  const body = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "names", tool_use_id: `names-${String(calls)}`, cwd: dir, tool_name: "Bash", tool_input: { command } });
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--dir", dir, "--timeout", "1s"], dir, body);
  assert.equal(run.code, 0, run.stderr);
  const nested = (JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput ?? {};
  const permission = String(nested["permissionDecision"]);
  if (permission !== "deny") return permission;
  const why = String(nested["permissionDecisionReason"]);
  return `deny ${why.slice(0, why.indexOf(":"))}`;
}

test("the built hook refuses the M1, M2 and M3 originals and allows the reads", () => {
  const policy = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: autonomous", '  approval_ttl: "1h"', "  on_expiry: reject", "classes:", "  read.*:", "    autonomy: autonomous", "  files.write.workspace:", "    autonomy: autonomous", "  policy.core:", "    autonomy: human-only", "  account.credential:", "    autonomy: manual", "```", ""].join("\n");
  writeFileSync(join(WS, "APPROVAL.md"), policy, "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], WS);
  assert.equal(attested.code, 0, attested.stderr);
  const wrong: string[] = [];
  for (const line of ["sed -Ei 'b x w APPROVAL.md' README.md", "bash -c \"sed -Ei 's/a\\/b/w/;w APPROVAL.md' README.md\"", "sed -Ei s/a/b/ .approval/env"]) {
    const verdict = hookVerdict(WS, line);
    if (!verdict.startsWith("deny")) wrong.push(`${line}: ${verdict}`);
  }
  for (const line of ["sed -n 1,40p APPROVAL.md", "sed -n 5p .claude/settings.json", "git log -p -- APPROVAL.md", "git diff --stat APPROVAL.md"]) {
    const verdict = hookVerdict(WS, line);
    if (verdict !== "allow") wrong.push(`${line}: ${verdict}, expected allow`);
  }
  assert.deepEqual(wrong, []);
});
