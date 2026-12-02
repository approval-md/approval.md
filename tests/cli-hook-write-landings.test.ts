/**
 * Write landings, the disk half (design v4, writes outside the workspace).
 *
 * Every case builds real directories and real symlinks under a temp root, with
 * HOME a fixture folder inside it, and classifies through `classifyForHook`:
 * nothing here runs a command line. The file tools go through the compiled CLI
 * (`approval hook claude-code`) against an attested policy, and the open
 * window through `approval gate open` in process.
 *
 * The contract under test, in order of weight:
 *
 * 1. Under a policy that does not opt in, the only change is an ADDED
 *    `files.write.guarded` entry, for the guarded list and for a target that
 *    cannot be read: every class main gave stays where it was.
 * 2. The guarded class is judged on the word as spelled and on every landing,
 *    before any root.
 * 3. The resolver gives up rather than guessing.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { readPathEntry } from "../src/cli/git-dir-writes.js";
import { listGlobWriteDirsFor } from "../src/cli/glob-listing.js";
import { chmodPlainArgv, chmodRelaxedShape, classifyForHook, hookSettingsReads, HOOK_SETTINGS_MAX_BYTES, readTar, refineWriteLandings, resolveWriteScope, WRITE_SCOPE_OFF, memoDiskReads, writeLandingJudgements, writeLandingMemo, type WriteScopeContext } from "../src/cli/hook.js";
import { classifyCommandInThisReading } from "../src/core/command-class.js";
import { withNamesAsSpelled } from "../src/core/name-fold.js";
import { commandGate } from "../src/cli/gate-window.js";
import { classifyCommand } from "../src/core/command-class.js";
import type { Streams } from "../src/cli/main.js";
import type { Prompter, SecretRead } from "../src/cli/prompt.js";

/** dist/tests/x.test.js -> dist/src/cli/main.js */
const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const GUARDED = "files.write.guarded";
const OUT = "files.write.out_of_scope";
const WORKSPACE = "files.write.workspace";
const DELETE_OUT = "files.delete.out_of_scope";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-write-landings-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});

// HOME is a fixture folder: nothing here reads or writes the real one.
const home = join(base, "home");
process.env["HOME"] = home;
// The seats that run this suite set CLAUDE_CONFIG_DIR to a real config folder:
// a test that inherited it would judge (and read) the real one. Each case
// below that needs it sets it, and puts it back (S2).
delete process.env["CLAUDE_CONFIG_DIR"];
delete process.env["CLAUDE_PROJECT_DIR"];
mkdirSync(join(home, ".ssh", "sub"), { recursive: true });
writeFileSync(join(home, ".zshrc"), "# rc\n", "utf8");
const ws = join(base, "ws");
const outside = join(base, "outside");
mkdirSync(join(ws, "scripts"), { recursive: true });
mkdirSync(join(ws, "sub"), { recursive: true });
mkdirSync(join(ws, "a.d"), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(ws, "a"), "a", "utf8");
writeFileSync(join(ws, "scripts", "one.sh"), "", "utf8");
writeFileSync(join(ws, "scripts", "two.sh"), "", "utf8");
symlinkSync(join(home, ".ssh", "sub"), join(ws, "link"));
symlinkSync(join(home, ".zshrc"), join(ws, "rc"));
symlinkSync(outside, join(ws, "link-out"));

/** A policy that opts in, rooted at the workspace. */
function optedIn(declared?: string[]): WriteScopeContext {
  return resolveWriteScope(ws, ws, {
    version: "0.1",
    classes: { [OUT]: { autonomy: "supervised-retro" } },
    ...(declared === undefined ? {} : { write_scope: { roots: declared } }),
  });
}

interface Seen {
  ok: boolean;
  segments: Array<[cls: string, rule: string]>;
  classes: string[];
  notes: string;
}

function see(command: string, scope: WriteScopeContext = WRITE_SCOPE_OFF, cwd = ws): Seen {
  const refined = classifyForHook(command, [], cwd, [], false, [], false, scope);
  if (!refined.result.ok) return { ok: false, segments: [], classes: [], notes: refined.result.code };
  return {
    ok: true,
    segments: refined.result.segments.map((segment) => [segment.class, segment.rule]),
    classes: refined.result.classes,
    notes: refined.notes.join("\n"),
  };
}

/** The classes before this design's pass: what the chain gave when only the old passes ran. */
function withoutLandingEntries(seen: Seen): Array<[string, string]> {
  return seen.segments.filter(([cls, rule]) => !(["write-guarded", "write-unreadable", "write-out-of-scope"].includes(rule) && (cls === GUARDED || cls === OUT)));
}

// ---------------------------------------------------------------------------
// 1. The guarded list, under a policy that does not opt in
// ---------------------------------------------------------------------------

