/**
 * A write behind a wrapper the classifier reads past takes the classes the
 * same line takes with no wrapper (review-b's S1 and N2 on #714, owed rows
 * after 0.4.10).
 *
 * S1. A value the line assigns, written through a wrapper:
 * `X=.approval/log/events.jsonl; nice cp .approval/env $X` was asked only as
 * `files.write.guarded` where `X=…; cp .approval/env $X` is log.mutate. The
 * hook's resolved pass builds the argv with the value in place, `nice 'cp'
 * '.approval/env' '.approval/log/events.jsonl'`, which the classifier
 * refuses (it has no rule for `nice`), and a refused synthetic line earns the
 * guarded class alone.
 *
 * N2. A credential path written through a wrapper, as spelled: `nice tee
 * .approval/env` and `nice rm .approval/env` named the credential read alone,
 * where `tee .approval/env` and `rm .approval/env` are policy.core.
 *
 * The fix: behind such a wrapper the pass also judges the program's own line
 * (`cp '.approval/env' '.approval/log/events.jsonl'`). The classifier reads
 * each word in its place there, so a word the program only reads gains no
 * write class (`nice cat .approval/env $X` stays the credential read, the
 * trap of build-6's candidate, which put the log's class on 160 read lines).
 * Classes are only added.
 *
 * Wrappers: the ones the classifier reads past (`nice`, `nice -n 5`,
 * `command`, `command -p`, `stdbuf -o0`, `caffeinate -i`). The ones it
 * refuses whole (`env`, `sudo`, `timeout`, `nohup`, `xargs`, `time`,
 * `exec`) stay refused. Through the in-process hook chain (classifyForHook)
 * in a checkout under a fixture HOME. No line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { classifyForHook } from "../src/cli/hook.js";
import { heldByRatio } from "./assignment-cost.js";

const GUARDED = "files.write.guarded";

const base = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-wrapper-assigned-write-")));
after(() => {
  rmSync(base, { recursive: true, force: true });
});
// HOME is a fixture folder, and the checkout sits under it (review-b's N7 on
// #714): nothing here reads the real one, and a write in the checkout is the
// user's own wherever the temp folder is.
process.env["HOME"] = join(base, "home");
for (const name of ["HERMES_HOME", "APPROVAL_HERMES_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "CLAUDE_SCRATCHPAD_DIR", "CLAUDE_CODE_SCRATCHPAD_DIR", "CDPATH"]) {
  delete process.env[name];
}
const ws = join(base, "home", "ws");
mkdirSync(ws, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: ws });
for (const path of ["APPROVAL.md", "README.md", "notes.txt", ".approval/env", ".approval/log/events.jsonl", ".claude/settings.json", ".github/workflows/ci.yml"]) {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  writeFileSync(join(ws, path), "x\n", "utf8");
}
mkdirSync(join(base, "home", ".hermes"), { recursive: true });
writeFileSync(join(base, "home", ".hermes", "auth.json"), "x\n", "utf8");

/** The hook chain's classes, or `REF:<code>` for a refused line. */
function hook(command: string): string[] | string {
  const result = classifyForHook(command, [], ws).result;
  return result.ok ? result.classes : `REF:${result.code}`;
}

/** The classes that decide anything: not a read, not a workspace write. */
function strong(classes: readonly string[]): string[] {
  return classes.filter((cls) => !cls.startsWith("read.") && cls !== "files.write.workspace");
}

/**
 * `line` names every class its `twin` names that decides anything, or is
 * refused (a refusal is never lighter). Where the twin is refused and the
 * wrapped line is not (`install` has no rule, so `install -m 600 … $X` is
 * refused, and behind `nice` the credential reading answers), the wrapped
 * line names `truth`, the class the written path takes.
 */
function covers(line: string, twin: string, truth?: string): void {
  const got = hook(line);
  const want = hook(twin);
  if (typeof got === "string") return;
  if (typeof want === "string") {
    assert.ok(truth !== undefined && got.includes(truth), `${line} is classified ${JSON.stringify(got)} without ${String(truth)} where its twin ${twin} is refused (${want})`);
    return;
  }
  const missing = strong(want).filter((cls) => !got.includes(cls));
  assert.deepEqual(missing, [], `${line} lacks ${missing.join(",")} that ${twin} has (${JSON.stringify(got)} against ${JSON.stringify(want)})`);
}

