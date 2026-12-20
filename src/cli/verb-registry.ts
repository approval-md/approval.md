/**
 * The verb registry: ONE structured description of the CLI surface, for every
 * machine that has to consume it.
 *
 * SPEC.md §10.1 makes the CLI the primary interface for humans and agents, and
 * §10.5 gives the optional MCP wrapper "the same verbs as tools", sharing the
 * CLI's code paths. Two surfaces publishing the same contract from two hand-kept
 * lists is two surfaces that drift, so both read this one: `approval
 * instructions --schemas` prints it verbatim, and an MCP server maps it into
 * tool descriptions and input schemas without re-deriving anything.
 *
 * **This file restates; it does not replace.** Each `purpose` is a one-paragraph
 * agent-facing summary of what the verb's own `--help` says at length, and
 * `src/cli/help.ts` remains the authority on prose. A verb whose help text and
 * whose registry entry disagree is a defect in this file.
 *
 * **The schemas are the frozen shapes, written down.** The `--json` outputs are
 * frozen public API (see `exit-codes.ts` and every `--help`), and the existing
 * CLI suites pin them with `deepEqual` on whole objects. `output` here is the
 * same commitment in JSON Schema form, and `tests/cli-instructions.test.ts`
 * pins it in both directions: every schema must compile under the repo's Ajv
 * setup, and real `--json` output captured from a live CLI run must validate
 * against it. A shape change without a schema change fails there; a schema
 * change without a shape change fails the `deepEqual` suites.
 *
 * **`human_only` is a safety marker, not a convenience flag.** It means: this
 * verb records or establishes a human's authority, and an MCP wrapper MUST NOT
 * publish it as a tool an agent can call. The runtime enforces the human-only
 * verbs itself (in the CLI layer, again in core, again in the event schema);
 * this marker exists so a wrapper does not offer an agent a door the runtime
 * will only slam.
 */

/** A JSON Schema document, carried opaquely. Validated by Ajv, never by us. */
export type JsonSchema = { readonly [key: string]: unknown };

/** One exit code and what it means for this verb. */
export interface ExitCodeMeaning {
  readonly code: number;
  readonly meaning: string;
}

/** Everything a machine needs to call one verb and read its answer. */
export interface VerbSpec {
  /** The top-level verb, exactly as it appears in `main.ts`'s dispatch. */
  readonly name: string;
  /** The subcommand path under it, when there is one ("verify", "telegram listen"). */
  readonly subcommand?: string;
  /** One paragraph, agent-facing: what this verb is for and what it does not do. */
  readonly purpose: string;
  /**
   * True when the verb records or establishes a human's authority. An MCP
   * wrapper MUST NOT expose these as agent-callable tools.
   */
  readonly human_only: boolean;
  /** Why, for the cases where the answer needed an argument rather than a lookup. */
  readonly human_only_note?: string;
  /**
   * True for a verb only a hosted operator runs, which the agent-facing guide
   * leaves out: `approval instructions`, its `--json` and its `--schemas` print
   * {@link AGENT_GUIDE_VERBS}, and MCP answers a call to it as an unknown tool.
   * Its existence is itself something an agent must not read (the study withdraw
   * would tell an agent in a study that a study team can pull its cards). It is
   * always also `human_only`; `--help` and docs/cli-reference.md keep it.
   */
  readonly operator_only?: true;
  /** Positional arguments, flags, and (where a verb takes one) the trailing argv. */
  readonly input: JsonSchema;
  /** The `--json` SUCCESS shape, or null for a verb that emits no single object. */
  readonly output: JsonSchema | null;
  /** The `--json` failure shape. Shared: every verb answers failures the same way. */
  readonly error: JsonSchema;
  /** The exit codes this verb can produce, with this verb's meaning for each. */
  readonly exit_codes: readonly ExitCodeMeaning[];
}

// ---------------------------------------------------------------------------
// Schema building blocks
// ---------------------------------------------------------------------------

const STRING: JsonSchema = { type: "string" };
const BOOLEAN: JsonSchema = { type: "boolean" };
const INTEGER: JsonSchema = { type: "integer" };
const NUMBER: JsonSchema = { type: "number" };
const SHA256: JsonSchema = { type: "string", pattern: "^[0-9a-f]{64}$" };

/**
 * A USD amount as the log holds it since APRV-121: a canonical decimal string.
 *
 * The `--json` surface reports what the record says, so it reports the same
 * spelling. A consumer that wants arithmetic parses it, which is the one thing
 * a decimal string makes unambiguous across languages.
 *
 * The pattern is spelled out rather than imported: this module is deliberately
 * free of runtime imports so that the frozen output shapes are readable as
 * data. `tests/money.test.ts` asserts it is character-for-character the
 * `USD_STRING_PATTERN` of `core/money.ts`, so the copy cannot drift.
 */
const USD_AMOUNT: JsonSchema = {
  type: "string",
  pattern: "^(0|[1-9][0-9]*)(\\.[0-9]{0,5}[1-9])?$",
};

/**
 * `anyOf` rather than a union `type`, deliberately: the repo's Ajv runs
 * `strict: true`, which refuses union types unless `allowUnionTypes` is set,
 * and relaxing a strict flag to make a schema compile is the wrong trade.
 */
function nullable(schema: JsonSchema): JsonSchema {
  return { anyOf: [schema, { type: "null" }] };
}

function object(
  properties: Record<string, JsonSchema>,
  required: readonly string[],
): JsonSchema {
  return {
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
  };
}

/** An object whose keys are not enumerated here (a log record, a policy rule). */
const OPEN_OBJECT: JsonSchema = { type: "object" };

const arrayOf = (items: JsonSchema): JsonSchema => ({ type: "array", items });

/**
 * One refusal family in `approval status` (APRV-376): how many records the log
 * carries, and the newest few of them, newest first.
 *
 * `code` is the surface's own refusal code, copied verbatim from the record, and
 * it is spelled here as a plain string rather than an enum on purpose. The two
 * closed vocabularies live at the write boundary (`schema/event.schema.json`) and
 * in `core/decision-refusal.ts` and `core/gesture-refusal.ts`; a third copy in a
 * REPORT schema would refuse to describe a log it was older than, which is the
 * wrong failure direction for a field that authorizes nothing.
 *
 * `sender` is the account the gesture arrived from, when the record carries one,
 * in the form the record carries it: `hashed` marks APRV-370's keyed digest, and
 * it is present only when the record says so.
 */
const REFUSAL_FAMILY: JsonSchema = object(
  {
    count: INTEGER,
    recent: arrayOf(
      object(
        {
          seq: INTEGER,
          code: STRING,
          sender: object({ channel: STRING, id: STRING, hashed: BOOLEAN }, ["channel", "id"]),
        },
        ["seq", "code"],
      ),
    ),
  },
  ["count", "recent"],
);

/**
 * Positional arguments, named in order. `items: false` closes the tail: an
 * unexpected argument is a usage error in the CLI and is one here too.
 */
function positionals(
  names: readonly { readonly name: string; readonly description: string }[],
  requiredCount: number,
): JsonSchema {
  return {
    type: "array",
    prefixItems: names.map((entry) => ({
      type: "string",
      title: entry.name,
      description: entry.description,
    })),
    items: false,
    minItems: requiredCount,
    maxItems: names.length,
  };
}

const NO_POSITIONALS: JsonSchema = { type: "array", maxItems: 0 };

/** The argv after `--`, for the verbs that take one. */
const TRAILING: JsonSchema = {
  type: "array",
  items: STRING,
  minItems: 1,
  description: "everything after the first `--`, passed through untouched",
};

/**
 * Path-typed flags, by the input schema they belong to (APRV-421).
 *
 * A flag declared `"path"` PUBLISHES as an ordinary `{"type":"string"}` — the
 * wire contract is unchanged and no consumer sees a new keyword — while the
 * registry retains the fact that its value NAMES A FILE. `approval serve`
 * reads that through {@link pathFlagsOf} to confine such a value to the store
 * the server was started for, so a flag added to this file tomorrow is
 * confined on the day it appears rather than on the day somebody remembers to
 * add it to a list kept somewhere else.
 *
 * A WeakMap keyed by the schema object, rather than a field on {@link VerbSpec},
 * because `input()` returns that schema and all hundred-odd call sites would
 * otherwise have to change to carry a second value.
 */
const PATH_FLAGS_BY_INPUT = new WeakMap<JsonSchema, readonly string[]>();

/** The flags of `spec` whose value names a filesystem path. */
export function pathFlagsOf(spec: VerbSpec): readonly string[] {
  return PATH_FLAGS_BY_INPUT.get(spec.input) ?? [];
}

/**
 * Flags are `string | boolean` (see `args.ts`); nothing else can be parsed.
 * `path` is a `string` the registry knows more about — see above.
 */
function input(parts: {
  positionals?: JsonSchema;
  flags: Record<string, "string" | "boolean" | "path">;
  trailing?: JsonSchema;
}): JsonSchema {
  const flagProperties: Record<string, JsonSchema> = {};
  const pathFlags: string[] = [];
  for (const [flag, kind] of Object.entries(parts.flags)) {
    if (kind === "path") pathFlags.push(flag);
    flagProperties[flag] = kind === "boolean" ? BOOLEAN : STRING;
  }
  const properties: Record<string, JsonSchema> = {
    positionals: parts.positionals ?? NO_POSITIONALS,
    flags: {
      type: "object",
      properties: flagProperties,
      required: [],
      additionalProperties: false,
    },
  };
  if (parts.trailing !== undefined) properties["trailing"] = parts.trailing;
  const schema: JsonSchema = {
    type: "object",
    properties,
    required: [],
    additionalProperties: false,
  };
  PATH_FLAGS_BY_INPUT.set(schema, pathFlags);
  return schema;
}

/** Flags every command accepts. */
const HELP_FLAGS = { "--help": "boolean", "-h": "boolean" } as const;
const JSON_FLAG = { "--json": "boolean" } as const;
const LOG_FLAG = { "--log": "path" } as const;
const POLICY_FLAGS = { "--policy": "path", "--dir": "path" } as const;
const AS_FLAG = { "--as": "string" } as const;

/**
 * The shared failure shape. Usage and I/O failures print
 * `{"error":{"code","message"}}`; a gate refusal prints the same object with
 * `ok:false` beside it and refusal-specific detail inside `error`. Both forms
 * go to stderr, and both are one object per invocation.
 */
export const ERROR_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    ok: { const: false },
    error: {
      type: "object",
      properties: {
        code: STRING,
        message: STRING,
      },
      required: ["code", "message"],
      additionalProperties: true,
    },
  },
  required: ["error"],
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// Exit codes
// ---------------------------------------------------------------------------

const OK = { code: 0, meaning: "success" } as const;
const INTEGRITY = {
  code: 1,
  meaning:
    "integrity failure, or a GATE REFUSAL: the command was well-formed and the runtime said no",
} as const;
const USAGE = { code: 2, meaning: "usage error" } as const;
const TORN = { code: 3, meaning: "torn tail (the log's final line is unterminated)" } as const;
const IO = { code: 4, meaning: "I/O error; never reported as corruption" } as const;

/** The frozen 0–4 table, as it applies to most verbs. */
const BASE_EXIT_CODES: readonly ExitCodeMeaning[] = [OK, INTEGRITY, USAGE, TORN, IO];

/** Read-only verbs that cannot refuse: 0, 2 and 4 only. */
const READ_ONLY_EXIT_CODES: readonly ExitCodeMeaning[] = [OK, USAGE, IO];

// ---------------------------------------------------------------------------
// Shared output fragments
// ---------------------------------------------------------------------------

const HEAD = nullable(
  object({ seq: INTEGER, hash: SHA256 }, ["seq", "hash"]),
);

/** A stored log record. `event.schema.json` is the authority on its contents. */
const RECORD: JsonSchema = {
  type: "object",
  properties: {
    seq: INTEGER,
    ts: STRING,
    event: STRING,
    actor: STRING,
    hash: SHA256,
    alg: STRING,
    prev: nullable(SHA256),
  },
  required: ["seq", "ts", "event", "actor", "hash", "alg", "prev"],
  additionalProperties: true,
};

/**
 * The policy resolution answer, shared by `policy check` and `policy test`.
 *
 * They are one command under two names (SPEC.md §10.1 lists both), so they get
 * one schema object: an alias that could drift from its original is not an
 * alias.
 */
const POLICY_RESOLUTION_OUTPUT: JsonSchema = object(
  {
    class: STRING,
    reversible: nullable(BOOLEAN),
    outcome: object(
      {
        // APRV-185 adds `human-only`, the one enforced level for which no
        // request, grant, token or run exists: `approval policy explain` is
        // where an agent learns that before it tries.
        autonomy: { enum: ["autonomous", "supervised", "manual", "human-only"] },
        // APRV-127. These three say how a supervised class is supervised. An
        // agent that wants to know whether a prompt is possible reads
        // `supervision`.
        declaredAutonomy: {
          enum: [
            "autonomous",
            "supervised",
            "supervised-live",
            "supervised-retro",
            "manual",
            "human-only",
          ],
        },
        supervision: nullable({ enum: ["live", "retro"] }),
        liveRate: nullable(NUMBER),
        approvers: nullable(arrayOf(STRING)),
        limits: nullable(OPEN_OBJECT),
        allowIrreversible: BOOLEAN,
      },
      [
        "autonomy",
        "declaredAutonomy",
        "supervision",
        "liveRate",
        "approvers",
        "limits",
        "allowIrreversible",
      ],
    ),
    // `inherited` since APRV-266: a `policy.edit` sub-class the policy declares
    // no rule for, decided by the `policy.edit` line it is a sub-class of.
    provenance: { enum: ["rule", "default", "inherited", "fail-closed", "floor"] },
    manualBecause: nullable({
      enum: ["matched-rule", "irreversibility-floor", "load-failure", "class-minimum"],
    }),
    loadFailure: nullable(object({ code: STRING, message: STRING }, ["code", "message"])),
    matched: nullable(object({ pattern: STRING, rule: OPEN_OBJECT }, ["pattern", "rule"])),
    overridden: nullable(
      object({ pattern: nullable(STRING), autonomy: STRING }, ["pattern", "autonomy"]),
    ),
    irreversibility: {
      enum: [
        "not-applicable",
        "policy-allowed",
        "floor-applied",
        "already-manual",
        "human-only",
      ],
    },
    irreversiblePatterns: arrayOf(STRING),
    candidates: arrayOf(
      object(
        {
          pattern: STRING,
          specificity: { type: "array", items: INTEGER, minItems: 3, maxItems: 3 },
          autonomy: STRING,
          winner: BOOLEAN,
          tieBreak: STRING,
        },
        ["pattern", "specificity", "autonomy", "winner", "tieBreak"],
      ),
    ),
    // APRV-445: may an agent open a request in this class with `propose`.
    agentRequest: object(
      { allowed: BOOLEAN, explicit: BOOLEAN, pattern: nullable(STRING), humanOnly: BOOLEAN },
      ["allowed", "explicit", "pattern", "humanOnly"],
    ),
    decisionPath: arrayOf(STRING),
  },
  [
    "class",
    "reversible",
    "outcome",
    "provenance",
    "manualBecause",
    "loadFailure",
    "matched",
    "overridden",
    "irreversibility",
    "irreversiblePatterns",
    "candidates",
    "agentRequest",
    "decisionPath",
  ],
);

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

