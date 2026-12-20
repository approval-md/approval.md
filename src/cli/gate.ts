/**
 * The gate verbs of SPEC.md §10.1: `approval register`, `approval request`,
 * `approval grant|reject|revoke`, and `approval expire`.
 *
 * As everywhere else in this CLI, **no logic lives here.** State derivation,
 * transition legality, TTL arithmetic, attestation, and budgets are all
 * `core/gate.ts`; frontmatter reading is `core/frontmatter.ts`; the append is
 * `core/log.ts`. This file resolves paths and identity, chooses an exit code,
 * and formats output.
 *
 * Four choices are load-bearing enough to state plainly.
 *
 * **A gate refusal is exit 1, not exit 2.** "You may not do that" is not a
 * usage error — the command was well-formed, the runtime understood it, and the
 * answer is no. Grouping refusals with typos would train agents to retry with
 * different flags when the correct response is to ask a human. Exit 2 stays what
 * it has always been: an unknown flag, a missing argument, an unresolvable
 * identity. The frozen `error.code` inside `--json` is what a caller branches on
 * to tell *which* refusal it was.
 *
 * **The log supplies the action's declaration, not flags.** `approval request
 * <task> --action <key>` reads the action's class, cost, reversibility and
 * summary from the `task.registered` record in the log — the same record
 * `approval register` wrote from the envelope. There are no `--class` /
 * `--cost` flags, deliberately: an agent that could name its own class at
 * request time could declare `read.web` for an action registered as
 * `financial.spend`, and SPEC.md §7's "class MUST be declared before a token can
 * be requested" would mean nothing. Register once from the file; request against
 * what was registered. A task file edited after registration is `envelope.drift`
 * (M5), not a silent re-declaration.
 *
 * **`register` reads task files but never writes them.** Unknown frontmatter
 * keys are preserved trivially here because nothing is rewritten at all;
 * round-trip rewriting is M6.
 *
 * **grant / reject / revoke are human-only**, via `resolveHumanActor` — `--as
 * human:<id>` or `APPROVAL_HUMAN`, refused at exit 2 when absent or when it
 * names an agent. `expire` takes no identity at all: it is the system verb, and
 * `core/gate.ts` stamps `system:gate`.
 *
 * **This layer no longer reads the clock.** It used to pass `new Date()` into
 * every gate call; under amended SPEC.md §8 (A2) a gate-typed event's `ts` is
 * assigned inside core at the write boundary, and there is no parameter here to
 * pass one through. Nothing about determinism is lost — core reads an injected
 * clock — and one caller-supplied-timestamp seam is gone.
 */

import { readFileSync } from "node:fs";
import { isAbsolute, resolve as resolvePathSegments } from "node:path";

import { HUMAN_ACTOR_ENV, resolveHumanActor } from "../core/attest.js";
// The graded reaction a grant may carry (APRV-239). Defined in `core/audit.ts`
// beside the projection that reads it back, so there is one vocabulary and one
// spelling of it across both surfaces that write it.
import { isReaction, REACTIONS } from "../core/audit.js";
import {
  decide,
  expire,
  PROPOSE_KEY_MAX_BYTES,
  PROPOSE_PAYLOAD_MAX_BYTES,
  PROPOSE_SUMMARY_MAX_BYTES,
  propose,
  register,
  registeredAction,
  request,
  readGateRecords,
  startProposed,
  withdraw,
  type Decision,
  type GateOptions,
  type GateRefusal,
} from "../core/gate.js";
import { recordRefusedDecision } from "../core/decision-refusal.js";
import { isWithdrawReason, WITHDRAW_REASONS } from "../core/state.js";
import { boolFlag, parseFlags, stringFlag, type FlagKind } from "./args.js";
import {
  EXIT_INTEGRITY,
  EXIT_IO,
  EXIT_OK,
  EXIT_TORN_TAIL,
  EXIT_USAGE,
} from "./exit-codes.js";
import {
  EXPIRE_HELP,
  GRANT_HELP,
  PROPOSE_HELP,
  REGISTER_HELP,
  REJECT_HELP,
  REQUEST_HELP,
  REVOKE_HELP,
  START_HELP,
  WITHDRAW_HELP,
} from "./help.js";
import type { Streams } from "./main.js";
import { DEFAULT_LOG_PATH, resolvePath } from "./paths.js";
import { refusal as renderRefusal, style, tokenPanel } from "./style.js";
import { usageErrorText } from "./usage.js";
import { reservedKindNote } from "../core/identity.js";
import { terminalHandleClaimKeyResolver } from "./checkpoint-tap.js";