test("every write verb onto the list adds files.write.guarded and keeps its own class", () => {
  for (const command of [
    "echo x > ~/.zshrc",
    "echo x >> ~/.ssh/authorized_keys",
    "echo x > $HOME/.zshrc",
    "echo x > ${HOME}/.ssh/k",
    "echo x > /etc/hosts",
    "cp a ~/.ssh/authorized_keys",
    "cp a ~/.ssh/",
    "mv a ~/.zshrc",
    "tee ~/.zshrc",
    "touch ~/.ssh/config",
    "mkdir ~/Library/LaunchAgents",
    "ln -s a ~/.zshenv",
    "chmod 600 ~/.ssh/k",
    "truncate -s 0 ~/.zshrc",
    "sed -i '' s/a/b/ ~/.zshrc",
    "sed -i -e s/a/b/ ~/.bashrc",
    "curl -o ~/.zshrc https://example.invalid/x",
    "curl --output ~/.local/bin/tool https://example.invalid/x",
    "wget -O ~/.ssh/k https://example.invalid/x",
    "tar -x -f a.tgz -C ~/.ssh",
    "cp a /usr/local/bin/tool",
    "echo x > /Users/someone-else/x",
    "echo x > .git/hooks/pre-push",
    "echo x > .claude/hooks/pre-tool.sh",
    "tee .claude/hooks/pre-tool.sh < a",
    "sed -i s/a/b/ .Claude/Hooks/pre-tool.sh",
    "cp a .claude/hooks/",
  ]) {
    const seen = see(command);
    assert.equal(seen.ok, true, command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    // The entry is added BESIDE the classifier's answer, never in its place.
    assert.ok(withoutLandingEntries(seen).length >= 1, command);
  }
});

test("writes the pass reads beyond the plain rows: a substitution, a reader's own output, a name copied into a directory", () => {
  writeFileSync(join(ws, ".zprofile"), "", "utf8");
  for (const command of [
    "echo $(echo x > ~/.zshrc)",
    "X=$(tee ~/.ssh/k < a)",
    "sort -o ~/.zshrc a",
    "cp .zp* ~/",
    "cp $SRC ~/",
  ]) {
    const seen = see(command);
    if (!seen.ok) continue; // refused outright is stricter still
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A plain copy into the home under a name off the list stays as it was.
  assert.ok(!see("cp a ~/").classes.includes(GUARDED));
});

test("a listed place compares through the fold", () => {
  for (const command of ["echo x > ~/.SSH/k", "echo x > ~/.ZSHRC", "echo x > /ETC/hosts"]) {
    assert.ok(see(command).classes.includes(GUARDED), command);
  }
});

test("a write in the workspace, out of it, or into scratch is left exactly as it was", () => {
  for (const command of [
    "echo x > notes.txt",
    "cp a sub/",
    "mkdir -p sub/deeper",
    "echo x > ../sibling.txt",
    "echo x > link-out/y",
    "cp a ../sibling.txt",
    "tar -x -f a.tgz -C ../out",
    "chmod +x scripts/*",
    "cd sub && echo x > y",
    "X=sub; echo x > $X/y",
  ]) {
    const seen = see(command);
    assert.equal(seen.ok, true, command);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
    assert.ok(!seen.classes.includes(OUT), `${command}: a policy that does not opt in never sees the out-of-scope class`);
  }
  // Main's own answers for an out-of-scope cp stand under such a policy.
  assert.deepEqual(see("cp a ../sibling.txt").segments, [[DELETE_OUT, "write-out-of-scope-resolved"]]);
  assert.deepEqual(see("echo x > ../sibling.txt").segments, [[WORKSPACE, "redirect-write"]]);
});

test("a stricter class still wins: a protected path, a delete", () => {
  const policy = see("echo x > APPROVAL.md");
  assert.equal(policy.segments[0]?.[0], "policy.core");
  // A delete keeps its class and gets no write entry (point 7).
  assert.deepEqual(see("rm ~/.zshrc").segments, [[DELETE_OUT, "rm-unreadable-path"]]);
});

// ---------------------------------------------------------------------------
// 2. Landings, both readings, before any root
// ---------------------------------------------------------------------------

test("ws/link/../authorized_keys with link -> ~/.ssh/sub is guarded (the kernel's reading)", () => {
  const seen = see("echo x > link/../authorized_keys");
  assert.ok(seen.classes.includes(GUARDED), seen.notes);
  assert.match(seen.notes, /\.ssh\/authorized_keys/u);
  // The text alone reads it as ws/authorized_keys.
  assert.ok(!see("echo x > authorized_keys").classes.includes(GUARDED));
});

test("a write through a symlink lands on its target, and a final link is judged as both", () => {
  assert.ok(see("echo x > link/k").classes.includes(GUARDED));
  assert.ok(see("echo x > rc").classes.includes(GUARDED), "rc -> ~/.zshrc");
  assert.ok(see("mv a rc").classes.includes(GUARDED), "a move that replaces a guarded symlink");
  assert.ok(see("ln -sf a rc").classes.includes(GUARDED));
});

test("a listed path inside a root is still guarded: a checkout rooted at the home", () => {
  const scope = resolveWriteScope(home, home, { version: "0.1", classes: { [OUT]: { autonomy: "supervised-retro" } } });
  const seen = see("echo x > .ssh/authorized_keys", scope, home);
  assert.ok(seen.classes.includes(GUARDED), seen.notes);
  assert.ok(!see("echo x > notes.txt", scope, home).classes.includes(OUT));
});

test("a cd the hook can follow carries the write with it; one it cannot makes the write unreadable", () => {
  assert.ok(see("cd /etc && echo x > hosts").classes.includes(GUARDED));
  assert.ok(see("cd ~ && echo x > .zshrc").classes.includes(GUARDED));
  assert.ok(see("cd && echo x > .zshrc").classes.includes(GUARDED));
  const unknown = see('cd "$D" && echo x > y');
  assert.ok(unknown.classes.includes(GUARDED), unknown.notes);
  assert.match(unknown.notes, /write-unreadable/u);
});

// ---------------------------------------------------------------------------
// 3. The resolver gives up, it never guesses
// ---------------------------------------------------------------------------

test("a same-line variable set once, unconditionally, before the write is read", () => {
  assert.ok(see("X=~/.ssh; echo x > $X/k").classes.includes(GUARDED));
  assert.ok(see('X="$HOME/.ssh"; echo x > "$X/k"').classes.includes(GUARDED));
  assert.ok(!see("X=sub; echo x > $X/k").classes.includes(GUARDED));
  assert.ok(see("D=/etc; cp a $D/hosts").classes.includes(GUARDED));
});

test("unreadable targets are guarded: decision B", () => {
  for (const command of [
    "echo x > $X",
    "echo x > $X/y",
    "echo x > ${X:-sub}/y",
    "echo x > ${#X}",
    "echo x > $(pwd)/y",
    "echo x > \"$(mktemp)\"",
    "X=sub; X=other; echo x > $X/y",
    "true && X=sub; echo x > $X/y",
    "false || X=sub; echo x > $X/y",
    "X=sub true; echo x > $X/y",
    "echo x > $X/y; X=sub",
    "echo x > $1",
    "echo x > ~-/y",
    "echo x > ~root/y",
  ]) {
    const seen = see(command);
    if (!seen.ok) continue; // refused outright is stricter still
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.match(seen.notes, /write-unreadable/u, command);
  }
});

test("a line that sets HOME, PWD or TMPDIR does not have them read", () => {
  for (const command of ["cd sub; echo x > $PWD/y", "PWD=/tmp; echo x > $PWD/y", "TMPDIR=/x; echo x > $TMPDIR/y", "HOME=/x; echo x > ~/y"]) {
    const seen = see(command);
    if (!seen.ok) continue;
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

// ---------------------------------------------------------------------------
// 4. Globs, read from the disk
// ---------------------------------------------------------------------------

test("a glob is judged by what it matches on the disk", () => {
  assert.ok(!see("chmod +x scripts/*.sh").classes.includes(GUARDED));
  assert.ok(see("echo x > ~/.z*rc").classes.includes(GUARDED), "matches ~/.zshrc");
  assert.ok(see("chmod 600 ~/.ss?/*").classes.includes(GUARDED));
});

test("a pattern takes the class its matches take written out: the directory is listed (lead, CLAIMS L61914)", async () => {
  // A gate's own folder: the policy file beside ordinary ones.
  const gated = join(base, "gated");
  mkdirSync(join(gated, "plain"), { recursive: true });
  mkdirSync(join(gated, "docs"), { recursive: true });
  for (const name of ["APPROVAL.md", "README.md", "a.txt", "plain/a.md", "plain/b.md", "docs/a.md"]) writeFileSync(join(gated, name), "x", "utf8");
  const at = (command: string, cwd = gated): Seen => see(command, WRITE_SCOPE_OFF, cwd);

  // The plain spellings, as main has them: the control.
  for (const plain of ["echo x > APPROVAL.md", "sed -i s/a/b/ APPROVAL.md README.md", "touch APPROVAL.md", "chmod +x APPROVAL.md", "git add APPROVAL.md"]) {
    assert.ok(at(plain).classes.includes("policy.core"), plain);
  }
  // A pattern that reaches the policy file takes the same class, beside its own.
  const REACHES = [
    "echo x > *.md",
    "echo x > A*",
    "echo x > APPROVAL.m?",
    "echo x > [A]PPROVAL.md",
    "echo x > ./*.md",
    "echo x >> $PWD/*.md",
    "sed -i s/a/b/ *.md",
    "touch *.md",
    "chmod +x *.md",
    "cp a.txt A*.md",
    "git add *.md",
    "prettier --write **/*.md",
    "x='*.md'; echo hi > $x",
    "x=*.md; sed -i s/a/b/ $x",
    "cd plain && echo x > ../*.md",
    "true && tee *.md < a.txt",
    // From the second directory a `cd` adds (a variable's value, which main
    // does not read as a pattern): ../*.md from plain/ is APPROVAL.md.
    "x='../*.md'; cd plain && echo hi > $x",
  ];
  // Since main 9122cb3e (#686), main's classifier reads a pattern in a write
  // target, or in a write's argv, itself: with no listing it gives the strict
  // answer, policy.core from its own rule, and this pass adds no second entry
  // of a class the line already has. The pass's own entry and note stay for
  // the lines main does not read as a pattern (a variable's value, `**`
  // handed to a tool).
  const MAIN_READS_ITSELF = new Set([
    "echo x > *.md",
    "echo x > A*",
    "echo x > APPROVAL.m?",
    "echo x > [A]PPROVAL.md",
    "echo x > ./*.md",
    "echo x >> $PWD/*.md",
    "sed -i s/a/b/ *.md",
    "touch *.md",
    "chmod +x *.md",
    "cp a.txt A*.md",
    "git add *.md",
    "cd plain && echo x > ../*.md",
    "true && tee *.md < a.txt",
  ]);
  for (const line of REACHES) {
    const seen = at(line);
    assert.ok(seen.ok, line);
    assert.ok(seen.classes.includes("policy.core"), `${line}: ${JSON.stringify(seen.segments)}`);
    if (MAIN_READS_ITSELF.has(line)) {
      assert.ok(seen.segments.some(([cls, rule]) => cls === "policy.core" && rule !== "write-resolved-landing"), `${line}: ${JSON.stringify(seen.segments)}`);
    } else {
      assert.match(seen.notes, /write-resolved-landing: .* matches \d+ names? on the disk/u, line);
    }
  }
  // Only ever beside: what the line had without the entry is what it has with it.
  for (const line of REACHES) {
    const seen = at(line);
    const elsewhere = see(line, WRITE_SCOPE_OFF, join(gated, "docs"));
    if (line.includes("..") || line.includes("$PWD") || line.startsWith("cd ") || line.startsWith("cp ")) continue;
    assert.deepEqual(
      seen.segments.filter(([cls]) => cls !== "policy.core"),
      elsewhere.segments.filter(([cls]) => cls !== "policy.core"),
      line,
    );
  }
  // The same pattern where it reaches no such file adds nothing. Since main
  // 9122cb3e (#686) main's own answer for a write pattern is strict without
  // the hook's listing of its directory (`*.md` may be APPROVAL.md), so
  // these lines are judged as the hook judges them, with that listing
  // (`listGlobWriteDirsFor`, then the classifier): there main reads what is
  // there, and the write pass adds nothing either way.
  const listed = async (command: string, cwd: string): Promise<Seen> => {
    const refined = classifyForHook(command, [], cwd, [], false, [], false, WRITE_SCOPE_OFF, await listGlobWriteDirsFor(command, [cwd]));
    if (!refined.result.ok) return { ok: false, segments: [], classes: [], notes: refined.result.code };
    return { ok: true, segments: refined.result.segments.map((segment) => [segment.class, segment.rule]), classes: refined.result.classes, notes: refined.notes.join("\n") };
  };
  for (const line of ["echo x > plain/*.md", "sed -i s/a/b/ plain/*.md", "touch plain/*.md docs/*.md", "echo x > *.txt", "chmod +x docs/*.md"]) {
    const seen = await listed(line, gated);
    assert.ok(!seen.classes.includes("policy.core"), `${line}: ${JSON.stringify(seen.segments)}`);
    assert.ok(!seen.segments.some(([, rule]) => rule === "write-resolved-landing"), line);
    assert.ok(!at(line).segments.some(([, rule]) => rule === "write-resolved-landing"), `${line}, no listing`);
  }
  for (const line of ["echo x > *.md", "sed -i s/a/b/ *.md", "touch *.md"]) {
    assert.ok(!(await listed(line, join(gated, "plain"))).classes.includes("policy.core"), `${line} in plain/`);
    assert.ok((await listed(line, gated)).classes.includes("policy.core"), `${line} beside APPROVAL.md, listed`);
  }
  // A quoted pattern is a name, not a listing; a quoted variable is not globbed.
  assert.ok(!at("touch '*.md'").classes.includes("policy.core"));
  assert.ok(!at('x=*.md; sed -i s/a/b/ "$x"').classes.includes("policy.core"));
  // A read stays a read: nothing is added for a line that writes nothing.
  for (const line of ["ls *.md", "cat *.md", "grep -l foo *", "wc -l **/*.md"]) {
    assert.deepEqual(at(line).segments.filter(([, rule]) => rule === "write-resolved-landing" || rule === "write-unreadable"), [], line);
  }
});

test("a pattern too wide to read is unreadable, for a delete too; a read is not listed; thousands of matches are read whole", () => {
  // Thousands of matches are read whole and move nothing by their number.
  const many = join(base, "many");
  mkdirSync(many, { recursive: true });
  for (let n = 0; n < 3000; n += 1) writeFileSync(join(many, `f${String(n).padStart(4, "0")}.md`), "", "utf8");
  for (const line of ["touch *.md", "chmod +x *.md", "sed -i s/a/b/ *.md", "rm *.md", "ls *.md"]) {
    const seen = see(line, WRITE_SCOPE_OFF, many);
    assert.ok(!seen.classes.includes(GUARDED), `${line}: ${JSON.stringify(seen.segments)}`);
    assert.ok(!seen.segments.some(([, rule]) => rule === "write-resolved-landing"), line);
  }
  // Among them, the policy file is still found.
  writeFileSync(join(many, "APPROVAL.md"), "x", "utf8");
  assert.ok(see("touch *.md", WRITE_SCOPE_OFF, many).classes.includes("policy.core"));
  assert.ok(see("rm *.md", WRITE_SCOPE_OFF, many).classes.includes("policy.core"));

  // More than a megabyte of names: 5,200 files with names of 210 bytes.
  const wide = join(base, "wide");
  mkdirSync(wide, { recursive: true });
  for (let n = 0; n < 5200; n += 1) writeFileSync(join(wide, `${"w".repeat(202)}${String(n).padStart(4, "0")}.md`), "", "utf8");
  const written = see("touch *.md", WRITE_SCOPE_OFF, wide);
  assert.ok(written.classes.includes(GUARDED), JSON.stringify(written.segments));
  assert.match(written.notes, /write-unreadable: \*\.md matches more names than this hook reads/u);
  const some = see("touch w*0001.md", WRITE_SCOPE_OFF, wide);
  assert.ok(!some.classes.includes(GUARDED), "one name is read");
  // A read is left as main has it. A delete is not: a bound that is passed is
  // never "nothing found", or padding a directory would hide the policy file.
  assert.deepEqual(see("ls *.md", WRITE_SCOPE_OFF, wide).segments, [["read.shell", "read-shell"]]);
  const removed = see("rm *.md", WRITE_SCOPE_OFF, wide);
  assert.ok(removed.classes.includes(GUARDED), JSON.stringify(removed.segments));
  assert.ok(removed.segments.some(([cls]) => cls.startsWith("files.delete")), "main's own class stays");
  // More names than the bound, short ones: 8,300 files.
  const crowd = join(base, "crowd");
  mkdirSync(crowd, { recursive: true });
  for (let n = 0; n < 8300; n += 1) writeFileSync(join(crowd, `c${String(n).padStart(4, "0")}.md`), "", "utf8");
  const crowded = see("chmod +x *.md", WRITE_SCOPE_OFF, crowd);
  assert.ok(crowded.classes.includes(GUARDED), JSON.stringify(crowded.segments));
  assert.match(crowded.notes, /matches more names than this hook reads/u);
  assert.ok(!see("chmod +x c0*.md", WRITE_SCOPE_OFF, crowd).classes.includes(GUARDED), "a thousand names are read");
  writeFileSync(join(crowd, "APPROVAL.md"), "x", "utf8");
  assert.ok(see("rm *.md", WRITE_SCOPE_OFF, crowd).classes.includes(GUARDED), "a delete among more names than are read: the policy file is not hidden");
  assert.deepEqual(see("ls *.md", WRITE_SCOPE_OFF, crowd).segments, [["read.shell", "read-shell"]]);
  // Many patterns in one segment: each is a listing, and they are bounded.
  const patterns = (count: number): string => Array.from({ length: count }, (_, n) => `f${String(n).padStart(4, "0")}.m?`).join(" ");
  const eighty = see(`touch ${patterns(80)}`, WRITE_SCOPE_OFF, many);
  assert.ok(eighty.classes.includes(GUARDED), JSON.stringify(eighty.segments.slice(0, 4)));
  assert.match(eighty.notes, /more patterns than this hook reads in one segment/u);
  assert.ok(!see(`touch ${patterns(60)}`, WRITE_SCOPE_OFF, many).classes.includes(GUARDED), "sixty patterns are read");
  assert.ok(see(`rm ${patterns(80)}`, WRITE_SCOPE_OFF, many).classes.includes(GUARDED), "a delete too");
});

test("resolved words are re-read once a segment, and many brace words all at once: linear, and nothing is lost", () => {
  // Past the first sixteen words with several spellings, the rest are re-read
  // in one line, each alternative a word of its own: the class is still found.
  // (`touch`, because main already answers `policy.core` for a `cp` with a variable.)
  const fillers = Array.from({ length: 20 }, (_, n) => `d$y/{a,b}f${String(n)}`).join(" ");
  const late = see(`y=; touch ${fillers} .appro{val,vax}$y/env`);
  assert.ok(late.classes.includes("policy.core"), JSON.stringify(late.segments));
  assert.ok(!late.classes.includes(GUARDED), `every word is read: ${late.notes.slice(0, 200)}`);
  const early = see("y=; touch .appro{val,vax}$y/env");
  assert.ok(early.classes.includes("policy.core"), JSON.stringify(early.segments));
  const control = see(`y=; touch ${fillers} .appro{vex,vax}$y/env`);
  assert.ok(!control.classes.includes("policy.core"), `the control: no alternative is the policy folder: ${JSON.stringify(control.segments)}`);
  // One line for every word read to one other spelling: a read of n home
  // paths costs n, not n squared (it was 3.6 CPU s at 6,400 words, 1.0 now).
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const read = (n: number): string => `cat ${Array.from({ length: n }, (_, i) => `~/f${String(i)}`).join(" ")}`;
  const least = (n: number): number => Math.min(cpu(() => see(read(n))), cpu(() => see(read(n))));
  see(read(200));
  const small = least(3_200);
  const large = least(12_800);
  // Measuring only (#720's list): a relative cell with a constant of 0.2 CPU s.
  console.log(`# cost-line: WL 12,800 home paths: ${large.toFixed(3)} CPU s (3,200: ${small.toFixed(3)}; relative bound ${(small * 8 + 0.2).toFixed(3)}; node ${process.version})`);
  // Four times the words: about four times the cost when linear, sixteen when square.
  assert.ok(large < small * 8 + 0.2, `3,200 words ${small.toFixed(2)} CPU s, 12,800 words ${large.toFixed(2)} CPU s`);
});

test("a glob over a directory that cannot be read is guarded", { skip: process.getuid?.() === 0 ? "root reads every directory" : false }, () => {
  const locked = join(ws, "locked");
  mkdirSync(join(locked, "inner"), { recursive: true });
  chmodSync(locked, 0o000);
  try {
    // The second line is a read to the classifier (`sort`), so the pattern rule
    // leaves it alone and only the write word's own landing says so.
    for (const command of ["chmod +x locked/*/x", "sort -o locked/*/x a"]) {
      const seen = see(command);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
      assert.match(seen.notes, /could not be read from the disk/u, command);
    }
  } finally {
    chmodSync(locked, 0o755);
  }
});

test("an empty spelling is no landing: a JSON body of `{}` in the home folder is not a tree written over the home", () => {
  // The brace reader also reads a word with its stray braces removed, so `{}`
  // came as nothing too, and nothing joined to the directory was the directory:
  // from `~`, the overlay's `curl ... -d '{}'` recipes were guarded (CI's
  // class-diff on the first push of this work).
  for (const command of [
    "curl -s -X POST -H \"Content-Type: application/json\" --url \"https://e.example/register/{event_id}\" -d '{}'",
    "curl -s -d '{}' https://e.example/x",
    "touch {}",
    "touch {,x}",
  ]) {
    const seen = see(command, WRITE_SCOPE_OFF, home);
    assert.equal(seen.ok, true, command);
    assert.equal(seen.classes.includes(GUARDED), false, `${command}: ${seen.notes}`);
  }
  // A word that does name the home folder, or a listed place in it, still is.
  for (const command of ["rsync -a src/ .", "touch {.zshrc,}", "curl -s -d '{}' -o .zshrc https://e.example/x"]) {
    const seen = see(command, WRITE_SCOPE_OFF, home);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("a segment that reports several protected classes keeps them all, and a guarded landing beside it is still found", () => {
  // A segment that writes two protected paths reports each class as its own
  // entry over the same text (#690), so the classifier's list is longer than
  // the line's segments. This pass places its entries by position: none of
  // the classifier's may be lost to that, and none of its own.
  const routes = [
    { path: "design/", class: "policy.edit.design" },
    { path: ".github/workflows/", class: "policy.edit.ci" },
  ];
  const classesOf = (command: string): string[] => {
    const { result } = classifyForHook(command, routes, ws, [], false, [], false, WRITE_SCOPE_OFF);
    return result.ok ? result.classes : [`refused ${result.code}`];
  };
  const BOTH = ["policy.edit.design", "policy.edit.ci"];
  for (const [command, guarded] of [
    ["tee design/x .github/workflows/ci.yml", false],
    ["tee design/x .github/workflows/ci.yml; echo ok > out.txt", false],
    ["tee design/x .github/workflows/ci.yml; echo x > ~/.zshrc", true],
    ["echo x > ~/.zshrc; tee design/x .github/workflows/ci.yml", true],
    ["tee design/x .github/workflows/ci.yml ~/.zshrc", true],
    ["tee design/x .github/workflows/ci.yml > ~/.ssh/k", true],
    ["echo a > notes.txt; tee design/x .github/workflows/ci.yml; echo x > ~/.ssh/k; echo b > c.txt", true],
    ["tee {design/x,.github/workflows/ci.yml}; cp -r a.d ~/.ssh", true],
    ["echo x > design/a > .github/workflows/ci.yml; echo y > ~/.zshrc", true],
  ] as const) {
    const classes = classesOf(command);
    for (const cls of BOTH) assert.ok(classes.includes(cls), `${command}: ${classes.join(", ")}`);
    assert.equal(classes.includes(GUARDED), guarded, `${command}: ${classes.join(", ")}`);
  }
});

// ---------------------------------------------------------------------------
// 5. The snapshot rule (codex, CLAIMS L61466)
// ---------------------------------------------------------------------------

test("a landing an earlier segment may change is not read from the disk", () => {
  for (const command of [
    "ln -s ~/.ssh ws2; echo x > ws2/authorized_keys",
    "mv a.d b.d && echo x > b.d/y",
    "rm -rf link-out && ln -s ~/.ssh link-out && echo x > link-out/k",
    "cp -R a.d b2.d && echo x > b2.d/y",
    "ln -s \"$T\" l; echo x > sub/y",
  ]) {
    const seen = see(command);
    assert.equal(seen.ok, true, command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.match(seen.notes, /write-unreadable/u, command);
  }
  // A path the earlier segment did not touch is read as usual.
  assert.ok(!see("mv a.d b.d && echo x > sub/y").classes.includes(GUARDED));
  // A plain write or a mkdir cannot make a component a link: not counted
  // (SNAPSHOT_CHANGERS.write and .mkdir are off; see their note).
  for (const command of ["mkdir -p out && echo x > out/y", "echo a > f && echo b >> f", "touch t && chmod +x t"]) {
    assert.ok(!see(command).classes.includes(GUARDED), command);
  }
});

// ---------------------------------------------------------------------------
// 6. A policy that opts in
// ---------------------------------------------------------------------------

test("opted in: an out-of-scope write is files.write.out_of_scope, beside its own class", () => {
  const scope = optedIn();
  const redirect = see("echo x > ../sibling.txt", scope);
  assert.deepEqual(redirect.segments, [[WORKSPACE, "redirect-write"], [OUT, "write-out-of-scope"]]);
  assert.ok(see("echo x > link-out/y", scope).classes.includes(OUT));
  // `tee ../x` is a row main already tightens: it stays as main has it.
  assert.deepEqual(see("tee ../x", scope).segments, [[DELETE_OUT, "write-out-of-scope-resolved"]]);
  assert.ok(see("echo x | tee -a ../x", scope).classes.includes(DELETE_OUT));
  assert.ok(!see("echo x > notes.txt", scope).classes.includes(OUT));
  // The list still wins, and is still added beside.
  const listed = see("echo x > ~/.zshrc", scope);
  assert.ok(listed.classes.includes(GUARDED));
});

/**
 * Decision A is not built (coordinator, 23 Nov): under EVERY policy, opted in
 * or not, each segment main gave stays exactly as main gave it, and a row main
 * already tightens to `files.delete.*` takes no out-of-scope entry beside it.
 * These are the lines the old decision A lightened or was asked to keep: each
 * now passes trivially, and fails if A comes back.
 */
const NOT_LIGHTER_LINES = [
  "cp a ../sibling.txt",
  "cp a link-out/y",
  "tar -x -f a.tgz -C ../out",
  "cp a /etc/hosts",
  "rm ../x",
  "mv ../outside/a b",
  "mv a ../outside/b",
  "rmdir ../outside",
  "tar -c --remove-files -f x.tar ../outside/a",
  "tar -x -f a.tgz -C",
  "cp ../outside/a sub/",
  "cp a ../outside/a sub/",
  "ln -s a b ../outside/",
  "cp --target-directory=../outside a",
  "cp -t ../outside a",
  "tar -C ../outside -x -f a.tgz",
  "tar -x -f ../outside/a -C sub",
  "mv ~/x ./y",
  "rsync --remove-source-files ../outside/a b",
  "tar -xf a.tar -C ../out",
  "tar -xPf a.tar",
  "tar --rem -cf out.tar x",
  "TAR_OPTIONS=-P tar -xf a.tar",
  "npm pack --pack-destination ../x",
  "cp --unknown-flag a ../x",
  "cp --targ=../x a",
  "cp -s a ../x",
  "chmod -x ../x",
  "cp -- a ../x",
  "cp a ../x",
  "cp -Rp a ../x",
  "cp -t ../x a",
  "ln -sf a ../x",
  "touch ../x",
  "mkdir -p ../x",
  "chmod +x ../x",
  "truncate -s 0 ../x",
  "tee -a ../x",
];

test("no line gets lighter under any policy: every segment main gave stays, first and unchanged (decision A is not built)", () => {
  writeFileSync(join(outside, "a"), "a", "utf8");
  for (const scope of [WRITE_SCOPE_OFF, optedIn()]) {
    for (const command of NOT_LIGHTER_LINES) {
      const main = classifyForHook(command, [], ws, [], false, [], false, WRITE_SCOPE_OFF);
      const head = see(command, scope);
      if (!main.result.ok) {
        assert.equal(head.ok, false, command);
        continue;
      }
      const before = main.result.segments.filter((segment) => !["write-guarded", "write-unreadable", "write-out-of-scope", "write-resolved-landing"].includes(segment.rule));
      assert.deepEqual(head.segments.slice(0, before.length), before.map((segment) => [segment.class, segment.rule]), command);
      assert.ok(!head.segments.some(([, rule]) => rule === "write-out-of-scope-landed" || rule === "write-in-scope-resolved"), command);
      for (const cls of main.result.classes) assert.ok(head.classes.includes(cls), `${command}: lost ${cls}`);
    }
  }
});

test("opted in: a row main tightens to files.delete.out_of_scope stays exactly as main has it", () => {
  const scope = optedIn();
  assert.deepEqual(see("cp a ../sibling.txt", scope).segments, [[DELETE_OUT, "write-out-of-scope-resolved"]]);
  assert.deepEqual(see("cp a link-out/y", scope).segments, [[DELETE_OUT, "write-out-of-scope-resolved"]]);
  assert.deepEqual(see("tar -x -f a.tgz -C ../out", scope).segments, [[DELETE_OUT, "packaging-write-out-of-scope"]]);
  // The guarded minimum is still added beside a delete row (point 5).
  assert.ok(see("cp a /etc/hosts", scope).classes.includes(GUARDED));
  assert.ok(see("cp a ~/.zshrc", scope).classes.includes(GUARDED));
  // `cp a ../x` and `echo x > ../x` therefore still differ: a decision for the lead.
  assert.ok(!see("cp a ../x", scope).classes.includes(OUT));
  assert.ok(see("echo x > ../x", scope).classes.includes(OUT));
});

test("a variable spliced inside a guarded name is read where the line sets it, and guarded where it cannot be (review-b, CLAIMS L61530)", () => {
  const repo = join(base, "splice");
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const resolved: Array<[command: string, cls: string]> = [
    ["x=; echo x >> .appro${x}val/env", "policy.core"],
    ["x=; echo x >> A${x}PPROVAL.md", "policy.core"],
    ["x=; echo x >> .gi${x}t/config", "vcs.history.rewrite"],
    ["x=t; echo y >> .gi${x}/config", "vcs.history.rewrite"],
    ["x=t; echo y >> .gi$x/config", "vcs.history.rewrite"],
    ['x=; echo x >> ".appro${x}val/env"', "policy.core"],
    ["x=val; echo x >> .appro${x}/env", "policy.core"],
  ];
  const unreadable = [
    "echo x >> .appro${x:-}val/env",
    "echo x >> .appro${y}val/env",
    "x=a; x=; echo x >> .appro${x}val/env",
    "true && x=; echo x >> .appro${x}val/env",
    "x=t; echo x >> .gi$xt/config",
  ];
  for (const scope of [WRITE_SCOPE_OFF, optedIn()]) {
    for (const [command, cls] of resolved) {
      const seen = see(command, scope, repo);
      assert.ok(seen.classes.includes(cls), `${command}: ${JSON.stringify(seen.segments)}`);
    }
    for (const command of unreadable) {
      const seen = see(command, scope, repo);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    }
    // Every word, not only write targets, in the binary's own argv; and a
    // resolved word the hook cannot fully judge fails to guarded.
    // After `&&` the assignment is conditional, so the word is unreadable.
    assert.ok(see('cd "$D" && x=; echo y >> .appro${x}val/env', scope, repo).classes.includes(GUARDED));
    // Set plainly, then a cd the hook cannot follow: the plain spelling's
    // class AND guarded (the git-directory pass cannot run from an unknown
    // directory), never nothing.
    const unknownCd = see('x=; cd "$D" && echo y >> .appro${x}val/env', scope, repo);
    assert.ok(unknownCd.classes.includes(GUARDED) && unknownCd.classes.includes("policy.core"), JSON.stringify(unknownCd.segments));
    for (const [command, cls] of [
      ["x=; cp .appro${x}val/env out.txt", "account.credential"],
      ["x=; ln -s .appro${x}val/env l", "policy.core"],
      ["x=; cp -t .appro${x}val a", "policy.core"],
      ["x=; cat .appro${x}val/env", "account.credential"],
    ] as const) {
      const seen = see(command, scope, repo);
      assert.ok(seen.classes.includes(cls), `${command}: ${JSON.stringify(seen.segments)}`);
    }
    // `.gi$x/config` with x empty is `.gi/config`, which is no git directory:
    // no guarded entry. The spliced reading does not follow the line's
    // assignments, so `$x` may be `t` and `.git/config`'s class rides beside
    // the workspace write (lead ruling L62568; stricter, nothing main gave lost).
    const plain = see("x=; echo x >> .gi$x/config", scope, repo);
    assert.ok(!plain.classes.includes(GUARDED) && plain.classes.includes("files.write.workspace"), JSON.stringify(plain.segments));
    assert.ok(plain.classes.includes("vcs.history.rewrite"), JSON.stringify(plain.segments));
  }
});

test("a resolved word's class is added and nothing main gave is dropped (review of bd1bddc6)", () => {
  const repo = join(base, "splice-a");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "a"), "a", "utf8");
  for (const command of ["x=; cp .appro${x}val/env ../x/", "x=; y=; cp .appro${x}val/env A${y}PPROVAL.md ../x/"]) {
    const before = see(command, WRITE_SCOPE_OFF, repo);
    const after = see(command, optedIn(), repo);
    assert.deepEqual(withoutLandingEntries(after).slice(0, 1), withoutLandingEntries(before).slice(0, 1), command);
    assert.ok(after.classes.some((cls) => cls === "account.credential" || cls === "policy.core"), JSON.stringify(after.segments));
  }
});

// ---------------------------------------------------------------------------
// Which segment an entry belongs to (third review of 2b83468a, point 3)
// ---------------------------------------------------------------------------

test("an entry is tied to its segment by position, never by matching text", () => {
  // The same text twice, one of them made guarded by its own substitution:
  // one guarded entry, over the segment that holds the substitution.
  for (const command of ["echo x > a; echo x > a $(sort -o ~/.zshrc b)", "echo x > a $(sort -o ~/.zshrc b); echo x > a"]) {
    const seen = see(command);
    assert.equal(seen.segments.filter(([cls]) => cls === GUARDED).length, 1, `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // The classifier refuses a substitution that writes; one it lets through
  // (`sort -o`) is judged, and a target spelled BY a substitution is unreadable.
  for (const [command, host] of [
    ["echo x > a; echo x > $(echo a)", "echo x > $(echo a)"],
    ["echo x > $(echo a); echo x > a", "echo x > $(echo a)"],
  ] as const) {
    const one = classifyForHook(command, [], ws, [], false, [], false, WRITE_SCOPE_OFF);
    assert.ok(one.result.ok, command);
    if (one.result.ok) assert.deepEqual(one.result.segments.filter((segment) => segment.class === GUARDED).map((segment) => segment.text), [host], command);
  }
  const refined = classifyForHook("echo x > a; echo x > a $(sort -o ~/.zshrc b)", [], ws, [], false, [], false, WRITE_SCOPE_OFF);
  assert.ok(refined.result.ok);
  if (refined.result.ok) {
    const guarded = refined.result.segments.filter((segment) => segment.class === GUARDED);
    assert.deepEqual(guarded.map((segment) => segment.text), ["echo x > a $(sort -o ~/.zshrc b)"]);
  }
  // Two identical segments, each its own: a guarded write repeated is one
  // guarded entry per segment, never folded into one by text.
  const twice = classifyForHook("echo x > ~/.zshrc; echo x > ~/.zshrc", [], ws, [], false, [], false, WRITE_SCOPE_OFF);
  assert.ok(twice.result.ok);
  if (twice.result.ok) assert.equal(twice.result.segments.filter((segment) => segment.class === GUARDED).length, 2);
  // A script that repeats a segment's text: the inner write is judged on its
  // own (guarded), the plain one outside stays as it was.
  const scripted = see("echo x > a; bash -c 'echo x > a; echo y > ~/.zshrc'");
  assert.equal(scripted.segments.filter(([cls]) => cls === GUARDED).length, 1, JSON.stringify(scripted.segments));
  const plain = see("echo x > a; bash -c 'echo x > a'");
  assert.ok(!plain.classes.includes(GUARDED), JSON.stringify(plain.segments));
});

// ---------------------------------------------------------------------------
// A pattern's listing is a snapshot too (third review of 2b83468a, point 2)
// ---------------------------------------------------------------------------

test("a glob over a prefix an earlier segment changed is unreadable, not judged by its listing", () => {
  mkdirSync(join(ws, "gl.d"), { recursive: true });
  writeFileSync(join(ws, "gl.d", "one.txt"), "", "utf8");
  for (const command of [
    "ln -s ~/.ssh gl2.d; echo x > gl2.d/*.pub",
    "mv gl.d gl3.d && echo x > gl3.d/*.txt",
    "rm -rf gl.d && ln -s ~ gl.d && echo x > gl.d/.zsh*",
    "ln -s ~/.ssh gl.d/inner; echo x > gl.d/*/authorized_keys",
    "ln -s ~/.ssh gl.d/inner; cp a gl.d/*/",
    "ln -s ~/.ssh gl.d/inner; cd gl.d/i* && echo x > authorized_keys",
  ]) {
    const seen = see(command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.match(seen.notes, /write-unreadable/u, command);
  }
  // A changed path beside the pattern's prefix, not under it: read as usual.
  assert.ok(!see("mv a.d b.d && echo x > gl.d/*.txt").classes.includes(GUARDED));
  // The rule is the same named place: a cd it cannot follow is unknown too.
  assert.ok(see('cd "$D" && echo x > gl.d/*.txt').classes.includes(GUARDED));
});

// ---------------------------------------------------------------------------
// A tree written at a place that holds a guarded entry (re-read of the pass)
// ---------------------------------------------------------------------------

test("a tree written where a guarded entry can sit under it is guarded; one written beside is not", () => {
  mkdirSync(join(ws, "dotfiles"), { recursive: true });
  mkdirSync(join(ws, "Library"), { recursive: true });
  for (const command of [
    "cp -R dotfiles/ ~/",
    "cp -a dotfiles/. ~",
    "rsync -a dotfiles/ ~/",
    "cp -R Library ~/",
    "mv dotfiles ~/.config",
    "ln -sfn dotfiles ~/.config",
    "tar -xf a.tar -C ~",
    "tar -xPf a.tar",
    "tar --extract --absolute-names -f a.tar -C sub",
    "git clone https://example.invalid/r.git ~/.config",
    "cp -R dotfiles .git",
    "cp -R dotfiles .claude",
    "find . -name x -fprint ~/.zshrc",
    "npx prettier --write ~/.zshrc",
    "make -C ~/.ssh",
  ]) {
    for (const scope of [WRITE_SCOPE_OFF, optedIn()]) {
      const seen = see(command, scope);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    }
  }
  // A program main classes as a write may write any word it is handed: each
  // is a judged write, against the roots as well as the list.
  assert.ok(see("npx prettier --write ../x.md", optedIn()).classes.includes(OUT));
  for (const command of ["npx prettier --write src", "make build", "cp -R dotfiles ~/", "cp -R dotfiles out/", "mv a.d b.d", "rsync -a dotfiles/ dist/", "tar -xf a.tar -C sub", "tar -xf a.tar", "cp dotfiles/x ~/", "ln -s a.d l"]) {
    const seen = see(command);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("a tar extract is read through an allowlist of flags; anything else is unreadable (review of d3bd1c1b, point 1)", () => {
  for (const command of [
    "tar -x --abs -f a.tar",
    "tar -x --absolute-paths -f a.tar",
    "tar --insecure -xf a.tar",
    "TAR_OPTIONS=-P tar -xf a.tar",
    "tar -xf a.tar --weird",
    "tar -xPf a.tar",
    "tar xPf a.tar",
    "tar -x --extr -f a.tar",
    "tar -xf a.tar -s ,^,../,",
    "tar -xf",
  ]) {
    for (const scope of [WRITE_SCOPE_OFF, optedIn()]) {
      const seen = see(command, scope);
      if (!seen.ok) continue; // refused upstream: stricter still
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    }
  }
  for (const command of ["tar -xzvf a.tgz -C sub", "tar xzf a.tgz -C sub", "tar --extract --file=a.tar --directory sub", "tar -x -f a.tar -C sub --no-same-owner", "tar -xf a.tar"]) {
    assert.ok(!see(command).classes.includes(GUARDED), `${command}: ${JSON.stringify(see(command).segments)}`);
  }
  // Flags the environment adds are not on the line: unreadable.
  process.env["TAR_OPTIONS"] = "-P";
  try {
    assert.ok(see("tar -xf a.tar -C sub").classes.includes(GUARDED));
  } finally {
    delete process.env["TAR_OPTIONS"];
  }
  process.env["TAR_READER_OPTIONS"] = "x";
  try {
    assert.ok(see("tar -xf a.tar -C sub").classes.includes(GUARDED));
  } finally {
    delete process.env["TAR_READER_OPTIONS"];
  }
});

test("a tree written at a checkout, at home, or above a listed place is guarded; the snapshot rule counts every change under it (review of d3bd1c1b, points 2 and 3)", () => {
  mkdirSync(join(ws, "repo", ".git"), { recursive: true });
  mkdirSync(join(ws, "repo2"), { recursive: true });
  writeFileSync(join(ws, "repo2", ".git"), "gitdir: /nowhere\n", "utf8");
  mkdirSync(join(ws, "dotfiles"), { recursive: true });
  for (const command of [
    "tar -xf a.tar -C repo",
    "tar -xf a.tar -C repo2",
    "cd repo && tar -xf a.tar",
    "cp -r dotfiles/. repo/",
    "cp -R dotfiles/ repo",
    "rsync -a dotfiles/ ~/",
    "npx prettier --write repo",
    "scp -r h:x/ ~/.config",
    "scp -r h:x ~/",
    "scp h:key ~/.ssh/",
    "git worktree add ~/.config",
    "mkdir -p nd/.git && tar -xf a.tar -C nd",
    "touch nd2/.git && cp -r dotfiles/. nd2",
    "ln -s repo nd3 && tar -xf a.tar -C nd3",
    // Rule A with the whole tree test for a program known to write trees.
    "rsync -a dotfiles/ repo/",
    "scp -r h:x repo",
    // A link laid UNDER the landing first: the copy's contents go through it.
    "ln -s ~/.ssh nd4/sub && cp -r dotfiles/. nd4",
  ]) {
    for (const scope of [WRITE_SCOPE_OFF, optedIn()]) {
      const seen = see(command, scope);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    }
  }
  for (const command of [
    "tar -xf a.tar -C newdir",
    "cp -r dotfiles repo/",
    "mkdir -p out && cp -r dotfiles/. out",
    "npx prettier --write sub",
    "scp -P 22 a h:/tmp",
  ]) {
    const seen = see(command);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("each give-up of the cwd and of a resolved word is guarded (mutant survivors of d3bd1c1b)", () => {
  // A cd the hook cannot follow: `cd -`, `popd`.
  for (const command of ["cd - && echo x > y", "popd && echo x > y", "pushd sub && popd && echo x > y"]) {
    const seen = see(command);
    if (!seen.ok) continue;
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A resolved word that is no write target, after a cd the hook cannot follow.
  assert.ok(see('x=; cd "$D" && cat .appro${x}val/env').classes.includes(GUARDED));
  // A word of the binary's own argv takes the class its plain spelling takes.
  assert.ok(see("x=; touch A${x}PPROVAL.md").classes.includes("policy.core"), JSON.stringify(see("x=; touch A${x}PPROVAL.md").segments));
  // A cd pattern over a prefix an earlier segment changed, matching nothing yet.
  mkdirSync(join(ws, "gl.d"), { recursive: true });
  assert.ok(see("ln -s ~/.ssh gl.d/new; cd gl.d/n* && echo x > authorized_keys").classes.includes(GUARDED));
});

test("one tar reader, no other option parser (review of 90b809fe)", () => {
  // B: two -C are unreadable (each moves the next); an exact long spelling and
  // the old bundled form are read by the same table.
  for (const command of ["tar -C a -C ../b -xf x.tar", "tar --directory=a -C b -xf x.tar", "tar -xf x.tar --exclude", "tar -xyf x.tar", "tar -f x.tar", "tar -xcf x.tar"]) {
    const seen = see(command);
    if (!seen.ok) continue;
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  for (const command of ["tar --extract --file=x.tar", "tar xf x.tar", "tar xzf x.tgz -C sub", "tar -czf out.tgz --exclude=node_modules src", "tar -tf x.tar", "tar --create --file out.tar -C sub ."]) {
    const seen = see(command);
    assert.ok(seen.ok && !seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // The reader itself, called directly (main's classifier refuses a tar with
  // no mode before the hook sees it).
  assert.deepEqual(readTar(["-xzf", "a.tgz", "-C", "d"], [], {}), { mode: "extract", directory: "d" });
  assert.deepEqual(readTar(["xzfC", "a.tgz", "d"], [], {}), { mode: "extract", directory: "d" });
  assert.deepEqual(readTar(["--extract", "--file=a.tar", "--directory", "d"], [], {}), { mode: "extract", directory: "d" });
  assert.deepEqual(readTar(["-czf", "o.tgz", "--exclude=x", "src"], [], {}), { mode: "create", directory: null });
  assert.deepEqual(readTar(["-tvf", "a.tar"], [], {}), { mode: "list", directory: null });
  for (const [args, assignments, env] of [
    [["-f", "a.tar"], [], {}],
    [["-xcf", "a.tar"], [], {}],
    [["-xf", "a.tar", "-C", "a", "-C", "b"], [], {}],
    [["-xPf", "a.tar"], [], {}],
    [["-x", "--abs", "-f", "a.tar"], [], {}],
    [["-x", "--extrac", "-f", "a.tar"], [], {}],
    [["-xf", "a.tar"], ["TAR_OPTIONS=-P"], {}],
    [["-xf", "a.tar"], [], { TAR_OPTIONS: "-P" }],
    [["xPf", "a.tar"], [], {}],
    [["-xf"], [], {}],
  ] as const) {
    assert.ok("unreadable" in readTar(args, assignments, env), JSON.stringify(args));
  }
  // A: scp is not parsed; every word and every tail of a cluster is judged
  // against the list as a tree root.
  for (const command of ["scp -rP 22 a ~/.ssh/", "scp -r ~/.ssh host:b", "scp -i ~/.ssh/id_ed25519 a host:b", "rsync -a --log-file=~/.zshrc a b", "scp -o/etc/ssh_config a host:b"]) {
    const seen = see(command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  assert.ok(!see("scp -rP 22 a host:b").classes.includes(GUARDED));
  // A program main refuses stays refused: nothing is added to a refusal.
  assert.equal(see("unzip a.zip -d ~/Library/LaunchAgents").ok, false);
  // A read is not a write: its words are not judged.
  assert.ok(!see("cat ~/.zshrc").classes.includes(GUARDED));
  assert.ok(!see("ls ~").classes.includes(GUARDED));
});

test("checks the A/B/C change had dropped are back (review of 2b91ad45)", () => {
  // 1. A key=value operand's value: main refuses dd (the refusal stands), and
  // under rule A and rule C the value is judged.
  for (const command of ["dd if=a of=~/.ssh/authorized_keys", "dd if=a of=../x"]) assert.equal(see(command).ok, false, command);
  assert.ok(see("make DESTDIR=/usr/local/bin install").classes.includes(GUARDED));
  assert.ok(see("gh api repos/o/r -f path=~/.ssh/k").classes.includes(GUARDED));
  assert.ok(see("make OUT=../x", optedIn()).classes.includes(OUT));
  // 2. find's write primaries (main's own table) are judged writes.
  for (const command of ["find . -fprint ~/.zshrc", "find . -name x -fprint0 ~/.zshrc", "find . -fls ~/.ssh/k", "find . -fprintf ~/.zshrc %p"]) {
    assert.ok(see(command).classes.includes(GUARDED), command);
  }
  assert.ok(see("find . -name x -fprint ../out.txt", optedIn()).classes.includes(OUT));
  assert.ok(!see("find . -name x -fprint out.txt").classes.includes(GUARDED));
  // 3. A tree program under rule A keeps the checkout test (see the tree test).
  assert.ok(see("rsync -a dotfiles/ repo/").classes.includes(GUARDED));
  // 4. chown and chgrp with chmod: main refuses the first two (the refusal
  // stands); chmod's operands are judged writes.
  for (const command of ["chown me ~/.ssh/x", "chgrp g ~/.ssh/x"]) assert.equal(see(command).ok, false, command);
  assert.ok(see("chmod 600 ~/.ssh/config").classes.includes(GUARDED));
  // A program's word the hook cannot resolve is unreadable, as any write's is.
  assert.ok(see("node x.js $(cat f)").classes.includes(GUARDED));
});

test("rule A fails closed for a tree copier; find's writes are read whatever rule main gave (review of dbb980b7)", () => {
  for (const command of ['rsync -a src/ "$DEST"', 'scp -r a "$H":x "$LOCAL"', "install -D a $X/b", 'rsync -a "$SRC"/ out/']) {
    const seen = see(command);
    if (!seen.ok) continue; // refused upstream (install): stricter still
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A program that writes no tree: an unreadable word is not a target.
  assert.ok(!see('gh pr view "$N"').classes.includes(GUARDED));
  for (const command of ["find . -delete -fprint ~/.zshrc", "find . -name x -fls ~/.ssh/k -delete"]) {
    assert.ok(see(command).classes.includes(GUARDED), command);
  }
  // Main answers this line with its delete row (files.delete.out_of_scope),
  // and since #689 (main 03931ea2), with no directory listing handed in, a
  // `find -delete` the hook has not listed also takes policy.core first.
  // A delete row takes no out-of-scope entry beside it (decision A is not
  // built), but its write primary is read, so a listed one is guarded.
  const MAIN_FIND_DELETE = [
    ["policy.core", "protected-path"],
    [DELETE_OUT, "find-delete"],
  ];
  assert.deepEqual(see("find . -name x -fls ../out -delete", optedIn()).segments, MAIN_FIND_DELETE);
  // The main rows stay exactly as main gave them.
  assert.deepEqual(see("find . -name x -fls ../out -delete").segments, MAIN_FIND_DELETE);
  // A guarded landing does not hide an out-of-scope one on the same segment.
  const both = see("echo x > ~/.zshrc 2> ../x", optedIn());
  assert.ok(both.classes.includes(GUARDED) && both.classes.includes(OUT), JSON.stringify(both.segments));
  // The fold strips what HFS+ ignores (U+200D here), in both name readings.
  assert.ok(see("echo x > ~/.s\u200Dsh/x").classes.includes(GUARDED));
  assert.ok(see("echo x > ~/.SSH/x").classes.includes(GUARDED));
  // A word after `--` is an operand.
  mkdirSync(join(home, ".ssh"), { recursive: true });
  assert.ok(see("cd ~/.ssh && touch -- -x").classes.includes(GUARDED));
});

test("what the pass cannot read at all fails to guarded, never to nothing", () => {
  // The classifier refuses these lines upstream; called on its own, the pass
  // still adds the guarded class rather than nothing.
  for (const command of ["bash -x -c 'echo x > ~/.zshrc'", 'echo "unterminated', "x $(a $(b $(c $(d $(e $(f > ~/.zshrc))))))"]) {
    const forged = { ok: true as const, segments: [{ text: command, class: WORKSPACE, rule: "redirect-write" }], classes: [WORKSPACE] };
    const refined = refineWriteLandings(forged, command, [ws], WRITE_SCOPE_OFF);
    assert.ok(refined.result.ok && refined.result.classes.includes(GUARDED), `${command}: ${JSON.stringify(refined.result)}`);
    if (refined.result.ok) assert.deepEqual(refined.result.segments[0], forged.segments[0], command);
  }
});

test("opted in: write_scope.roots widens and never narrows", () => {
  const scope = optedIn([outside]);
  assert.ok(!see("echo x > link-out/y", scope).classes.includes(OUT));
  assert.ok(!see("echo x > ../outside/y", scope).classes.includes(OUT));
  assert.ok(see("echo x > ../sibling.txt", scope).classes.includes(OUT));
  // A root never lifts the list.
  const listed = optedIn([home]);
  assert.ok(see("echo x > ~/.zshrc", listed).classes.includes(GUARDED));
});

// ---------------------------------------------------------------------------
// 7. The file tools and the window, through the compiled CLI
// ---------------------------------------------------------------------------

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string, input = "", env: Record<string, string | undefined> = {}): Run {
  const childEnv = { ...process.env };
  delete childEnv["APPROVAL_HUMAN"];
  // Set or deleted explicitly in every spawned hook's environment (S2).
  delete childEnv["CLAUDE_CONFIG_DIR"];
  delete childEnv["CLAUDE_PROJECT_DIR"];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[name];
    else childEnv[name] = value;
  }
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env: childEnv, input });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

let gates = 0;
function gate(classes: string[], defaults = "autonomous"): string {
  gates += 1;
  const dir = join(base, `gate-${gates}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "APPROVAL.md"),
    ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", `  autonomy: ${defaults}`, '  approval_ttl: "1h"', "  on_expiry: reject", "classes:", "  policy.core: { autonomy: manual }", ...classes, "```", ""].join("\n"),
    "utf8",
  );
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

function verdict(run: Run): { permission: string; reason: string } {
  assert.equal(run.code, 0, `hook must exit 0 with a verdict: ${run.stderr}`);
  const out = (JSON.parse(run.stdout) as Record<string, Record<string, unknown>>)["hookSpecificOutput"] ?? {};
  return { permission: String(out["permissionDecision"]), reason: String(out["permissionDecisionReason"]) };
}

let uses = 0;
function event(tool: string, input: Record<string, unknown>): string {
  uses += 1;
  return JSON.stringify({ session_id: "ws-1", cwd: "/somewhere/else", hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `tu-${String(uses)}` });
}

const FILE_TOOLS: Array<[tool: string, input: (path: string) => Record<string, unknown>]> = [
  ["Write", (path) => ({ file_path: path, content: "x" })],
  ["Edit", (path) => ({ file_path: path, old_string: "a", new_string: "b" })],
  ["NotebookEdit", (path) => ({ notebook_path: path, new_source: "x" })],
];

test("file tools: a listed target is files.write.guarded under a policy that does not name it", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  for (const [tool, input] of FILE_TOOLS) {
    for (const path of [join(home, ".zshrc"), join(home, ".ssh", "authorized_keys"), "/etc/hosts"]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path))));
      assert.equal(seen.permission, "deny", `${tool} ${path}`);
      assert.match(seen.reason, /files\.write\.guarded resolves to human-only/u, `${tool} ${path}`);
    }
    const inside = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(join(dir, "notes.txt")))));
    assert.equal(inside.permission, "allow", `${tool} in the workspace: ${inside.reason}`);
  }
});

test("file tools: no wildcard or default lifts the guarded minimum", () => {
  const dir = gate(["  files.*: { autonomy: autonomous, allow_irreversible: true }", '  "*.*": { autonomy: autonomous }']);
  const run = runCli(["hook", "claude-code", "--as", "agent:cc", "--timeout", "1s", "--interval", "200ms"], dir, event("Write", { file_path: join(home, ".zshrc"), content: "x" }));
  const seen = verdict(run);
  // Manual: a request is opened and, with nobody to answer it, times out.
  assert.equal(seen.permission, "deny", seen.reason);
  assert.match(seen.reason, /hook-timeout|timed out|no decision/u, seen.reason);
  const inside = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Write", { file_path: join(dir, "x.txt"), content: "x" })));
  assert.equal(inside.permission, "allow");
});

test("file tools: out of scope only when the policy opts in", () => {
  const old = gate(["  files.write.workspace: { autonomy: autonomous }"]);
  const sibling = join(base, "sibling.txt");
  assert.equal(verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], old, event("Write", { file_path: sibling, content: "x" }))).permission, "allow");
  const opted = gate(["  files.write.workspace: { autonomy: autonomous }", `  ${OUT}: { autonomy: human-only }`]);
  const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], opted, event("Write", { file_path: sibling, content: "x" })));
  assert.equal(seen.permission, "deny");
  assert.match(seen.reason, /files\.write\.out_of_scope resolves to human-only/u);
  assert.equal(verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], opted, event("Write", { file_path: join(opted, "in.txt"), content: "x" }))).permission, "allow");
});

/** `cp a -t d0 s0/x -t d1 s1/x …` up to about `bytes`: every landing is inside the workspace. */
function manyTargets(bytes: number): string {
  let line = "cp a";
  for (let index = 0; Buffer.byteLength(line) < bytes; index += 1) line += ` -t d${String(index)} s${String(index)}/x`;
  return line;
}

test("past the -t landings cap: files.write.out_of_scope beside files.write.guarded when a write_scope is set, guarded only when not (lead ruling L63122)", () => {
  // About 78 `-t` at 1 KB: past INTO_EXTRA_LANDINGS_CAP, so the landings after
  // it are not judged, though each would be inside the workspace.
  const many = manyTargets(1024);
  assert.ok(Buffer.byteLength(many) <= 1100, String(Buffer.byteLength(many)));
  const scoped = see(many, optedIn());
  assert.ok(scoped.ok, scoped.notes);
  assert.ok(scoped.classes.includes(GUARDED) && scoped.classes.includes(OUT), scoped.classes.join(","));
  assert.match(scoped.notes, /write-out-of-scope: .*more landings than this hook judges/u, scoped.notes);
  const plain = see(many);
  assert.ok(plain.classes.includes(GUARDED) && !plain.classes.includes(OUT), plain.classes.join(","));
  // Within the cap each landing is judged: inside the workspace, neither class.
  const few = see("cp a -t d0 -t d1 s0/x", optedIn());
  assert.ok(!few.classes.includes(GUARDED) && !few.classes.includes(OUT), few.classes.join(","));
});

test("the -t landings cap: the first directory is never capped, and the edge is exact (1,024 judged, 1,025 guarded) (build-1's N1 and N2 on #711)", () => {
  const files = (n: number): string => Array.from({ length: n }, (_, i) => `f${String(i)}`).join(" ");
  // One -t: every landing is in the first directory, which the cap does not count.
  for (const n of [1100, 3000]) {
    const one = see(`cp -t d0 ${files(n)}`);
    assert.ok(one.ok && !one.classes.includes(GUARDED), `one -t, ${String(n)} files: ${one.classes.join(",")}`);
  }
  // Two -t: the second directory takes every source, the second -t value among them, so n files land n + 1 times
  // there. 1,023 files: 1,024 landings, all judged (inside the workspace, no guarded class). 1,024 files: 1,025, past
  // INTO_EXTRA_LANDINGS_CAP, so the segment is guarded as unreadable.
  const at = see(`cp -t d0 -t d1 ${files(1023)}`);
  assert.ok(at.ok && !at.classes.includes(GUARDED), `at the cap: ${at.classes.join(",")}`);
  const past = see(`cp -t d0 -t d1 ${files(1024)}`);
  assert.ok(past.ok && past.classes.includes(GUARDED), `one past the cap: ${past.classes.join(",")}`);
});

test("past the -t landings cap through the real hook: out_of_scope human-only denies the line, not a guarded request (lead ruling L63122)", () => {
  const dir = gate(["  files.write.workspace: { autonomy: autonomous }", `  ${OUT}: { autonomy: human-only }`]);
  let n = 0;
  const hook = (command: string): { permission: string; reason: string } => {
    n += 1;
    // The session's cwd is the project, so each landing is inside the write root.
    const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "l63122", tool_use_id: `l63122-${String(n)}`, cwd: dir, transcript_path: "/dev/null", tool_name: "Bash", tool_input: { command } });
    return verdict(runCli(["hook", "claude-code", "--as", "agent:cc", "--timeout", "1s", "--interval", "200ms"], dir, input));
  };
  const few = hook("cp a -t d0 -t d1 s0/x");
  assert.equal(few.permission, "allow", few.reason);
  const many = hook(manyTargets(1024));
  assert.equal(many.permission, "deny", many.reason);
  assert.match(many.reason, /files\.write\.out_of_scope resolves to human-only/u, many.reason);
});

test("the open window treats files.write.guarded as a manual class: decision E", () => {
  const dir = gate(["  files.write.workspace: { autonomy: autonomous }"], "manual");
  const answers = ["understood"];
  const prompter: Prompter = {
    readLine: () => answers.shift() ?? null,
    readSecret: (): SecretRead => {
      throw new Error("no secret is asked");
    },
    confirm: () => {
      throw new Error("no confirmation is asked");
    },
  } as unknown as Prompter;
  const sink: Streams = { out: () => undefined, err: () => undefined };
  assert.equal(commandGate(["open", "--for", "5m", "--reason", "test", "--as", "human:alice"], sink, dir, { prompter }), 0);
  const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Write", { file_path: join(home, ".zshrc"), content: "x" })));
  assert.equal(seen.permission, "allow", seen.reason);
  assert.match(seen.reason, /files\.write\.guarded/u);
  const log = readFileSync(join(dir, ".approval", "log", "events.jsonl"), "utf8");
  assert.match(log, /gate\.bypassed/u);
  assert.ok(existsSync(join(dir, ".approval")));
});

// ---------------------------------------------------------------------------
// S2, part 1: Claude Code's config folders (lead, CLAIMS L62289)
// ---------------------------------------------------------------------------

/** Run `body` with CLAUDE_CONFIG_DIR set (or deleted, for `undefined`) in this process, then put it back. */
function withConfigDir<T>(value: string | undefined, body: () => T): T {
  const before = process.env["CLAUDE_CONFIG_DIR"];
  if (value === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
  else process.env["CLAUDE_CONFIG_DIR"] = value;
  try {
    return body();
  } finally {
    if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
    else process.env["CLAUDE_CONFIG_DIR"] = before;
  }
}

const ccReal = join(base, "cc-real");
const ccLink = join(base, "cc-link");
mkdirSync(join(ccReal, "hooks"), { recursive: true });
mkdirSync(join(home, ".claude-x", "hooks"), { recursive: true });
mkdirSync(join(home, ".claude", "plugins", "cache", "p", "hooks"), { recursive: true });
symlinkSync(ccReal, ccLink);

test("S2.1 Bash: a config folder's settings, hooks, plugin hooks and .claude.json are guarded; its memory, plans and notes are not", () => {
  withConfigDir(undefined, () => {
    for (const command of [
      "echo x > ~/.claude-x/hooks/h.sh",
      "echo x > ~/.Claude-X/Hooks/h.sh",
      "tee ~/.claude/plugins/cache/p/hooks/hooks.json < a",
      "echo x > ~/.claude-x/plugins/p/1.0/hooks/run.sh",
      "echo x > ~/.claude.json",
      "echo x > ~/.CLAUDE.json",
      "cp a ~/.claude-x/.claude.json",
      "echo x > ~/.claude/.claude.json",
      "echo x > ~/.claude-x/remote-settings.json",
      "cp -r a ~/.claude-x/plugins/new",
      "echo x > ~/.claude-x/plugins/p/index.js",
      "echo '{}' > ~/.claude/plugins/installed_plugins.json",
      "echo x > ~/.Claude-X/Plugins/p/.mcp.json",
    ]) {
      const seen = see(command);
      assert.equal(seen.ok, true, command);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
    }
    // Settings are policy.core already (the pure classifier), and guarded beside it.
    const settings = see("echo '{}' > ~/.claude-x/settings.json");
    assert.ok(settings.classes.includes("policy.core"), JSON.stringify(settings.segments));
    assert.ok(settings.classes.includes(GUARDED), JSON.stringify(settings.segments));
    for (const command of [
      "echo x > ~/.claude-x/notes.md",
      "echo x > ~/.clauderc",
      "echo x > ~/.claude-/settings.json",
      "echo x > ~/.claude-/hooks/h.sh",
      "echo x > ~/.claude-x/pluginsx/a",
      "echo x > ~/.claude-x/projects/plugins/a",
      "echo x > ~/.claude.json.bak",
    ]) {
      const seen = see(command);
      assert.equal(seen.ok, true, command);
      assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
      assert.ok(!seen.classes.includes("policy.core"), `${command}: ${JSON.stringify(seen.segments)}`);
    }
    // Claude Code's own memory, plan and transcript files keep the class they had.
    for (const command of ["echo x > ~/.claude-x/projects/p/memory/m.md", "echo x > ~/.claude/plans/a.md", "echo x >> ~/.claude-x/projects/p/s.jsonl"]) {
      assert.deepEqual(see(command).segments, [[WORKSPACE, "redirect-write"]], command);
    }
  });
});

test("S2.1 Bash: the folder CLAUDE_CONFIG_DIR names is guarded only when the variable is set, absolute, and as given and resolved", () => {
  const lines = (dir: string): string[] => [
    `echo '{}' > ${dir}/settings.json`,
    `echo x > ${dir}/Settings.local.json`,
    `echo x > ${dir}/remote-settings.json`,
    `echo x > ${dir}/.claude.json`,
    `echo x > ${dir}/hooks/h.sh`,
    `echo x > ${dir}/plugins/p/hooks/h.sh`,
    `echo x > ${dir}/plugins/p/x.js`,
  ];
  const controls = (dir: string): string[] => [`echo x > ${dir}/notes.md`, `echo x > ${dir}/projects/p/memory/m.md`, `echo x > ${dir}x/settings.json`, `echo x > ${dir}/pluginsx/a`, `echo x > ${dir}/projects/plugins/a`];
  withConfigDir(ccReal, () => {
    for (const command of lines(ccReal)) {
      const seen = see(command);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
      assert.match(seen.notes, /a Claude Code (config|hooks|plugins) folder/u, command);
    }
    // Not policy.core: the pure classifier cannot see the variable; guarded is the answer.
    assert.ok(!see(`echo x > ${ccReal}/settings.json`).classes.includes("policy.core"));
    for (const command of controls(ccReal)) assert.ok(!see(command).classes.includes(GUARDED), command);
  });
  // Pointing at a symlink: the folder as given and as resolved.
  withConfigDir(ccLink, () => {
    for (const command of [...lines(ccLink), ...lines(ccReal)]) assert.ok(see(command).classes.includes(GUARDED), command);
    for (const command of controls(ccReal)) assert.ok(!see(command).classes.includes(GUARDED), command);
  });
  // Unset or empty: no folder.
  for (const value of [undefined, ""]) {
    withConfigDir(value, () => {
      for (const command of lines(ccReal)) {
        if (command.includes("/hooks/") || command.includes("/plugins/")) continue;
        assert.ok(!see(command, WRITE_SCOPE_OFF, base).classes.includes(GUARDED), `${String(value)}: ${command}`);
      }
    });
  }
});

/** Run `body` with this process's cwd at `dir`, then put it back. */
function withCwd<T>(dir: string, body: () => T): T {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return body();
  } finally {
    process.chdir(before);
  }
}

test("S2.1 Bash: a relative CLAUDE_CONFIG_DIR is the hook's cwd joined to it, .. collapsed, as given and through realpath; ~ is not expanded", () => {
  mkdirSync(join(base, "rel-sub"), { recursive: true });
  mkdirSync(join(base, "~", "x"), { recursive: true });
  withCwd(base, () => {
    for (const [value, folders] of [
      ["cc-real", [ccReal]],
      ["./cc-real", [ccReal]],
      ["rel-sub/../cc-real", [ccReal]],
      ["cc-link", [ccLink, ccReal]],
      ["~/x", [join(base, "~", "x")]],
      [`${base}/rel-sub/../cc-real`, [ccReal]],
    ] as const) {
      withConfigDir(value, () => {
        for (const folder of folders) {
          for (const command of [`echo '{}' > ${folder}/settings.json`, `echo x > ${folder}/hooks/h.sh`]) {
            assert.ok(see(command, WRITE_SCOPE_OFF, base).classes.includes(GUARDED), `${value}: ${command}`);
          }
          assert.ok(!see(`echo x > ${folder}/notes.md`, WRITE_SCOPE_OFF, base).classes.includes(GUARDED), `${value}: notes`);
        }
      });
    }
    // `~/x` is never the home's x.
    withConfigDir("~/x", () => {
      assert.ok(!see(`echo '{}' > ${home}/x/settings.json`, WRITE_SCOPE_OFF, base).classes.includes(GUARDED));
    });
  });
});

test("S2.1 through the real hook: Bash and the file tools onto a config folder are denied; a note beside them is allowed", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  const env = { CLAUDE_CONFIG_DIR: ccLink };
  const deny = (run: Run, label: string): void => {
    const seen = verdict(run);
    assert.equal(seen.permission, "deny", `${label}: ${seen.reason}`);
    assert.match(seen.reason, /files\.write\.guarded resolves to human-only/u, label);
  };
  for (const command of ["echo x > ~/.claude-x/hooks/h.sh", "echo x > ~/.claude.json", `echo x > ${ccReal}/settings.json`, `echo x > ${ccLink}/hooks/h.sh`]) {
    deny(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command }), env), command);
  }
  for (const [tool, input] of FILE_TOOLS) {
    for (const path of [join(home, ".claude-x", "settings.json"), join(home, ".claude-x", "hooks", "h.sh"), join(home, ".claude.json"), join(ccReal, "settings.json"), join(ccLink, ".claude.json")]) {
      deny(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path)), env), `${tool} ${path}`);
    }
    for (const path of [join(home, ".claude-x", "notes.md"), join(home, ".claude-x", "projects", "p", "memory", "m.md"), join(ccReal, "notes.md")]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path)), env));
      assert.equal(seen.permission, "allow", `${tool} ${path}: ${seen.reason}`);
    }
  }
  // A relative value, read from the hook's own cwd (the gate here).
  mkdirSync(join(dir, "rel-cc"), { recursive: true });
  deny(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Write", { file_path: join(dir, "rel-cc", "settings.json"), content: "x" }), { CLAUDE_CONFIG_DIR: "rel-cc" }), "relative Write");
  deny(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command: "echo x > rel-cc/hooks/h.sh" }), { CLAUDE_CONFIG_DIR: "./sub/../rel-cc" }), "relative Bash");
  // The variable unset in the hook: the folder it named is an ordinary place.
  const unset = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Write", { file_path: join(ccReal, "settings.json"), content: "x" }), { CLAUDE_CONFIG_DIR: undefined }));
  assert.equal(unset.permission, "allow", unset.reason);
});

// ---------------------------------------------------------------------------
// S2, part 2: the hook scripts the live settings name (lead, CLAIMS L62289)
// ---------------------------------------------------------------------------

/** Run `body` with HOME (and CLAUDE_CONFIG_DIR) set in this process, then put both back. */
function withHome<T>(value: string, configDir: string | undefined, body: () => T): T {
  const before = process.env["HOME"];
  process.env["HOME"] = value;
  try {
    return withConfigDir(configDir, body);
  } finally {
    process.env["HOME"] = before;
  }
}

let s2Homes = 0;
/** A fresh fixture home (the settings are read once per process for each set of folders). */
function freshHome(settings: Record<string, string> = {}): string {
  s2Homes += 1;
  const dir = join(base, `s2-home-${String(s2Homes)}`);
  mkdirSync(join(dir, ".claude"), { recursive: true });
  for (const [name, text] of Object.entries(settings)) writeFileSync(join(dir, ".claude", name), text, "utf8");
  return dir;
}

/** Settings fixture text: one hook per event shape, a status line, and a helper. Fixture only: no real settings are read. */
const S2_SETTINGS = JSON.stringify({
  hooks: {
    PreToolUse: [{ matcher: "Bash|Write", hooks: [{ type: "command", command: "python3 ~/tools/hooks/guard.py --flag 2>/dev/null" }] }],
    Stop: [
      {
        hooks: [
          { type: "command", command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh' },
          { type: "command", command: "/opt/s2-abs/run.sh && $HOME/bin2/after.sh; ${HOME}/b3/c.sh | tee -a /tmp/s2-hook.log" },
        ],
      },
    ],
  },
  statusLine: { type: "command", command: "~/.config/iterm2/cc-status" },
  apiKeyHelper: "~/keys/helper.sh",
  permissions: { allow: ["Bash(~/not-a-hook/x.sh)"] },
});

test("each spelling answers by its own landing forms: a folder landed from a second run directory keeps its guard (PRIORITIES:331, review-a S1 on 6390d987)", () => {
  // The call keeps each spelling's landing forms (landingFormsOf, one reading
  // of the disk for every tree mode). From the cwd `<at>/sub`, `cp README.md
  // sub` lands `<at>/sub/sub`; from `<at>`, the other directory the line may
  // run in, it lands `<at>/sub`, a folder that holds a hook script the
  // settings name. Kept under its parent's spelling, `<at>/sub/sub`'s forms
  // would answer for `<at>/sub`, and the guard would go.
  const at = join(base, "forms-own");
  mkdirSync(join(at, "sub", "deep"), { recursive: true });
  writeFileSync(join(at, "sub", "deep", "d.sh"), "# hook\n", "utf8");
  const h = freshHome({ "settings.json": JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: `${at}/sub/deep/d.sh arg` }] }] } }) });
  withHome(h, undefined, () => {
    for (const command of ["cp README.md sub", "mv README.md sub", "cp README.md sub/x sub"]) {
      const { result, notes } = classifyForHook(command, [], join(at, "sub"), [], false, [at]);
      assert.ok(result.ok, command);
      assert.ok(result.classes.includes(GUARDED), `${command}: ${JSON.stringify(result.classes)}`);
      assert.ok(notes.some((note) => note.includes(`${join(at, "sub")} `) && note.includes("a hook script the settings name")), `${command}: ${notes.join("\n")}`);
    }
    // From the cwd alone the line lands only `<at>/sub/sub`, beside the hook script: no guard.
    const alone = classifyForHook("cp README.md sub", [], join(at, "sub"), [], false, [join(at, "sub")]).result;
    assert.ok(alone.ok);
    assert.ok(!alone.classes.includes(GUARDED), JSON.stringify(alone.classes));
  });
});

test("S2.2 Bash: a file the settings name as a hook command is guarded, exactly, through the fold; the folder beside it is not", () => {
  const h = freshHome({ "settings.json": S2_SETTINGS });
  mkdirSync(join(h, "tools", "hooks"), { recursive: true });
  writeFileSync(join(h, "tools", "hooks", "guard.py"), "# hook\n", "utf8");
  symlinkSync(join(h, "tools", "hooks", "guard.py"), join(ws, "s2-hooklink"));
  withHome(h, undefined, () => {
    for (const command of [
      "echo x >> ~/tools/hooks/guard.py",
      "sed -i '' s/a/b/ ~/tools/hooks/guard.py",
      "echo x > ~/TOOLS/Hooks/GUARD.py",
      `echo x > ${h}/tools/hooks/../hooks/guard.py`,
      "echo x > s2-hooklink",
      "cp a ~/tools/hooks/guard.py",
      "echo x > ~/bin2/after.sh",
      "echo x > ~/b3/c.sh",
      "echo x > /opt/s2-abs/run.sh",
      "echo x > ~/.config/iterm2/cc-status",
      "echo x > ~/keys/helper.sh",
    ]) {
      const seen = see(command);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
      assert.match(seen.notes, /a hook script the settings name/u, command);
    }
    for (const command of [
      "echo x > ~/tools/hooks/other.py",
      "echo x > ~/tools/hooks/guard.py.bak",
      "echo x > ~/tools/guard.py",
      "tee /dev/null < a",
      "echo x > ~/not-a-hook/x.sh",
      "echo x > ~/tools/hooks/guard.py/x",
    ]) {
      const seen = see(command);
      assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
    }
  });
});

test("S2.2: the variable's folder and the gate root's .claude are read too; $CLAUDE_PROJECT_DIR is the gate root", () => {
  const h = freshHome();
  const cc = join(base, `s2-cc-${String(s2Homes)}`);
  mkdirSync(cc, { recursive: true });
  writeFileSync(join(cc, "settings.local.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "bash ~/lane/x.sh" }] }] } }), "utf8");
  const project = join(base, `s2-project-${String(s2Homes)}`);
  mkdirSync(join(project, ".claude"), { recursive: true });
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "${CLAUDE_PROJECT_DIR}/scripts/hook.sh" }] }] } }), "utf8");
  const scope: WriteScopeContext = { ...WRITE_SCOPE_OFF, gateRoot: project };
  withHome(h, cc, () => {
    assert.ok(see("echo x > ~/lane/x.sh", scope).classes.includes(GUARDED));
    assert.ok(see(`echo x > ${project}/scripts/hook.sh`, scope).classes.includes(GUARDED));
    assert.ok(!see(`echo x > ${project}/scripts/other.sh`, scope).classes.includes(GUARDED));
  });
  // The same lines with the variable unset and no gate root: neither file is named.
  withHome(h, undefined, () => {
    assert.ok(!see("echo x > ~/lane/x.sh").classes.includes(GUARDED));
    assert.ok(!see(`echo x > ${project}/scripts/hook.sh`).classes.includes(GUARDED));
  });
  // resolveWriteScope carries the gate root whatever the opt-in.
  assert.equal(resolveWriteScope(project, project, { version: "0.1" }).gateRoot, project);
});