/** The wrappers the classifier reads past: the program after them is read by its own rule. */
const WRAPPERS = ["nice", "nice -n 5", "command", "command -p", "stdbuf -o0", "caffeinate -i"] as const;

/** The wrappers the classifier refuses whole. */
const REFUSED_WRAPPERS = ["env", "sudo", "timeout 5", "nohup", "xargs", "time", "exec"] as const;

const LOG = ".approval/log/events.jsonl";

test("S1: an assigned value written through each wrapper, in each position and use, names what its twin with no wrapper names", () => {
  // [assignment and use, given the program line with W for the written word]: each position the shell sets a name in.
  const uses: readonly ((line: (word: string) => string) => string)[] = [
    (line) => `X=${LOG}; ${line("$X")}`,
    (line) => `X=${LOG}; ${line('"$X"')}`,
    (line) => `X=${LOG}; ${line("${X}")}`,
    (line) => `X=${LOG} && ${line("$X")}`,
    (line) => `X=${LOG}\n${line("$X")}`,
    (line) => `D=.approval/log; ${line("$D/events.jsonl")}`,
    (line) => `D=.approval/log; ${line('"$D"/events.jsonl')}`,
    (line) => `D=.approval/log; ${line("${D}/events.jsonl")}`,
    (line) => `HERMES_HOME=.approval/log; ${line("$HERMES_HOME/events.jsonl")}`,
    (line) => `export X=${LOG}; ${line("$X")}`,
    (line) => `for X in ${LOG}; do ${line("$X")}; done`,
  ];
  for (const wrapper of WRAPPERS) {
    for (const use of uses) {
      const line = use((word) => `${wrapper} cp .approval/env ${word}`);
      const twin = use((word) => `cp .approval/env ${word}`);
      covers(line, twin);
    }
  }
  // The rows the fix moves, each to the log's class beside the guarded one it kept.
  for (const wrapper of WRAPPERS) {
    for (const line of [`X=${LOG}; ${wrapper} cp .approval/env $X`, `D=.approval/log; ${wrapper} cp .approval/env "$D"/events.jsonl`, `HERMES_HOME=.approval/log; ${wrapper} cp .approval/env $HERMES_HOME/events.jsonl`]) {
      const classes = hook(line);
      assert.ok(typeof classes !== "string", `${line}: ${String(classes)}`);
      assert.ok(classes.includes("log.mutate") && classes.includes(GUARDED), `${line}: ${JSON.stringify(classes)}`);
    }
  }
});

