/**
 * The protected-path guard (APRV-151).
 *
 * Every log in this suite is built through the REAL append path — `core/attest`
 * for the attestation, `core/gate`'s `register`/`request`/`decide` for the
 * grants, `core/payload-store` for the bound bytes — and read back through the
 * real verifier. Nothing here hand-writes a jsonl line, which is the same rule
 * the rest of the suite keeps: a guard proved against a fabricated log has been
 * proved against nothing, and this one exists precisely because the log is the
 * only witness left when a session's hook does not fire.
 *
 * What is asserted: each of the three evidence verdicts, the two fail-closed
 * log codes, the no-evidence failure and the ordering rule its message has to
 * carry, and the exemption that keeps a records / log-advance pull request from
 * tripping on the evidence it is carrying.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  appendAttestation,
  appendOrganAttestation,
  appendPathSignOff,
} from "../src/core/attest.js";
import {
  executeThroughAdapter,
  type Adapter,
  type JsonValue,
} from "../src/adapters/contract.js";
import {
  consumeHarnessGrant,
  decide,
  register,
  request,
  startHarnessExecution,
} from "../src/core/gate.js";
import type { EventRecord } from "../src/core/log.js";
import { payloadHash } from "../src/core/payload.js";
import {
  EXACT_REPLAY_MAX_CANDIDATES,
  EXACT_REPLAY_MAX_EXAMINED_BYTES,
  evaluateProtectedPaths,
  isGuardedPath,
  renderGuardReport,
  type GuardInput,
  type LogWindow,
} from "../src/core/protected-path-guard.js";
import { verifyWithRecords } from "../src/core/verify.js";
import { at, fixedClock, newScenario, scratchRoot, type Scenario } from "./scenario.js";

const HUMAN = "human:carter";
const AGENT = "agent:claude-code";

/**
 * The checkout a granted command ran in. Command attribution anchors the
 * write to it (APRV-202): a granted `cp` into a scratch copy of SPEC.md is a
 * grant for that copy, and this repository's file is somewhere else.
 */
const CHECKOUT = "/Users/carter/dev/approval-md";

/** A policy that makes `policy.edit` manual and widens the protected set. */
const POLICY = [
  "# Policy",
  "",
  "```yaml approval-policy",
  'version: "0.1"',
  "defaults:",
  "  autonomy: manual",
  '  approval_ttl: "1h"',
  "  on_expiry: reject",
  "policy:",
  "  protected_paths:",
  "    - SPEC.md",
  "classes:",
  "  read.*:",
  "    autonomy: autonomous",
  "  policy.edit:",
  "    autonomy: manual",
  "```",
  "",
].join("\n");

const WINDOW: LogWindow = {
  firstSeq: 1,
  lastSeq: 9,
  firstTs: at(0),
  lastTs: at(9),
  base: "aaaaaaaaaaaa",
  head: "bbbbbbbbbbbb",
};

/** The payload material the hook binds for a file-tool edit (APRV-124). */
function fileMaterial(
  file: string,
  before = "old",
  after = "new",
): Record<string, unknown> {
  return {
    tool: "Edit",
    rule: "protected path",
    file,
    before,
    after,
  };
}

/** The material a Write binds: the whole intended file (APRV-124). */
function writeMaterial(file: string, content: string): Record<string, unknown> {
  return { tool: "Write", rule: "protected path", file, content };
}

/** The payload material the hook binds for a shell command. */
function commandMaterial(command: string): Record<string, unknown> {
  return { command, cwd: CHECKOUT };
}

interface World {
  unit: Scenario;
  /** Bound material by hash, standing in for the committed payload store. */
  store: Map<string, unknown>;
}

const UNATTENDED_POLICY = POLICY.replace(
  "policy:\n  protected_paths:\n    - SPEC.md",
  "protected_paths:\n  - SPEC.md",
).replace("  policy.edit:\n    autonomy: manual", "  policy.edit:\n    autonomy: autonomous");

/** A scenario with the policy attested, ready for evidence records. */
function world(root: string, policy = POLICY): World {
  const unit = newScenario(root, policy);
  const attested = appendAttestation(unit.logPath, unit.policyPath, HUMAN, {
    clock: fixedClock(at(0)),
  });
  assert.equal(attested.ok, true, "attestation append failed");
  return { unit, store: new Map() };
}

/** Register exact file material through the real gate writer. */
function registerEdit(
  world: World,
  key: string,
  material: unknown,
  minute: number,
  overrides: { task?: string; cls?: string } = {},
): { task: string; actionKey: string; cls: string; hash: string } {
  const hash = payloadHash(material);
  const task = overrides.task ?? `hook:${key}`;
  const actionKey = `${task}:policy.edit`;
  const cls = overrides.cls ?? "policy.edit";
  const registered = register(
    world.unit.logPath,
    {
      task,
      envelope: {
        origin: { app: "claude-code", created_by: AGENT },
        state: "proposed",
        actions: [{
          class: cls,
          summary: `Edit ${key}`,
          reversible: true,
          est_cost_usd: "0",
          idempotency_key: actionKey,
          payload_hash: hash,
        }],
      },
    },
    AGENT,
    { ...world.unit.options, clock: fixedClock(at(minute)) },
  );
  assert.equal(registered.ok, true, registered.ok ? "" : registered.message);
  world.store.set(hash, material);
  return { task, actionKey, cls, hash };
}

/** Register and record a genuine policy-authorized harness start. */
function authorizeEdit(
  world: World,
  key: string,
  material: unknown,
  minute: number,
  overrides: {
    task?: string;
    startTask?: string;
    cls?: string;
    startCls?: string;
    startHash?: string;
  } = {},
): EventRecord {
  const binding = registerEdit(world, key, material, minute, overrides);
  const started = startHarnessExecution(
    world.unit.logPath,
    {
      task: overrides.startTask ?? binding.task,
      actionKey: binding.actionKey,
      cls: overrides.startCls ?? binding.cls,
      payload_hash: overrides.startHash ?? binding.hash,
      est_cost_usd: "0",
    },
    AGENT,
    { ...world.unit.options, clock: fixedClock(at(minute + 1)) },
  );
  assert.equal(started.ok, true, JSON.stringify(started));
  if (!started.ok) throw new Error("unreachable");
  return started.record;
}

/** Replace and attest the scenario policy, as a real policy transition. */
function attestPolicy(world: World, policy: string, minute: number): void {
  writeFileSync(world.unit.policyPath, policy, "utf8");
  const attested = appendAttestation(world.unit.logPath, world.unit.policyPath, HUMAN, {
    ...world.unit.options,
    clock: fixedClock(at(minute)),
  });
  assert.equal(attested.ok, true, JSON.stringify(attested));
}

/**
 * Register, request and grant one `policy.edit` action bound to `material`,
 * entirely through the gate. Returns the grant record.
 */
function grantEdit(
  world: World,
  key: string,
  material: unknown,
  minute: number,
  cls = "policy.edit",
): EventRecord {
  const hash = payloadHash(material);
  const task = `hook:${key}`;
  const actionKey = `${task}:policy.edit`;

  const registered = register(
    world.unit.logPath,
    {
      task,
      envelope: {
        origin: { app: "claude-code", created_by: AGENT },
        state: "proposed",
        actions: [
          {
            class: cls,
            summary: `Edit ${key}`,
            reversible: true,
            est_cost_usd: "0",
            idempotency_key: actionKey,
            payload_hash: hash,
          },
        ],
      },
    },
    AGENT,
    { ...world.unit.options, clock: fixedClock(at(minute)) },
  );
  assert.equal(registered.ok, true, registered.ok ? "" : registered.message);

  const requested = request(
    world.unit.logPath,
    {
      task,
      actionKey,
      cls,
      est_cost_usd: "0",
      summary: `Edit ${key}`,
      payload_hash: hash,
      payload: { value: material },
      execution: "harness",
    },
    AGENT,
    { ...world.unit.options, clock: fixedClock(at(minute)) },
  );
  assert.equal(requested.ok, true, JSON.stringify(requested));

  const granted = decide(world.unit.logPath, actionKey, "grant", HUMAN, {
    ...world.unit.options,
    clock: fixedClock(at(minute + 1)),
  });
  assert.equal(granted.ok, true, JSON.stringify(granted));
  if (!granted.ok) throw new Error("unreachable");

  world.store.set(hash, material);
  return granted.record;
}

/**
 * Spend a grant the way the hook does, appending the `execution.started` a
 * command grant is attributed through (APRV-202). Through `core/gate.ts`, so
 * the record is the real one rather than a shape a test invented.
 */
function spendGrant(world: World, key: string, material: unknown, minute: number): EventRecord {
  const actionKey = `hook:${key}:policy.edit`;
  const spent = consumeHarnessGrant(world.unit.logPath, actionKey, AGENT, {
    ...world.unit.options,
    clock: fixedClock(at(minute)),
    presentedPayloadHash: payloadHash(material),
  });
  assert.equal(spent.ok, true, JSON.stringify(spent));
  if (!spent.ok) throw new Error("unreachable");
  return spent.record;
}

/** A granted command that was granted AND run: the shape PR #187 has. */
function grantAndRunCommand(
  world: World,
  key: string,
  command: string,
  minute: number,
): EventRecord {
  const material = commandMaterial(command);
  const grant = grantEdit(world, key, material, minute);
  spendGrant(world, key, material, minute + 2);
  return grant;
}

/** The verified records of a scenario's log, exactly as the guard demands them. */
function verified(unit: Scenario): EventRecord[] {
  const outcome = verifyWithRecords(unit.logPath);
  assert.equal(outcome.result.status, "clean", JSON.stringify(outcome.result));
  return outcome.records;
}

