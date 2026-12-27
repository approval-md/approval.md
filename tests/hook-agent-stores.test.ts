/**
 * A write into a Hermes home's `cron/` or `skills/` takes the class of the tool
 * that writes it.
 *
 * `cronjob_manage` is `cron.manage` and `skill_manage` is `skill.manage`. Each
 * write shape the write pass reads (`write_file` onto `cron/jobs.json`, a
 * redirect, a `mv` of the folder) takes the tool's class too, so a policy that
 * asks about or refuses either tool gives the same answer for that write.
 *
 * BESIDE, never in place: every class the call had is still there and still
 * judged, so the strictest rule decides, and a policy that leaves both classes
 * autonomous answers as it did. Both halves are pinned below, the second with
 * the shipped `examples/agent-village/approval-policy.md`.
 *
 * The hook chain runs in process on lines that are never executed, over a
 * scratch home; the end-to-end half spawns the compiled CLI in a scratch store.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { AGENT_STORE_RULE, classifyForHook } from "../src/cli/hook.js";
import { agentStoreClasses } from "../src/core/agent-stores.js";
import { protectedPathClass } from "../src/core/command-class.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const CRON = "cron.manage";
const SKILL = "skill.manage";
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-agent-stores-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** An agent's home: `.hermes` with its folders, and a workspace the shell stands in. */
const HOME = join(scratch, "home");
const H = join(HOME, ".hermes");
const WS = join(scratch, "ws");
for (const dir of ["cron/output", "skills/s1/scripts", "skills/s2", "memories", "profiles/p/cron", "profiles/p/skills"]) mkdirSync(join(H, dir), { recursive: true });
mkdirSync(join(WS, "sub"), { recursive: true });
for (const file of ["cron/jobs.json", "skills/s1/SKILL.md", "skills/s1/scripts/run.js", "skills/s1/scripts/run.py"]) writeFileSync(join(H, file), "x");
writeFileSync(join(WS, "a.txt"), "a");
symlinkSync(join(H, "cron"), join(WS, "to-cron"));
symlinkSync(join(H, "cron", "jobs.json"), join(WS, "to-jobs"));
symlinkSync(H, join(WS, "to-home"));
symlinkSync(join(H, "skills", "s1"), join(WS, "to-skill"));
linkSync(join(H, "cron", "jobs.json"), join(WS, "hard"));

const NAMES = ["HOME", "HERMES_HOME", "APPROVAL_HERMES_HOME", "APPROVAL_AGENT_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"];

