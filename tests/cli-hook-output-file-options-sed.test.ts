/**
 * sed's in-place spellings, a script word before `-e`, the real backup
 * suffix, and main's `.git` class beside a git output (build-2, the fold of
 * review-a's read of #729 at 1b30ba4a).
 *
 * - M1: `refineSed` took a line for in-place only on an `-i…` word or the
 *   exact `--in-place`. `sed -Ei '' s/a/b/ APPROVAL.md` (BSD and GNU), `-I ''`
 *   and `-I.bak` (BSD), `-zi`/`-ui` and the `--in-pl` prefix (GNU) rewrite the
 *   file and were `read.shell`. One reading of sed's in-place word now serves
 *   the class, the scripts and the backups: a short cluster whose first of
 *   `e`, `f`, `i`, `I` is `i` or `I` (a letter sed does not know before it
 *   fails closed: in-place), and any `--in-place` prefix from `--i`. The
 *   hook's write landings read the same words, and `-He`, `-Hf` (BSD's `-H`)
 *   and GNU's `--expression` and `--file` prefixes are read as `-e` and `-f`.
 * - M2: BSD sed takes the first word that is no option for the script, even
 *   with an `-e` or `-f` after it (getopt stops there); GNU permutes and reads
 *   it as a file. Both readings are taken.
 * - S1: sed keeps only the last `-i` suffix (BSD: checked on this Mac; GNU:
 *   each `-i` replaces the one before). BSD's last is the last before its
 *   options end, GNU's the last on the line; both are read.
 * - S2: review-a's surviving mutants m4 (`-I` in the script reading) and m5
 *   (the hook's sed respell on a path-qualified sed).
 * - N1: a git output's protected class returned before main's `.git` reading
 *   of the same words, so `git log --output .approval/log/*` lost main's
 *   `vcs.history.rewrite`. It rides beside again.
 *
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

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-output-file-options-sed-")));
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
for (const path of ["APPROVAL.md", "README.md", "notes.md", "APPROVAL", ".approval/env", ".approval/log/events.jsonl", ".claude/settings.json"]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}

/** The hook chain's classes, or `REF:<code>` for a refused line. */
function hook(command: string): string[] | string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/**
 * Each row's line holds every class listed. A refused line is stricter than
 * any class, and passes, as `covers` takes it in the sibling file (#721,
 * stacked, refuses sed scripts it cannot read: `-i.x` read as a script, a
 * script file).
 */
function holdAll(rows: readonly (readonly [line: string, ...classes: string[]])[]): void {
  const wrong: string[] = [];
  for (const [line, ...classes] of rows) {
    const got = hook(line);
    if (typeof got === "string" && got.startsWith("REF:")) continue;
    const missing = typeof got === "string" ? classes : classes.filter((cls) => !got.includes(cls));
    if (missing.length > 0) wrong.push(`${line}: ${JSON.stringify(got)} lacks ${missing.join(",")}`);
  }
  assert.deepEqual(wrong, []);
}

