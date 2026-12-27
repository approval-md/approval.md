/**
 * Every path a file tool's call names is judged.
 *
 * A call can name a file under a path key, in a `paths` list and in the file
 * headers of a patch text, and the protected-path, landing and write-scope
 * tests answer for each. The strictest answer decides the call.
 *
 * The reader of patch headers is pure and is pinned first. The rest spawns the
 * compiled CLI in a scratch store, with the calls handed to it as events: no
 * tool runs and no named file is written.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { PATCH_HEADER_MAX, PATCH_NAMES_MAX, PATCH_SPLITS_MAX, PATCH_TEXT_MAX, patchTextPaths } from "../src/core/patch-paths.js";
import { payloadHash } from "../src/core/payload.js";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-file-tool-paths-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const patch = (...lines: string[]): string => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

// ---------------------------------------------------------------------------
// The names a patch text gives
// ---------------------------------------------------------------------------

test("a patch text names the file of every header, and both sides of a move", () => {
  for (const [text, want] of [
    [patch("*** Add File: /w/a", "+x"), ["/w/a"]],
    [patch("*** Update File: /w/a", "@@", "-x", "+y"), ["/w/a"]],
    [patch("*** Delete File: /w/a"), ["/w/a"]],
    [patch("*** Update File: /w/a", "*** Move to: /w/b"), ["/w/a", "/w/b"]],
    [patch("*** Move File: /w/a -> /w/b"), ["/w/a", "/w/b"]],
    [patch("*** Move File: /w/a->/w/b"), ["/w/a", "/w/b"]],
    [patch("*** Move File: /w/a"), ["/w/a"]],
    [patch("*** Add File: /w/a", "+x", "*** Delete File: b/c", "*** Update File: /w/d e", "@@", "+x"), ["/w/a", "b/c", "/w/d e"]],
    ["***Update  File :  /w/a  \r\n@@\r\n+x\r\n", ["/w/a"]],
    ["*** update file: /w/a", ["/w/a"]],
    ["*** Update File: /w/a", ["/w/a"]],
    ["--- a/x.md\n+++ b/y.md\n@@ -1 +1 @@\n-a\n+b\n", ["a/x.md", "x.md", "b/y.md", "y.md"]],
    ["--- /w/x.md\t2026-01-01\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n", ["/w/x.md"]],
    ["diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n", ["a/x", "x", "b/y", "y"]],
  ] as const) {
    assert.deepEqual(patchTextPaths(text), { ok: true, paths: [...want] }, text);
  }
});

test("a patch's own lines name no file", () => {
  for (const text of [
    "",
    "no patch at all",
    patch(),
    patch("+*** Update File: /w/a", "-*** Delete File: /w/b", "*** End of File"),
    patch("@@", "--- a removed comment", "+++ an added one", " kept"),
  ]) {
    assert.deepEqual(patchTextPaths(text), { ok: true, paths: [] }, text);
  }
});

const update = (path: string): string => `*** Update File: ${path}`;
const many = (count: number): string => Array.from({ length: count }, (_, at) => update(`/w/${String(at)}`)).join("\n");
/** A header line of exactly `length` characters. */
const long = (length: number): string => update("/").padEnd(length, "a");
/** Each cap, a text at it and one past it. */
const CAPS: readonly (readonly [cap: string, at: string, past: string])[] = [
  ["longer than 1048576 characters", update("/w/a\n").padEnd(PATCH_TEXT_MAX, "+x\n"), update("/w/a\n").padEnd(PATCH_TEXT_MAX + 1, "+x\n")],
  ["a file header in it", long(PATCH_HEADER_MAX), long(PATCH_HEADER_MAX + 1)],
  ["a file header in it", `diff --git a/${"x".repeat(PATCH_HEADER_MAX - 17)} b/x`, `diff --git a/${"x".repeat(PATCH_HEADER_MAX)} b/x`],
  ["a file header in it", `--- a/x\n+++ ${"b".repeat(PATCH_HEADER_MAX - 4)}\n@@`, `--- a/x\n+++ ${"b".repeat(PATCH_HEADER_MAX - 3)}\n@@`],
  ["split in more than 8 places", `*** Move File: /a${" -> /b".repeat(PATCH_SPLITS_MAX)}`, `*** Move File: /a${" -> /b".repeat(PATCH_SPLITS_MAX + 1)}`],
  ["split in more than 8 places", `diff --git a/x${" b/x".repeat(PATCH_SPLITS_MAX)}`, `diff --git a/x${" b/x".repeat(PATCH_SPLITS_MAX + 1)}`],
  ["names more than 512 files", many(PATCH_NAMES_MAX), many(PATCH_NAMES_MAX + 1)],
];