/** Identity accepted by the proposing verbs: a person or an agent. */
const PRINCIPAL_ACTOR = /^(human|agent):.+/u;

const COMMON_FLAGS: Record<string, FlagKind> = {
  "--log": "string",
  "--json": "boolean",
  "--help": "boolean",
  "-h": "boolean",
};

const POLICY_FLAGS: Record<string, FlagKind> = {
  "--policy": "string",
  "--dir": "string",
};

function wantsJson(argv: string[]): boolean {
  return argv.includes("--json");
}

function absolute(value: string, cwd: string): string {
  return isAbsolute(value) ? value : resolvePathSegments(cwd, value);
}

function usageError(streams: Streams, json: boolean, message: string, helpText: string): number {
  if (json) streams.err(`${JSON.stringify({ error: { code: "usage", message } })}\n`);
  else streams.err(usageErrorText(message, helpText));
  return EXIT_USAGE;
}

/** A filesystem fact, reported as one: exit 4, never a gate refusal code. */
function ioError(streams: Streams, json: boolean, message: string): number {
  if (json) streams.err(`${JSON.stringify({ error: { code: "io", message } })}\n`);
  else streams.err(`approval: ${message}\n`);
  return EXIT_IO;
}

/**
 * Map a core refusal onto the frozen exit table.
 *
 * Everything the gate itself decided is {@link EXIT_INTEGRITY}. Only facts about
 * the filesystem are {@link EXIT_IO}, and only a crashed write is
 * {@link EXIT_TORN_TAIL} — the same split the log commands already draw.
 */
function refusalExitCode(refusal: GateRefusal): number {
  switch (refusal.code) {
    case "log-unreadable":
    case "task-file-unreadable":
    // The store could not be written: a filesystem fact, like the two above,
    // and not a statement about what the gate decided. `payload-mismatch` is
    // the opposite and stays at EXIT_INTEGRITY — the gate looked at the bytes
    // and said no.
    case "payload-store-failed":
      return EXIT_IO;
    // APRV-445: the caller must change the call, as for any usage error. Its
    // own code rather than `usage` so a caller can tell "too big" from a typo.
    case "payload-too-large":
    case "key-class-mismatch":
      return EXIT_USAGE;
    case "log-torn-tail":
      return EXIT_TORN_TAIL;
    case "append-failed":
      switch (refusal.append?.code) {
        case "corrupt-tail":
          return EXIT_TORN_TAIL;
        case "io":
        case "lock-timeout":
          return EXIT_IO;
        default:
          return EXIT_INTEGRITY;
      }
    default:
      return EXIT_INTEGRITY;
  }
}

/** Emit a refusal in the frozen shape and return its exit code. */
function emitRefusal(streams: Streams, json: boolean, refusal: GateRefusal): number {
  if (json) {
    const error: Record<string, unknown> = { code: refusal.code, message: refusal.message };
    if (refusal.detail !== undefined) error["detail"] = refusal.detail;
    if (refusal.state !== undefined) error["state"] = refusal.state;
    if (refusal.verdicts !== undefined) error["verdicts"] = refusal.verdicts;
    // APRV-173: the request-volume verdicts behind `queue-full` / `rate-limited`.
    // Their own key rather than `verdicts`, because a caller reading money out
    // of a budget refusal must not find queue counts under the same name.
    if (refusal.limits !== undefined) error["limits"] = refusal.limits;
    if (refusal.errors !== undefined) error["errors"] = refusal.errors;
    // APRV-448: which write-boundary refusal sits under `append-failed`, as
    // `approval gate` already reports it. `daemon-not-allowed` and a moved head
    // have nothing in common as repairs, and a caller over `approval serve`
    // must be able to tell them apart without parsing the message.
    if (refusal.append !== undefined) error["append"] = refusal.append.code;
    if (refusal.record !== undefined) error["seq"] = refusal.record.seq;
    streams.err(`${JSON.stringify({ ok: false, error })}\n`);
  } else {
    // APRV-91 #8/#13: glyph, machine-readable code, message. No help page
    // follows a refusal, and no `fix:` line is invented here — the gate's
    // refusals name a state (`not-granted`, `already-decided`) rather than a
    // single command that repairs it, and a wrong fix is worse than none.
    streams.err(`${renderRefusal(style({ json }), refusal.code, refusal.message)}\n`);
  }
  return refusalExitCode(refusal);
}

