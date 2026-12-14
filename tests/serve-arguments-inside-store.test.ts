/**
 * Store confinement reads every segment of a path that does not exist yet,
 * including one that sits directly under the filesystem root.
 */

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { VERB_REGISTRY, verbLabel } from "../src/cli/verb-registry.js";
import { checkVerbArguments } from "../src/serve/arguments.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "aprv-inside-store-")));
after(() => rmSync(root, { recursive: true, force: true }));

const request = VERB_REGISTRY.find((spec) => verbLabel(spec) === "request");

test("a missing first segment under / is read whole, so it cannot land inside the store", () => {
  assert.ok(request !== undefined);
  // `/X<root without its leading slash>/f` names a directory under `/` that
  // does not exist, and is therefore outside the store.
  const outside = `/X${root.slice(1)}/f`;
  const refused = checkVerbArguments(request, { flags: { "--payload": outside } }, root, root, "tenant");
  assert.equal(refused.ok, false, outside);
  assert.equal(refused.ok ? "" : refused.code, "serve-path-outside-store");

  const inside = checkVerbArguments(request, { flags: { "--payload": join(root, "new", "f") } }, root, root, "tenant");
  assert.equal(inside.ok, true);
});