function inputFor(
  world: World,
  changedPaths: readonly string[],
  overrides: Partial<GuardInput> = {},
): GuardInput {
  return {
    changedPaths,
    records: verified(world.unit),
    logStatus: "ok",
    policyProtectedPaths: ["SPEC.md"],
    policySha256AtHead: null,
    policyPath: "APPROVAL.md",
    payloadFor: (hash) => world.store.get(hash) ?? null,
    // The change itself, which is what coverage is asked about (APRV-202). The
    // default is exactly the edit `fileMaterial` binds: one line out, one line
    // in. Every suite that cares about the diff overrides it.
    blobsFor: () => ({ base: "old\n", head: "new\n" }),
    // The commit that changed the path lands a minute after the grant, which is
    // the ordinary order; the staleness suite overrides it.
    changeTsFor: () => at(3),
    window: WINDOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// what counts as guarded
// ---------------------------------------------------------------------------

test("the guarded set is the hook's protected set minus the daemon's own append surface", () => {
  const extra = ["SPEC.md"];
  for (const path of [
    "SPEC.md",
    "APPROVAL.md",
    "CLAUDE.md",
    "AGENTS.md",
    ".github/workflows/ci.yml",
    ".claude/settings.json",
    ".approval/vault.enc",
  ]) {
    assert.equal(isGuardedPath(path, extra), true, `${path} should be guarded`);
  }
  // The evidence a records pull request carries is not a protected write.
  for (const path of [
    ".approval/log/events.jsonl",
    ".approval/payloads/" + "a".repeat(64) + ".json",
    ".approval/QUEUE.md",
  ]) {
    assert.equal(isGuardedPath(path, extra), false, `${path} should be exempt`);
  }
  // And nothing outside the protected set is dragged in.
  for (const path of ["src/core/gate.ts", "tests/gate.test.ts", "README.md"]) {
    assert.equal(isGuardedPath(path, extra), false, `${path} should be ordinary`);
  }
});

test("a change touching no protected path passes with nothing to check", () => {
  const { root, cleanup } = scratchRoot("guard-clean");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(inputFor(unit, ["src/core/gate.ts", "README.md"]));
    assert.equal(report.ok, true);
    assert.equal(report.findings.length, 0);
    assert.match(renderGuardReport(report), /no protected paths changed/u);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// evidence
// ---------------------------------------------------------------------------

test("a file-tool grant naming the path is path-level evidence", () => {
  const { root, cleanup } = scratchRoot("guard-file");
  try {
    const unit = world(root);
    const grant = grantEdit(
      unit,
      "one",
      fileMaterial("/Users/carter/dev/approval-md/.claude/worktrees/aprv-145-land/SPEC.md"),
      1,
    );

    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    const [finding] = report.findings;
    assert.equal(finding?.evidence, "granted-file");
    assert.equal(finding?.seq, grant.seq);
    assert.equal(finding?.actor, HUMAN);
  } finally {
    cleanup();
  }
});

test("an unattended policy-authorized Edit or Write covers its exact change", () => {
  const { root, cleanup } = scratchRoot("guard-policy-authorized");
  try {
    for (const [key, material] of [
      ["edit", fileMaterial("SPEC.md")],
      ["write", writeMaterial("SPEC.md", "new\n")],
    ] as const) {
      const unit = world(join(root, key), UNATTENDED_POLICY);
      const start = authorizeEdit(unit, key, material, 1);
      const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
      assert.equal(report.ok, true, JSON.stringify(report.findings));
      assert.equal(report.findings[0]?.evidence, "policy-authorized-file");
      assert.equal(report.findings[0]?.seq, start.seq);
      assert.match(report.findings[0]?.detail ?? "", /authorized by policy for execution/u);
    }
  } finally {
    cleanup();
  }
});

test("a real core adapter start is policy-authorized exact-file evidence", async () => {
  const { root, cleanup } = scratchRoot("guard-policy-adapter");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    // This is the minimal shape emitted by the real file adapter. `rule` is
    // optional metadata and cannot be required for runtime authorization.
    const material = { tool: "Edit", file: "SPEC.md", before: "old", after: "new" };
    const binding = registerEdit(unit, "adapter", material, 1);
    const adapter: Adapter = {
      name: "guard-test",
      classes: ["policy.edit"],
      act: () => ({ ok: true }),
    };
    const result = await executeThroughAdapter(
      adapter,
      {
        logPath: unit.unit.logPath,
        actionKey: binding.actionKey,
        payload: material as JsonValue,
        actor: AGENT,
      },
      { ...unit.unit.options, clock: fixedClock(at(2)) },
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => at(3) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "policy-authorized-file");
  } finally {
    cleanup();
  }
});

test("a pending or rejected human request cannot become policy-authorized evidence", () => {
  const { root, cleanup } = scratchRoot("guard-policy-requested");
  try {
    for (const decision of ["pending", "rejected"] as const) {
      const unit = world(join(root, decision), POLICY);
      const material = fileMaterial("SPEC.md");
      const binding = registerEdit(unit, decision, material, 1);
      const requested = request(
        unit.unit.logPath,
        {
          task: binding.task,
          actionKey: binding.actionKey,
          cls: binding.cls,
          est_cost_usd: "0",
          summary: `Edit ${decision}`,
          payload_hash: binding.hash,
          payload: { value: material },
          execution: "harness",
        },
        AGENT,
        { ...unit.unit.options, clock: fixedClock(at(2)) },
      );
      assert.equal(requested.ok, true, JSON.stringify(requested));
      if (decision === "rejected") {
        const rejected = decide(unit.unit.logPath, binding.actionKey, "reject", HUMAN, {
          ...unit.unit.options,
          clock: fixedClock(at(3)),
        });
        assert.equal(rejected.ok, true, JSON.stringify(rejected));
      }
      attestPolicy(unit, UNATTENDED_POLICY, decision === "rejected" ? 4 : 3);
      const started = startHarnessExecution(
        unit.unit.logPath,
        {
          task: binding.task,
          actionKey: binding.actionKey,
          cls: binding.cls,
          payload_hash: binding.hash,
        },
        AGENT,
        {
          ...unit.unit.options,
          clock: fixedClock(at(decision === "rejected" ? 5 : 4)),
        },
      );
      assert.equal(started.ok, true, JSON.stringify(started));
      const report = evaluateProtectedPaths(
        inputFor(unit, ["SPEC.md"], {
          changeTsFor: () => at(decision === "rejected" ? 6 : 5),
        }),
      );
      assert.equal(report.ok, false, `${decision}: ${JSON.stringify(report.findings)}`);
      assert.equal(report.findings[0]?.code, "no-evidence");
    }
  } finally {
    cleanup();
  }
});

test("policy-authorized evidence requires the preceding registration task and payload hash", () => {
  const { root, cleanup } = scratchRoot("guard-policy-binding");
  try {
    const wrongTask = world(join(root, "task"), UNATTENDED_POLICY);
    authorizeEdit(wrongTask, "task", fileMaterial("SPEC.md"), 1, {
      startTask: "hook:some-other-task",
    });
    assert.equal(evaluateProtectedPaths(inputFor(wrongTask, ["SPEC.md"])).ok, false);

    const wrongHash = world(join(root, "hash"), UNATTENDED_POLICY);
    authorizeEdit(wrongHash, "hash", fileMaterial("SPEC.md"), 1, {
      startHash: payloadHash(fileMaterial("SPEC.md", "old", "other")),
    });
    assert.equal(evaluateProtectedPaths(inputFor(wrongHash, ["SPEC.md"])).ok, false);

    const wrongStoredBytes = world(join(root, "store"), UNATTENDED_POLICY);
    const original = fileMaterial("SPEC.md");
    authorizeEdit(wrongStoredBytes, "store", original, 1);
    wrongStoredBytes.store.set(payloadHash(original), fileMaterial("SPEC.md", "old", "other"));
    assert.equal(evaluateProtectedPaths(inputFor(wrongStoredBytes, ["SPEC.md"])).ok, false);
  } finally {
    cleanup();
  }
});

test("a later registration cannot backfill an earlier unattended start", () => {
  const { root, cleanup } = scratchRoot("guard-policy-post-registration");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    const material = fileMaterial("SPEC.md");
    const hash = payloadHash(material);
    const task = "hook:post-registration";
    const actionKey = `${task}:policy.edit`;
    const started = startHarnessExecution(
      unit.unit.logPath,
      { task, actionKey, cls: "policy.edit", payload_hash: hash },
      AGENT,
      { ...unit.unit.options, clock: fixedClock(at(1)) },
    );
    assert.equal(started.ok, true, JSON.stringify(started));
    registerEdit(unit, "post-registration", material, 2, { task });
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => at(3) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
  } finally {
    cleanup();
  }
});

test("policy-authorized evidence requires the path's exact routed class", () => {
  const { root, cleanup } = scratchRoot("guard-policy-route");
  try {
    const routedPolicy = UNATTENDED_POLICY.replace(
      "  - SPEC.md",
      "  - path: SPEC.md\n    class: policy.edit.spec",
    ).replace(
      "  policy.edit:\n    autonomy: autonomous",
      "  policy.edit:\n    autonomy: autonomous\n  policy.edit.docs:\n    autonomy: autonomous\n  policy.edit.spec:\n    autonomy: autonomous",
    );
    const unit = world(root, routedPolicy);
    authorizeEdit(unit, "wrong-route", fileMaterial("SPEC.md"), 1, {
      cls: "policy.edit.docs",
    });
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        policyProtectedPaths: [{ path: "SPEC.md", class: "policy.edit.spec" }],
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");

    const classMismatch = world(join(root, "registration-mismatch"), routedPolicy);
    authorizeEdit(classMismatch, "class-mismatch", fileMaterial("SPEC.md"), 1, {
      cls: "policy.edit.docs",
      startCls: "policy.edit.spec",
    });
    const mismatch = evaluateProtectedPaths(
      inputFor(classMismatch, ["SPEC.md"], {
        policyProtectedPaths: [{ path: "SPEC.md", class: "policy.edit.spec" }],
      }),
    );
    assert.equal(mismatch.ok, false, JSON.stringify(mismatch.findings));

    const ambiguous = world(join(root, "ambiguous-route"), routedPolicy);
    authorizeEdit(ambiguous, "ambiguous", fileMaterial("SPEC.md"), 1, {
      cls: "policy.edit.docs",
    });
    const ambiguousReport = evaluateProtectedPaths(
      inputFor(ambiguous, ["SPEC.md"], {
        policyProtectedPaths: [
          { path: "SPEC.md", class: "policy.edit.docs" },
          { path: "SPEC.md", class: "policy.edit.spec" },
        ],
      }),
    );
    assert.equal(ambiguousReport.ok, false, JSON.stringify(ambiguousReport.findings));

    const differentDepth = world(join(root, "different-depth-route"), routedPolicy);
    authorizeEdit(differentDepth, "different-depth", fileMaterial("dir/SPEC.md"), 1, {
      cls: "policy.edit.spec",
    });
    const differentDepthReport = evaluateProtectedPaths(
      inputFor(differentDepth, ["dir/SPEC.md"], {
        policyProtectedPaths: [
          "SPEC.md",
          { path: "dir/SPEC.md", class: "policy.edit.spec" },
        ],
      }),
    );
    assert.equal(differentDepthReport.ok, false, JSON.stringify(differentDepthReport.findings));
  } finally {
    cleanup();
  }
});

test("policy-authorized evidence must precede and closely match the changed commit", () => {
  const { root, cleanup } = scratchRoot("guard-policy-time");
  try {
    const posthoc = world(join(root, "posthoc"), UNATTENDED_POLICY);
    authorizeEdit(posthoc, "posthoc", fileMaterial("SPEC.md"), 1);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(posthoc, ["SPEC.md"], { changeTsFor: () => at(1) }),
      ).ok,
      false,
    );

    const stale = world(join(root, "stale"), UNATTENDED_POLICY);
    authorizeEdit(stale, "stale", fileMaterial("SPEC.md"), 1);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(stale, ["SPEC.md"], { changeTsFor: () => at(8 * 24 * 60) }),
      ).ok,
      false,
    );

    const undated = world(join(root, "undated"), UNATTENDED_POLICY);
    authorizeEdit(undated, "undated", fileMaterial("SPEC.md"), 1);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(undated, ["SPEC.md"], { changeTsFor: () => null }),
      ).ok,
      false,
    );
  } finally {
    cleanup();
  }
});

