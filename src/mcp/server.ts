/**
 * The MCP wrapper of SPEC.md §10.5 — the same verbs as tools, over the CLI's
 * own code paths (APRV-87).
 *
 * §10.5 asks for "a thin MCP server exposing the same verbs as tools … for
 * clients where MCP is more ergonomic than shelling out", and says plainly that
 * "it shares the CLI's code paths". Both halves of that sentence are load-
 * bearing here, and the second one is the whole design: **there is no second
 * implementation of any verb in this file.** A tool call builds an argv, hands
 * it to the function `src/cli/main.ts` dispatches to, captures the `--json`
 * object the CLI would have printed, and returns it. A refusal is the refusal
 * the CLI prints, with the same machine-readable `error.code`.
 *
 * ## The scoping decision: agent-facing only
 *
 * SPEC.md §11 names the agent the **untrusted policy** and the human the
 * **trusted, expensive overseer**. An MCP client is an agent's harness. Offering
 * `grant` to it hands the untrusted policy the overseer's pen, and no amount of
 * care inside the tool implementation would undo that. So the tool list is
 * exactly {@link VERB_REGISTRY} filtered by `human_only === false`, minus the
 * transport exclusions in {@link EXCLUDED_VERBS}, and the registry's `human_only`
 * marker — not a list kept here — is what decides. `verb-registry.ts` says it in
 * its own header: the marker "exists so a wrapper does not offer an agent a door
 * the runtime will only slam".
 *
 * The runtime would slam it anyway (the CLI layer refuses, core refuses again,
 * and the event schema refuses a third time). Publishing the door would still be
 * wrong: a tool list is a statement about what this surface is for.
 *
 * ## Identity is the server's, and a tool call cannot change it
 *
 * The server runs AS one agent identity, fixed when the operator starts it
 * (`--as agent:<id>`, or `APPROVAL_AGENT`). `human:` and `system:` are refused at
 * startup. Every tool whose verb accepts `--as` gets the server's identity
 * appended LAST, after anything the caller supplied, and `--as` is removed from
 * every published input schema so that a client sending it is refused by the
 * schema rather than quietly ignored. Two mechanisms for one rule, because the
 * rule is the reason this server is safe to run at all.
 *
 * ## Guest mode narrows, and never widens (APRV-175)
 *
 * A server built with `guest: true` publishes {@link GUEST_VERBS} INTERSECTED
 * with the list above, refuses anything else at call time with
 * `mcp-guest-restricted` even when a client crafted the name itself, clamps
 * `wait` to {@link GUEST_WAIT_TIMEOUT_MS}, and says all of that in
 * {@link GUEST_INSTRUCTIONS}. Two properties are worth stating plainly: the
 * intersection means guest mode can only ever take tools away, so no name the
 * full server withholds becomes reachable by turning it on; and the refusal
 * lives at CALL time, so `tools/list` describes the boundary rather than being
 * it. The human-only arm is unchanged and is checked first, because "no session
 * on any transport may do this" outranks "this session may not".
 *
 * ## What this server does NOT do
 *
 * - It reads no `.approval/env` (SPEC.md §11.1 invariant 7). The environment a
 *   gate operation runs under is the one the operator launched this process
 *   with, exactly as for any other `approval` invocation.
 * - It maps nothing onto the MCP tasks/elicitation extension. §10.5 says the
 *   tasks extension MAY be mapped onto `awaiting` "when client support
 *   stabilizes"; that is post-v1, and until then `wait` blocks and answers.
 * - It appends nothing of its own. `tools/list` touches no file.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

import { commandAdapter } from "../cli/adapter.js";
import { commandChannel } from "../cli/channel.js";
import { commandPayload } from "../cli/payload.js";
import { commandDoctor } from "../cli/doctor.js";
import { commandRun } from "../cli/execute.js";
import { main, type Streams } from "../cli/main.js";
import {
  VERB_REGISTRY,
  verbLabel,
  type JsonSchema,
  type VerbSpec,
} from "../cli/verb-registry.js";
import { parseDuration } from "../core/policy-load.js";
import { checkVerbArguments } from "../serve/arguments.js";
import { SPEC_VERSION } from "../core/version.js";

// ---------------------------------------------------------------------------
// The tool list
// ---------------------------------------------------------------------------

/**
 * Agent-facing verbs that are still not tools, each for a reason that is about
 * the TRANSPORT or the verb's role rather than about authority. Anything
 * excluded for authority reasons is `human_only` in the registry instead, which
 * is where that judgment belongs.
 */
