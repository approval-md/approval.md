/**
 * APRV-559: a human grant for `zzz.handle.claim` is signed at the deciding
 * surface, over the exact payload retained by the real gate.
 *
 * Every log record in this suite goes through register/request/decide. The
 * tests mutate only the synthetic payload store when proving that a missing or
 * changed cache cannot be signed; they never hand-write a log record.
 */

import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { handleClaimGrantMessage } from "../src/core/checkpoint.js";
import { appendWriteLayer, setAppendWriteLayerForTests } from "../src/core/log-write-layer.js";
import { requestState } from "../src/core/state.js";
import { payloadHash } from "../src/core/payload.js";
import { payloadPath, payloadStoreDirFor } from "../src/core/payload-store.js";
import { decide, register, request } from "./clock-adapters.js";
import {
  assertClean,
  attest,
  newScenario,
  payloadOf,
  records,
  scratchRoot,
  type Scenario,
} from "./scenario.js";

interface Vector {
  domain: string;
  fields: Record<string, string>;
  message_utf8: string;
  message_base64: string;
  public_key_spki_base64: string;
  private_key_pkcs8_base64_test_only: string;
  key_sha256: string;
  signature_base64: string;
}

const vector = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "handle-claim-grant-vector.json"), "utf8"),
) as Vector;

const scratch = scratchRoot("handle-claim-grant");
after(scratch.cleanup);

const HUMAN = "human:carter";
const AGENT = "agent:zzz-client";
const TASK = "task-handle-claim";
const ACTION_KEY = `${TASK}:quiet-lantern`;
const BEFORE_EXPIRY = "2026-12-20T11:00:00.000Z";

const POLICY = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  '  approval_ttl: "4h"',
  "classes:",
  "  zzz.handle.claim:",
  "    autonomy: manual",
  "    approvers: [carter]",
  "    limits:",
  "      daily_actions: 1",
  "```",
  "",
].join("\n");

function at(offsetMs: number): string {
  return new Date(Date.parse(BEFORE_EXPIRY) + offsetMs).toISOString();
}

function envelope(cls: string, hash: string, key = ACTION_KEY): Record<string, unknown> {
  return {
    origin: { app: "zzz.bot", created_by: AGENT },
    state: "proposed",
    actions: [
      {
        class: cls,
        summary: "Claim the handle quiet-lantern",
        reversible: false,
        est_cost_usd: "0",
        idempotency_key: key,
        payload_hash: hash,
      },
    ],
  };
}

function pending(fields: unknown = vector.fields): { unit: Scenario; hash: string } {
  const unit = newScenario(scratch.root, POLICY);
  attest(unit, at(0));
  const hash = payloadHash(fields);
  const registered = register(
    unit.logPath,
    { task: TASK, envelope: envelope("zzz.handle.claim", hash) },
    at(1),
    AGENT,
    unit.options,
  );
  assert.equal(registered.ok, true, registered.ok ? "" : registered.message);
  const requested = request(
    unit.logPath,
    {
      task: TASK,
      actionKey: ACTION_KEY,
      cls: "zzz.handle.claim",
      est_cost_usd: "0",
      reversible: false,
      summary: "Claim the handle quiet-lantern",
      payload_hash: hash,
      payload: { value: fields },
    },
    at(2),
    AGENT,
    unit.options,
  );
  assert.equal(requested.ok, true, requested.ok ? "" : requested.message);
  return { unit, hash };
}

function signedEvents(unit: Scenario) {
  return records(unit).filter(
    (record) => record.event === "approval.granted" || record.event === "grant.signed",
  );
}

function validKey() {
  return { ok: true as const, privateKey: vector.private_key_pkcs8_base64_test_only };
}