test("an amended commit's two dates are asked different questions (APRV-339)", () => {
  const { root, cleanup } = scratchRoot("guard-amended-anchor");
  try {
    // `git commit --amend` keeps the first author date and moves the committer
    // date, so an edit folded into the amend sits BETWEEN them. PR #393's
    // shape: commit c03cbb8 authored 23:06:44, committed 23:08:22, and the
    // unattended start that wrote the change at 23:07:58.
    const folded = world(join(root, "folded"), UNATTENDED_POLICY);
    authorizeEdit(folded, "folded", fileMaterial("SPEC.md"), 1);
    const credited = evaluateProtectedPaths(
      inputFor(folded, ["SPEC.md"], {
        changeTsFor: () => ({ author: at(1), committer: at(4) }),
      }),
    );
    assert.equal(credited.ok, true, JSON.stringify(credited.findings));
    assert.equal(credited.findings[0]?.evidence, "policy-authorized-file");
    assert.match(
      credited.findings[0]?.detail ?? "",
      /authored .*, committed /u,
      "the finding names both dates when they differ",
    );
    // The same log against the author date alone: the start at at(2) reads as
    // after the change, which is the refusal APRV-339 removes.
    assert.equal(
      evaluateProtectedPaths(inputFor(folded, ["SPEC.md"], { changeTsFor: () => at(1) })).ok,
      false,
    );

    // After the committer date is still post-hoc. Those bytes were committed
    // before this record existed, so it did not write them.
    const after = world(join(root, "after"), UNATTENDED_POLICY);
    authorizeEdit(after, "after", fileMaterial("SPEC.md"), 5);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(after, ["SPEC.md"], {
          changeTsFor: () => ({ author: at(1), committer: at(4) }),
        }),
      ).ok,
      false,
    );

    // Staleness is still measured from the author date, which a rebase does not
    // move: a start eight days before it is about some earlier edit.
    const stale = world(join(root, "stale"), UNATTENDED_POLICY);
    authorizeEdit(stale, "stale", fileMaterial("SPEC.md"), 1);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(stale, ["SPEC.md"], {
          changeTsFor: () => ({ author: at(8 * 24 * 60), committer: at(8 * 24 * 60 + 3) }),
        }),
      ).ok,
      false,
    );

    // The granted tier reaches the same question through the fragment paths
    // (line-local since APRV-340, the global replay behind it), whose spend has
    // to have run before the bytes were committed.
    const granted = world(join(root, "granted"), POLICY);
    const fragment = { tool: "Edit", file: "SPEC.md", before: "quick", after: "swift" };
    grantEdit(granted, "granted", fragment, 1);
    spendGrant(granted, "granted", fragment, 3);
    const blobs = { base: "the quick brown fox\n", head: "the swift brown fox\n" };
    const replayed = evaluateProtectedPaths(
      inputFor(granted, ["SPEC.md"], {
        blobsFor: () => blobs,
        changeTsFor: () => ({ author: at(2), committer: at(5) }),
      }),
    );
    assert.equal(replayed.ok, true, JSON.stringify(replayed.findings));
    assert.match(replayed.findings[0]?.detail ?? "", /line-local replay/u);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(granted, ["SPEC.md"], {
          blobsFor: () => blobs,
          changeTsFor: () => at(2),
        }),
      ).ok,
      false,
      "the author date alone still refuses the spend that followed it",
    );
  } finally {
    cleanup();
  }
});

test("a pair with one unusable date falls back to the other for both questions", () => {
  const { root, cleanup } = scratchRoot("guard-anchor-fallback");
  try {
    const unit = world(join(root, "one-sided"), UNATTENDED_POLICY);
    authorizeEdit(unit, "one-sided", fileMaterial("SPEC.md"), 1);
    // Only a committer date: it answers both, exactly as a bare string does.
    const committerOnly = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => ({ author: null, committer: at(3) }) }),
    );
    assert.equal(committerOnly.ok, true, JSON.stringify(committerOnly.findings));
    assert.match(committerOnly.findings[0]?.detail ?? "", /of the commit that changed it \(2/u);
    // Only an author date, and the start follows it: the pre-APRV-339 refusal,
    // because there is no committer date to be more generous with.
    assert.equal(
      evaluateProtectedPaths(
        inputFor(unit, ["SPEC.md"], { changeTsFor: () => ({ author: at(1), committer: null }) }),
      ).ok,
      false,
    );
    // Neither: no bound at all, and this tier fails closed on that, exactly as
    // it does for a bare `null`.
    const undated = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => ({ author: null, committer: null }) }),
    );
    assert.equal(undated.ok, false);
    assert.equal(undated.findings[0]?.code, "no-evidence");
  } finally {
    cleanup();
  }
});

test("policy-authorized exact material cannot cover a different hunk", () => {
  const { root, cleanup } = scratchRoot("guard-policy-hunk");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(unit, "hunk", fileMaterial("SPEC.md"), 1);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({ base: "old\n", head: "different\n" }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("exact replay composes fragmented policy and manual edits in execution order", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-mixed");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    const first = { tool: "Edit", file: "SPEC.md", before: "old-one", after: "new-one" };
    const second = { tool: "Edit", file: "SPEC.md", before: "old-two", after: "new-two" };
    authorizeEdit(
      unit,
      "unrelated-before",
      { tool: "Edit", file: "SPEC.md", before: "prefix", after: "polluted" },
      1,
    );
    authorizeEdit(unit, "replay-policy", first, 3);
    authorizeEdit(
      unit,
      "unrelated-between",
      { tool: "Edit", file: "SPEC.md", before: "middle", after: "changed-middle" },
      5,
    );
    attestPolicy(unit, POLICY, 7);
    grantEdit(unit, "replay-grant", second, 8);
    spendGrant(unit, "replay-grant", second, 10);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: "prefix old-one middle old-two suffix\n",
          head: "prefix new-one middle new-two suffix\n",
        }),
        changeTsFor: () => at(12),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.match(report.findings[0]?.detail ?? "", /exact BASE-to-HEAD replay/u);
    assert.deepEqual(report.findings[0]?.coveredBy, [5, 11]);
  } finally {
    cleanup();
  }
});

test("exact replay skips one applicable historical edit that would pollute the authorized head", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-pollution");
  try {
    // TWO fragments of the one line, so the line-local step (APRV-340) credits
    // neither on its own and the global replay is the route under test.
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(
      unit,
      "historical",
      { tool: "Edit", file: "SPEC.md", before: "surviving", after: "historical-change" },
      1,
    );
    const first = authorizeEdit(
      unit,
      "intended-one",
      { tool: "Edit", file: "SPEC.md", before: "old-one", after: "new-one" },
      3,
    );
    const second = authorizeEdit(
      unit,
      "intended-two",
      { tool: "Edit", file: "SPEC.md", before: "old-two", after: "new-two" },
      5,
    );
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: "prefix surviving middle old-one and old-two suffix\n",
          head: "prefix surviving middle new-one and new-two suffix\n",
        }),
        changeTsFor: () => at(8),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.match(report.findings[0]?.detail ?? "", /exact BASE-to-HEAD replay/u);
    assert.deepEqual(report.findings[0]?.coveredBy, [first.seq, second.seq]);
  } finally {
    cleanup();
  }
});

test("exact replay skips an ambiguous historical edit and uses an independent unique proof", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-ambiguous-skip");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(
      unit,
      "ambiguous-old",
      { tool: "Edit", file: "SPEC.md", before: "repeat", after: "changed" },
      1,
    );
    authorizeEdit(
      unit,
      "intended",
      { tool: "Edit", file: "SPEC.md", before: "old", after: "new" },
      3,
    );
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: "repeat prefix old suffix repeat\n",
          head: "repeat prefix new suffix repeat\n",
        }),
        changeTsFor: () => at(6),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
  } finally {
    cleanup();
  }
});