test("a patch text is read up to each cap and not past it", () => {
  for (const [cap, at, past] of CAPS) {
    const read = patchTextPaths(at);
    assert.ok(read.ok && read.paths.length > 0, `${cap}: ${read.ok ? "no names" : read.why}`);
    const refused = patchTextPaths(past);
    assert.ok(!refused.ok && refused.why.includes(cap), cap);
  }
  // Only a header is measured: a long line of the change is not one.
  assert.deepEqual(patchTextPaths(patch(update("/w/a"), "@@", `-${"x".repeat(100_000)}`, `+${" ".repeat(100_000)}x`)), { ok: true, paths: ["/w/a"] });
});

test("a name git quotes is given as spelled and with its escapes read", () => {
  for (const [text, want] of [
    ['--- "a/x\\ty"\n+++ /dev/null\n@@', ["a/x\\ty", "x\\ty", "a/x\ty", "x\ty"]],
    ['--- "/w/\\\\ \\" \\n"\n+++ /dev/null\n@@', ['/w/\\\\ \\" \\n', '/w/\\ " \n']],
    ['rename from "caf\\303\\251"\n', ["caf\\303\\251", "caf\u00e9"]],
    ['rename to "\\141/x"\n', ["\\141/x", "a/x", "x"]],
    ['--- "/w/plain"\n+++ "/w/plain"\n@@', ["/w/plain"]],
    ['--- "/w/\\141"\t2026-01-01\n+++ /dev/null\n@@', ["/w/\\141", "/w/a"]],
  ] as const) {
    assert.deepEqual(patchTextPaths(text), { ok: true, paths: [...want] }, text);
  }
  for (const [text, want] of [
    ['diff --git "a/\\170" "b/\\171"', ["a/x", "x", "b/y", "y"]],
    ['diff --git a/x "\\142/\\171"', ["a/x", "x", "b/y", "y"]],
    ['diff --git "a/\\170 /z" b/y', ["a/x /z", "x /z", "b/y", "y"]],
  ] as const) {
    const read = patchTextPaths(text);
    assert.ok(read.ok, text);
    for (const name of want) assert.ok(read.paths.includes(name), `${text}: no ${name} in ${JSON.stringify(read.paths)}`);
  }
  for (const quoted of ['"/w/\\q"', '"/w/\\18"', '"/w/\\400"', '"/w/\\000"', '"/w/\\377"', '"/w/a\\"', '"/w/a']) {
    for (const text of [`--- ${quoted}\n+++ /dev/null\n@@`, `--- /dev/null\n+++ ${quoted}\n@@`, `rename from ${quoted}`, `copy to ${quoted}`, `diff --git ${quoted} b/x`, `diff --git a/x ${quoted}`]) {
      const read = patchTextPaths(text);
      assert.ok(!read.ok && read.why.includes("cannot unescape"), text);
    }
  }
});

test("a text built to be slow to read is read or refused in one pass", () => {
  const size = PATCH_TEXT_MAX - 100;
  for (const text of [" ".repeat(size), `x${" ".repeat(size)}x`, "\n".repeat(size), "\r".repeat(size), "***".repeat(size / 4), `${update("/w/a")}${" ".repeat(size)}x`, "diff --git a b\n".repeat(size / 15), `--- "/w/${"\\141".repeat(2_000)}"\n+++ /dev/null\n@@\n`.repeat(100)]) {
    const began = performance.now();
    patchTextPaths(text);
    // A pass over the text takes tens of milliseconds; the bound is loose for a busy machine.
    assert.ok(performance.now() - began < 5_000, `${JSON.stringify(text.slice(0, 20))} took ${String(performance.now() - began)} ms`);
  }
});