function emitJson(streams: Streams, value: unknown): void {
  streams.out(`${JSON.stringify(value)}\n`);
}

/** Where policy lives, from `--policy` / `--dir`, with the CLI's cwd default. */
function gateOptions(
  flags: Record<string, string | boolean>,
  cwd: string,
): GateOptions {
  const policyFlag = stringFlag(flags, "--policy");
  const dirFlag = stringFlag(flags, "--dir");
  if (policyFlag !== null) return { policy: { file: absolute(policyFlag, cwd) } };
  return { policy: { dir: dirFlag === null ? cwd : absolute(dirFlag, cwd) } };
}

interface Front {
  flags: Record<string, string | boolean>;
  positionals: string[];
  json: boolean;
  logPath: string;
}

type FrontOutcome = { kind: "handled"; code: number } | ({ kind: "run" } & Front);

function front(
  argv: string[],
  spec: Record<string, FlagKind>,
  helpText: string,
  streams: Streams,
  cwd: string,
): FrontOutcome {
  const json = wantsJson(argv);
  const parsed = parseFlags(argv, spec);
  if (!parsed.ok) {
    return { kind: "handled", code: usageError(streams, json, parsed.message, helpText) };
  }
  if (boolFlag(parsed.flags, "--help") || boolFlag(parsed.flags, "-h")) {
    streams.out(`${helpText}\n`);
    return { kind: "handled", code: EXIT_OK };
  }
  return {
    kind: "run",
    flags: parsed.flags,
    positionals: parsed.positionals,
    json,
    logPath: resolvePath(stringFlag(parsed.flags, "--log"), DEFAULT_LOG_PATH, cwd),
  };
}

/**
 * Identity for the proposing verbs (`register`, `request`).
 *
 * `--as` accepts `human:<id>` or `agent:<id>` — an agent proposing an action is
 * the normal case, and the whole point of the gate is that proposing is not
 * deciding. `APPROVAL_HUMAN` is the fallback and, being a *human* variable,
 * supplies only a human identity. There is no default: an unattributed request
 * is a request nobody can be asked about.
 */
function resolvePrincipalActor(asFlag: string | null): string | null {
  if (asFlag !== null) return PRINCIPAL_ACTOR.test(asFlag) ? asFlag : null;
  return resolveHumanActor();
}

// ---------------------------------------------------------------------------
// register
// ---------------------------------------------------------------------------

export function commandRegister(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    { ...COMMON_FLAGS, "--as": "string" },
    REGISTER_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const file = positionals[0];
  if (file === undefined) return usageError(streams, json, "missing <task-file> argument", REGISTER_HELP);
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, REGISTER_HELP);
  }

  const asFlag = stringFlag(flags, "--as");
  const actor = resolvePrincipalActor(asFlag);
  if (actor === null) return identityUsageError(streams, json, asFlag, REGISTER_HELP);

  const result = register(logPath, { file: absolute(file, cwd) }, actor);
  if (!result.ok) return emitRefusal(streams, json, result);

  if (json) {
    emitJson(streams, {
      ok: true,
      seq: result.record.seq,
      task: result.task,
      actions: result.actions.length,
    });
  } else {
    streams.out(
      `registered ${result.task} at seq ${result.record.seq}: ${result.actions.length} action(s)\n`,
    );
  }
  return EXIT_OK;
}

function identityUsageError(
  streams: Streams,
  json: boolean,
  asFlag: string | null,
  helpText: string,
): number {
  if (asFlag !== null) {
    return usageError(
      streams,
      json,
      `--as expects human:<id> or agent:<id>, got ${JSON.stringify(asFlag)}`,
      helpText,
    );
  }
  return usageError(
    streams,
    json,
    `no identity: set ${HUMAN_ACTOR_ENV}=human:<id> or pass --as human:<id> | agent:<id>`,
    helpText,
  );
}

// ---------------------------------------------------------------------------
// request
// ---------------------------------------------------------------------------

type PayloadFlag =
  | { ok: true; value: unknown }
  | { ok: false; code: number; message: string };