test("exact replay cannot consume one execution twice", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-single-consumption");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(
      unit,
      "once",
      { tool: "Edit", file: "SPEC.md", before: "x", after: "xy" },
      1,
    );
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({ base: "prefix x suffix\n", head: "prefix xyy suffix\n" }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("exact replay refuses when candidate, state, or examined-byte bounds are reached", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-bounds");
  try {
    const candidateUnit = world(join(root, "candidates"), UNATTENDED_POLICY);
    for (let index = 0; index < EXACT_REPLAY_MAX_CANDIDATES; index += 1) {
      authorizeEdit(
        candidateUnit,
        `irrelevant-${String(index)}`,
        { tool: "Edit", file: "SPEC.md", before: `missing-${String(index)}`, after: `changed-${String(index)}` },
        1 + index * 2,
      );
    }
    // Two fragments of the one line, so the change needs the replay: a single
    // fragment is credited line-locally and never reaches the bound (APRV-340).
    authorizeEdit(
      candidateUnit,
      "candidate-target-one",
      { tool: "Edit", file: "SPEC.md", before: "old-one", after: "new-one" },
      1 + EXACT_REPLAY_MAX_CANDIDATES * 2,
    );
    authorizeEdit(
      candidateUnit,
      "candidate-target-two",
      { tool: "Edit", file: "SPEC.md", before: "old-two", after: "new-two" },
      3 + EXACT_REPLAY_MAX_CANDIDATES * 2,
    );
    const candidateReport = evaluateProtectedPaths(
      inputFor(candidateUnit, ["SPEC.md"], {
        blobsFor: () => ({
          base: "prefix old-one and old-two suffix\n",
          head: "prefix new-one and new-two suffix\n",
        }),
        changeTsFor: () => at(5 + EXACT_REPLAY_MAX_CANDIDATES * 2),
        lookbackMs: Number.POSITIVE_INFINITY,
      }),
    );
    assert.equal(candidateReport.ok, false, JSON.stringify(candidateReport.findings));
    assert.match(candidateReport.findings[0]?.detail ?? "", /candidate limit/u);

    const stateUnit = world(join(root, "states"), UNATTENDED_POLICY);
    const stateBase = Array.from({ length: 12 }, (_, index) => `a${String(index)}`).join(" ");
    for (let index = 0; index < 12; index += 1) {
      authorizeEdit(
        stateUnit,
        `branch-${String(index)}`,
        { tool: "Edit", file: "SPEC.md", before: `a${String(index)}`, after: `b${String(index)}` },
        1 + index * 2,
      );
    }
    const stateReport = evaluateProtectedPaths(
      inputFor(stateUnit, ["SPEC.md"], {
        blobsFor: () => ({ base: `${stateBase}\n`, head: "unapproved state\n" }),
        changeTsFor: () => at(30),
      }),
    );
    assert.equal(stateReport.ok, false, JSON.stringify(stateReport.findings));
    assert.match(stateReport.findings[0]?.detail ?? "", /state limit/u);

    const byteUnit = world(join(root, "bytes"), UNATTENDED_POLICY);
    authorizeEdit(
      byteUnit,
      "large-one",
      { tool: "Edit", file: "SPEC.md", before: "old-one", after: "new-one" },
      1,
    );
    authorizeEdit(
      byteUnit,
      "large-two",
      { tool: "Edit", file: "SPEC.md", before: "old-two", after: "new-two" },
      3,
    );
    const prefix = "p".repeat(Math.floor(EXACT_REPLAY_MAX_EXAMINED_BYTES / 2));
    const byteReport = evaluateProtectedPaths(
      inputFor(byteUnit, ["SPEC.md"], {
        blobsFor: () => ({
          base: `${prefix}old-one and old-two\n`,
          head: `${prefix}new-one and new-two\n`,
        }),
        changeTsFor: () => at(6),
      }),
    );
    assert.equal(byteReport.ok, false, JSON.stringify(byteReport.findings));
    assert.match(byteReport.findings[0]?.detail ?? "", /byte limit/u);

    const outputUnit = world(join(root, "prospective-output"), UNATTENDED_POLICY);
    authorizeEdit(
      outputUnit,
      "large-after",
      {
        tool: "Edit",
        file: "SPEC.md",
        before: "old",
        after: "n".repeat(EXACT_REPLAY_MAX_EXAMINED_BYTES + 1),
      },
      1,
    );
    const outputReport = evaluateProtectedPaths(
      inputFor(outputUnit, ["SPEC.md"], {
        blobsFor: () => ({ base: "prefix old suffix\n", head: "prefix changed suffix\n" }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(outputReport.ok, false, JSON.stringify(outputReport.findings));
    assert.match(outputReport.findings[0]?.detail ?? "", /byte limit/u);
  } finally {
    cleanup();
  }
});

test("exact replay refuses unrelated bytes, duplicate anchors, missing steps, and wrong order", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-refusals");
  try {
    const cases = [
      {
        label: "unrelated",
        edits: [["old", "new"]] as const,
        base: "prefix old suffix\n",
        head: "prefix new suffix plus-unapproved\n",
      },
      {
        label: "duplicate",
        edits: [["old", "new"]] as const,
        base: "old middle old\n",
        head: "new middle old\n",
      },
      {
        label: "overlapping-duplicate",
        edits: [["aa", "b"]] as const,
        base: "aaa\n",
        head: "ba\n",
      },
      {
        label: "missing",
        edits: [["old-one", "new-one"]] as const,
        base: "old-one and old-two\n",
        head: "new-one and new-two\n",
      },
      {
        label: "reordered",
        edits: [["middle", "final"], ["start", "middle"]] as const,
        base: "prefix start suffix\n",
        head: "prefix final suffix\n",
      },
      {
        label: "replacement-character",
        edits: [["old", "new"]] as const,
        base: "prefix \uFFFD old\n",
        head: "prefix \uFFFD new\n",
      },
    ];
    for (const scenario of cases) {
      const unit = world(join(root, scenario.label), UNATTENDED_POLICY);
      scenario.edits.forEach(([before, after], index) => {
        authorizeEdit(
          unit,
          `${scenario.label}-${String(index)}`,
          { tool: "Edit", file: "SPEC.md", before, after },
          1 + index * 2,
        );
      });
      const report = evaluateProtectedPaths(
        inputFor(unit, ["SPEC.md"], {
          blobsFor: () => ({ base: scenario.base, head: scenario.head }),
          changeTsFor: () => at(10),
        }),
      );
      assert.equal(report.ok, false, `${scenario.label}: ${JSON.stringify(report.findings)}`);
      assert.equal(report.findings[0]?.code, "uncovered-hunk", scenario.label);
    }
  } finally {
    cleanup();
  }
});

test("exact replay refuses hybrid, tampered, or wrong-class manual evidence", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-manual-refusals");
  try {
    const hybrid = {
      tool: "Edit",
      file: "SPEC.md",
      before: "old",
      after: "new",
      content: "new whole file",
    };
    const hybridUnit = world(join(root, "hybrid"));
    grantEdit(hybridUnit, "hybrid", hybrid, 1);
    spendGrant(hybridUnit, "hybrid", hybrid, 3);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(hybridUnit, ["SPEC.md"], {
          blobsFor: () => ({ base: "prefix old suffix\n", head: "prefix new suffix\n" }),
          changeTsFor: () => at(5),
        }),
      ).ok,
      false,
    );

    const original = { tool: "Edit", file: "SPEC.md", before: "old", after: "new" };
    const tamperedUnit = world(join(root, "tampered"));
    grantEdit(tamperedUnit, "tampered", original, 1);
    spendGrant(tamperedUnit, "tampered", original, 3);
    tamperedUnit.store.set(payloadHash(original), {
      ...original,
      after: "tampered",
    });
    assert.equal(
      evaluateProtectedPaths(
        inputFor(tamperedUnit, ["SPEC.md"], {
          blobsFor: () => ({ base: "prefix old suffix\n", head: "prefix tampered suffix\n" }),
          changeTsFor: () => at(5),
        }),
      ).ok,
      false,
    );

    const wrongClassPolicy = POLICY.replace(
      "  policy.edit:\n    autonomy: manual",
      "  policy.edit:\n    autonomy: manual\n  policy.edit.docs:\n    autonomy: manual",
    );
    const wrongClassUnit = world(join(root, "wrong-class"), wrongClassPolicy);
    grantEdit(wrongClassUnit, "wrong-class", original, 1, "policy.edit.docs");
    spendGrant(wrongClassUnit, "wrong-class", original, 3);
    assert.equal(
      evaluateProtectedPaths(
        inputFor(wrongClassUnit, ["SPEC.md"], {
          blobsFor: () => ({ base: "prefix old suffix\n", head: "prefix new suffix\n" }),
          changeTsFor: () => at(5),
        }),
      ).ok,
      false,
    );
  } finally {
    cleanup();
  }
});

