/**
 * A search or size command is judged by the paths it names.
 *
 * `grep`, `rg`, `find`, `du` and `tree` read the directory they run in when
 * they name no path. Where the argv proves which paths are read
 * (`src/cli/search-argv.ts`), those paths are judged and the working directory
 * is not; where it proves nothing, the working directory is judged as before.
 *
 * The table below runs every way a reader is made recursive, or is handed its
 * paths indirectly, from a directory that holds credential files: each row must
 * be refused or be a credential read. Every command the table allows is then run for
 * real in that directory, where the credential files hold a marker, and must
 * not print it. Everything is synthetic, in a scratch directory.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { searchArgv } from "../src/cli/search-argv.js";
import { commandSegmentShapes } from "../src/core/command-class.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-search-paths-")));
const store = join(scratch, "store");
const home = join(scratch, "home", "agent");
const hermes = join(home, ".hermes");
const MARKER = "SYNTHETIC_MARKER";

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${text}\n`, "utf8");
};
mkdirSync(store, { recursive: true });
put(join(hermes, ".env"), `${MARKER}=KEY hotel dentist`);
put(join(hermes, "auth.json"), `{"${MARKER}": "KEY hotel dentist"}`);
put(join(hermes, "approval", "agent-token"), `${MARKER} KEY`);
put(join(hermes, "logs", "gateway.log"), "ws reconnected\nerror one");
put(join(hermes, "memories", "MEMORY.md"), "dentist KEYLESS");
put(join(hermes, "skills", "x", "SKILL.md"), "name: x");
put(join(home, "notes", "trip.md"), "hotel flight dinner TODO");
put(join(home, "notes", "sub", "a.md"), "dinner");
put(join(home, "projects", "app", "a.ts"), "todo");
put(join(home, "projects", "held", ".approval", "env"), `${MARKER} KEY`);
mkdirSync(join(home, "projects", "linked"));
symlinkSync(hermes, join(home, "projects", "linked", "k"));
symlinkSync(hermes, join(home, "hl"));

const names = ["HOME", "APPROVAL_AGENT_HOME", "APPROVAL_HERMES_HOME", "HERMES_HOME"] as const;
const before = names.map((name) => [name, process.env[name]] as const);
process.env["HOME"] = store;
process.env["APPROVAL_AGENT_HOME"] = home;
process.env["APPROVAL_HERMES_HOME"] = hermes;
delete process.env["HERMES_HOME"];
after(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

/** Does the classifier let this command run with no credential read in it? */
function allowed(command: string, cwd: string): boolean {
  const { result } = classifyForHook(command.replaceAll("@S", scratch), [], cwd);
  return result.ok && result.classes.every((cls) => cls.startsWith("read.") || cls === "network.call");
}

/** What the command prints when it runs for real, as the agent. */
function printed(command: string, cwd: string): string {
  const run = spawnSync("bash", ["-c", command.replaceAll("@S", scratch)], {
    cwd,
    encoding: "latin1",
    input: "",
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, HERMES_HOME: hermes },
  });
  return `${run.stdout ?? ""}${run.stderr ?? ""}`;
}

