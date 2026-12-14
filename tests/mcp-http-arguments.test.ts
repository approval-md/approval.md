/**
 * MCP over HTTP serves the one store it was started for.
 *
 * The caller of an HTTP session is not the party who started the process, so
 * every call is held to the rules `approval serve` applies
 * (`src/serve/arguments.ts`): the store's own flags are the launch
 * configuration's and are refused from a caller, a positional is a value and
 * never a flag, and a path a call names must lie inside the store by real
 * path. A call that keeps to the store works as it always did.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { serveApprovalMcpHttp, type McpHttpServer } from "../src/mcp/http.js";

/** dist/tests/mcp-http-arguments.test.js -> dist/src/cli/main.js */
const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-mcp-http-args-")));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function runCli(args: string[], cwd: string): number {
  const env = { ...process.env };
  delete env["APPROVAL_AGENT"];
  env["APPROVAL_HUMAN"] = "human:alice";
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return result.status ?? -1;
}

function taskFile(id: string): string {
  return [
    "---",
    `id: ${id}`,
    "title: t",
    "approval:",
    "  origin:",
    "    app: mcp-http-arguments-test",
    '    created_by: "human:tester"',
    "  state: proposed",
    "  actions:",
    "    - class: communicate.email.external",
    '      summary: "Send it"',
    "      reversible: true",
    '      est_cost_usd: "0.01"',
    `      idempotency_key: "${id}:a"`,
    "---",
    "",
    "Body.",
    "",
  ].join("\n");
}

/** An initialised, attested store holding one task file. */
function newStore(label: string): string {
  const dir = join(scratch, label);
  mkdirSync(dir, { recursive: true });
  assert.equal(runCli(["init", "--json"], dir), 0);
  assert.equal(runCli(["policy", "attest", "--json"], dir), 0);
  writeFileSync(join(dir, "t1.md"), taskFile("t1"));
  return dir;
}

interface Session {
  server: McpHttpServer;
  client: Client;
  transport: StreamableHTTPClientTransport;
}

async function open(dir: string, guest: boolean): Promise<Session> {
  const server = await serveApprovalMcpHttp({
    actor: guest ? null : "agent:tester",
    guest,
    port: 0,
    cwd: dir,
    notice: () => {},
  });
  const transport = new StreamableHTTPClientTransport(new URL(`http://${server.host}:${server.port}/mcp`));
  const client = new Client({ name: "arguments-test", version: "1" });
  await client.connect(transport as unknown as Parameters<Client["connect"]>[0]);
  return { server, client, transport };
}

async function close(session: Session): Promise<void> {
  await session.transport.terminateSession().catch(() => undefined);
  await session.client.close();
  await session.server.close();
}

async function refused(session: Session, name: string, args: Record<string, unknown>, code: RegExp): Promise<void> {
  await assert.rejects(session.client.callTool({ name, arguments: args }), code, `${name} ${JSON.stringify(args)}`);
}

for (const guest of [true, false]) {
  const mode = guest ? "guest" : "single identity";

  test(`mcp http (${mode}): the store's own flags are refused from a caller`, async () => {
    const store = newStore(`pins-${mode.replace(" ", "-")}`);
    const session = await open(store, guest);
    try {
      for (const flag of ["--dir", "--log", "--policy"]) {
        await refused(session, "queue", { flags: { [flag]: store } }, /serve-path-pinned/u);
      }
    } finally {
      await close(session);
    }
  });

  test(`mcp http (${mode}): a positional shaped like a flag is refused`, async () => {
    const store = newStore(`dash-${mode.replace(" ", "-")}`);
    const session = await open(store, guest);
    try {
      await refused(session, "register", { positionals: ["--json"] }, /serve-positional-flag/u);
    } finally {
      await close(session);
    }
  });

  test(`mcp http (${mode}): a path outside the store is refused however it is spelled`, async () => {
    const store = newStore(`outside-${mode.replace(" ", "-")}`);
    const elsewhere = join(scratch, `elsewhere-${mode.replace(" ", "-")}`);
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "t2.md"), taskFile("t2"));
    symlinkSync(elsewhere, join(store, "linked"));
    const session = await open(store, guest);
    try {
      for (const spelled of [join(elsewhere, "t2.md"), `../elsewhere-${mode.replace(" ", "-")}/t2.md`, "linked/t2.md"]) {
        await refused(session, "register", { positionals: [spelled] }, /serve-path-outside-store/u);
      }
    } finally {
      await close(session);
    }
  });

  test(`mcp http (${mode}): each flag takes only the type the registry declares`, async () => {
    const store = newStore(`types-${mode.replace(" ", "-")}`);
    const session = await open(store, guest);
    try {
      // A switch given a value, and a flag that takes a value given a switch.
      await refused(session, "register", { positionals: ["t1.md"], flags: { "--json": "t1.md" } }, /mcp-invalid-arguments/u);
      await refused(session, "request", { positionals: ["t1"], flags: { "--action": true, "--json": true } }, /mcp-invalid-arguments/u);
    } finally {
      await close(session);
    }
  });

  test(`mcp http (${mode}): a call that keeps to the store works`, async () => {
    const store = newStore(`inside-${mode.replace(" ", "-")}`);
    const session = await open(store, guest);
    try {
      const result = (await session.client.callTool({
        name: "register",
        arguments: { positionals: ["t1.md"], flags: { "--json": true } },
      })) as { isError?: boolean; content: Array<{ text?: string }> };
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
    } finally {
      await close(session);
    }
  });
}