test("M1: in-place sed in a cluster, BSD's -I and GNU's --in-place prefixes write the file", () => {
  holdAll([
    ['sed -Ei "" s/a/b/ APPROVAL.md', "policy.core"],
    ['sed -I "" s/a/b/ APPROVAL.md', "policy.core"],
    ['sed -I "" s/a/b/ .claude/settings.json', "policy.core"],
    ["sed -I.bak s/a/b/ APPROVAL.md", "policy.core"],
    ['sed -EI "" s/a/b/ APPROVAL.md', "policy.core"],
    ['sed -ri "" s/a/b/ APPROVAL.md', "policy.core"],
    ['sed -ni "" s/a/b/ APPROVAL.md', "policy.core"],
    ['sed -nI "" s/a/b/ APPROVAL.md', "policy.core"],
    ["sed -zi s/a/b/ APPROVAL.md", "policy.core"],
    ["sed -ui s/a/b/ APPROVAL.md", "policy.core"],
    ["sed -Hi.bak s/a/b/ APPROVAL.md", "policy.core"],
    ["sed -sui s/a/b/ APPROVAL.md", "policy.core"],
    ["sed --in-pl s/a/b/ APPROVAL.md", "policy.core"],
    ["sed --i=.bak s/a/b/ APPROVAL.md", "policy.core"],
    ["sed --i s/a/b/ .approval/log/events.jsonl", "log.mutate"],
    ["sed -I .bak s/a/b/ .approval/log/events.jsonl", "log.mutate"],
    // A letter sed does not know before the i: in-place (fail closed).
    ['sed -xi "" s/a/b/ APPROVAL.md', "policy.core"],
    // On a file no rule guards, the workspace write it is (main's read.shell beside: the seam).
    ['sed -Ei "" s/a/b/ README.md', "files.write.workspace", "read.shell"],
    ["sed -nI.bak s/a/b/ README.md", "files.write.workspace", "read.shell"],
    ["sed --in-pl s/a/b/ README.md", "files.write.workspace", "read.shell"],
    // The same spellings in the script and backup readings (m4: -I in the script reading).
    ['sed -I "" "w APPROVAL.md" README.md', "policy.core"],
    ['sed -Ei "" "w .claude/settings.json" README.md', "policy.core"],
    ["sed -nI de/settings.json s/a/b/ .clau", "policy.core"],
    // The hook's write landings read the same words (main's rules read -I as a read): a credential pattern stays guarded.
    ['sed -I "" s/a/b/ ~/.ssh/id*', "files.write.guarded"],
    ["sed --in-pl s/a/b/ ~/.ssh/id*", "files.write.guarded"],
  ]);
});

test("M2: a script word before -e or -f is read as BSD reads it, and as GNU's file", () => {
  holdAll([
    ['sed "w APPROVAL.md" -e p README.md', "policy.core"],
    ['sed -n "wAPPROVAL.md" -e p README.md', "policy.core"],
    ['sed "w .approval/log/events.jsonl" -e p README.md', "log.mutate"],
    ['sed -i "" "w APPROVAL.md" -e p README.md', "policy.core"],
    ['sed -i "" "w .claude/settings.json" -e p README.md', "policy.core"],
    ['sed -i "" "s/a/b/w APPROVAL.md" -e p README.md', "policy.core"],
    ['sed "w APPROVAL.md" -f s.sed README.md', "policy.core"],
    // GNU's reading of the same word, a file whose backup is APPROVAL.md.
    ["sed -i.md APPROVAL -e p README.md", "policy.core"],
    // BSD's -H before -e or -f (this Mac's sed writes the w file for each), and GNU's --expression prefix.
    ['sed -He"w APPROVAL.md" README.md', "policy.core"],
    ['sed --expr="w APPROVAL.md" README.md', "policy.core"],
    ["sed -Hf s.sed README.md", "files.write.guarded"],
  ]);
});

test("S1: the real backup suffix is the last, BSD's and GNU's, and an -e value is no suffix", () => {
  holdAll([
    ["sed -i.x -i.md s/a/b/ APPROVAL", "policy.core"],
    // BSD's options end at the script: its last suffix is .md.
    ["sed -i.md s/a/b/ APPROVAL -i.x", "policy.core"],
    // GNU reads every word: its last suffix is .md.
    ["sed -i.x -e s/a/b/ APPROVAL -i.md", "policy.core"],
    ["sed -i.md -e -i.x APPROVAL", "policy.core"],
    // GNU alone reads options after the script: an -e value there is no suffix either.
    ["sed s/a/b/ APPROVAL -i.md -e -i.x", "policy.core"],
    ["sed -i .x -I .md s/a/b/ APPROVAL", "policy.core"],
    // Every word from where BSD's options end is a file, a `-` word too.
    ["sed -i.md s/a/b/ -/../APPROVAL", "policy.core"],
  ]);
});

