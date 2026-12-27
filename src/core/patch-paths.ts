/**
 * Every path a patch text names.
 *
 * A file tool may carry its change as a patch text beside its path keys. The
 * hook judges each file such a call names, so this reads the names off the
 * text's file headers: the file of each add, update and delete, and both sides
 * of each move, rename or copy.
 *
 * It is a reader of names and no parser. `apply-patch.ts` parses the one exact
 * envelope Codex sends and refuses every other text; the grammar of a patch
 * tool elsewhere is that tool's own and may be looser. So a header is read in
 * any spacing and case, and where a text can be read two ways both names are
 * returned: a name git quotes is given as spelled and with its escapes read. A
 * name too many can only make a verdict stricter.
 *

 * Reading is bounded, because the hook answers inside its harness's time: the
 * text, each header line and the count of names have a cap, and a text past one
 * is not read at all ({@link PatchNames}). The work is one pass over the lines.
 *
 * Pure text: the caller resolves each name and decides what a relative one is.
 */

/**
 * The longest patch text read, in UTF-16 units: 1 Mi, several times what one
 * model reply can hold, so an agent's own patch does not meet it.
 */
export const PATCH_TEXT_MAX = 1_048_576;
/**
 * The longest header line: two paths of Linux's `PATH_MAX` (4,096 bytes, and
 * macOS's is 1,024) with room for the words around them. A longer one names no
 * file a kernel opens.
 */
export const PATCH_HEADER_MAX = 2 * 4_096 + 128;
/**
 * The most names taken: each costs the caller several disk lookups, and a git
 * diff names a file up to three ways, so this is a change of about 170 files.
 */
export const PATCH_NAMES_MAX = 512;
/** The most places one header line is split at (an arrow, or where git's second name can start). */
export const PATCH_SPLITS_MAX = 8;

/** The names a text gives, or why it was not read: it is past a cap, or quotes a name that cannot be unescaped. */
export type PatchNames = { ok: true; paths: string[] } | { ok: false; why: string };

/** White space as a header may carry it, the control characters some regex engines count included. */
const SPACE = "[\\s\\x1c-\\x1f\\x85]";
const ONE_SPACE = new RegExp(`^${SPACE}$`, "u");

const FILE_HEADER = new RegExp(
  `^\\*{3}${SPACE}*(?:(Add|Create|Update|Delete|Remove|Move|Rename|Copy)${SPACE}+File|(?:Move|Rename|Copy)${SPACE}+(?:to|from))${SPACE}*:(.*)$`,
  "isu",
);
/** The verbs whose one header can name two files, `<from> -> <to>`. */
const TWO_SIDED = /^(?:move|rename|copy)$/iu;
/** Every character some line reader ends a line at, beside `\n`. */
// oxlint-disable-next-line no-control-regex
const ANY_LINE_END = /\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/u;
const GIT_SIDE = /^(?:rename|copy) (?:from|to) (.+)$/su;

/** `text` from its first character that is not white space. */
function fromFirstWord(text: string): string {
  let start = 0;
  while (start < text.length && ONE_SPACE.test(text[start] as string)) start += 1;
  return text.slice(start);
}

/** `text` without the white space at either end: one step per character dropped. */
function trimmed(text: string): string {
  const head = fromFirstWord(text);
  let end = head.length;
  while (end > 0 && ONE_SPACE.test(head[end - 1] as string)) end -= 1;
  return head.slice(0, end);
}

/** Where `text` is split at `mark`, or `null` past {@link PATCH_SPLITS_MAX}. */
function splits(text: string, mark: RegExp): { left: string; right: string }[] | null {
  const out: { left: string; right: string }[] = [];
  for (const { 0: found, index } of text.matchAll(mark)) {
    if (out.length === PATCH_SPLITS_MAX) return null;
    out.push({ left: trimmed(text.slice(0, index)), right: trimmed(text.slice(index + found.length)) });
  }
  return out;
}

/**
 * The names one header gives. A move's are its two sides, the text whole when
 * it has no arrow. Another verb's is the text whole, and a spaced arrow in it
 * is read as two sides as well.
 */
function headerNames(verb: string, text: string): string[] | null {
  const moves = TWO_SIDED.test(verb);
  const at = splits(text, moves ? /->/gu : /\s->\s/gu);
  if (at === null) return null;
  const both = at.flatMap(({ left, right }) => [left, right]);
  return moves && both.length > 0 ? both : [text, ...both];
}

/** A name in a unified diff, and without git's `a/` or `b/` as well: none for `/dev/null`. */
function bareNames(name: string): string[] {
  if (name === "/dev/null") return [];
  return /^[ab]\/./su.test(name) ? [name, name.slice(2)] : [name];
}

/** {@link bareNames} of a name as spelled: no timestamp, no quotes around it, its escapes kept. */
const spelledNames = (raw: string): string[] => bareNames(trimmed(raw.split("\t", 1)[0] as string).replace(/^"(.*)"$/su, "$1"));