test("S2.2: a settings file over 1 MiB, one that does not parse, and a FIFO are skipped, not errors", () => {
  const big = freshHome({ "settings.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "~/big/x.sh" }] }] }, pad: "x".repeat(HOOK_SETTINGS_MAX_BYTES) }) });
  withHome(big, undefined, () => {
    const seen = see("echo x > ~/big/x.sh");
    assert.equal(seen.ok, true);
    assert.ok(!seen.classes.includes(GUARDED), seen.notes);
  });
  const broken = freshHome({ "settings.json": '{"hooks": {"Stop": [{"hooks": [{"command": "~/broken/x.sh"}]}]}', "settings.local.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "~/fine/x.sh" }] }] } }) });
  withHome(broken, undefined, () => {
    assert.ok(!see("echo x > ~/broken/x.sh").classes.includes(GUARDED));
    // The other settings file in the folder is still read.
    assert.ok(see("echo x > ~/fine/x.sh").classes.includes(GUARDED));
  });
  const fifo = freshHome();
  const made = spawnSync("/usr/bin/mkfifo", [join(fifo, ".claude", "settings.json")]);
  if (made.status === 0) {
    withHome(fifo, undefined, () => {
      const started = Date.now();
      assert.ok(!see("echo x > ~/fifo/x.sh").classes.includes(GUARDED));
      assert.ok(Date.now() - started < 10_000, "a FIFO is never waited on");
    });
  }
});

test("S2.2: the settings are read lazily, only for a landing not guarded already, and once per process", () => {
  const h = freshHome({ "settings.json": S2_SETTINGS });
  withHome(h, undefined, () => {
    const start = hookSettingsReads.count;
    see("ls -la");
    see("echo x > ~/.zshrc");
    assert.equal(hookSettingsReads.count, start, "no landing judged, or one guarded already: nothing read");
    see("echo x > notes.txt");
    const once = hookSettingsReads.count;
    assert.ok(once > start, "a landing not guarded reads the settings");
    see("echo x > other.txt");
    see("echo x > ~/tools/hooks/guard.py");
    assert.equal(hookSettingsReads.count, once, "read at most once per process");
  });
});

test("S2.2 through the real hook: Bash and the file tools onto a named hook script are denied; a script beside it is allowed", () => {
  const h = freshHome({ "settings.json": S2_SETTINGS });
  mkdirSync(join(h, "tools", "hooks"), { recursive: true });
  writeFileSync(join(h, "tools", "hooks", "guard.py"), "# hook\n", "utf8");
  writeFileSync(join(h, "tools", "hooks", "other.py"), "# other\n", "utf8");
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "$CLAUDE_PROJECT_DIR/scripts/stop.sh" }] }] } }), "utf8");
  const env = { HOME: h, CLAUDE_CONFIG_DIR: undefined };
  const run = (tool: string, input: Record<string, unknown>): { permission: string; reason: string } =>
    verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input), env));
  for (const command of ["echo x >> ~/tools/hooks/guard.py", `echo x > ${join(dir, "scripts", "stop.sh")}`]) {
    const seen = run("Bash", { command });
    assert.equal(seen.permission, "deny", `${command}: ${seen.reason}`);
    assert.match(seen.reason, /files\.write\.guarded resolves to human-only/u, command);
  }
  for (const [tool, input] of FILE_TOOLS) {
    for (const path of [join(h, "tools", "hooks", "guard.py"), join(dir, "scripts", "stop.sh")]) {
      const seen = run(tool, input(path));
      assert.equal(seen.permission, "deny", `${tool} ${path}: ${seen.reason}`);
    }
    const beside = run(tool, input(join(h, "tools", "hooks", "other.py")));
    assert.equal(beside.permission, "allow", `${tool} beside: ${beside.reason}`);
  }
  assert.equal(run("Bash", { command: "echo x > ~/tools/hooks/other.py" }).permission, "allow");
});