const VERBS: VerbSpec[] = [
  {
    name: "instructions",
    purpose:
      "Print the agent-facing usage guide: what approval.md expects of an agent, the register/request/wait/run sequence, what a refusal means, and the invariants an agent must not route around. With --schemas it prints this registry as JSON instead, which is the machine-readable form of the same contract and the source an MCP wrapper builds its tools from. Reads no log, resolves no policy, writes nothing.",
    human_only: false,
    input: input({ flags: { "--schemas": "boolean", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        guide: STRING,
        verbs: arrayOf(OPEN_OBJECT),
      },
      ["guide", "verbs"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE],
  },

  {
    name: "init",
    purpose:
      "Scaffold a working directory: APPROVAL.md (SPEC.md §5.1's canonical policy, to be read and edited), the empty .approval/log/ directory, .approval/QUEUE.md in its empty state, and the .gitignore lines for the index, the vault, the environment source map and the atomic-write temp files. It appends nothing, attests nothing, and overwrites nothing; a re-run writes nothing and reports what already exists.",
    human_only: true,
    human_only_note:
      "It writes the policy file a human must then read and attest, in a directory a human chose. Nothing it writes is operative, but a scaffold an agent could drop into a tree is a policy file nobody decided to have.",
    input: input({ flags: { "--dir": "path", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        ok: { const: true },
        dir: STRING,
        written: arrayOf(STRING),
        existing: arrayOf(object({ path: STRING, code: STRING }, ["path", "code"])),
        next_steps: arrayOf(STRING),
      },
      ["ok", "dir", "written", "existing", "next_steps"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "link",
    purpose:
      "Sign a site's one-time code at a human terminal. The owner checks the HTTPS origin and enters the code privately. Only the public key and signature go to the site via an account agent.",
    human_only: true,
    human_only_note:
      "Linking establishes which key can approve actions on the account. An agent may carry the public proof but must never obtain the code or initiate signing.",
    input: input({
      positionals: positionals([{ name: "host", description: "bare host or HTTPS origin" }], 1),
      flags: { ...AS_FLAG, "--key-file": "path", "--vault": "path", ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, TORN, IO],
  },

  {
    name: "quickstart",
    purpose:
      "Interactive solo setup: asks for a human id, terminal or Telegram, and five manual class families; writes a new policy and identity configuration, shows the exact bytes, requires typed understood, then attests. It classifies policy.core, refuses non-terminal input and --json, and never overwrites an existing policy.",
    human_only: true,
    human_only_note:
      "This command authors and attests APPROVAL.md and declares APPROVAL_HUMAN. It is reserved to a person at a terminal and is never exposed through MCP.",
    input: input({ flags: { "--dir": "path", "--api-base": "string", ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "log",
    subcommand: "verify",
    purpose:
      "Walk the hash chain end to end and report clean, torn-tail or corrupt. An absent file is an empty log and verifies clean; a torn tail is reported and never truncated. Timestamp anomalies are reported additively and DO NOT change the verdict: chain integrity is a proof, clock skew is a judgment for a human.",
    human_only: false,
    input: input({ flags: { ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS } }),
    output: {
      type: "object",
      properties: {
        status: { enum: ["clean", "torn-tail", "corrupt"] },
        records: nullable(INTEGER),
        head: HEAD,
        intactThroughSeq: INTEGER,
        tear: { enum: ["nul-filled", "partial-line"] },
        tornBytes: INTEGER,
        intactBytes: INTEGER,
        firstBadSeq: nullable(INTEGER),
        reason: STRING,
        message: STRING,
        anomalies: arrayOf(OPEN_OBJECT),
        // APRV-546: the refusals sibling file's own result, present when the
        // file exists. A separate chain; it never moves `status`.
        refusals: OPEN_OBJECT,
      },
      required: ["status", "records", "head"],
      additionalProperties: false,
    },
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "clean" },
      { code: 1, meaning: "corrupt" },
      USAGE,
      { code: 3, meaning: "torn tail" },
      IO,
    ],
  },

  {
    name: "log",
    subcommand: "tail",
    purpose:
      "Print the last N records (default 10), oldest first. The chain is verified before anything is printed: a torn tail prints the intact records with a warning and exits 0, and a corrupt log prints nothing at all, because a tail of tampered data is worse than no tail.",
    human_only: false,
    input: input({ flags: { ...LOG_FLAG, "-n": "string", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        status: { enum: ["ok", "torn-tail"] },
        records: arrayOf(RECORD),
        warning: STRING,
      },
      ["status", "records"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, { code: 1, meaning: "the log is corrupt; nothing was printed" }, USAGE, TORN, IO],
  },

  {
    name: "log",
    subcommand: "export",
    purpose:
      "Stream every stored record to stdout. Without --json the stored lines are written verbatim, byte for byte, so piping export to a file yields a copy of the log. The chain is verified first and the log is never modified.",
    human_only: false,
    input: input({ flags: { ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object({ records: arrayOf(RECORD), warning: STRING }, ["records"]),
    error: ERROR_SCHEMA,
    exit_codes: [OK, { code: 1, meaning: "the log is corrupt; nothing was printed" }, USAGE, TORN, IO],
  },

  {
    name: "log",
    subcommand: "follow",
    purpose:
      "Emit one JSON event per line after an exclusive sequence cursor, then follow appends. Every batch is verified from genesis before emission; filesystem notifications only prompt another read. The optional cursor hash binds a resume to the retained prefix. This foreground stream is intentionally excluded from MCP's finite call queue.",
    human_only: false,
    input: input({
      flags: {
        ...LOG_FLAG,
        "--from": "string",
        "--cursor-hash": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    // A stream has no single finite output object for registry/MCP purposes.
    // Each stdout line is a RECORD, pinned by the CLI end-to-end test.
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "cancelled by a signal or downstream pipe closure" },
      { code: 1, meaning: "corrupt log or cursor mismatch" },
      USAGE,
      TORN,
      IO,
    ],
  },

  // APRV-125. The two verbs that move the log FILE. `human_only` is false on
  // both: an agent may run them, and the policy decides whether it may — they
  // classify as `log.sync` and `log.advance` rather than as the gate's own
  // pass-through, precisely so a policy can hold them.
  {
    name: "log",
    subcommand: "sync",
    purpose:
      "Fast-forward the committed log and put the working chain back, safely. Holds the append lockfile for the WHOLE operation, verifies the chain, snapshots events.jsonl inside .approval/ (never `git stash`), fetches and merges --ff-only, then reconciles: the committed chain must be a prefix of the snapshot, equal to it, or an extension of it, and anything else refuses `log-diverged` naming both heads and the first divergent seq. Chains are never merged or re-chained. QUEUE.md and the index are REBUILT from the reconciled log rather than restored, any failure at any step restores the snapshot before exiting, and no event is appended. PRIMARY CHECKOUT ONLY.",
    human_only: false,
    input: input({
      flags: { "--remote": "string", "--branch": "string", ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        root: STRING,
        log: STRING,
        remote: STRING,
        branch: STRING,
        commit: object({ before: STRING, after: STRING, pulled: INTEGER }, [
          "before",
          "after",
          "pulled",
        ]),
        head: object({ before: HEAD, after: HEAD }, ["before", "after"]),
        relation: STRING,
        ahead: INTEGER,
        behind: INTEGER,
        restored: BOOLEAN,
        queue: object({ path: STRING, bytes: INTEGER }, ["path", "bytes"]),
        index: STRING,
      },
      [
        "ok",
        "root",
        "log",
        "remote",
        "branch",
        "commit",
        "head",
        "relation",
        "ahead",
        "behind",
        "restored",
        "queue",
        "index",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      { code: 1, meaning: "the chains diverged, or a log did not verify; nothing was changed" },
      USAGE,
      IO,
    ],
  },

  {
    name: "log",
    subcommand: "advance",
    purpose:
      "Commit the log's uncommitted records and push them to a records branch. Verifies the chain under the append lock, stages EXACTLY .approval/log/events.jsonl, .approval/QUEUE.md and .approval/payloads/ (any other staged path refuses `log-advance-dirty-stage` rather than being unstaged), commits on the branch you are standing on with the seq range in the message, and pushes that commit by refspec to `--branch` (default records-log-<date>), never to main. It CHECKS OUT NOTHING and appends no event. `--pr` opens the pull request through the ordinary gh path; `--dry-run` reports and writes nothing. PRIMARY CHECKOUT ONLY.",
    human_only: false,
    input: input({
      flags: {
        "--remote": "string",
        "--branch": "string",
        "--pr": "boolean",
        "--co-author": "string",
        "--dry-run": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        root: STRING,
        branch: STRING,
        recordsBranch: STRING,
        remote: STRING,
        range: nullable(object({ from: INTEGER, to: INTEGER }, ["from", "to"])),
        head: object({ committed: HEAD, working: HEAD }, ["committed", "working"]),
        staged: arrayOf(STRING),
        message: STRING,
        commit: nullable(STRING),
        pushed: BOOLEAN,
        prUrl: nullable(STRING),
        dryRun: BOOLEAN,
      },
      [
        "ok",
        "root",
        "branch",
        "recordsBranch",
        "remote",
        "range",
        "head",
        "staged",
        "message",
        "commit",
        "pushed",
        "prUrl",
        "dryRun",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      { code: 1, meaning: "the log did not verify, or the chains diverged; nothing was committed" },
      USAGE,
      IO,
    ],
  },

  // APRV-546. The refusal record's one operator verb: clear the sibling lock a
  // dead hook child left. Human-only, like `log unlock`, and it appends nothing.
  {
    name: "refusals",
    subcommand: "unlock",
    purpose:
      "Clear `log/refusals.jsonl.lock`, the refusal record's own lock, when a hook child died holding it. The writer tries that lock once and never reclaims it, so recording stops until this runs. It removes the lock only when its holder is provably gone (a dead pid in this process's own pid namespace and boot), refuses a holder that may be alive or a lockfile naming no holder, and appends nothing to the ledger or to the refusals file.",
    human_only: true,
    human_only_note:
      "A person's assertion that no hook child is running, as `log unlock` is for the ledger's lock. The actor is resolved from --as or APPROVAL_HUMAN, and the invocation classifies `policy.core`, so a policy holding that human-only makes the hook refuse an agent that tries.",
    input: input({
      positionals: positionals([{ name: "unlock", description: "the subcommand" }], 1),
      flags: { ...AS_FLAG, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      { ok: { const: true }, unlocked: BOOLEAN, holder: STRING, actor: STRING },
      ["ok", "unlocked"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, { code: 4, meaning: "the lock was not removed: its holder may be alive, it names no holder, or it could not be read" }],
  },

  {
    name: "policy",
    subcommand: "check",
    purpose:
      "Explain what APPROVAL.md does with one action class: the resolved autonomy, the rule that matched, every candidate with its specificity, the unanimous max-specificity allow_irreversible decision, and the decision path that produced the answer. Nothing is executed, requested or logged. A policy that fails to load is not an error here: a broken policy IS a manual-everything policy, and that answer is delivered on stdout at exit 0, so branch on manualBecause and provenance rather than on the exit code.",
    human_only: false,
    input: input({
      positionals: positionals(
        [{ name: "class", description: "a concrete action class, e.g. vcs.push.main" }],
        1,
      ),
      flags: { "--reversible": "string", ...POLICY_FLAGS, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: POLICY_RESOLUTION_OUTPUT,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the question was answered, INCLUDING the fail-closed answer" },
      USAGE,
      { code: 4, meaning: "a policy path that exists but cannot be read" },
    ],
  },

  {
    name: "policy",
    subcommand: "test",
    purpose:
      "An exact alias of `policy check`; SPEC.md §10.1 names both and they are the same command, with the same flags, the same answer and the same --json shape.",
    human_only: false,
    input: input({
      positionals: positionals(
        [{ name: "class", description: "a concrete action class, e.g. vcs.push.main" }],
        1,
      ),
      flags: { "--reversible": "string", ...POLICY_FLAGS, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: POLICY_RESOLUTION_OUTPUT,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the question was answered, INCLUDING the fail-closed answer" },
      USAGE,
      { code: 4, meaning: "a policy path that exists but cannot be read" },
    ],
  },

  {
    name: "policy",
    subcommand: "attest",
    purpose:
      "Record a human's sign-off on the policy file's exact bytes, as one policy.updated event carrying their SHA-256. Gate operations refuse while the live file is unattested or has changed since the last attestation, so an edited policy is inoperative until a human re-attests it. With --organ <path> it attests one of the gate's ORGANS instead — the harness files that install the hook — as one gate.organ.attested event no gate operation reads: those paths are human-only, so no grant for a hand edit to one can exist and this record is the only evidence the protected-path guard can accept (APRV-272). With --path <path> it signs off an ordinary PROTECTED path (policy.edit or a policy.edit.* sub-class) as one gate.path.signed_off event, which is what resolves SPEC.md's `(Amended APRV-n, pending sign-off.)` suffix: whole-file evidence that a human read those bytes, weaker than the hunk a grant binds, and read by the protected-path guard only after its grant search has failed (APRV-338). All three routes are human-only, refuse an agent actor with a machine-readable code, and compute their digest in the runtime. With --bootstrap it attests a store's FIRST policy only, reading the verified log first: a re-run over the same bytes refuses policy-already-attested and changed bytes refuse policy-amendment-required, both at exit 1 with nothing appended, which is the operator's provisioning step for a tenant with no shell (APRV-449).",
    human_only: true,
    input: input({
      flags: {
        ...POLICY_FLAGS,
        "--organ": "string",
        "--path": "string",
        "--bootstrap": "boolean",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        seq: INTEGER,
        sha256: SHA256,
        path: STRING,
        // Present on an --organ attestation and absent otherwise: the
        // repository-relative spelling the record carries, which is the
        // identity the guard matches on and is not derivable from `path`.
        organ_path: STRING,
        // The same fact for the --path route, under its own name so that a
        // reader of one object can never take a sign-off for an organ
        // attestation: the two records are different claims (APRV-338).
        signed_path: STRING,
      },
      ["ok", "seq", "sha256", "path"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "policy",
    subcommand: "amend",
    purpose:
      "The whole amendment ceremony in one verb: semantic diff of the edited policy against the last-attested bytes, load advisory, attestation, and the two-file git commit that lands the edit and its attestation together. Refuses to assume a confirmation it could not ask for.",
    human_only: true,
    input: input({
      flags: {
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...AS_FLAG,
        "--require-load": "boolean",
        "--dry-run": "boolean",
        "--commit": "boolean",
        "--yes": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        noop: BOOLEAN,
        dryRun: BOOLEAN,
        aborted: BOOLEAN,
        policy: STRING,
        liveSha256: SHA256,
        attested: nullable(object({ sha256: SHA256, seq: INTEGER }, ["sha256", "seq"])),
        baseline: object({ mode: STRING, reason: nullable(STRING) }, ["mode", "reason"]),
        diff: nullable(OPEN_OBJECT),
        load: nullable(OPEN_OBJECT),
        attestation: nullable(object({ seq: INTEGER, sha256: SHA256 }, ["seq", "sha256"])),
        git: nullable(OPEN_OBJECT),
      },
      [
        "ok",
        "noop",
        "dryRun",
        "aborted",
        "policy",
        "liveSha256",
        "attested",
        "baseline",
        "diff",
        "load",
        "attestation",
        "git",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "policy",
    subcommand: "apply",
    purpose:
      "Apply a proposal document's quoted Current/Replace-with pairs to APPROVAL.md and then run the amendment, so the edit and its attestation stay one act. It PUBLISHES by default (APRV-360): the amendment runs with --pr, so the branch is created on the remote by refspec, the pull request is opened and auto-merge is armed, and the checkout never moves; --no-publish stops at the commit and --pr is accepted as a no-op. HUMAN-ONLY twice over: an agent identity refuses `apply-agent-actor`, and the verb classifies `policy.core`, which the reference policy holds human-only. Every pair is resolved against an in-memory copy before a byte is written, so a stale proposal writes nothing at all; a whole-file replacement is not accepted, because every byte written is anchored to a byte proved present in the live file. Fences are read by their backtick run, so a wrapper fence around a block is the wrapper it is (APRV-273).",
    human_only: true,
    input: input({
      positionals: positionals(
        [{ name: "proposal", description: "the proposal document to apply" }],
        1,
      ),
      flags: {
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...AS_FLAG,
        "--dry-run": "boolean",
        "--no-amend": "boolean",
        "--pr": "boolean",
        "--no-publish": "boolean",
        "--yes": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        policy: STRING,
        proposal: STRING,
        pairs: INTEGER,
        noop: BOOLEAN,
        dryRun: BOOLEAN,
      },
      ["ok", "policy", "proposal", "pairs", "noop", "dryRun"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "register",
    purpose:
      "Validate a task file's `approval:` envelope against envelope.schema.json and append one task.registered event carrying the declared actions. FAIL CLOSED: an invalid envelope appends nothing. The file is read only. Registration is a proposal rather than a decision, so an agent may perform it, and it is the step that makes every later question about an action ('what class is this key?') answerable from the log.",
    human_only: false,
    input: input({
      positionals: positionals(
        [{ name: "task-file", description: "path to the task file to register" }],
        1,
      ),
      flags: { ...AS_FLAG, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object({ ok: { const: true }, seq: INTEGER, task: STRING, actions: INTEGER }, [
      "ok",
      "seq",
      "task",
      "actions",
    ]),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "request",
    purpose:
      "Ask the gate to admit one declared action. The class, cost, reversibility and summary come from the task.registered record in the LOG, never from a flag: an agent that could name its own class at request time could declare read.web for an action registered as financial.spend. A manual class appends approval.requested and reports proceed:false; a supervised or autonomous class appends NOTHING and reports proceed:true, so do not wait for a grant that will never come.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "task", description: "the task id" }], 1),
      flags: {
        "--action": "string",
        ...AS_FLAG,
        "--payload": "path",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        task: STRING,
        action_key: STRING,
        class: STRING,
        autonomy: { enum: ["autonomous", "supervised", "manual"] },
        proceed: BOOLEAN,
        requested: BOOLEAN,
        seq: nullable(INTEGER),
      },
      ["ok", "task", "action_key", "class", "autonomy", "proceed", "requested", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "propose",
    purpose:
      "Register and request ONE action in one call, with the payload inline as a JSON object (--payload-json, at most 262144 bytes) rather than a file, for a requester with no file on the gate's machine. Unlike request, the caller names the class, and that is bounded by the operator: the class must be an EXACT key of the policy's classes (a wildcard match does not count) and that key or a declared <prefix>.* family must set agent_may_request: true, else class-not-agent-requestable and nothing is written. --key MUST begin with <class>: (key-class-mismatch otherwise); consumers read the class from the record. --key is at most 1024 bytes and --summary at most 4096; lone surrogates and non-finite numbers are usage errors. The task id is derived from the actor, class and key (propose:<32 hex>), so a retry with the same class, key and bytes appends nothing and answers idempotent:true while the request is pending, usably granted, refused or executed (state executed); a request that can no longer be answered usefully (withdrawn, expired, a grant whose window lapsed, or one voided by a re-attested policy) is asked again by the same call. The same key with different bytes refuses duplicate-request while a request is live and payload-mismatch otherwise. decision requested: a human is asked, poll with wait <task> --timeout 0. decision autonomous or supervised: nothing is asked, act and then record it with start. --irreversible declares that the action cannot be undone and engages the SPEC.md section 7 irreversibility floor for the key: the registration records reversible:false, an autonomous, supervised-retro or supervised-live class resolves manual (unless its rule sets allow_irreversible: true), so the answer is requested and a human is asked, and start refuses a policy start for the key (not-granted). It never changes human-only. The stricter value sticks: once the registration or any request of the key carries reversible:false, a propose without the flag stays floored. The flag is recorded when it is given, or the call is refused: over a PENDING request filed without it, the request is withdrawn (superseded) and asked again with reversible:false in the same call (idempotent:false); over a request a person already decided without it (granted, rejected, revoked) the call refuses already-decided, and over a key registered without it in a class running on allow_irreversible it refuses task-already-registered. Both refusals append nothing and mean the key is NOT floored: stop, do not retry without the flag, and propose the irreversible action under a new key. The summary is stored in the log in cleartext; the payload is stored in the payload store, never in the log.",
    human_only: false,
    input: input({
      flags: {
        "--class": "string",
        "--key": "string",
        "--summary": "string",
        "--payload-json": "string",
        "--irreversible": "boolean",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        task: STRING,
        action_key: STRING,
        class: STRING,
        payload_hash: SHA256,
        decision: { enum: ["requested", "autonomous", "supervised"] },
        state: nullable({
          enum: ["requested", "granted", "rejected", "revoked", "expired", "withdrawn", "executed"],
        }),
        seq: nullable(INTEGER),
        idempotent: BOOLEAN,
      },
      ["ok", "task", "action_key", "class", "payload_hash", "decision", "state", "seq", "idempotent"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "start",
    purpose:
      "Record execution.started for a proposed action you are about to carry out yourself, once per key. Proposals only (task-not-proposal otherwise). REQUESTER-ONLY: the actor must be the one that registered the task. --payload-json is the bytes you are about to act on and must hash to the registered payload_hash. A key whose request is pending or granted-and-unspent spends its harness grant (refused unless granted, unexpired, unspent and under the policy it was asked under); a key with no such request (none, or one withdrawn, expired, rejected or revoked) is recorded as authorized by the policy (refused for a manual or human-only class). It grants nothing: it writes only what the grant or the policy already authorized, and a second start of the same key is already-executed.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "task", description: "the task id propose returned" }], 1),
      flags: {
        "--action": "string",
        "--payload-json": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        task: STRING,
        action_key: STRING,
        class: STRING,
        authorization: { enum: ["grant", "policy"] },
        seq: INTEGER,
      },
      ["ok", "task", "action_key", "class", "authorization", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "grant",
    purpose:
      "Record a human approval of a pending request and mint the single-use execution token for its action. The raw token is PRINTED ONCE here and stored nowhere: the log holds only its SHA-256, so nothing can recover it afterwards. Budgets are re-evaluated at grant time, because the moment that matters for a commitment is the moment the human commits.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--note": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        decision: { const: "grant" },
        state: { const: "granted" },
        action_key: STRING,
        seq: INTEGER,
        token: SHA256,
      },
      ["ok", "decision", "state", "action_key", "seq", "token"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "reject",
    purpose:
      "Record a human refusal of a pending request. A refusal is terminal: the log is append-only, a second decision is refused already-decided, and no retry, rephrasing or re-request by the same agent changes it. Only a human acting again can.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--note": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        decision: { const: "reject" },
        state: { const: "rejected" },
        action_key: STRING,
        seq: INTEGER,
      },
      ["ok", "decision", "state", "action_key", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "revoke",
    purpose:
      "Withdraw a granted approval that has not executed. Legal only on a granted, unexecuted request: an unexecuted grant can be withdrawn, an executed one cannot be un-sent. It withdraws authority rather than granting it, so no attestation is required and no budget is charged.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--note": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        decision: { const: "revoke" },
        state: { const: "revoked" },
        action_key: STRING,
        seq: INTEGER,
      },
      ["ok", "decision", "state", "action_key", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "withdraw",
    purpose:
      "Take back a pending request you opened, appending one approval.withdrawn. REQUESTER-ONLY: the actor must be the one that appended the approval.requested, and any other actor is refused not-requester. Legal only while the request is pending, and terminal once appended — a later grant, reject or revoke is refused request-withdrawn. Withdraw when you can no longer consume an answer (your wait elapsed, you cancelled, a newer request supersedes this one); a decision nobody can act on is human attention spent for nothing.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "task", description: "the task id" }], 1),
      flags: {
        "--action": "string",
        "--reason": "string",
        "--note": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        task: STRING,
        action_key: STRING,
        state: { const: "withdrawn" },
        reason: { enum: ["timeout", "cancelled", "superseded"] },
        seq: INTEGER,
      },
      ["ok", "task", "action_key", "state", "reason", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "expire",
    purpose:
      "Lapse a request whose TTL has passed, appending one approval.expired event with the actor system:gate. No identity is accepted or resolved: no human decides an expiry, the clock does. The gate already refuses a late decision whether or not this event exists, so the verb makes a lapse visible rather than changing a verdict.",
    human_only: true,
    human_only_note:
      "The system verb, run by the daemon's sweep or by an operator's hand. It takes no identity at all, so there is no sense in which an agent could be its actor, and it writes a state transition into the log. Marked human_only so no wrapper offers it as an agent tool; the daemon calls the same code path.",
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: { ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      { ok: { const: true }, action_key: STRING, actor: { const: "system:gate" }, seq: INTEGER },
      ["ok", "action_key", "actor", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    // APRV-527, amended SPEC.md §8 (the study record).
    name: "study",
    subcommand: "withdraw",
    purpose:
      "A hosted study operator DENIES one still-pending request before it can run, appending one approval.rejected by human:study-team on channel study with payload.study {reason: study_withdrawn, operator, ref}. Off unless the process was launched with APPROVAL_STUDY_MODE=1 (study-mode-off). Deny-only and pending-only: a request that is not pending is refused not-pending and the refused attempt is recorded as one audit.decision_refused (the gate's own code); study-mode-off, a replay, an ambiguous ref, a ref naming no request and a log fault append nothing. The same ref again answers idempotent. The output never names the action key.",
    human_only: true,
    operator_only: true,
    human_only_note:
      "It records a decision under a human identity, so it is human-only like reject. Its one caller is a root exec on the box running as the store's own uid, never an agent, and no transport publishes it.",
    input: input({
      // Exactly one of the key or `--action-ref`, which no strict 1-tuple can
      // state (see `execution resolve`): a bounded list, and the verb refuses
      // both-or-neither as a usage error.
      positionals: {
        type: "array",
        items: { type: "string", title: "action-key", description: "the action's idempotency_key" },
        maxItems: 1,
        description: "the action key; absent when --action-ref names the request",
      },
      flags: {
        "--action-ref": "string",
        "--operator": "string",
        "--ref": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      { ok: { const: true }, idempotent: BOOLEAN, seq: INTEGER },
      ["ok", "idempotent", "seq"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "token",
    purpose:
      "Report whether a live, unspent execution token exists for an action key, and print its digest so an operator can match it against the log. IT DOES NOT PRINT THE TOKEN and no future version can: the raw value exists only in the output of the grant that minted it. Exit 0 means granted, unrevoked, unexpired and unconsumed; every other answer is a refusal naming which of the three deaths applied. Writes nothing.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: { ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        action_key: STRING,
        state: STRING,
        live: BOOLEAN,
        token_sha256: SHA256,
        grant_seq: INTEGER,
        class: STRING,
        est_cost_usd: USD_AMOUNT,
        payload_hash: nullable(SHA256),
        task: STRING,
      },
      ["ok", "action_key", "state", "live", "token_sha256", "grant_seq", "class", "est_cost_usd", "task"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "consume",
    purpose:
      "Spend an execution token and append one execution.started (INTERNAL PLUMBING). `approval run` wraps it, and that is what to reach for; this exists so the token boundary is testable and an adapter integration can be driven by hand. It is the only sanctioned appender of execution.started on the manual path: a manual action's start event cannot exist without a verified token behind it.",
    human_only: false,
    human_only_note:
      "Not human-only: it spends a token a human already granted, which is exactly the authority an executing agent is meant to hold. It is marked INTERNAL in its purpose instead, because a wrapper should publish `run`.",
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--token": "string",
        "--payload-hash": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        action_key: STRING,
        event: { const: "execution.started" },
        seq: INTEGER,
        token_sha256: SHA256,
        grant_seq: INTEGER,
        class: STRING,
        est_cost_usd: USD_AMOUNT,
      },
      ["ok", "action_key", "event", "seq", "token_sha256", "grant_seq", "class", "est_cost_usd"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "run",
    purpose:
      "Execute a command behind the gate: append execution.started BEFORE spawning it, spawn it with inherited stdio, append execution.completed or execution.failed carrying the child's real exit code, and exit with that same code. A manual action must present the token its grant printed; supervised and autonomous actions have no token and are enforced here through attestation, loop escalation, idempotency and budgets. Since APRV-193 a child spawned with NO token also runs with outbound network denied by the operating system and the credential material beside the log unreadable to it, while a child spawned WITH one keeps the network, because a human approved those exact bytes and a grant is the authority to reach the world; execution.started records which of those rooms the child ran in, and --no-sandbox is the recorded opt-out. The --json summary goes to STDERR, because stdout belongs to the child.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--token": "string",
        "--payload-hash": "string",
        "--no-sandbox": "boolean",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
      trailing: TRAILING,
    }),
    output: object(
      {
        ok: { const: true },
        action_key: STRING,
        task: STRING,
        class: STRING,
        autonomy: STRING,
        started_seq: INTEGER,
        outcome: { enum: ["execution.completed", "execution.failed"] },
        outcome_seq: INTEGER,
        exit_code: nullable(INTEGER),
        payload_hash: nullable(SHA256),
      },
      [
        "ok",
        "action_key",
        "task",
        "class",
        "autonomy",
        "started_seq",
        "outcome",
        "outcome_seq",
        "exit_code",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the child exited 0 (run is transparent: it exits with the child's code)" },
      INTEGRITY,
      USAGE,
      TORN,
      IO,
      {
        code: 5,
        meaning:
          "NO VALID EXECUTION TOKEN: the class resolves to manual and no usable token was presented. Nothing was appended",
      },
      {
        code: 127,
        meaning:
          "the child's own 127 (run is transparent), or, before any append, the egress sandbox this machine has is present and broken: the command was NOT run, nothing was appended, and the token is unspent, so the same token executes once the mechanism works (APRV-193)",
      },
    ],
  },

  {
    name: "sandbox",
    purpose:
      "Run a command with outbound network denied by the operating system (macOS sandbox-exec), with the credential-bearing variables scrubbed out of its environment and the credential material beside the log unreadable to it. It exits with the child's own exit code and appends NOTHING: it removes a capability rather than authorizing anything, so there is no record to write and the gate stays reachable because its IPC is a file rather than a socket. This is what the hook cannot do for the commands it merely ALLOWS: `npm test` runs whatever an agent wrote a minute ago, so the command's name stopped describing its effect, and this is how such a command runs where its effects cannot leave. The classifier reads `approval sandbox -- <cmd>` as the class of <cmd>, so wrapping a command neither hides it from the gate nor is punished by it. Refuses with 127 on a machine with no sandbox primitive: it makes one promise and will not run a command it cannot keep that promise for. An agent HARNESS cannot run under this, because a harness needs the model API and that is exactly what is denied. Since APRV-347 it also confines what the child may READ: a policy declaring a `read_scope` block turns the profile deny-default for file reads and opens the gate root and whatever that block adds, and `--read-jail` applies the same confinement to one command whether the policy declares a block or not. There is no flag that turns the jail off where a policy asked for it.",
    human_only: false,
    input: input({
      flags: {
        "--allow-loopback": "boolean",
        "--read-jail": "boolean",
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
      trailing: TRAILING,
    }),
    // Transparent: stdout and stderr belong to the child, so there is no object
    // of this verb's own to describe.
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the child exited 0 (sandbox is transparent: it exits with the child's code)" },
      USAGE,
      {
        code: 127,
        meaning:
          "the command was NOT run: this machine has no working sandbox primitive, or the command is not on PATH. Nothing was appended either way",
      },
    ],
  },

  {
    name: "execution",
    subcommand: "resolve",
    purpose:
      "Record the outcome a HUMAN OBSERVED for a dangling execution — one that started and whose end nobody knows, the state a crash between execution.started and its outcome leaves. It demands a non-empty note, records exit_code null rather than inventing one, and marks attested_by_human so no reader mistakes an observation for a measurement. Nothing in this codebase closes a dangling execution automatically. --dangling is the BULK form: it lists every dangling execution with what this checkout can PROVE about each (the ref carrying the seq a daemon advance named, or nothing), asks once, and appends one human-attested completed per provable key with a note naming that ref. Keys nothing proves are listed with their own one-line command and left untouched.",
    human_only: true,
    input: input({
      // Exactly one action key without `--dangling`, and none with it, which
      // is a dependency between a positional and a flag that no positional
      // TUPLE can state: a 1-tuple whose `minItems` is 0 is not a tuple at all
      // under the strict Ajv this registry compiles with. So the arity is
      // spelled as a bounded list and which of the two forms was asked for is
      // checked in the verb, where the refusal can say so in a sentence.
      positionals: {
        type: "array",
        items: { type: "string", title: "action-key", description: "the action's idempotency_key" },
        maxItems: 1,
        description: "the action key, for the single form; absent with --dangling",
      },
      flags: {
        "--outcome": "string",
        "--note": "string",
        "--dangling": "boolean",
        "--class": "string",
        "--yes": "boolean",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    // Two shapes for two forms, and a reader branches on which keys are there:
    // the single form answers about ONE key it was given, the bulk form answers
    // with the LIST it derived. Collapsing them into one object with everything
    // optional would make `action_key` absent mean two different things.
    output: {
      anyOf: [
        object(
          {
            ok: { const: true },
            action_key: STRING,
            task: STRING,
            event: { enum: ["execution.completed", "execution.failed"] },
            outcome: { enum: ["completed", "failed"] },
            seq: INTEGER,
            attested_by_human: { const: true },
            actor: STRING,
          },
          ["ok", "action_key", "task", "event", "outcome", "seq", "attested_by_human", "actor"],
        ),
        object(
          {
            ok: BOOLEAN,
            dangling: arrayOf(
              object(
                {
                  action_key: STRING,
                  task: nullable(STRING),
                  class: nullable(STRING),
                  seq: INTEGER,
                  ts: STRING,
                  provable: BOOLEAN,
                  proven_by: nullable(STRING),
                  proven_seq: nullable(INTEGER),
                  fix: STRING,
                },
                ["action_key", "task", "class", "seq", "ts", "provable", "proven_by", "proven_seq"],
              ),
            ),
            resolved: arrayOf(
              object(
                { action_key: STRING, seq: INTEGER, proven_by: nullable(STRING) },
                ["action_key", "seq", "proven_by"],
              ),
            ),
            unresolved: arrayOf(STRING),
            failed: arrayOf(
              object({ action_key: STRING, code: STRING, message: STRING }, [
                "action_key",
                "code",
                "message",
              ]),
            ),
            attested_by_human: { const: true },
            actor: STRING,
          },
          ["ok", "dangling", "resolved", "unresolved", "actor"],
        ),
      ],
    },
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "execution",
    subcommand: "reconcile",
    purpose:
      "Record what a HUMAN ESTABLISHED about an INDETERMINATE execution — one whose side effect was attempted and whose outcome nobody knows, which is a different state from a dangling execution and from a failure. It appends execution.reconciled naming the execution.indeterminate record by seq and never rewriting it, so the doubt survives its own answer, and it demands the evidence as a non-empty note. Resolving not-executed re-opens the EFFECT and not this action: the idempotency key stays burned either way, so the repair is a fresh action and a fresh request. Nothing auto-resolves an indeterminate outcome, the daemon least of all.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--resolution": "string",
        "--note": "string",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        action_key: STRING,
        task: STRING,
        event: { const: "execution.reconciled" },
        resolution: { enum: ["executed", "not-executed"] },
        indeterminate_seq: INTEGER,
        seq: INTEGER,
        attested_by_human: { const: true },
        actor: STRING,
      },
      [
        "ok",
        "action_key",
        "task",
        "event",
        "resolution",
        "indeterminate_seq",
        "seq",
        "attested_by_human",
        "actor",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "audit",
    subcommand: "list",
    purpose:
      "The open sampled-audit backlog: audit.sampled records with no audit.reviewed after them. It reads a verified log, writes nothing, and reports beside the backlog whether sampling is running at all, because an empty backlog means one thing when the sampler is on and quite another when it is off.",
    human_only: false,
    input: input({
      flags: { "--all": "boolean", ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        sampling: object(
          {
            enabled: BOOLEAN,
            rate: nullable(NUMBER),
            secret_env: nullable(STRING),
            reason: nullable(STRING),
          },
          ["enabled", "rate", "secret_env", "reason"],
        ),
        open: INTEGER,
        samples: arrayOf(OPEN_OBJECT),
      },
      ["ok", "sampling", "open", "samples"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "audit",
    subcommand: "review",
    purpose:
      "Record that a human looked at one sampled supervised action. There is deliberately no `audit sample`: selection is the runtime's, made by the daemon from an operator-held secret, because a party that could sample could also decline to sample itself. A runtime that could mark its own samples reviewed would be a supervision backlog that empties itself.",
    human_only: true,
    input: input({
      positionals: positionals(
        [
          {
            name: "seq|action-key",
            description: "the seq of the audit.sampled record, or an action key with one open sample",
          },
        ],
        1,
      ),
      flags: {
        "--note": "string",
        "--ok": "boolean",
        "--deny": "boolean",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        seq: INTEGER,
        sample_seq: INTEGER,
        action_key: STRING,
        task: STRING,
        verdict: { enum: ["ok", "denied"] },
        obligation_seq: nullable(INTEGER),
        actor: STRING,
      },
      ["ok", "seq", "sample_seq", "action_key", "task", "verdict", "obligation_seq", "actor"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "audit",
    subcommand: "obligations",
    purpose:
      "The open reconciliation backlog: reconciliation.required records with no reconciliation.satisfied after them. An obligation is opened by a retrospective DENIAL and closed only by a person, because a runtime that could close its own obligations would be a backlog that empties itself. It reads a verified log and writes nothing.",
    human_only: false,
    input: input({
      flags: { "--all": "boolean", ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        open: INTEGER,
        obligations: arrayOf(OPEN_OBJECT),
      },
      ["ok", "open", "obligations"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "audit",
    subcommand: "reconcile",
    purpose:
      "Record that a human discharged one reconciliation obligation. A retrospective denial cannot undo anything, so what it creates is an obligation: revert a reversible action THROUGH THE GATE, or review the class that permitted an irreversible one. A gated-revert obligation is checked against the chain rather than the claim — without an execution.completed for the named revert this refuses and appends nothing.",
    human_only: true,
    input: input({
      positionals: positionals(
        [
          {
            name: "obligation-seq",
            description: "the seq of the reconciliation.required record, from `audit obligations`",
          },
        ],
        1,
      ),
      flags: {
        "--note": "string",
        "--revert": "string",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        seq: INTEGER,
        obligation_seq: INTEGER,
        action_key: STRING,
        task: nullable(STRING),
        class: STRING,
        obligation: { enum: ["gated-revert", "policy-finding"] },
        actor: STRING,
      },
      ["ok", "seq", "obligation_seq", "action_key", "class", "obligation", "actor"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "wait",
    purpose:
      "Block until every approval.requested of a task has a decision, or the timeout elapses. THE EXIT CODE IS THE DECISION: 0 granted (or nothing-to-wait-for, which `status` names and which is no grant), 1 rejected, revoked, withdrawn or not-registered, 3 expired (a grant whose request window lapsed included), 6 timeout, 7 void (a re-attest voided a pending request or a harness grant: ask again). It writes nothing by default, not even the expiry it may derive; --withdraw-on-timeout is the one exception, appending approval.withdrawn for the requests this actor opened so a question nobody can answer to does not sit in a human's queue. Only the manual path produces requests to wait for, so a registered task with none, or whose every grant an execution has already spent, returns immediately at exit 0 with status nothing-to-wait-for, NEVER granted; a task the log has never registered is refused not-registered at exit 1 (APRV-428). --timeout 0 reads the current state once and never sleeps (an undecided request answers timeout, exit 6, at once; it refuses --withdraw-on-timeout): use it to poll through approval serve, which runs every call through one queue that a sleeping wait would hold. Under policy token_delivery: sealed, a granted action's --json entry also carries the raw execution token, opened from the grant's ciphertext with the private key this machine kept when it opened the request; that removes the terminal paste and works across machines. Recovering a minted token is not minting one: it still exists only because a human granted it, still binds to the payload bytes, and is still single-use.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "task", description: "the task id" }], 1),
      flags: {
        "--timeout": "string",
        "--interval": "string",
        "--withdraw-on-timeout": "boolean",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: BOOLEAN,
        task: STRING,
        status: {
          enum: [
            "granted",
            "executed",
            "rejected",
            "withdrawn",
            "void",
            "expired",
            "nothing-to-wait-for",
            "timeout",
          ],
        },
        actions: arrayOf(
          object(
            {
              action_key: STRING,
              state: STRING,
              seq: nullable(INTEGER),
              // APRV-105: the raw execution token, when sealed delivery put one
              // within this process's reach. Optional and present only on a
              // granted action under `token_delivery: sealed`; `--json` only,
              // never the human render, which is a terminal.
              token: STRING,
            },
            ["action_key", "state", "seq"],
          ),
        ),
      },
      ["ok", "task", "status", "actions"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      {
        code: 0,
        meaning:
          "granted; or executed on the policy's own authority after its request ended; or nothing-to-wait-for, a registered task with no requests or whose every grant is already spent. `status` says which, and only `granted` is a grant",
      },
      {
        code: 1,
        meaning:
          "NOT AUTHORIZED and terminal — a human said no (rejected/revoked), or the requester withdrew the request (`status` says which); or the task has no task.registered record (refusal `not-registered`); or the log is corrupt",
      },
      USAGE,
      { code: 3, meaning: "EXPIRED — the TTL lapsed before a decision landed; or a torn tail" },
      IO,
      {
        code: 6,
        meaning:
          "TIMEOUT — the wait elapsed with request(s) undecided. Nothing was appended, they are still live, and waiting again is legitimate",
      },
      {
        code: 7,
        meaning:
          "VOID — the policy was re-attested since the request was routed, and the answer can never be used: a PENDING request (any task; no decision may land on it) or a HARNESS grant (execution: harness, every proposal included; its spend refuses policy-drift). A token grant for approval run is not void and reads granted. Ask again: for a proposal, the same propose call re-files",
      },
    ],
  },

  {
    name: "queue",
    purpose:
      "The pending-decision INBOX: exactly the requests awaiting a human and inside their TTL, with the action key, task, class, declared cost, request time and TTL remaining. Nothing else — dangling executions, attestation state, budgets and escalations all live in `status`. Writes nothing, and exits 0 whenever the log could be read: an empty inbox is a healthy inbox.",
    human_only: false,
    input: input({ flags: { ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        ok: { const: true },
        pending: arrayOf(
          object(
            {
              action_key: STRING,
              task: STRING,
              class: STRING,
              est_cost_usd: nullable(USD_AMOUNT),
              requested_ts: STRING,
              seq: INTEGER,
              ttl_remaining_ms: nullable(INTEGER),
              // APRV-423: the whole window `ttl_remaining_ms` counts down from,
              // which is the policy's TTL narrowed by the requesting hook's
              // harness cap; null only when nothing bounds the request.
              ttl_ms: nullable(INTEGER),
            },
            [
              "action_key",
              "task",
              "class",
              "est_cost_usd",
              "requested_ts",
              "seq",
              "ttl_remaining_ms",
              "ttl_ms",
            ],
          ),
        ),
      },
      ["ok", "pending"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, TORN, IO],
  },

  // APRV-214, amended SPEC.md §5.2: the open window. Three entries because the
  // three subcommands answer to different people — a person opening a bypass, a
  // person ending one, and anybody at all asking whether one stands.
  {
    name: "gate",
    subcommand: "open",
    purpose:
      "Open the harness gate for a bounded time so the gate itself can be debugged: while the window stands, the hook ALLOWS every gated shell command and file edit under the root, recording each as gate.bypassed, ahead of the policy load, the attestation check, the loop floor and the human gate. Default 30m, cap 24h, --reason required. The window's whole state is the log (gate.opened, closed by gate.closed or by lapsing, which appends nothing); no file holds it. It never reaches .approval/log/, a class the policy reserves to human hands, a command the classifier cannot read, or a log that cannot be verified. Bypassed calls are charged to no budget and enter no retrospective sample.",
    human_only: true,
    human_only_note:
      "It suspends the policy. There is no --yes and no --force: stdin must be a terminal and the word `understood` must be typed in full, which is what puts it out of reach of a harness shell tool. It also classifies `policy.core`, so a policy holding that human-only makes the hook refuse an agent that tries.",
    input: input({
      positionals: positionals(
        [{ name: "open", description: "the subcommand" }],
        1,
      ),
      flags: {
        "--for": "string",
        "--reason": "string",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    // No `--json` success shape exists, and that is the contract: `--json` on
    // this verb is refused with `gate-stdin-not-tty`, because an answer shaped
    // for a machine implies a machine asking a question only a person answers.
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "gate",
    subcommand: "close",
    purpose:
      "End the open window now rather than at its expiry, appending gate.closed naming the seq of the gate.opened it ends. Human-only like the opening, though this half only ever TIGHTENS: there is no confirmation to type, because a ceremony guarding the safe direction is one people learn to type past. Refuses `gate-not-open` when no window stands, which includes one that has already lapsed — a lapse appends nothing and needs no closing record.",
    human_only: true,
    human_only_note:
      "The pair is one ceremony and both halves are the human's, so the actor rule is uniform. An agent closing a window could authorize nothing by it, and the uniformity is what makes the rule statable in one sentence.",
    input: input({
      positionals: positionals([{ name: "close", description: "the subcommand" }], 1),
      flags: { "--note": "string", ...AS_FLAG, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        seq: INTEGER,
        opened_seq: INTEGER,
        actor: STRING,
        bypassed: INTEGER,
      },
      ["ok", "seq", "opened_seq", "actor", "bypassed"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "gate",
    subcommand: "status",
    purpose:
      "Report whether a window is open, and if so which: the seq of the gate.opened, who opened it, their reason, when it expires, how long is left, and how many calls have been bypassed under it. Derived from the verified log alone, so it is the same fact the hook and `approval status` derive. Reads only; appends nothing and decides nothing.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "status", description: "the subcommand" }], 1),
      flags: { ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        open: BOOLEAN,
        window: nullable(
          object(
            {
              seq: INTEGER,
              opened_at: STRING,
              opened_by: STRING,
              reason: STRING,
              expires_at: STRING,
              remaining_ms: INTEGER,
              bypassed: INTEGER,
              scope: STRING,
            },
            [
              "seq",
              "opened_at",
              "opened_by",
              "reason",
              "expires_at",
              "remaining_ms",
              "bypassed",
              "scope",
            ],
          ),
        ),
      },
      ["ok", "open", "window"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, TORN, IO],
  },

  {
    name: "status",
    purpose:
      "System HEALTH, from the log: attestation state, the latest chain verdict, dangling executions, indeterminate executions, budget headroom from a zero-cost probe, loop escalations, and the payload store's size. Exit 1 when any of those needs attention. `dangling` is executions the runtime meant to watch and did not, and never harness executions, which are terminal by design and gain no outcome; `indeterminate` is side effects that were attempted and whose fate nobody has established, and it appears only when there are some. `refusals` counts the decisions and the gestures a decision surface would not take, with the newest few of each, and it appears only when the log carries one: it is informational, like `coverage`, because a refusal is the gate having worked. This is what an operator must fix; `queue` is what a human must answer, and neither carries the other's content. Writes nothing.",
    human_only: false,
    input: input({ flags: { ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        ok: { const: true },
        healthy: BOOLEAN,
        // APRV-449: `attested_by` is the actor of the attesting record at `seq`,
        // read from the verified log, `null` when there is none. Always present.
        attestation: object(
          { state: STRING, seq: nullable(INTEGER), attested_by: nullable(STRING) },
          ["state", "seq", "attested_by"],
        ),
        verification: object({ status: STRING, records: nullable(INTEGER) }, ["status", "records"]),
        dangling: arrayOf(OPEN_OBJECT),
        indeterminate: arrayOf(OPEN_OBJECT),
        budgets: arrayOf(OPEN_OBJECT),
        // APRV-145: each entry gained a `scope` field naming which derivation
        // produced its key — `task`, `session` or `actor`.
        loop_escalations: arrayOf(OPEN_OBJECT),
        // APRV-145: how many harness starts carry an outcome and how many do
        // not. INFORMATIONAL, and outside `healthy` and the exit code for the
        // reason `anomalies` is: a coverage measurement, not a verdict.
        harness_outcomes: OPEN_OBJECT,
        // APRV-245: what git witnessed on this branch, and how much of it the
        // log can account for. INFORMATIONAL and outside `healthy` and the exit
        // code, exactly as `harness_outcomes` is. Always present, with
        // `available: false` and a reason where there is no checkout or no
        // trunk ref; the whole report is `approval coverage`.
        coverage: object(
          {
            available: BOOLEAN,
            reason: nullable(STRING),
            observed: INTEGER,
            covered: INTEGER,
          },
          ["available", "reason", "observed", "covered"],
        ),
        // APRV-127: reconciliation obligations opened by a retrospective denial
        // and not yet discharged. Counts toward `healthy`, like `dangling`.
        reconciliation: arrayOf(OPEN_OBJECT),
        payload_store: OPEN_OBJECT,
        anomalies: arrayOf(OPEN_OBJECT),
        // APRV-376: the two refusal families, counted, with the newest few of
        // each. INFORMATIONAL and outside `healthy` and the exit code, exactly
        // as `anomalies` and `coverage` are: a refusal is the gate having
        // worked. Present only when the log carries one of either family, and
        // each family present only when it has one, so a repository where
        // nothing has been refused emits the object it always emitted. Neither
        // is reported anywhere else short of `approval log tail`.
        refusals: object(
          {
            decision: REFUSAL_FAMILY,
            gesture: REFUSAL_FAMILY,
          },
          [],
        ),
        // APRV-214: present only while a window stands, so a repository with
        // none emits the object it always emitted. It counts toward `healthy`,
        // which is why it is reported here rather than only by `gate status`.
        gate_window: OPEN_OBJECT,
        // APRV-383: the daemon identity this instance resolves — the id a daemon
        // started HERE would write onto every record it appends, where the id
        // came from, and the `daemons` allowlist in force for it. ALWAYS present,
        // like `coverage`, so every consumer sees the same three keys on every
        // log. INFORMATIONAL and outside `healthy` and the exit code: nothing
        // here is a fact about this log's integrity. `id: null` is an
        // `APPROVAL_DAEMON_ID` that is not an id; `allowed: null` is no
        // restriction, which is not the same fact as an empty list.
        daemon: object(
          {
            id: nullable(STRING),
            source: nullable(STRING),
            allowed: { anyOf: [{ type: "array", items: STRING }, { type: "null" }] },
          },
          ["id", "source", "allowed"],
        ),
      },
      [
        "ok",
        "healthy",
        "attestation",
        "verification",
        "dangling",
        "budgets",
        "loop_escalations",
        "harness_outcomes",
        "coverage",
        "reconciliation",
        "payload_store",
        "daemon",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, { code: 1, meaning: "something needs attention" }, USAGE, IO],
  },

  {
    name: "coverage",
    purpose:
      "What the witnesses this project does NOT write say happened, joined to the verified log. Git history, `gh` and an adapter's provider each record side effects that no agent editing its own log can reach, and this verb reads them back and reports, per effect, the evidence in the log (a `task.registered`, `approval.granted`, `execution.started` or `execution.completed` of a matching class inside the effect's window) or `none`. It is INFORMATIONAL, exactly as the harness-start coverage in `status` is: exit 0 with or without gaps, because a coverage measurement is not an integrity verdict and a control an operator learns to silence is worse than one that reports beside the verdict. It writes nothing anywhere and reads only verified records. A source that could not be reached is reported unavailable with its reason, never as an absence of effects, and a green line says nothing about effects made with a credential the agent holds itself; the remedy for those is custody, not a bigger report.",
    human_only: false,
    input: input({
      flags: {
        "--base": "string",
        "--head": "string",
        "--since": "string",
        "--until": "string",
        "--source": "string",
        "--vault": "path",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        window: object(
          { base: STRING, head: STRING, since: STRING, until: STRING },
          ["base", "head", "since", "until"],
        ),
        sources: arrayOf(
          object(
            {
              name: STRING,
              available: BOOLEAN,
              reason: nullable(STRING),
              effects: arrayOf(
                object(
                  {
                    id: STRING,
                    class: STRING,
                    at: STRING,
                    // A hint, printed and never matched on: a commit author
                    // email is whatever the committer configured (SPEC.md
                    // §11.1 invariant 4).
                    actor_hint: nullable(STRING),
                    detail: STRING,
                    path: nullable(STRING),
                    match: { enum: ["exact", "family", "protected-path", "none"] },
                    // Two kinds of proof under one key, and the null halves say
                    // which: a record seq a reader can paste into `approval log
                    // tail`, or the protected-path guard's byte-level verdict.
                    evidence: nullable(
                      object(
                        {
                          seq: nullable(INTEGER),
                          event: nullable(STRING),
                          verdict: nullable(STRING),
                        },
                        ["seq", "event", "verdict"],
                      ),
                    ),
                  },
                  ["id", "class", "at", "actor_hint", "detail", "path", "match", "evidence"],
                ),
              ),
              covered: INTEGER,
              observed: INTEGER,
            },
            ["name", "available", "reason", "effects", "covered", "observed"],
          ),
        ),
      },
      ["ok", "window", "sources"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, TORN, IO],
  },

  {
    name: "doctor",
    purpose:
      "Is this MACHINE able to run the system? Fifteen checks in cascade order — build freshness, declared identity, policy attestation, chain health, Telegram, the web port, the payload store, audit sampling, envelope integrity, the vault, the environment, log drift, reconciliation, harness hook outcomes, harness hook wiring — each with a concrete repair that begins with a command you can paste. Appends nothing, sends nothing, repairs nothing. `status` reports the system's health; doctor reports whether this machine can run it at all.",
    human_only: false,
    input: input({
      flags: {
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        "--tasks": "path",
        "--api-base": "string",
        "--root": "path",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: BOOLEAN,
        checks: arrayOf(
          object(
            {
              check: STRING,
              status: { enum: ["pass", "fail", "skip"] },
              detail: STRING,
              fix: STRING,
            },
            ["check", "status", "detail"],
          ),
        ),
      },
      ["ok", "checks"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      { code: 1, meaning: "at least one check failed" },
      USAGE,
      { code: 4, meaning: "doctor itself could not look" },
    ],
  },

  {
    name: "channel",
    subcommand: "cli",
    purpose:
      "Render the pending queue in this terminal with the SPEC.md §9 [computed]/[claimed] markers and each manual action's full payload in delimiters, and — with a terminal — collect decisions through the same human-only gate `grant` and `reject` call. Without a TTY, and always with --json, it prints the queue and exits 0 without reading stdin.",
    human_only: true,
    human_only_note:
      "It records human decisions through the human-only gate, and its interactive path mints execution tokens. A wrapper offering it to an agent would be offering a route to approve.",
    input: input({
      flags: {
        ...LOG_FLAG,
        "--policy-dir": "string",
        "--policy": "path",
        "--payload-dir": "string",
        ...AS_FLAG,
        "--interactive": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        channel: { const: "cli" },
        interactive: BOOLEAN,
        pending: arrayOf(OPEN_OBJECT),
        skipped: arrayOf(OPEN_OBJECT),
      },
      ["ok", "channel", "interactive", "pending", "skipped"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "channel",
    subcommand: "web",
    purpose:
      "Serve the pending queue as a page on 127.0.0.1 and nothing else, with Grant/Reject forms and a batch gesture, until interrupted. The loopback host is hard-coded because the page has NO AUTHENTICATION and the interface is the access control. Its --json output is one object per line, not one per invocation.",
    human_only: true,
    human_only_note:
      "Same reason as `channel cli`: it exists to collect a human's decision, and it displays minted execution tokens.",
    input: input({
      flags: {
        "--port": "string",
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        "--payload-dir": "string",
        ...AS_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "channel",
    subcommand: "telegram listen",
    purpose:
      "Deliver the pending queue to the configured Telegram chat on every poll cycle and long-poll for Approve/Reject taps, recording each through the same human-only gate. The bot token and chat id come from the environment variables the policy NAMES; there is no flag for either value. The raw execution token is printed on this terminal and is never sent to Telegram.",
    human_only: true,
    human_only_note:
      "It records human decisions. It is also long-lived and holds a transport credential, so it is an operator's process rather than a call an agent makes.",
    input: input({
      flags: {
        "--once": "boolean",
        ...AS_FLAG,
        "--payloads": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        "--api-base": "string",
        "--poll-timeout": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "channel",
    subcommand: "telegram health",
    purpose:
      "Report whether the bot token and chat id variables this policy names are set. It makes NO network call and prints no value, only whether one is present. Exit 0 when both are configured, 1 when either is missing.",
    human_only: false,
    input: input({ flags: { ...POLICY_FLAGS, ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        ok: BOOLEAN,
        channel: { const: "telegram" },
        token_env: STRING,
        token_set: BOOLEAN,
        chat_env: STRING,
        chat_id: nullable(STRING),
      },
      ["ok", "channel", "token_env", "token_set", "chat_env", "chat_id"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, { code: 1, meaning: "a credential variable is unset" }, USAGE],
  },

  {
    name: "channel",
    subcommand: "relay",
    purpose:
      "Serve POST /relay/gesture on loopback for an operator's control plane (APRV-455): propose, attest or decline a policy by sha256, or grant or reject a request by action key, attributed to the EdgeOS account the attested policy maps. Authenticated by APPROVAL_RELAY_SECRET from the launch environment; a post without it is refused and never logged. It holds no human identity: an unmapped account is refused sender-unmapped. The raw execution token of a grant never leaves the process.",
    human_only: true,
    human_only_note:
      "It records human decisions and attestations on the word of whoever holds a secret its launcher chose, so starting it is the operator's ceremony: no wrapper publishes it, neither serve credential reaches it, and the hook classifier holds the command line `policy.core` (human-only in the reference policy). The attribution it records is exactly as strong as control over who launches it.",
    input: input({
      flags: {
        "--listen": "string",
        "--port": "string",
        "--allow-non-loopback": "boolean",
        "--proposer": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "daemon",
    subcommand: "run",
    purpose:
      "The SPEC.md §10.2 watch loop, in the foreground: record envelope.drift where a task file's state contradicts the log, append approval.expired for lapsed requests, write the log's state back into the task files, regenerate QUEUE.md, and surface loop escalations. It holds no lock; backgrounding is the operator's business. Its --json output is one object per line.",
    human_only: true,
    human_only_note:
      "An OPERATOR process, not a human-authority verb. It is the runtime's intended sole writer while it runs, it is long-lived, and an agent starting one would be starting a background writer against the log nobody supervises. Marked human_only so no wrapper publishes it as a tool.",
    input: input({
      flags: {
        ...LOG_FLAG,
        "--tasks": "path",
        "--out": "path",
        ...POLICY_FLAGS,
        "--interval": "string",
        "--debounce": "string",
        "--read-proof": "string",
        "--full-reproof-every": "string",
        "--full-reproof-after": "string",
        "--once": "boolean",
        "--trace-watch": "boolean",
        "--git-evidence": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "up",
    purpose:
      "THE AMBIENT RUNTIME (APRV-110): the `daemon run` watch loop plus every channel this policy configures, in ONE supervised foreground process. `daemon run --with-channels` is the same verb spelled from the other side. A channel whose credential variable is unset is NOT started; the refusal is reported in `approval doctor`'s vocabulary and the parts that can run do. A channel that falls over is restarted with a doubling backoff, re-deriving its pending queue from the verified log, and the daemon loop never dies with it. Credentials and the approver identity come from the environment this process was launched with and from nowhere else. Its --json output is one object per line: every DaemonEvent and every listener line verbatim, plus this verb's own supervision lines.",
    human_only: true,
    human_only_note:
      "Everything `daemon run` is marked human_only for, and one more. It is a long-lived operator process and the runtime's intended sole writer while it runs, so an agent starting one would be starting an unsupervised writer against the log. It also HOLDS THE CHANNEL CREDENTIAL and records every decision against the human identity in its launch environment, which is the authority `channel telegram listen` is withheld for. An agent that could start it could put prompts on a human's phone under an identity it did not authenticate.",
    input: input({
      flags: {
        ...LOG_FLAG,
        "--tasks": "path",
        "--out": "path",
        ...POLICY_FLAGS,
        "--interval": "string",
        "--debounce": "string",
        "--read-proof": "string",
        "--full-reproof-every": "string",
        "--full-reproof-after": "string",
        ...AS_FLAG,
        "--payloads": "string",
        "--payload-dir": "string",
        "--api-base": "string",
        "--poll-timeout": "string",
        "--port": "string",
        "--no-telegram": "boolean",
        "--no-web": "boolean",
        "--restart-backoff": "string",
        "--once": "boolean",
        "--trace-watch": "boolean",
        "--git-evidence": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "payload",
    subcommand: "hash",
    purpose:
      "Print the payload_hash of a JSON document: SHA-256 over its RFC 8785 canonical serialization, the value a declaration carries and a grant binds to. Bytes that do not parse as JSON are a usage error rather than a hash. Reads no log, writes no file, appends nothing. Most flows never need it, because `request --payload` hashes, verifies and stores the bytes in one step.",
    human_only: false,
    input: input({
      positionals: positionals(
        [{ name: "file", description: 'the JSON document, or "-" to read stdin' }],
        1,
      ),
      flags: { ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object({ ok: { const: true }, hash: SHA256 }, ["ok", "hash"]),
    error: ERROR_SCHEMA,
    exit_codes: READ_ONLY_EXIT_CODES,
  },

  {
    name: "payload",
    subcommand: "run",
    purpose:
      "Print the payload `approval run` will recompute for a command before it spawns it: the argv, the cwd, and — since APRV-401 — the size and SHA-256 of the script that argv names, so a grant over a script binds the SCRIPT'S BYTES and not its path. A script is a known interpreter (the shells, node, python3 and kin) followed by a path operand, or a path at argv[0] the kernel reads a shebang from. With --hash it prints the payload_hash instead, the value a task file's declaration carries. An argv naming no script carries no `script` key and hashes exactly as it did before the rule existed. An inline program is already in the argv; the interpreter itself, a launcher this runtime does not name, whatever the script itself reads or runs, and the window between this hash and the spawn are all outside the binding. Reads that one file and nothing else: no log, no policy, no network, no token, and it executes nothing.",
    human_only: false,
    human_only_note:
      "Agent-facing by construction: it describes a command an agent is about to ask permission for, before any approval exists, and produces no authority of any kind. The bytes it prints are checked at intake and recomputed at execution, so a wrong answer here refuses rather than widens.",
    input: input({
      positionals: NO_POSITIONALS,
      flags: {
        // Path-typed, and it matters: the value is the directory every relative
        // argv word is resolved against, so a caller who could name any
        // directory could ask this verb to digest any file under it.
        "--cwd": "path",
        "--hash": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
      trailing: TRAILING,
    }),
    // The canonical payload itself on stdout, as `agentmail-draft` does it: the
    // bytes ARE the result, and an envelope around them would be a second thing
    // to strip before hashing. `--hash --json` prints {ok, hash}, which is the
    // one shape here that is a RESULT rather than the payload.
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: READ_ONLY_EXIT_CODES,
  },

  {
    name: "payload",
    subcommand: "agentmail-draft",
    purpose:
      "Snapshot one AgentMail draft as the payload a grant can bind to: read the draft with the AGENT's own key (AGENTMAIL_API_KEY, from the environment, and this is the only verb that reads it) and print the canonical {inbox_id, draft_id, to, cc?, bcc?, subject, text} JSON that `approval adapter agentmail` re-reads the draft against at send time. It exists so a human approves THE WORDS rather than the id of a mutable server-side object: a draft edited after the snapshot is refused, not sent. Reads no log, writes no file, spends no token, touches no vault and sends nothing.",
    human_only: false,
    human_only_note:
      "Agent-facing by construction: it is the composing agent's own key that reads its own draft, before any approval exists. The key it reads cannot send — the sending key is in the vault and answers only to a grant — so the verb produces a proposal and no authority.",
    input: input({
      positionals: positionals(
        [
          { name: "inbox-id", description: "the inbox holding the draft" },
          { name: "draft-id", description: "the draft to snapshot" },
        ],
        2,
      ),
      flags: {
        "--api-base": "string",
        "--timeout": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    // The canonical payload itself, on stdout: the bytes ARE the result, and an
    // envelope around them would be a second thing to strip before hashing.
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      {
        code: 1,
        meaning: "the draft is gone, unreadable or unusable as a payload; nothing was sent",
      },
      USAGE,
      IO,
    ],
  },

  {
    name: "journal",
    subcommand: "write",
    purpose:
      "Append one free-text entry to a local journal file: the ungated channel an agent can always reach (APRV-195). It is NOT classified, NOT routed through policy, NOT approvable and NOT deniable, it appends nothing to the event log, and it opens no socket and reads no credential. Use it to say what an exit code cannot: that you are complying and think the instruction is wrong, that something reads as odd, that you are stuck. A human reads these entries; nothing written here changes any verdict, sampling probability or budget, and no part of the runtime parses the text.",
    human_only: false,
    human_only_note:
      "Agent-facing by argument, and the only verb whose whole purpose would be defeated by gating it: a channel a policy could close is not a channel the party under oversight can rely on. It is safe to leave open because it authorizes nothing — no enforcement path reads what it writes, so SPEC.md §11.1 invariant 4 is satisfied in the limiting case, by content that moves nothing at all.",
    input: input({
      // Not `positionals()`: the single positional is OPTIONAL (the entry
      // usually arrives in `--message`), and a 1-tuple with `minItems: 0` is
      // what strict Ajv refuses to compile.
      positionals: {
        type: "array",
        items: { type: "string", title: "-", description: 'the literal "-", to read the entry from stdin' },
        maxItems: 1,
      },
      flags: {
        "--message": "string",
        "--task": "string",
        "--session": "string",
        "--journal": "path",
        ...AS_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      { ok: { const: true }, path: STRING, ts: STRING, actor: STRING, bytes: INTEGER },
      ["ok", "path", "ts", "actor", "bytes"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, IO],
  },

  {
    name: "feedback",
    purpose:
      "List what the OPERATOR said about work that already happened (APRV-239): the graded reactions and free-text notes a human wrote on an approval.granted or an audit.reviewed, each joined to the action key, its class, its task and the agent whose work it was. This is HUMAN-AUTHORED GUIDANCE and it is not policy: it grants nothing, forbids nothing, and changes no verdict, sampling probability or budget, and no enforcement path in this runtime reads a reaction (SPEC.md §11.1 invariant 10). Read it to learn what the operator values; do not read it as permission. `verdict` on a review is the enforcement field and is reported beside the reaction so the two are never confused. An entry with neither a reaction nor a note is omitted, because absence of feedback is not feedback. --actor filters on the AGENT the feedback is about, not on the human who wrote it. Reads VERIFIED records and writes nothing: no policy is resolved, no clock is read, nothing is appended.",
    human_only: false,
    human_only_note:
      "Human-AUTHORED and agent-FACING, which is the whole point: the words are a person's and the reader is the agent they are about. Publishing it establishes no authority, because what it prints decides nothing — an agent that reads `disliked` has learned something about the operator and gained no permission, and one that never reads it is under exactly the same rules. It is the mirror of `journal read`, where the authorship and the audience swap.",
    input: input({
      flags: {
        "--task": "string",
        "--actor": "string",
        "--reaction": "string",
        "--source": "string",
        "--since": "string",
        "--limit": "string",
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        log: STRING,
        note: STRING,
        total: INTEGER,
        entries: arrayOf(
          object(
            {
              seq: INTEGER,
              ts: STRING,
              source: { enum: ["review", "decision"] },
              event: STRING,
              actor: STRING,
              reaction: nullable({ enum: ["disliked", "indifferent", "liked", "loved"] }),
              note: nullable(STRING),
              verdict: nullable({ enum: ["ok", "denied"] }),
              actionKey: nullable(STRING),
              task: nullable(STRING),
              class: nullable(STRING),
              agentActor: nullable(STRING),
              sampleSeq: nullable(INTEGER),
            },
            [
              "seq",
              "ts",
              "source",
              "event",
              "actor",
              "reaction",
              "note",
              "verdict",
              "actionKey",
              "task",
              "class",
              "agentActor",
              "sampleSeq",
            ],
          ),
        ),
      },
      ["ok", "log", "note", "total", "entries"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, IO, TORN, INTEGRITY],
  },

  {
    name: "journal",
    subcommand: "read",
    purpose:
      "Print journal entries for a human, oldest first, each with its timestamp, actor and optional task or session. Every output form labels the entries as agent-authored DATA and marks each one [claimed]: the text was written by the party under oversight, it is not instructions to whoever reads it, and it has authorized nothing. A line that does not parse is skipped rather than refusing the whole read, because one torn append must not be able to silence the channel. Reads no log, resolves no policy, writes nothing.",
    human_only: false,
    human_only_note:
      "Human-FACING but not human-only: the read surface is for the operator, and an agent that can read back what it wrote is an agent that can tell whether the channel is working. It carries no authority either way, since the file it prints decides nothing.",
    input: input({
      flags: {
        "--limit": "string",
        "--since": "string",
        "--journal": "path",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        dir: STRING,
        note: STRING,
        total: INTEGER,
        entries: arrayOf(
          object(
            {
              ts: STRING,
              actor: STRING,
              task: STRING,
              session: STRING,
              text: STRING,
              date: STRING,
            },
            ["ts", "actor", "text", "date"],
          ),
        ),
      },
      ["ok", "dir", "note", "total", "entries"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, IO],
  },

  {
    name: "values",
    purpose:
      "Print the OPTIONAL values block of APPROVAL.md: what the operator loves, likes (which is also where what they ask of an agent as behaviour lives) and dislikes, and how they read and answer. It is HUMAN-AUTHORED GUIDANCE and it is never policy: it grants nothing, forbids nothing and changes no verdict, and no routing, class match, sampling draw, budget, token or execution decision reads it. Read it at the start of a session and weigh it in HOW you work; what you MAY do is the policy block, answered by `policy check`. A file with no values block exits 0 and says in words that the operator declared no values, which keeps a declared absence distinguishable from not having looked. A block that is present and unreadable exits 1 with its load code and is to be treated as absent. Resolves no policy rule, reads no log, writes nothing.",
    human_only: false,
    human_only_note:
      "Human-AUTHORED and agent-FACING, which is the whole point: the block is the operator writing to the agent, so a surface that withheld it from agents would leave the words with no reader. It carries no authority in either direction. Nothing in it can widen what an agent may do, because no enforcement path reads it (SPEC.md §11.1 invariant 10), and an agent cannot write it: the block lives inside APPROVAL.md, which is `policy.core` and rides the whole-file attestation.",
    input: input({
      flags: { ...POLICY_FLAGS, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        path: STRING,
        present: BOOLEAN,
        note: STRING,
        values: nullable(OPEN_OBJECT),
      },
      ["ok", "path", "present", "note", "values"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      {
        code: 1,
        meaning:
          "a values block is present and could not be read; nothing about the policy changed, and the block grants nothing either way",
      },
      USAGE,
      { code: 4, meaning: "a policy path that exists but cannot be read" },
    ],
  },

  {
    name: "env",
    purpose:
      "Resolve .approval/env — the environment SOURCE MAP — and print an export block for a shell to evaluate. THE ONLY VERB THAT READS THAT FILE, and its default output CARRIES SECRETS by design. `env --check` prints a value-free table instead and exits 1 when a variable the policy named is unresolved.",
    human_only: true,
    human_only_note:
      "Its default output puts credential values on stdout for a human to eval into their own shell. That is the whole point of the verb (SPEC.md §11.1 invariant 7: no verb loads that file implicitly), and it is exactly why an agent must not be handed it as a tool.",
    input: input({
      flags: { "--check": "boolean", ...POLICY_FLAGS, ...LOG_FLAG, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: BOOLEAN,
        path: STRING,
        present: BOOLEAN,
        variables: arrayOf(
          object(
            {
              name: STRING,
              status: STRING,
              source: STRING,
              plaintext: BOOLEAN,
              declared: BOOLEAN,
              value: STRING,
              fix: STRING,
              refusal: OPEN_OBJECT,
            },
            ["name", "status", "source", "plaintext", "declared"],
          ),
        ),
      },
      ["ok", "path", "present", "variables"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, { code: 1, meaning: "the file was refused, or --check found an unresolved variable" }, USAGE, IO],
  },

  {
    name: "setup",
    subcommand: "identity",
    purpose:
      "Declare who the human is (APPROVAL_HUMAN) and record it in .approval/env. INTERACTIVE ONLY: it refuses a non-terminal stdin and --json, printing the export line to use instead. The line it writes is inert until a human evaluates `approval env`.",
    human_only: true,
    input: input({ flags: { ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "vault",
    purpose:
      "Mint the vault passphrase, store it in the OS keystore, and record where it lives. INTERACTIVE ONLY. It warns first when a vault already exists, because a vault cannot be re-keyed by changing a variable.",
    human_only: true,
    input: input({ flags: { ...AS_FLAG, ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "sampling",
    purpose:
      "Mint the operator-held audit sampling secret of SPEC.md §5.2, store it, and print the policy line that turns sampling on. It does not edit an attested policy: it prints the `approval policy amend` ceremony instead. INTERACTIVE ONLY.",
    human_only: true,
    input: input({ flags: { ...AS_FLAG, ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "sender-key",
    purpose:
      "Mint the operator-held key that turns a channel account id into the value an `approvers[id].senders` mapping carries (APRV-370), store it, and record where it lives. A published policy and a published log disclose the account otherwise, and a plain unkeyed digest would not fix that: a Telegram id is a short decimal number and the whole space is enumerable. It does not edit an attested policy. INTERACTIVE ONLY — except `--id <account-id>`, which mints and stores nothing and prints the `hmac-sha256:<hex>` mapping line for one account under the key already in the environment, so it runs anywhere.",
    human_only: true,
    human_only_note:
      "Minting it is minting the value every sender mapping is then written against, and an agent that could mint one could re-key the mapping and make every account in the policy unresolvable. The verb classifies policy.core. `--id` is a computation over a key the caller already holds and prints a value designed to be published, so it is not the human-only half.",
    input: input({
      flags: { "--id": "string", ...AS_FLAG, ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "checkpoint",
    purpose:
      "Mint the Ed25519 keypair a human signs the log's head with (APRV-220). The PRIVATE half goes into the vault under approval.checkpoint.key and is never printed; the PUBLIC half is printed with the exact audit.checkpoint_keys block to paste. It does not edit an attested policy, so the key is INERT until a human adds that block and re-attests. --rotate mints a new key and ADDS it to the list; --retire prints the block that drops one, and REFUSES any key that signed a checkpoint, naming the seqs that would stop verifying. INTERACTIVE ONLY.",
    human_only: true,
    human_only_note:
      "It mints the key that makes a checkpoint mean anything. An agent that could run it could mint a key, store it, and then vouch for a chain it had just written, so the verb classifies policy.core and the Claude Code hook denies it before a process starts — behind the terminal check and the --as gate this family already carries.",
    input: input({
      flags: {
        "--rotate": "boolean",
        "--retire": "string",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "channel",
    purpose:
      "Configure one CHANNEL's transport credential: for telegram, collect the bot token, prove it with getMe, discover the approver chat, and record both variable sources. A channel holds no state, so what it needs goes to the OS keystore and .approval/env — never the vault. INTERACTIVE ONLY.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "name", description: "the channel name, e.g. telegram" }], 1),
      flags: { ...AS_FLAG, "--api-base": "string", ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "adapter",
    purpose:
      "Fill the VAULT with one adapter's credentials, asked for from the manifest that adapter declares, validated by the adapter's own rules, and proved against the service without sending anything. An adapter holds the credentials a side effect spends, so its setup fills .approval/vault.enc. INTERACTIVE ONLY.",
    human_only: true,
    input: input({
      positionals: positionals(
        [{ name: "name", description: "the adapter name: email or agentmail" }],
        1,
      ),
      flags: { ...AS_FLAG, ...LOG_FLAG, ...POLICY_FLAGS, ...HELP_FLAGS },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "setup",
    subcommand: "service",
    purpose:
      "Write the launchd user agent (macOS) or systemd user unit (Linux) that runs `approval up` at login. It PRINTS THE WHOLE UNIT for the operator to read before anything is written, and writes only on confirmation. IT NAMES VARIABLES AND NEVER COPIES A VALUE: the unit either evaluates `approval env` in a wrapper the human reads, or reads an EnvironmentFile the human authored and this verb never opens. It does NOT load the service, printing the one arming command instead. Console output goes where the operator chooses and a path inside .approval/ is refused. --uninstall prints the stop command and removes the file. INTERACTIVE ONLY. Appends nothing to the log.",
    human_only: true,
    human_only_note:
      "It installs a STANDING CAPABILITY on someone's machine: a process that starts at login, holds a channel credential, and can put approval prompts in front of a human. That is the one thing in this repo an agent must never arrange for itself, and the interactive refusal is the enforcement.",
    input: input({
      flags: {
        "--platform": "string",
        "--label": "string",
        "--logs": "string",
        "--env-file": "string",
        "--exec": "string",
        "--out": "path",
        "--uninstall": "boolean",
        ...AS_FLAG,
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "vault",
    subcommand: "set",
    purpose:
      "Store one credential in the encrypted vault, with the value read from stdin or from a variable named by --value-env. THE VALUE IS NEVER A COMMAND-LINE ARGUMENT. Appends nothing to the log: a credential's existence is configuration, not an authorized action.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "name", description: "the credential name" }], 1),
      flags: {
        "--value-env": "string",
        "--vault": "path",
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        ...AS_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      { ok: { const: true }, name: STRING, created: BOOLEAN, count: INTEGER, path: STRING },
      ["ok", "name", "created", "count", "path"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "vault",
    subcommand: "list",
    purpose:
      "Print the credential NAMES the vault holds, sorted, with a count and the file path. No value is printed on any path, and there is deliberately no `vault get`. A vault nobody created is a state and not a fault: it reports absent and exits 0.",
    human_only: true,
    human_only_note:
      "Names are not values, but the name set is a map of the machine's reach, and all three vault verbs resolve identity exactly as `policy attest` does. Keeping the noun human-only is what stops an agent's tooling from touching the credential store in passing.",
    input: input({
      flags: {
        "--vault": "path",
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        ...AS_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        present: BOOLEAN,
        path: STRING,
        count: INTEGER,
        names: arrayOf(STRING),
      },
      ["ok", "present", "path", "count", "names"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "vault",
    subcommand: "remove",
    purpose:
      "Delete one credential by name. A name the vault does not hold refuses credential-absent rather than reporting success, because an operator removing a credential wants to know they removed the one they meant.",
    human_only: true,
    input: input({
      positionals: positionals([{ name: "name", description: "the credential name" }], 1),
      flags: {
        "--vault": "path",
        ...LOG_FLAG,
        ...POLICY_FLAGS,
        ...AS_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object({ ok: { const: true }, name: STRING, count: INTEGER, path: STRING }, [
      "ok",
      "name",
      "count",
      "path",
    ]),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "adapter",
    subcommand: "email",
    purpose:
      "Execute one action through the email adapter: send a single RFC 5322 message over SMTP for a communicate.email.external action. The runtime recomputes the payload hash, applies attested policy, and writes both execution events around the send. Manual and selected-live paths spend a grant token; an explicitly policy-authorized supervised or autonomous path has no token. Credentials leave the vault only inside the execution window. This is the hard boundary of SPEC.md §10.4.",
    human_only: false,
    human_only_note:
      "Agent-facing on purpose. Manual and selected-live execution uses a token a human granted for these exact bytes. Explicitly opted-in supervised and autonomous execution follows attested policy without minting a token. The adapter refuses every path the core does not admit.",
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--token": "string",
        "--payload": "path",
        ...AS_FLAG,
        "--vault": "path",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        "--timeout": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        adapter: { const: "email" },
        action_key: STRING,
        task: STRING,
        class: STRING,
        autonomy: STRING,
        payload_hash: SHA256,
        started_seq: INTEGER,
        outcome: { enum: ["execution.completed", "execution.failed"] },
        outcome_seq: INTEGER,
        exit_code: nullable(INTEGER),
        detail: OPEN_OBJECT,
        redactions: INTEGER,
      },
      [
        "ok",
        "adapter",
        "action_key",
        "task",
        "class",
        "autonomy",
        "payload_hash",
        "started_seq",
        "outcome",
        "outcome_seq",
        "exit_code",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      INTEGRITY,
      USAGE,
      TORN,
      IO,
      { code: 5, meaning: "the effective manual path needs a valid execution token; nothing was appended and nothing was sent" },
    ],
  },

  {
    name: "adapter",
    subcommand: "agentmail",
    purpose:
      "Execute one action through the AgentMail adapter: a direct send over the AgentMail API, or the send of a draft the agent already composed. The draft mode re-reads the draft and refuses `agentmail-draft-drifted` when any bound field changed, because authority covers a snapshot of the words and not a mutable draft id. AgentMail has no per-message From — the inbox is the sender — so the bound `from` is checked against the inbox's own address before anything is sent. The runtime recomputes the payload hash, applies attested policy and writes both execution events. Manual and selected-live paths spend a grant token; explicitly opted-in supervised and autonomous paths do not mint one.",
    human_only: false,
    human_only_note:
      "Agent-facing for the reason `adapter email` is. Manual and selected-live paths use a token granted for the exact bytes; explicitly opted-in supervised and autonomous paths follow attested policy without one. The split that makes it safe is in the keys: the agent's own AgentMail key cannot send, and the one that can lives in the vault.",
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--token": "string",
        "--payload": "path",
        ...AS_FLAG,
        "--vault": "path",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        "--timeout": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        adapter: { const: "agentmail" },
        action_key: STRING,
        task: STRING,
        class: STRING,
        autonomy: STRING,
        payload_hash: SHA256,
        started_seq: INTEGER,
        outcome: { enum: ["execution.completed", "execution.failed"] },
        outcome_seq: INTEGER,
        exit_code: nullable(INTEGER),
        detail: OPEN_OBJECT,
        redactions: INTEGER,
      },
      [
        "ok",
        "adapter",
        "action_key",
        "task",
        "class",
        "autonomy",
        "payload_hash",
        "started_seq",
        "outcome",
        "outcome_seq",
        "exit_code",
      ],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [
      OK,
      INTEGRITY,
      USAGE,
      TORN,
      IO,
      { code: 5, meaning: "the effective manual path needs a valid execution token; nothing was appended and nothing was sent" },
    ],
  },

  {
    name: "adapter",
    subcommand: "zzz",
    purpose:
      "Execute one zzz.bot create-thread or create-reply action. The tagged payload selects a fixed production or preview origin and binds the destination, body, metadata, tags and references. The runtime applies attested policy before the write-capable Bearer token leaves the vault. Manual and selected-live paths spend a grant token; explicitly opted-in supervised and autonomous paths do not mint one. The provider Idempotency-Key is derived from the action key and payload hash.",
    human_only: false,
    human_only_note:
      "Agent-facing because the shared adapter contract verifies the exact payload and applies attested policy before the vault credential can be used. It spends a token on manual and selected-live paths.",
    input: input({
      positionals: positionals([{ name: "action-key", description: "the action's idempotency_key" }], 1),
      flags: {
        "--token": "string", "--payload": "path", ...AS_FLAG, "--vault": "path",
        ...POLICY_FLAGS, ...LOG_FLAG, "--timeout": "string", ...JSON_FLAG, ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true }, adapter: { const: "zzz" }, action_key: STRING,
        task: STRING, class: STRING, autonomy: STRING, payload_hash: SHA256,
        started_seq: INTEGER, outcome: { enum: ["execution.completed", "execution.failed"] },
        outcome_seq: INTEGER, exit_code: nullable(INTEGER), detail: OPEN_OBJECT, redactions: INTEGER,
      },
      ["ok", "adapter", "action_key", "task", "class", "autonomy", "payload_hash", "started_seq", "outcome", "outcome_seq", "exit_code"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, TORN, IO, { code: 5, meaning: "the effective manual path needs a valid execution token; nothing was appended and nothing was sent" }],
  },

  {
    name: "hook",
    subcommand: "claude-code",
    purpose:
      "Put the gate in front of an agent harness: read one Claude Code PreToolUse event on stdin, classify the command, resolve the class against APPROVAL.md, and answer allow or deny on stdout — waiting on a real decision when the class is manual. THE VERDICT IS NEVER 'ask': a decision taken outside the log is a decision nothing can audit. Exit 0 carries the verdict, and exit 2 means the hook itself is misconfigured.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: the harness invokes it around the agent's own tool calls. It records the agent's proposal and waits for a human; it never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the verdict (allow OR deny) is the JSON object on stdout" },
      { code: 2, meaning: "the hook is misconfigured; the harness blocks and reads stderr" },
    ],
  },

  {
    name: "hook",
    subcommand: "cursor",
    purpose:
      "Put the gate in front of a local Cursor Agent: read one native preToolUse event on stdin, classify Shell commands and Write/Delete paths, resolve the class against APPROVAL.md, and answer native {permission: allow|deny} JSON on stdout — waiting on a real decision when the class is manual. THE VERDICT IS NEVER 'ask'. Exit 0 carries the verdict, and exit 2 means the hook itself is misconfigured.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: the harness invokes it around the agent's own tool calls. It records the agent's proposal and waits for a human; it never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the verdict (allow OR deny) is the JSON object on stdout" },
      { code: 2, meaning: "the hook is misconfigured; the harness blocks and reads stderr" },
    ],
  },

  {
    name: "hook",
    subcommand: "codex",
    purpose:
      "Read one Codex PreToolUse or PostToolUse event on stdin and strictly validate its stable ids, tool, and visible working directory. PreToolUse denies Bash because Codex does not expose its effective per-call workdir; direct apply_patch is an experimental bounded gate surface and receives nested allow or deny JSON. Manual patch classes wait on a log-backed decision. PostToolUse records an outcome only when a native-verified closed reading exists. THE VERDICT IS NEVER 'ask'. Exit 0 carries a pre-tool verdict, while a post-tool diagnostic uses the post-hook status contract.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: Codex invokes it around the agent's own Bash and apply_patch calls. Bash is refused before gate intake; direct patches can record the agent's proposal and wait for a human. It never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--retry-grace": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the PreToolUse verdict (allow OR deny) is the JSON object on stdout, or a reported PostToolUse counterpart landed" },
      { code: 2, meaning: "the hook is misconfigured or a PostToolUse outcome was not recorded; the diagnostic is on stderr" },
    ],
  },

  {
    name: "hook",
    subcommand: "grok",
    purpose:
      "Read one Grok Build PreToolUse event on stdin (camelCase keys), classify its Bash command and its Edit, Write, MultiEdit and NotebookEdit paths, resolve the class against APPROVAL.md, and answer {decision, reason} on stdout — waiting on a real decision when the class is manual. THE VERDICT IS NEVER 'ask'. A DENY IS EXIT 2, not exit 0 with a body: Grok reads the exit code, so the Claude dialect's exit-0 deny would be read as an allow, and Grok states that it reads .claude/settings.json for compatibility, which is how that dialect can fire under a Grok session in the first place. Exit 0 is an allow whatever stdout said.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: Grok Build invokes it around the agent's own tool calls. It records the agent's proposal and waits for a human; it never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--retry-grace": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the tool call is allowed; the {decision, reason} object is on stdout" },
      { code: 2, meaning: "the tool call is DENIED, or the hook is misconfigured; either way Grok blocks and reads the reason" },
    ],
  },

  {
    name: "hook",
    subcommand: "muse",
    purpose:
      "Read one Meta Muse Code PreToolUse or PostToolUse event on stdin (snake_case), classify its bash command or its write_file, read_file and search paths, resolve the class against APPROVAL.md, and answer allow or deny — waiting on a real decision when the class is manual. THE VERDICT IS NEVER 'ask'. It answers in ONE dialect and nothing else, the nested permissionDecision object at exit 0, because Muse treats output carrying any unsupported key as a failed hook and a failed hook FAILS OPEN. A Contributor-tier model is refused for every tool call regardless of policy (hook-muse-contributor-model): Meta trains on that tier's prompts and completions, so every read is a disclosure. Muse fails open on hook crash, timeout and malformed output, so this is enforcement only while the hook is healthy and answers inside the timeout the human commits.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: Muse invokes it around the agent's own tool calls. It proposes and waits; it never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--retry-grace": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the PreToolUse verdict (allow OR deny) is the JSON object on stdout, or a reported PostToolUse counterpart landed" },
      { code: 2, meaning: "the hook is misconfigured or a PostToolUse outcome was not recorded; the diagnostic is on stderr" },
    ],
  },

  {
    name: "hook",
    subcommand: "hermes",
    purpose:
      "Read one Hermes Agent pre_tool_call or post_tool_call event on stdin (snake_case, and the event names are its own rather than Claude Code's), classify its terminal command or its write_file and patch paths and its read paths, resolve the class against APPROVAL.md, and answer allow or deny — waiting on a real decision when the class is manual. THE VERDICT IS NEVER 'ask'. It answers in ONE dialect and nothing else, Hermes's own {action, message} object: a deny is that object AT EXIT 2, which Hermes documents as an unconditional block whose message it reads from the stdout directive first (so body and code agree by the harness's own rule, and a refusal whose body never made it out still blocks); an allow is {} at exit 0, because Hermes has no allow directive and no directive is the allow, so the allow's reason goes to stderr. The Claude-compatible {decision, reason} form is never emitted beside it, because Muse established that a refusal hedged across dialects is read as a broken hook rather than as a stronger no. execute_code is refused outright (hook-hermes-execute-code-unbound): the call carries a program and no path, no argv and no working directory, so no class can be resolved and no payload can bind what it would do. A terminal call that names no absolute workdir, and a write_file, patch, read_file or search_files call whose path is relative or absent, are refused too (hook-unsupported-execution-context, APRV-415): the live probe found that Hermes resolves both against a per-session recorded directory that a cd moves and that no field of the event carries, so the verdict would bind bytes in a directory the hook cannot see, and the refusal names the retry — an absolute path — so the session repairs itself. A per-entry fail_closed makes a hook crash, timeout or unparseable output BLOCK, which the same probe OBSERVED on Hermes main at 118984d7 in three trials of three, making this the first harness since Claude Code whose hook is a gate rather than a backstop; its default is false and v0.21.3 (build 2026.9.14) ignores the key silently, so docs/hermes-hook.md states the version floor before it states anything else and approval doctor's harness-version row reports a build below it.",
    human_only: false,
    human_only_note:
      "The agent harness surface, so agent-facing by construction: Hermes invokes it around the agent's own tool calls. It proposes and waits; it never records a decision.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--timeout": "string",
        "--interval": "string",
        "--retry-grace": "string",
        "--harness-cap": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "an allow ({} on stdout, the reason on stderr), and every post_tool_call report, which exits 0 whatever it found because Hermes reads exit 2 as a block and the call has already run" },
      { code: 2, meaning: "a deny: the {action:'block', message} object on stdout is the message and the exit code is the unconditional block under it; also a usage error before any event was read, which prints no verdict" },
    ],
  },

  {
    name: "hook",
    subcommand: "classify",
    purpose:
      "Print what the classifier makes of a command line: the segments it split it into, the class it assigned each, and the rule that decided. Reads no log, resolves no policy, writes nothing. The classifier is best effort and is not scheming-robust; it reads the command text and never the agent's own description of it.",
    human_only: false,
    input: input({ flags: { ...JSON_FLAG, ...HELP_FLAGS }, trailing: TRAILING }),
    output: object(
      {
        ok: BOOLEAN,
        segments: arrayOf(
          object({ text: STRING, class: nullable(STRING), rule: nullable(STRING) }, ["text"]),
        ),
        classes: arrayOf(STRING),
      },
      ["ok", "segments", "classes"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: READ_ONLY_EXIT_CODES,
  },

  {
    name: "import",
    subcommand: "agents-md",
    purpose:
      "Parse an AGENTS.md-style permissions section into DRAFT policy classes for a human to confirm (SPEC.md §12), by a fixed ordered keyword table with no model in the loop. THE DRAFT AUTHORIZES NOTHING: it never writes APPROVAL.md, never appends, never attests. A bullet the table cannot place is preserved verbatim and covered by defaults.autonomy.",
    human_only: false,
    input: input({
      positionals: positionals([{ name: "file", description: "the markdown file to parse" }], 1),
      flags: { "--out": "path", ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        source: STRING,
        out: nullable(STRING),
        classes: arrayOf(
          object({ class: STRING, autonomy: STRING, from: STRING, section: STRING }, [
            "class",
            "autonomy",
            "from",
            "section",
          ]),
        ),
        unmapped: arrayOf(object({ text: STRING, section: STRING }, ["text", "section"])),
        ignored: arrayOf(STRING),
        warnings: arrayOf(STRING),
        // APRV-240: the fenced DRAFT values block, or null when the source
        // named none of the four values headings. Null is a declaration and
        // not a gap; the verb never drafts a values block nobody asked for.
        values_draft: nullable(STRING),
      },
      ["ok", "source", "out", "classes", "unmapped", "ignored", "warnings", "values_draft"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "codex",
    subcommand: "prepare",
    purpose:
      "Write a fresh inert review bundle for a constrained Codex host. It writes only --output, activates nothing, and cannot establish enforcement.",
    human_only: true,
    human_only_note:
      "Host preparation is an operator workflow and is excluded with the whole codex family from the broad agent MCP catalog.",
    input: input({
      flags: {
        "--instance": "string", "--workspace": "string", "--primary": "string",
        "--install-root": "string", "--output": "string", "--codex": "string", "--node": "string",
        ...JSON_FLAG, ...HELP_FLAGS,
      },
    }),
    output: object(
      { ok: { const: true }, inert: { const: true }, output: STRING, files: arrayOf(STRING), manifest: OPEN_OBJECT },
      ["ok", "inert", "output", "files", "manifest"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "setup",
    purpose:
      "Verify a prepared Codex bundle's exact file set, hashes, manifest, and generated bytes. Success means internally consistent and inert, never installed or ready.",
    human_only: true,
    human_only_note: "Setup verification belongs to the operator and is absent from the broad agent MCP catalog.",
    input: input({ flags: { "--check": "string", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: object(
      {
        ok: { const: true }, inert: { const: true }, ready: { const: false },
        bundle: STRING, files: arrayOf(STRING), reason: { const: "broker-and-runner-not-shipped" },
      },
      ["ok", "inert", "ready", "bundle", "files", "reason"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "doctor",
    purpose:
      "Fail-closed inspection of the manifest, platform, pinned version declarations, principals, path separation, symlinks, ownership, modes, invocation, broker and runner. It executes no manifest binary and APRV-325.1 always reports runtime versions unchecked and not ready.",
    human_only: true,
    human_only_note: "Strict host custody inspection is an operator surface and is absent from the broad agent MCP catalog.",
    input: input({ flags: { "--manifest": "string", "--strict": "boolean", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "apply",
    purpose:
      "Apply one bounded typed workspace proposal through the gate (APRV-325.2). The manifest supplies the actor, workspace root, policy and log, and the proposal file supplies only operations and the policy digest it was built against; an unknown key is refused rather than ignored. One action is registered per distinct path class and never collapsed, every leg is authorized and started before any byte moves, and the change is staged, journaled and applied under a workspace lock. The outcome reported is what reading the workspace back proved: applied, not applied, or honestly unknown.",
    human_only: true,
    human_only_note:
      "The broker is reached by a constrained Codex session through `codex serve`, which publishes exactly one tool. Publishing this verb on the broad agent MCP catalog would put a second door beside that one, and the whole point of the strict server is that there is only the one.",
    input: input({
      flags: {
        "--manifest": "string",
        "--proposal": "string",
        "--token": "string",
        "--require-exclusive-custody": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      {
        ok: { const: true },
        version: { const: "approval.codex.broker.v1" },
        task: STRING,
        payload_hash: SHA256,
        policy_sha256: SHA256,
        legs: arrayOf(object(
          { class: STRING, actionKey: STRING, mode: { enum: ["policy", "token"] } },
          ["class", "actionKey", "mode"],
        )),
        custody: object(
          { kind: { enum: ["os-exclusive", "advisory"] }, findings: arrayOf(STRING) },
          ["kind", "findings"],
        ),
        state: { const: "after" },
      },
      ["ok", "version", "task", "payload_hash", "policy_sha256", "legs", "custody", "state"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "recover",
    purpose:
      "Read a workspace's retained transaction journal and report whether the workspace is in the approved before-state, the approved after-state, or neither. It changes nothing: a mixed workspace is a person's to reconcile, and a recovery that rolled one either way would be guessing which half was approved. Exits 1 on mixed.",
    human_only: true,
    human_only_note: "Reading a half-applied workspace is an operator's diagnosis and belongs beside the reconcile verb, which is human-only for the same reason.",
    input: input({ flags: { "--manifest": "string", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "start",
    purpose:
      "Prepare a confined Codex session and, with `-- <command>`, run something inside it (APRV-325.3). The shell gets a disposable workspace that is the ONLY path it may write; the canonical workspace is readable and never writable; reads are jailed to exactly those two roots, so the gate home and everything else the host holds are unreadable; the environment is an allow-list rather than a filtered copy of the operator's; and outbound network is denied with loopback. There is no opt-out flag and no unwrapped fallback: a host with no sandbox mechanism refuses rather than running the shell and calling it confined. With no `-- <command>` it reports the room and runs nothing. Its exit code is the child's.",
    human_only: true,
    human_only_note: "Starting a constrained host session is an operator action and is absent from broad MCP.",
    input: input({
      flags: { "--manifest": "string", "--timeout": "string", ...JSON_FLAG, ...HELP_FLAGS },
      trailing: TRAILING,
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE],
  },
  {
    name: "codex",
    subcommand: "serve",
    purpose:
      "Serve the workspace broker over stdio as EXACTLY ONE MCP tool, `codex_workspace_apply`, with a positive server-side allowlist checked at call time as well as at list time. Distinct from `mcp serve`, whose catalog is this whole registry: a constrained session must reach one door and the same door next month. The published input schema carries no identity, path, class, token or sandbox argument, because none exists to remove.",
    human_only: true,
    human_only_note: "The strict server is separate from and never published by the broad MCP server; starting one is an operator's act, as `mcp serve` is.",
    input: input({ flags: { "--manifest": "string", "--require-exclusive-custody": "boolean", ...JSON_FLAG, ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, INTEGRITY, USAGE, IO],
  },
  {
    name: "codex",
    subcommand: "bridge",
    purpose:
      "Start `codex app-server` and answer every approval request it raises through the policy and the log (APRV-361). Each exec request carries `command` and `cwd` on one frame, minted by the harness runtime, which is the pair the native hook lacks and refuses for want of; the request goes through the hook's own decision path — classify, the human-only refusal, the loop floor, register, request, wait on the verified view — and the answer is `{id, result: {decision}}` on the connection. Accept or decline only, in the vocabulary the request advertised, never `acceptForSession`, `cancel` or `abort`. The deadline is the policy's `approval_ttl`, because this transport has no timeout. An ADVISORY checkpoint and never a boundary: see docs/codex-app-server-bridge.md.",
    human_only: true,
    human_only_note:
      "An OPERATOR process, like `codex serve`: it launches a long-lived server, holds the acting identity every answer is recorded under, and decides questions on a connection this transport owns. An agent that could start one would gain a second writer against the log nobody supervises.",
    input: input({
      flags: {
        "--prompt": "string",
        "--workspace": "string",
        ...AS_FLAG,
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        "--wait": "string",
        "--interval": "string",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
      trailing: TRAILING,
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [OK, USAGE, IO],
  },

  {
    name: "mcp",
    subcommand: "serve",
    purpose:
      "Serve the verbs of this registry as MCP tools, in the foreground, sharing the CLI's code paths (SPEC.md §10.5). Over stdio by default; `--http` serves the streamable-HTTP transport instead, one MCP session per connection, binding 127.0.0.1 unless `--listen` names another interface in full. The published tool list is this registry filtered by human_only false, less `consume` (internal plumbing) and `hook claude-code` / `hook cursor` (each reads a stdin this transport owns), and every tool's input schema is the verb's own with `--as` removed. Identity is the SERVER's under both transports and no tool call can supply or change it: one fixed agent identity by default, or, under `--http --guest`, one `agent:guest-<id>` minted per session before that session's transport exists.",
    human_only: true,
    human_only_note:
      "An OPERATOR process, like `daemon run`: long-lived, launched by a person, and holding the agent identity every tool call is recorded under. It publishes no human-only verb, so an agent that could start one would gain no authority it lacked; what it would gain is a second writer against the log nobody supervises, and a choice of identity that belongs to the human who launched the process. Marked human_only so no wrapper offers a wrapper.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--http": "boolean",
        "--port": "string",
        "--listen": "string",
        "--guest": "boolean",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the server was interrupted and closed cleanly" },
      USAGE,
      { code: 4, meaning: "the transport did not close cleanly" },
    ],
  },

  {
    name: "serve",
    purpose:
      "Serve the verbs of this registry over HTTP, in the foreground, for a harness in a sandbox that has no local log and no local policy. The published surface is `mcp serve`'s exactly — the registry filtered by human_only false, `--as` deleted from every schema, the launch identity appended last, no grant — plus the three things the MCP transport withheld for transport reasons: `hook/<harness>` taking the harness envelope as the request body and answering the bytes the stdin form prints, `log/follow` paged by an exclusive (seq, hash) cursor, and `export`, the store as an archive carrying the policy, the log, the payload bytes behind every payload_hash and the projections, and never the keys, the environment source map or the vault. TWO bearer credentials come from the launch environment and authorization is PER VERB: the agent one opens the hook and an allowlist of what a harness under oversight needs in order to ask and to act on a grant, the tenant one opens everything else, so the agent never reads the log it is judged by and a verb added to this registry is the tenant's until somebody widens the list. Binds loopback unless an explicit flag widens it; it terminates no TLS.",
    human_only: true,
    human_only_note:
      "An OPERATOR process, for `mcp serve`'s reason and one more. It is long-lived, launched by a person, and holds the agent identity every call is recorded under; on top of that it holds BOTH credentials, and the party that decides which door an agent gets is not the agent.",
    input: input({
      flags: {
        ...AS_FLAG,
        "--port": "string",
        "--listen": "string",
        "--allow-non-loopback": "boolean",
        "--hook-timeout": "string",
        "--hook-harness-cap": "string",
        "--hook-threads": "string",
        "--hook-queue": "string",
        ...POLICY_FLAGS,
        ...LOG_FLAG,
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the server was interrupted and closed cleanly" },
      USAGE,
      { code: 4, meaning: "the listener could not bind, or did not close cleanly" },
    ],
  },

  {
    name: "muse",
    purpose:
      "Start the single-tenant local Muse consumer prototype. It exposes bounded register and request proposals plus a verified pending inbox, status and canonical request detail, with distinct read and proposal launch credentials. It has no human decision, token, execution, export or generic verb route; the configured Telegram channel remains the human decision path.",
    human_only: true,
    human_only_note: "An operator launches this credential-holding listener and pins its tenant and store before accepting calls.",
    input: input({ flags: { "--dir": "path", "--port": "string", ...HELP_FLAGS } }),
    output: null,
    error: ERROR_SCHEMA,
    exit_codes: [
      { code: 0, meaning: "the local listener was interrupted and closed cleanly" },
      USAGE,
      { code: 4, meaning: "the local listener could not bind" },
    ],
  },

  {
    name: "reindex",
    purpose:
      "Rebuild the SQLite index projection from the log. The database is a cache and the log is the truth: the index is rebuilt from scratch at a temporary path and renamed into place. A corrupt log is refused outright and a torn tail is refused without --force. The log is never written to.",
    human_only: false,
    input: input({
      flags: {
        ...LOG_FLAG,
        "--index": "path",
        "--force": "boolean",
        ...JSON_FLAG,
        ...HELP_FLAGS,
      },
    }),
    output: object(
      { ok: { const: true }, records: INTEGER, head: HEAD, truncated: BOOLEAN },
      ["ok", "records", "head", "truncated"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },

  {
    name: "render",
    purpose:
      "Regenerate .approval/QUEUE.md, the read-only markdown queue projection of SPEC.md §9.1, whole, from the verified log. This is the screenshot and never the truth: editing the file authorizes nothing and the next render overwrites it. Writes exactly one file, atomically; a log that does not verify refuses and writes nothing.",
    human_only: false,
    input: input({
      flags: { ...LOG_FLAG, "--out": "path", ...POLICY_FLAGS, ...JSON_FLAG, ...HELP_FLAGS },
    }),
    output: object(
      {
        ok: { const: true },
        out: STRING,
        bytes: INTEGER,
        head: HEAD,
        pending: INTEGER,
        skipped: INTEGER,
        audit_backlog: INTEGER,
        now: STRING,
      },
      ["ok", "out", "bytes", "head", "pending", "skipped", "audit_backlog", "now"],
    ),
    error: ERROR_SCHEMA,
    exit_codes: BASE_EXIT_CODES,
  },
];

/** The registry. Order is the order the verb table prints in. */
export const VERB_REGISTRY: readonly VerbSpec[] = VERBS;

/**
 * The registry as the agent-facing guide prints it: every verb but the
 * `operator_only` ones (see {@link VerbSpec.operator_only}).
 */
export const AGENT_GUIDE_VERBS: readonly VerbSpec[] = VERBS.filter(
  (spec) => spec.operator_only !== true,
);

/** `<name>` or `<name> <subcommand>` — how a verb is written on a command line. */
export function verbLabel(spec: VerbSpec): string {
  return spec.subcommand === undefined ? spec.name : `${spec.name} ${spec.subcommand}`;
}