test("the shared vector fixes the grant message bytes and Ed25519 signature", () => {
  const message = handleClaimGrantMessage(vector.fields);
  assert.equal(message.toString("utf8"), vector.message_utf8);
  assert.equal(message.toString("base64"), vector.message_base64);
  assert.equal(message.subarray(0, vector.domain.length).toString("utf8"), vector.domain);

  const publicKey = createPublicKey({
    key: Buffer.from(vector.public_key_spki_base64, "base64"),
    format: "der",
    type: "spki",
  });
  assert.equal(
    verify(null, message, publicKey, Buffer.from(vector.signature_base64, "base64")),
    true,
  );
});

test("a human grant appends approval.granted then grant.signed for the same action", () => {
  const { unit } = pending();
  const granted = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, at(3), {
    ...unit.options,
    resolveHandleClaimKey: validKey,
  });
  assert.equal(granted.ok, true, granted.ok ? "" : granted.message);

  const events = signedEvents(unit);
  assert.equal(events.length, 2);
  const approval = events[0];
  const signature = events[1];
  assert.equal(approval?.event, "approval.granted");
  assert.equal(signature?.event, "grant.signed");
  assert.equal(signature?.seq, (approval?.seq ?? 0) + 1);
  assert.equal(signature?.actor, HUMAN);
  assert.equal(signature?.actor, approval?.actor);
  assert.equal(signature?.action_key, ACTION_KEY);
  assert.equal(signature?.action_key, approval?.action_key);
  assert.deepEqual(payloadOf(signature!), {
    action_key: ACTION_KEY,
    alg: "ed25519",
    key_sha256: vector.key_sha256,
    signature: vector.signature_base64,
  });
  assertClean(unit);
});

test("reject and non-human decisions never resolve a key or append signed evidence", () => {
  const rejected = pending();
  let resolutions = 0;
  const reject = decide(rejected.unit.logPath, ACTION_KEY, "reject", HUMAN, at(3), {
    ...rejected.unit.options,
    resolveHandleClaimKey: () => {
      resolutions += 1;
      return validKey();
    },
  });
  assert.equal(reject.ok, true, reject.ok ? "" : reject.message);
  assert.equal(resolutions, 0);
  assert.equal(records(rejected.unit).filter((record) => record.event === "grant.signed").length, 0);
  assertClean(rejected.unit);

  const nonhuman = pending();
  const refused = decide(nonhuman.unit.logPath, ACTION_KEY, "grant", AGENT, at(3), {
    ...nonhuman.unit.options,
    resolveHandleClaimKey: () => {
      resolutions += 1;
      return validKey();
    },
  });
  assert.equal(refused.ok, false);
  assert.equal(resolutions, 0);
  assert.deepEqual(signedEvents(nonhuman.unit), []);
  assertClean(nonhuman.unit);
});

test("a policy-authorized action proceeds without producing signed evidence", () => {
  const unit = newScenario(scratch.root, POLICY.replace("    autonomy: manual", "    autonomy: autonomous"));
  attest(unit, at(0));
  const key = `${TASK}:policy-authorized`;
  const fields = vector.fields;
  const hash = payloadHash(fields);
  const registered = register(
    unit.logPath,
    { task: TASK, envelope: envelope("zzz.handle.claim", hash, key) },
    at(1),
    AGENT,
    unit.options,
  );
  assert.equal(registered.ok, true, registered.ok ? "" : registered.message);
  const authorized = request(
    unit.logPath,
    {
      task: TASK,
      actionKey: key,
      cls: "zzz.handle.claim",
      payload_hash: hash,
      payload: { value: fields },
    },
    at(2),
    AGENT,
    unit.options,
  );
  assert.equal(authorized.ok, true, authorized.ok ? "" : authorized.message);
  if (!authorized.ok) throw new Error("unreachable");
  assert.equal(authorized.proceed, true);
  assert.equal(records(unit).some((record) => record.event === "approval.granted"), false);
  assert.equal(records(unit).some((record) => record.event === "grant.signed"), false);
  assertClean(unit);
});