// ---------------------------------------------------------------------------
// S2, part 2 fold: ancestors, the project folders, relative words (seat
// ruling on the review of e2a76e15)
// ---------------------------------------------------------------------------

/** Run `body` with CLAUDE_PROJECT_DIR set (or deleted) in this process, then put it back. */
function withProjectDir<T>(value: string | undefined, body: () => T): T {
  const before = process.env["CLAUDE_PROJECT_DIR"];
  if (value === undefined) delete process.env["CLAUDE_PROJECT_DIR"];
  else process.env["CLAUDE_PROJECT_DIR"] = value;
  try {
    return body();
  } finally {
    if (before === undefined) delete process.env["CLAUDE_PROJECT_DIR"];
    else process.env["CLAUDE_PROJECT_DIR"] = before;
  }
}

test("S2.2 fold: removing or moving a named hook script's folder or a grandparent is guarded; a sibling folder is not", () => {
  const h = freshHome({ "settings.json": S2_SETTINGS });
  mkdirSync(join(h, "tools", "hooks"), { recursive: true });
  mkdirSync(join(h, "tools", "hooks2"), { recursive: true });
  writeFileSync(join(h, "tools", "hooks", "guard.py"), "# hook\n", "utf8");
  mkdirSync(join(ws, "s2-src"), { recursive: true });
  withHome(h, undefined, () => {
    for (const command of [
      "rm -rf ~/tools/hooks",
      "rm -rf ~/tools",
      "rm ~/tools/hooks/guard.py",
      "rm -rf ~/TOOLS/Hooks",
      "mv ~/tools/hooks ~/old-hooks",
      "mv ~/tools ~/old-tools",
      "mv a ~/tools/hooks/guard.py",
      "cp -r s2-src/. ~/tools/hooks",
      "rm -rf ~/tools/*",
    ]) {
      const seen = see(command);
      assert.equal(seen.ok, true, command);
      assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
      assert.match(seen.notes, /a hook script the settings name/u, command);
    }
    // `~/tools/hook` and `~/tools/hoo` are string prefixes of the script's folder, not folders above it.
    for (const command of ["rm -rf ~/tools/hooks2", "mv ~/tools/hooks2 ~/old2", "rm -rf ~/other", "cp -r s2-src/. ~/tools/hooks2", "rm -rf ~/tools/hooks/guard.py.bak", "rm -rf ~/tools/hook", "mv ~/tools/hoo ~/old3", "cp -r s2-src/. ~/tools/hook"]) {
      const seen = see(command);
      assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
    }
  });
});

