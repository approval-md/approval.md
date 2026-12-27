/**
 * The two stores a Hermes agent's own tools write, read off a path.
 *
 * Hermes keeps its scheduled jobs in `<home>/cron/` and its skills in
 * `<home>/skills/`, and gives the agent a tool for each: `cronjob_manage`
 * (`cron.manage`) and `skill_manage` (`skill.manage`). A write the hook sees
 * land in a store takes the tool's class too, so a policy that asks about or
 * refuses the tool gives the same answer for that write.
 *
 * ## Beside, never in place
 *
 * `scripts/`, the row this follows (`HERMES_SCHEDULED_SCRIPT_CLASS` in
 * `command-class.ts`), is answered by `protectedPathClass`, whose class takes
 * the PLACE of the one the call had. These two are reported BESIDE it, because
 * both stores are ordinary ground today: in place of it, `rm -rf
 * ~/.hermes/skills/x` would lose `files.delete.out_of_scope`, a file in a
 * skill named `CLAUDE.md` would lose `policy.edit`, and running a skill's
 * script would stop being `exec.local`. A gate judges every class of a call
 * and the strictest decision answers, so a class beside can only tighten, and
 * a policy that leaves both classes autonomous answers exactly as it did.
 *
 * It is not a protected path either: no attestation, no CI guard and no
 * read rule reads this file.
 *
 * ## What is matched
 *
 * The whole of `cron/`, not `jobs.json` alone: the folder also holds the
 * scheduler's lock and each job's output, which a later job can be given as
 * its context, and a rule for the folder needs no list of names to keep true.
 * The whole of `skills/`. Both under a profile's home (`profiles/<p>/`) too.
 *
 * Pure text over the path it is given: the caller resolves `~`, variables,
 * `..`, symlinks and patterns first, and hands over the homes it knows. Names
 * compare folded ({@link foldFileName}) on every platform, as the guarded names
 * do: a case-insensitive volume opens `.Hermes/Cron` as the store.
 */

import { globPattern } from "./glob-match.js";
import { foldFileName } from "./name-fold.js";

export type AgentStoreClass = "cron.manage" | "skill.manage";

/** Each store's folder under a home, and the class of the tool that writes it. */
export const AGENT_STORES: Readonly<Record<"cron" | "skills", AgentStoreClass>> = {
  cron: "cron.manage",
  skills: "skill.manage",
};

const STORE_FOLDERS = Object.entries(AGENT_STORES) as [keyof typeof AGENT_STORES, AgentStoreClass][];
const EVERY_STORE: readonly AgentStoreClass[] = STORE_FOLDERS.map(([, cls]) => cls);

/**
 * Where the caller knows a store to be, beside the `.hermes` segment every path
 * is read for: homes with another name, and the folders a store resolves to.
 * Absolute paths.
 */
export interface KnownStores {
  homes: readonly string[];
  folders: readonly { path: string; cls: AgentStoreClass }[];
}

export const NO_KNOWN_STORES: KnownStores = { homes: [], folders: [] };

/** A path's segments, folded, `.` and empty ones dropped and `..` resolved by text. */
function segmentsOf(path: string): string[] {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      out.pop();
      continue;
    }
    out.push(foldFileName(segment));
  }
  return out;
}

/** Is `segment` this folder's name, or a pattern that can match it? */
function names(segment: string, folder: string): boolean {
  if (segment === folder) return true;
  // A leading dot is matched by a literal one only, as the shell matches it.
  if (!/[*?[]/u.test(segment) || (folder.startsWith(".") && !segment.startsWith("."))) return false;
  return globPattern(segment).test(folder);
}

/** The stores a path takes from its tail below a home. */
function tailClasses(tail: readonly string[], above: boolean): readonly AgentStoreClass[] {
  const own = (rest: readonly string[]): readonly AgentStoreClass[] => {
    const first = rest[0];
    // The home itself: only what reaches below a path reaches a store there.
    if (first === undefined) return above ? EVERY_STORE : [];
    return STORE_FOLDERS.filter(([folder]) => names(first, folder)).map(([, cls]) => cls);
  };
  const first = tail[0];
  if (first === undefined || !names(first, "profiles")) return own(tail);
  // `profiles` alone holds every profile's home.
  return [...own(tail), ...(tail.length === 1 ? (above ? EVERY_STORE : []) : own(tail.slice(2)))];
}

/**
 * The classes a write at `path` takes from the stores it reaches: none for a
 * path outside both.
 *
 * `above` is for an act that reaches everything under the path (a delete, a
 * move away, a tree written there): then a path ABOVE a store reaches it as
 * well (`rm -rf ~/.hermes/profiles/p`, `mv ~ x` where the home is known).
 */
export function agentStoreClasses(path: string, above = false, known: KnownStores = NO_KNOWN_STORES): AgentStoreClass[] {
  const segments = segmentsOf(path);
  const found = new Set<AgentStoreClass>();
  const add = (classes: readonly AgentStoreClass[]): void => {
    for (const cls of classes) found.add(cls);
  };
  for (let index = 0; index < segments.length; index += 1) {
    if (names(segments[index] as string, ".hermes")) add(tailClasses(segments.slice(index + 1), above));
  }
  /** `segments` below `folder`, `null` when it is not at or under it. */
  const below = (folder: readonly string[]): string[] | null =>
    folder.length <= segments.length && folder.every((segment, at) => names(segments[at] as string, segment)) ? segments.slice(folder.length) : null;
  const over = (folder: readonly string[]): boolean =>
    above && segments.length < folder.length && segments.every((segment, at) => names(segment, folder[at] as string));
  if (path.startsWith("/")) {
    for (const home of known.homes) {
      const folder = segmentsOf(home);
      const tail = below(folder);
      if (tail !== null) add(tailClasses(tail, above));
      else if (over(folder)) add(EVERY_STORE);
    }
    for (const { path: at, cls } of known.folders) {
      const folder = segmentsOf(at);
      if (below(folder) !== null || over(folder)) add([cls]);
    }
  }
  return EVERY_STORE.filter((cls) => found.has(cls));
}