test("in-place files: BSD's words after its options end, `-` words too, read alike by the classifier and the hook", () => {
  holdAll([
    // This Mac's sed edits `-x`, `--` and `-e` as files once its options end (after the script).
    ['sed -i "" s/a/b/ -/../APPROVAL.md', "policy.core"],
    ['sed -i "" s/a/b/ -- -/../APPROVAL.md', "policy.core"],
    ['sed -I "" s/a/b/ -/../.approval/log/events.jsonl', "log.mutate"],
    ['cd .claude && sed -i "" s/a/b/ -/../settings.json', "policy.core"],
    // The hook's write landings take the classifier's file reader, not their own -e test.
    ["sed -i '' s/a/b/ -/../../.ssh/id*", "files.write.guarded"],
    ["sed -i '' -es/a/b/ ../.ssh/id*", "files.write.guarded"],
    ["sed -i '' --expr=s/a/b/ ../.ssh/id*", "files.write.guarded"],
    ["sed -i '' -ne s/a/b/p ../.ssh/id*", "files.write.guarded"],
    ["sed -I '' -Ee s/a/b/ ../.ssh/id*", "files.write.guarded"],
  ]);
});

test("GNU's -l takes the rest of its word (BSD's -l takes none): both readings of a cluster", () => {
  holdAll([
    // GNU: -l 5e, then the first word that is no option is the script.
    ['sed -l5e -n "w APPROVAL.md" README.md', "policy.core"],
    ['sed -n -l5e "w APPROVAL.md"', "policy.core"],
    // BSD (this Mac writes the w file): -l, then -e and its script.
    ['sed -e p -le "w APPROVAL.md" README.md', "policy.core"],
    // GNU: -l i is no in-place word, so .md stays the last suffix.
    ["sed -i.md -li s/a/b/ APPROVAL", "policy.core"],
    // GNU's -l N takes the next word, BSD's -l none: with any -l form, every word that is no option may be the script.
    ["sed -n -l 'w APPROVAL.md' p README.md", "policy.core"],
    ["sed -l 5 'w APPROVAL.md' README.md", "policy.core"],
    ["sed --line-length 5 'w .approval/log/events.jsonl' README.md", "log.mutate"],
  ]);
});

test("S2: the hook's sed respell reads a path-qualified sed (m5)", () => {
  holdAll([
    ['cd .claude && /usr/bin/sed -i "" "w settings.json" ../README.md', "policy.core"],
    ["cd .claude && /usr/bin/sed -n 'w settings.json' ../README.md", "policy.core"],
  ]);
});

test("N1: main's .git class rides beside a git output's protected class", () => {
  holdAll([
    ["git log --output .approval/log/*", "log.mutate", "vcs.history.rewrite", "read.shell"],
    ["git log --output=.claude/*", "policy.core", "vcs.history.rewrite", "read.shell"],
  ]);
});

test("review-a's second read (S1, S2): an in-place script's w targets come from a parse, and its word as GNU's file is not a pattern", () => {
  // False heavier answers at ba3e8b88, each now main's answer (read from main defb3f70 in this fixture):
  // S1, a script word with an unquoted expansion read as a pattern over its whole text; S2 c, a word of the
  // script text read as a w target where no w command or flag names it; S2 b, a literal `${…}` in the text.
  const asMain: Readonly<Record<string, string>> = {
    "sed -i '' 's#const R = .*#const R = \"'$S'/x\"#' tests/x.js": "files.write.workspace,files.write.guarded",
    "sed -i '' 's|x(|appendFileSync(\"'$V'\", |' f.js": "files.write.workspace,files.write.guarded",
    "sed -i '' 's#x = .*#x = \"'$V'P\";#' f.js": "files.write.workspace,files.write.guarded",
    "sed -i '' 's/the old approval.md wording/new text/' README.md": "files.write.workspace",
    "sed -i '' 's/write .claude\\/settings.json/x/' notes.md": "files.write.workspace",
    "sed -i '' 's/a built approval.md CLI/the new CLI/' README.md": "files.write.workspace",
    "sed -i '' 's/new/${HOME}/' notes.md": "files.write.workspace",
  };
  const changed: string[] = [];
  for (const [line, classes] of Object.entries(asMain)) {
    const got = hook(line);
    const text = typeof got === "string" ? got : got.join(",");
    if (text !== classes) changed.push(`${line}: ${text} (main ${classes})`);
  }
  assert.deepEqual(changed, []);
  // A real w command or flag, in every spelling both programs read, keeps its file's class.
  holdAll([
    ["sed -i '' '/x/w .claude/settings.json' README.md", "policy.core"],
    ["sed -i '' 's/a/b/gw APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 's/a/b/2w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 's/[/]/x/w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 's|a\\|b|c|w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 'y/abc/xyz/;w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' '1{p;w APPROVAL.md\n}' README.md", "policy.core"],
    ["sed -i '' $'1{p\nw APPROVAL.md\n}' README.md", "policy.core"],
    // GNU ends a label at `;`, BSD at the line's end: the w is GNU's command.
    ["sed -i '' 'b end; w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' '/a/,/b/!W .approval/log/events.jsonl' README.md", "log.mutate"],
    ["sed -i '' -e p -e 'w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 's/a/b/;s/c/d/w APPROVAL.md' README.md", "policy.core"],
    // A script this parse cannot read is read as before: every word a target.
    ["sed -i '' '1{w APPROVAL.md' README.md", "policy.core"],
    ["sed -i '' 'k approval.md new' README.md", "policy.core"],
    // GNU's file reading of a word that is not the script stays (review-a's rows).
    ["sed -i.md APPROVAL -e p README.md", "policy.core"],
    ["sed -i '' s/a/b/ -/../APPROVAL.md", "policy.core"],
  ]);
});

