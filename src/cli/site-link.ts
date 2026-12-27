/** Offline, human-only site linking through the install's checkpoint key. */

import { isAbsolute, resolve } from "node:path";

import { HUMAN_ACTOR_ENV, resolveHumanActor } from "../core/attest.js";
import { signSiteLink } from "../core/checkpoint.js";
import { appendEvent, type AppendErrorCode } from "../core/log.js";
import { boolFlag, parseFlags, stringFlag, type FlagKind } from "./args.js";
import { resolveCheckpointKey, type PolicyWhere } from "./checkpoint-tap.js";
import { EXIT_IO, EXIT_OK, EXIT_TORN_TAIL, EXIT_USAGE } from "./exit-codes.js";
import { LINK_HELP } from "./help.js";
import type { Streams } from "./main.js";
import { createPrompter, type Prompter } from "./prompt.js";
import { usageErrorText } from "./usage.js";

const FLAGS: Record<string, FlagKind> = {
  "--as": "string",
  "--key-file": "string",
  "--vault": "string",
  "--log": "string",
  "--policy": "string",
  "--dir": "string",
  "--help": "boolean",
  "-h": "boolean",
};

const DEFAULT_LOG_PATH = ".approval/log/events.jsonl";
const LINK_CODE = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/u;
/** One DNS name: labels of 1 to 63 characters, no empty label, 253 characters in all. */
const DNS_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/u;

export const SITE_LINK_REFUSAL_CODES = [
  "link-invalid-arguments", "link-invalid-origin", "link-actor-invalid",
  "link-terminal-required", "link-code-aborted", "link-code-unreadable",
  "link-code-invalid", "link-key-unavailable", "link-key-unusable", "link-append-failed",
] as const;

export type SiteLinkRefusalCode = (typeof SITE_LINK_REFUSAL_CODES)[number];

export interface SiteLinkDeps {
  /** Injected only by tests. `null` proves the non-terminal refusal. */
  prompter?: Prompter | null;
  /** Runtime clock seam for the event timestamp. */
  now?: () => string;
  /** Test seam for the vault passphrase source. Production reads process.env. */
  env?: NodeJS.ProcessEnv;
}

function absolute(path: string, cwd: string): string {
  return isAbsolute(path) ? path : resolve(cwd, path);
}