/** The classes of one line, with exactly these of the names above set. */
function classes(command: string, env: Record<string, string> = { HOME, APPROVAL_HERMES_HOME: H }, cwd = WS): string[] {
  const saved = NAMES.map((name) => [name, process.env[name]] as const);
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, env);
  try {
    const { result } = classifyForHook(command, [], cwd);
    assert.ok(result.ok, `${command} was refused: ${result.ok ? "" : result.detail}`);
    for (const segment of result.segments) if (segment.rule === AGENT_STORE_RULE) assert.ok(segment.class === CRON || segment.class === SKILL);
    return result.classes;
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** `@` is the store's folder: each line is judged once for `cron/` and once for `skills/`. */
function takesBoth(lines: readonly string[]): void {
  for (const line of lines) {
    for (const [folder, cls, other] of [["cron", CRON, SKILL], ["skills", SKILL, CRON]] as const) {
      const command = line.replaceAll("@", join(H, folder));
      const got = classes(command);
      assert.ok(got.includes(cls), `${command} is not ${cls}: ${got.join(", ")}`);
      assert.ok(!got.includes(other), `${command} is also ${other}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The matcher
// ---------------------------------------------------------------------------

test("the matcher: at or under a store, in any spelling, and nothing beside it", () => {
  for (const [path, want] of [
    ["/h/.hermes/cron", [CRON]],
    ["/h/.hermes/cron/jobs.json", [CRON]],
    ["/h/.hermes/cron/output/j1/x.md", [CRON]],
    ["/h/.hermes/skills/a/SKILL.md", [SKILL]],
    ["/h/.hermes//skills///a/", [SKILL]],
    ["/h/.Hermes/CRON/Jobs.json", [CRON]],
    ["/h/.hermes/workspace/../cron/jobs.json", [CRON]],
    ["/h/.hermes/profiles/p/cron/jobs.json", [CRON]],
    [".hermes/skills/a", [SKILL]],
    ["/h/.hermes/cr*/jobs.json", [CRON]],
    ["/h/.hermes/*/x", [CRON, SKILL]],
    ["/h/.hermes", []],
    ["/h/.hermes/cronx/jobs.json", []],
    ["/h/.hermes/skills.md", []],
    ["/h/.hermes/workspace/cron/jobs.json", []],
    ["/h/.hermes/cron/../memories/m.md", []],
    ["/h/hermes/cron/jobs.json", []],
    ["/h/*/cron/jobs.json", []],
    ["cron/jobs.json", []],
  ] as const) {
    assert.deepEqual(agentStoreClasses(path), want, path);
  }
});

test("the matcher: what reaches everything below a path reaches the stores below it", () => {
  const known = { homes: ["/data/agent"], folders: [{ path: "/srv/shared-skills", cls: SKILL }] } as const;
  for (const [path, want] of [
    ["/h/.hermes", [CRON, SKILL]],
    ["/h/.hermes/profiles", [CRON, SKILL]],
    ["/h/.hermes/profiles/p", [CRON, SKILL]],
    ["/data", [CRON, SKILL]],
    ["/data/agent", [CRON, SKILL]],
    ["/srv", [SKILL]],
    ["/h/.hermes/memories", []],
    ["/h", []],
    ["/data/other", []],
  ] as const) {
    assert.deepEqual(agentStoreClasses(path, true, known), want, path);
  }
  assert.deepEqual(agentStoreClasses("/data/agent/cron/jobs.json", false, known), [CRON]);
  assert.deepEqual(agentStoreClasses("/srv/shared-skills/a/SKILL.md", false, known), [SKILL]);
  assert.deepEqual(agentStoreClasses("/data", false, known), []);
});

test("neither store is a protected path: no attestation, CI guard or read rule moves", () => {
  assert.equal(protectedPathClass("/h/.hermes/cron/jobs.json", []), null);
  assert.equal(protectedPathClass("/h/.hermes/skills/a/SKILL.md", []), null);
  assert.equal(protectedPathClass("/h/.hermes/scripts/job.sh", []), CRON);
});

// ---------------------------------------------------------------------------
// Every write shape
// ---------------------------------------------------------------------------

test("every write shape into a store takes its class", () => {
  takesBoth([
    "echo x > @/jobs.json",
    "echo x >> @/jobs.json",
    "echo x >| @/jobs.json",
    "echo x &> @/jobs.json",
    "cat > @/jobs.json <<'EOF'\n{}\nEOF",
    "echo x | tee -a @/jobs.json",
    "cp a.txt @/jobs.json",
    "cp a.txt @/",
    "cp -t @ a.txt",
    "cp -r a.txt @",
    "mv a.txt @/jobs.json",
    "ln -s a.txt @/jobs.json",
    "rm @/jobs.json",
    "rm -rf @",
    "rmdir @",
    "touch @/jobs.json",
    "truncate -s 0 @/jobs.json",
    "mkdir -p @/n",
    "chmod 644 @/jobs.json",
    "chmod -R 000 @",
    "sed -i s/a/b/ @/jobs.json",
    "sed -i '' s/a/b/ @/jobs.json",
    "sed -n 'w @/jobs.json' a.txt",
    "find @ -delete",
    "find a.txt -fprint @/jobs.json",
    "sort -o @/jobs.json a.txt",
    "tar -xf a.tar -C @",
    "rsync -a a.txt @/",
    "curl -o @/jobs.json https://example.com/a",
    "wget -P @ https://example.com/a",
    "git clone https://example.com/r @/r",
    "git checkout -- @/jobs.json",
    "git log --output=@/jobs.json",
    "npm install --prefix @",
    "npx prettier --write @/jobs.json",
    "gh release download -D @",
    "sh -c 'echo x > @/jobs.json'",
  ]);
});

test("a write from inside a store, or through a cd to it, takes its class", () => {
  takesBoth([
    "cd @ && echo x > jobs.json",
    "cd @/.. && cd $PWD; cd @ && rm -f jobs.json",
    "(cd @; echo x > jobs.json)",
    "cd @ && curl -O https://example.com/a",
    "cd @ && git pull",
    "cd @ && git commit -am x",
    "cd @ && npm install",
  ]);
  for (const [folder, cls] of [["cron", CRON], ["skills", SKILL]] as const) {
    assert.ok(classes("echo x > jobs.json", undefined, join(H, folder)).includes(cls));
    assert.ok(classes(`echo x > ../${folder}/jobs.json`, undefined, join(H, "memories")).includes(cls));
  }
});

// ---------------------------------------------------------------------------
// Ways round
// ---------------------------------------------------------------------------

test("another spelling of the path is the same path", () => {
  for (const command of [
    `echo x > ${H}/memories/../cron/jobs.json`,
    `echo x > ${H}//cron///jobs.json`,
    `rm -rf ${H}/cron/`,
    `echo x > ${H}/CRON/Jobs.json`,
    `echo x > ${HOME}/.Hermes/cron/jobs.json`,
    "echo x > ~/.hermes/cron/jobs.json",
    "echo x > $HOME/.hermes/cron/jobs.json",
    'echo x > "$HERMES_HOME/cron/jobs.json"',
    'echo x > "${HERMES_HOME}/cron/jobs.json"',
    "echo x > ~someone/.hermes/cron/jobs.json",
    `echo x > ${H}/cr*/jobs.json`,
    `echo x > ${H}/{cron,memories}/x`,
    `F=${H}/cron/jobs.json; echo x > $F`,
    `D=${H}/cron; echo x > "$D/jobs.json"`,
    `echo x > \${D:-${H}/cron/jobs.json}`,
    `echo x > ${H}/$D/jobs.json`,
    `echo x > ${H}/$(echo cron)/jobs.json`,
    `echo x > ${H}/profiles/p/cron/jobs.json`,
  ]) {
    assert.ok(classes(command).includes(CRON), command);
  }
});

test("a link into a store, and making one, takes its class", () => {
  for (const [command, cls] of [
    ["echo x > to-cron/jobs.json", CRON],
    ["echo x > to-jobs", CRON],
    ["echo x > to-home/cron/jobs.json", CRON],
    ["echo x > to-c*/jobs.json", CRON],
    ["cd to-cron && echo x > jobs.json", CRON],
    ["sed -i s/a/b/ to-skill/SKILL.md", SKILL],
    [`ln -s ${H}/cron k`, CRON],
    [`ln ${H}/cron/jobs.json k`, CRON],
    [`cp -l ${H}/cron/jobs.json k`, CRON],
    [`cp -al ${H} k`, SKILL],
    ["ln -s ../../home/.hermes/cron/jobs.json sub/k", CRON],
  ] as const) {
    assert.ok(classes(command).includes(cls), command);
  }
});

test("moving, replacing or removing a store, or a folder above it, takes its class", () => {
  takesBoth(["mv @ @.old", "mv @ /tmp/x", "mv new @", "ln -sfn new @"]);
  for (const command of [
    `rm -rf ${H}`,
    "rm -rf ~/.hermes",
    `mv ${H} /tmp/h`,
    `cp -r backup/. ${H}`,
    `rsync -a backup/ ${H}/`,
    `tar -xf a.tar -C ${H}`,
    `chmod -R 000 ${H}`,
    `find ${H} -name jobs.json -delete`,
    `rm -rf ${H}/profiles`,
    `rm -rf ${H}/profiles/p`,
    `cd ${H} && git pull`,
  ]) {
    const got = classes(command);
    assert.ok(got.includes(CRON) && got.includes(SKILL), `${command}: ${got.join(", ")}`);
  }
  assert.ok(classes(`cp -r cron ${H}/`).includes(CRON));
});

test("a home of any name, and the agent's home beside the hook's own, are known", () => {
  const alt = join(scratch, "alt");
  mkdirSync(join(alt, "cron"), { recursive: true });
  const shared = join(scratch, "shared-skills");
  mkdirSync(shared);
  symlinkSync(shared, join(alt, "skills"));
  for (const env of [{ HOME, APPROVAL_HERMES_HOME: alt }, { HOME, HERMES_HOME: alt }]) {
    assert.ok(classes(`echo x > ${alt}/cron/jobs.json`, env).includes(CRON));
    assert.ok(classes('echo x > "$HERMES_HOME/cron/jobs.json"', env).includes(CRON));
    // The store is a link: the folder it points at is the store.
    assert.ok(classes(`echo x > ${shared}/a/SKILL.md`, env).includes(SKILL));
    const all = classes(`rm -rf ${alt}`, env);
    assert.ok(all.includes(CRON) && all.includes(SKILL));
  }
  assert.ok(!classes(`echo x > ${alt}/cron/jobs.json`).includes(CRON), "a folder nobody named as a home is ordinary");
  // No home named at all, HOME named, and the agent's home under a hook of another user.
  for (const env of [{ HOME }, { HOME: "/var/empty" }, { HOME: "/var/empty", APPROVAL_AGENT_HOME: HOME }]) {
    assert.ok(classes(`echo x > ${H}/cron/jobs.json`, env as Record<string, string>).includes(CRON));
    assert.ok(classes("echo x > to-cron/jobs.json", env as Record<string, string>).includes(CRON));
  }
});

// ---------------------------------------------------------------------------
// What does not move
// ---------------------------------------------------------------------------

test("reads, copies out, running a script and ordinary writes keep their classes", () => {
  for (const [command, want] of [
    [`cat ${H}/cron/jobs.json`, ["read.shell"]],
    [`ls ${H}/skills`, ["read.shell"]],
    [`grep -r foo ${H}/skills`, ["read.shell"]],
    [`jq . ${H}/cron/jobs.json`, ["read.shell"]],
    [`cat ${H}/skills/s1/SKILL.md > notes.txt`, ["files.write.workspace"]],
    [`cp ${H}/skills/s1/SKILL.md b.md`, ["files.delete.out_of_scope"]],
    [`node ${H}/skills/s1/scripts/run.js`, ["exec.local"]],
    [`python3 ${H}/skills/s1/scripts/run.py --city Paris`, ["exec.local"]],
    [`cd ${H}/skills/s1 && node scripts/run.js`, ["read.shell", "files.write.workspace"]],
    [`echo x > ${H}/memories/m.md`, ["files.write.workspace"]],
    ["echo x > cron/jobs.json", ["files.write.workspace"]],
    ["mkdir -p skills/a && echo x > skills/a/SKILL.md", ["files.write.workspace"]],
    ["git add . && git commit -m x", ["vcs.commit.branch"]],
    ["npm install", ["deps.install"]],
  ] as const) {
    assert.deepEqual(classes(command), want, command);
  }
});

test("a class the call already had is still there: the stricter rule still decides", () => {
  for (const [command, kept, cls] of [
    // `files.write.guarded` has a manual floor no policy lifts.
    [`echo x > ${H}/skills/$NAME`, "files.write.guarded", SKILL],
    // `policy.core`: the home's organs.
    [`cp a.txt ${H}/skills/a ${H}/hooks/x`, "policy.core", null],
    [`rm -rf ${H}`, "policy.core", SKILL],
    // An agent-instruction file inside a skill.
    [`echo x > ${H}/skills/s1/AGENTS.md`, "policy.edit", SKILL],
    [`rm -rf ${H}/skills/s1`, "files.delete.out_of_scope", SKILL],
    [`python3 ${H}/skills/s1/scripts/run.py ${H}/cron/jobs.json`, "exec.local", CRON],
    [`python3 ${H}/skills/s1/scripts/run.py ${H}/skills/s2/SKILL.md`, "exec.local", SKILL],
    [`echo x > ${H}/scripts/../cron/jobs.json`, CRON, CRON],
  ] as const) {
    const got = classes(command);
    assert.ok(got.includes(kept), `${command} lost ${kept}: ${got.join(", ")}`);
    if (cls !== null) assert.ok(got.includes(cls), `${command} is not ${cls}: ${got.join(", ")}`);
  }
});

test("a program may write any word it is handed: only the script it runs is left out", () => {
  const run = `python3 ${H}/skills/s1/scripts/run.py`;
  const cron = join(H, "cron");
  for (const [command, cwd, cls] of [
    // A bare name, in every spelling of an argument, from where the shell stands.
    [`${run} jobs.json`, cron, CRON],
    [`${run} --out=jobs.json`, cron, CRON],
    [`${run} -ojobs.json`, cron, CRON],
    [`${run} "$F"`, cron, CRON],
    [`cd ${cron} && ${run} jobs.json`, WS, CRON],
    [`cd ${cron} && node ${WS}/x.js jobs.json`, WS, CRON],
    // An operand's value, and a path only part of which can be read.
    [`node x.js out=${cron}/jobs.json`, WS, CRON],
    [`${run} out=${cron}/jobs.json`, WS, CRON],
    [`${run} $F/jobs.json`, H, CRON],
    [`${run} ${H}/$D/jobs.json`, WS, CRON],
    // Nothing exempts a skill's files, its own among them.
    [`${run} ${H}/skills/s1/SKILL.md`, WS, SKILL],
    [`${run} ${H}/skills/s2/scripts/run.py`, WS, SKILL],
    [`node ${WS}/x.js ${H}/skills/s2/scripts/run.js`, WS, SKILL],
    // node's script is its first word; after an option, any word may be written.
    [`node -r ${H}/skills/s1/scripts/run.js x.js`, WS, SKILL],
    // The script named again is a word it is handed.
    [`${run} ${H}/skills/s1/scripts/run.py`, WS, SKILL],
    // A message is a word like any other, as it is for `scripts/`.
    ['git commit -m "edit ~/.hermes/skills/a"', WS, SKILL],
  ] as const) {
    assert.ok(classes(command, undefined, cwd).includes(cls), command);
  }
});

test("stated limits: a hard link made elsewhere, and code this text cannot read", () => {
  // A hard link has no spelling of its own to resolve; making one is judged above.
  assert.ok(!classes("echo x > hard").includes(CRON));
  // Inline code is refused outright, so nothing runs unread.
  for (const command of [`python3 -c "open('${H}/cron/jobs.json','w')"`, `node -e "require('fs').writeFileSync('${H}/cron/jobs.json','')"`]) {
    const { result } = classifyForHook(command, [], WS);
    assert.equal(result.ok, false, command);
  }
});

// ---------------------------------------------------------------------------
// End to end: the policy's answer for the tool is the answer for the file
// ---------------------------------------------------------------------------

function runCli(args: string[], cwd: string, input = "", env: Record<string, string> = {}): { code: number; stdout: string; stderr: string } {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [...NAMES.filter((each) => each !== "HOME"), "APPROVAL_HUMAN"]) delete childEnv[name];
  const run = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env: { ...childEnv, ...env }, input });
  assert.equal(run.error, undefined, String(run.error));
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