test("the w parse reads only a script that is the shell's bytes: a backslash kept in double quotes cannot hide a w", () => {
  // Inside double quotes the lexer drops the backslash of `\/`, which the
  // shell keeps: sed is handed `s/a\/b/w/;w APPROVAL.md`, an s with no flag
  // and then the command `w APPROVAL.md` (this Mac's sed wrote the file). The
  // lexer's text `s/a/b/w/;w APPROVAL.md` parses as an s whose w flag takes
  // the rest of the line, a file named `/;w APPROVAL.md`. Such a script keeps
  // main's every-word reading.
  holdAll([
    ['sed -i "" "s/a\\/b/w/;w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" "s/x\\/y/w/;w .claude/settings.json" README.md', "policy.core"],
    ['sed -i "" "s|a\\|b|w|;w APPROVAL.md" README.md', "policy.core"],
    ['sed -Ei "" "s/a\\/b/w/;w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" -e "s/a\\/b/w/;w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" -e"s/a\\/b/w/;w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" "s/a\\/b/w/;w .approval/log/events.jsonl" README.md', "log.mutate"],
    // GNU's file reading of the script word stays judged (main's operand pass).
    ["sed -Ei '' APPROVAL.md README.md", "policy.core"],
    ["sed -i '' APPROVAL.md README.md", "policy.core"],
    ["sed -I '' x APPROVAL.md", "policy.core"],
    // After a cd only the hook's own spelling pass places the name (its shapes carry the same words).
    ['cd .claude && sed -i "" "s/a\\/b/w/;w settings.json" ../README.md', "policy.core"],
    ['cd .claude && sed -n "s/a\\/b/w/;w settings.json" ../README.md', "policy.core"],
    ["cd .claude && sed -i '' 's/a/b/w settings.json' ../README.md", "policy.core"],
  ]);
  // A word of the script text that no w names, after a cd: no file (main's answer, read from main defb3f70).
  assert.deepEqual(hook("cd .claude && sed -i '' 's/the settings.json wording/new/' ../README.md"), ["read.shell", "files.write.workspace"]);
  // A double-quoted script that IS the shell's bytes is still parsed: main's answer.
  assert.deepEqual(hook('sed -i "" "s/the old approval.md wording/new text/" README.md'), ["files.write.workspace"]);
});