/** Parse a bare host or exact HTTPS origin and return its ASCII serialization. */
export function siteLinkOrigin(input: string): string | null {
  const typed = input.trim();
  const forbidden = [...typed].some((char) => char === "\\" || char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f);
  if (typed.length === 0 || typed !== input || forbidden) return null;
  const hasScheme = /^https:\/\//iu.test(typed);
  const barePort = /^(?:\[[^\]]+\]|[^:/?#]+):\d+$/u.test(typed);
  if (!hasScheme && /^[A-Za-z][A-Za-z\d+.-]*:/u.test(typed) && !barePort) return null;
  if (!hasScheme && typed.includes("://")) return null;
  const authority = hasScheme ? typed.slice("https://".length) : typed;
  if (authority.length === 0 || /[@/?#]/u.test(authority) || authority.endsWith(":")) return null;
  try {
    const url = new URL(hasScheme ? typed : `https://${typed}`);
    const dns = DNS_NAME.test(url.hostname);
    const ipv6 = /^\[[0-9A-Fa-f:.]+\]$/u.test(url.hostname);
    if (url.protocol !== "https:" || url.username || url.password || (!dns && !ipv6)) return null;
    // A host goes into the output and the log. A code belongs in neither.
    if (normalizeSiteLinkCode(url.hostname) !== null) return null;
    if (url.pathname !== "/" || url.search || url.hash || url.origin === "null") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The only normalization the two ends share. */
export function normalizeSiteLinkCode(input: string): string | null {
  const code = input.replace(/[-\s]/gu, "").toUpperCase();
  return LINK_CODE.test(code) ? code : null;
}

/** The person types the code after reading the origin, so both ends must be a terminal. */
function terminalPrompter(streams: Streams): Prompter | null {
  return process.stdout.isTTY === true ? createPrompter(streams) : null;
}

function usage(streams: Streams, code: SiteLinkRefusalCode, message: string): number {
  streams.err(usageErrorText(`${code}: ${message}`, LINK_HELP));
  return EXIT_USAGE;
}

function refuse(streams: Streams, code: SiteLinkRefusalCode, message: string, cause?: AppendErrorCode): number {
  streams.err(`${code}${cause === undefined ? "" : ` (${cause})`}: ${message}\n`);
  if (cause === "corrupt-tail") return EXIT_TORN_TAIL;
  return EXIT_IO;
}

/**
 * Sign one link code locally. The code is confined to the secret prompt and
 * signature input; no output, event or error includes it.
 */
export function runSiteLink(
  argv: string[],
  streams: Streams,
  cwd: string,
  deps: SiteLinkDeps = {},
): number {
  const parsed = parseFlags(argv, FLAGS);
  if (!parsed.ok) return usage(streams, "link-invalid-arguments", "invalid arguments");
  if (boolFlag(parsed.flags, "--help") || boolFlag(parsed.flags, "-h")) {
    streams.out(`${LINK_HELP}\n`);
    return EXIT_OK;
  }
  if (parsed.positionals.length !== 1) {
    return usage(streams, "link-invalid-arguments", "exactly one site host is required");
  }

  const origin = siteLinkOrigin(parsed.positionals[0] as string);
  if (origin === null) {
    return usage(streams, "link-invalid-origin", "site must be a bare host or exact HTTPS origin");
  }

  const asFlag = stringFlag(parsed.flags, "--as");
  const actor = resolveHumanActor(asFlag === null ? {} : { actor: asFlag });
  if (actor === null) {
    return usage(
      streams,
      "link-actor-invalid",
      asFlag === null
        ? `no human identity: set ${HUMAN_ACTOR_ENV}=human:<id> or pass --as human:<id>`
        : "approval link requires a non-empty human:<id> actor",
    );
  }

  const prompter = deps.prompter === undefined ? terminalPrompter(streams) : deps.prompter;
  if (prompter === null) return usage(streams, "link-terminal-required", "approval link requires a real terminal for input and output");

  streams.out(`origin ${origin}\n`);
  let secret: ReturnType<Prompter["readSecret"]>;
  try {
    secret = prompter.readSecret("link code: ");
  } catch {
    return refuse(streams, "link-code-unreadable", "the link code could not be read; nothing was appended");
  }
  if (!secret.ok) return usage(streams, "link-code-aborted", "link cancelled; nothing was appended");
  const code = normalizeSiteLinkCode(secret.value);
  if (code === null) return usage(streams, "link-code-invalid", "link code must contain 12 Crockford base32 characters; nothing was appended");

  const logFlag = stringFlag(parsed.flags, "--log");
  const logPath = absolute(logFlag ?? DEFAULT_LOG_PATH, cwd);
  const policyFlag = stringFlag(parsed.flags, "--policy");
  const dirFlag = stringFlag(parsed.flags, "--dir");
  const policyWhere: PolicyWhere = policyFlag === null
    ? { dir: absolute(dirFlag ?? ".", cwd) }
    : { file: absolute(policyFlag, cwd) };
  const key = resolveCheckpointKey(
    stringFlag(parsed.flags, "--key-file"),
    logPath,
    stringFlag(parsed.flags, "--vault"),
    policyWhere,
    cwd,
    deps.env,
  );
  if (!key.ok) return refuse(streams, "link-key-unavailable", "the site-link signing key could not be read; nothing was appended");

  const signed = signSiteLink(origin, code, key.privateKey);
  if (signed === null) return refuse(streams, "link-key-unusable", "the site-link signing key is unusable; nothing was appended");
  const appended = appendEvent(logPath, {
    ts: deps.now?.() ?? new Date().toISOString(),
    event: "link.signed",
    actor,
    channel: "cli",
    payload: {
      origin,
      alg: signed.alg,
      key_sha256: signed.key_sha256,
      signature: signed.signature,
    },
  });
  if (!appended.ok) return refuse(streams, "link-append-failed", "the signed site link could not be appended; nothing was delivered", appended.error.code);

  streams.out(`publicKey ${signed.publicKey}\n`);
  streams.out(`signature ${signed.signature}\n`);
  streams.out(`Any agent your account owns can now POST them to ${origin}/api/v1/approval-link.\n`);
  return EXIT_OK;
}