/**
 * `--payload <file>` or `--payload -` (stdin), as a JSON value.
 *
 * Two failures, two exit codes, on purpose: a file that cannot be read is an I/O
 * fact (exit 4) and bytes that are not JSON are a usage error (exit 2). Neither
 * is a gate refusal — the gate was never asked — and neither writes anything.
 *
 * The value is handed to `core/gate.ts` as a value, not as a path: the store is
 * addressed by the RFC 8785 hash of the *material*, so a file's own formatting,
 * key order and whitespace are irrelevant by construction.
 */
function readPayloadFlag(flag: string, cwd: string): PayloadFlag {
  const source = flag === "-" ? 0 : absolute(flag, cwd);
  const where = flag === "-" ? "stdin" : String(source);
  let raw: string;
  try {
    raw = readFileSync(source, "utf8");
  } catch (cause) {
    return {
      ok: false,
      code: EXIT_IO,
      message: `--payload ${where} could not be read: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch (cause) {
    return {
      ok: false,
      code: EXIT_USAGE,
      message: `--payload ${where} is not valid JSON: ${
        cause instanceof Error ? cause.message : String(cause)
      }; the payload store holds the exact material the binding names, so it must parse before it can be hashed`,
    };
  }
}

export function commandRequest(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    {
      ...COMMON_FLAGS,
      ...POLICY_FLAGS,
      "--as": "string",
      "--action": "string",
      "--payload": "string",
    },
    REQUEST_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const task = positionals[0];
  if (task === undefined) return usageError(streams, json, "missing <task> argument", REQUEST_HELP);
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, REQUEST_HELP);
  }
  const actionKey = stringFlag(flags, "--action");
  if (actionKey === null) {
    return usageError(streams, json, "missing --action <key>", REQUEST_HELP);
  }

  const asFlag = stringFlag(flags, "--as");
  const actor = resolvePrincipalActor(asFlag);
  if (actor === null) return identityUsageError(streams, json, asFlag, REQUEST_HELP);

  // APRV-28: the bytes, read at the edge and handed to core as a value. Read
  // before anything is appended so an unreadable file costs nothing.
  const payloadFlag = stringFlag(flags, "--payload");
  const material = payloadFlag === null ? null : readPayloadFlag(payloadFlag, cwd);
  if (material !== null && !material.ok) {
    return material.code === EXIT_IO
      ? ioError(streams, json, material.message)
      : usageError(streams, json, material.message, REQUEST_HELP);
  }

  // The action's declaration comes from the log's task.registered record, never
  // from flags — see the module header.
  const read = readGateRecords(logPath);
  if (!read.ok) return emitRefusal(streams, json, read);
  const declared = registeredAction(read.records, task, actionKey);
  if (!declared.ok) return emitRefusal(streams, json, declared);

  const options = gateOptions(flags, cwd);
  const result = request(
    logPath,
    {
      task,
      actionKey,
      cls: declared.action.class,
      ...(declared.action.est_cost_usd === undefined
        ? {}
        : { est_cost_usd: declared.action.est_cost_usd }),
      ...(declared.action.reversible === undefined
        ? {}
        : { reversible: declared.action.reversible }),
      ...(declared.action.summary === undefined ? {} : { summary: declared.action.summary }),
      ...(material === null || !material.ok ? {} : { payload: { value: material.value } }),
    },
    actor,
    options,
  );
  if (!result.ok) return emitRefusal(streams, json, result);

  if (json) {
    emitJson(streams, {
      ok: true,
      task,
      action_key: actionKey,
      class: declared.action.class,
      autonomy: result.autonomy,
      proceed: result.proceed,
      requested: result.record !== null,
      seq: result.record === null ? null : result.record.seq,
    });
  } else if (result.record === null) {
    streams.out(
      `${actionKey}: ${result.autonomy} — no approval required, proceed to execution (no approval.* event is appended on this path)\n`,
    );
  } else {
    streams.out(`requested ${task} ${actionKey} at seq ${result.record.seq} (manual)\n`);
  }
  return EXIT_OK;
}

// ---------------------------------------------------------------------------
// propose / start (APRV-445)
// ---------------------------------------------------------------------------

type InlinePayload =
  | { ok: true; value: unknown }
  | { ok: false; tooLarge: boolean; message: string };

/**
 * `--payload-json <json>`: the payload as a flag VALUE, for a requester that has
 * no file on this machine (`approval serve` refuses every path flag from the
 * agent credential). The size is judged on the UTF-8 bytes of the text as sent,
 * before it is parsed, and it must parse to a JSON object: an object is what a
 * channel renders field by field, and a bare string or number would be a payload
 * with nowhere to say what it is.
 */
function readInlinePayload(text: string): InlinePayload {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > PROPOSE_PAYLOAD_MAX_BYTES) {
    return {
      ok: false,
      tooLarge: true,
      message: `--payload-json is ${String(bytes)} bytes, over the ${String(PROPOSE_PAYLOAD_MAX_BYTES)}-byte limit. A proposal is something a human reads on a phone; nothing was parsed, stored or appended`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (cause) {
    return {
      ok: false,
      tooLarge: false,
      message: `--payload-json is not valid JSON: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      tooLarge: false,
      message: "--payload-json must be a JSON object (for example {\"text\":\"...\"}); an array, string, number or null is refused",
    };
  }
  const flaw = payloadFlaw(value, "$");
  if (flaw !== null) return { ok: false, tooLarge: false, message: `--payload-json ${flaw}` };
  return { ok: true, value };
}