let counter = 0;
/** A scratch store under an attested policy, with an agent's home inside it. */
function store(policy: string): string {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  for (const folder of ["cron", "skills/a", "memories"]) mkdirSync(join(dir, ".hermes", folder), { recursive: true });
  writeFileSync(join(dir, ".hermes", "cron", "jobs.json"), "{}\n");
  symlinkSync(join(dir, ".hermes", "cron", "jobs.json"), join(dir, "linked.json"));
  writeFileSync(join(dir, "APPROVAL.md"), policy, "utf8");
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

function verdict(dir: string, harness: string, tool: string, toolInput: Record<string, unknown>): { allowed: boolean; text: string } {
  const run = runCli(
    ["hook", harness, "--as", `agent:${harness}`],
    dir,
    JSON.stringify({ hook_event_name: harness === "hermes" ? "pre_tool_call" : "PreToolUse", session_id: "s", tool_use_id: `t-${String(Math.random()).slice(2)}`, turn_id: "u", cwd: dir, model: "m", permission_mode: "default", profile: "default", extra: {}, tool_name: tool, tool_input: toolInput }),
    { APPROVAL_HERMES_HOME: join(dir, ".hermes") },
  );
  return { allowed: harness === "hermes" ? run.stdout.trim() === "{}" && run.code === 0 : !/deny/u.test(run.stdout) && run.code === 0, text: `${run.stdout}${run.stderr}` };
}

const REFUSING = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: autonomous",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
  "classes:",
  "  cron.manage: { autonomy: human-only }",
  "  skill.manage: { autonomy: human-only }",
  "```",
  "",
].join("\n");