// ---------------------------------------------------------------------------
// End to end
// ---------------------------------------------------------------------------

const NAMES = ["HERMES_HOME", "APPROVAL_HERMES_HOME", "APPROVAL_AGENT_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR", "APPROVAL_HUMAN"];
const HOME = join(scratch, "home");
const OUTSIDE = join(scratch, "outside");
mkdirSync(join(HOME, ".hermes", "plugins"), { recursive: true });
mkdirSync(OUTSIDE);

function runCli(args: string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME };
  for (const name of NAMES) delete env[name];
  const run = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(run.error, undefined, String(run.error));
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

let counter = 0;
/** A scratch store under an attested policy, everything autonomous but `classes`. */
function store(...classes: string[]): string {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "notes.md"), "a\n");
  symlinkSync(join(HOME, ".hermes", "plugins"), join(dir, "linked"));
  const policy = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: autonomous", '  approval_ttl: "1h"', "  on_expiry: reject", ...(classes.length === 0 ? [] : ["classes:"]), ...classes.map((each) => `  ${each}`), "```", ""];
  writeFileSync(join(dir, "APPROVAL.md"), policy.join("\n"), "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

type Harness = "hermes" | "muse" | "claude-code";

function verdict(dir: string, harness: Harness, tool: string, toolInput: Record<string, unknown>, flags: string[] = []): { allowed: boolean; text: string } {
  const run = runCli(
    ["hook", harness, "--as", `agent:${harness}`, ...flags],
    dir,
    JSON.stringify({ hook_event_name: harness === "hermes" ? "pre_tool_call" : "PreToolUse", session_id: "s", tool_use_id: `t-${String(Math.random()).slice(2)}`, turn_id: "u", cwd: dir, model: "m", permission_mode: "default", profile: "default", extra: {}, tool_name: tool, tool_input: toolInput }),
  );
  return { allowed: run.code === 0 && (harness === "hermes" ? run.stdout.trim() === "{}" : !/deny/u.test(run.stdout)), text: `${run.stdout}${run.stderr}` };
}

const HELD = [
  "policy.edit: { autonomy: human-only }",
  "policy.core: { autonomy: human-only }",
  "files.write.guarded: { autonomy: human-only }",
  "files.write.out_of_scope: { autonomy: human-only }",
];

/** Every shape of call that names `other` beside the ordinary `notes`. */
const shapes = (notes: string, other: string): Record<string, unknown>[] => [
  { file_path: notes, path: other, content: "x" },
  { file_path: other, path: notes, content: "x" },
  { path: notes, notebook_path: other, content: "x" },
  { path: notes, paths: [notes, other], content: "x" },
  { path: notes, paths: other, content: "x" },
  { path: notes, patch: patch(`*** Update File: ${other}`, "@@", "-a", "+b") },
  { path: notes, patch: patch(`*** Add File: ${other}`, "+x") },
  { path: notes, patch: patch(`*** Delete File: ${other}`) },
  { path: notes, patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+b", `*** Update File: ${other}`, "@@", "-a", "+b") },
  { path: notes, patch: patch(`*** Update File: ${notes}`, `*** Move to: ${other}`) },
  { path: notes, patch: patch(`*** Update File: ${other}`, `*** Move to: ${notes}`) },
  { path: notes, patch: patch(`*** Move File: ${notes} -> ${other}`) },
  { path: notes, patch: patch(`*** Move File: ${other} -> ${notes}`) },
  { path: notes, old_string: "a", new_string: "b", patch: patch(`*** Delete File: ${other}`) },
];

test("a call that names a protected file in any place takes that file's class", () => {
  const dir = store(...HELD);
  for (const input of shapes(join(dir, "notes.md"), join(dir, "AGENTS.md"))) {
    const got = verdict(dir, "hermes", "patch", input);
    assert.equal(got.allowed, false, `${JSON.stringify(input)} was allowed`);
    assert.match(got.text, /policy\.edit/u, JSON.stringify(input));
  }
});

test("each named path is judged where it lands, against the guarded list and against the write roots", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  for (const [other, cls] of [
    [join(dir, "linked", "x.py"), /policy\.core/u],
    [join(HOME, ".zshrc"), /files\.write\.guarded/u],
    [join(OUTSIDE, "x.txt"), /files\.write\.out_of_scope/u],
  ] as const) {
    const alone = verdict(dir, "hermes", "write_file", { path: other, content: "x" });
    assert.match(alone.text, cls, other);
    for (const input of shapes(notes, other)) {
      const got = verdict(dir, "hermes", "patch", input);
      assert.equal(got.allowed, false, `${JSON.stringify(input)} was allowed`);
      assert.match(got.text, cls, JSON.stringify(input));
    }
  }
});

test("a call that names only ordinary files is still an ordinary write", () => {
  const dir = store(...HELD);
  for (const input of [...shapes(join(dir, "notes.md"), join(dir, "sub", "other.md")), { path: join(dir, "notes.md"), content: "x" }]) {
    const got = verdict(dir, "hermes", "patch", input);
    assert.equal(got.allowed, true, `${JSON.stringify(input)}: ${got.text}`);
  }
  // Each class of the call is judged: the ordinary file's is there beside the other's.
  const held = store("files.write.workspace: { autonomy: human-only }");
  const both = verdict(held, "hermes", "patch", { path: join(held, "AGENTS.md"), patch: patch(`*** Update File: ${join(held, "notes.md")}`) });
  assert.equal(both.allowed, false);
  assert.match(both.text, /files\.write\.workspace/u);
});

test("a patch text is judged with no path key beside it, and one that names no file is a guarded write", () => {
  const dir = store(...HELD);
  const organ = verdict(dir, "muse", "write_file", { patch: patch("*** Update File: AGENTS.md", "@@", "-a", "+b") });
  assert.equal(organ.allowed, false);
  assert.match(organ.text, /policy\.edit/u);
  assert.equal(verdict(dir, "muse", "write_file", { patch: patch("*** Update File: notes.md", "@@", "-a", "+b") }).allowed, true);
  for (const unread of ["something else", { text: "x" }, ["x"]]) {
    for (const input of [{ path: join(dir, "notes.md"), patch: unread }, { path: join(dir, "notes.md"), content: "x", patch: unread }]) {
      const got = verdict(dir, "hermes", "patch", input);
      assert.equal(got.allowed, false, JSON.stringify(input));
      assert.match(got.text, /files\.write\.guarded/u);
    }
  }
  assert.equal(verdict(dir, "hermes", "patch", { path: join(dir, "notes.md"), old_string: "a", new_string: "b", patch: "" }).allowed, true);
});

test("a call past a cap is refused, and nothing in it is judged", () => {
  const dir = store();
  const notes = join(dir, "notes.md");
  for (const [cap, , past] of CAPS) {
    const got = verdict(dir, "hermes", "patch", { path: notes, patch: past });
    assert.equal(got.allowed, false, cap);
    assert.ok(got.text.includes("hook-io") && got.text.includes(cap), got.text.slice(0, 500));
  }
  const listed = verdict(dir, "hermes", "patch", { path: notes, paths: Array.from({ length: PATCH_NAMES_MAX }, (_, at) => join(dir, String(at))), content: "x" });
  assert.equal(listed.allowed, false);
  assert.match(listed.text, /hook-io.*names more than 512 files/u);
  // One of ordinary size, and one at the most names, are judged as any other.
  for (const text of [patch(update(notes), "@@", ...Array.from({ length: 2_000 }, (_, at) => `+line ${String(at)}`)), Array.from({ length: PATCH_NAMES_MAX - 1 }, (_, at) => update(join(dir, `f${String(at)}`))).join("\n")]) {
    const got = verdict(dir, "hermes", "patch", { path: notes, patch: text });
    assert.equal(got.allowed, true, got.text.slice(0, 500));
  }
});

test("a path inside an edit is one of the call's names", () => {
  const dir = store(...HELD);
  const [notes, policy] = [join(dir, "notes.md"), join(dir, "APPROVAL.md")];
  const edit = { old_string: "a", new_string: "b" };
  for (const edits of [[{ ...edit, file_path: policy }], [edit, { ...edit, path: policy }], [{ ...edit, notebook_path: "APPROVAL.md" }], [{ ...edit, paths: [notes, policy] }], { ...edit, file_path: policy }]) {
    const got = verdict(dir, "claude-code", "MultiEdit", { file_path: notes, edits });
    assert.equal(got.allowed, false, `${JSON.stringify(edits)} was allowed`);
    assert.match(got.text, /policy\.core/u, JSON.stringify(edits));
  }
  for (const edits of [[edit], [{ ...edit, file_path: notes }], [edit, { ...edit, path: join(dir, "more.md") }], [null, "x", 7]]) {
    assert.equal(verdict(dir, "claude-code", "MultiEdit", { file_path: notes, edits }).allowed, true, JSON.stringify(edits));
  }
  const many = Array.from({ length: PATCH_NAMES_MAX }, (_, at) => ({ ...edit, file_path: join(dir, `f${String(at)}`) }));
  assert.match(verdict(dir, "claude-code", "MultiEdit", { file_path: notes, edits: many }).text, /hook-io.*names more than 512 files/u);
});

test("a call with a list or an object where a path belongs is refused", () => {
  const dir = store();
  const notes = join(dir, "notes.md");
  for (const [harness, tool] of [["claude-code", "Write"], ["hermes", "write_file"], ["muse", "write_file"]] as const) {
    for (const [named, why] of [
      [{ paths: [{ path: notes }] }, /hook-io.*an entry of its `paths` is no text/u],
      [{ paths: [notes, [notes]] }, /hook-io.*an entry of its `paths` is no text/u],
      [{ file_path: [notes] }, /hook-io.*its `file_path` is no text/u],
      [{ notebook_path: { path: notes } }, /hook-io.*its `notebook_path` is no text/u],
      [{ edits: [{ old_string: "a", new_string: "b", file_path: [notes] }] }, /hook-io.*its `file_path` is no text/u],
      [{ edits: { paths: [{ path: notes }] } }, /hook-io.*an entry of its `paths` is no text/u],
    ] as const) {
      const input = { path: notes, content: "x", ...named };
      const got = verdict(dir, harness, tool, input);
      assert.equal(got.allowed, false, `${tool} ${JSON.stringify(input)} was allowed`);
      assert.match(got.text, why, `${tool} ${JSON.stringify(input)}`);
    }
    // These name nothing, so the path beside them is the call's one name.
    assert.equal(verdict(dir, harness, tool, { path: notes, content: "x", file_path: null, notebook_path: 7, paths: [null, 7, ""] }).allowed, true, tool);
  }
  // With no other name beside it, the call is refused as well.
  const alone = verdict(dir, "claude-code", "Write", { file_path: [notes], content: "x" });
  assert.equal(alone.allowed, false);
  assert.match(alone.text, /hook-io/u);
});

test("a quoted name in a diff is judged as its plain spelling is", () => {
  const dir = store(...HELD);
  const notes = join(dir, "notes.md");
  const removed = (name: string): string => `--- ${name}\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n`;
  // The name as spelled lies outside the write roots, and that class is judged
  // too: this store holds the guarded one alone, so the answer is its own.
  const guarded = store("files.write.guarded: { autonomy: human-only }");
  for (const [at, harness, tool, plain, quoted, answer] of [
    [dir, "hermes", "patch", join(dir, "AGENTS.md"), `"${dir}/\\101GENTS.md"`, /policy\.edit/u],
    [guarded, "hermes", "patch", join(HOME, ".zshrc"), `"${HOME}/.zsh\\162c"`, /files\.write\.guarded/u],
    [dir, "hermes", "patch", "a/notes.md", '"a/\\156otes.md"', /hook-unsupported-execution-context/u],
    [dir, "muse", "write_file", "a/AGENTS.md", '"\\141/\\101GENTS.md"', /policy\.edit/u],
  ] as const) {
    for (const name of [plain, quoted]) {
      const got = verdict(at, harness, tool, { path: join(at, "notes.md"), patch: removed(name) });
      assert.equal(got.allowed, false, name);
      assert.match(got.text, answer, name);
    }
  }
  const unread = verdict(dir, "hermes", "patch", { path: notes, patch: removed(`"${dir}/\\q"`) });
  assert.equal(unread.allowed, false);
  assert.match(unread.text, /hook-io.*cannot unescape/u);
  assert.equal(verdict(dir, "hermes", "patch", { path: notes, patch: removed(`"${dir}/\\156otes.md"`) }).allowed, true);
});

test("on Hermes a relative path under any key is refused, whichever keys are absolute", () => {
  const dir = store();
  const notes = join(dir, "notes.md");
  for (const input of [
    { path: notes, file_path: "notes.md", content: "x" },
    { path: notes, notebook_path: "sub/x.ipynb", content: "x" },
    { path: "notes.md", file_path: notes, content: "x" },
    { path: notes, paths: ["notes.md"], content: "x" },
    { path: notes, paths: "notes.md", content: "x" },
  ]) {
    const got = verdict(dir, "hermes", "write_file", input);
    assert.equal(got.allowed, false, JSON.stringify(input));
    assert.match(got.text, /hook-unsupported-execution-context/u, JSON.stringify(input));
  }
});

// ---------------------------------------------------------------------------
// What an approval is bound to
// ---------------------------------------------------------------------------

const MANUAL_WRITES = "files.write.workspace: { autonomy: manual }";

/** What the one question a call asks records: its headline and the hash of its payload. */
function question(dir: string, harness: Harness, tool: string, toolInput: Record<string, unknown>): { summary: unknown; bound: unknown } {
  const got = verdict(dir, harness, tool, toolInput, ["--timeout", "1ms", "--interval", "1ms", "--harness-cap", "300s"]);
  assert.equal(got.allowed, false);
  const asked = readFileSync(join(dir, ".approval", "log", "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { event: string; payload?: Record<string, unknown> })
    .filter((record) => record.event === "approval.requested");
  assert.equal(asked.length, 1, got.text);
  return { summary: asked[0]?.payload?.["summary"], bound: asked[0]?.payload?.["payload_hash"] };
}

/** The payload hash of the question one call asks under a manual workspace write. */
function boundHash(harness: Harness, tool: string, toolInput: (notes: string) => Record<string, unknown>): { notes: string; bound: unknown } {
  const dir = store(MANUAL_WRITES);
  const notes = join(dir, "notes.md");
  return { notes, bound: question(dir, harness, tool, toolInput(notes)).bound };
}

const RULE = "protected-path";

/** These calls are bound with their whole input, `description` aside, and with each of their files when they name several. */
function boundWhole(harness: Harness, calls: readonly (readonly [tool: string, input: (notes: string) => Record<string, unknown>])[]): void {
  for (const [tool, change] of calls) {
    const { notes, bound } = boundHash(harness, tool, (at) => ({ ...change(at), description: "why" }));
    const input = change(notes);
    const named = [...new Set([input["file_path"], input["notebook_path"], input["path"]].filter((each) => each !== undefined))];
    assert.equal(bound, payloadHash({ tool, rule: RULE, file: named[0], ...(named.length > 1 ? { files: named } : {}), input }), `${tool} ${JSON.stringify(input)}`);
  }
}

test("a call that carries a patch text, or names more than one file, is bound whole", () => {
  boundWhole("hermes", [
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+c") })],
    ["write_file", (notes) => ({ path: notes, content: "x", patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+c") })],
    ["patch", (notes) => ({ path: notes, file_path: `${notes}.2`, old_string: "a", new_string: "b" })],
    ["write_file", (notes) => ({ path: notes, file_path: `${notes}.2`, content: "x" })],
  ]);
});

test("a call with any key the short form does not show is bound whole, an empty one included", () => {
  boundWhole("hermes", [
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", content: "x" })],
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", content: "" })],
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", patch: "" })],
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", replace_all: "true" })],
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", mode: "replace" })],
    ["patch", (notes) => ({ path: notes, old_string: "a", new_string: "b", made_up: null })],
    ["patch", (notes) => ({ path: notes, content: "x" })],
    ["write_file", (notes) => ({ path: notes, content: "x", contents: "y" })],
    ["write_file", (notes) => ({ path: notes, content: "", contents: "y" })],
    ["write_file", (notes) => ({ path: notes, content: "x", old_string: "" })],
    ["write_file", (notes) => ({ path: notes, old_string: "a", new_string: "b" })],
  ]);
  boundWhole("claude-code", [
    ["NotebookEdit", (notes) => ({ notebook_path: notes, new_source: "x", cell_id: "c1", cell_type: "code", edit_mode: "insert" })],
    ["NotebookEdit", (notes) => ({ notebook_path: notes, content: "x" })],
    ["Write", (notes) => ({ file_path: notes, content: "x", new_source: "y" })],
    ["Edit", (notes) => ({ file_path: notes, old_string: "a", new_string: "b", edit_mode: "delete" })],
    ["MultiEdit", (notes) => ({ file_path: notes, old_string: "a", new_string: "b", edits: [{ old_string: "c", new_string: "d" }] })],
  ]);
});

test("an ordinary edit and an ordinary write keep the short form", () => {
  for (const [harness, tool, key, change, short] of [
    ["hermes", "patch", "path", { old_string: "a", new_string: "b" }, { before: "a", after: "b" }],
    ["hermes", "patch", "path", { old_string: "a", new_string: "", replace_all: true }, { replace_all: true, before: "a", after: "" }],
    ["hermes", "patch", "path", { old_string: "a", new_string: "b", patch: null, replace_all: null }, { before: "a", after: "b" }],
    ["hermes", "write_file", "path", { content: "x" }, { content: "x" }],
    ["hermes", "write_file", "path", { content: "", description: "why" }, { content: "" }],
    ["claude-code", "Edit", "file_path", { old_string: "a", new_string: "b", replace_all: false }, { replace_all: false, before: "a", after: "b" }],
    ["claude-code", "Write", "file_path", { content: "x" }, { content: "x" }],
    ["claude-code", "Write", "file_path", { contents: "x" }, { content: "x" }],
  ] as const) {
    const { notes, bound } = boundHash(harness, tool, (at) => ({ [key]: at, ...change }));
    assert.equal(bound, payloadHash({ tool, rule: RULE, file: notes, ...short }), `${tool} ${JSON.stringify(change)}`);
  }
});

test("a call that reaches the live checkout is introduced by its live file, wherever that is named", () => {
  const ELSEWHERE = "protected-name-elsewhere";
  const outside = join(OUTSIDE, "x.md");
  for (const [order, lead, rule, headline] of [
    [["proposal", "live"], "live", RULE, "patch (2 files named) "],
    [["proposal", "outside", "live"], "live", RULE, "patch (3 files named) "],
    [["outside", "live", "proposal"], "live", RULE, "patch (3 files named) "],
    [["proposal", "live", "organ"], "organ", RULE, "patch (3 files named) "],
    [["proposal", "outside"], "outside", ELSEWHERE, "file named like a policy file, outside this gated checkout: patch (2 files named) "],
  ] as const) {
    const dir = store(MANUAL_WRITES);
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir, env: { ...process.env, HOME, GIT_CONFIG_NOSYSTEM: "1" } }).status, 0);
    const worktree = join(dir, ".claude", "worktrees", "w1");
    mkdirSync(worktree, { recursive: true });
    const files = { proposal: join(worktree, "x.md"), outside, live: join(dir, "notes.md"), organ: join(dir, "AGENTS.md") };
    const named = order.map((each) => files[each]);
    const input = { path: named[0], patch: patch(...named.flatMap((file) => [`*** Update File: ${file}`, "@@", "-a", "+b"])) };
    const asked = question(dir, "hermes", "patch", input);
    assert.equal(asked.bound, payloadHash({ tool: "patch", rule, file: files[lead], files: named, input }), order.join(", "));
    assert.ok(typeof asked.summary === "string" && asked.summary.startsWith(headline), `${order.join(", ")}: ${String(asked.summary)}`);
  }
  // Alone, the same worktree file is a proposal and says so.
  const dir = store(MANUAL_WRITES, "policy.edit: { autonomy: manual }");
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir, env: { ...process.env, HOME, GIT_CONFIG_NOSYSTEM: "1" } }).status, 0);
  mkdirSync(join(dir, ".claude", "worktrees", "w1"), { recursive: true });
  const asked = question(dir, "hermes", "write_file", { path: join(dir, ".claude", "worktrees", "w1", "x.md"), content: "x" });
  assert.match(String(asked.summary), /^branch proposal \(worktree w1\): write_file /u);
});

// ---------------------------------------------------------------------------
// Relative names in a patch text
// ---------------------------------------------------------------------------

test("on Hermes a relative file in any patch header is refused as a relative path is", () => {
  const dir = store();
  const notes = join(dir, "notes.md");
  const plain = verdict(dir, "hermes", "patch", { path: "notes.md", old_string: "a", new_string: "b" });
  assert.match(plain.text, /hook-unsupported-execution-context/u);
  for (const lines of [
    ["*** Update File: notes.md", "@@", "-a", "+b"],
    ["*** Add File: sub/new.md", "+x"],
    ["*** Delete File: ./notes.md"],
    ["*** Delete File: ~/notes.md"],
    [`*** Update File: ${notes}`, "*** Move to: moved.md"],
    ["*** Update File: notes.md", `*** Move to: ${notes}.2`],
    [`*** Move File: ${notes} -> moved.md`],
    [`*** Move File: notes.md -> ${notes}.2`],
    [`*** Update File: ${notes}`, "@@", "-a", "+b", "*** Update File: ../other.md", "@@", "-a", "+b"],
  ]) {
    const got = verdict(dir, "hermes", "patch", { path: notes, patch: patch(...lines) });
    assert.equal(got.allowed, false, lines.join(" | "));
    assert.match(got.text, /hook-unsupported-execution-context/u, lines.join(" | "));
    assert.match(got.text, /path it names is relative/u);
  }
  // A unified diff's prefixed names are relative ones, in each kind of header.
  for (const text of [
    "--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n-a\n+b\n",
    "--- /dev/null\n+++ b/new.md\n@@ -0,0 +1 @@\n+b\n",
    "--- a/notes.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n",
    `--- ${notes}\n+++ b/notes.md\n@@ -1 +1 @@\n-a\n+b\n`,
    "diff --git a/notes.md b/moved.md\nsimilarity index 100%\n",
    "rename from notes.md\nrename to moved.md\n",
  ]) {
    const got = verdict(dir, "hermes", "patch", { path: notes, patch: text });
    assert.equal(got.allowed, false, text);
    assert.match(got.text, /hook-unsupported-execution-context/u, text);
  }
  for (const text of [
    patch(`*** Update File: ${notes}`, "@@", "-a", "+b"),
    patch(`*** Move File: ${notes} -> ${notes}.2`),
    `--- ${notes}\n+++ ${notes}\n@@ -1 +1 @@\n-a\n+b\n`,
    `--- ${notes}\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n`,
  ]) {
    assert.equal(verdict(dir, "hermes", "patch", { path: notes, patch: text }).allowed, true, text);
  }
  // A patch text does not stand in for the `path` the tool is asked to name.
  const unnamed = verdict(dir, "hermes", "patch", { patch: patch(`*** Update File: ${notes}`) });
  assert.match(unnamed.text, /names no path at all/u);
});