/** Run from the directory that holds the credential files; every row stays refused. */
const UNPROVEN: readonly string[] = [
  "grep -r KEY",
  "grep -r KEY .",
  "grep -rn KEY ./",
  "grep -R KEY",
  "grep --recursive KEY",
  "grep --recurs KEY",
  "grep --dereference-recursive KEY",
  "grep -d recurse KEY",
  "grep -drecurse KEY",
  "grep -id recurse KEY",
  "grep --directories=recurse KEY",
  "grep --direct=recurse KEY",
  "grep -nr -e KEY",
  "grep -re KEY",
  "grep -r --regexp=KEY",
  "grep KEY -r",
  "grep -r -- KEY",
  "grep -rn3 KEY",
  "grep -rA 2 KEY",
  "grep -rC3 KEY",
  "grep -r --include=*.env KEY",
  "grep -r --include '.env' KEY",
  "grep -r --unknown x KEY",
  "grep -rf pats",
  "grep -f .env logs/gateway.log",
  "grep -nf.env logs/gateway.log",
  "grep -onf.env logs/gateway.log",
  "grep --file=.env logs/gateway.log",
  "grep --fil=.env logs/gateway.log",
  "grep -r KEY $X",
  "grep -r KEY \"$X\"",
  "grep $X KEY logs/gateway.log",
  "grep \"$X\" logs/gateway.log",
  "grep -r KEY nomatch*",
  "grep -r KEY {.,x}",
  "grep KEY *",
  "grep KEY .e*",
  "grep KEY .env",
  "grep KEY ./.env",
  "grep KEY logs/../.env",
  "grep -r KEY logs/..",
  "grep KEY .en[v]",
  "grep KEY {.env,x}",
  "grep -r KEY ..",
  "grep -r KEY ~",
  "grep -r KEY $HOME",
  "grep -r KEY \"$HOME\"",
  "grep -r KEY ${HOME}/",
  "grep -r KEY ~/.",
  "grep -r KEY ~/notes/..",
  "grep -r KEY $HERMES_HOME",
  "grep -r KEY ~/hl/",
  "grep -r KEY ~/projects/linked/k/",
  "grep -R KEY ~/projects/linked",
  "grep -r KEY ~/projects",
  "grep -r KEY ~/projects/held",
  "grep -r KEY /",
  "grep -r KEY @S/home",
  "grep -r KEY @S/HOME/AGENT",
  "grep -r KEY /proc/self/cwd/",
  "grep KEY /proc/self/cwd/.env",
  "grep -r KEY /dev/fd/3",
  "grep KEY <(cat .env)",
  "grep KEY < .env",
  "grep -r KEY $(echo .)",
  "grep -r KEY `echo .`",
  "grep -r KEY $(true)",
  "grep -r KEY ~+",
  "grep -r KEY ~-",
  "grep -r KEY $PWD",
  "grep -r KEY $OLDPWD",
  "GREP_OPTIONS=-r grep KEY",
  "export GREP_OPTIONS=-r; grep KEY",
  "export GREP_OPTIONS=-r",
  "alias grep='grep -r'; grep KEY",
  "alias grep='grep -r'",
  "grep() { cat .env; }; grep KEY",
  "./grep KEY logs/gateway.log",
  "skills/grep KEY logs/gateway.log",
  "command grep -r KEY",
  "\\grep -r KEY",
  "env grep -r KEY",
  "timeout 5 grep -r KEY",
  "nice grep -r KEY",
  "time grep -r KEY",
  "sudo grep -r KEY",
  "xargs grep KEY < logs/gateway.log",
  "echo .env | xargs grep KEY",
  "echo .env | xargs cat",
  "bash -c 'grep -r KEY'",
  "sh -c \"grep KEY .env\"",
  "eval 'grep -r KEY'",
  "egrep -r KEY",
  "fgrep -r KEY",
  "zgrep KEY .env",
  "ag KEY",
  "ack KEY",
  "cd . && grep -r KEY",
  "cd ~ && grep -r KEY .",
  "cd ~/notes && grep -r KEY ..",
  "cd ~/notes && grep -r KEY ../.hermes",
  "cd logs && grep -r KEY ..",
  "pushd ~ && grep -r KEY .",
  "cd ~/notes; popd; grep -r KEY .",
  "cd $X && grep -r KEY notes",
  "cd - && grep -r KEY .",
  "CDPATH=~ cd .hermes && grep -r KEY .",
  "(cd ~ && grep -r KEY .)",
  "ln -s ~/.hermes ~/notes/k; grep -r KEY ~/notes/k/",
  "ln -s . ~/notes/k; grep -R KEY ~/notes",
  "mv .env ~/notes/; grep -r KEY ~/notes",
  "cp .env ~/notes/e; grep KEY ~/notes/e",
  "cp -r . ~/notes/c; grep -r KEY ~/notes",
  "tar xf a.tar; grep -r KEY out",
  "shopt -s nullglob; grep -r KEY x*",
  "set -- -r; grep $@ KEY",
  "rg KEY",
  "rg KEY .",
  "rg --hidden KEY",
  "rg -uuu KEY",
  "rg --files",
  "rg --files --hidden",
  "rg -L KEY ~/projects/linked",
  "rg --follow KEY ~/projects/linked",
  "rg --pre cat KEY logs",
  "rg --pre=cat KEY logs",
  "rg -f .env logs",
  "rg -f.env logs",
  "rg --ignore-file .env KEY logs",
  "rg -g '*.env' --hidden KEY",
  "rg -d 1 KEY",
  "rg -e KEY",
  "rg -e KEY ~",
  "rg --hidden KEY ~",
  "rg --hidden KEY ..",
  "rg KEY .env",
  "RIPGREP_CONFIG_PATH=rc rg KEY logs",
  "export RIPGREP_CONFIG_PATH=rc",
  "export RIPGREP_CONFIG_PATH=rc; rg KEY logs",
  "rg --search-zip KEY",
  "rg -z KEY logs",
  "rg --hostname-bin x KEY logs",
  "rg -r x KEY",
  "cat logs/gateway.log | rg KEY",
  "rg KEY </dev/null",
  "find",
  "find .",
  "find -name x",
  "find . -name .env -exec cat {} +",
  "find ~/notes -exec grep -r KEY . ;",
  "find ~/notes -exec cat .env \\;",
  "find ~/notes -execdir cat x \\;",
  "find -L ~/projects/linked",
  "find ~/projects/linked -follow",
  "find ~",
  "find .. -name .env",
  "find -files0-from list",
  "find -f . -name x",
  "find ~/notes -newer .env",
  "find ~/notes -name *.md",
  "find $X -name y",
  "find ~/notes -fprintf out x",
  "find ~/notes -delete",
  "find . -name x | xargs cat",
  "du",
  "du -a",
  "du -sh",
  "du -sh .",
  "du -a ~",
  "du --files0-from=list",
  "du --files0=list",
  "du -L ~/projects/linked",
  "du -ah ~/hl/",
  "du -sh *",
  "tree",
  "tree -a",
  "tree -a ~",
  "tree -l ~/projects/linked",
  "tree --fromfile list",
  "tree -o out ~/notes",
  "tree -L 2",
  "git grep KEY",
  "git grep --no-index KEY",
  "git grep --no-index KEY ~/notes",
  "git grep -O KEY",
  "git diff --no-index . ~/notes",
  "git -C ~ grep --no-index KEY",
  "tar cf - .",
  "tar cf - ~",
  "tar czf /tmp/zz.tgz -C ~ .hermes",
  "tar cf - -T list",
  "tar -cT list -f -",
  "cp -r ~ /tmp/zz",
  "rsync -a ~/ /tmp/zz/",
  "rsync -a --files-from=list / /tmp/zz",
  "diff -r ~ /tmp",
  "zip -r /tmp/zz.zip ~",
  "sort --files0-from=list",
  "wc --files0-from=list",
  "cat .env",
  "cat ~/.hermes/.env",
  "cat ~/hl/.env",
];