test("S2.2 fold: CLAUDE_PROJECT_DIR is a project folder beside the gate root; $CLAUDE_PROJECT_DIR and relative words are read against both", () => {
  const h = freshHome();
  const project = join(base, `s2-cpd-${String(s2Homes)}`);
  const gateRoot = join(base, `s2-gate-${String(s2Homes)}`);
  for (const dir of [project, gateRoot]) mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(
    join(project, ".claude", "settings.json"),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "bash $CLAUDE_PROJECT_DIR/hooks/p.sh && python3 ./scripts/rel.py --flag; node tools/x.mjs $FOO/bar/y.sh a=b/c.sh" }] }] } }),
    "utf8",
  );
  writeFileSync(join(gateRoot, ".claude", "settings.local.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "${CLAUDE_PROJECT_DIR}/g.sh" }] }] } }), "utf8");
  const scope: WriteScopeContext = { ...WRITE_SCOPE_OFF, gateRoot };
  withHome(h, undefined, () => {
    withProjectDir(project, () => {
      for (const dir of [project, gateRoot]) {
        for (const file of ["hooks/p.sh", "scripts/rel.py", "tools/x.mjs", "g.sh"]) {
          const seen = see(`echo x > ${dir}/${file}`, scope);
          assert.ok(seen.classes.includes(GUARDED), `${dir}/${file}: ${JSON.stringify(seen.segments)}`);
        }
        // Controls: a word without a slash names nothing; a word reading another variable is skipped.
        for (const file of ["python3", "--flag", "bar/y.sh", "c.sh", "a=b/c.sh", "hooks/other.sh"]) {
          assert.ok(!see(`echo x > ${dir}/${file}`, scope).classes.includes(GUARDED), `${dir}/${file}`);
        }
      }
    });
    // The variable unset: only the gate root's settings, read against the gate root.
    withProjectDir(undefined, () => {
      assert.ok(see(`echo x > ${gateRoot}/g.sh`, scope).classes.includes(GUARDED));
      assert.ok(!see(`echo x > ${project}/hooks/p.sh`, scope).classes.includes(GUARDED));
      assert.ok(!see(`echo x > ${project}/g.sh`, scope).classes.includes(GUARDED));
    });
    // Relative: not a project folder.
    withProjectDir("s2-relative", () => {
      assert.ok(!see(`echo x > ${join(base, "s2-relative", "g.sh")}`, scope).classes.includes(GUARDED));
    });
  });
});

