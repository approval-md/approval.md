/**
 * `approval refusals unlock` (APRV-546): clear the refusals sibling file's
 * lock a dead hook child left.
 *
 * The sibling writer tries its lock once and never reclaims one, so a child
 * killed while holding it leaves recording stopped until a person clears it.
 * This verb checks the holder is gone (the judgment the ledger's lock uses: a
 * dead pid in this process's own pid namespace and boot) and removes the
 * lockfile. It refuses a holder that may be alive and a lockfile naming no
 * holder, and it appends nothing anywhere: the sibling file records refusals
 * and the cap, and a cleared lock is neither.
 *
 * Human-only, like `approval log unlock`: the actor is resolved here (`--as`
 * or `APPROVAL_HUMAN`), and `core/command-class.ts` classifies the invocation
 * `policy.core`, so the harness hook denies an agent that tries it.
 */

import { isAbsolute, resolve } from "node:path";

import { HUMAN_ACTOR_ENV, resolveHumanActor } from "../core/attest.js";
import { reservedKindNote } from "../core/identity.js";
import { refusalsPathFor } from "../core/refusal-record.js";
import { unlockRefusals } from "../core/refusals-verify.js";
import { boolFlag, parseFlags, stringFlag, type FlagKind } from "./args.js";
import { EXIT_IO, EXIT_OK, EXIT_USAGE } from "./exit-codes.js";
import { REFUSALS_HELP } from "./help.js";
import type { Streams } from "./main.js";
import { refusal as renderRefusal, style } from "./style.js";
import { usageErrorText } from "./usage.js";

const UNLOCK_FLAGS: Record<string, FlagKind> = {
  "--log": "string",
  "--as": "string",
  "--json": "boolean",
  "--help": "boolean",
  "-h": "boolean",
};

const DEFAULT_LOG_PATH = ".approval/log/events.jsonl";

function usageError(streams: Streams, json: boolean, message: string): number {
  if (json) streams.err(`${JSON.stringify({ ok: false, error: { code: "usage", message } })}\n`);
  else streams.err(usageErrorText(message, REFUSALS_HELP));
  return EXIT_USAGE;
}

export function commandRefusals(argv: string[], streams: Streams, cwd: string): number {
  const sub = argv[0];
  const json = argv.includes("--json");
  if (sub === undefined) return usageError(streams, json, "missing subcommand for `approval refusals`");
  if (sub === "--help" || sub === "-h" || sub === "help") {
    streams.out(`${REFUSALS_HELP}\n`);
    return EXIT_OK;
  }
  if (sub !== "unlock") return usageError(streams, json, `unknown subcommand ${JSON.stringify(sub)} for \`approval refusals\``);

  const parsed = parseFlags(argv.slice(1), UNLOCK_FLAGS);
  if (!parsed.ok) return usageError(streams, json, parsed.message);
  if (boolFlag(parsed.flags, "--help") || boolFlag(parsed.flags, "-h")) {
    streams.out(`${REFUSALS_HELP}\n`);
    return EXIT_OK;
  }
  const extra = parsed.positionals[0];
  if (extra !== undefined) return usageError(streams, json, `unexpected argument ${JSON.stringify(extra)}`);

  const asFlag = stringFlag(parsed.flags, "--as");
  const actor = resolveHumanActor(asFlag === null ? {} : { actor: asFlag });
  if (actor === null) {
    return usageError(
      streams,
      json,
      asFlag === null
        ? `no human identity: set ${HUMAN_ACTOR_ENV}=human:<id> or pass --as human:<id>`
        : `--as expects a human identity matching human:<id>, got ${JSON.stringify(asFlag)}${reservedKindNote(asFlag)}; \`approval refusals unlock\` is human-only`,
    );
  }

  const logFlag = stringFlag(parsed.flags, "--log");
  const relative = logFlag ?? DEFAULT_LOG_PATH;
  const logPath = isAbsolute(relative) ? relative : resolve(cwd, relative);
  const result = unlockRefusals(refusalsPathFor(logPath));
  switch (result.kind) {
    case "none":
      if (json) streams.out(`${JSON.stringify({ ok: true, unlocked: false })}\n`);
      else streams.out(`no lock: ${result.lockPath} does not exist; nothing to do\n`);
      return EXIT_OK;
    case "refused":
      if (json) streams.err(`${JSON.stringify({ ok: false, error: { code: "unlock-refused", message: result.message } })}\n`);
      else streams.err(`${renderRefusal(style({ json }), "unlock-refused", result.message)}\n`);
      return EXIT_IO;
    case "unlocked":
      if (json) streams.out(`${JSON.stringify({ ok: true, unlocked: true, holder: result.holder, actor })}\n`);
      else streams.out(`unlocked: removed ${result.lockPath} (${result.holder}); nothing was appended, and the next refusal record chains on the file's tail\n`);
      return EXIT_OK;
  }
}