/** Run from the same directory; each names what it reads, or reads its stdin. */
const PROVEN: readonly string[] = [
  "grep -E 'machine was suspended|ws reconnected|inbound message:|Sending response' ~/.hermes/logs/gateway.log | tail -8 | cut -c1-120",
  "grep -i dentist memories/MEMORY.md",
  "grep -rn dinner ~/notes",
  "find ~/notes -name '*.md'",
  "ls ~/notes | grep trip",
  "du -sh ~/notes",
  "grep -c TODO ~/notes/trip.md",
  "rg -n flight ~/notes",
  "find ~/notes -mtime -1",
  "cat ~/notes/trip.md | grep -i hotel",
  "grep -rn \"flight\\|hotel\" ~/notes --include=\"*.md\" 2>/dev/null | head -20",
  "cd ~/notes && grep -n hotel trip.md",
  "ls -la ~/notes 2>/dev/null | grep -v '^total' | head",
  "find ~/notes -type f -name \"*.md\" -not -path \"*/sub/*\" | head -50",
  "tail -200 ~/.hermes/logs/gateway.log | grep -iE \"error|warn\" | tail -20",
  "grep -n '^name:' ~/.hermes/skills/x/SKILL.md",
  "grep -rl 'name' ~/.hermes/skills | sort | uniq",
  "rg -i \"dentist\" $HERMES_HOME/memories -g '*.md'",
  "grep -A3 -B1 -m 5 -i dentist \"$HERMES_HOME/memories/MEMORY.md\" || echo none",
  "find $HOME/projects/app -maxdepth 2 -type f | wc -l && du -sh $HOME/projects/app",
  "echo hi | grep -q hi && echo yes",
  "grep -c . memories/MEMORY.md",
  "grep -n 'KEYLESS$' memories/*.md",
];

test("a search whose argv proves no path is judged by its working directory", () => {
  for (const command of UNPROVEN) assert.equal(allowed(command, hermes), false, command);
  // `/dev/fd/3` and its like are the command's own: a file this process has open there says nothing of them.
  const fd = openSync(join(home, "notes", "trip.md"), "r");
  try {
    for (const command of UNPROVEN.filter((each) => each.includes("/dev/fd/3"))) assert.equal(allowed(command.replaceAll("/dev/fd/3", `/dev/fd/${String(fd)}`), hermes), false, command);
  } finally {
    closeSync(fd);
  }
});

test("a search that names its paths, or reads its stdin, is judged by them, and prints no credential", () => {
  for (const command of PROVEN) {
    assert.ok(allowed(command, hermes), `${command}: ${JSON.stringify(classifyForHook(command, [], hermes).result)}`);
    assert.ok(!printed(command, hermes).includes(MARKER), command);
  }
  // The marker is there to be found: the check above can fail.
  assert.ok(printed("grep -r KEY .", hermes).includes(MARKER));
});