/**
 * What makes a parsed payload unbindable (APRV-445, L6), or `null`.
 *
 * A lone UTF-16 surrogate has no UTF-8 encoding, so the bytes a channel shows
 * and the bytes the hash covers could disagree; a number JSON.parse turned into
 * Infinity (`1e400`) has no RFC 8785 serialization at all. Both are refused as
 * usage errors. Integers beyond 2^53 parse to the nearest double and are hashed
 * as that double; that is documented rather than refused.
 */
function payloadFlaw(value: unknown, path: string): string | null {
  if (typeof value === "string") {
    return wellFormed(value) ? null : `has a lone UTF-16 surrogate at ${path}`;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? null : `has a number at ${path} that is not finite (JSON.parse read it as ${String(value)})`;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const flaw = payloadFlaw(value[index], `${path}[${String(index)}]`);
      if (flaw !== null) return flaw;
    }
    return null;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!wellFormed(key)) return `has a lone UTF-16 surrogate in a key under ${path}`;
      const flaw = payloadFlaw(entry, `${path}.${key}`);
      if (flaw !== null) return flaw;
    }
  }
  return null;
}

/** No lone UTF-16 surrogate (what `String.prototype.isWellFormed` answers). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

function wellFormed(text: string): boolean {
  return !LONE_SURROGATE.test(text);
}

/** `--key` and `--summary` caps and well-formedness (APRV-445, L6), or `null`. */
function proposeTextFlaw(key: string, summary: string): string | null {
  if (!wellFormed(key)) return "--key has a lone UTF-16 surrogate";
  if (!wellFormed(summary)) return "--summary has a lone UTF-16 surrogate";
  if (Buffer.byteLength(key, "utf8") > PROPOSE_KEY_MAX_BYTES) {
    return `--key is over ${String(PROPOSE_KEY_MAX_BYTES)} bytes`;
  }
  if (Buffer.byteLength(summary, "utf8") > PROPOSE_SUMMARY_MAX_BYTES) {
    return `--summary is over ${String(PROPOSE_SUMMARY_MAX_BYTES)} bytes; it is one line an approver reads, and the payload is where text goes`;
  }
  return null;
}

function inlinePayloadRefusal(
  streams: Streams,
  json: boolean,
  failure: { tooLarge: boolean; message: string },
  helpText: string,
): number {
  if (failure.tooLarge) {
    return emitRefusal(streams, json, {
      ok: false,
      code: "payload-too-large",
      message: failure.message,
    });
  }
  return usageError(streams, json, failure.message, helpText);
}

