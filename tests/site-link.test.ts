/** APRV-561: an origin-bound site link exists only after a hidden human prompt. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  CHECKPOINT_ALG,
  CHECKPOINT_KEY_CREDENTIAL,
  signSiteLink,
  siteLinkMessage,
  type SiteLinkFields,
} from "../src/core/checkpoint.js";
import {
  normalizeSiteLinkCode,
  runSiteLink,
  SITE_LINK_REFUSAL_CODES,
  siteLinkOrigin,
  type SiteLinkDeps,
} from "../src/cli/site-link.js";
import type { Streams } from "../src/cli/main.js";
import type { Prompter, SecretRead } from "../src/cli/prompt.js";
import { DEFAULT_PASSPHRASE_ENV, setCredential } from "../src/core/vault.js";

interface Vector {
  fields: SiteLinkFields;
  message_utf8: string;
  message_base64: string;
  public_key_spki_base64: string;
  private_key_pkcs8_base64_test_only: string;
  key_sha256: string;
  signature_base64: string;
  code_as_typed: string;
}

const vector = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "approval-link-vector.json"), "utf8"),
) as Vector;
const scratch = mkdtempSync(join(tmpdir(), "approval-md-site-link-"));

after(() => rmSync(scratch, { recursive: true, force: true }));

function capture(): { streams: Streams; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
      out(text) { stdout += text; },
      err(text) { stderr += text; },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

function secretPrompter(secret: SecretRead | (() => SecretRead)): Prompter {
  return {
    readLine: () => null,
    readSecret: () => typeof secret === "function" ? secret() : secret,
    confirm: () => false,
  };
}

function invocation(label: string, typed: string, extra: string[] = []) {
  const dir = join(scratch, label);
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "log", "events.jsonl");
  const keyPath = join(dir, "site-link-test.pk8");
  writeFileSync(keyPath, `${vector.private_key_pkcs8_base64_test_only}\n`, { encoding: "utf8", mode: 0o600 });
  const output = capture();
  const deps: SiteLinkDeps = {
    prompter: secretPrompter({ ok: true, value: typed }),
    now: () => "2026-12-20T12:00:00.000Z",
  };
  const code = runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--key-file", keyPath, "--log", logPath, ...extra],
    output.streams,
    dir,
    deps,
  );
  let log = "";
  try { log = readFileSync(logPath, "utf8"); } catch { /* a refusal writes no log */ }
  return { code, out: output.out(), err: output.err(), log };
}

test("the shared message and signature are byte exact", () => {
  const message = siteLinkMessage(vector.fields);
  assert.equal(message.toString("utf8"), vector.message_utf8);
  assert.equal(message.toString("base64"), vector.message_base64);
  const signed = signSiteLink(vector.fields.origin, vector.fields.code, vector.private_key_pkcs8_base64_test_only);
  assert.deepEqual(signed, {
    alg: CHECKPOINT_ALG,
    key_sha256: vector.key_sha256,
    publicKey: vector.public_key_spki_base64,
    signature: vector.signature_base64,
  });
  assert.throws(() => siteLinkMessage({ ...vector.fields, extra: "not on the wire" }));
  const { origin, ...rest } = vector.fields;
  assert.throws(() => siteLinkMessage({ __proto__: { origin }, ...rest, extra: "wrong field" }));
  assert.equal(signSiteLink("http://zzz.bot", vector.fields.code, vector.private_key_pkcs8_base64_test_only), null);
});

test("origins are exact HTTPS authorities and IDNs serialize to ASCII", () => {
  assert.equal(siteLinkOrigin("zzz.bot"), "https://zzz.bot");
  assert.equal(siteLinkOrigin("zzz.bot:8443"), "https://zzz.bot:8443");
  assert.equal(siteLinkOrigin("https://zzz.bot:8443"), "https://zzz.bot:8443");
  assert.equal(siteLinkOrigin("münich.example"), "https://xn--mnich-kva.example");
  for (const bad of [
    "http://zzz.bot", "https://zzz.bot/path", "https://zzz.bot/", "https://user@zzz.bot",
    "https://zzz.bot?q=1", "https://zzz.bot#part", "ftp://zzz.bot", "zzz.bot/path",
    "zzz.bot:", "zzz.bot.", "zzz..bot", ".zzz.bot", `${"a".repeat(64)}.example`, `${"abc.".repeat(63)}example`,
    "zzz\\.bot", "my_site.example", "zzz.bot\u0000", "zzz.bot\u007f", " zzz.bot",
  ]) assert.equal(siteLinkOrigin(bad), null, bad);
});