test("a script word with an expansion: its w targets read with the expansion opaque, where every expansion sits in a regex, replacement or y operand", () => {
  // The rule (the coordinator after e2abe45d): a script with no expansion is
  // parsed exactly. With an expansion, it is parsed with the expansion as
  // opaque text only where each `$` and backtick sits inside a regex, a
  // replacement or a y operand and no w file name holds one; any other place
  // (a label, a comment, an a/i/c text, a command position, the flags, a w
  // file name) keeps the every-word reading. In passes main has, main's own
  // reading stays beside. A hostile value holding the delimiter, a backslash
  // or a newline is outside the model (as main's `rg "$P"`).
  // Main defb3f70's answer in this fixture, unchanged (the expansion sits in a
  // regex or replacement, or the line is main's own reading):
  const asMain: Readonly<Record<string, string>> = {
    'sed -n "w ${X}APPROVAL.md" README.md': "policy.core,read.shell,files.write.guarded",
    'F=APPROVAL.md; sed -n "s/a/b/w $F" README.md': "read.shell,policy.core",
    'sed -n "s/a/b/w $F" README.md': "read.shell,files.write.guarded",
    'sed -n "/$P/w .claude/settings.json" README.md': "policy.core,read.shell,files.write.guarded",
    'sed -i "" "s/a/b/w $F" README.md': "files.write.workspace,files.write.guarded",
    'sed -i "" "w $F" README.md': "files.write.workspace,files.write.guarded",
    "sed -i '' \"s/foo $V/bar with words/\" README.md": "files.write.workspace,files.write.guarded",
    "sed -i '' \"s/approval.md $V/new wording/\" README.md": "files.write.workspace,files.write.guarded",
    "sed -i '' \"y/$A/xyz/;s/q/w/\" README.md": "files.write.workspace,files.write.guarded",
    // An expansion in a y operand, and a protected name merely in the text (ba3e8b88: policy.core).
    "sed -i '' \"y/$A/xyz/;s/the approval.md file/new/\" README.md": "files.write.workspace,files.write.guarded",
    "sed -i '' 's#path = .*#path = \"'$P'/w\"#' README.md": "files.write.workspace,files.write.guarded",
    "sed -i '' 's#const R = .*#const R = \"'$S'/x\"#' notes.md": "files.write.workspace,files.write.guarded",
    // A visible value holding the delimiter: the hook's resolved-word pass gives main's guarded (stated, not closed).
    "V='x/w APPROVAL.md'; sed -i '' \"s/a/$V/\" README.md": "read.shell,files.write.workspace,files.write.guarded",
  };
  const changed: string[] = [];
  for (const [line, classes] of Object.entries(asMain)) {
    const got = hook(line);
    const text = typeof got === "string" ? got : got.join(",");
    if (text !== classes) changed.push(`${line}: ${text} (main ${classes})`);
  }
  assert.deepEqual(changed, []);
  // A w target the line shows takes its true class: literal beside an
  // expansion in a regex or replacement (parsed), or a w file name with an
  // expansion resolved by the hook (every-word), or an expansion elsewhere
  // (every-word; with T=$'y\n', GNU sed 4.9 ends `1a $T` and runs `;w
  // APPROVAL.md`: the container wrote it). Literal scripts likewise.
  holdAll([
    ['F=APPROVAL.md; sed -i "" "w $F" README.md', "policy.core"],
    ['F=APPROVAL.md; C=README.md; sed -i "" "w $F" $C', "policy.core"],
    ['sed -i "" "s/a/$V/w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" "s/x/$V/;w APPROVAL.md" README.md', "policy.core"],
    ['sed -i "" "/$P/w .claude/settings.json" README.md', "policy.core"],
    ['sed -i "" "w ${X}APPROVAL.md" README.md', "policy.core"],
    ['sed -i "1a $T;w APPROVAL.md" README.md', "policy.core"],
    ['sed "1i $T;w APPROVAL.md" -e p README.md', "policy.core"],
    ['sed -i "" "# $C;w APPROVAL.md" README.md', "policy.core"],
    // After a cd only the hook's spelling pass places the name, from its shapes' expanding words.
    ['cd .claude && sed -i "1a $T;w settings.json" ../README.md', "policy.core"],
    ["sed -i '' 's/a/b/w APPROVAL.md' README.md", "policy.core"],
    ['sed -i "" "s/a/b/;w APPROVAL.md" README.md', "policy.core"],
    ["sed 'w APPROVAL.md' -e p README.md", "policy.core"],
  ]);
});