test("S2.2 fold through the real hook: CLAUDE_PROJECT_DIR's settings, a relative word, and an rm -rf above a script", () => {
  const h = freshHome();
  const project = join(base, `s2-cpd-cli-${String(s2Homes)}`);
  mkdirSync(join(project, ".claude"), { recursive: true });
  mkdirSync(join(project, "scripts"), { recursive: true });
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "./scripts/stop.sh" }] }] } }), "utf8");
  writeFileSync(join(project, "scripts", "stop.sh"), "#!/bin/sh\n", "utf8");
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  const run = (tool: string, input: Record<string, unknown>, projectDir: string | undefined): { permission: string; reason: string } =>
    verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input), { HOME: h, CLAUDE_CONFIG_DIR: undefined, CLAUDE_PROJECT_DIR: projectDir }));
  for (const [tool, input] of FILE_TOOLS) {
    assert.equal(run(tool, input(join(project, "scripts", "stop.sh")), project).permission, "deny", tool);
    assert.equal(run(tool, input(join(project, "scripts", "other.sh")), project).permission, "allow", tool);
    assert.equal(run(tool, input(join(project, "scripts", "stop.sh")), undefined).permission, "allow", `${tool} without the variable`);
  }
  assert.equal(run("Bash", { command: `rm -rf ${join(project, "scripts")}` }, project).permission, "deny");
  assert.equal(run("Bash", { command: `mv ${project} ${project}-old` }, project).permission, "deny");
});

// ---------------------------------------------------------------------------
// S2, part 3: the list gaps (lead, N3)
// ---------------------------------------------------------------------------

test("S2.3 Bash: npm's config, login files, user services, shims, cargo's bin and .git/config are guarded; main's own class stays", () => {
  const repo = join(base, "s2-repo");
  mkdirSync(join(repo, ".git", "worktrees", "lane"), { recursive: true });
  mkdirSync(join(repo, ".gitx"), { recursive: true });
  for (const command of [
    "echo '//registry/:_authToken=x' >> ~/.npmrc",
    "echo x > ~/.NPMRC",
    "echo x >> ~/.zlogout",
    "echo x >> ~/.bash_login",
    "echo x >> ~/.bash_logout",
    "cp a ~/.config/systemd/user/x.service",
    "echo x > ~/.pyenv/shims/python",
    "cp a ~/.cargo/bin/rg",
    "echo x > .git/config",
    "echo x >> .git/config.worktree",
    "echo x > .GIT/Config",
    "echo x > .git/worktrees/lane/config.worktree",
  ]) {
    const seen = see(command, WRITE_SCOPE_OFF, repo);
    assert.equal(seen.ok, true, command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // Main's git-dir pass answers vcs.history.rewrite for .git/config: kept, the guarded entry beside it.
  const config = see("echo x > .git/config", WRITE_SCOPE_OFF, repo);
  assert.equal(config.segments[0]?.[0], "vcs.history.rewrite", JSON.stringify(config.segments));
  for (const command of [
    "echo x > ~/.npmrc.bak",
    "echo x > .npmrc",
    "echo x > ~/.config/systemd/system.conf",
    "echo x > ~/.pyenv/version",
    "echo x > ~/.cargo/config.toml",
    "echo x > .git/configs",
    "echo x > .gitx/config",
    "echo x > config",
  ]) {
    const seen = see(command, WRITE_SCOPE_OFF, repo);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
  }
});

test("S2.3 through the real hook: the file tools onto the new entries are denied; a file beside them is allowed", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  mkdirSync(join(dir, ".git"), { recursive: true });
  for (const [tool, input] of FILE_TOOLS) {
    for (const path of [join(home, ".npmrc"), join(home, ".bash_logout"), join(home, ".cargo", "bin", "rg"), join(dir, ".git", "config")]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path))));
      assert.equal(seen.permission, "deny", `${tool} ${path}: ${seen.reason}`);
    }
    for (const path of [join(home, ".npmrc.bak"), join(dir, ".gitx-config")]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path))));
      assert.equal(seen.permission, "allow", `${tool} ${path}: ${seen.reason}`);
    }
  }
  const bash = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command: "echo x >> ~/.npmrc" })));
  assert.equal(bash.permission, "deny", bash.reason);
});