test("a one-time code is not a site name", () => {
  for (const typed of [vector.code_as_typed, vector.fields.code, `https://${vector.code_as_typed}`, `${vector.fields.code}:8443`]) {
    assert.equal(siteLinkOrigin(typed), null);
    const output = capture();
    let reads = 0;
    const prompter = secretPrompter(() => {
      reads += 1;
      return { ok: true, value: vector.code_as_typed };
    });
    assert.equal(runSiteLink([typed, "--as", "human:carter"], output.streams, scratch, { prompter }), 2);
    assert.equal(reads, 0);
    assert.match(output.err(), /link-invalid-origin/u);
    assert.equal(`${output.out()}${output.err()}`.toUpperCase().includes(vector.code_as_typed.toUpperCase()), false);
  }
  assert.equal(siteLinkOrigin(`${vector.fields.code}.example`), `https://${vector.fields.code.toLowerCase()}.example`);
});

test("the prompt needs a terminal for both input and output", () => {
  const real = [process.stdin, process.stdout].map((stream) => ({ stream, prior: Object.getOwnPropertyDescriptor(stream, "isTTY") }));
  try {
    for (const [input, screen] of [[true, false], [false, true], [false, false]]) {
      Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: input });
      Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: screen });
      const output = capture();
      assert.equal(runSiteLink(["zzz.bot", "--as", "human:carter"], output.streams, scratch), 2);
      assert.match(output.err(), /link-terminal-required/u);
      assert.equal(output.out(), "");
    }
  } finally {
    for (const { stream, prior } of real) {
      if (prior === undefined) delete (stream as { isTTY?: boolean }).isTTY;
      else Object.defineProperty(stream, "isTTY", prior);
    }
  }
});

test("the refusal vocabulary is frozen and distinct", () => {
  assert.deepEqual(SITE_LINK_REFUSAL_CODES, [
    "link-invalid-arguments", "link-invalid-origin", "link-actor-invalid",
    "link-terminal-required", "link-code-aborted", "link-code-unreadable",
    "link-code-invalid", "link-key-unavailable", "link-key-unusable", "link-append-failed",
  ]);
  assert.equal(new Set(SITE_LINK_REFUSAL_CODES).size, SITE_LINK_REFUSAL_CODES.length);
});

test("code normalization removes only hyphens and whitespace", () => {
  assert.equal(normalizeSiteLinkCode(vector.code_as_typed), vector.fields.code);
  assert.equal(normalizeSiteLinkCode("K7QM 2XTD\n9FHA"), vector.fields.code);
  for (const bad of ["K7QM2XTD9FHI", "K7QM2XTD9FH1A", "K7QM_2XTD_9FHA", "K7QM2XTD9FH"])
    assert.equal(normalizeSiteLinkCode(bad), null, bad);
});

test("a terminal human appends public evidence and prints only carrier fields", () => {
  const result = invocation("success", vector.code_as_typed);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^origin https:\/\/zzz\.bot\n/u);
  assert.ok(result.out.includes(`publicKey ${vector.public_key_spki_base64}`));
  assert.ok(result.out.includes(`signature ${vector.signature_base64}`));
  const record = JSON.parse(result.log.trim()) as { actor: string; event: string; payload: Record<string, unknown> };
  assert.equal(record.actor, "human:carter");
  assert.equal(record.event, "link.signed");
  assert.deepEqual(record.payload, {
    origin: vector.fields.origin,
    alg: CHECKPOINT_ALG,
    key_sha256: vector.key_sha256,
    signature: vector.signature_base64,
  });
  for (const secret of [vector.code_as_typed, vector.fields.code])
    assert.equal(`${result.out}${result.err}${result.log}`.includes(secret), false);
});

test("a pipe, agent actor and unsafe host refuse before reading the secret", () => {
  const output = capture();
  let reads = 0;
  const prompter = secretPrompter(() => {
    reads += 1;
    return { ok: true, value: vector.code_as_typed };
  });
  assert.equal(runSiteLink(["zzz.bot", "--as", "human:carter"], output.streams, scratch, { prompter: null }), 2);
  assert.equal(runSiteLink(["zzz.bot", "--as", "agent:requester"], output.streams, scratch, { prompter }), 2);
  assert.equal(runSiteLink(["zzz.bot", "--as", ""], output.streams, scratch, { prompter }), 2);
  assert.equal(runSiteLink(["http://zzz.bot", "--as", "human:carter"], output.streams, scratch, { prompter }), 2);
  assert.equal(runSiteLink(["https://zzz.bot/path", "--as", "human:carter"], output.streams, scratch, { prompter }), 2);
  assert.equal(reads, 0);
  assert.match(output.err(), /link-terminal-required/u);
  assert.match(output.err(), /link-actor-invalid/u);
  assert.match(output.err(), /link-invalid-origin/u);
  assert.equal(output.err().includes("agent:requester"), false);
});

