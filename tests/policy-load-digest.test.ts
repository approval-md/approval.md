/**
 * `loadPolicy`'s `bytesSha256` (APRV-553): the digest of the exact bytes the
 * load read and parsed, by the gate's rule (`policyBytesHash`), added to a
 * successful result and to nothing else.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { policyBytesHash, policyFileHash } from "../src/core/attest.js";
import { loadPolicy, loadPolicyText } from "../src/core/policy-load.js";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-policy-digest-")));

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const BLOCK = [
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
  "classes:",
  "  read.*:",
  "    autonomy: autonomous",
  "```",
  "",
].join("\n");

/** A policy whose prose holds a byte that is not UTF-8, so its text and its bytes hash differently. */
function bytesOf(): Buffer {
  return Buffer.concat([Buffer.from("# Policy\n\nA stray byte: ", "utf8"), Buffer.from([0xff]), Buffer.from("\n\n", "utf8"), Buffer.from(BLOCK, "utf8")]);
}

test("a successful load carries the SHA-256 of the bytes it read, the gate's digest for the same file", () => {
  const dir = join(scratch, "found");
  mkdirSync(dir);
  const bytes = bytesOf();
  writeFileSync(join(dir, "APPROVAL.md"), bytes);
  for (const loaded of [loadPolicy({ dir }), loadPolicy({ file: join(dir, "APPROVAL.md") })]) {
    assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.message);
    if (!loaded.ok) continue;
    assert.equal(loaded.bytesSha256, policyBytesHash(bytes));
    assert.equal(loaded.bytesSha256, policyFileHash(join(dir, "APPROVAL.md")));
    // Over the bytes, not the decoded text: the stray byte decodes to U+FFFD.
    assert.notEqual(loaded.bytesSha256, createHash("sha256").update(bytes.toString("utf8"), "utf8").digest("hex"));
  }
});

test("the digest is the only addition: the rest of the result is what loadPolicyText gives for the same text", () => {
  const dir = join(scratch, "same");
  mkdirSync(dir);
  writeFileSync(join(dir, "APPROVAL.md"), bytesOf());
  const path = join(dir, "APPROVAL.md");
  const loaded = loadPolicy({ file: path });
  const fromText = loadPolicyText(path, readFileSync(path, "utf8"));
  assert.equal(loaded.ok, true);
  assert.equal(fromText.ok, true);
  if (!loaded.ok || !fromText.ok) return;
  assert.equal("bytesSha256" in fromText, false, "loadPolicyText adds no digest");
  const { bytesSha256, ...rest } = loaded;
  assert.equal(typeof bytesSha256, "string");
  assert.deepEqual(rest, fromText);
});

test("a failed load carries no digest", () => {
  const dir = join(scratch, "broken");
  mkdirSync(dir);
  writeFileSync(join(dir, "APPROVAL.md"), "# Policy\n\nNo block here.\n", "utf8");
  const missing = loadPolicy({ file: join(dir, "absent.md") });
  const unblocked = loadPolicy({ dir });
  for (const loaded of [missing, unblocked]) {
    assert.equal(loaded.ok, false);
    assert.equal("bytesSha256" in loaded, false);
  }
});