test("main's own passes keep main's w reading, a $ alone leaves a script parsed, and each program's backup takes its own suffix", () => {
  // Read from main defb3f70 in this fixture. Main's hook lands every sed
  // line's w words (in-place too) and judges `s/x/$` (the text split at `{`)
  // unreadable: that pass keeps main's reading, so these stay guarded.
  // A script whose only shell part is an unquoted `$V` is parsed (main never
  // modelled a value's content), so S1's script with a `w` letter in its
  // replacement is main's answer, not every protected class.
  // BSD's `sed -i 's/…/' f` takes the script word for its suffix and `f` for
  // its script, and fails (this Mac's sed: invalid command code); GNU's bare
  // `-i` writes no backup. No backup name then, so no unreadable one.
  const asMain: Readonly<Record<string, string>> = {
    "sed -i.bak 's/x/${HOME}/w out' README.md": "files.write.workspace,files.write.guarded",
    "sed -i 's/x/${HOME}/w out' README.md": "files.write.workspace,files.write.guarded",
    "sed -i '' 's#path = .*#path = \"'$P'/w\"#' README.md": "files.write.workspace,files.write.guarded",
    'sed -i "s/v=.*/v=${VER}/" README.md': "vcs.history.rewrite",
    // Both programs read `APPROVAL` as the script here (and fail: this Mac's sed, invalid command code A):
    // no file `APPROVAL`, so no backup `APPROVAL.md`.
    "sed -i.md APPROVAL README.md": "files.write.workspace",
    "sed --in-place=.md APPROVAL README.md": "files.write.workspace",
  };
  const changed: string[] = [];
  for (const [line, classes] of Object.entries(asMain)) {
    const got = hook(line);
    const text = typeof got === "string" ? got : got.join(",");
    if (text !== classes) changed.push(`${line}: ${text} (main ${classes})`);
  }
  assert.deepEqual(changed, []);
  // Real backups, each program's own (this Mac's sed wrote APPROVAL.md for `-i .md s/a/b/ APPROVAL`).
  holdAll([
    ["sed -i .md s/a/b/ APPROVAL", "policy.core"],
    ["sed -i .md -e p APPROVAL", "policy.core"],
    ["sed -i.md s/a/b/ APPROVAL", "policy.core"],
    ["sed -i.md -e p APPROVAL", "policy.core"],
    ["sed -n -i.md p APPROVAL", "policy.core"],
    ["sed --in-place=.md -e p APPROVAL", "policy.core"],
    ["sed -l 5 -i.md s/a/b/ APPROVAL", "policy.core"],
    ["sed -i.x -i.md s/a/b/ APPROVAL", "policy.core"],
  ]);
});

test("everyday sed lines answer as on main defb3f70, the in-place clusters as the workspace writes they are", () => {
  // Read from main's build in this fixture, except the clusters main read as reads (M1), whose read.shell rides beside.
  const want: Readonly<Record<string, string>> = {
    "sed -n '1,5p' README.md": "read.shell",
    "sed -E 's/a/b/' README.md": "read.shell",
    "sed -ne '/x/p' README.md": "read.shell",
    "sed -n -e '1,5p' -e '$p' README.md": "read.shell",
    "sed -e 's/a/b/' -e 's/c/d/' README.md": "read.shell",
    "sed 's/a/b/' README.md notes.md": "read.shell",
    "sed -i '' 's/old/new/' README.md": "files.write.workspace",
    'sed -i "" s/a/b/ notes.md': "files.write.workspace",
    "sed -i.bak 's/old/new/' README.md": "files.write.workspace",
    "sed -E -i '' 's/a/b/' README.md": "files.write.workspace",
    "sed -i -e 's/a/b/' README.md": "files.write.workspace",
    "sed -Ei '' 's/a/b/' README.md": "files.write.workspace,read.shell",
    "sed -I '' 's/a/b/' README.md": "files.write.workspace,read.shell",
    "sed --in-place 's/a/b/' README.md": "files.write.workspace",
    "git log --output=notes.txt": "read.shell",
  };
  const changed: string[] = [];
  for (const [line, classes] of Object.entries(want)) {
    const got = hook(line);
    const text = typeof got === "string" ? got : got.join(",");
    if (text !== classes) changed.push(`${line}: ${text} (want ${classes})`);
  }
  assert.deepEqual(changed, []);
});