const fileCalls = (dir: string): Array<[tool: string, input: Record<string, unknown>, cls: string]> => {
  const h = join(dir, ".hermes");
  return [
    ["write_file", { path: join(h, "cron", "jobs.json"), content: "{}" }, CRON],
    ["write_file", { path: join(h, "memories", "..", "cron", "jobs.json"), content: "{}" }, CRON],
    ["write_file", { path: join(h, "CRON", "jobs.json"), content: "{}" }, CRON],
    ["write_file", { path: join(dir, "linked.json"), content: "{}" }, CRON],
    ["write_file", { path: join(h, "skills", "a", "SKILL.md"), content: "x" }, SKILL],
    ["patch", { path: join(h, "cron", "jobs.json"), old_string: "{", new_string: "[" }, CRON],
    ["patch", { path: join(h, "skills", "a", "SKILL.md"), old_string: "x", new_string: "y" }, SKILL],
    ["write_file", { file_path: join(dir, "notes.md"), path: join(h, "cron", "jobs.json"), content: "{}" }, CRON],
    // A patch text names its own files, whatever `path` says.
    ["patch", { path: join(dir, "notes.md"), mode: "patch", patch: `*** Begin Patch\n*** Update File: ${join(h, "cron", "jobs.json")}\n@@\n-a\n+b\n*** End Patch` }, CRON],
    ["terminal", { command: `echo '{}' > ${join(h, "cron", "jobs.json")}`, workdir: dir }, CRON],
    ["terminal", { command: "mv skills skills.old", workdir: h }, SKILL],
  ];
};