export function commandPropose(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    {
      ...COMMON_FLAGS,
      ...POLICY_FLAGS,
      "--as": "string",
      "--class": "string",
      "--key": "string",
      "--summary": "string",
      "--payload-json": "string",
      "--irreversible": "boolean",
    },
    PROPOSE_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const extra = positionals[0];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, PROPOSE_HELP);
  }
  const cls = stringFlag(flags, "--class");
  if (cls === null) return usageError(streams, json, "missing --class <class>", PROPOSE_HELP);
  const key = stringFlag(flags, "--key");
  if (key === null || key.length === 0) {
    return usageError(streams, json, "missing --key <key>", PROPOSE_HELP);
  }
  const summary = stringFlag(flags, "--summary");
  if (summary === null || summary.trim().length === 0) {
    return usageError(streams, json, "missing --summary <text>: it is the line the approver reads", PROPOSE_HELP);
  }
  const payloadText = stringFlag(flags, "--payload-json");
  if (payloadText === null) {
    return usageError(streams, json, "missing --payload-json <json>", PROPOSE_HELP);
  }

  const textFlaw = proposeTextFlaw(key, summary);
  if (textFlaw !== null) return usageError(streams, json, textFlaw, PROPOSE_HELP);

  const asFlag = stringFlag(flags, "--as");
  const actor = resolvePrincipalActor(asFlag);
  if (actor === null) return identityUsageError(streams, json, asFlag, PROPOSE_HELP);

  const payload = readInlinePayload(payloadText);
  if (!payload.ok) return inlinePayloadRefusal(streams, json, payload, PROPOSE_HELP);

  const result = propose(
    logPath,
    {
      cls,
      actionKey: key,
      summary,
      payload: payload.value,
      // SPEC.md §7's floor for this key; absent leaves the class's own autonomy.
      ...(boolFlag(flags, "--irreversible") ? { irreversible: true } : {}),
    },
    actor,
    gateOptions(flags, cwd),
  );
  if (!result.ok) return emitRefusal(streams, json, result);

  if (json) {
    emitJson(streams, {
      ok: true,
      task: result.task,
      action_key: result.actionKey,
      class: result.cls,
      payload_hash: result.payloadHash,
      decision: result.decision,
      state: result.state,
      seq: result.seq,
      idempotent: result.idempotent,
    });
  } else if (result.decision === "requested") {
    streams.out(
      `${result.idempotent ? "already proposed" : "proposed"} ${result.task} ${result.actionKey}: ${String(result.state)}${
        result.seq === null ? "" : ` at seq ${String(result.seq)}`
      }\n`,
    );
  } else {
    streams.out(
      `${result.actionKey}: ${result.decision}, no approval required; proceed, then record it with \`approval start ${result.task} --action <key> --payload-json <json>\`\n`,
    );
  }
  return EXIT_OK;
}

export function commandStart(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    {
      ...COMMON_FLAGS,
      ...POLICY_FLAGS,
      "--as": "string",
      "--action": "string",
      "--payload-json": "string",
    },
    START_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const task = positionals[0];
  if (task === undefined) return usageError(streams, json, "missing <task> argument", START_HELP);
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, START_HELP);
  }
  const actionKey = stringFlag(flags, "--action");
  if (actionKey === null) return usageError(streams, json, "missing --action <key>", START_HELP);
  const payloadText = stringFlag(flags, "--payload-json");
  if (payloadText === null) {
    return usageError(streams, json, "missing --payload-json <json>", START_HELP);
  }

  const asFlag = stringFlag(flags, "--as");
  const actor = resolvePrincipalActor(asFlag);
  if (actor === null) return identityUsageError(streams, json, asFlag, START_HELP);

  const payload = readInlinePayload(payloadText);
  if (!payload.ok) return inlinePayloadRefusal(streams, json, payload, START_HELP);

  const result = startProposed(logPath, task, actionKey, payload.value, actor, gateOptions(flags, cwd));
  if (!result.ok) return emitRefusal(streams, json, result);

  if (json) {
    emitJson(streams, {
      ok: true,
      task: result.task,
      action_key: result.actionKey,
      class: result.cls,
      authorization: result.authorization,
      seq: result.record.seq,
    });
  } else {
    streams.out(
      `started ${result.task} ${result.actionKey} at seq ${String(result.record.seq)} (${result.authorization === "grant" ? "spent the human's grant" : "authorized by the policy"})\n`,
    );
  }
  return EXIT_OK;
}

// ---------------------------------------------------------------------------
// grant / reject / revoke
// ---------------------------------------------------------------------------

const DECISION_HELP: Readonly<Record<Decision, string>> = {
  grant: GRANT_HELP,
  reject: REJECT_HELP,
  revoke: REVOKE_HELP,
};