test("an unavailable or unreadable checkpoint key refuses without a grant", () => {
  for (const [name, resolveHandleClaimKey] of [
    ["unavailable", () => ({ ok: false as const, message: "test key unavailable" })],
    ["unreadable", () => ({ ok: true as const, privateKey: "not-a-pkcs8-ed25519-key" })],
    ["wrong material", () => ({ ok: true as const, privateKey: vector.public_key_spki_base64 })],
  ] as const) {
    const { unit } = pending();
    const refused = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, at(3), {
      ...unit.options,
      resolveHandleClaimKey,
    });
    assert.equal(refused.ok, false, name);
    assert.deepEqual(signedEvents(unit), [], name);
    assertClean(unit);
  }
});

test("missing or changed stored payload refuses before grant or signature", () => {
  for (const mutation of ["missing", "changed"] as const) {
    const { unit, hash } = pending();
    const path = payloadPath(payloadStoreDirFor(unit.logPath), hash);
    if (mutation === "missing") unlinkSync(path);
    else writeFileSync(path, JSON.stringify({ ...vector.fields, handle: "changed-after-request" }), "utf8");

    const refused = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, at(3), {
      ...unit.options,
      resolveHandleClaimKey: validKey,
    });
    assert.equal(refused.ok, false, mutation);
    assert.deepEqual(signedEvents(unit), [], mutation);
    assertClean(unit);
  }
});

test("wrong field shape, nonce and expiry refuse before grant or signature", () => {
  const invalid: Array<[string, unknown, string]> = [
    ["missing field", Object.fromEntries(Object.entries(vector.fields).filter(([key]) => key !== "account_id")), at(3)],
    ["unknown field", { ...vector.fields, owner_supplied: true }, at(3)],
    ["non-string field", { ...vector.fields, account_id: 7 }, at(3)],
    ["wrong algorithm", { ...vector.fields, alg: "rsa" }, at(3)],
    ["wrong nonce", { ...vector.fields, nonce: "0011" }, at(3)],
    ["malformed expiry", { ...vector.fields, expires_at: "tomorrow" }, at(3)],
    ["expired", { ...vector.fields, expires_at: "2026-12-20T10:59:59.999Z" }, at(3)],
    ["decision after expiry", vector.fields, "2026-12-20T12:00:00.001Z"],
  ];

  for (const [name, fields, decisionTime] of invalid) {
    const { unit } = pending(fields);
    const refused = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, decisionTime, {
      ...unit.options,
      resolveHandleClaimKey: validKey,
    });
    assert.equal(refused.ok, false, name);
    assert.deepEqual(signedEvents(unit), [], name);
    assertClean(unit);
  }
});

test("a short write ending at the grant newline leaves a handle claim pending for a human retry", () => {
  const { unit } = pending();
  const layer = appendWriteLayer();
  setAppendWriteLayerForTests({
    ...layer,
    write(fd, data) {
      const boundary = data.indexOf(10) + 1;
      assert.ok(boundary > 0 && boundary < data.length);
      return layer.write(fd, data.subarray(0, boundary));
    },
  });
  try {
    const result = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, at(3), {
      ...unit.options, resolveHandleClaimKey: validKey,
    });
    assert.equal(result.ok, false);
  } finally {
    setAppendWriteLayerForTests(null);
  }
  assert.equal(signedEvents(unit).length, 1);
  assert.equal(requestState(records(unit), ACTION_KEY, at(4), null).state, "requested");
  const retry = decide(unit.logPath, ACTION_KEY, "grant", HUMAN, at(5), {
    ...unit.options, resolveHandleClaimKey: validKey,
  });
  assert.equal(retry.ok, true);
  assert.equal(requestState(records(unit), ACTION_KEY, at(6), null).state, "granted");
  assert.equal(signedEvents(unit).filter((r) => r.event === "grant.signed").length, 1);
  assertClean(unit);
});
