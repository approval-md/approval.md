/**
 * The drift guard of the inert landings (PR #732): the copy reader leaves out
 * a landing whose every component is inert (`inertLandingPair`), and that is
 * sound only while no protection rule turns on such a name. The list of names
 * those rules read is kept by hand beside `INERT_COMPONENT`. This test does
 * not trust it: it HARVESTS its names from the classifier's own text, so a
 * rule added later that names a dotless component as a literal is sampled
 * here without anyone listing it, and turns this test red until the inert
 * test learns the name.
 *
 * The harvest reads, as text, the built `command-class.js` and `name-fold.js`
 * beside this test (the code that runs) and, where the checkout has them, the
 * `.ts` sources: every string literal on one line (single, double and
 * template, its `${…}` cut out; {@link literalsOf} keeps every piece between
 * quotes, so a quote in a comment cannot hide a literal), and the
 * alternatives of every regular-expression literal it can split simply. Each literal gives itself, each `/`-separated and
 * whitespace-separated piece, each piece without its leading dots (`claude`,
 * `github`, `npmrc`), and each of those as written, in lower case and in
 * upper case.
 *
 * Each harvested name N that the inert test calls inert in a position is held
 * there to no class, in both name readings, from `protectedPathClass` and
 * from the organ-destination reading: as the last segment (`d/N`), a middle
 * one (`d/N/x`), the first (`N/x`) and deep (`a/b/N/c/x`), and beside a `.`
 * component, which the copy reader treats as dropped (`./N`, `d/./N`,
 * `./d/N/x`), under no entries and under each protected set of the inert
 * test; and a seeded sample of pairs `N1/N2`. Each landing is read as the
 * scans read it: the organ reading takes it as written, and the protected
 * scan takes it with `.` and empty components dropped (`lexicalParts`); it is
 * also held as written there, the stricter test.
 *
 * What it cannot see: a rule that builds the name it compares from other
 * strings at run time (a concatenation, a `slice`, a computed table key); a
 * string literal that spans lines (a multi-line template); a
 * rule in a file it does not read (the protected-path tier reads only these
 * two); a pattern it cannot split (a character class, a quantified group:
 * `^settings` is split, `[a-z]+rc` is not); and a rule that turns on a
 * component only beside another component that is not inert (that pair is
 * not left out, so it needs no guard).
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  inertLandingPair,
  organDestinationOfLanding,
  protectedPathClassReadings,
  type ProtectedPathEntry,
} from "../src/core/command-class.js";
import { withNamesAsSpelled } from "../src/core/name-fold.js";

/** The sources the protected-path tier and the organ reading live in: built (always) and as written (where present). */
const SOURCES: readonly URL[] = [
  new URL("../src/core/command-class.js", import.meta.url),
  new URL("../src/core/name-fold.js", import.meta.url),
  new URL("../../src/core/command-class.ts", import.meta.url),
  new URL("../../src/core/name-fold.ts", import.meta.url),
];

/** The protected sets of the inert test, and none. */
const POLICIES: readonly (readonly ProtectedPathEntry[])[] = [
  [],
  [{ path: ".github/workflows/", class: "policy.edit.ci" }, "design/"],
  ["SPEC.md", "design/"],
  ["Design/", { path: "Docs/", class: "policy.edit.docs" }],
  ["w1/", "docs/README.md", "file", { path: "d1/w1", class: "policy.edit.x" }],
];

/** How many `N1/N2` pairs are sampled, and the seed that picks them. */
const PAIRS = 4000;
const SEED = 732;

/**
 * Every string literal, and every simply split regular-expression alternative, in `text`.
 *
 * Not a tokenizer: a quote in a comment (`main's`, a backticked name) would
 * put a tokenizer out of step and hide the literals after it (a first version
 * of this test missed a rule that way). So each line is cut at every `"`, at
 * every `'` and at every backtick, each kind on its own, and EVERY piece is
 * kept: each literal on one line is one of the pieces, and the other pieces
 * are code, which only adds names that are checked like the rest. A
 * template's `${…}` is cut out too.
 */