test("malformed, exceptional and flag input errors disclose no input", () => {
  const malformed = invocation("malformed", "K7QM-2XTD-9FHI");
  assert.equal(malformed.code, 2);
  assert.equal(malformed.log, "");
  assert.equal(`${malformed.out}${malformed.err}`.includes("K7QM"), false);
  assert.match(malformed.err, /link-code-invalid/u);

  const output = capture();
  const thrown = "K7QM-2XTD-9FHA must stay secret";
  const code = runSiteLink(["zzz.bot", "--as", "human:carter"], output.streams, scratch, {
    prompter: secretPrompter(() => { throw new Error(thrown); }),
  });
  assert.equal(code, 4);
  assert.equal(`${output.out()}${output.err()}`.includes(thrown), false);
  assert.match(output.err(), /link-code-unreadable/u);

  const badFlag = capture();
  assert.equal(runSiteLink(["zzz.bot", "--code=K7QM-2XTD-9FHA"], badFlag.streams, scratch), 2);
  assert.equal(`${badFlag.out()}${badFlag.err()}`.includes("K7QM"), false);
  assert.match(badFlag.err(), /link-invalid-arguments/u);
});

test("an unreadable key appends nothing and the vault is the default key source", () => {
  const missingDir = join(scratch, "missing-key");
  mkdirSync(missingDir, { recursive: true });
  const missingLog = join(missingDir, "log", "events.jsonl");
  const missing = capture();
  const missingCode = runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--key-file", join(missingDir, "absent.pk8"), "--log", missingLog],
    missing.streams,
    missingDir,
    { prompter: secretPrompter({ ok: true, value: vector.code_as_typed }) },
  );
  assert.equal(missingCode, 4);
  assert.match(missing.err(), /link-key-unavailable/u);
  assert.equal(`${missing.out()}${missing.err()}`.includes(vector.fields.code), false);
  assert.throws(() => readFileSync(missingLog));

  const vaultDir = join(scratch, "vault");
  const vaultLog = join(vaultDir, "log", "events.jsonl");
  const vaultPath = join(vaultDir, "vault.enc");
  const passphrase = "synthetic-site-link-passphrase";
  const stored = setCredential(vaultPath, passphrase, CHECKPOINT_KEY_CREDENTIAL, vector.private_key_pkcs8_base64_test_only);
  assert.equal(stored.ok, true, stored.ok ? "" : stored.message);
  const linked = capture();
  const code = runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--vault", vaultPath, "--log", vaultLog],
    linked.streams,
    vaultDir,
    {
      prompter: secretPrompter({ ok: true, value: vector.code_as_typed }),
      env: { [DEFAULT_PASSPHRASE_ENV]: passphrase },
      now: () => "2026-12-20T12:01:00.000Z",
    },
  );
  assert.equal(code, 0, linked.err());
  assert.ok(linked.out().includes(vector.signature_base64));
  assert.equal(readFileSync(vaultLog, "utf8").includes(vector.fields.code), false);
});

test("abort, unusable key and append failures keep distinct machine codes", () => {
  const aborted = capture();
  assert.equal(runSiteLink(["zzz.bot", "--as", "human:carter"], aborted.streams, scratch, {
    prompter: secretPrompter({ ok: false, reason: "aborted" }),
  }), 2);
  assert.match(aborted.err(), /link-code-aborted/u);

  const dir = join(scratch, "distinct-refusals");
  mkdirSync(dir, { recursive: true });
  const badKey = join(dir, "bad.pk8");
  writeFileSync(badKey, "not-a-private-key\n", "utf8");
  const unusable = capture();
  assert.equal(runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--key-file", badKey, "--log", join(dir, "unusable.jsonl")],
    unusable.streams,
    dir,
    { prompter: secretPrompter({ ok: true, value: vector.code_as_typed }) },
  ), 4);
  assert.match(unusable.err(), /link-key-unusable/u);

  const keyPath = join(dir, "valid.pk8");
  writeFileSync(keyPath, vector.private_key_pkcs8_base64_test_only, "utf8");
  const logAsDirectory = join(dir, "log-is-directory");
  mkdirSync(logAsDirectory);
  const append = capture();
  assert.equal(runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--key-file", keyPath, "--log", logAsDirectory],
    append.streams,
    dir,
    { prompter: secretPrompter({ ok: true, value: vector.code_as_typed }) },
  ), 4);
  assert.match(append.err(), /link-append-failed \(io\)/u);

  const tornPath = join(dir, "torn.jsonl");
  writeFileSync(tornPath, "not-json", "utf8");
  const torn = capture();
  assert.equal(runSiteLink(
    ["zzz.bot", "--as", "human:carter", "--key-file", keyPath, "--log", tornPath],
    torn.streams,
    dir,
    { prompter: secretPrompter({ ok: true, value: vector.code_as_typed }) },
  ), 3);
  assert.match(torn.err(), /link-append-failed \(corrupt-tail\)/u);
});