test("exact replay rehashes a policy payload returned by a changing reader", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-changing-reader");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    const original = { tool: "Edit", file: "SPEC.md", before: "old", after: "new" };
    const tampered = { ...original, after: "tampered" };
    authorizeEdit(unit, "changing-reader", original, 1);
    let reads = 0;
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        payloadFor: () => reads++ === 0 ? original : tampered,
        blobsFor: () => ({
          base: "prefix old suffix\n",
          head: "prefix tampered suffix\n",
        }),
        changeTsFor: () => at(3),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("policy-authorized file evidence rejects ambiguous paths and tool shapes", () => {
  const { root, cleanup } = scratchRoot("guard-policy-shape");
  try {
    const materials = [
      fileMaterial("dry/SPEC.md"),
      fileMaterial("dir/../SPEC.md"),
      fileMaterial("dir\\SPEC.md"),
      // Absolute, but not resolvable by tail: a `..` segment makes the tail
      // say something it does not know, and `notSPEC.md` is another file.
      fileMaterial("/other/../SPEC.md"),
      fileMaterial("/Users/carter/dev/approval-md/notSPEC.md"),
      { ...fileMaterial("SPEC.md"), content: "new\n" },
      { ...writeMaterial("SPEC.md", "new\n"), before: "old", after: "new" },
    ];
    for (const [index, material] of materials.entries()) {
      const unit = world(join(root, String(index)), UNATTENDED_POLICY);
      authorizeEdit(unit, `shape-${String(index)}`, material, 1);
      const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
      assert.equal(report.ok, false, `${String(index)}: ${JSON.stringify(report.findings)}`);
    }
  } finally {
    cleanup();
  }
});

/**
 * The path shape the hook actually writes. `fileToolGate` resolves the
 * declared target against the session's `cwd`, so every real Claude Code edit
 * of a protected path binds the worktree's ABSOLUTE path (APRV-337).
 */
const HOOK_ABSOLUTE = `${CHECKOUT}/.claude/worktrees/aprv-337-guard/SPEC.md`;

test("the ABSOLUTE path the hook binds is policy-authorized file evidence", () => {
  const { root, cleanup } = scratchRoot("guard-policy-absolute");
  try {
    for (const [key, material] of [
      ["edit", fileMaterial(HOOK_ABSOLUTE)],
      ["write", writeMaterial(HOOK_ABSOLUTE, "new\n")],
    ] as const) {
      const unit = world(join(root, key), UNATTENDED_POLICY);
      const start = authorizeEdit(unit, key, material, 1);
      const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
      assert.equal(report.ok, true, `${key}: ${JSON.stringify(report.findings)}`);
      assert.equal(report.findings[0]?.evidence, "policy-authorized-file", key);
      assert.equal(report.findings[0]?.seq, start.seq, key);
    }
  } finally {
    cleanup();
  }
});

test("a write bound to the place it lands is evidence where that place is the named file too", () => {
  const { root, cleanup } = scratchRoot("guard-policy-landed");
  try {
    const landed = ["/real/checkout/SPEC.md"];
    for (const [key, material, ok] of [
      ["edit", { ...fileMaterial(HOOK_ABSOLUTE), files: landed }, true],
      ["write", { ...writeMaterial(HOOK_ABSOLUTE, "new\n"), files: landed }, true],
      ["elsewhere", { ...fileMaterial(HOOK_ABSOLUTE), files: ["/real/checkout/OTHER.md"] }, false],
      ["one-elsewhere", { ...fileMaterial(HOOK_ABSOLUTE), files: [...landed, "/real/checkout/OTHER.md"] }, false],
      ["no-list", { ...fileMaterial(HOOK_ABSOLUTE), files: landed[0] }, false],
      ["nested", { ...fileMaterial(HOOK_ABSOLUTE), files: [landed] }, false],
    ] as const) {
      const unit = world(join(root, key), UNATTENDED_POLICY);
      authorizeEdit(unit, key, material, 1);
      const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
      assert.equal(report.ok, ok, `${key}: ${JSON.stringify(report.findings)}`);
    }
  } finally {
    cleanup();
  }
});

test("an absolute path whose bytes are in neither blob still covers nothing", () => {
  const { root, cleanup } = scratchRoot("guard-policy-absolute-dry");
  try {
    // A dry run into a scratch copy: the path tail matches, and the bytes are
    // the proof, so the hunk this pull request carries stays uncovered.
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(unit, "dry", fileMaterial("/elsewhere/dry/SPEC.md", "scratch old", "scratch new"), 1);
    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("exact replay composes absolute-path policy and manual edits", () => {
  const { root, cleanup } = scratchRoot("guard-exact-replay-absolute");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    const first = { tool: "Edit", file: HOOK_ABSOLUTE, before: "old-one", after: "new-one" };
    const second = { tool: "Edit", file: HOOK_ABSOLUTE, files: ["/real/checkout/SPEC.md"], before: "old-two", after: "new-two" };
    authorizeEdit(unit, "replay-policy", first, 1);
    attestPolicy(unit, POLICY, 3);
    grantEdit(unit, "replay-grant", second, 4);
    spendGrant(unit, "replay-grant", second, 6);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: "prefix old-one middle old-two suffix\n",
          head: "prefix new-one middle new-two suffix\n",
        }),
        changeTsFor: () => at(8),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.match(report.findings[0]?.detail ?? "", /exact BASE-to-HEAD replay/u);
    assert.equal(report.findings[0]?.coveredBy?.length, 2);
  } finally {
    cleanup();
  }
});

test("PR #393: a granted hunk and an unattended hunk, both bound absolutely", () => {
  const { root, cleanup } = scratchRoot("guard-pr-393");
  try {
    // The shape of PR #393 run 34813602123: one session, several SPEC.md
    // edits, some sampled onto the gate and some proceeding on the draw. The
    // granted hunk passed and the unattended one reported `uncovered-hunk`
    // with no evidence, because the tier rejected the absolute path the hook
    // binds and the hook binds no other. Before APRV-337 this test failed on
    // the second hunk.
    const unit = world(root, UNATTENDED_POLICY);
    const unattended = fileMaterial(HOOK_ABSOLUTE, "old B", "new B");
    const start = authorizeEdit(unit, "unattended", unattended, 1);
    attestPolicy(unit, POLICY, 3);
    const granted = grantEdit(unit, "granted", fileMaterial(HOOK_ABSOLUTE, "old A", "new A"), 4);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        changeTsFor: () => at(8),
        blobsFor: () => ({
          base: "head\nold A\nmiddle\nold B\ntail\n",
          head: "head\nnew A\nmiddle\nnew B\ntail\n",
        }),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    const coveredBy = report.findings[0]?.coveredBy ?? [];
    assert.ok(coveredBy.includes(granted.seq), JSON.stringify(report.findings));
    assert.ok(coveredBy.includes(start.seq), JSON.stringify(report.findings));
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// the line-local step: one fragment, one line, no search (APRV-340)
// ---------------------------------------------------------------------------

/** A SPEC-sized paragraph on one line, which is what the hook edits fragments of. */
const LONG_LINE = `${"A protected paragraph that runs on for a while. ".repeat(40)}It ends here.`;

test("a single fragment edit credits both its lines without the global replay", () => {
  const { root, cleanup } = scratchRoot("guard-line-local");
  try {
    const base = `head\nthe quick brown fox jumps over it\ntail\n`;
    const head = `head\nthe swift brown fox jumps over it\ntail\n`;
    const fragment = { tool: "Edit", file: "SPEC.md", before: "quick", after: "swift" };

    // The unattended tier.
    const policyUnit = world(join(root, "policy"), UNATTENDED_POLICY);
    const start = authorizeEdit(policyUnit, "fragment", fragment, 1);
    const byPolicy = evaluateProtectedPaths(
      inputFor(policyUnit, ["SPEC.md"], {
        blobsFor: () => ({ base, head }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(byPolicy.ok, true, JSON.stringify(byPolicy.findings));
    assert.equal(byPolicy.findings[0]?.evidence, "policy-authorized-file");
    assert.deepEqual(byPolicy.findings[0]?.coveredBy, [start.seq]);
    assert.match(
      byPolicy.findings[0]?.detail ?? "",
      new RegExp(`line-local replay at execution\\.started seq ${String(start.seq)}`, "u"),
    );
    assert.doesNotMatch(byPolicy.findings[0]?.detail ?? "", /exact BASE-to-HEAD replay/u);

    // The granted tier, through the same start resolution the replay uses.
    const grantUnit = world(join(root, "grant"), POLICY);
    const grant = grantEdit(grantUnit, "fragment", fragment, 1);
    spendGrant(grantUnit, "fragment", fragment, 3);
    const byGrant = evaluateProtectedPaths(
      inputFor(grantUnit, ["SPEC.md"], {
        blobsFor: () => ({ base, head }),
        changeTsFor: () => at(5),
      }),
    );
    assert.equal(byGrant.ok, true, JSON.stringify(byGrant.findings));
    assert.equal(byGrant.findings[0]?.evidence, "granted-file");
    assert.deepEqual(byGrant.findings[0]?.coveredBy, [grant.seq]);
    assert.match(byGrant.findings[0]?.detail ?? "", /line-local replay/u);
    assert.doesNotMatch(byGrant.findings[0]?.detail ?? "", /exact BASE-to-HEAD replay/u);

    // And it does not spend the replay's budget: blobs of exactly the size the
    // replay refuses on (see the bounds test above) are credited here.
    const hugeUnit = world(join(root, "huge"), UNATTENDED_POLICY);
    authorizeEdit(hugeUnit, "huge", fragment, 1);
    const prefix = "p".repeat(Math.floor(EXACT_REPLAY_MAX_EXAMINED_BYTES / 2));
    const huge = evaluateProtectedPaths(
      inputFor(hugeUnit, ["SPEC.md"], {
        blobsFor: () => ({ base: `${prefix}quick\n`, head: `${prefix}swift\n` }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(huge.ok, true, JSON.stringify(huge.findings.map((one) => one.path)));
    assert.match(huge.findings[0]?.detail ?? "", /line-local replay/u);
    assert.doesNotMatch(huge.findings[0]?.detail ?? "", /byte limit/u);
  } finally {
    cleanup();
  }
});

test("a fragment with two homes, or one whose result is no added line, is not line-local", () => {
  const { root, cleanup } = scratchRoot("guard-line-local-refusals");
  try {
    const fragment = { tool: "Edit", file: "SPEC.md", before: "quick", after: "swift" };

    // Two base lines carry the fragment: which occurrence did the human see?
    // The step refuses, and the global replay behind it refuses the same
    // ambiguity, so the change is uncovered exactly as it was before APRV-340.
    const ambiguous = world(join(root, "ambiguous"), UNATTENDED_POLICY);
    authorizeEdit(ambiguous, "ambiguous", fragment, 1);
    const twoHomes = evaluateProtectedPaths(
      inputFor(ambiguous, ["SPEC.md"], {
        blobsFor: () => ({
          base: "the quick fox\nthe quick hound\n",
          head: "the swift fox\nthe quick hound\n",
        }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(twoHomes.ok, false, JSON.stringify(twoHomes.findings));
    assert.equal(twoHomes.findings[0]?.code, "uncovered-hunk");

    // The replacement yields a line this change does not add: the approved
    // edit is not the edit that landed.
    const elsewhere = world(join(root, "elsewhere"), UNATTENDED_POLICY);
    authorizeEdit(elsewhere, "elsewhere", fragment, 1);
    const noMatch = evaluateProtectedPaths(
      inputFor(elsewhere, ["SPEC.md"], {
        blobsFor: () => ({
          base: "the quick fox\n",
          head: "the swift fox and a hound\n",
        }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(noMatch.ok, false, JSON.stringify(noMatch.findings));
    assert.equal(noMatch.findings[0]?.code, "uncovered-hunk");

    // The base line the fragment anchors in survives at head: nothing was
    // removed, so nothing landed.
    const survives = world(join(root, "survives"), UNATTENDED_POLICY);
    authorizeEdit(survives, "survives", fragment, 1);
    const kept = evaluateProtectedPaths(
      inputFor(survives, ["SPEC.md"], {
        blobsFor: () => ({
          base: "the quick fox\n",
          head: "the quick fox\nthe swift fox\n",
        }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(kept.ok, false, JSON.stringify(kept.findings));
    assert.equal(kept.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("PR #393: a fragment appended to a long line, bound absolutely and unattended", () => {
  const { root, cleanup } = scratchRoot("guard-line-local-393");
  try {
    // Seq 31614 on PR #393's log: an unattended Edit inside SPEC.md line 139,
    // binding the fragment the tool replaced (the tail of the sentence plus
    // what was appended to it) with the ABSOLUTE path the hook writes. Whole-
    // line coverage cannot credit a fragment, and the global replay refused on
    // its byte limit, so the line stayed uncovered.
    const unit = world(root, UNATTENDED_POLICY);
    const appended = {
      tool: "Edit",
      rule: "protected path",
      file: HOOK_ABSOLUTE,
      before: "It ends here.",
      after: "It ends here. And then it says one more thing.",
    };
    const start = authorizeEdit(unit, "appended", appended, 1);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: `# Heading\n\n${LONG_LINE}\n\nunrelated tail\n`,
          head: `# Heading\n\n${LONG_LINE} And then it says one more thing.\n\nunrelated tail\n`,
        }),
        changeTsFor: () => at(4),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "policy-authorized-file");
    assert.deepEqual(report.findings[0]?.coveredBy, [start.seq]);
    assert.match(
      report.findings[0]?.detail ?? "",
      new RegExp(`line-local replay at execution\\.started seq ${String(start.seq)}`, "u"),
    );
  } finally {
    cleanup();
  }
});

test("a policy-authorized file start cannot carry a metadata-only change", () => {
  const { root, cleanup } = scratchRoot("guard-policy-quiet");
  try {
    const unit = world(root, UNATTENDED_POLICY);
    authorizeEdit(unit, "quiet", fileMaterial("SPEC.md", "same", "same"), 1);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { blobsFor: () => ({ base: "same\n", head: "same\n" }) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
  } finally {
    cleanup();
  }
});

test("a grant whose bound path is a DIFFERENT file is not evidence", () => {
  const { root, cleanup } = scratchRoot("guard-other");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/Users/carter/dev/approval-md/CLAUDE.md"), 1);

    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    // One approved edit may never launder another: the class-level grant is
    // named in the diagnosis and is not a verdict.
    assert.match(report.findings[0]?.detail ?? "", /none naming this path/u);
  } finally {
    cleanup();
  }
});

test("a granted command that WRITES the path, and ran, is evidence", () => {
  const { root, cleanup } = scratchRoot("guard-command");
  try {
    const unit = world(root);
    grantAndRunCommand(unit, "one", `cp /tmp/draft.md ${CHECKOUT}/SPEC.md`, 1);

    const hit = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(hit.ok, true, JSON.stringify(hit.findings));
    assert.equal(hit.findings[0]?.evidence, "granted-command");
    assert.match(hit.findings[0]?.detail ?? "", /writes this path/u);
  } finally {
    cleanup();
  }
});

test("a granted command that only MENTIONS the path is not evidence", () => {
  const { root, cleanup } = scratchRoot("guard-mention");
  try {
    // Both of these passed the first draft of this guard, which substring
    // matched. `cat` reads, and the `hook classify` line is the real one the
    // proof run against the committed log turned up: an approved command whose
    // arguments merely contain the words `SPEC.md`.
    for (const [label, command] of [
      ["read", "cat SPEC.md"],
      ["classify", "node cli.js hook classify -- vi SPEC.md"],
      ["lookalike", "cp /tmp/draft.md /repo/OLDSPEC.md"],
    ] as const) {
      const unit = world(root);
      grantEdit(unit, label, commandMaterial(command), 1);
      const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
      assert.equal(report.ok, false, `${label}: ${JSON.stringify(report.findings)}`);
      assert.equal(report.findings[0]?.code, "no-evidence", label);
    }
  } finally {
    cleanup();
  }
});

test("a tagged apply_patch is naming-only file evidence and never a time-attributed command", () => {
  const { root, cleanup } = scratchRoot("guard-apply-patch");
  try {
    const unit = world(root);
    const patch = {
      tool: "apply_patch",
      command: "*** Begin Patch\n*** Update File: SPEC.md\n@@\n-old\n+new\n*** End Patch",
      cwd: CHECKOUT,
    };
    grantEdit(unit, "patch", patch, 1);
    spendGrant(unit, "patch", patch, 2);
    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /apply_patch operation naming SPEC\.md/u);
    assert.doesNotMatch(report.findings[0]?.detail ?? "", /granted-command|attributed/u);
  } finally {
    cleanup();
  }
});

test("the policy file passes on its attestation record, with no policy.edit grant", () => {
  const { root, cleanup } = scratchRoot("guard-attest");
  try {
    const unit = world(root);
    // The attestation `appendAttestation` wrote binds the policy bytes on disk.
    const records = verified(unit.unit);
    const attestation = records.find((record) => record.event === "policy.updated");
    assert.ok(attestation, "no attestation record");
    const sha = (attestation.payload as Record<string, unknown>)["sha256"];
    assert.equal(typeof sha, "string");

    const report = evaluateProtectedPaths(
      inputFor(unit, ["APPROVAL.md"], { policySha256AtHead: sha as string }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "attested");
    assert.equal(report.findings[0]?.seq, attestation.seq);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// the gate organs (APRV-272)
// ---------------------------------------------------------------------------

const ORGAN = ".claude/settings.json";

/** Attest one organ's bytes through the real append path, writing them first. */
function attestOrgan(
  unit: World,
  organPath: string,
  bytes: string,
  minute: number,
): EventRecord {
  const onDisk = join(unit.unit.dir, ...organPath.split("/"));
  mkdirSync(join(onDisk, ".."), { recursive: true });
  writeFileSync(onDisk, bytes, "utf8");
  const result = appendOrganAttestation(
    unit.unit.logPath,
    { path: organPath, root: unit.unit.dir },
    HUMAN,
    { clock: fixedClock(at(minute)) },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result.record;
}

function shaOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

test("a gate organ passes on an attestation of THAT path's bytes at head", () => {
  const { root, cleanup } = scratchRoot("guard-organ");
  try {
    const unit = world(root);
    const bytes = '{"hooks":{"PreToolUse":[]}}\n';
    const record = attestOrgan(unit, ORGAN, bytes, 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, [ORGAN], { organSha256AtHead: () => shaOf(bytes) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "attested");
    assert.equal(report.findings[0]?.seq, record.seq);
    // The reason matters as much as the verdict: this path can have no grant.
    assert.match(report.findings[0]?.detail ?? "", /human-only/u);
  } finally {
    cleanup();
  }
});

test("a digest attested for ANOTHER organ is not evidence for this one", () => {
  const { root, cleanup } = scratchRoot("guard-organ-crosspath");
  try {
    const unit = world(root);
    const bytes = '{"hooks":{"PreToolUse":[]}}\n';
    // The human attested the CURSOR file. The settings file at head happens to
    // hash to exactly the same digest, and that is not evidence about it.
    attestOrgan(unit, ".cursor/hooks.json", bytes, 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, [ORGAN], { organSha256AtHead: () => shaOf(bytes) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /attested for some OTHER path/u);
  } finally {
    cleanup();
  }
});

test("an organ edited after its attestation fails: the digest at head is not signed", () => {
  const { root, cleanup } = scratchRoot("guard-organ-stale");
  try {
    const unit = world(root);
    attestOrgan(unit, ORGAN, '{"hooks":{"PreToolUse":[]}}\n', 1);
    // The pull request carries LATER bytes than the ones the human signed.
    const edited = '{"hooks":{"PreToolUse":[],"PostToolUse":[]}}\n';

    const report = evaluateProtectedPaths(
      inputFor(unit, [ORGAN], { organSha256AtHead: () => shaOf(edited) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /no gate\.organ\.attested record attests/u);
  } finally {
    cleanup();
  }
});

test("an unevidenced organ names the human route in its failure text", () => {
  const { root, cleanup } = scratchRoot("guard-organ-route");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(
      inputFor(unit, [ORGAN], { organSha256AtHead: () => "a".repeat(64) }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(
      report.findings[0]?.detail ?? "",
      /approval policy attest --organ \.claude\/settings\.json/u,
    );
  } finally {
    cleanup();
  }
});

test("a caller that supplies no organ digest gets no organ verdict — fail closed", () => {
  const { root, cleanup } = scratchRoot("guard-organ-nodigest");
  try {
    const unit = world(root);
    attestOrgan(unit, ORGAN, '{"hooks":{"PreToolUse":[]}}\n', 1);

    // `organSha256AtHead` omitted entirely: the attestation is in the log and
    // the guard still refuses, because nothing told it what the bytes at head
    // hash to.
    const report = evaluateProtectedPaths(inputFor(unit, [ORGAN]));
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /no bytes for it could be hashed/u);
  } finally {
    cleanup();
  }
});

test("an organ attestation is not evidence for the POLICY file", () => {
  const { root, cleanup } = scratchRoot("guard-organ-not-policy");
  try {
    const unit = world(root);
    const bytes = '{"hooks":{"PreToolUse":[]}}\n';
    attestOrgan(unit, ORGAN, bytes, 1);

    // Same digest, asked about APPROVAL.md. The policy index is fed by
    // `policy.updated` alone, so the organ record cannot answer for it.
    const report = evaluateProtectedPaths(
      inputFor(unit, ["APPROVAL.md"], { policySha256AtHead: shaOf(bytes) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
  } finally {
    cleanup();
  }
});

test("a policy change whose bytes nothing attests fails, and says how amendments land", () => {
  const { root, cleanup } = scratchRoot("guard-unattested");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["APPROVAL.md"], { policySha256AtHead: "f".repeat(64) }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /approval policy amend --commit/u);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// the protected-path sign-off (APRV-338)
// ---------------------------------------------------------------------------

/**
 * Sign off one protected path's bytes through the real append path, writing
 * them first. The digest in the record is the runtime's own, taken from the
 * file it just wrote, so a test cannot accidentally sign bytes nobody has.
 */
function signOffFile(
  unit: World,
  path: string,
  bytes: string,
  minute: number,
): EventRecord {
  const onDisk = join(unit.unit.dir, ...path.split("/"));
  mkdirSync(join(onDisk, ".."), { recursive: true });
  writeFileSync(onDisk, bytes, "utf8");
  const result = appendPathSignOff(
    unit.unit.logPath,
    { path, root: unit.unit.dir, protectedPaths: ["SPEC.md"] },
    HUMAN,
    { clock: fixedClock(at(minute)) },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result.record;
}

const HEAD_TEXT = "new\n";

test("a protected path with no grant passes on a sign-off of its bytes at head", () => {
  const { root, cleanup } = scratchRoot("guard-signoff");
  try {
    const unit = world(root);
    const record = signOffFile(unit, "SPEC.md", HEAD_TEXT, 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(HEAD_TEXT) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "attested");
    assert.equal(report.findings[0]?.seq, record.seq);
    // The reason has to say what it rests on, or a reader takes whole-file
    // evidence for a grant.
    assert.match(report.findings[0]?.detail ?? "", /WHOLE-FILE evidence and weaker than a grant/u);
  } finally {
    cleanup();
  }
});

test("a digest signed for ANOTHER path is not evidence for this one", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-crosspath");
  try {
    const unit = world(root);
    // The human signed CLAUDE.md. SPEC.md at head happens to hash to exactly
    // the same digest, and that is not a statement about SPEC.md.
    signOffFile(unit, "CLAUDE.md", HEAD_TEXT, 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(HEAD_TEXT) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /signed for some OTHER path/u);
  } finally {
    cleanup();
  }
});

test("a file edited after its sign-off fails: the digest at head is not signed", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-stale");
  try {
    const unit = world(root);
    signOffFile(unit, "SPEC.md", HEAD_TEXT, 1);
    // The pull request carries LATER bytes than the ones the human read.
    const edited = "new\nand one more line\n";

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(edited) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(
      report.findings[0]?.detail ?? "",
      /no gate\.path\.signed_off record signs off SPEC\.md/u,
    );
  } finally {
    cleanup();
  }
});

test("an unevidenced protected path names the sign-off route, last and hedged", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-route");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => "a".repeat(64) }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    const detail = report.findings[0]?.detail ?? "";
    assert.match(detail, /approval policy attest --path SPEC\.md --dir /u);
    // Both flags, because the bytes under review are on the branch and the log
    // is the primary checkout's: a repair naming only one of them is a repair
    // that hashes the wrong file.
    assert.match(detail, /--log <the primary checkout's log>/u);
    assert.match(detail, /must hash to [a-f0-9]{64}/u);
    // And it says plainly that the gate is the better route, so the sentence
    // cannot be read as an invitation to route around it.
    assert.match(detail, /prefer the gate/u);
  } finally {
    cleanup();
  }
});

test("a caller that supplies no path digest gets no sign-off verdict — fail closed", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-nodigest");
  try {
    const unit = world(root);
    signOffFile(unit, "SPEC.md", HEAD_TEXT, 1);

    // `pathSha256AtHead` omitted entirely: the sign-off is in the log and the
    // guard still refuses, because nothing told it what the bytes at head hash
    // to.
    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"]));
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "no-evidence");
  } finally {
    cleanup();
  }
});

test("hunk evidence still leads: a covered change passes on its grant, not the sign-off", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-prefers-hunks");
  try {
    const unit = world(root);
    // Both exist for the same path at the same commit. The grant covers the
    // change, so it is the grant that must appear in the verdict and in the
    // reason: whole-file evidence consulted first would have silently answered
    // for every change a grant already covered.
    const grant = grantEdit(unit, "spec", fileMaterial("SPEC.md"), 1);
    const signed = signOffFile(unit, "SPEC.md", HEAD_TEXT, 3);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(HEAD_TEXT) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "granted-file");
    assert.equal(report.findings[0]?.seq, grant.seq);
    assert.notEqual(report.findings[0]?.seq, signed.seq);
    assert.doesNotMatch(report.findings[0]?.detail ?? "", /WHOLE-FILE/u);
  } finally {
    cleanup();
  }
});

test("a sign-off rescues the repeat-edit shape a naming grant cannot cover", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-uncovered");
  try {
    const unit = world(root);
    // A grant naming SPEC.md that covers some OTHER edit: the `uncovered-hunk`
    // shape, which is exactly where a human who has read the diff used to have
    // no route at all.
    grantEdit(unit, "spec", fileMaterial("SPEC.md", "gone", "elsewhere"), 1);
    signOffFile(unit, "SPEC.md", HEAD_TEXT, 3);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(HEAD_TEXT) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "attested");
    // And it says why it was reached: no grant covered this change.
    assert.match(report.findings[0]?.detail ?? "", /no grant covers this change/u);
  } finally {
    cleanup();
  }
});

test("an uncovered change with no sign-off names the route in its failure too", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-uncovered-none");
  try {
    const unit = world(root);
    grantEdit(unit, "spec", fileMaterial("SPEC.md", "gone", "elsewhere"), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { pathSha256AtHead: () => shaOf(HEAD_TEXT) }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(
      report.findings[0]?.detail ?? "",
      /approval policy attest --path SPEC\.md --dir /u,
    );
  } finally {
    cleanup();
  }
});

test("a sign-off is not evidence for the POLICY file or for a gate organ", () => {
  const { root, cleanup } = scratchRoot("guard-signoff-not-core");
  try {
    const unit = world(root);
    signOffFile(unit, "SPEC.md", HEAD_TEXT, 1);

    // The policy index is fed by `policy.updated` alone and the organ index by
    // `gate.organ.attested` alone, so the sign-off answers neither — even at
    // the same digest. (The verb refuses both paths outright as well; this is
    // the reader's half of the same rule.)
    for (const path of ["APPROVAL.md", ".claude/settings.json"]) {
      const report = evaluateProtectedPaths(
        inputFor(unit, [path], {
          policySha256AtHead: shaOf(HEAD_TEXT),
          organSha256AtHead: () => shaOf(HEAD_TEXT),
          pathSha256AtHead: () => shaOf(HEAD_TEXT),
        }),
      );
      assert.equal(report.ok, false, `${path}: ${JSON.stringify(report.findings)}`);
      assert.equal(report.findings[0]?.code, "no-evidence", path);
    }
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// the records pull request, and the lag
// ---------------------------------------------------------------------------

test("a records / log-advance change is exempt rather than unevidenced", () => {
  const { root, cleanup } = scratchRoot("guard-records");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(
      inputFor(unit, [
        ".approval/log/events.jsonl",
        ".approval/QUEUE.md",
        `.approval/payloads/${"b".repeat(64)}.json`,
        "backlog/tasks/task-1 - Something.md",
      ]),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings.length, 0);
    assert.equal(report.exempt.length, 3);
    assert.match(renderGuardReport(report), /exempt/u);
  } finally {
    cleanup();
  }
});

test("the failure states the ordering rule the log's lag implies, and the window searched", () => {
  const { root, cleanup } = scratchRoot("guard-lag");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(inputFor(unit, [".github/workflows/ci.yml"]));
    assert.equal(report.ok, false);
    const detail = report.findings[0]?.detail ?? "";
    assert.match(detail, /\.github\/workflows\/ci\.yml/u);
    // A pushed records branch is evidence too since APRV-260: the script reads
    // the freshest committed copy that carries head's own chain.
    assert.match(
      detail,
      /must be pushed to a records branch or merged to main before or with this pull request/u,
    );
    assert.match(detail, /seq 1\.\.9/u);
    assert.match(detail, /bbbbbbbbbbbb/u);
  } finally {
    cleanup();
  }
});

test("a grant that names the path but predates the change by too much is stale", () => {
  const { root, cleanup } = scratchRoot("guard-stale");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);

    // The commit landed a fortnight after the grant. This is the real shape the
    // proof run turned up: a `git add SPEC.md` granted on 2026-08-20 was being
    // read as evidence for a SPEC.md edit made on 2026-08-29.
    const late = at(60 * 24 * 14);
    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"], { changeTsFor: () => late }));
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /outside the recency bound/u);
    assert.match(report.findings[0]?.detail ?? "", /not this one/u);

    // The same grant inside the bound passes.
    const near = at(60 * 24);
    const ok = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"], { changeTsFor: () => near }));
    assert.equal(ok.ok, true, JSON.stringify(ok.findings));
  } finally {
    cleanup();
  }
});

test("with no usable anchor NO recency bound is applied, and the finding says so", () => {
  const { root, cleanup } = scratchRoot("guard-noanchor");
  try {
    const unit = world(root);
    // A grant from long before anything: with an anchor this would be stale.
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);

    // git named no date, and git named a date that does not parse. Both are
    // "no anchor", and neither may report a bound it did not enforce.
    for (const anchor of [null, "not-a-date"]) {
      const report = evaluateProtectedPaths(
        inputFor(unit, ["SPEC.md"], { changeTsFor: () => anchor }),
      );
      assert.equal(report.ok, true, `${anchor}: ${JSON.stringify(report.findings)}`);
      const detail = report.findings[0]?.detail ?? "";
      assert.match(detail, /NO recency bound was applied/u);
      assert.match(detail, /rests on the path match alone/u);
      // It must never claim the bound it skipped.
      assert.doesNotMatch(detail, /within \d+d of the commit/u);
    }
  } finally {
    cleanup();
  }
});

test("the finding names the nearest and strongest grant, not the first one found", () => {
  const { root, cleanup } = scratchRoot("guard-nearest");
  try {
    const unit = world(root);
    // Three qualifying grants for the same path, in log order: a distant
    // command, a distant file edit, and the file edit that actually authorized
    // the change. The first-match version reported the first of these, which is
    // how commit 41d2c9f came to pass on a `cp SPEC.md <dir>/` from four days
    // earlier while the real grant sat 95 seconds before the commit.
    grantAndRunCommand(unit, "far-cmd", "cp SPEC.md /elsewhere/", 1);
    grantEdit(unit, "far-file", fileMaterial("/repo/SPEC.md"), 3);
    const near = grantEdit(unit, "near-file", fileMaterial("/repo/SPEC.md"), 600);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => at(602) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    const finding = report.findings[0];
    assert.equal(finding?.evidence, "granted-file");
    assert.equal(finding?.seq, near.seq, "the guard did not pick the nearest grant");
    // Two of the three cover: the distant command's run is ten hours from the
    // commit, outside the attribution window, so it contributes nothing.
    assert.match(finding?.detail ?? "", /assembled from 2 grants/u);
    assert.equal(finding?.coveredBy?.[0], near.seq);
  } finally {
    cleanup();
  }
});

test("a stronger evidence kind wins over a nearer weaker one", () => {
  const { root, cleanup } = scratchRoot("guard-stronger");
  try {
    const unit = world(root);
    const file = grantEdit(unit, "file", fileMaterial("/repo/SPEC.md"), 1);
    grantAndRunCommand(unit, "cmd", "cp draft.md SPEC.md", 30);

    // The command grant is nearer the change; the file grant binds the actual
    // bytes, so it is the one a reader should be pointed at.
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { changeTsFor: () => at(32) }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "granted-file");
    assert.equal(report.findings[0]?.seq, file.seq);
  } finally {
    cleanup();
  }
});

test("attestation is exempt from the recency bound, because it matches content", () => {
  const { root, cleanup } = scratchRoot("guard-attest-old");
  try {
    const unit = world(root);
    const attestation = verified(unit.unit).find((record) => record.event === "policy.updated");
    assert.ok(attestation);
    const sha = (attestation.payload as Record<string, unknown>)["sha256"] as string;

    const report = evaluateProtectedPaths(
      inputFor(unit, ["APPROVAL.md"], {
        policySha256AtHead: sha,
        changeTsFor: () => at(60 * 24 * 400),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "attested");
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// hunk-level coverage (APRV-202)
// ---------------------------------------------------------------------------

/** A blob, as lines. */
function blob(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

test("the exact granted edit passes, and the finding says the hunks all trace", () => {
  const { root, cleanup } = scratchRoot("guard-exact");
  try {
    const unit = world(root);
    const grant = grantEdit(
      unit,
      "one",
      fileMaterial("/repo/SPEC.md", "the old sentence", "the new sentence"),
      1,
    );

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: blob("preamble", "the old sentence", "tail"),
          head: blob("preamble", "the new sentence", "tail"),
        }),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    const finding = report.findings[0];
    assert.equal(finding?.evidence, "granted-file");
    assert.equal(finding?.seq, grant.seq);
    assert.deepEqual(finding?.coveredBy, [grant.seq]);
    assert.match(finding?.detail ?? "", /1 added and 1 removed line\(s\) all trace/u);
  } finally {
    cleanup();
  }
});

test("a REPEAT edit inside the window does not inherit the first edit's grant", () => {
  const { root, cleanup } = scratchRoot("guard-repeat");
  try {
    const unit = world(root);
    // One grant, for the first edit. The second edit — same file, same week,
    // no grant of its own — is the hole APRV-202 closes: before it, this
    // passed on the grant above, which is how PR #187, #196 and #207 passed.
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md", "first before", "first after"), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: blob("preamble", "first before", "tail"),
          head: blob("preamble", "first after", "an ungranted second edit", "tail"),
        }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    const finding = report.findings[0];
    assert.equal(finding?.code, "uncovered-hunk");
    assert.deepEqual(finding?.uncovered, ["+an ungranted second edit"]);
    assert.match(finding?.detail ?? "", /naming is not coverage/u);
    // The grant that DOES name the path is diagnosis, never a verdict.
    assert.match(finding?.detail ?? "", /1 grant name(s)? this path/u);
  } finally {
    cleanup();
  }
});

test("a granted edit whose after-state never landed covers nothing", () => {
  const { root, cleanup } = scratchRoot("guard-notlanded");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md", "before", "the approved wording"), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: blob("before"),
          head: blob("some other wording entirely"),
        }),
      }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /is not the edit that landed/u);
  } finally {
    cleanup();
  }
});

test("a Write grant whose content IS the blob at head covers the whole path", () => {
  const { root, cleanup } = scratchRoot("guard-write");
  try {
    const unit = world(root);
    const head = blob("line one", "line two", "line three");
    const grant = grantEdit(unit, "one", writeMaterial("/repo/CLAUDE.md", head), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["CLAUDE.md"], {
        blobsFor: () => ({ base: blob("something else"), head }),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.evidence, "granted-file");
    assert.equal(report.findings[0]?.seq, grant.seq);
    assert.match(report.findings[0]?.detail ?? "", /ARE the blob at head/u);

    // The same grant against a file that then drifted covers nothing whole.
    const drifted = evaluateProtectedPaths(
      inputFor(unit, ["CLAUDE.md"], {
        blobsFor: () => ({ base: blob("something else"), head: blob("line one", "smuggled") }),
      }),
    );
    assert.equal(drifted.ok, false);
    assert.equal(drifted.findings[0]?.code, "uncovered-hunk");
    // A whole-file write covers all or nothing: bytes that are neither the head
    // blob nor contained in it describe a file that is not this one, so every
    // line of the change is uncovered rather than the smuggled one alone.
    assert.deepEqual(drifted.findings[0]?.uncovered, [
      "+line one",
      "+smuggled",
      "-something else",
    ]);
    assert.match(drifted.findings[0]?.detail ?? "", /neither equal to nor contained in/u);
  } finally {
    cleanup();
  }
});

test("coverage assembles from several grants when a pull request carries several edits", () => {
  const { root, cleanup } = scratchRoot("guard-assembled");
  try {
    const unit = world(root);
    const first = grantEdit(unit, "one", fileMaterial("/repo/SPEC.md", "old A", "new A"), 1);
    const second = grantEdit(unit, "two", fileMaterial("/repo/SPEC.md", "old B", "new B"), 10);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        changeTsFor: () => at(12),
        blobsFor: () => ({
          base: blob("head", "old A", "middle", "old B", "tail"),
          head: blob("head", "new A", "middle", "new B", "tail"),
        }),
      }),
    );
    assert.equal(report.ok, true, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.coveredBy?.length, 2);
    assert.match(report.findings[0]?.detail ?? "", /assembled from 2 grants/u);
    assert.equal(report.findings[0]?.seq, second.seq, "the nearest grant should lead");
    assert.ok(report.findings[0]?.coveredBy?.includes(first.seq));
  } finally {
    cleanup();
  }
});

test("a reordering is an uncovered hunk, not an empty diff", () => {
  const { root, cleanup } = scratchRoot("guard-reorder");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md", "old", "new"), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({
          base: blob("clause one", "clause two"),
          head: blob("clause two", "clause one"),
        }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /different order/u);
  } finally {
    cleanup();
  }
});

test("a change that alters no substantive line still needs a grant naming the path", () => {
  const { root, cleanup } = scratchRoot("guard-quiet");
  try {
    const unit = world(root);
    const same = { base: blob("clause", "", "tail"), head: blob("clause", "tail") };

    // No grant at all: a mode or whitespace change to a protected path is still
    // a change, and the pre-APRV-202 rule stands for it.
    const bare = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"], { blobsFor: () => same }));
    assert.equal(bare.ok, false);
    assert.equal(bare.findings[0]?.code, "no-evidence");

    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);
    const granted = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"], { blobsFor: () => same }));
    assert.equal(granted.ok, true, JSON.stringify(granted.findings));
    assert.match(granted.findings[0]?.detail ?? "", /no substantive hunks to cover/u);
  } finally {
    cleanup();
  }
});

test("a change whose bytes cannot be read fails rather than falling back to the path", () => {
  const { root, cleanup } = scratchRoot("guard-unreadable");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);
    const report = evaluateProtectedPaths(inputFor(unit, ["SPEC.md"], { blobsFor: () => null }));
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "change-unreadable");
    assert.match(report.findings[0]?.detail ?? "", /naming is not coverage/u);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// command grants: attribution rather than coverage (APRV-202)
// ---------------------------------------------------------------------------

test("a command batch passes on its OWN granted run and not on a later edit", () => {
  const { root, cleanup } = scratchRoot("guard-batch");
  try {
    const unit = world(root);
    // The PR #187 shape: one approved script run that rewrites the file.
    const grant = grantAndRunCommand(
      unit,
      "batch",
      `node scripts/apply.mjs ${CHECKOUT}/CLAUDE.md`,
      1,
    );
    const changed = {
      base: blob("head", "old body", "tail"),
      head: blob("head", "rewritten body", "tail"),
    };

    const own = evaluateProtectedPaths(
      inputFor(unit, ["CLAUDE.md"], { changeTsFor: () => at(5), blobsFor: () => changed }),
    );
    assert.equal(own.ok, true, JSON.stringify(own.findings));
    assert.equal(own.findings[0]?.evidence, "granted-command");
    assert.equal(own.findings[0]?.seq, grant.seq);
    assert.match(own.findings[0]?.detail ?? "", /attribution window|brackets the commit/u);

    // A later, unrelated edit to the same file. The grant is still inside the
    // seven-day path window, and its RUN is a day away from this commit, so it
    // attributes nothing: the batch produced some earlier change, not this one.
    const later = evaluateProtectedPaths(
      inputFor(unit, ["CLAUDE.md"], {
        changeTsFor: () => at(60 * 24),
        blobsFor: () => ({
          base: changed.head,
          head: blob("head", "rewritten body", "a later ungranted edit", "tail"),
        }),
      }),
    );
    assert.equal(later.ok, false, JSON.stringify(later.findings));
    assert.equal(later.findings[0]?.code, "uncovered-hunk");
    assert.match(later.findings[0]?.detail ?? "", /outside the .* attribution window/u);
  } finally {
    cleanup();
  }
});

test("a granted command nobody ran attributes nothing", () => {
  const { root, cleanup } = scratchRoot("guard-unspent");
  try {
    const unit = world(root);
    // Granted and never spent: no execution.started, so the log does not say
    // the command ever ran, and a command that never ran wrote no bytes.
    grantEdit(unit, "one", commandMaterial(`cp /tmp/draft.md ${CHECKOUT}/SPEC.md`), 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({ base: blob("old"), head: blob("new") }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /never spent/u);
  } finally {
    cleanup();
  }
});

test("a granted command that ran AFTER the commit did not produce it", () => {
  const { root, cleanup } = scratchRoot("guard-after");
  try {
    const unit = world(root);
    // Granted and run four hours after the commit: inside a symmetric window
    // and behind the change in time. This is the real shape that would have
    // laundered PR #187's SPEC.md change onto an APRV-203 batch the next day.
    grantAndRunCommand(unit, "late", `node scripts/apply.mjs ${CHECKOUT}/SPEC.md`, 60 * 4);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        changeTsFor: () => at(1),
        blobsFor: () => ({ base: blob("old"), head: blob("new") }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /AFTER the commit/u);
  } finally {
    cleanup();
  }
});

test("a granted command that wrote a COPY of the path elsewhere covers nothing", () => {
  const { root, cleanup } = scratchRoot("guard-dryrun");
  try {
    const unit = world(root);
    // The real shape from the log: PR #187's SPEC.md change had three grants
    // whose commands wrote `$SCRATCH/dry/SPEC.md`, a dry run into a temporary
    // directory. Every one classifies policy.edit on a path ending SPEC.md,
    // and not one of them touched the file the pull request changed.
    grantAndRunCommand(unit, "dry", "cp /repo/SPEC.md /tmp/scratch/dry/SPEC.md", 1);

    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        blobsFor: () => ({ base: blob("old"), head: blob("new") }),
      }),
    );
    assert.equal(report.ok, false, JSON.stringify(report.findings));
    assert.equal(report.findings[0]?.code, "uncovered-hunk");
    assert.match(report.findings[0]?.detail ?? "", /a copy of the file elsewhere/u);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// fail closed
// ---------------------------------------------------------------------------

test("a missing log fails closed with its own code", () => {
  const { root, cleanup } = scratchRoot("guard-nolog");
  try {
    const unit = world(root);
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { records: null, logStatus: "missing" }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "log-missing");
  } finally {
    cleanup();
  }
});

test("a log that does not verify is never read for evidence", () => {
  const { root, cleanup } = scratchRoot("guard-badlog");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);
    // The grant IS in this log; an unverified chain still refuses to use it.
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], {
        records: null,
        logStatus: "unverified",
        logDetail: "hash-mismatch at seq 4",
      }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "log-unverified");
    assert.match(report.findings[0]?.detail ?? "", /hash-mismatch at seq 4/u);
    assert.match(report.findings[0]?.detail ?? "", /unverified records/u);
  } finally {
    cleanup();
  }
});

test("a grant whose payload the committed store does not carry is not evidence", () => {
  const { root, cleanup } = scratchRoot("guard-unresolved");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/SPEC.md"), 1);
    // The store the head tree carries is empty: the bytes cannot be read, so
    // the grant proves nothing about which path it authorized.
    const report = evaluateProtectedPaths(
      inputFor(unit, ["SPEC.md"], { payloadFor: () => null }),
    );
    assert.equal(report.ok, false);
    assert.equal(report.findings[0]?.code, "no-evidence");
    assert.match(report.findings[0]?.detail ?? "", /could not be resolved/u);
  } finally {
    cleanup();
  }
});

test("several protected paths are reported one by one, passes beside failures", () => {
  const { root, cleanup } = scratchRoot("guard-mixed");
  try {
    const unit = world(root);
    grantEdit(unit, "one", fileMaterial("/repo/CLAUDE.md"), 1);
    const report = evaluateProtectedPaths(inputFor(unit, ["CLAUDE.md", "SPEC.md"]));
    assert.equal(report.ok, false);
    assert.equal(report.findings.length, 2);
    assert.equal(report.findings[0]?.ok, true);
    assert.equal(report.findings[1]?.ok, false);
    const rendered = renderGuardReport(report);
    assert.match(rendered, /PASS CLAUDE\.md \[granted-file\]/u);
    assert.match(rendered, /FAIL SPEC\.md \[no-evidence\]/u);
  } finally {
    cleanup();
  }
});