export const EXCLUDED_VERBS: ReadonlyMap<string, string> = new Map([
  [
    "consume",
    "internal plumbing: its own purpose says so. `run` wraps it and is published instead, so a client that reached for `consume` would be spending a token outside the verb that records the outcome.",
  ],
  [
    "payload run",
    "it digests the script an argv names, and the argv arrives in `trailing`, which no transport guard confines: a remote caller could ask for the SHA-256 of any file this process can read (`-- bash /etc/shadow`) and get existence and a fingerprint back for a path it never had access to. `payload hash` is published because its one host path is a positional the store confinement reaches; this verb's path is a command word, and confining command words is confining the command. A client that needs the binding for a command it is about to ask permission for can compute it where that command will run, which is the only place the value is true anyway (APRV-401).",
  ],
  [
    "sandbox",
    "it is a local wrapper that spawns whatever argv the caller names on this host, with no token and no record, and its child inherits this process's stdio, which on a stdio server is the JSON-RPC stream. Executing something is what `run` is for, and `run` is published: it spends a token a human granted and records the outcome. A harness that wants the sandbox gets it around its own shell commands from the hook, never as a tool.",
  ],
  [
    "log sync",
    "it is the operator's maintenance verb: it drives git against a remote the caller names, outside any sandbox and in this process's environment, and moves the log file itself. The daemon or the operator's own CLI runs it; an MCP client reads the log with `log verify` and `log tail` instead.",
  ],
  [
    "log advance",
    "it is the operator's maintenance verb: it drives git against a remote the caller names, outside any sandbox and in this process's environment, and commits records to a branch other people read. The daemon or the operator's own CLI runs it; an MCP client reads the log with `log verify` and `log tail` instead.",
  ],
  [
    "log follow",
    "it is an unbounded foreground stream. MCP tool calls share a finite request queue and return one finite result, so publishing this verb would occupy that queue indefinitely; MCP clients can poll log verify or use the CLI stream as a separate process.",
  ],
  [
    "hook claude-code",
    "it reads one PreToolUse event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
  [
    "hook cursor",
    "it reads one Cursor preToolUse event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
  [
    "hook codex",
    "it reads one Codex PreToolUse or PostToolUse event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
  [
    "hook grok",
    "it reads one Grok Build PreToolUse event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
  [
    "hook muse",
    "it reads one Muse Code PreToolUse or PostToolUse event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
  [
    "hook hermes",
    "it reads one Hermes Agent pre_tool_call or post_tool_call event from STDIN and its registry input schema has nowhere to put that event. On a stdio server, stdin is the JSON-RPC stream: a tool that read it would eat the protocol. It is also the wrong shape for MCP — a harness that can call tools calls `request` and `wait` directly.",
  ],
]);

/**
 * The verbs a GUEST session may call (APRV-175), as registry labels.
 *
 * A POSITIVE allowlist, and the direction is the whole point. Guest mode exists
 * so strangers can drive a gate over the network without executing anything on
 * the host, and the two verbs that make that dangerous are not the only ones:
 * `run` spawns argv on the server machine, an `adapter <name>` spends vault
 * credentials, `token` hands out spend material, `journal write` writes a local
 * file the operator reads. A deny list would have to name each of those and
 * every one that lands next; this list names what a guest MAY do, so a verb
 * added tomorrow is absent until someone decides otherwise. Fail closed, per
 * SPEC.md §11.
 *
 * The list is the demo's shape: read the guide (`instructions`), declare and
 * ask (`register`, `request`), watch (`wait`, `status`, `queue`), and inspect
 * (`log verify`, `policy check`, `policy test`). Nothing here executes a side
 * effect, and nothing here is a human's authority — those are `human_only` in
 * the registry and were never published on any transport.
 *
 * This narrows and never widens: {@link publishedVerbs} intersects it with the
 * ordinary filter, so a name the full server does not publish cannot become a
 * tool by turning guest mode on.
 */
export const GUEST_VERBS: ReadonlySet<string> = new Set([
  "instructions",
  "register",
  "request",
  "wait",
  "status",
  "queue",
  "log verify",
  "policy check",
  "policy test",
]);

/** Guest `wait` never blocks the shared queue for longer than this. */
export const GUEST_WAIT_TIMEOUT_MS = 5_000;

/** `<name>_<subcommand words>` — `log_verify`, `channel_telegram_health`. */
export function toolName(spec: VerbSpec): string {
  const words = spec.subcommand === undefined ? [] : spec.subcommand.split(" ");
  return [spec.name, ...words].join("_");
}

/**
 * The verbs this server publishes, in registry order.
 *
 * Under `guest`, the ordinary filter is INTERSECTED with {@link GUEST_VERBS}:
 * guest mode subtracts and can never add.
 */
export function publishedVerbs(guest = false): VerbSpec[] {
  return VERB_REGISTRY.filter(
    (spec) =>
      !spec.human_only &&
      !EXCLUDED_VERBS.has(verbLabel(spec)) &&
      (!guest || GUEST_VERBS.has(verbLabel(spec))),
  );
}

/**
 * The input schema for one tool: the registry's input schema, with the single
 * documented deletion of `--as`.
 *
 * Nothing else is translated, reshaped or regenerated. The registry's schemas
 * are already `{type:"object", properties:{positionals, flags, trailing?}}` with
 * `additionalProperties:false` throughout, which is exactly what MCP wants a
 * tool `inputSchema` to be, so the SDK's low-level {@link Server} is used rather
 * than `McpServer`: `McpServer.registerTool` takes Zod, and translating JSON
 * Schema into Zod so the SDK can translate it back would put a lossy round trip
 * between the one source and the published contract.
 *
 * `additionalProperties:false` is also what refuses `{"as":"human:carter"}`:
 * there is no such property, at any level, on any published tool.
 */
export function toolInputSchema(spec: VerbSpec): JsonSchema {
  const schema = structuredClone(spec.input) as {
    properties?: { flags?: { properties?: Record<string, unknown> } };
  };
  const flagProperties = schema.properties?.flags?.properties;
  if (flagProperties !== undefined) delete flagProperties["--as"];
  return schema as JsonSchema;
}

/** The `tools/list` answer, derived entirely from the registry. */
export function toolDefinitions(guest = false): Tool[] {
  return publishedVerbs(guest).map((spec) => ({
    name: toolName(spec),
    title: `approval ${verbLabel(spec)}`,
    description: spec.purpose,
    inputSchema: toolInputSchema(spec) as Tool["inputSchema"],
  }));
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/** The environment variable an operator may use instead of `--as`. */
export const AGENT_ACTOR_ENV = "APPROVAL_AGENT";

/** `agent:<id>` and nothing else. */
const AGENT_ACTOR = /^agent:.+/u;

export type IdentityCheck =
  | { ok: true; actor: string }
  | { ok: false; message: string };

/**
 * Resolve and validate the identity this server acts as.
 *
 * A `human:` value is refused rather than accepted-and-downgraded: an operator
 * who typed one meant something, and the something they meant is not available
 * here. `system:` is refused for the same reason `expire` takes no identity —
 * the runtime's own actor is not a thing a caller supplies.
 */
export function resolveAgentActor(
  flag: string | null,
  env: NodeJS.ProcessEnv = process.env,
): IdentityCheck {
  const raw = flag ?? env[AGENT_ACTOR_ENV] ?? null;
  if (raw === null || raw.trim().length === 0) {
    return {
      ok: false,
      message: `no agent identity: pass --as agent:<id> or set ${AGENT_ACTOR_ENV}=agent:<id>. The MCP server runs as ONE agent and every tool call is recorded under that identity`,
    };
  }
  if (!AGENT_ACTOR.test(raw)) {
    return {
      ok: false,
      // APRV-102: no SPEC citation on an error line. The reason this server is
      // agent-facing by construction is in `MCP_HELP` and in this file's header,
      // which are the two places APRV-91 put rationale.
      message: `--as expects agent:<id>, got ${JSON.stringify(raw)}. This server is agent-facing by construction, so it refuses to act as a human or as the system`,
    };
  }
  return { ok: true, actor: raw };
}

// ---------------------------------------------------------------------------
// Tool arguments -> argv
// ---------------------------------------------------------------------------

/** Pinned paths the operator chose when launching the server. */
export interface ServerPaths {
  /** Working directory every relative path resolves against. */
  cwd: string;
  /** `--log`, when the operator pinned one. */
  log?: string;
  /** `--policy`, when the operator pinned one. */
  policy?: string;
  /**
   * `--dir`, when the operator pinned one (APRV-421).
   *
   * Unset by `approval mcp serve`, whose working directory IS the operator's
   * and needs no restating on a pipe they handed the process. `approval serve`
   * sets it on every call: over HTTP the caller is on another machine, so the
   * store a verb resolves against has to come from the launch configuration
   * rather than from whatever directory this process happens to sit in.
   */
  dir?: string;
}

export interface ServerOptions extends ServerPaths {
  /** `agent:<id>`; already validated by {@link resolveAgentActor}. */
  actor: string;
  /**
   * The invoke queue this server runs its tool calls through (APRV-174).
   *
   * Omitted on stdio, where one process serves one client and
   * {@link createApprovalMcpServer} builds its own. The HTTP transport passes
   * ONE queue shared by every session, because the reason the queue exists
   * (`wait` blocks the event loop with `Atomics.wait`, `run` uses `spawnSync`)
   * is a property of the process, not of the connection.
   */
  serialize?: <T>(work: () => Promise<T>) => Promise<T>;
  /**
   * Guest mode (APRV-175): the tool list narrows to {@link GUEST_VERBS}, a call
   * to anything else is refused `mcp-guest-restricted` at CALL time, and `wait`
   * is clamped to {@link GUEST_WAIT_TIMEOUT_MS}.
   */
  guest?: boolean;
  /**
   * Hold every call's arguments to the store this server was started for, as
   * `approval serve` does (`serve/arguments.ts`): no positional shaped like a
   * flag, none of the pinned flags from a caller, and every path flag or file
   * positional confined to the store by real path. Set by the HTTP transport,
   * where the caller is not the party who started the process.
   */
  confineArguments?: boolean;
}

/** The flag names one verb accepts, from its registry input schema. */
function flagNamesOf(spec: VerbSpec): Set<string> {
  return new Set(flagTypesOf(spec).keys());
}

/** Each flag's declared JSON type (`boolean` or `string`), from the registry. */
function flagTypesOf(spec: VerbSpec): Map<string, unknown> {
  const input = spec.input as {
    properties?: { flags?: { properties?: Record<string, { type?: unknown }> } };
  };
  return new Map(
    Object.entries(input.properties?.flags?.properties ?? {}).map(([flag, schema]) => [flag, schema?.type]),
  );
}

function acceptsTrailing(spec: VerbSpec): boolean {
  const input = spec.input as { properties?: Record<string, unknown> };
  return (input.properties ?? {})["trailing"] !== undefined;
}

/**
 * The `--timeout` a guest's `wait` actually runs with (APRV-175).
 *
 * A clamp rather than an override: a caller asking for less than the ceiling
 * gets what they asked for, and anything larger, unparseable or absent becomes
 * {@link GUEST_WAIT_TIMEOUT_MS}. It is appended LAST, the same mechanism that
 * pins `--as`, so the caller's own value loses without being rejected.
 *
 * The ceiling is not politeness. `wait` blocks the event loop (`Atomics.wait`)
 * and every HTTP session shares one invoke queue, so an unbounded `wait` is one
 * stranger stalling every other session and the listener with them.
 */
export function guestWaitTimeout(rawFlags: unknown): string {
  const flags = (rawFlags ?? {}) as Record<string, unknown>;
  const asked = typeof flags["--timeout"] === "string" ? parseDuration(flags["--timeout"]) : null;
  const ms = asked === null ? GUEST_WAIT_TIMEOUT_MS : Math.min(asked, GUEST_WAIT_TIMEOUT_MS);
  return `${ms}ms`;
}

export type ArgvBuild =
  | { ok: true; argv: string[] }
  | { ok: false; code: string; message: string };

function refuse(code: string, message: string): ArgvBuild {
  return { ok: false, code, message };
}

/**
 * Map one tool call's arguments onto the argv the CLI would have been given.
 *
 * Validation here is deliberate rather than delegated: the low-level MCP
 * {@link Server} does not validate `arguments` against a tool's `inputSchema`,
 * and "the schema said additionalProperties:false" has to be enforced by
 * something. So an unknown top-level key, an unknown flag, or a non-string
 * argument is refused, which is what makes `{"as":"human:carter"}` a refusal
 * instead of a silently dropped field.
 */
export function buildArgv(
  spec: VerbSpec,
  rawArgs: unknown,
  options: ServerOptions,
): ArgvBuild {
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  if (typeof args !== "object" || Array.isArray(args)) {
    return refuse("mcp-invalid-arguments", "arguments must be a JSON object");
  }

  const allowedKeys = new Set(["positionals", "flags"]);
  if (acceptsTrailing(spec)) allowedKeys.add("trailing");
  for (const key of Object.keys(args)) {
    if (allowedKeys.has(key)) continue;
    return refuse(
      "mcp-unknown-property",
      `unknown property ${JSON.stringify(key)}; \`${verbLabel(spec)}\` accepts ${[...allowedKeys]
        .map((name) => JSON.stringify(name))
        .join(", ")} and nothing else. Identity in particular is NOT an argument: this server acts as ${options.actor}, fixed when it was started, and no tool call can change it`,
    );
  }

  const positionals: string[] = [];
  const rawPositionals = args["positionals"];
  if (rawPositionals !== undefined) {
    if (!Array.isArray(rawPositionals)) {
      return refuse("mcp-invalid-arguments", "positionals must be an array of strings");
    }
    for (const value of rawPositionals) {
      if (typeof value !== "string") {
        return refuse("mcp-invalid-arguments", "every positional must be a string");
      }
      positionals.push(value);
    }
  }

  const flagArgv: string[] = [];
  const accepted = flagNamesOf(spec);
  const declared = flagTypesOf(spec);
  const rawFlags = args["flags"];
  if (rawFlags !== undefined) {
    if (typeof rawFlags !== "object" || rawFlags === null || Array.isArray(rawFlags)) {
      return refuse("mcp-invalid-arguments", "flags must be an object");
    }
    for (const [flag, value] of Object.entries(rawFlags as Record<string, unknown>)) {
      if (flag === "--as") {
        return refuse(
          "mcp-identity-fixed",
          `--as is not accepted from a tool call. This server acts as ${options.actor}, chosen by the operator who started it; an identity a caller could name would be an identity the caller could escalate (SPEC.md §11)`,
        );
      }
      if (!accepted.has(flag)) {
        return refuse(
          "mcp-unknown-flag",
          `unknown flag ${JSON.stringify(flag)} for \`${verbLabel(spec)}\``,
        );
      }
      // Each flag takes the type the registry declares for it, and nothing
      // else: a value given to a switch would land in the argv as a word of
      // its own, and a switch given to a flag that takes a value would make
      // the next word its value.
      const type = declared.get(flag);
      if (typeof value !== type) {
        return refuse(
          "mcp-invalid-arguments",
          `flag ${JSON.stringify(flag)} expects a ${type === "boolean" ? "boolean" : "string"}`,
        );
      }
      if (typeof value === "boolean") {
        if (value) flagArgv.push(flag);
        continue;
      }
      if (typeof value !== "string") {
        return refuse(
          "mcp-invalid-arguments",
          `flag ${JSON.stringify(flag)} expects a string or a boolean`,
        );
      }
      flagArgv.push(flag, value);
    }
  }

  const trailing: string[] = [];
  const rawTrailing = args["trailing"];
  if (rawTrailing !== undefined) {
    if (!acceptsTrailing(spec)) {
      return refuse("mcp-unknown-property", `\`${verbLabel(spec)}\` takes no trailing argv`);
    }
    if (!Array.isArray(rawTrailing) || rawTrailing.length === 0) {
      return refuse("mcp-invalid-arguments", "trailing must be a non-empty array of strings");
    }
    for (const value of rawTrailing) {
      if (typeof value !== "string") {
        return refuse("mcp-invalid-arguments", "every trailing argument must be a string");
      }
      trailing.push(value);
    }
  }

  // `-` means "read it from stdin" everywhere in this CLI, and on a stdio
  // server stdin is the JSON-RPC stream. Reading it would deadlock the
  // connection and steal the client's next request, so it is refused with a
  // code that says what to do instead.
  for (const value of [...positionals, ...flagArgv]) {
    if (value !== "-") continue;
    return refuse(
      "mcp-stdin-unavailable",
      "`-` (read from stdin) is not available over MCP: stdin is the JSON-RPC transport. Write the bytes to a file and pass its path",
    );
  }

  // Injected LAST so the operator's pins and the server's identity win over
  // anything the caller supplied: `parseFlags` keeps the last occurrence.
  const injected: string[] = [];
  if (options.guest === true && verbLabel(spec) === "wait") {
    injected.push("--timeout", guestWaitTimeout(rawFlags));
  }
  if (options.dir !== undefined && accepted.has("--dir")) injected.push("--dir", options.dir);
  if (options.log !== undefined && accepted.has("--log")) injected.push("--log", options.log);
  if (options.policy !== undefined && accepted.has("--policy")) {
    injected.push("--policy", options.policy);
  }
  if (accepted.has("--as")) injected.push("--as", options.actor);
  if (accepted.has("--json")) injected.push("--json");

  return {
    ok: true,
    argv: [
      ...positionals,
      ...flagArgv,
      ...injected,
      ...(trailing.length === 0 ? [] : ["--", ...trailing]),
    ],
  };
}

// ---------------------------------------------------------------------------
// Invocation: the same function main.ts dispatches to
// ---------------------------------------------------------------------------

/**
 * What one verb invocation produced.
 *
 * Exported alongside {@link invokeVerb} since APRV-421, because a SECOND
 * transport dispatches through it: `approval serve` answers the same
 * agent-facing verb surface over HTTP, and the one thing it must not do is
 * build its own route from a call to a command function. Two routes would be
 * two answers to "what does this verb do here" on the day one of the arms
 * below changes.
 */
export interface Invocation {
  code: number;
  stdout: string;
  stderr: string;
  child?: { stdout: string; stderr: string };
}

function collector(): { streams: Streams; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (text) => out.push(text), err: (text) => err.push(text) },
    out,
    err,
  };
}

/**
 * Run one verb.
 *
 * The default arm is `main()` itself — the CLI's real dispatch, so a verb whose
 * argv handling changes changes here too, with nothing to keep in step. The
 * three exceptions each have a reason that is about this transport:
 *
 * - `run` spawns a child, and `stdio: "inherit"` would hand that child the
 *   JSON-RPC pipe. It is called through the `childIo` seam `execute.ts` exposes
 *   for exactly this, which pipes the child's output back as tool content.
 * - `doctor` and every `adapter <name>` are asynchronous, and `main()` drops their
 *   promise into `process.exitCode` rather than returning it. Awaiting the
 *   command function is the only way to get the code.
 *
 * `channel telegram health` goes through `commandChannel` for the same reason:
 * its dispatch arm in `main()` is the promise-unwrapping one.
 */
export async function invokeVerb(
  spec: VerbSpec,
  argv: string[],
  options: ServerOptions,
): Promise<Invocation> {
  const sink = collector();
  const { streams } = sink;
  const cwd = options.cwd;
  const label = verbLabel(spec);

  let code: number;
  let child: { stdout: string; stderr: string } | undefined;

  if (label === "run") {
    let captured: { stdout: string; stderr: string } | undefined;
    code = commandRun(argv, streams, cwd, {
      stdio: ["ignore", "pipe", "pipe"],
      onOutput: (output) => {
        captured = output;
      },
    });
    child = captured;
  } else if (label === "doctor") {
    code = await commandDoctor(argv, streams, cwd);
  } else if (spec.name === "adapter") {
    // Every `adapter <name>`, not the one that shipped first (APRV-221): the
    // reason this arm exists is the promise `main()` drops, and that is true of
    // the verb rather than of any adapter behind it.
    const words = spec.subcommand === undefined ? [] : spec.subcommand.split(" ");
    code = await commandAdapter([...words, ...argv], streams, cwd);
  } else if (spec.name === "channel") {
    const words = spec.subcommand === undefined ? [] : spec.subcommand.split(" ");
    code = await commandChannel([...words, ...argv], streams, cwd);
  } else if (spec.name === "payload") {
    // `payload agentmail-draft` reads a draft over HTTPS (APRV-223), so this
    // verb family joined the promise-unwrapping arm of `main()`. `payload hash`
    // still answers synchronously, and `await` on a number is a number.
    const words = spec.subcommand === undefined ? [] : spec.subcommand.split(" ");
    code = await commandPayload([...words, ...argv], streams, cwd);
  } else {
    const words = spec.subcommand === undefined ? [] : spec.subcommand.split(" ");
    // `main()` is asynchronous since APRV-209 (every verb is loaded on demand),
    // so the default arm awaits it. `main()` now awaits the asynchronous verbs
    // too, so the arms above no longer HAVE to exist for the promise's sake;
    // they are kept because calling the command function is the more direct
    // route and `run`'s `childIo` seam needs it regardless.
    code = await main([spec.name, ...words, ...argv], { streams, cwd });
  }

  return {
    code,
    stdout: sink.out.join(""),
    stderr: sink.err.join(""),
    ...(child === undefined ? {} : { child }),
  };
}

// ---------------------------------------------------------------------------
// Invocation -> CallToolResult
// ---------------------------------------------------------------------------

/**
 * The last line of `text` that parses as a JSON object, or null.
 *
 * Private again, and the round trip is worth a sentence. APRV-421 exported it
 * so `approval serve` could answer a verb call with the same object; that
 * server's review replaced the shape with the verb's raw streams and its exit
 * code, because picking an object out of a stream is a judgment a transport
 * should not be making on a caller's behalf. Only `toolResult` needs it now,
 * where the MCP contract genuinely asks for `structuredContent`.
 */
function lastJsonObject(text: string): Record<string, unknown> | null {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? "").trim();
    if (line.length === 0 || !line.startsWith("{")) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // Not JSON; keep walking backwards.
    }
  }
  return null;
}

/** The `_meta` key prefix this server stamps its out-of-band facts under. */
export const META_PREFIX = "approval.md/";

/**
 * Shape one invocation into a tool result.
 *
 * A gate refusal is a RESULT, never a thrown JSON-RPC error: the command was
 * well-formed and the runtime's answer was no, which is a fact the caller must
 * be able to read as data. It comes back as `isError: true` carrying the same
 * `{"error":{"code","message"}}` object the CLI prints, so a client branches on
 * `error.code` exactly as it would on the CLI's stderr.
 *
 * A non-zero exit that carries a SUCCESS-shaped object is not an error: `wait`
 * exits 1 on a rejection and 6 on a timeout, `status` exits 1 when something
 * needs attention, `log verify` exits 3 on a torn tail. Those are answers. The
 * exit code always travels in `_meta` so nothing is lost either way.
 */
export function toolResult(result: Invocation): CallToolResult {
  // stdout first, then stderr: `run` prints its summary on stderr because
  // stdout belongs to the child, and every refusal goes to stderr too.
  const payload = lastJsonObject(result.stdout) ?? lastJsonObject(result.stderr);
  const isError = payload === null ? result.code !== 0 : payload["error"] !== undefined;

  const content: CallToolResult["content"] = [
    {
      type: "text",
      text:
        payload === null
          ? `${result.stdout}${result.stderr}`.trim() ||
            `the command produced no output and exited ${result.code}`
          : JSON.stringify(payload),
    },
  ];

  if (result.child !== undefined) {
    if (result.child.stdout.length > 0) {
      content.push({ type: "text", text: `child stdout:\n${result.child.stdout}` });
    }
    if (result.child.stderr.length > 0) {
      content.push({ type: "text", text: `child stderr:\n${result.child.stderr}` });
    }
  }

  return {
    content,
    ...(payload === null ? {} : { structuredContent: payload }),
    ...(isError ? { isError: true } : {}),
    _meta: {
      [`${META_PREFIX}exit_code`]: result.code,
      ...(result.child === undefined ? {} : { [`${META_PREFIX}child`]: result.child }),
    },
  };
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

/**
 * Serialize everything.
 *
 * Two reasons, and only the first is about this process. In-process, several
 * verbs are synchronous and blocking (`wait` sleeps with `Atomics.wait`, `run`
 * uses `spawnSync`), so overlapping them buys nothing and interleaves their
 * captured output. Across processes, an append still goes through
 * `core/log.ts`'s lockfile and compare-and-append, so a CLI running beside this
 * server is safe whatever this queue does — the queue is politeness, the
 * lockfile is the guarantee.
 *
 * APRV-174: over HTTP one process serves many sessions, and the first reason
 * above is about the process. `ServerOptions.serialize` therefore lets the HTTP
 * listener hand every session the SAME queue; stdio passes nothing and gets a
 * fresh one, exactly as before.
 */
export function serializer(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

/**
 * What a GUEST session is told at connect time (APRV-175).
 *
 * Distinct from the full text because the situation is distinct, and the two
 * facts a guest most needs are the two a full client never needs: `wait` comes
 * back fast, and a granted request executes NOWHERE. Saying the second one
 * plainly matters more than it looks. A stranger who saw their action granted
 * and assumed an email went out has learned the wrong thing about this system;
 * what they are driving is the approval flow itself.
 */
export const GUEST_INSTRUCTIONS =
  "approval.md gates agent actions that touch the world, and you are connected to it as a GUEST. The tools here are a narrow slice of the agent surface: read the guide (`instructions`), declare an action in a task envelope and register it (`register`), ask for it (`request`), then watch (`wait`, `status`, `queue`) and inspect (`log_verify`, `policy_check`, `policy_test`). Calling anything else is refused `mcp-guest-restricted` whether or not it is listed, because everything else executes on, or spends the credentials of, the machine hosting this gate. Two things to expect. `wait` returns FAST: a guest's timeout is clamped to five seconds server-side, so treat it as a poll and call `status` again rather than asking for a longer one. And NOTHING YOU ARE GRANTED EXECUTES ANYWHERE: there is no `run` here, no adapter, and no side effect at the end of the flow. What you are driving is the approval flow itself — a real request, a real human decision, a real hash-chained record of both. Your identity is this session's alone (`agent:guest-<id>`, chosen by the server), and everything you do is recorded under it.";

/** Build the MCP server. Nothing is connected until {@link Server.connect}. */
export function createApprovalMcpServer(options: ServerOptions): Server {
  const server = new Server(
    { name: "approval-md", version: SPEC_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        options.guest === true
          ? GUEST_INSTRUCTIONS
          : "approval.md gates agent actions that touch the world. The tools here are the AGENT surface only: declare an action in a task envelope, register it, request it, wait for a decision, then run it. There is deliberately no grant, reject, revoke, attest or vault tool — those record a human's authority and are not available to a client of this server (SPEC.md §11). One tool is not gated at all: `journal_write` appends free text to a local file, is never classified or routed through policy, can be neither approved nor denied, and writes no event — it is there so you can say what an exit code cannot (that you are complying and think this is wrong, that something reads as odd, that you are stuck). The operator reads it; nothing written there changes any verdict. One tool runs the other way: `values` prints the operator's stated preferences from APPROVAL.md, which is guidance rather than policy — it grants nothing and changes no verdict — and reading it before you start is how you know what they value. `feedback` is that channel in the other direction: what the operator said about work that already happened, human-authored GUIDANCE that is not policy: it grants nothing, forbids nothing, and changes no verdict, sampling probability or budget. Call `instructions` first; it prints the full guide.",
    },
  );

  const guest = options.guest === true;
  const byName = new Map(publishedVerbs(guest).map((spec) => [toolName(spec), spec]));
  const serialize = options.serialize ?? serializer();

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolDefinitions(guest) }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    const spec = byName.get(name);
    if (spec === undefined) {
      const human = VERB_REGISTRY.find(
        (candidate) =>
          toolName(candidate) === name && candidate.human_only && candidate.operator_only !== true,
      );
      if (human !== undefined) {
        // Checked FIRST, and the same answer for a guest as for anyone else:
        // this verb records a human's authority, which is true of no session on
        // any transport. Invariant 9 is not a guest-mode feature.
        throw new McpError(
          ErrorCode.InvalidParams,
          `unknown tool ${JSON.stringify(name)}: \`approval ${verbLabel(human)}\` records or establishes a human's authority and this server publishes no tool for it. An MCP client is an agent's harness, and SPEC.md §11 makes the agent the untrusted policy; the human decides at their own surface (\`approval channel cli\`, the web page, or Telegram)`,
        );
      }

      // The advertised list is NEVER the enforcement (APRV-175). A guest who
      // crafted the request name reaches this arm, which is the same defence in
      // depth `mcp-identity-fixed` is: the refusal is here, at call time, and
      // `tools/list` merely describes it.
      const withheld = guest
        ? publishedVerbs().find((candidate) => toolName(candidate) === name)
        : undefined;
      if (withheld !== undefined) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `mcp-guest-restricted: \`approval ${verbLabel(withheld)}\` is not available to a guest session. This server runs in GUEST mode, where a session may call only ${[...byName.keys()].join(", ")} — the verbs that declare, ask and observe. Everything else executes on, or spends the credentials of, the machine hosting this gate, which is not what a guest connected to`,
        );
      }

      throw new McpError(ErrorCode.InvalidParams, `unknown tool ${JSON.stringify(name)}`);
    }

    if (options.confineArguments === true) {
      const root = options.dir ?? options.cwd;
      // A guest is an agent from somewhere else, so it is held to the agent scope.
      const checked = checkVerbArguments(spec, request.params.arguments, root, options.cwd, guest ? "agent" : "tenant");
      if (!checked.ok) {
        throw new McpError(ErrorCode.InvalidParams, `${checked.code}: ${checked.message}`);
      }
    }

    const built = buildArgv(spec, request.params.arguments, options);
    if (!built.ok) {
      throw new McpError(ErrorCode.InvalidParams, `${built.code}: ${built.message}`);
    }

    return toolResult(await serialize(() => invokeVerb(spec, built.argv, options)));
  });

  return server;
}

/** Build the server and connect it to `transport`. Resolves once connected. */
export async function serveApprovalMcp(
  options: ServerOptions,
  transport: Transport,
): Promise<Server> {
  const server = createApprovalMcpServer(options);
  await server.connect(transport);
  return server;
}
