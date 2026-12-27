/**
 * Every path a read tool's call names is judged.
 *
 * A call can name a path under a path key and in a `paths` list, and the
 * credential and read-scope tests answer for each. The strictest answer decides
 * the call, and a call whose every path is ordinary is an ordinary read.
 *
 * Everything is synthetic, in a scratch directory. The compiled CLI is spawned
 * with the calls handed to it as events: no tool runs and no named file is read.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { PATCH_NAMES_MAX } from "../src/core/patch-paths.js";
import { payloadHash } from "../src/core/payload.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-read-tool-paths-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const NAMES = ["HERMES_HOME", "APPROVAL_HERMES_HOME", "APPROVAL_AGENT_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "APPROVAL_HUMAN"];
const HOME = join(scratch, "home");
const HERMES = join(HOME, ".hermes");
const SECRET = join(HERMES, ".env");
mkdirSync(HERMES, { recursive: true });
writeFileSync(SECRET, "SYNTHETIC=1\n");
/** A path outside every read root, and a credential's path there. */
const OUTSIDE = "/etc/hosts";
const SECRET_OUTSIDE = "/no-such-home/.hermes/.env";

function runCli(args: string[], cwd: string, input = "", set: Record<string, string> = {}): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of NAMES) delete env[name];
  const run = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env: { ...env, ...set }, input });
  assert.equal(run.error, undefined, String(run.error));
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