export function literalsOf(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    for (const quote of ['"', "'", "`"]) {
      if (!line.includes(quote)) continue;
      for (const piece of line.split(quote)) {
        for (const part of piece.split(/\$\{[^}]*\}/u)) out.push(part.replace(/\\(.)/gu, "$1"));
      }
    }
  }
  // A regular-expression literal where an expression may start; its body cut
  // at every `|`, group bracket, anchor and quantifier.
  const patterns = /(?:^|[(,=:!&|?[{;]|\breturn)\s*\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/[dgimsuyv]*/gmu;
  for (const match of text.matchAll(patterns)) {
    const body = (match[1] as string).replace(/\(\?(?:[:=!]|<[=!]|<[A-Za-z]+>)/gu, "|").replace(/\{\d+(?:,\d*)?\}/gu, "");
    for (const piece of body.split(/[|()^$?*+]/u)) out.push(piece.replace(/\\(.)/gu, "$1"));
  }
  return out;
}

/** The names a literal stands for: itself, its pieces, each without leading dots, each in three cases. */
export function namesOf(literal: string): string[] {
  const pieces = new Set<string>([literal]);
  for (const piece of literal.split(/[/\s]+/u)) pieces.add(piece);
  // A name added while the set is walked is walked too; it opens with no dot, so it adds nothing more.
  for (const piece of pieces) if (piece.startsWith(".")) pieces.add(piece.replace(/^\.+/u, ""));
  const out = new Set<string>();
  for (const piece of pieces) {
    if (piece.length === 0 || piece.length > 64 || piece.includes("/")) continue;
    out.add(piece);
    out.add(piece.toLowerCase());
    out.add(piece.toUpperCase());
  }
  return [...out];
}

function harvest(): string[] {
  const names = new Set<string>();
  let read = 0;
  for (const source of SOURCES) {
    if (!existsSync(source)) continue;
    read += 1;
    for (const literal of literalsOf(readFileSync(source, "utf8"))) for (const name of namesOf(literal)) names.add(name);
  }
  assert.ok(read >= 2, "the built classifier is read");
  return [...names].sort();
}

/** Every class the landing `<into>/<name>` takes, in both readings, from both scans; checked only where the copy reader leaves it out. */
function classesOfLeftOut(into: string, name: string, protectedPaths: readonly ProtectedPathEntry[]): string[] | null {
  if (!inertLandingPair(into, name, protectedPaths)) return null;
  const path = `${into}/${name}`;
  // As the protected scan reads a landing: `.` and empty components dropped, a leading `/` kept.
  const parts = path.split("/").filter((part) => part.length > 0 && part !== ".");
  const normalised = (path.startsWith("/") ? "/" : "") + parts.join("/");
  const found: (string | null)[] = [
    ...protectedPathClassReadings(path, protectedPaths),
    ...withNamesAsSpelled(() => protectedPathClassReadings(path, protectedPaths)),
    ...protectedPathClassReadings(normalised, protectedPaths),
    ...withNamesAsSpelled(() => protectedPathClassReadings(normalised, protectedPaths)),
    organDestinationOfLanding(path),
    withNamesAsSpelled(() => organDestinationOfLanding(path)),
  ];
  return found.filter((cls): cls is string => cls !== null);
}

test("the harvest reads the classifier's own names: the guarded ones are found, and none it leaves out takes a class", () => {
  const names = harvest();
  // The harvest finds the names the hand list was made from, without being told them.
  for (const known of ["approval", "claude", "github", "npmrc", "workflows", "settings.json", "hooks.json", "APPROVAL.md", "config.yaml", "hermes-agent"]) {
    assert.ok(names.includes(known), `harvested ${known}`);
  }
  const failures: string[] = [];
  let checked = 0;
  const hold = (into: string, name: string, protectedPaths: readonly ProtectedPathEntry[]): void => {
    const classes = classesOfLeftOut(into, name, protectedPaths);
    if (classes === null) return;
    checked += 1;
    if (classes.length > 0 && failures.length < 25) failures.push(`${into}/${name} under ${JSON.stringify(protectedPaths)}: ${classes.join(",")}`);
  };
  for (const protectedPaths of POLICIES) {
    for (const name of names) {
      hold("d", name, protectedPaths); // the last segment
      hold(`d/${name}`, "x", protectedPaths); // a middle segment
      hold(name, "x", protectedPaths); // the first segment
      hold(`a/b/${name}/c`, "x", protectedPaths); // deep
      hold(".", name, protectedPaths); // `./N`
      hold("d/.", name, protectedPaths); // `d/./N`
      hold(`./d/${name}`, "x", protectedPaths); // `./d/N/x`
    }
  }
  // Pairs, seeded: each name beside another as directory and name.
  let seed = SEED;
  const next = (): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed;
  };
  for (let count = 0; count < PAIRS; count += 1) {
    const first = names[next() % names.length] as string;
    const second = names[next() % names.length] as string;
    hold(first, second, POLICIES[next() % POLICIES.length] as readonly ProtectedPathEntry[]);
  }
  console.log(`# harvest: ${String(names.length)} names, ${String(checked)} left-out landings checked, ${String(failures.length)} with a class`);
  assert.deepEqual(failures, [], "a landing the copy reader leaves out takes a class: the inert test must learn that name");
  assert.ok(checked > 10_000, `${String(checked)} landings checked`);
});

test("the harvest splits literals and patterns as it says, and a quote in a comment does not hide what follows", () => {
  const found = literalsOf(`const a = ".claude/settings.json"; const b = /^(?:hooks|agents)\\.json$/u;`);
  for (const each of [".claude/settings.json", "hooks", "agents", ".json"]) assert.ok(found.includes(each), each);
  // A backtick and an apostrophe in a comment, then a rule on the next lines.
  const after = literalsOf("// main's `x\n  if (last === \"deploy.yml\") return `a${b}c`;\n  if (s === 'secrets') return 1;");
  for (const each of ["deploy.yml", "secrets", "a", "c"]) assert.ok(after.includes(each), each);
  assert.deepEqual(namesOf(".npmrc").sort(), [".NPMRC", ".npmrc", "NPMRC", "npmrc"]);
});