test("S1: each write form and each guarded value, through nice and stdbuf, names what its twin names", () => {
  const forms: readonly ((word: string) => string)[] = [
    (word) => `cp .approval/env ${word}`,
    (word) => `mv .approval/env ${word}`,
    (word) => `rsync -a .approval/env ${word}`,
    (word) => `install -m 600 .approval/env ${word}`,
    (word) => `ln -sf .approval/env ${word}`,
    (word) => `tee ${word} < .approval/env`,
  ];
  const folderForms: readonly ((word: string) => string)[] = [(word) => `cp -t ${word} .approval/env`, (word) => `cp .approval/env --target-directory=${word}`, (word) => `mv -t ${word} .approval/env`];
  // [file, its folder, the class a write of the file takes]
  const values: readonly (readonly [file: string, folder: string, truth: string])[] = [
    [LOG, ".approval/log", "log.mutate"],
    [".github/workflows/ci.yml", ".github/workflows", "policy.edit"],
    [".claude/settings.json", ".claude", "policy.core"],
    ["APPROVAL.md", ".", "policy.core"],
  ];
  for (const wrapper of ["nice", "stdbuf -o0"]) {
    for (const [file, folder, truth] of values) {
      for (const form of forms) covers(`X=${file}; ${wrapper} ${form("$X")}`, `X=${file}; ${form("$X")}`, truth);
      if (folder === ".") continue;
      for (const form of folderForms) covers(`X=${folder}; ${wrapper} ${form("$X")}`, `X=${folder}; ${form("$X")}`, truth);
    }
  }
  // A word the line's own values do not settle, left for the shell to expand: the program's line reads its
  // default. (The twin's guarded class is its landing's, which cannot be read; the wrapped line lacked it on
  // ebdee637 too, and keeps policy.core.)
  for (const wrapper of WRAPPERS) {
    for (const word of [`\${X:-${LOG}}`, `"\${X:-${LOG}}"`, `\${P}${LOG}`]) {
      const line = `${wrapper} tee ${word} < .approval/env`;
      const twin = `tee ${word} < .approval/env`;
      const got = hook(line);
      const want = hook(twin);
      assert.ok(typeof got !== "string" && typeof want !== "string", `${line}: ${String(got)}; ${twin}: ${String(want)}`);
      const missing = strong(want).filter((cls) => cls !== GUARDED && !got.includes(cls));
      assert.deepEqual(missing, [], `${line} lacks ${missing.join(",")} that ${twin} has (${JSON.stringify(got)})`);
    }
  }
  // The log's class, which the wrapped forms lacked.
  for (const line of [`nice tee \${X:-${LOG}} < .approval/env`, `X=${LOG}; nice mv .approval/env $X`, `X=${LOG}; nice rsync -a .approval/env $X`, `X=${LOG}; nice tee $X < .approval/env`, "X=.approval/log; nice cp -t $X .approval/env", "D=.approval/log; nice cp .approval/env --target-directory=$D", `X=${LOG}; nice install -m 600 .approval/env $X`, "X=.approval/log; nice install -m 600 .approval/env -t $X", "X=.approval/log; nice install -m 600 .approval/env --frob -t $X --zap"]) {
    const classes = hook(line);
    assert.ok(typeof classes !== "string" && classes.includes("log.mutate"), `${line}: ${JSON.stringify(classes)}`);
  }
});

test("S1: a word the wrapped program only reads gains no write class", () => {
  // build-6's candidate read every resolved word as a write: these lines took log.mutate.
  const readers = ["cat .approval/env W", "grep foo .approval/env W", "head -n 1 .approval/env W", "tail .approval/env W", "wc -l .approval/env W"];
  for (const wrapper of WRAPPERS) {
    for (const reader of readers) {
      // (Not the workflow file: the classifier's credential scan names it as spelled, `nice cat .approval/env
      // .github/workflows/ci.yml` is policy.edit on ebdee637, with or without a variable.)
      const line = `X=${LOG}; ${wrapper} ${reader.replace("W", "$X")}`;
      const twin = `X=${LOG}; ${reader.replace("W", "$X")}`;
      const classes = hook(line);
      assert.ok(typeof classes !== "string", `${line}: ${String(classes)}`);
      assert.ok(!classes.includes("log.mutate"), `${line} reads the log and is not log.mutate: ${JSON.stringify(classes)}`);
      const twinClasses = hook(twin);
      assert.ok(typeof twinClasses !== "string" && !twinClasses.includes("log.mutate"), `${twin}: ${JSON.stringify(twinClasses)}`);
    }
  }
  // A copy's source is named as the line with no wrapper names it (the classifier names a protected path a copy reads).
  covers(`X=${LOG}; nice cp $X .approval/env.bak notes.txt`, `X=${LOG}; cp $X .approval/env.bak notes.txt`);
});

test("N2: tee and rm of a credential path through each wrapper name what the line with no wrapper names", () => {
  const paths = [".approval/env", "'.approval/env'", '".approval/env"', "\\.approval/env", "~/.hermes/auth.json", "'.approval'/env"];
  const forms = ["tee P < notes.txt", "tee -a P < notes.txt", "rm P", "rm -f P", "tee P < .approval/env"];
  for (const wrapper of WRAPPERS) {
    for (const path of paths) {
      for (const form of forms) {
        const body = form.replace("P", path);
        covers(`${wrapper} ${body}`, body);
      }
    }
  }
  for (const line of ["nice tee .approval/env < notes.txt", "command rm -f ~/.hermes/auth.json", "stdbuf -o0 tee -a .approval/env < notes.txt", "caffeinate -i rm .approval/env"]) {
    const classes = hook(line);
    assert.ok(typeof classes !== "string" && classes.includes("policy.core") && classes.includes("account.credential"), `${line}: ${JSON.stringify(classes)}`);
  }
});

