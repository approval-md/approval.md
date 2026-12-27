/**
 * What an approval of a file tool's call is bound to: where each file it names
 * lands.
 *
 * A call can name several files, under a path key, in a `paths` list and in the
 * file headers of a patch text. Its payload holds every place they land, so a
 * call whose files land elsewhere is a question of its own. A call whose one
 * file lands where it is named keeps the payload it always had.
 *
 * Everything is synthetic, in a scratch directory. The compiled CLI is spawned
 * with the calls handed to it as events: no tool runs and no named file is
 * written.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { PATCH_NAMES_MAX } from "../src/core/patch-paths.js";
import { payloadHash } from "../src/core/payload.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-write-tool-paths-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const NAMES = ["HERMES_HOME", "APPROVAL_HERMES_HOME", "APPROVAL_AGENT_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "APPROVAL_HUMAN"];
const HOME = join(scratch, "home");
mkdirSync(HOME);

function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of NAMES) delete env[name];
  const run = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(run.error, undefined, String(run.error));
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

let counter = 0;
/** A scratch store under an attested policy that asks a human for every write, with a few folders and files in it. */
function store(): string {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  for (const folder of ["one", "two", "sub/deep", "other/deep", "other/q", "plain"]) mkdirSync(join(dir, folder), { recursive: true });
  for (const file of ["notes.md", "more.md", "one/x.md", "two/x.md"]) writeFileSync(join(dir, file), "a\n");
  const policy = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: manual", '  approval_ttl: "1h"', "  on_expiry: reject", "```", ""];
  writeFileSync(join(dir, "APPROVAL.md"), policy.join("\n"), "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

type Harness = "hermes" | "muse" | "claude-code" | "codex";
type Input = Record<string, unknown>;

const SHORT_WAIT = ["--timeout", "1ms", "--interval", "1ms", "--harness-cap", "300s"];

/** One call handed to the hook that runs from `cwd` over the store `dir`. */
function call(dir: string, harness: Harness, tool: string, toolInput: Input, cwd = dir): { allowed: boolean; text: string } {
  const run = runCli(
    ["hook", harness, "--as", `agent:${harness}`, "--dir", dir, ...SHORT_WAIT],
    cwd,
    JSON.stringify({ hook_event_name: harness === "hermes" ? "pre_tool_call" : "PreToolUse", session_id: "s", tool_use_id: `t-${String(Math.random()).slice(2)}`, turn_id: "u", cwd, model: "m", permission_mode: "default", profile: "default", extra: {}, tool_name: tool, tool_input: toolInput }),
  );
  return { allowed: run.code === 0 && (harness === "hermes" ? run.stdout.trim() === "{}" : !/deny/u.test(run.stdout)), text: `${run.stdout}${run.stderr}` };
}

interface Asked {
  key: string;
  bound: string;
}

/** Every question the store holds, each payload once, in the order asked. */
function asked(dir: string): Asked[] {
  const questions = readFileSync(join(dir, ".approval", "log", "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { event: string; action_key?: string; payload?: Record<string, unknown> })
    .filter((record) => record.event === "approval.requested")
    .map((record) => ({ key: record.action_key ?? "", bound: String(record.payload?.["payload_hash"]) }));
  return questions.filter(({ bound }, at) => questions.findIndex((each) => each.bound === bound) === at);
}

/** Ask one call, and answer how many different payloads the store has been asked about since it was made. */
function ask(dir: string, harness: Harness, tool: string, toolInput: Input, cwd = dir): number {
  const got = call(dir, harness, tool, toolInput, cwd);
  assert.equal(got.allowed, false, JSON.stringify(toolInput));
  const questions = asked(dir);
  assert.ok(questions.length > 0, got.text);
  return questions.length;
}

function point(link: string, target: string): void {
  rmSync(link, { force: true });
  symlinkSync(target, link);
}

const patch = (...lines: string[]): string => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const RULE = "protected-path";

// ---------------------------------------------------------------------------
// The payload
// ---------------------------------------------------------------------------

test("a write of several files holds where each one lands, in the order named", () => {
  for (const [harness, tool, call] of [
    ["claude-code", "Edit", (a: string, b: string) => ({ file_path: a, path: b, old_string: "a", new_string: "b" })],
    ["claude-code", "Write", (a: string, b: string) => ({ file_path: a, paths: [b], content: "x" })],
    ["claude-code", "MultiEdit", (a: string, b: string) => ({ file_path: a, paths: [b], edits: [{ old_string: "a", new_string: "b" }] })],
    ["claude-code", "MultiEdit", (a: string, b: string) => ({ file_path: a, edits: [{ old_string: "a", new_string: "b" }, { file_path: b, old_string: "a", new_string: "b" }] })],
    ["hermes", "patch", (a: string, b: string) => ({ path: a, patch: patch(`*** Update File: ${a}`, "@@", "-a", "+b", `*** Delete File: ${b}`) })],
    ["hermes", "patch", (a: string, b: string) => ({ path: a, patch: patch(`*** Update File: ${a}`, `*** Move to: ${b}`) })],
    ["muse", "write_file", (a: string, b: string) => ({ patch: patch(`*** Move File: ${a} -> ${b}`) })],
  ] as const) {
    const dir = store();
    point(join(dir, "moves"), "one");
    const file = join(dir, "notes.md");
    const input = call(file, join(dir, "moves", "x.md"));
    ask(dir, harness, tool, input);
    const files = [file, join(dir, "one", "x.md")];
    assert.deepEqual(asked(dir).map(({ bound }) => bound), [payloadHash({ tool, rule: RULE, file, files, input })], `${tool} ${JSON.stringify(input)}`);
  }
});

test("a write of one file keeps its payload where it lands as named, and holds the place where it does not", () => {
  const dir = store();
  point(join(dir, "moves"), "one");
  const [notes, linked, unmade] = [join(dir, "notes.md"), join(dir, "moves", "x.md"), join(dir, "made", "later", "x.md")];
  const landed = join(dir, "one", "x.md");
  const [edit, write] = [{ old_string: "a", new_string: "b" }, { content: "x" }];
  const edits = { edits: [edit] };
  const expected: unknown[] = [];
  for (const [harness, tool, input, payload] of [
    ["claude-code", "Edit", { file_path: notes, ...edit }, { file: notes, before: "a", after: "b" }],
    ["claude-code", "Write", { file_path: notes, ...write }, { file: notes, content: "x" }],
    ["claude-code", "Write", { file_path: "notes.md", content: "y" }, { file: notes, content: "y" }],
    ["claude-code", "Write", { file_path: "sub/../notes.md", path: notes, content: "z" }, { file: notes, content: "z" }],
    ["claude-code", "Write", { file_path: `${dir}/sub/../notes.md`, ...write }, { file: `${dir}/sub/../notes.md`, content: "x" }],
    ["claude-code", "Write", { file_path: unmade, ...write }, { file: unmade, content: "x" }],
    ["claude-code", "MultiEdit", { file_path: notes, ...edits }, { file: notes, input: { file_path: notes, ...edits } }],
    ["hermes", "patch", { path: notes, ...edit }, { file: notes, before: "a", after: "b" }],
    ["hermes", "write_file", { path: notes, ...write }, { file: notes, content: "x" }],
    ["hermes", "patch", { path: notes, patch: patch(`*** Update File: ${notes}`) }, { file: notes, input: { path: notes, patch: patch(`*** Update File: ${notes}`) } }],
    // Through a link, the place is held beside the name.
    ["claude-code", "Edit", { file_path: linked, ...edit }, { file: linked, files: [landed], before: "a", after: "b" }],
    ["hermes", "write_file", { path: linked, ...write }, { file: linked, files: [landed], content: "x" }],
    ["claude-code", "Write", { file_path: "~/x.md", ...write }, { file: join(dir, "~", "x.md"), files: [join(dir, "~", "x.md"), join(HOME, "x.md")], content: "x" }],
  ] as const) {
    ask(dir, harness, tool, input);
    expected.push(payloadHash({ tool, rule: RULE, ...payload }));
    assert.deepEqual(asked(dir).map(({ bound }) => bound), expected, `${tool} ${JSON.stringify(input)}`);
  }
});

// ---------------------------------------------------------------------------
// A place that moves
// ---------------------------------------------------------------------------

test("a write whose files land elsewhere is another question, whichever file moves", () => {
  for (const [harness, tool, input] of [
    ["claude-code", "Edit", (notes: string, link: string) => ({ file_path: notes, path: `${link}/x.md`, old_string: "a", new_string: "b" })],
    ["claude-code", "Edit", (_: string, link: string) => ({ file_path: `${link}/x.md`, old_string: "a", new_string: "b" })],
    ["claude-code", "Write", (notes: string, link: string) => ({ paths: [notes, `${link}/not/yet/made.md`], content: "x" })],
    ["claude-code", "Write", (notes: string) => ({ file_path: notes, notebook_path: "moves/x.md", content: "x" })],
    ["claude-code", "MultiEdit", (notes: string, link: string) => ({ file_path: notes, paths: [`${link}/../x.md`], edits: [] })],
    ["hermes", "patch", (notes: string, link: string) => ({ path: notes, patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+b", `*** Update File: ${link}/x.md`, "@@", "-a", "+b") })],
    ["hermes", "patch", (notes: string, link: string) => ({ path: notes, patch: patch(`*** Update File: ${notes}`, `*** Move to: ${link}/new.md`) })],
    ["hermes", "patch", (notes: string, link: string) => ({ path: notes, patch: patch(`*** Move File: ${link}/x.md -> ${notes}`) })],
    ["muse", "write_file", () => ({ patch: "diff --git a/moves/x.md b/moves/y.md\nrename from moves/x.md\nrename to moves/y.md\n" })],
  ] as const) {
    const dir = store();
    const link = join(dir, "moves");
    const toolInput = input(join(dir, "notes.md"), link);
    const what = `${tool} ${JSON.stringify(toolInput)}`;
    const [first, second] = JSON.stringify(toolInput).includes("/../") ? ["sub/deep", "other/deep"] : ["one", "two"];
    point(link, first);
    assert.equal(ask(dir, harness, tool, toolInput), 1, what);
    point(link, second);
    assert.equal(ask(dir, harness, tool, toolInput), 2, `${what}: another place is another question`);
    point(link, first);
    assert.equal(ask(dir, harness, tool, toolInput), 2, `${what}: back in its place, it is the first question`);
  }
});

test("a file that is itself a link is bound to what it points at, made yet or not", () => {
  const dir = store();
  const link = join(dir, "moves.md");
  const input = { file_path: join(dir, "notes.md"), path: link, content: "x" };
  for (const [at, target] of ["one/x.md", "two/x.md", "one/unmade.md", "two/unmade.md"].entries()) {
    point(link, target);
    assert.equal(ask(dir, "claude-code", "Write", input), at + 1, target);
  }
});

test("two files that trade places are another question, and so are two that share theirs out anew", () => {
  const dir = store();
  const [one, two] = [join(dir, "l1"), join(dir, "l2")];
  const traded = { paths: [join(one, "x.md"), join(two, "x.md")], content: "x" };
  point(one, "one");
  point(two, "two");
  assert.equal(ask(dir, "claude-code", "Write", traded), 1);
  point(one, "two");
  point(two, "one");
  assert.equal(ask(dir, "claude-code", "Write", traded), 2);

  // `p/../y` lands at `y` by its text and beside what `p` points at by the
  // kernel. The same three places in the same order, first two to the first
  // name and then two to the second.
  const shared = store();
  const [p, s] = [join(shared, "p"), join(shared, "s")];
  point(join(shared, "sub", "q"), "../other/deep");
  const input = { paths: [`${p}/../y`, `${s}/q/../y`], content: "x" };
  point(p, "sub/deep");
  point(s, "other");
  assert.equal(ask(shared, "claude-code", "Write", input), 1);
  point(p, "plain");
  point(s, "sub");
  assert.equal(ask(shared, "claude-code", "Write", input), 2);
});

test("a relative name beside an absolute one is bound to the directory it is read from", () => {
  const dir = store();
  for (const input of [
    { file_path: join(dir, "notes.md"), path: "x.md", content: "x" },
    { file_path: join(dir, "notes.md"), patch: patch("*** Update File: x.md", "*** Move to: y.md") },
  ]) {
    const before = asked(dir).length;
    assert.equal(ask(dir, "claude-code", "Write", input, join(dir, "one")), before + 1);
    assert.equal(ask(dir, "claude-code", "Write", input, join(dir, "two")), before + 2);
    assert.equal(ask(dir, "claude-code", "Write", input, join(dir, "one")), before + 2);
  }
});

test("the last of the most names is bound as the first is, and a call past them asks nothing", () => {
  const dir = store();
  const names = Array.from({ length: PATCH_NAMES_MAX - 1 }, (_, at) => join(dir, `f${String(at)}`));
  const input = { paths: [...names, join(dir, "moves", "x.md")], content: "x" };
  for (const [at, target] of ["one", "two"].entries()) {
    point(join(dir, "moves"), target);
    assert.equal(ask(dir, "claude-code", "Write", input), at + 1);
  }
  const past = call(dir, "claude-code", "Write", { ...input, file_path: join(dir, "notes.md") });
  assert.equal(past.allowed, false);
  assert.match(past.text, /hook-io.*names more than 512 files/u);
  assert.equal(asked(dir).length, 2);
});

test("a yes serves the places it was given for and no others", () => {
  for (const [target, allowed] of [
    ["two", false],
    ["one", true],
  ] as const) {
    const dir = store();
    const [notes, link] = [join(dir, "notes.md"), join(dir, "moves")];
    const input = { path: notes, patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+b", `*** Move File: ${join(dir, "more.md")} -> ${join(link, "new.md")}`) };
    point(link, "one");
    ask(dir, "hermes", "patch", input);
    const granted = runCli(["grant", asked(dir)[0]?.key ?? "", "--as", "human:alice"], dir);
    assert.equal(granted.code, 0, granted.stderr);
    point(link, target);
    const got = call(dir, "hermes", "patch", input);
    assert.equal(got.allowed, allowed, `${target}: ${got.text}`);
  }
});

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

test("a Codex patch holds where its files land when that is not where they are named", () => {
  const dir = store();
  const link = join(dir, "moves");
  const command = patch("*** Update File: notes.md", "*** Move to: moves/new.md", "@@", "-a", "+b");
  const plain = patch("*** Update File: notes.md", "*** Move to: one/new.md", "@@", "-a", "+b");
  const expected: unknown[] = [];
  for (const [target, text, files] of [
    ["one", plain, {}],
    ["one", command, { files: [join(dir, "notes.md"), join(dir, "one", "new.md")] }],
    ["two", command, { files: [join(dir, "notes.md"), join(dir, "two", "new.md")] }],
  ] as const) {
    point(link, target);
    ask(dir, "codex", "apply_patch", { command: text });
    expected.push(payloadHash({ tool: "apply_patch", command: text, cwd: dir, ...files }));
    assert.deepEqual(asked(dir).map(({ bound }) => bound), expected, target);
  }
});