test("with cron.manage and skill.manage refused, the file route is refused as the tool is", () => {
  const dir = store(REFUSING);
  for (const [tool, input] of [["cronjob_manage", { action: "create", schedule: "0 * * * *" }], ["skill_manage", { action: "create", name: "s" }]] as const) {
    assert.equal(verdict(dir, "hermes", tool, input).allowed, false, tool);
  }
  for (const [tool, input, cls] of fileCalls(dir)) {
    const got = verdict(dir, "hermes", tool, input);
    assert.equal(got.allowed, false, `${tool} ${JSON.stringify(input)} was allowed`);
    assert.ok(got.text.includes(cls), `${tool} was not refused under ${cls}: ${got.text}`);
  }
  for (const [tool, input] of [
    ["write_file", { path: join(dir, ".hermes", "memories", "m.md"), content: "x" }],
    ["write_file", { path: join(dir, "notes.md"), content: "x" }],
    ["read_file", { path: join(dir, ".hermes", "cron", "jobs.json") }],
    ["terminal", { command: `cat ${join(dir, ".hermes", "cron", "jobs.json")}`, workdir: dir }],
  ] as const) {
    const got = verdict(dir, "hermes", tool, input);
    assert.equal(got.allowed, true, `${tool} ${JSON.stringify(input)}: ${got.text}`);
  }
});