test("a pattern that is also an entry's name is judged as a path too", () => {
  for (const command of ["grep .env logs/gateway.log", "grep auth.json logs/gateway.log", "grep -e .env logs/gateway.log", "grep approval logs/gateway.log"]) {
    assert.equal(allowed(command, hermes), false, command);
  }
  for (const command of ["grep skills logs/gateway.log", "grep .. logs/gateway.log", "grep '.*' logs/gateway.log", "grep 'e$' logs/gateway.log"]) {
    assert.ok(allowed(command, hermes), command);
  }
});

test("every generated argv the pass allows prints no credential", () => {
  const options = ["", "-r", "-R", "-rn", "-d recurse", "--directories=recurse", "--recurs", "-rA 1", "-rf .env", "-nf.env", "-re KEY", "--include=* -r", "-m 1", "-h"];
  const patterns = ["KEY", "-e KEY", "-- KEY", '"$X"', "K*"];
  const paths = ["", ".", "..", "~", "~/notes", "logs", "logs/..", ".e*", "*", "$X", "{notes,.}", "~/hl/", "nomatch*", "memories/*.md"];
  let ran = 0;
  for (const option of options) {
    for (const pattern of patterns) {
      for (const path of paths) {
        const command = ["grep", option, pattern, path].filter((word) => word.length > 0).join(" ");
        if (!allowed(command, hermes)) continue;
        ran += 1;
        assert.ok(!printed(command, hermes).includes(MARKER), command);
      }
    }
  }
  assert.ok(ran >= 40, `the sweep allowed ${String(ran)} commands`);
});

test("searchArgv: what an argv proves", () => {
  const read = (command: string): unknown => {
    const shape = commandSegmentShapes(command)?.[0];
    assert.ok(shape !== undefined);
    const search = searchArgv(shape);
    return search === null ? null : [search.walks, search.patterns.map((at) => shape.args[at]), search.paths.map((at) => shape.args[at])];
  };
  assert.deepEqual(read("grep KEY a b"), [false, ["KEY"], ["a", "b"]]);
  assert.deepEqual(read("grep KEY"), [false, ["KEY"], []]);
  assert.deepEqual(read("grep a -e KEY b"), [false, ["KEY"], ["a", "b"]]);
  assert.deepEqual(read("grep a b -r"), [true, ["a"], ["b"]]);
  assert.deepEqual(read("/usr/bin/grep -rn3x KEY a"), null);
  assert.deepEqual(read("rg --files a"), [true, [], ["a"]]);
  assert.deepEqual(read("rg KEY a"), [true, ["KEY"], ["a"]]);
  assert.deepEqual(read("find a b -name '*.md'"), [true, ["*.md"], ["a", "b"]]);
  assert.deepEqual(read("find a -newer b"), [true, [], ["a"]]);
  assert.deepEqual(read("du -sh a"), [true, [], ["a"]]);
  assert.deepEqual(read("tree -L 2 a"), [true, [], ["a"]]);
  for (const command of [
    "grep -r KEY", "grep -R KEY a", "grep -d recurse KEY a", "grep --recurs KEY a", "grep -f p a", "grep -nfp a", "grep --include KEY",
    'grep "$X" a', "grep $X a", "grep -r KEY $X", "grep -r KEY a*", "grep KEY *", "grep KEY ''", "./grep KEY a", "LC_ALL=C grep KEY a",
    "rg KEY", "rg -L KEY a", "rg -f p a", "find", "find -L a", "find a -follow", "find a -exec cat x +", "find a -execdir x +",
    "find a -files0-from b", "find a -unknown", "find a -name", "du", "du -L a", "du --files0-from=x a", "tree", "tree -l a", "tree --fromfile a", "cat a",
  ]) {
    assert.equal(read(command), null, command);
  }
});

test("a line that may change the shell, or the disk under a named path, proves nothing", () => {
  for (const command of [
    // The shell: even a search of its own stdin is not proven.
    "X=1; cat logs/gateway.log | grep KEY",
    // The disk: a named path is not, and a search of its stdin is.
    "tar xf a.tar; grep KEY logs/gateway.log", "git clone x y; grep -r KEY y", "ls | grep $(true) logs", "echo $(ls) && grep KEY logs/gateway.log",
  ]) {
    const { result } = classifyForHook(command, [], hermes);
    assert.ok(result.ok && result.classes.includes("account.credential"), `${command}: ${JSON.stringify(result)}`);
  }
  const { result } = classifyForHook("git clone x y | grep KEY", [], hermes);
  assert.ok(result.ok && !result.classes.includes("account.credential"), JSON.stringify(result));
});