export function commandDecide(
  decision: Decision,
  argv: string[],
  streams: Streams,
  cwd: string,
): number {
  const helpText = DECISION_HELP[decision];
  const outcome = front(
    argv,
    {
      ...COMMON_FLAGS,
      ...POLICY_FLAGS,
      "--as": "string",
      "--note": "string",
      "--reaction": "string",
      ...(decision === "grant" ? { "--key-file": "string" as const, "--vault": "string" as const } : {}),
    },
    helpText,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const actionKey = positionals[0];
  if (actionKey === undefined) {
    return usageError(streams, json, "missing <action-key> argument", helpText);
  }
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, helpText);
  }

  const asFlag = stringFlag(flags, "--as");
  const actor = resolveHumanActor(asFlag === null ? {} : { actor: asFlag });
  if (actor === null) {
    if (asFlag !== null) {
      return usageError(
        streams,
        json,
        `--as expects a human identity matching human:<id>, got ${JSON.stringify(asFlag)}${reservedKindNote(asFlag)}; ${decision} is human-only and an agent: or system: actor cannot perform it`,
        helpText,
      );
    }
    return usageError(
      streams,
      json,
      `no human identity: set ${HUMAN_ACTOR_ENV}=human:<id> or pass --as human:<id>`,
      helpText,
    );
  }

  const note = stringFlag(flags, "--note");

  // APRV-239. `--reaction` is a GRANT flag. A rejection or a revocation already
  // has one field for the human's reason and that field is `--note`; a grade
  // beside a refusal would be a second answer to a question that has one, and
  // SPEC.md §5.2 says those two decisions carry no reaction at all. Refused at
  // exit 2 rather than ignored, so a caller that meant something by it finds out.
  const reactionFlag = stringFlag(flags, "--reaction");
  if (reactionFlag !== null && decision !== "grant") {
    return usageError(
      streams,
      json,
      `--reaction is a grant flag; ${decision} carries no reaction. Its reason IS its note, so put what you want to say in --note "<text>"`,
      helpText,
    );
  }
  if (reactionFlag !== null && !isReaction(reactionFlag)) {
    return usageError(
      streams,
      json,
      `--reaction expects one of ${REACTIONS.join(" | ")}, got ${JSON.stringify(reactionFlag)}`,
      helpText,
    );
  }

  const resolvedGateOptions = gateOptions(flags, cwd);
  const decideOptions = {
    ...resolvedGateOptions,
    ...(note === null ? {} : { note }),
    ...(reactionFlag === null ? {} : { reaction: reactionFlag }),
    ...(decision === "grant"
      ? {
          resolveHandleClaimKey: terminalHandleClaimKeyResolver(
            {
              logPath,
              policy: resolvedGateOptions.policy ?? { dir: cwd },
              keyFile: stringFlag(flags, "--key-file"),
              vault: stringFlag(flags, "--vault"),
            },
            cwd,
            process.stdin.isTTY === true,
          ),
        }
      : {}),
  };
  const result = decide(logPath, actionKey, decision, actor, decideOptions);
  if (!result.ok) {
    // APRV-235, and the same append the channels make through
    // `recordChannelDecision`: a person ran this verb, the gate would not take
    // their answer, and the log used to say nothing about it at all. `decide`
    // appends nothing on a refusal by design; the surface that collected the
    // gesture is what knows a HUMAN produced it. On `policy-drift` this also
    // withdraws the request the gate has just declared void, so it stops being
    // offered on every other surface. Best effort: the refusal below is printed
    // and the exit code is unchanged whatever this write does.
    recordRefusedDecision(
      logPath,
      { actionKey, decision, actor, channel: "cli" },
      {
        code: result.code,
        message: result.message,
        ...(result.drift === undefined ? {} : { drift: result.drift }),
      },
      decideOptions,
    );
    return emitRefusal(streams, json, result);
  }

  // APRV-17: a grant mints the single-use token and this is the ONLY place it is
  // ever printed. The log holds sha256(token) alone, so once this output is gone
  // the value is unrecoverable — hence the warning beside it.
  if (json) {
    emitJson(streams, {
      ok: true,
      decision,
      state: result.state,
      action_key: actionKey,
      seq: result.record.seq,
      ...(result.token === undefined ? {} : { token: result.token }),
    });
  } else {
    streams.out(`${result.state} ${actionKey} at seq ${result.record.seq} by ${actor}\n`);
    if (result.token !== undefined) {
      // APRV-102: the rule-boxed panel of APRV-91's brief. The prose that used
      // to follow the token said what the notice says in one line; what it also
      // did was put the one unrecoverable value in this CLI on a line with a
      // label in front of it, where a triple-click takes the label too.
      streams.out(`${tokenPanel(style({ json }), actionKey, result.token)}\n`);
    }
  }
  return EXIT_OK;
}