test("a file tool's second path, and every file its patch text names, takes the store's class", () => {
  const dir = store(REFUSING);
  const notes = join(dir, "notes.md");
  const jobs = join(dir, ".hermes", "cron", "jobs.json");
  const patch = (...lines: string[]): string => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
  for (const input of [
    { file_path: notes, path: jobs, content: "x" },
    { path: notes, paths: [notes, jobs], content: "x" },
    { path: notes, patch: patch(`*** Update File: ${notes}`, `*** Move to: ${jobs}`) },
    { path: notes, patch: patch(`*** Move File: ${notes} -> ${jobs}`) },
    { path: notes, old_string: "a", new_string: "b", patch: patch(`*** Delete File: ${jobs}`) },
  ]) {
    const got = verdict(dir, "hermes", "patch", input);
    assert.equal(got.allowed, false, JSON.stringify(input));
    assert.ok(got.text.includes(CRON), `${JSON.stringify(input)}: ${got.text}`);
  }
  // A relative name may start in the home. Hermes's is refused for being
  // relative; on a harness that places it, it takes the store's class.
  const relative = { path: notes, patch: patch("*** Update File: cron/jobs.json") };
  const unplaced = verdict(dir, "hermes", "patch", relative);
  assert.equal(unplaced.allowed, false);
  assert.match(unplaced.text, /hook-unsupported-execution-context/u);
  const placed = verdict(dir, "muse", "write_file", relative);
  assert.equal(placed.allowed, false);
  assert.ok(placed.text.includes(CRON), placed.text);
  assert.equal(verdict(dir, "hermes", "patch", { path: notes, patch: patch(`*** Update File: ${notes}`, "@@", "-a", "+b") }).allowed, true);
});

test("under the shipped Agent Village policy both classes are autonomous, so every one of these is still allowed", () => {
  const policy = readFileSync(join(REPO_ROOT, "examples", "agent-village", "approval-policy.md"), "utf8").replace('"<telegram_user_id>"', '"12345678"');
  const dir = store(policy);
  for (const [tool, input] of fileCalls(dir)) {
    const got = verdict(dir, "hermes", tool, input);
    assert.equal(got.allowed, true, `${tool} ${JSON.stringify(input)}: ${got.text}`);
  }
});

test("a Codex patch into a store takes its class", () => {
  const dir = store(REFUSING);
  const patch = (path: string): Record<string, unknown> => ({ command: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch\n` });
  for (const [path, cls] of [[".hermes/cron/new.json", CRON], [".hermes/skills/b/SKILL.md", SKILL]] as const) {
    const got = verdict(dir, "codex", "apply_patch", patch(path));
    assert.equal(got.allowed, false, path);
    assert.ok(got.text.includes(cls), got.text);
  }
  const plain = verdict(dir, "codex", "apply_patch", patch("notes.md"));
  assert.equal(plain.allowed, true, plain.text);
});