let counter = 0;
/** A scratch store under an attested policy, everything autonomous but `classes`. */
function store(...classes: string[]): string {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(dir, "notes.md"), "a\n");
  writeFileSync(join(dir, "sub", "other.md"), "a\n");
  symlinkSync(HERMES, join(dir, "linked"));
  const policy = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: autonomous", '  approval_ttl: "1h"', "  on_expiry: reject", ...(classes.length === 0 ? [] : ["classes:"]), ...classes.map((each) => `  ${each}`), "```", ""];
  writeFileSync(join(dir, "APPROVAL.md"), policy.join("\n"), "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

type Harness = "hermes" | "muse" | "claude-code";

function verdict(dir: string, harness: Harness, tool: string, toolInput: Record<string, unknown>, flags: string[] = [], set: Record<string, string> = {}): { allowed: boolean; text: string } {
  const run = runCli(
    ["hook", harness, "--as", `agent:${harness}`, ...flags],
    dir,
    JSON.stringify({ hook_event_name: harness === "hermes" ? "pre_tool_call" : "PreToolUse", session_id: "s", tool_use_id: `t-${String(Math.random()).slice(2)}`, turn_id: "u", cwd: dir, model: "m", permission_mode: "default", profile: "default", extra: {}, tool_name: tool, tool_input: toolInput }),
    set,
  );
  return { allowed: run.code === 0 && (harness === "hermes" ? run.stdout.trim() === "{}" : !/deny/u.test(run.stdout)), text: `${run.stdout}${run.stderr}` };
}

const CREDENTIALS = "account.credential: { autonomy: human-only }";
const SCOPE = "read.file.out_of_scope: { autonomy: human-only }";
const HELD = [CREDENTIALS, SCOPE];

const TOOLS: readonly (readonly [Harness, string])[] = [
  ["claude-code", "Read"],
  ["claude-code", "Grep"],
  ["hermes", "read_file"],
  ["hermes", "search_files"],
  ["muse", "search"],
];

/** Every shape of call that names `other` beside the ordinary `notes`. */
const shapes = (notes: string, other: string): Record<string, unknown>[] => [
  { file_path: notes, path: other },
  { file_path: other, path: notes },
  { file_path: notes, notebook_path: other },
  { notebook_path: notes, path: other },
  { path: notes, paths: [other] },
  { path: notes, paths: [notes, other] },
  { path: notes, paths: other },
  { paths: [notes, other] },
  { paths: [other, notes] },
];

/** The shapes one tool is asked: all of them on `Read` and `search`, one with two keys and one with a list elsewhere. */
const shapesFor = (tool: string, notes: string, other: string): Record<string, unknown>[] =>
  shapes(notes, other).filter((_, at) => tool === "Read" || tool === "search" || at === 0 || at === 5);

test("a read that names a credential in any place takes the credential class, on every read tool", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  for (const [harness, tool] of TOOLS) {
    const alone = verdict(dir, harness, tool, { path: SECRET });
    assert.equal(alone.allowed, false, tool);
    assert.match(alone.text, /account\.credential/u, tool);
    for (const input of shapesFor(tool, notes, SECRET)) {
      const got = verdict(dir, harness, tool, input);
      assert.equal(got.allowed, false, `${tool} ${JSON.stringify(input)} was allowed`);
      assert.match(got.text, /account\.credential/u, `${tool} ${JSON.stringify(input)}`);
    }
  }
});

test("a read that names a path outside the read scope in any place takes the out-of-scope class", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  for (const [harness, tool] of TOOLS) {
    for (const input of [{ path: OUTSIDE }, ...shapesFor(tool, notes, OUTSIDE)]) {
      const got = verdict(dir, harness, tool, input);
      assert.equal(got.allowed, false, `${tool} ${JSON.stringify(input)} was allowed`);
      assert.match(got.text, /read\.file\.out_of_scope/u, `${tool} ${JSON.stringify(input)}`);
    }
  }
});

test("each named path is judged where it lands, and a directory by what it reaches", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  mkdirSync(join(dir, "deep", "er"), { recursive: true });
  symlinkSync(SECRET, join(dir, "deep", "er", "link"));
  for (const [other, set] of [
    [join(dir, "linked", ".env"), {}],
    [join(dir, "linked"), {}],
    [HERMES, {}],
    [HOME, { APPROVAL_HERMES_HOME: HERMES }],
    [join(dir, "deep"), { APPROVAL_HERMES_HOME: HERMES }],
  ] as const) {
    for (const input of [{ path: other }, { path: notes, paths: [join(dir, "sub"), other] }, { path: other, file_path: notes }]) {
      const got = verdict(dir, "claude-code", "Grep", input, [], set);
      assert.equal(got.allowed, false, `${JSON.stringify(input)} was allowed`);
      assert.match(got.text, /account\.credential/u, JSON.stringify(input));
    }
  }
});

test("a call takes the class of every path it names, so either one held decides it", () => {
  for (const [held, cls] of [
    [CREDENTIALS, /account\.credential/u],
    [SCOPE, /read\.file\.out_of_scope/u],
  ] as const) {
    const dir = store(held);
    for (const input of [{ file_path: SECRET, path: OUTSIDE }, { file_path: OUTSIDE, path: SECRET }, { paths: [join(dir, "notes.md"), OUTSIDE, SECRET] }]) {
      const got = verdict(dir, "claude-code", "Read", input);
      assert.equal(got.allowed, false, `${held} ${JSON.stringify(input)} was allowed`);
      assert.match(got.text, cls, JSON.stringify(input));
    }
  }
  // A credential outside the scope is the credential class alone, by itself and beside others.
  const dir = store(SCOPE);
  for (const input of [{ path: SECRET_OUTSIDE }, { path: SECRET_OUTSIDE, file_path: join(dir, "notes.md") }, { paths: [SECRET, SECRET_OUTSIDE] }]) {
    const got = verdict(dir, "claude-code", "Read", input);
    assert.equal(got.allowed, true, `${JSON.stringify(input)}: ${got.text}`);
  }
});

test("a read whose every path is ordinary is allowed, and nothing is recorded for it", () => {
  const dir = store(...HELD);
  const log = join(dir, ".approval", "log", "events.jsonl");
  assert.ok(existsSync(log));
  const before = readFileSync(log, "utf8");
  const [notes, other] = [join(dir, "notes.md"), join(dir, "sub", "other.md")];
  for (const [harness, tool] of TOOLS) {
    for (const input of [{ path: notes }, ...shapesFor(tool, notes, other), { path: notes, paths: [join(dir, "sub"), dir] }]) {
      const got = verdict(dir, harness, tool, input);
      assert.equal(got.allowed, true, `${tool} ${JSON.stringify(input)}: ${got.text}`);
    }
  }
  // A call that names no path is the workspace on Claude Code, and an entry that is no path names none.
  for (const input of [{ pattern: "x" }, { pattern: "x", paths: [] }, { pattern: "x", paths: ["", 7, null] }]) {
    assert.equal(verdict(dir, "claude-code", "Grep", input).allowed, true, JSON.stringify(input));
  }
  assert.equal(readFileSync(log, "utf8"), before);
});

test("a read is judged up to the most names and refused past it", () => {
  const dir = store(...HELD);
  const names = (count: number): string[] => Array.from({ length: count }, (_, at) => join(dir, `f${String(at)}`));
  const at = verdict(dir, "muse", "search", { paths: names(PATCH_NAMES_MAX) });
  assert.equal(at.allowed, true, at.text.slice(0, 500));
  const last = verdict(dir, "muse", "search", { paths: [...names(PATCH_NAMES_MAX - 1), SECRET] });
  assert.equal(last.allowed, false);
  assert.match(last.text, /account\.credential/u);
  const past = verdict(dir, "muse", "search", { paths: names(PATCH_NAMES_MAX + 1) });
  assert.equal(past.allowed, false);
  assert.match(past.text, /hook-io.*names more than 512 files/u);
});

test("the names of a patch text beside a read's path are judged, a quoted one with its escapes read", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  const removed = (name: string): string => `--- ${name}\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n`;
  for (const [text, answer] of [
    [`*** Update File: ${SECRET}`, /account\.credential/u],
    [`*** Move File: ${notes} -> ${SECRET}`, /account\.credential/u],
    [removed(SECRET), /account\.credential/u],
    [removed(`"${HERMES}/.\\145nv"`), /account\.credential/u],
    [removed(OUTSIDE), /read\.file\.out_of_scope/u],
    [removed(`"${dir}/\\q"`), /hook-io.*cannot unescape/u],
  ] as const) {
    const got = verdict(dir, "claude-code", "Read", { file_path: notes, patch: text });
    assert.equal(got.allowed, false, text);
    assert.match(got.text, answer, text);
  }
  assert.equal(verdict(dir, "claude-code", "Read", { file_path: notes, patch: removed(notes) }).allowed, true);
});

test("a read with a list or an object where a path belongs is refused", () => {
  const dir = store();
  const notes = join(dir, "notes.md");
  for (const [harness, tool] of [["claude-code", "Read"], ["hermes", "search_files"], ["muse", "search"]] as const) {
    for (const [named, why] of [
      [{ paths: [{ path: notes }] }, /hook-io.*an entry of its `paths` is no text/u],
      [{ paths: [notes, [notes]] }, /hook-io.*an entry of its `paths` is no text/u],
      [{ paths: { path: notes } }, /hook-io.*an entry of its `paths` is no text/u],
      [{ file_path: [notes] }, /hook-io.*its `file_path` is no text/u],
      [{ notebook_path: { path: notes } }, /hook-io.*its `notebook_path` is no text/u],
      [{ patch: { text: "x" } }, /hook-io.*its `patch` is no text/u],
    ] as const) {
      const input = { path: notes, ...named };
      const got = verdict(dir, harness, tool, input);
      assert.equal(got.allowed, false, `${tool} ${JSON.stringify(input)} was allowed`);
      assert.match(got.text, why, `${tool} ${JSON.stringify(input)}`);
    }
    // These name nothing, so the path beside them is the call's one name.
    assert.equal(verdict(dir, harness, tool, { path: notes, file_path: null, notebook_path: 7, paths: [null, 7, ""], patch: null }).allowed, true, tool);
  }
});

/** Two trees under `dir`, each within the walk caps and past them together. */
function trees(dir: string): [string, string] {
  const both: [string, string] = [join(dir, "one"), join(dir, "two")];
  for (const each of both) for (let at = 0; at < 2_100; at += 1) mkdirSync(join(each, String(at)), { recursive: true });
  return both;
}

test("the directories of one call are walked under one pair of caps, each read once", () => {
  const dir = store(...HELD);
  const set = { APPROVAL_HERMES_HOME: HERMES };
  const [one, two] = trees(dir);
  for (const input of [{ paths: [one] }, { paths: [two] }, { paths: [one, join(one, "7"), `${one}/../one`] }]) {
    const got = verdict(dir, "muse", "search", input, [], set);
    assert.equal(got.allowed, true, `${JSON.stringify(input)}: ${got.text}`);
  }
  const both = verdict(dir, "muse", "search", { paths: [one, two] }, [], set);
  assert.equal(both.allowed, false);
  assert.match(both.text, /account\.credential/u);
  // A directory outside the read scope is held as that, whatever was walked before it.
  const scoped = store(SCOPE);
  for (const paths of [[dirname(CLI_ENTRY)], [...trees(scoped), dirname(CLI_ENTRY)]]) {
    const got = verdict(scoped, "muse", "search", { paths }, [], set);
    assert.equal(got.allowed, false, JSON.stringify(paths));
    assert.match(got.text, /read\.file\.out_of_scope/u);
  }
});

// ---------------------------------------------------------------------------
// What an approval is bound to
// ---------------------------------------------------------------------------

const MANUAL = ["account.credential: { autonomy: manual }", "read.file.out_of_scope: { autonomy: manual }"];

/** The questions `dir` holds after a `Read` with this input: each one's headline and the hash of its payload. */
function questions(dir: string, input: Record<string, unknown>, set: Record<string, string> = {}): { summary: unknown; bound: unknown }[] {
  const got = verdict(dir, "claude-code", "Read", { ...input, description: "why" }, ["--timeout", "1ms", "--interval", "1ms", "--harness-cap", "300s"], set);
  assert.equal(got.allowed, false);
  const asked = readFileSync(join(dir, ".approval", "log", "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { event: string; payload?: Record<string, unknown> })
    .filter((record) => record.event === "approval.requested");
  assert.ok(asked.length > 0, got.text);
  return asked.map(({ payload }) => ({ summary: payload?.["summary"], bound: payload?.["payload_hash"] }));
}

/** The question a call asks in a store of its own. */
function question(toolInput: (dir: string) => Record<string, unknown>, set: Record<string, string> = {}): { summary: unknown; bound: unknown; input: Record<string, unknown>; dir: string } {
  const dir = store(...MANUAL);
  const input = toolInput(dir);
  const [first] = questions(dir, input, set);
  return { summary: first?.summary, bound: first?.bound, input, dir };
}

test("a read that names one path keeps its question", () => {
  const resolved = realpathSync(OUTSIDE);
  for (const [file, rule, target, summary] of [
    [SECRET, "credential", SECRET, `Read ${SECRET} (credential)`],
    [OUTSIDE, "read-scope", resolved, `Read ${resolved} (outside the read scope)`],
  ] as const) {
    const asked = question(() => ({ file_path: file, limit: 5 }));
    assert.equal(asked.bound, payloadHash({ tool: "Read", rule, file: target, input: asked.input }), file);
    assert.equal(asked.summary, summary);
  }
});

test("a read that names several is introduced by the path that raised it, a credential first", () => {
  const resolved = realpathSync(OUTSIDE);
  for (const [named, rule, target, headline] of [
    [[OUTSIDE], "read-scope", resolved, `Read (2 files named) ${resolved} (outside the read scope)`],
    [[SECRET], "credential", SECRET, `Read (2 files named) ${SECRET} (credential)`],
    [[OUTSIDE, SECRET], "credential", SECRET, `Read (3 files named) ${SECRET} (credential)`],
  ] as const) {
    const asked = question((dir) => ({ file_path: join(dir, "notes.md"), paths: [...named] }));
    const files = [join(asked.dir, "notes.md"), ...named.map((each) => realpathSync(each))];
    assert.equal(asked.bound, payloadHash({ tool: "Read", rule, file: target, files, input: asked.input }), named.join(", "));
    assert.equal(asked.summary, headline);
  }
});

test("a read that names several is bound to where each of them lands", () => {
  const auth = join(HERMES, "auth.json");
  writeFileSync(auth, "{}\n");
  for (const [input, first, second] of [
    [(link: string) => ({ file_path: link }), SECRET, auth],
    [(link: string) => ({ file_path: OUTSIDE, path: link }), "notes.md", "sub/other.md"],
    [(link: string) => ({ paths: [SECRET, link] }), SECRET, auth],
    [(link: string) => ({ file_path: SECRET, patch: `*** Update File: ${link}` }), "notes.md", "sub/other.md"],
    [(link: string) => ({ file_path: SECRET, path: `${link}/../x.md` }), "sub", "sub/deep/er"],
  ] as const) {
    const dir = store(...MANUAL);
    mkdirSync(join(dir, "sub", "deep", "er"), { recursive: true });
    const link = join(dir, "moves");
    const asked = (target: string): number => {
      rmSync(link, { force: true });
      symlinkSync(target, link);
      return new Set(questions(dir, input(link)).map(({ bound }) => bound)).size;
    };
    const what = JSON.stringify(input("moves"));
    assert.equal(asked(first), 1, what);
    assert.equal(asked(first), 1, `${what}: the same call is the same question`);
    assert.equal(asked(second), 2, `${what}: another place is another question`);
  }
});

test("a read of one path is bound to every place it lands", () => {
  const dir = store(...MANUAL);
  mkdirSync(join(dir, "sub", "deep"), { recursive: true });
  const link = join(HERMES, "moves");
  const input = { file_path: `${link}/../.env` };
  const asked = (target: string): unknown[] => {
    rmSync(link, { force: true });
    symlinkSync(target, link);
    return [...new Set(questions(dir, input).map(({ bound }) => bound))];
  };
  const bound = (...files: string[]): string => payloadHash({ tool: "Read", rule: "credential", file: SECRET, files, input });
  const [first, second] = [bound(SECRET, join(dir, ".env")), bound(SECRET, join(dir, "sub", ".env"))];
  assert.deepEqual(asked(join(dir, "sub")), [first]);
  assert.deepEqual(asked(join(dir, "sub")), [first], "the same call is the same question");
  assert.deepEqual(asked(join(dir, "sub", "deep")), [first, second], "another place is another question");
  rmSync(link);
});

test("the headline names a certain credential before a directory past the walk caps", () => {
  const [one, two] = trees(scratch);
  for (const [last, named] of [
    [SECRET, SECRET],
    [HOME, HOME],
    [join(one, "7"), two],
  ] as const) {
    const asked = question(() => ({ paths: [one, two, last] }), { APPROVAL_HERMES_HOME: HERMES });
    assert.equal(asked.summary, `Read (3 files named) ${named} (credential)`);
  }
});