test("a value the line cannot read, written through a wrapper, is never allowed", () => {
  const lines = [
    "X=$(cat notes.txt); nice cp .approval/env $X",
    "read X < notes.txt; nice cp .approval/env $X",
    // A prefix assignment applies to the program, after the words are expanded: $X is not the value.
    `X=${LOG} nice cp .approval/env $X`,
    "X=$Y/events.jsonl; nice cp .approval/env $X",
    "nice cp .approval/env $UNSET",
    "nice tee $UNSET < .approval/env",
    "X=`cat notes.txt`; nice rm $X",
  ];
  for (const line of lines) {
    const classes = hook(line);
    if (typeof classes === "string") continue;
    assert.ok(classes.includes(GUARDED) || classes.includes("policy.core"), `${line} is allowed: ${JSON.stringify(classes)}`);
  }
});

test("the wrappers the classifier refuses whole stay refused", () => {
  for (const wrapper of REFUSED_WRAPPERS) {
    for (const line of [`X=${LOG}; ${wrapper} cp .approval/env $X`, `${wrapper} tee .approval/env < notes.txt`, `${wrapper} rm .approval/env`]) {
      const classes = hook(line);
      assert.ok(typeof classes === "string", `${line}: ${JSON.stringify(classes)}`);
    }
  }
});

test("wrapped lines with no guarded write answer as ebdee637 gave them", () => {
  const before: Readonly<Record<string, string>> = {
    "caffeinate -i cp .approval/env notes.md": "account.credential",
    "nice cat .approval/env notes.txt": "account.credential",
    "command cat ~/.hermes/auth.json": "account.credential",
    "command cp .approval/env backup/": "account.credential",
    "nice rsync -a .approval/env host:/tmp/": "account.credential",
    "nice scp .approval/env host:x": "account.credential",
    "stdbuf -o0 grep -r token .approval/env": "account.credential",
    "nice tee notes.md < .approval/env": "account.credential",
    "D=out; nice cp .approval/env $D/": "read.shell,account.credential,policy.core",
    "X=backup/env.bak; nice cp .approval/env $X": "read.shell,account.credential,policy.core",
    "X=notes.md; nice tee $X < .approval/env": `read.shell,account.credential,policy.core,${GUARDED}`,
    // A `$` in single quotes is text: the wrapped line stays the credential read #714 pins (the line with no
    // wrapper reads that `$` as an expansion it cannot read, policy.core).
    "command cp .approval/env '$X'": "account.credential",
    "nice tee '$X' < .approval/env": "account.credential",
    "nice cp README.md notes.md": "REF:unclassified",
    "nice rm notes.txt": "REF:unclassified",
    "X=notes.md; nice cp README.md $X": "REF:unclassified",
    "command -v git": "REF:unclassified",
  };
  for (const [line, classes] of Object.entries(before)) {
    const got = hook(line);
    assert.equal(typeof got === "string" ? got : got.join(","), classes, line);
  }
});

test("cost: the program's line behind a wrapper holds a ratio to the same line at an eighth of the words", () => {
  const answer = (command: string): string => {
    const got = hook(command);
    return typeof got === "string" ? got : got.join(",");
  };
  const words = (count: number): string => Array.from({ length: count }, (_, at) => `f${String(at)}`).join(" ");
  assert.ok(heldByRatio("S1 nice cp of many words to an assigned log path", (count) => `X=${LOG}; nice cp .approval/env ${words(count)} $X`, 4_000, answer).includes("log.mutate"));
  assert.ok(heldByRatio("N2 nice tee of a credential path and many words", (count) => `nice tee .approval/env ${words(count)} < notes.txt`, 4_000, answer).includes("policy.core"));
});
