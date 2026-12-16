/**
 * The refusal-unions suite's version names its content.
 *
 * The suite's own description says that adding, removing, or renaming a code
 * is a breaking change, and `tests/conformance-regen.test.ts` deliberately does
 * not compare `vectors_version`: it only checks that the committed file is what
 * a regeneration writes. So a union could gain a code, be regenerated, and keep
 * its old number. This pin closes that: the content digest below belongs to
 * exactly one version, and a change to the unions has to choose a new number
 * (a major one, per conformance/README.md) and update both lines together.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SUITE = join(REPO_ROOT, "conformance", "vectors", "refusal-unions.v1.json");

/** The version and the SHA-256 of the suite with `vectors_version` removed. */
const PINNED = {
  version: "34.0.0",
  content: "2410b06f8e1a514d97dd74baf082be4f8af91c81a24285c501057badfb4e7bc2",
};

function suite(): { version: string; content: string; body: Record<string, unknown> } {
  const body = JSON.parse(readFileSync(SUITE, "utf8")) as Record<string, unknown>;
  const version = String(body["vectors_version"]);
  const copy = { ...body };
  delete copy["vectors_version"];
  return { version, content: createHash("sha256").update(JSON.stringify(copy)).digest("hex"), body };
}

test("the refusal unions' content and their vectors_version move together", () => {
  const { version, content } = suite();
  assert.equal(
    content === PINNED.content,
    version === PINNED.version,
    `refusal-unions.v1.json is at ${version} with content ${content}; the pin is ${PINNED.version} at ${PINNED.content}. A union changed without a new vectors_version, or the version moved without the unions: choose the number in scripts/regen-conformance-vectors.mjs, regenerate, and update this pin`,
  );
  assert.equal(version, PINNED.version);
});

test("the token union's attestation refusal is under the version that added it", () => {
  const { version, body } = suite();
  const vectors = body["vectors"] as Array<{ id: string; expect: { codes: string[] } }>;
  const token = vectors.find((vector) => vector.id === "union-token_refusal_codes");
  assert.ok(token !== undefined);
  assert.ok(token.expect.codes.includes("policy-not-attested"));
  assert.ok(Number(version.split(".")[0]) >= 34, `policy-not-attested is pinned under ${version}`);
});
