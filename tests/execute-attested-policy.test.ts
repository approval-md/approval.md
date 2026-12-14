/**
 * `approval run` decides under ONE read of the policy, and a token spends only
 * when those bytes are the latest attested policy.
 *
 * The non-manual path always required attestation. The token path now does as
 * well, on the same bytes the resolution and the spend read: a policy that is
 * missing, or edited and not re-attested, decides nothing on either path. A
 * policy a human re-attested after the grant is the policy in force, and the
 * token spends under it.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli/main.js", import.meta.url));

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-execute-attested-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;

function cli(args: string[], cwd: string): { code: number; json: Record<string, unknown> } {
  const env = { ...process.env };
  delete env["APPROVAL_HUMAN"];
  delete env["APPROVAL_AGENT"];
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd, encoding: "utf8", env });
  assert.equal(result.error, undefined);
  // `run` keeps stdout for the child it spawns and answers on stderr; the
  // other verbs answer on stdout. The last JSON line of either is the answer.
  let json: Record<string, unknown> = {};
  for (const stream of [result.stdout, result.stderr]) {
    const line = stream.trim().split("\n").pop() ?? "";
    if (!line.startsWith("{")) continue;
    try {
      json = JSON.parse(line) as Record<string, unknown>;
      break;
    } catch {
      continue;
    }
  }
  return { code: result.status ?? -1, json };
}

function errorCode(json: Record<string, unknown>): unknown {
  return (json["error"] as Record<string, unknown> | undefined)?.["code"];
}

/** A store with one granted manual action; returns its directory and token. */
function granted(): { dir: string; token: string; key: string } {
  counter += 1;
  const dir = join(scratch, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  assert.equal(cli(["init", "--json"], dir).code, 0);
  assert.equal(cli(["policy", "attest", "--as", "human:tester", "--json"], dir).code, 0);
  writeFileSync(join(dir, "payload.json"), JSON.stringify({ argv: ["node", "-e", "0"], cwd: dir }));
  const hashed = spawnSync(process.execPath, [CLI_ENTRY, "payload", "hash", "payload.json"], { cwd: dir, encoding: "utf8" });
  const hash = hashed.stdout.trim();
  assert.match(hash, /^[0-9a-f]{64}$/u);
  const key = `t${String(counter)}:a`;
  writeFileSync(
    join(dir, "task.md"),
    [
      "---",
      `id: t${String(counter)}`,
      "title: t",
      "status: In Progress",
      "approval:",
      '  origin: { app: t, created_by: "agent:tester" }',
      "  state: proposed",
      "  actions:",
      `    - { class: data.delete, summary: "Run it", reversible: true, est_cost_usd: "0", idempotency_key: "${key}", payload_hash: "${hash}" }`,
      "---",
      "x",
      "",
    ].join("\n"),
  );
  assert.equal(cli(["register", "task.md", "--as", "agent:tester", "--json"], dir).code, 0);
  assert.equal(cli(["request", `t${String(counter)}`, "--action", key, "--as", "agent:tester", "--json"], dir).code, 0);
  const grant = cli(["grant", key, "--as", "human:tester", "--json"], dir);
  assert.equal(grant.code, 0, JSON.stringify(grant.json));
  const token = JSON.stringify(grant.json).match(/"token":"([^"]+)"/u)?.[1];
  assert.ok(token !== undefined, JSON.stringify(grant.json));
  return { dir, token, key };
}

function run(dir: string, key: string, token: string): { code: number; json: Record<string, unknown> } {
  return cli(["run", key, "--token", token, "--as", "agent:tester", "--json", "--", "node", "-e", "0"], dir);
}

test("a token does not spend when the policy file is missing", () => {
  const { dir, token, key } = granted();
  renameSync(join(dir, "APPROVAL.md"), join(dir, "APPROVAL.md.away"));
  const result = run(dir, key, token);
  assert.notEqual(result.code, 0);
  assert.equal(errorCode(result.json), "policy-not-attested", JSON.stringify(result.json));
});

test("a token does not spend under an edit nobody attested, and spends once it is attested", () => {
  const { dir, token, key } = granted();
  appendFileSync(join(dir, "APPROVAL.md"), "\nAn edit after the grant.\n");
  const refused = run(dir, key, token);
  assert.equal(errorCode(refused.json), "policy-not-attested", JSON.stringify(refused.json));
  // The latest attestation is the policy in force, not the one at grant time.
  assert.equal(cli(["policy", "attest", "--as", "human:tester", "--json"], dir).code, 0);
  const spent = run(dir, key, token);
  assert.equal(spent.code, 0, JSON.stringify(spent.json));
});

test("the spend itself holds the token to the attested policy, whichever verb reaches it", () => {
  const missing = granted();
  renameSync(join(missing.dir, "APPROVAL.md"), join(missing.dir, "APPROVAL.md.away"));
  const refusedMissing = cli(["consume", missing.key, "--token", missing.token, "--as", "agent:tester", "--json"], missing.dir);
  assert.equal(errorCode(refusedMissing.json), "policy-not-attested", JSON.stringify(refusedMissing.json));

  const edited = granted();
  appendFileSync(join(edited.dir, "APPROVAL.md"), "\nAn edit after the grant.\n");
  const refusedEdit = cli(["consume", edited.key, "--token", edited.token, "--as", "agent:tester", "--json"], edited.dir);
  assert.equal(errorCode(refusedEdit.json), "policy-not-attested", JSON.stringify(refusedEdit.json));
});
