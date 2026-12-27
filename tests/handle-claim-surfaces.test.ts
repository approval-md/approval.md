/** APRV-559: the terminal grant and Telegram tap are the only key-custody edges. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { appendAttestation } from "../src/core/attest.js";
import { CHECKPOINT_KEY_CREDENTIAL } from "../src/core/checkpoint.js";
import { register, request } from "../src/core/gate.js";
import type { EventRecord } from "../src/core/log.js";
import { payloadHash } from "../src/core/payload.js";
import { readVerifiedRecords } from "../src/core/state.js";
import { setCredential, vaultPathFor } from "../src/core/vault.js";
import {
  dispatchPending,
  prepareListen,
  wireListener,
} from "../src/cli/channel-telegram.js";
import { main } from "../src/cli/main.js";
import type { Streams } from "../src/cli/main.js";
import { assertLocal, callbackUpdate, startMockBotApi, type MockBotApi } from "./telegram-mock.js";

const REPO_ROOT = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), "approval-md-handle-claim-surfaces-"));
const vector = JSON.parse(
  readFileSync(join(REPO_ROOT, "tests", "fixtures", "handle-claim-grant-vector.json"), "utf8"),
) as {
  private_key_pkcs8_base64_test_only: string;
  key_sha256: string;
};

const TOKEN = "559000:AA-approval-md-handle-claim-test-only";
const CHAT = "55900";
const PASSPHRASE_ENV = "APPROVAL_HANDLE_CLAIM_TEST_PASSPHRASE";
const PASSPHRASE = "aprv-559-test-passphrase";
const HUMAN = "human:carter";
const ACTOR = "agent:handle-bot";

const POLICY = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  "approvers:",
  "  carter:",
  "    channels: [cli, telegram]",
  "classes:",
  "  zzz.handle.claim:",
  "    autonomy: manual",
  "    approvers: [carter]",
  "vault:",
  `  passphrase_env: ${PASSPHRASE_ENV}`,
  "```",
  "",
].join("\n");

let mock: MockBotApi;

before(async () => {
  mock = await startMockBotApi(TOKEN);
});

after(async () => {
  await mock.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface ClaimHome {
  dir: string;
  logPath: string;
  policyPath: string;
  actionKey: string;
  payload: Record<string, string>;
}

let counter = 0;

function claimHome(label: string): ClaimHome {
  counter += 1;
  const dir = join(scratch, `${label}-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  const policyPath = join(dir, "APPROVAL.md");
  const logPath = join(dir, ".approval", "log", "events.jsonl");
  const actionKey = `task-559:${label}-${String(counter)}`;
  const payload = {
    account_id: `acct_${label}`,
    agent_id: `agt_${label}`,
    alg: "ed25519",
    expires_at: "2099-12-20T12:00:00.000Z",
    from_handle: "p-0123456789abcdef01234567",
    handle: `quiet-${label}`,
    nonce: "00112233445566778899aabbccddeeff",
    request_id: `hcr_${label}_${String(counter)}`,
    service: "zzz.bot",
  };

  writeFileSync(policyPath, POLICY, "utf8");
  const attested = appendAttestation(logPath, policyPath, HUMAN);
  assert.equal(attested.ok, true, JSON.stringify(attested));
  const options = { policy: { file: policyPath } };
  const registered = register(
    logPath,
    {
      task: `task-559-${label}`,
      envelope: {
        origin: { app: "zzz", created_by: ACTOR },
        state: "awaiting",
        actions: [
          {
            class: "zzz.handle.claim",
            idempotency_key: actionKey,
            summary: `claim ${payload.handle}`,
            reversible: false,
            payload_hash: payloadHash(payload),
          },
        ],
      },
    },
    ACTOR,
    options,
  );
  assert.equal(registered.ok, true, JSON.stringify(registered));
  const requested = request(
    logPath,
    {
      task: `task-559-${label}`,
      actionKey,
      cls: "zzz.handle.claim",
      summary: `claim ${payload.handle}`,
      reversible: false,
      payload_hash: payloadHash(payload),
      payload: { value: payload },
    },
    ACTOR,
    options,
  );
  assert.equal(requested.ok, true, JSON.stringify(requested));
  return { dir, logPath, policyPath, actionKey, payload };
}

function records(home: ClaimHome): EventRecord[] {
  const read = readVerifiedRecords(home.logPath);
  assert.equal(read.ok, true, JSON.stringify(read));
  return read.ok ? read.records : [];
}

function signedRecord(home: ClaimHome): EventRecord {
  const record = records(home).findLast((candidate) => candidate.event === "grant.signed");
  assert.ok(record, "the human grant did not append grant.signed evidence");
  return record;
}

function expectedSignature(payload: Record<string, string>): string {
  const message = Buffer.from(
    `zzz.bot/handle-claim-grant/v1\n${JSON.stringify({
      account_id: payload["account_id"],
      agent_id: payload["agent_id"],
      alg: payload["alg"],
      expires_at: payload["expires_at"],
      from_handle: payload["from_handle"],
      handle: payload["handle"],
      nonce: payload["nonce"],
      request_id: payload["request_id"],
      service: payload["service"],
    })}`,
    "utf8",
  );
  const key = createPrivateKey({
    key: Buffer.from(vector.private_key_pkcs8_base64_test_only, "base64"),
    format: "der",
    type: "pkcs8",
  });
  return sign(null, message, key).toString("base64");
}

async function withStdinTty<T>(terminal: boolean, run: () => Promise<T>): Promise<T> {
  const prior = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: terminal });
  try {
    return await run();
  } finally {
    if (prior === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
    else Object.defineProperty(process.stdin, "isTTY", prior);
  }
}

test("a piped CLI grant cannot sign a handle claim despite --as human", async () => {
  const home = claimHome("cli");
  const keyPath = join(home.dir, "checkpoint.key");
  writeFileSync(keyPath, `${vector.private_key_pkcs8_base64_test_only}\n`, { mode: 0o600 });
  const before = readFileSync(home.logPath);
  const errors: string[] = [];
  const code = await withStdinTty(false, () =>
    main(
      ["grant", home.actionKey, "--as", HUMAN, "--key-file", keyPath, "--json"],
      { cwd: home.dir, streams: { out: () => undefined, err: (text) => errors.push(text) } },
    ));
  assert.equal(code, 1, errors.join(""));
  assert.match(errors.join(""), /handle-claim-terminal-required/u);
  assert.deepEqual(readFileSync(home.logPath), before);
});

test("a real terminal grant appends the matching ZZZ signature", async () => {
  const home = claimHome("terminal");
  const keyPath = join(home.dir, "checkpoint.key");
  writeFileSync(keyPath, `${vector.private_key_pkcs8_base64_test_only}\n`, { mode: 0o600 });
  const output: string[] = [];
  const errors: string[] = [];
  const code = await withStdinTty(true, () =>
    main(
      ["grant", home.actionKey, "--as", HUMAN, "--key-file", keyPath, "--json"],
      { cwd: home.dir, streams: { out: (text) => output.push(text), err: (text) => errors.push(text) } },
    ));
  assert.equal(code, 0, errors.join(""));
  assert.equal(JSON.parse(output.join(""))["ok"], true);
  assert.deepEqual(signedRecord(home).payload, {
    action_key: home.actionKey,
    alg: "ed25519",
    key_sha256: vector.key_sha256,
    signature: expectedSignature(home.payload),
  });
});

test("an unreadable CLI grant key refuses without changing one log byte", async () => {
  const home = claimHome("cli-key-unreadable");
  const before = readFileSync(home.logPath);
  const errors: string[] = [];
  const code = await withStdinTty(true, () =>
    main(
      ["grant", home.actionKey, "--as", HUMAN, "--key-file", join(home.dir, "missing.key")],
      { cwd: home.dir, streams: { out: () => undefined, err: (text) => errors.push(text) } },
    ));
  assert.equal(code, 1, errors.join(""));
  assert.match(errors.join(""), /handle-claim-key-unavailable/u);
  assert.deepEqual(readFileSync(home.logPath), before);
});

test("--interactive on a pipe shows the request but cannot sign it", async () => {
  const home = claimHome("cli-interactive");
  const keyPath = join(home.dir, "checkpoint.key");
  writeFileSync(keyPath, `${vector.private_key_pkcs8_base64_test_only}\n`, { mode: 0o600 });
  const mainUrl = new URL("../src/cli/main.js", import.meta.url).href;
  const script = [
    `import { main } from ${JSON.stringify(mainUrl)};`,
    `process.exitCode = await main(${JSON.stringify([
      "channel",
      "cli",
      "--interactive",
      "--as",
      HUMAN,
      "--key-file",
      keyPath,
    ])}, { cwd: ${JSON.stringify(home.dir)} });`,
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: home.dir,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  child.stdin.end("g\n\n");
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(code, 1, stderr);
  for (const field of ["agent_id", "from_handle", "handle", "expires_at"] as const) {
    assert.match(stdout, new RegExp(home.payload[field] as string, "u"));
  }
  assert.match(stdout, /handle-claim-terminal-required/u);
  assert.equal(records(home).some((record) => record.event === "grant.signed"), false);
});

test("Telegram renders the verified handle fields and its real callback path signs from the vault", async () => {
  const home = claimHome("telegram");
  const stored = setCredential(
    vaultPathFor(home.logPath),
    PASSPHRASE,
    CHECKPOINT_KEY_CREDENTIAL,
    vector.private_key_pkcs8_base64_test_only,
  );
  assert.equal(stored.ok, true, stored.ok ? "" : stored.message);

  const prior = {
    token: process.env["APPROVAL_TG_TOKEN"],
    chat: process.env["APPROVAL_TG_CHAT"],
    passphrase: process.env[PASSPHRASE_ENV],
  };
  process.env["APPROVAL_TG_TOKEN"] = TOKEN;
  process.env["APPROVAL_TG_CHAT"] = CHAT;
  process.env[PASSPHRASE_ENV] = PASSPHRASE;
  try {
    const prepared = prepareListen({
      logPath: home.logPath,
      policy: { file: home.policyPath },
      as: HUMAN,
      payloads: null,
      apiBase: assertLocal(mock.url),
      pollTimeout: "0",
      once: true,
      json: false,
      allowCrossInstance: true,
      noStaleCopy: false,
      log: () => undefined,
      cwd: home.dir,
    });
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    if (!prepared.ok) return;
    const streams: Streams = { out: () => undefined, err: () => undefined };
    const state = wireListener(prepared.setup, streams);
    const dispatched = await dispatchPending(
      prepared.setup,
      streams,
      state,
      new Date(Date.now() + 1_000).toISOString(),
    );
    assert.deepEqual(dispatched.delivered.map((delivery) => delivery.action_key), [home.actionKey]);

    const prompt = mock.sentTexts().join("\n");
    assert.match(prompt, new RegExp(home.payload["agent_id"] as string, "u"));
    assert.match(prompt, new RegExp(home.payload["from_handle"] as string, "u"));
    assert.match(prompt, new RegExp(home.payload["handle"] as string, "u"));
    assert.match(prompt, new RegExp(home.payload["expires_at"] as string, "u"));

    mock.queueUpdate(
      callbackUpdate({
        data: mock.callbackDataFor(home.actionKey, "grant"),
        chatId: CHAT,
        fromId: "559",
        id: "cb-aprv-559",
      }),
    );
    await prepared.setup.channel.pollOnce();

    const signed = signedRecord(home);
    assert.deepEqual(signed.payload, {
      action_key: home.actionKey,
      alg: "ed25519",
      key_sha256: vector.key_sha256,
      signature: expectedSignature(home.payload),
    });
  } finally {
    if (prior.token === undefined) delete process.env["APPROVAL_TG_TOKEN"];
    else process.env["APPROVAL_TG_TOKEN"] = prior.token;
    if (prior.chat === undefined) delete process.env["APPROVAL_TG_CHAT"];
    else process.env["APPROVAL_TG_CHAT"] = prior.chat;
    if (prior.passphrase === undefined) delete process.env[PASSPHRASE_ENV];
    else process.env[PASSPHRASE_ENV] = prior.passphrase;
  }
});

test("the hook import graph cannot reach checkpoint key resolution", () => {
  // hook.ts imports only the type Streams from main.ts. That first hop is erased.
  // Following it would pull in main → serve → server → MCP → channel → Telegram → checkpoint-tap.
  const from = /\b(?:import|export)\s+(?!type\b)[^;"'()]*?\bfrom\s*["']([^"']+)["']/gu;
  const sideEffect = /\bimport\s*["']([^"']+)["']/gu;
  const dynamic = /\bimport\s*\(\s*["'\x60]([^"'\x60]+)["'\x60]/gu;
  const seen = new Set<string>();
  const stack = [join(REPO_ROOT, "src", "cli", "hook.ts")];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const form of [from, sideEffect, dynamic]) {
      for (const [, target] of source.matchAll(form)) {
        if (target?.startsWith(".")) stack.push(join(file, "..", target.replace(/\.js$/u, ".ts")));
      }
    }
  }
  assert.equal(seen.has(join(REPO_ROOT, "src", "cli", "checkpoint-tap.ts")), false, "hook reaches checkpoint-tap at runtime");
  assert.ok(seen.size > 5, "the import walk did not traverse the hook graph");
});
