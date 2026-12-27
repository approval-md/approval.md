/**
 * What a search or size command's own argv proves it reads: `grep`, `rg`,
 * `find`, `du`, `tree`.
 *
 * A search that names no path reads the directory it runs in, so the hook
 * judges that directory unless the argv PROVES otherwise. The proof is an
 * allowlist: every option is one listed here, spelled whole, and every word is
 * one the shell hands over as it is written. An option left out of a table
 * (an unknown one, an abbreviation, one that reads its paths or patterns from
 * a file, one that follows links, one whose meaning differs between the GNU,
 * BSD and BusyBox tools) proves nothing, and the working directory is judged.
 *
 * Pure: no disk, no environment.
 */

import type { CommandSegmentShape } from "../core/command-class.js";

/** What {@link searchArgv} proves. */
export interface SearchArgv {
  /** Does the command walk the directories it is handed? `false` for a plain `grep`. */
  readonly walks: boolean;
  /** The arguments that are patterns, by index: text the tool matches, never a path it opens. */
  readonly patterns: readonly number[];
  /** The arguments that are paths, by index. Empty only for a search of its own stdin. */
  readonly paths: readonly number[];
}

interface OptionTable {
  /** Short options that take no value. */
  readonly flags: string;
  /** Short options whose value is a number or a word, glued or the next word. */
  readonly values: string;
  readonly longFlags: ReadonlySet<string>;
  /** Long options that take a value, as `--name=value` or the next word. */
  readonly longValues: ReadonlySet<string>;
  /** Long options whose optional value comes only as `--name=value`. */
  readonly longOptional: ReadonlySet<string>;
}

const GREP: OptionTable = {
  flags: "EFGPHILabchilnoqsvwxrR",
  values: "eABCm",
  longFlags: new Set([
    "--recursive", "--ignore-case", "--line-number", "--files-with-matches", "--files-without-match", "--count",
    "--invert-match", "--word-regexp", "--line-regexp", "--fixed-strings", "--extended-regexp", "--perl-regexp",
    "--basic-regexp", "--only-matching", "--with-filename", "--no-filename", "--quiet", "--silent", "--no-messages",
    "--text",
  ]),
  longValues: new Set([
    "--regexp", "--include", "--exclude", "--exclude-dir", "--max-count", "--after-context", "--before-context",
  ]),
  longOptional: new Set(["--color", "--colour"]),
};

const RG: OptionTable = {
  flags: "FHINSUchilnoqsuvwx",
  values: "eABCmgtTMdj",
  longFlags: new Set([
    "--files", "--hidden", "--no-ignore", "--ignore-case", "--smart-case", "--case-sensitive", "--line-number",
    "--no-line-number", "--fixed-strings", "--files-with-matches", "--files-without-match", "--count", "--no-heading",
    "--heading", "--with-filename", "--no-filename", "--json", "--text", "--word-regexp", "--line-regexp",
    "--invert-match", "--multiline", "--only-matching", "--vimgrep", "--unrestricted", "--quiet", "--no-config",
  ]),
  longValues: new Set([
    "--regexp", "--glob", "--iglob", "--type", "--type-not", "--max-count", "--max-depth", "--after-context",
    "--before-context", "--context", "--max-columns", "--sort", "--color", "--threads",
  ]),
  longOptional: new Set(),
};

const DU: OptionTable = {
  flags: "achkmsx",
  values: "d",
  longFlags: new Set(["--all", "--summarize", "--human-readable", "--apparent-size", "--total", "--si", "--one-file-system"]),
  longValues: new Set(["--max-depth", "--exclude"]),
  longOptional: new Set(),
};

const TREE: OptionTable = {
  flags: "adfiCDhspugtrn",
  values: "LIP",
  longFlags: new Set(["--dirsfirst", "--noreport", "--du", "--prune"]),
  longValues: new Set(),
  longOptional: new Set(),
};