/** The bytes of git's one-letter escapes. */
const ESCAPES: ReadonlyMap<string, number> = new Map([["a", 7], ["b", 8], ["t", 9], ["n", 10], ["v", 11], ["f", 12], ["r", 13], ['"', 34], ["\\", 92]]);

/**
 * The name git's C-style quotes hold at the start of `text`, and what follows
 * them. An octal escape is one byte of a UTF-8 name. `null` when the quotes do
 * not close, an escape is not one git writes, or the bytes are no path.
 */
function unquoted(text: string): { name: string; rest: string } | null {
  const bytes: Buffer[] = [];
  let run = 1;
  for (let at = 1; at < text.length; at += 1) {
    if (text[at] !== '"' && text[at] !== "\\") continue;
    bytes.push(Buffer.from(text.slice(run, at)));
    if (text[at] === '"') {
      try {
        const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(bytes));
        return name.includes("\0") ? null : { name, rest: text.slice(at + 1) };
      } catch {
        return null;
      }
    }
    const octal = /^[0-3][0-7]{2}$/u.test(text.slice(at + 1, at + 4));
    const byte = octal ? Number.parseInt(text.slice(at + 1, at + 4), 8) : ESCAPES.get(text[at + 1] ?? "");
    if (byte === undefined) return null;
    bytes.push(Buffer.of(byte));
    at += octal ? 3 : 1;
    run = at + 1;
  }
  return null;
}

/** The names one side of a unified diff gives: as spelled and, in quotes, unescaped as well. `null` when it cannot be unescaped. */
function unifiedNames(raw: string): string[] | null {
  const text = fromFirstWord(raw);
  if (!text.startsWith('"')) return spelledNames(text);
  const quoted = unquoted(text);
  return quoted === null ? null : [...spelledNames(text), ...bareNames(quoted.name)];
}

/** Both names of a `diff --git` header: split at each place its second name can start, and where its quotes say. */
function gitHeaderNames(raw: string): string[] | null {
  const text = fromFirstWord(raw);
  const at = splits(text, / (?="|b\/|\/)/gu);
  if (at === null) return null;
  const spelled = at.flatMap(({ left, right }) => [...spelledNames(left), ...spelledNames(right)]);
  const first = text.startsWith('"') ? unquoted(text) : { name: "", rest: text.includes(' "') ? text.slice(text.indexOf(' "')) : "" };
  const second = first === null ? null : unifiedNames(first.rest);
  return first === null || second === null ? null : [...spelled, ...bareNames(first.name), ...second];
}

/**
 * The names the header at `lines[at]` gives: none when the line is no header,
 * `null` when it is one past a cap or quotes a name that cannot be unescaped. What a line opens with is tested first, so
 * only a header is measured or matched.
 */
function namesAt(lines: readonly string[], at: number): string[] | null {
  const line = lines[at] as string;
  const word = fromFirstWord(line);
  if (word.startsWith("***")) {
    if (word.length > PATCH_HEADER_MAX) return null;
    const header = FILE_HEADER.exec(word);
    return header === null ? [] : headerNames(header[1] ?? "", trimmed(header[2] as string));
  }
  if (line.startsWith("diff --git ")) return line.length > PATCH_HEADER_MAX ? null : gitHeaderNames(line.slice("diff --git ".length));
  if (line.startsWith("rename ") || line.startsWith("copy ")) {
    if (line.length > PATCH_HEADER_MAX) return null;
    return unifiedNames(GIT_SIDE.exec(line)?.[1] ?? "");
  }
  // A `---` line is a header only with its `+++` and a hunk under it: alone it
  // is a removed line that began with `--`.
  const next = lines[at + 1] ?? "";
  if (line.startsWith("--- ") && next.startsWith("+++ ") && (lines[at + 2] ?? "").startsWith("@@")) {
    if (Math.max(line.length, next.length) > PATCH_HEADER_MAX) return null;
    const [old, now] = [unifiedNames(line.slice(4)), unifiedNames(next.slice(4))];
    return old === null || now === null ? null : [...old, ...now];
  }
  return [];
}

/** The paths `text`'s file headers name, each once, in order; or that it is past a cap. */
export function patchTextPaths(text: string): PatchNames {
  if (text.length > PATCH_TEXT_MAX) return { ok: false, why: `it is longer than ${String(PATCH_TEXT_MAX)} characters` };
  const found = new Set<string>();
  for (const lines of [text.split("\n"), text.split(ANY_LINE_END)]) {
    for (let at = 0; at < lines.length; at += 1) {
      const names = namesAt(lines, at);
      if (names === null) return { ok: false, why: `a file header in it is longer than ${String(PATCH_HEADER_MAX)} characters, can be split in more than ${String(PATCH_SPLITS_MAX)} places, or quotes a name this hook cannot unescape` };
      for (const name of names) if (name !== "") found.add(name);
      if (found.size > PATCH_NAMES_MAX) return { ok: false, why: `it names more than ${String(PATCH_NAMES_MAX)} files` };
    }
  }
  return { ok: true, paths: [...found] };
}