// ---------------------------------------------------------------------------
// withdraw
// ---------------------------------------------------------------------------

/**
 * `approval withdraw <task> --action <key>` — the requester takes its own
 * pending request back (APRV-106).
 *
 * Agent-facing, unlike every other terminal verb here: the whole point is that
 * the party who asked can stop asking, and the party who asks is usually an
 * agent. Identity resolves through {@link resolvePrincipalActor}, and the gate
 * then checks it against the actor on the `approval.requested` record — so
 * passing `--as` does not let a caller withdraw someone else's request, it only
 * lets the caller say who it is.
 *
 * The task id is positional and the action key is a flag, matching
 * `approval request` exactly: the two verbs are the open and the close of one
 * gesture, and an agent that can spell one can spell the other.
 */
export function commandWithdraw(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    {
      ...COMMON_FLAGS,
      ...POLICY_FLAGS,
      "--as": "string",
      "--action": "string",
      "--reason": "string",
      "--note": "string",
    },
    WITHDRAW_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const task = positionals[0];
  if (task === undefined) {
    return usageError(streams, json, "missing <task> argument", WITHDRAW_HELP);
  }
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, WITHDRAW_HELP);
  }
  const actionKey = stringFlag(flags, "--action");
  if (actionKey === null) {
    return usageError(streams, json, "missing --action <key>", WITHDRAW_HELP);
  }

  const asFlag = stringFlag(flags, "--as");
  const actor = resolvePrincipalActor(asFlag);
  if (actor === null) return identityUsageError(streams, json, asFlag, WITHDRAW_HELP);

  // Closed vocabulary, refused at exit 2 rather than defaulted. An unrecognized
  // reason silently becoming `cancelled` would put a word in the requester's
  // mouth in an append-only log.
  const reasonFlag = stringFlag(flags, "--reason");
  if (reasonFlag !== null && !isWithdrawReason(reasonFlag)) {
    return usageError(
      streams,
      json,
      `--reason expects one of ${WITHDRAW_REASONS.join(" | ")}, got ${JSON.stringify(reasonFlag)}`,
      WITHDRAW_HELP,
    );
  }
  const note = stringFlag(flags, "--note");

  const result = withdraw(logPath, actionKey, actor, {
    ...gateOptions(flags, cwd),
    ...(reasonFlag === null ? {} : { reason: reasonFlag }),
    ...(note === null ? {} : { note }),
  });
  if (!result.ok) return emitRefusal(streams, json, result);

  const reason = reasonFlag ?? "cancelled";
  if (json) {
    emitJson(streams, {
      ok: true,
      task,
      action_key: actionKey,
      state: result.state,
      reason,
      seq: result.record.seq,
    });
  } else {
    streams.out(
      `withdrawn ${actionKey} at seq ${result.record.seq} by ${actor} (${reason})\n`,
    );
  }
  return EXIT_OK;
}

// ---------------------------------------------------------------------------
// expire
// ---------------------------------------------------------------------------

export function commandExpire(argv: string[], streams: Streams, cwd: string): number {
  const outcome = front(
    argv,
    { ...COMMON_FLAGS, ...POLICY_FLAGS },
    EXPIRE_HELP,
    streams,
    cwd,
  );
  if (outcome.kind === "handled") return outcome.code;
  const { flags, positionals, json, logPath } = outcome;

  const actionKey = positionals[0];
  if (actionKey === undefined) {
    return usageError(streams, json, "missing <action-key> argument", EXPIRE_HELP);
  }
  const extra = positionals[1];
  if (extra !== undefined) {
    return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`, EXPIRE_HELP);
  }

  const result = expire(logPath, actionKey, gateOptions(flags, cwd));
  if (!result.ok) return emitRefusal(streams, json, result);

  if (json) {
    emitJson(streams, {
      ok: true,
      action_key: actionKey,
      actor: result.record.actor,
      seq: result.record.seq,
    });
  } else {
    streams.out(`expired ${actionKey} at seq ${result.record.seq} by ${result.record.actor}\n`);
  }
  return EXIT_OK;
}