/** `find`'s primaries that neither run a program, write, nor read a path list, with how many words each takes. */
const FIND_PRIMARIES: ReadonlyMap<string, number> = new Map([
  ["-name", 1], ["-iname", 1], ["-path", 1], ["-ipath", 1], ["-wholename", 1], ["-type", 1], ["-mtime", 1],
  ["-mmin", 1], ["-ctime", 1], ["-cmin", 1], ["-atime", 1], ["-amin", 1], ["-size", 1], ["-maxdepth", 1],
  ["-mindepth", 1], ["-newer", 1], ["-perm", 1], ["-user", 1], ["-group", 1],
  ["-empty", 0], ["-print", 0], ["-print0", 0], ["-prune", 0], ["-not", 0], ["!", 0], ["-a", 0], ["-and", 0],
  ["-o", 0], ["-or", 0], ["(", 0], [")", 0],
]);

/** The directories the system's own tools are in; any other spelled path may be another program. */
const SYSTEM_BINS: ReadonlySet<string> = new Set(["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]);

type Word = "written" | "home" | "pattern" | "one" | "open";

/**
 * What the shell makes of argument `at`:
 *
 * - `written`: exactly the text the lexer read;
 * - `home`: a path below `~`, `$HOME` or `$HERMES_HOME`, nothing else expanded;
 * - `pattern`: a glob or brace word that opens with a literal character other
 *   than `-`, so no word it becomes is an option;
 * - `one`: a quoted word the shell still changes, always one word and never an
 *   option;
 * - `open`: anything else. It may become an option, several words, or none.
 */
function wordKind(shape: CommandSegmentShape, at: number): Word {
  const text = shape.args[at] as string;
  const facts = shape.argFlags[at];
  if (facts === undefined || facts.substituted || text.length === 0) return "open";
  if (facts.exact === true) return /^[=~]/u.test(text) || /[\n\r]/u.test(text) ? "open" : "written";
  const rest = text.replace(/^(?:~|\$HOME|\$\{HOME\}|\$HERMES_HOME|\$\{HERMES_HOME\})(?=\/|$)/u, "");
  if (rest !== text && !facts.expands && !/[$`*?[\]{}~^#()\\]/u.test(rest)) return "home";
  if (facts.splits || /^[-$`=~*?[{(\\+@!^#]/u.test(text) || text.includes("`")) return "open";
  if (facts.expands) return text.includes("$") ? "open" : "pattern";
  return "one";
}

/** Commands that change how the shell reads the words of a later one (an alias, an exported option variable). */
const SHELL_STATE_BINS: ReadonlySet<string> = new Set([
  "alias", "unalias", "export", "unset", "set", "shopt", "setopt", "unsetopt", "emulate", "source", ".", "eval", "declare",
  "typeset", "readonly", "local", "read", "function", "builtin", "command", "hash", "enable", "trap", "exec",
]);

/** Commands that neither run a program, change the shell, nor put a link or a tree on the disk. */
const STEADY_BINS: ReadonlySet<string> = new Set([
  "cd", "echo", "printf", "cat", "true", "false", ":", "test", "[", "sleep", "date", "head", "tail", "grep", "rg",
  "find", "du", "tree", "sort", "uniq", "wc", "jq", "cut", "tr", "ls", "pwd", "basename", "dirname", "realpath",
  "readlink", "stat", "file", "diff", "cmp", "seq", "nl", "column", "rev", "tac", "paste", "comm", "touch", "tee",
  "mkdir", "curl",
]);

/**
 * May the rest of the line change what a search in it reads? `shell`: a
 * segment may change the shell's reading of the words. `disk`: a segment may
 * put a link or a tree where a named path is, after the hook has looked.
 */
export function lineChanges(shapes: readonly CommandSegmentShape[]): { shell: boolean; disk: boolean } {
  const bins = shapes.map((shape) => shape.bin);
  return {
    shell: bins.some((bin) => bin === null || SHELL_STATE_BINS.has(bin)),
    disk: shapes.some((shape) => shape.bin === null || !STEADY_BINS.has(shape.bin) || shape.substitutions.length > 0),
  };
}

/**
 * What the argv of `shape` proves, or `null` when it proves nothing (or the
 * command is none of the five).
 */
export function searchArgv(shape: CommandSegmentShape): SearchArgv | null {
  const written = shape.bin;
  if (written === null || shape.assignments.length > 0) return null;
  const slash = written.lastIndexOf("/");
  if (slash !== -1 && !SYSTEM_BINS.has(written.slice(0, slash))) return null;
  switch (written.slice(slash + 1)) {
    case "grep":
      return readOptions(shape, GREP, "grep");
    case "rg":
      return readOptions(shape, RG, "rg");
    case "du":
      return readOptions(shape, DU, "names");
    case "tree":
      return readOptions(shape, TREE, "names");
    case "find":
      return readFind(shape);
    default:
      return null;
  }
}

/** Is argument `at` proven to be one path (or, for a search that does not walk, paths)? */
function namesPath(shape: CommandSegmentShape, at: number, walks: boolean): boolean {
  const kind = wordKind(shape, at);
  // A glob may match nothing and vanish (nullglob): a walk is then left with
  // no path, and a search that does not walk reads its stdin.
  if (kind === "written") return !/[*?[\]{}()^#~<>|]/u.test(shape.args[at] as string);
  return kind === "home" || (kind === "pattern" && !walks);
}

function readOptions(shape: CommandSegmentShape, table: OptionTable, tool: "grep" | "rg" | "names"): SearchArgv | null {
  const { args } = shape;
  const operands: number[] = [];
  const patterns: number[] = [];
  let recursive = tool !== "grep";
  let patternGiven = tool === "names";
  let ended = false;
  // An option's own value: any single word the shell hands over whole.
  const value = (at: number): boolean => {
    const kind = at < args.length ? wordKind(shape, at) : "open";
    return kind === "written" || kind === "one";
  };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (ended || !arg.startsWith("-")) {
      operands.push(at);
      continue;
    }
    if (wordKind(shape, at) !== "written" && !/^--(?:include|exclude|exclude-dir|glob|iglob)=[^$`]*$/u.test(arg)) return null;
    if (arg === "-") return null;
    if (arg === "--") {
      ended = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (name === "--regexp" || name === "--files") patternGiven = true;
      if (name === "--recursive") recursive = true;
      if (equals === -1 ? table.longFlags.has(name) || table.longOptional.has(name) : table.longOptional.has(name)) continue;
      if (!table.longValues.has(name)) return null;
      if (equals !== -1) continue;
      at += 1;
      if (!value(at)) return null;
      if (name === "--regexp") patterns.push(at);
      continue;
    }
    for (let index = 1; index < arg.length; index += 1) {
      const letter = arg[index] as string;
      if (table.flags.includes(letter)) {
        // `-R` follows the links it meets, and where they lead is not in the argv.
        if (tool === "grep" && letter === "R") return null;
        if (tool === "grep" && letter === "r") recursive = true;
        continue;
      }
      if (!table.values.includes(letter)) return null;
      if (letter === "e") patternGiven = true;
      if (index === arg.length - 1) {
        at += 1;
        if (!value(at)) return null;
        if (letter === "e") patterns.push(at);
      } else if (letter !== "e" && !/^\d+$/u.test(arg.slice(index + 1))) {
        return null;
      }
      break;
    }
  }
  if (!patternGiven) {
    const pattern = operands.shift();
    if (pattern === undefined || !value(pattern)) return null;
    patterns.push(pattern);
  }
  if (!operands.every((at) => namesPath(shape, at, recursive))) return null;
  if (recursive && operands.length === 0) return null;
  return { walks: recursive, patterns, paths: operands };
}

function readFind(shape: CommandSegmentShape): SearchArgv | null {
  const { args } = shape;
  const paths: number[] = [];
  const patterns: number[] = [];
  let at = 0;
  while (at < args.length && (args[at] === "-H" || args[at] === "-P" || args[at] === "-E")) at += 1;
  for (; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (/^[-(!)]/u.test(arg)) break;
    if (!namesPath(shape, at, true)) return null;
    paths.push(at);
  }
  if (paths.length === 0) return null;
  for (; at < args.length; at += 1) {
    if (wordKind(shape, at) !== "written") return null;
    const words = FIND_PRIMARIES.get(args[at] as string);
    if (words === undefined) return null;
    for (let taken = 0; taken < words; taken += 1) {
      at += 1;
      const kind = at < args.length ? wordKind(shape, at) : "open";
      if (kind !== "written" && kind !== "one") return null;
      // `-newer` opens nothing, but its word is a path.
      if (args[at - 1] !== "-newer") patterns.push(at);
    }
  }
  return { walks: true, patterns, paths };
}