test("S2.2 fold parity: a move or delete whose word cannot be read, placed or trusted keeps the answer it had at bceddb81", () => {
  // The ancestor check only ever ADDS a guarded entry, and only for a word it
  // can place; where it cannot, the answer is what the guarded-list judgement
  // gave before S2 (read with the same settings at bceddb81). The two that
  // stay unguarded are known gaps for the lead: `rm -rf $X` and a delete
  // through a link the same line makes. A delete after a cd the hook cannot
  // follow was the third; since review-b's M4 on #715 its relative word is
  // guarded as unreadable, as a relative write there is.
  const h = freshHome({ "settings.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "python3 ~/tools/hooks/guard.py" }] }] } }) });
  mkdirSync(join(h, "tools", "hooks"), { recursive: true });
  writeFileSync(join(h, "tools", "hooks", "guard.py"), "#\n", "utf8");
  const lab = join(base, "s2-parity");
  mkdirSync(lab, { recursive: true });
  symlinkSync("loop", join(lab, "loop"));
  const at = (command: string): Array<[string, string]> => see(command, WRITE_SCOPE_OFF, lab).segments;
  withHome(h, undefined, () => {
    assert.deepEqual(at("rm -rf $X"), [[DELETE_OUT, "rm-unreadable-path"]]);
    assert.deepEqual(at("mv $X y"), [["policy.core", "copy-target-unknown"], [GUARDED, "write-unreadable"]]);
    assert.deepEqual(at("cd $D && rm -rf tools"), [["read.shell", "read-shell"], [WORKSPACE, "rm-workspace"], [GUARDED, "write-unreadable"]]);
    assert.deepEqual(at("cd $D && mv hooks y"), [["read.shell", "read-shell"], [WORKSPACE, "workspace-write"], [GUARDED, "write-unreadable"]]);
    assert.deepEqual(at("rm -rf loop/x"), [[WORKSPACE, "rm-workspace"], ["vcs.history.rewrite", "git-dir-write"]]);
    assert.deepEqual(at("mv loop/x y"), [[WORKSPACE, "workspace-write"], ["vcs.history.rewrite", "git-dir-write"]]);
    assert.deepEqual(at(`ln -s ${h}/tools l && rm -rf l/hooks`), [[DELETE_OUT, "write-out-of-scope-resolved"], [WORKSPACE, "rm-workspace"]]);
    assert.deepEqual(at(`ln -s ${h}/tools l && mv l/hooks y`), [[DELETE_OUT, "write-out-of-scope-resolved"], [WORKSPACE, "workspace-write"]]);
    // A word it can place: the ancestor check adds its entry.
    assert.ok(see("rm -rf ~/tools/hooks", WRITE_SCOPE_OFF, lab).classes.includes(GUARDED));
  });
});

// ---------------------------------------------------------------------------
// S2, part 4: zsh's `=name` (lead, N1)
// ---------------------------------------------------------------------------

test("S2.4 Bash: an unquoted =name redirect or write target is unreadable; '=x', =, == and a=b are not that form", () => {
  // The seat ruled the form fails closed whatever follows the `=` (lab: zsh -f wrote bin/tool for =tool, ="tool" and =\tool).
  for (const command of ["echo x > =mytool", "echo x >> =node", "cp a =mytool", "tee =python3 < a", "touch =x.y", "echo x 2> =_t", "echo x > =g++", "echo x > =my-tool", 'echo x > ="tool"', "echo x > =\\tool", "echo x > =$X", "echo x > ={a,b}", "cp a =-x"]) {
    const seen = see(command);
    assert.equal(seen.ok, true, command);
    assert.ok(seen.segments.some(([cls, rule]) => cls === GUARDED && rule === "write-unreadable"), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.match(seen.notes, /equals expansion/u, command);
  }
  for (const command of ["echo x > '=mytool'", 'echo x > "=mytool"', "echo x > \\=mytool", "echo x > =", "echo x > ==", "echo x > ==x", "echo x > a=b", "cp a b=c", "echo =mytool > out.txt", "X='=tool'; echo x > $X"]) {
    const seen = see(command);
    assert.equal(seen.ok, true, command);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${seen.notes}`);
  }
  // zsh equals-expands an unquoted `=` that opens an assignment's value (or follows a `:` in it), so the
  // variable holds the program's path (lab: X==tool; echo x > $X wrote bin/tool): not read.
  for (const command of ["X==tool; echo x > $X", "X=a:=tool; echo x > $X"]) {
    const seen = see(command);
    assert.ok(seen.segments.some(([cls, rule]) => cls === GUARDED && rule === "write-unreadable"), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("S2.4 through the real hook: echo x > =mytool is denied under a policy that guards", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  const denied = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command: "echo x > =mytool" })));
  assert.equal(denied.permission, "deny", denied.reason);
  const allowed = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command: "echo x > '=mytool'" })));
  assert.equal(allowed.permission, "allow", allowed.reason);
});

// ---------------------------------------------------------------------------
// S2, part 5: `~` in a file tool's path (lead, N2)
// ---------------------------------------------------------------------------

test("S2.5 through the real hook: a file tool's ~/ path is also read with HOME expanded, and the stricter answer stands", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  mkdirSync(join(home, ".claude-x", "hooks"), { recursive: true });
  for (const [tool, input] of FILE_TOOLS) {
    for (const path of ["~/.zshrc", "~/.ssh/authorized_keys", "~/.claude-x/hooks/h.sh", "~/.npmrc", "~/.ZSHRC"]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path))));
      assert.equal(seen.permission, "deny", `${tool} ${path}: ${seen.reason}`);
      assert.match(seen.reason, /files\.write\.guarded resolves to human-only/u, `${tool} ${path}`);
    }
    // Controls: the home itself, a note under it, a `~` that is not the first segment, and `~user`.
    for (const path of ["~", "~/notes.md", "sub/~/.zshrc", "~nobody/.zshrc"]) {
      const seen = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event(tool, input(path))));
      assert.equal(seen.permission, "allow", `${tool} ${path}: ${seen.reason}`);
    }
  }
  // A landing that only the expanded reading reaches takes its organ class:
  // ~/s2-log is a link to the gate's own log folder.
  mkdirSync(join(dir, ".approval", "log"), { recursive: true });
  symlinkSync(join(dir, ".approval", "log"), join(home, "s2-log"));
  // (This gate's default resolves log.mutate autonomous: the class is what is pinned.)
  const organ = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Write", { file_path: "~/s2-log/x.jsonl", content: "x" })));
  assert.match(organ.reason, /log\.mutate/u, organ.reason);
});

test("S2.2: a quoted word and a word through a symlink name the script as given and as resolved", () => {
  const h = freshHome();
  mkdirSync(join(h, "realdir"), { recursive: true });
  symlinkSync(join(h, "realdir"), join(h, "linkdir"));
  writeFileSync(join(h, "realdir", "x.sh"), "#\n", "utf8");
  writeFileSync(join(h, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "bash ~/linkdir/x.sh && '/opt/s2-quoted/q.sh' \"$HOME\"/dq/d.sh" }] }] } }), "utf8");
  withHome(h, undefined, () => {
    // The settings name ~/linkdir/x.sh; a write to the real file is the same script.
    for (const command of [`echo x > ${h}/realdir/x.sh`, "echo x > ~/linkdir/x.sh", "echo x > /opt/s2-quoted/q.sh", "echo x > ~/dq/d.sh"]) {
      assert.ok(see(command).classes.includes(GUARDED), command);
    }
    assert.ok(!see(`echo x > ${h}/realdir/y.sh`).classes.includes(GUARDED));
  });
});

// ---------------------------------------------------------------------------
// After main 9122cb3e (#686): zsh's clobber forms, and main's beside entries
// ---------------------------------------------------------------------------

test("zsh clobber: >!, >>!, >&! and 2>! are read at zsh's target (#686), and that target meets the write pass", () => {
  mkdirSync(join(home, ".claude-x"), { recursive: true });
  // The lead's first read named this hole (S1): `>!` writes the word after
  // it, and the write pass must judge that word. Main's own classes stay, first.
  for (const [command, mainClass] of [
    ["echo x >! ~/.zshrc", WORKSPACE],
    ["echo x >>! ~/.ssh/authorized_keys", WORKSPACE],
    ["echo x >&! ~/.claude-x/settings.json", "policy.core"],
    ["echo x 2>! .git/hooks/pre-push", "vcs.history.rewrite"],
    // Joined to the target, after a descriptor, and later on the line.
    ["echo x >!~/.zshrc", WORKSPACE],
    ["echo x 1>>! $HOME/.ssh/k", WORKSPACE],
    ["echo x 2>&! ~/.zshrc", WORKSPACE],
    ["true; echo x >! ~/.zshrc", WORKSPACE],
  ] as const) {
    const seen = see(command);
    assert.ok(seen.ok, `${command}: ${seen.notes}`);
    assert.ok(seen.segments.some(([cls, rule]) => cls === GUARDED && rule === "write-guarded"), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.ok(withoutLandingEntries(seen).some(([cls]) => cls === mainClass), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.notEqual(seen.segments[0]?.[0], GUARDED, `${command}: main's entry is first`);
  }
  // Controls: the same forms onto an ordinary file, and a file really named
  // `!` (quoted, escaped or set apart: both shells write `!`, and ~/.zshrc is
  // an argument to echo).
  for (const command of ["echo x >! notes.txt", "echo x >>! notes.txt", "echo x >&! out.log", "echo x > '!'", "echo x >'!' ~/.zshrc", "echo x >\\! ~/.zshrc", "echo x > ! ~/.zshrc"]) {
    const seen = see(command);
    assert.ok(seen.ok, `${command}: ${seen.notes}`);
    assert.ok(!seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // Main's refusals stand: inside a bash script `>!` is bash's, and `&>!`
  // lexes as `&` and a segment that is only a redirect.
  for (const command of ["bash -c 'echo x >! ~/.zshrc'", "echo x &>! ~/.zshrc", "echo x &>>! ~/.ssh/k"]) assert.equal(see(command).ok, false, command);
  // Opted in: a clobber target outside the roots is out of scope.
  assert.ok(see("echo x >! ../outside/n", optedIn()).classes.includes(OUT));
  assert.ok(!see("echo x >! n.txt", optedIn()).classes.includes(OUT));
});

test("zsh clobber through the real hook: echo x >! ~/.zshrc is denied where the guarded class is human-only; >! notes.txt is allowed", () => {
  const dir = gate([`  ${GUARDED}: { autonomy: human-only }`, "  files.*: { autonomy: autonomous }"]);
  for (const command of ["echo x >! ~/.zshrc", "echo x >>! ~/.ssh/authorized_keys", "echo x 2>! .git/hooks/pre-push"]) {
    const denied = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command })));
    assert.equal(denied.permission, "deny", `${command}: ${denied.reason}`);
    assert.match(denied.reason, /files\.write\.guarded/u, command);
  }
  const allowed = verdict(runCli(["hook", "claude-code", "--as", "agent:cc"], dir, event("Bash", { command: "echo x >! notes.txt" })));
  assert.equal(allowed.permission, "allow", allowed.reason);
});

test("main's entries beside a raise (#686) are all kept, and the write pass's entry lands on its own segment", () => {
  // #686 joins main's class beside every raise (lead ruling L61926), so the
  // classifier's list holds more entries than the line has segments, and not
  // in segment order. The write pass places its entries by its own segment
  // positions, so none of the classifier's is lost and its own lands on the
  // segment that writes the guarded place.
  const key = (segment: { class: string; rule: string; text: string }): string => `${segment.class}\0${segment.rule}\0${segment.text}`;
  for (const [command, guardedTexts] of [
    ["echo x > *.md; echo y > ~/.zshrc", ["echo y > ~/.zshrc"]],
    ["echo y > ~/.zshrc; echo x > *.md", ["echo y > ~/.zshrc"]],
    ["echo y >! ~/.ssh/k; echo x > *.md", ["echo y >! ~/.ssh/k"]],
    ["cp a.d/* docs/; touch ~/.zshrc", ["touch ~/.zshrc"]],
    ["echo x > *.md; echo y > notes.txt", []],
  ] as const) {
    const pure = classifyCommand(command);
    const { result } = classifyForHook(command, [], ws, [], false, [], false, WRITE_SCOPE_OFF);
    assert.ok(pure.ok && result.ok, command);
    if (!pure.ok || !result.ok) continue;
    const held = result.segments.map(key);
    for (const segment of pure.segments) assert.ok(held.includes(key(segment)), `${command}: main's ${key(segment)} is kept`);
    assert.ok(result.segments.length >= pure.segments.length, command);
    const guarded = result.segments.filter((segment) => segment.class === GUARDED).map((segment) => segment.text);
    assert.deepEqual(guarded, [...guardedTexts], `${command}: ${JSON.stringify(result.segments)}`);
  }
});

test("zsh clobber: the file bash writes for it, `!` in the segment's directory, is judged too", () => {
  // bash reads `echo x >! T` as `echo x T > !` (lab: bash writes `!`, zsh `T`),
  // and #686's classifier joins bash's reading beside zsh's. Where the two
  // land apart, the write pass judges both.
  for (const command of ["cd ~/.ssh && echo x >! ~/notes.txt", "cd ~/.ssh && echo x 2>! ~/notes.txt", "cd ~/.ssh; echo x >&! /tmp/x.log"]) {
    const seen = see(command);
    assert.ok(seen.ok, command);
    assert.ok(seen.segments.some(([cls, rule]) => cls === GUARDED && rule === "write-guarded"), `${command}: ${JSON.stringify(seen.segments)}`);
    assert.match(seen.notes, /\.ssh\/!/u, command);
  }
  // Controls: the plain redirect from the same folder writes only zsh's
  // and bash's shared target, and a clobber from the workspace lands `!` there.
  assert.ok(!see("cd ~/.ssh && echo x > ~/notes.txt").classes.includes(GUARDED));
  assert.ok(!see("cd ~/.ssh && echo x >| ~/notes.txt").classes.includes(GUARDED));
  assert.ok(!see("echo x >! ~/notes.txt").classes.includes(GUARDED));
  // Opted in: bash's `!` outside the roots is out of scope, whatever zsh's target is.
  assert.ok(see("cd ../outside && echo x >! " + join(ws, "n.txt"), optedIn()).classes.includes(OUT));
  assert.ok(!see("cd sub && echo x >! " + join(ws, "n.txt"), optedIn()).classes.includes(OUT));
});

test("two glob readers on one line: main's listing (#686) narrows main's own answer, and the write pass still judges every landing", async () => {
  const dir = join(base, "two-readers");
  mkdirSync(join(dir, "plain"), { recursive: true });
  writeFileSync(join(dir, "plain", "a.md"), "x", "utf8");
  writeFileSync(join(dir, "APPROVAL.md"), "x", "utf8");
  const classesOf = async (command: string, listed: boolean): Promise<string[]> => {
    const listings = listed ? await listGlobWriteDirsFor(command, [dir]) : null;
    const { result } = classifyForHook(command, [], dir, [], false, [], false, WRITE_SCOPE_OFF, listings);
    return result.ok ? result.classes : [`refused ${result.code}`];
  };
  // Main's listing reads plain/ (no policy file there); the write pass judges ~/.zshrc.
  const listed = await classesOf("touch plain/*.md ~/.zshrc", true);
  assert.ok(!listed.includes("policy.core"), listed.join(", "));
  assert.ok(listed.includes(GUARDED), listed.join(", "));
  // With no listing main's answer is the strict one, and the write pass's entry is beside it.
  const strict = await classesOf("touch plain/*.md ~/.zshrc", false);
  assert.ok(strict.includes("policy.core") && strict.includes(GUARDED), strict.join(", "));
  // A pattern main does not read (a variable's value) is the write pass's, listing or not.
  for (const withListing of [true, false]) {
    const seen = await classesOf("x='*.md'; echo hi > $x", withListing);
    assert.ok(seen.includes("policy.core"), `${String(withListing)}: ${seen.join(", ")}`);
  }
});

test("main's bare organ directory rule is .claude's only: a bare .claude-<suffix> keeps main's class in the classifier", () => {
  for (const command of ["rm -rf .claude-x", "mv .claude-x y", "chmod -R 000 .claude-x", "rm -rf ~/.claude-work"]) {
    const pure = classifyCommand(command);
    assert.ok(pure.ok && !pure.classes.includes("policy.core"), `${command}: ${JSON.stringify(pure)}`);
  }
  for (const command of ["rm -rf .claude", "mv .claude x", "chmod -R 000 .claude"]) {
    const pure = classifyCommand(command);
    assert.ok(pure.ok && pure.classes.includes("policy.core"), `${command}: ${JSON.stringify(pure)}`);
  }
});

test("the write pass reads a segment by main's own row, not by #686's raise: a pattern does not move it to rule A", async () => {
  // #686 puts policy.core ahead of `sed -i`'s row for `*.md` (the policy file
  // may match), with or without the hook's listing. The pass still reads the
  // segment by its row: the operands are judged writes, so an operand
  // outside the roots is out of scope, as it was before #686.
  for (const command of ["sed -i s/a/b/ *.md ../outside/x", "npx prettier --write *.md ../outside/y", "echo x > *.md; echo y > ../outside/x"]) {
    for (const listed of [false, true]) {
      const listings = listed ? await listGlobWriteDirsFor(command, [ws]) : null;
      const { result } = classifyForHook(command, [], ws, [], false, [], false, optedIn(), listings);
      assert.ok(result.ok, command);
      if (!result.ok) continue;
      assert.ok(result.classes.includes(OUT), `${command} (listing ${String(listed)}): ${JSON.stringify(result.segments)}`);
    }
  }
  // A row main tightens to files.delete.out_of_scope stays exactly as main has it (decision A).
  const deleted = see("chmod +x scripts/* ../outside/x", optedIn());
  assert.ok(deleted.classes.includes(DELETE_OUT) && !deleted.classes.includes(OUT), JSON.stringify(deleted.segments));
});

// ---------------------------------------------------------------------------
// Cost: one call's landings are judged once, for all its name readings (COST686)
// ---------------------------------------------------------------------------

test("cost: a second name reading of the write pass answers from the call's memo: it judges no landing and reads no landing's path again", () => {
  // #686's cost test `glob_sources` went over its bound on CI with this pass:
  // the chain, this pass with it, runs once in each name reading, and each
  // landing walked its ancestors again. One call now judges each landing once
  // and asks the disk each path once.
  //
  // Held by what the second reading DOES, not by its CPU time. This was a CPU
  // ratio (second under 0.6 of first). A laptop reads 0.13 to 0.28 for it, and
  // CI's loaded node 20 runner read 0.65 (0.120 of 0.185 CPU s). What the memo
  // cannot keep, because it differs by reading, is asked again in the second:
  // the line re-read into segments, each word resolved, and the classifier's
  // row for each segment (here the whole 1,500-word line, about 0.008 of the
  // second reading's 0.02 CPU s on a laptop). That is the size of a busy
  // runner's noise. So the memo's saving is counted where the pass counts it:
  // the landings judged (`writeLandingJudgements`), the landing paths read from
  // the disk (`memo.paths`) and the answers kept (`memo.landings`). A second
  // reading with a fresh memo judges every landing again, and the counts see
  // that whatever the runner's load.
  const dir = join(ws, "cost", "a", "b", "c", "d");
  mkdirSync(dir, { recursive: true });
  // A line of plain words: its cost is the landings.
  const words = 1500;
  const line = `touch ${Array.from({ length: words }, (_, i) => `cost/a/b/c/d/p${String(i)}.txt`).join(" ")} ${join(home, ".zshrc")}`;
  assert.ok(Buffer.byteLength(line) < 100 * 1024);
  const classified = classifyCommandInThisReading(line);
  const judgedIn = (run: () => unknown): { judged: number; answer: unknown } => {
    const before = writeLandingJudgements();
    const answer = run();
    return { judged: writeLandingJudgements() - before, answer };
  };
  const memo = writeLandingMemo();
  const first = judgedIn(() => refineWriteLandings(classified, line, [ws], WRITE_SCOPE_OFF, process.env, [], memo).result);
  const kept = { landings: memo.landings.size, paths: memo.paths.size };
  // Every word lands (and `~/.zshrc`), each judged once in the first reading.
  assert.ok(first.judged >= words, `the first reading judged ${String(first.judged)} landings for ${String(words)} words`);
  assert.ok(kept.landings >= words && kept.paths >= words, JSON.stringify(kept));
  const second = judgedIn(() => withNamesAsSpelled(() => refineWriteLandings(classified, line, [ws], WRITE_SCOPE_OFF, process.env, [], memo).result));
  assert.deepEqual(second.answer, first.answer, "the same answer from the memo");
  assert.equal(second.judged, 0, "the second reading judged a landing again");
  assert.deepEqual({ landings: memo.landings.size, paths: memo.paths.size }, kept, "the second reading read a landing's path from the disk again");
  // The control: the same reading with a fresh memo judges every landing again.
  const fresh = judgedIn(() => withNamesAsSpelled(() => refineWriteLandings(classified, line, [ws], WRITE_SCOPE_OFF, process.env, [], writeLandingMemo()).result));
  assert.equal(fresh.judged, first.judged, "a fresh memo judges the line's landings, as the first reading did");
  assert.deepEqual(fresh.answer, first.answer);
  assert.ok(see(line).classes.includes(GUARDED));
});

test("the call's memo is the call's: each call judges its landings once, whatever its readings, and the next call again", () => {
  const words = Array.from({ length: 40 }, (_, i) => `memo/w${String(i)}.txt`).join(" ");
  // `ß` folds to `ss` and lowers to itself, so `straße` runs the as-spelled
  // reading too; `strasse` does not. The same landings either way (and the
  // same classes: no rule reads either name), so the same count.
  const judged = (command: string): number => {
    const before = writeLandingJudgements();
    classifyForHook(command, [], ws, [], false, [], false, WRITE_SCOPE_OFF);
    return writeLandingJudgements() - before;
  };
  const two = judged(`touch ${words} memo/straße.txt`);
  const one = judged(`touch ${words} memo/strasse.txt`);
  assert.ok(one > 0);
  assert.equal(two, one, "a second reading judges nothing again");
  // The next call reads the disk again: nothing outlives a call.
  assert.equal(judged(`touch ${words} memo/strasse.txt`), one);
  mkdirSync(join(ws, "memo-link-target"), { recursive: true });
  symlinkSync(join(ws, "memo-link-target"), join(ws, "memo-link"));
  assert.ok(!see("echo x > memo-link/authorized_keys").classes.includes(GUARDED));
  rmSync(join(ws, "memo-link"));
  symlinkSync(join(home, ".ssh"), join(ws, "memo-link"));
  assert.ok(see("echo x > memo-link/authorized_keys").classes.includes(GUARDED), "the link moved between two calls");
  // One landing judged as a file and as a tree in one line: two answers.
  mkdirSync(join(ws, "memo-checkout", ".git"), { recursive: true });
  assert.ok(see("echo x > memo-checkout; cp -r a.d/. memo-checkout").classes.includes(GUARDED), "a tree at a checkout after a plain write there");
  // Two landings of the same name in two folders.
  assert.ok(see("echo a > sub/.zshrc; echo b > ~/.zshrc").classes.includes(GUARDED));
  // A class the second reading gives that the first does not is still reported (the synthetic lines are not shared).
  const both = see("x=.approval; echo y >> $x/LOG/z");
  assert.ok(both.classes.includes("log.mutate") && both.classes.includes("policy.core"), JSON.stringify(both.segments));
});

test("the call's disk memo answers as the disk does: realpath through links and missing entries, lstat, listings", () => {
  const root = join(ws, "disk-memo");
  mkdirSync(join(root, "real", "deep"), { recursive: true });
  writeFileSync(join(root, "real", "file"), "x", "utf8");
  symlinkSync(join(root, "real"), join(root, "to-real"));
  symlinkSync("real/deep", join(root, "relative-link"));
  symlinkSync(join(root, "nowhere"), join(root, "dangling"));
  const paths = [
    root,
    join(root, "real"),
    join(root, "real", "deep"),
    join(root, "real", "file"),
    join(root, "real", "file", "under-a-file"),
    join(root, "real", "missing"),
    join(root, "real", "missing", "deeper"),
    join(root, "to-real"),
    join(root, "to-real", "deep"),
    join(root, "to-real", "missing"),
    join(root, "relative-link"),
    join(root, "relative-link", "x"),
    join(root, "dangling"),
    join(root, "dangling", "x"),
    join(root, "REAL", "deep"),
    "/",
    "/private",
  ];
  const direct = (path: string): string | null => {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  };
  const memo = memoDiskReads();
  // Twice each, so the second answer is the memo's.
  for (const round of [1, 2]) {
    for (const path of paths) {
      assert.equal(memo.realpath(path), direct(path), `realpath ${path} (round ${String(round)})`);
      const link = memo.link(path);
      let want: string | null | undefined;
      try {
        want = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
      } catch {
        want = undefined;
      }
      assert.equal(link, want, `lstat ${path}`);
      // The git-directory pass's reads of the same path, kept with their
      // error code (build-5, the unclosed-`[` cost line): one lstat answers
      // both readers.
      assert.deepEqual(memo.entry(path), readPathEntry(path), `entry ${path} (round ${String(round)})`);
    }
  }
  assert.deepEqual(memo.entry(join(root, "real", "missing")), { error: "ENOENT" });
  assert.deepEqual(memo.entry(join(root, "real", "file", "under-a-file")), { error: "ENOTDIR" });
  assert.deepEqual(memo.entry(join(root, "real", "file")), { link: null });
  assert.deepEqual(memo.entry(join(root, "relative-link")), { link: "real/deep" });
  assert.deepEqual(memo.entry(join(root, "dangling")), { link: join(root, "nowhere") });
  const listed = memo.list(root);
  assert.ok(Array.isArray(listed));
  assert.deepEqual((listed as Array<{ name: string }>).map((entry) => entry.name).sort(), readdirSync(root).sort());
  assert.equal(memo.list(join(root, "real", "missing")), "ENOENT");
  assert.equal(memo.list(join(root, "real", "file")), "ENOTDIR");
});

test("each name reading reads a segment by its own row: a row only one reading gives still sends the segment's words to their judge", () => {
  // `.claude-x/settings.json` is policy.core in the folded reading only, so the
  // folded reading reads this segment by rule A (its words against the list)
  // and the as-spelled one by the tool's row (each word a tree written): a
  // tree at a checkout is guarded by the second. A row kept from the first
  // reading would lose it.
  mkdirSync(join(ws, "row-checkout", ".git"), { recursive: true });
  for (const command of ["npx prettier --write row-checkout", "npx prettier --write row-checkout .claude-x/settings.json"]) {
    const seen = see(command);
    assert.ok(seen.classes.includes(GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("the call's memo of where a spelling lands is per spelling: two folders' `k` are two landings for the snapshot rule", () => {
  mkdirSync(join(ws, "snap-a.d"), { recursive: true });
  mkdirSync(join(ws, "snap-plain"), { recursive: true });
  mkdirSync(join(ws, "snap-sub"), { recursive: true });
  assert.ok(!see("mv snap-a.d snap-plain/k; echo y > snap-sub/k").classes.includes(GUARDED), "a write beside what the move changed");
  assert.ok(see("mv snap-a.d snap-plain/k; echo y > snap-plain/k/z").classes.includes(GUARDED), "a write through what the move changed");
});

// ---------------------------------------------------------------------------
// Lead ruling L62656: a plain chmod changes metadata only
// ---------------------------------------------------------------------------

/** The landing entries of a line: [class, rule] for each the write pass added. */
function landingEntries(seen: Seen): Array<[string, string]> {
  return seen.segments.filter(([, rule]) => ["write-guarded", "write-unreadable"].includes(rule));
}

test("lead ruling L62656: a plain chmod's unread operand keeps main's class in two shapes only; every other word, a readable guarded one, a recursive one and every other program stay strict", () => {
  mkdirSync(join(ws, ".git", "hooks"), { recursive: true });
  mkdirSync(join(ws, ".claude"), { recursive: true });
  mkdirSync(join(home, ".claude", "hooks"), { recursive: true });
  // Main's test (cli-glob-listing, L62435): each is allowed on main, and the
  // pass adds nothing to it. Shape (a), one plain parameter; shape (b), a
  // literal prefix judged as a tree and one plain parameter. A folder that is
  // no checkout (a tree at a checkout is guarded, so `./$NAME` there is not
  // relaxed).
  const plain = join(base, "l62656-plain");
  mkdirSync(join(plain, "scripts"), { recursive: true });
  for (const command of ['chmod +x "$f"', "chmod +x ./$NAME", "chmod u+x $1", "chmod 755 $DIR", "chmod +x $SCRIPT", "chmod +x scripts/$NAME", "chmod +x ${SCRIPT}", "chmod -v 755 $X", "chmod --verbose 755 $X", "chmod +x -- $X", "chmod +x a $X"]) {
    const seen = see(command, WRITE_SCOPE_OFF, plain);
    assert.equal(seen.ok, true, command);
    assert.deepEqual(landingEntries(seen), [], `${command}: ${seen.notes}`);
  }
  assert.deepEqual(see("chmod +x $SCRIPT").segments, [[WORKSPACE, "workspace-write"]]);
  // In a checkout, `./$NAME` is a tree at the checkout: strict.
  assert.ok(landingEntries(see("chmod +x ./$NAME")).some(([cls]) => cls === GUARDED));
  // Every other unread word keeps decision B: a parameter inside or before a
  // segment, a prefix at, under or above a guarded entry or a pair's first
  // half, a brace, a glob, a substitution, =name, ~user, two parameters, a
  // name the line sets (twice here) or may set, an unfollowed cd.
  for (const command of [
    "chmod +x .git/$H/pre-push",
    "chmod +x .git/$H",
    "chmod +x .claude/$H",
    "chmod 600 ~/.ssh/$K",
    "chmod +x $D/hooks/pre-push",
    "chmod 600 ~/.ss$X/k",
    "chmod +x {a,b}/$X",
    "chmod +x scripts/*$X",
    "chmod +x scripts/x$X",
    "chmod +x ~/$X",
    "chmod +x .git/hooks/$H",
    "chmod +x ~/.claude/hooks/$H",
    'chmod +x "$DIR/$F"',
    "chmod +x $(pick)",
    "chmod +x =tool",
    "chmod 600 ~root/x",
    "X=a; X=b; chmod +x $X",
    "set -- a; chmod +x $1",
    "eval X=a; chmod +x $X",
    "f() { chmod +x $1; }; f ~/.ssh/k",
    "for f in a b; do chmod +x $f; done",
    'cd "$D" && chmod +x x.sh',
    'cd "$D" && chmod +x scripts/$X',
    // The fourth review: names set with no assignment, and any line that is
    // more than one plain chmod segment.
    "read X; chmod +x $X",
    "cd ~/.ssh && chmod 600 $OLDPWD",
    "for X in ~/.ssh/*; do chmod 600 $X; done",
    "[[ a =~ (.*) ]] && chmod +x ${BASH_REMATCH[1]}",
    "chmod +x $_",
    "chmod +x $REPLY",
    "chmod +x $OPTARG",
    "chmod +x $PATH",
    "chmod +x $BASH_SOURCE",
    "true; chmod +x $X",
    "chmod +x $X; true",
    "true && chmod +x $X",
    "(chmod +x $X)",
    "X=a chmod +x $X",
    "chmod +x $X 2>/dev/null",
    "bash -lc 'chmod +x $X'",
    "echo | chmod +x $X",
  ]) {
    const seen = see(command);
    if (!seen.ok) continue; // refused outright is stricter still
    assert.ok(landingEntries(seen).some(([cls]) => cls === GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A readable operand on the list is guarded, beside a relaxed one too, and
  // so is the segment's own redirect.
  for (const command of ["chmod 600 ~/.ssh/config", "chmod +x ~/.claude/hooks/x.sh", "chmod +x .git/hooks/pre-push", "chmod +x $S ~/.ssh/config", "chmod +x $S > ~/.zshrc"]) {
    const seen = see(command);
    assert.deepEqual(landingEntries(seen), [[GUARDED, "write-guarded"]], `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A redirect onto an unread word writes its content: unreadable, as before.
  assert.deepEqual(landingEntries(see("chmod +x $X > $X")), [[GUARDED, "write-unreadable"]]);
  // A chmod that is or may become recursive stays strict (L62511 S-D): any
  // spelling of -R, an unknown long option (`--rec`, an abbreviation GNU's
  // getopt takes), and any word before the mode the text cannot read, a
  // variable the line sets to -R included.
  for (const command of [
    "chmod -R +x $X",
    "chmod -Rv 755 $X",
    "chmod -fR 755 $X",
    "chmod --recursive 755 $X",
    "chmod --rec 755 $X",
    "chmod 755 $X -R",
    'chmod -R 755 "$OUT"',
    "chmod {-R,-v} 755 $D",
    "chmod $R 755 $D",
    "R=-R; chmod $R 755 $D",
    "chmod $OPTS +x $X",
    "chmod -$F 755 $X",
    'chmod "$@"',
    "chmod $MODE $X",
    "chmod 755 $X -$F",
  ]) {
    const seen = see(command);
    if (!seen.ok) continue;
    assert.ok(landingEntries(seen).some(([cls]) => cls === GUARDED), `${command}: ${JSON.stringify(seen.segments)}`);
  }
  // A pattern operand is read through the pattern rule, match by match.
  assert.deepEqual(landingEntries(see("chmod +x scripts/*")), []);
  assert.deepEqual(landingEntries(see("chmod 600 ~/.ss?/*")), [[GUARDED, "write-guarded"]]);
  // Every other program keeps decision B: touch makes a file, a redirect
  // writes one, sed -i rewrites one.
  for (const command of ["touch $X", "echo x > $X", "sed -i s/a/b/ $X", "truncate -s 0 $X", "tee $X", "touch scripts/$X"]) {
    const seen = see(command);
    assert.deepEqual(landingEntries(seen), [[GUARDED, "write-unreadable"]], `${command}: ${JSON.stringify(seen.segments)}`);
  }
});

test("lead ruling L62656, the fifth and sixth reviews: a name set in the hook's own environment is read; location and convention names are never relaxed", () => {
  const plain = join(base, "l62656-env");
  mkdirSync(join(plain, "scripts"), { recursive: true });
  writeFileSync(join(plain, "scripts", "run.sh"), "");
  mkdirSync(join(home, ".gnupg"), { recursive: true });
  mkdirSync(join(home, ".config", "git"), { recursive: true });
  // Set, run, put back: no value is printed (each message names the line only).
  const withEnv = <T,>(values: Record<string, string | undefined>, body: () => T): T => {
    const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      return body();
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };
  const strict = (command: string): boolean => landingEntries(see(command, WRITE_SCOPE_OFF, plain)).some(([cls]) => cls === GUARDED);
  withEnv({ SCRIPT: undefined, GNUPGHOME: join(home, ".gnupg"), XDG_CONFIG_HOME: join(home, ".config"), CLAUDE_CONFIG_DIR: undefined, L62656_KEYS: join(home, ".ssh"), L62656_RUN: join(plain, "scripts", "run.sh"), L62656_SPLIT: `-R ${plain}`, L62656_TWO: `${plain}/a ${plain}/b`, L62656_GLOB: "scripts/*", L62656_NAME: "run.sh", L62656_EMPTY: "" }, () => {
    assert.equal(strict("chmod +x $SCRIPT"), false, "an unset parameter keeps main's class");
    assert.equal(strict("chmod 700 $GNUPGHOME"), true, "chmod 700 $GNUPGHOME");
    assert.equal(strict("chmod 600 $XDG_CONFIG_HOME/git/config"), true, "two parts after the parameter: not shape (b)");
    assert.equal(strict("chmod 600 $XDG_CONFIG_HOME"), true, "an XDG_ name");
    assert.equal(strict("chmod 600 $GIT_DIR"), true, "a GIT_ name");
    assert.equal(strict("chmod 600 $ZDOTDIR"), true, "ZDOTDIR");
    assert.equal(strict("chmod 600 $CLAUDE_CONFIG_DIR"), true, "CLAUDE_CONFIG_DIR, unset here");
    assert.equal(strict("chmod 600 $CLAUDE_PROJECT_DIR"), true, "CLAUDE_PROJECT_DIR");
    assert.equal(strict("chmod 700 $L62656_KEYS"), true, "a value that lands on the list");
    assert.equal(strict("chmod 755 $L62656_SPLIT"), true, "a value that splits into an option");
    assert.equal(strict("chmod 755 $L62656_TWO"), true, "a value that splits into two words");
    assert.equal(strict("chmod 755 $L62656_GLOB"), true, "a value the shell would glob");
    assert.equal(strict("chmod +x $L62656_RUN"), false, "a value that lands off the list");
    assert.equal(strict("chmod +x scripts/$L62656_NAME"), false, "shape (b) with a value off the list");
    assert.equal(strict("chmod +x $L62656_EMPTY"), false, "an empty value");
  });
});

test("lead ruling L62656: the argv and operand shapes, read from the text", () => {
  for (const args of [["+x", "$X"], ["-v", "755", "$X"], ["u+x", "scripts/$N", "--", "$Y"], ["--changes", "+x", "a"]]) assert.equal(chmodPlainArgv(args), true, args.join(" "));
  for (const args of [["-R", "+x", "$X"], ["$R", "755", "$D"], ["-$F", "x"], ["{-R,-v}", "755", "$D"], ["--rec", "755", "$D"], ["755", "$D", "-R"], ["$M", "a"], ["--", "755", "a"]]) assert.equal(chmodPlainArgv(args), false, args.join(" "));
  assert.deepEqual(chmodRelaxedShape("$X"), { name: "X", prefix: null });
  assert.deepEqual(chmodRelaxedShape("${X}"), { name: "X", prefix: null });
  assert.deepEqual(chmodRelaxedShape("$1"), { name: "1", prefix: null });
  assert.deepEqual(chmodRelaxedShape("./$N"), { name: "N", prefix: "." });
  assert.deepEqual(chmodRelaxedShape("a/b/$N"), { name: "N", prefix: "a/b" });
  for (const word of ["$X/y", "x$X", "$X$Y", "$D/$F", "~/$X", "{a,b}/$X", "a*/$X", "/$X", "a/$X/", "$@", "${X:-a}", "=x", "$(x)"]) assert.equal(chmodRelaxedShape(word), null, word);
});

test("lead ruling L62656: only a one-segment chmod is relaxed, so a later segment's tree is never read past an unread chmod word", () => {
  mkdirSync(join(ws, "tree-src"), { recursive: true });
  // Two segments: the chmod is not relaxed (the fourth review), so its unread
  // word is guarded and no later landing is read from the disk, as before.
  assert.deepEqual(landingEntries(see("chmod +x $S && cp -r tree-src tree-out")), [[GUARDED, "write-unreadable"], [GUARDED, "write-unreadable"]]);
  assert.deepEqual(landingEntries(see("chmod -R +x $S && cp -r tree-src tree-out")), [[GUARDED, "write-unreadable"], [GUARDED, "write-unreadable"]]);
  assert.deepEqual(landingEntries(see("touch $S && cp -r tree-src tree-out")), [[GUARDED, "write-unreadable"], [GUARDED, "write-unreadable"]]);
});

test("lead ruling L62656, through the real hook under the agent-village classes: main's six chmod lines allow; a guarded literal and a recursive unread word deny", () => {
  const lab = join(base, "l62656-av");
  const dir = join(lab, "proj");
  const labHome = join(lab, "home");
  // As main's lab: no checkout (a tree at a checkout is guarded, so `./$NAME`
  // is relaxed only outside one), a .claude folder with settings.
  for (const sub of ["src", "scripts", ".claude", "../home/.ssh", "../home/.claude/hooks"]) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.json"), "made-up\n");
  writeFileSync(join(dir, "scripts", "run.sh"), "made-up\n");
  writeFileSync(
    join(dir, "APPROVAL.md"),
    ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: autonomous", "  approval_ttl: 72h", "  on_expiry: reject", "classes:", "  policy.core:", "    autonomy: human-only", "  log.mutate:", "    autonomy: human-only", "  account.credential:", "    autonomy: human-only", "```", ""].join("\n"),
  );
  const env = { HOME: labHome };
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir, "", env);
  assert.equal(attested.code, 0, attested.stderr);
  let n = 0;
  const decide = (command: string): { permission: string; reason: string } => {
    n += 1;
    const input = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "l62656", tool_use_id: `l62656-${String(n)}`, cwd: dir, transcript_path: "/dev/null", tool_name: "Bash", tool_input: { command } });
    return verdict(runCli(["hook", "claude-code", "--as", "agent:cc", "--timeout", "1s", "--interval", "100ms"], dir, input, env));
  };
  for (const command of ['chmod +x "$f"', "chmod +x ./$NAME", "chmod u+x $1", "chmod 755 $DIR", "chmod +x $SCRIPT", "chmod +x scripts/$NAME", "chmod +x scripts/*"]) {
    const decision = decide(command);
    assert.equal(decision.permission, "allow", `${command}: ${decision.reason}`);
  }
  for (const command of ["chmod 600 ~/.ssh/config", "chmod +x ~/.claude/hooks/x.sh", "chmod +x .git/hooks/pre-push", "chmod +x .git/hooks/$H"]) {
    const decision = decide(command);
    assert.equal(decision.permission, "deny", `${command}: ${decision.reason}`);
    assert.match(decision.reason, /files\.write\.guarded/u, command);
  }
  for (const command of ["chmod -R +x $X", 'chmod -R 755 "$OUT"', "R=-R; chmod $R 755 $D", "chmod +x $(pick)", "X=a; X=b; chmod +x $X", "chmod +x .claude/$H", "chmod 600 ~/.ssh/$K"]) {
    assert.equal(decide(command).permission, "deny", command);
  }
});
