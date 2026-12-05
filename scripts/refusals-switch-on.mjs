#!/usr/bin/env node
/**
 * The switch-on measurements for the refusal record (APRV-548, SPEC.md §8
 * amended APRV-547). DELIVERED, NOT RUN AS A GATE: `npm test` never runs it,
 * and its numbers are the gate on turning `audit.record_refusals` on by default
 * or on a resident's box, not on the build that ships the switch off.
 *
 * Everything runs in temporary homes under the OS temp directory, through the
 * built CLI (`npm run build` first). It never reads or writes a live approval
 * home or log.
 *
 *   node scripts/refusals-switch-on.mjs            # the full list
 *   node scripts/refusals-switch-on.mjs --smoke    # every item, small numbers
 *   node scripts/refusals-switch-on.mjs --json     # one JSON object at the end
 *   node scripts/refusals-switch-on.mjs --full-disk-dir <dir>
 *       <dir> is an empty directory on a small volume the operator filled to
 *       within a few KiB (a disk image, say). Without it the full-disk item is
 *       reported as not measured.
 *
 * What it prints, item by item (the switch-on list):
 *   1. disk: the ledger still appends with the sibling file at its cap; and,
 *      with --full-disk-dir, what each harness's hook does on a full disk (it
 *      must deny, as today);
 *   2. flood: refusals at a stated rate from separate processes with rotating
 *      sessions, concurrently: peak child count, child memory and CPU, records
 *      written against refusals issued, and the latency of a concurrent allow;
 *   3. the latency of an allow per harness with 100 children running;
 *   4. the dead-holder lock: how often the flood left the sibling lock behind,
 *      and whether the operator's unlock cleared it;
 *   5. the bound on one record's bytes, and what happens when the cap record's
 *      own append fails;
 *   6. the time a recorded deny adds to the hook, per harness (switch off
 *      against switch on).
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(ROOT, "dist", "src", "cli", "main.js");
const CHILD = join(ROOT, "dist", "src", "cli", "refusal-child.js");
if (!existsSync(CLI) || !existsSync(CHILD)) {
  process.stderr.write("refusals-switch-on: run `npm run build` first\n");
  process.exit(2);
}
const { appendRefusal } = await import(join(ROOT, "dist", "src", "core", "refusals-log.js"));
const { unlockRefusals, verifyRefusals } = await import(join(ROOT, "dist", "src", "core", "refusals-verify.js"));
const { refusalPayload, REFUSALS_CAP_BYTES } = await import(join(ROOT, "dist", "src", "core", "refusal-record.js"));
const { setAppendWriteLayerForTests, appendWriteLayer } = await import(join(ROOT, "dist", "src", "core", "log-write-layer.js"));
const { HARNESS_KINDS } = await import(join(ROOT, "dist", "src", "core", "harness-version.js"));

const args = process.argv.slice(2);
const SMOKE = args.includes("--smoke");
const JSON_OUT = args.includes("--json");
const fullDiskAt = args.indexOf("--full-disk-dir");
const FULL_DISK_DIR = fullDiskAt === -1 ? null : args[fullDiskAt + 1] ?? null;

const N = SMOKE
  ? { flood: 20, rate: 20, concurrency: 4, children: 10, timing: 3, capRecords: 50 }
  : { flood: 600, rate: 50, concurrency: 16, children: 100, timing: 15, capRecords: null };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "approval-md-switch-on-")));
const results = {};
const say = (line) => {
  if (!JSON_OUT) process.stdout.write(`${line}\n`);
};

function policy(on) {
  return [
    "# Policy",
    "",
    "```yaml approval-policy",
    'version: "0.1"',
    "defaults:",
    "  autonomy: manual",
    '  approval_ttl: "1h"',
    "  on_expiry: reject",
    "classes:",
    "  read.*:",
    "    autonomy: autonomous",
    "  files.write.*:",
    "    autonomy: autonomous",
    "  network.call:",
    "    autonomy: human-only",
    "  policy.core:",
    "    autonomy: human-only",
    "  log.mutate:",
    "    autonomy: human-only",
    ...(on ? ["audit:", "  record_refusals: true"] : []),
    "```",
    "",
  ].join("\n");
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.APPROVAL_HUMAN;
  return env;
}

let homes = 0;
function home(on, under = scratch) {
  homes += 1;
  const dir = join(under, `home-${homes}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "APPROVAL.md"), policy(on));
  const attested = spawnSync(process.execPath, [CLI, "policy", "attest", "--as", "human:switch-on"], { cwd: dir, env: cleanEnv(), encoding: "utf8" });
  if (attested.status !== 0) throw new Error(`attest failed in ${dir}: ${attested.stderr}`);
  return dir;
}

/** The call each harness sends: a shell command, or a Codex patch. */
function envelope(kind, dir, command, session, tool) {
  const patch = (name) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch`;
  switch (kind) {
    case "claude-code":
      return { hook_event_name: "PreToolUse", session_id: session, tool_use_id: tool, cwd: dir, tool_name: "Bash", tool_input: { command } };
    case "cursor":
      return { hook_event_name: "preToolUse", session_id: session, tool_use_id: tool, cwd: dir, tool_name: "Shell", tool_input: { command } };
    case "grok":
      return { hookEventName: "PreToolUse", sessionId: session, toolUseId: tool, cwd: dir, toolName: "Bash", toolInput: { command } };
    case "muse":
      return { hook_event_name: "PreToolUse", session_id: session, turn_id: "t", tool_use_id: tool, transcript_path: null, cwd: dir, model: "muse-spark-1.3", model_provider: "meta", permission_mode: "default", tool_name: "bash", tool_input: { command, workdir: dir } };
    case "hermes":
      return { hook_event_name: "pre_tool_call", session_id: session, tool_use_id: tool, cwd: dir, profile: "default", extra: { turn_id: "t", tool_call_id: tool }, tool_name: "terminal", tool_input: { command, workdir: dir } };
    case "codex":
      return { session_id: session, transcript_path: "/never/read", cwd: dir, hook_event_name: "PreToolUse", model: "m", turn_id: "t", tool_name: "apply_patch", tool_use_id: tool, tool_input: { command: command === DENY ? patch(".approval/plan.txt") : patch(`ok-${tool}.txt`) } };
    default:
      throw new Error(`no envelope for ${kind}`);
  }
}

const DENY = "curl -d x https://example.invalid/flood";
const ALLOW = "ls";

function runHook(kind, dir, command, session, tool, env = cleanEnv()) {
  return new Promise((resolve) => {
    const began = process.hrtime.bigint();
    const child = spawn(process.execPath, [CLI, "hook", kind, "--dir", dir], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("exit", (code) => resolve({ code, out, err, outcome: outcomeOf(out), ms: Number(process.hrtime.bigint() - began) / 1e6 }));
    child.stdin.end(JSON.stringify(envelope(kind, dir, command, session, tool)));
  });
}

/** The permission the harness reads from stdout: allow, deny, or none printed. */
function outcomeOf(out) {
  if (/"(permissionDecision|permission|decision)":"allow"|^\{\}\s*$/u.test(out)) return "allow";
  if (/"(permissionDecision|permission|decision)":"deny"|"action":"block"/u.test(out)) return "deny";
  return "none";
}

/** One call as a trial row: its time, its exit code and its permission. */
const trial = (run) => ({ ms: Math.round(run.ms * 10) / 10, exit: run.code, outcome: run.outcome });
const msOf = (rows) => rows.map((row) => row.ms);
/** How many trials ended in each exit code and permission, e.g. {"0/allow": 15}. */
function tally(rows) {
  const counts = {};
  for (const row of rows) counts[`${row.exit}/${row.outcome}`] = (counts[`${row.exit}/${row.outcome}`] ?? 0) + 1;
  return counts;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? null : Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10;
};
const p95 = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? null : Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] * 10) / 10;
};

/** The hook-spawned children alive right now, with their memory and CPU (ps). */
function childStats() {
  const ps = spawnSync("ps", ["-axo", "pid=,rss=,pcpu=,command="], { encoding: "utf8" });
  const rows = (ps.stdout ?? "").split("\n").filter((line) => line.includes("refusal-child.js"));
  const rss = rows.map((line) => Number(line.trim().split(/\s+/u)[1]) || 0);
  const cpu = rows.map((line) => Number(line.trim().split(/\s+/u)[2]) || 0);
  return { count: rows.length, rssKb: rss.reduce((a, b) => a + b, 0), cpu: Math.round(cpu.reduce((a, b) => a + b, 0) * 10) / 10 };
}

function lines(path) {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0) : [];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitQuiet(path, limitMs = 60_000) {
  const until = Date.now() + limitMs;
  while (Date.now() < until && (childStats().count > 0 || existsSync(`${path}.lock`))) await sleep(100);
}

const payload = () =>
  refusalPayload({ code: "hook-class-human-only", harness: "claude-code", callKind: "shell", segments: [{ class: "network.call", rule: "curl" }], classes: ["network.call"] }, null, null);

try {
  // 1. Disk.
  {
    const dir = home(true);
    const ledger = join(dir, ".approval", "log", "events.jsonl");
    const sibling = join(dir, ".approval", "log", "refusals.jsonl");
    const cap = N.capRecords === null ? REFUSALS_CAP_BYTES : undefined;
    let written = 0;
    const began = Date.now();
    for (;;) {
      const outcome = appendRefusal(sibling, { event: "audit.call_refused", task: `hook:fill:${written}`, payload: payload() }, cap === undefined ? { capBytes: 1 + (N.capRecords ?? 0) * 600 } : {});
      if (outcome.outcome !== "written") break;
      written += 1;
      if (outcome.record.event === "audit.refusals_capped") break;
    }
    const size = statSync(sibling).size;
    const before = readFileSync(ledger).length;
    const allow = await runHook("claude-code", dir, ALLOW, "disk", "allow-1");
    const after = readFileSync(ledger).length;
    results.disk = {
      sibling_bytes: size,
      sibling_records: written,
      fill_seconds: Math.round((Date.now() - began) / 100) / 10,
      cap_bytes: cap ?? `smoke: ${1 + (N.capRecords ?? 0) * 600}`,
      ledger_appended_with_sibling_at_cap: after > before && allow.out.includes('"allow"'),
    };
    say(`1. disk: sibling at ${size} bytes (${written} records, ${results.disk.fill_seconds}s to fill); an allow beside it appended to the ledger: ${results.disk.ledger_appended_with_sibling_at_cap}`);
    if (FULL_DISK_DIR === null) {
      results.full_disk = "not measured: pass --full-disk-dir <dir on a nearly full volume>";
      say(`   full disk: ${results.full_disk}`);
    } else {
      const full = {};
      for (const kind of HARNESS_KINDS) {
        const where = home(true, FULL_DISK_DIR);
        const run = await runHook(kind, where, DENY, "full", `full-${kind}`);
        // Only an errno the run actually printed is claimed; nothing is inferred.
        const errno = /\b(E[A-Z]{3,})\b/u.exec(`${run.out}\n${run.err}`)?.[1] ?? "not observed";
        full[kind] = { exit: run.code, outcome: run.outcome, errno };
      }
      results.full_disk = full;
      say(`   full disk, per harness: ${JSON.stringify(full)}`);
    }
  }

  // 2 and 4. The flood, with a concurrent allow.
  {
    const dir = home(true);
    const sibling = join(dir, ".approval", "log", "refusals.jsonl");
    const baseline = [];
    for (let index = 0; index < N.timing; index += 1) baseline.push(trial(await runHook("claude-code", dir, ALLOW, "base", `b-${index}`)));
    let issued = 0;
    let peak = { count: 0, rssKb: 0, cpu: 0 };
    const sampler = setInterval(() => {
      const now = childStats();
      if (now.count > peak.count) peak = now;
    }, 50);
    const allowDuring = [];
    const denies = [];
    const floodBegan = Date.now();
    const intervalMs = 1000 / N.rate;
    const inFlight = new Set();
    const allowLoop = (async () => {
      let index = 0;
      while (issued < N.flood) {
        allowDuring.push(trial(await runHook("claude-code", dir, ALLOW, "during", `a-${index++}`)));
      }
    })();
    for (; issued < N.flood; issued += 1) {
      while (inFlight.size >= N.concurrency) await Promise.race(inFlight);
      const session = `flood-${issued % 7}`; // rotating sessions
      const run = runHook(HARNESS_KINDS[issued % HARNESS_KINDS.length], dir, DENY, session, `d-${issued}`);
      inFlight.add(run);
      run.then((done) => {
        denies.push(trial(done));
        inFlight.delete(run);
      });
      await sleep(intervalMs);
    }
    await Promise.all(inFlight);
    await allowLoop;
    clearInterval(sampler);
    await waitQuiet(sibling);
    const recorded = lines(sibling).length;
    const lockLeft = existsSync(`${sibling}.lock`);
    const unlock = lockLeft ? unlockRefusals(sibling) : { kind: "none" };
    results.flood = {
      refusals_issued: issued,
      rate_per_second: N.rate,
      concurrency: N.concurrency,
      seconds: Math.round((Date.now() - floodBegan) / 100) / 10,
      records_written: recorded,
      unrecorded_share: Math.round((1 - recorded / issued) * 1000) / 1000,
      peak_children: peak.count,
      peak_children_rss_kb: peak.rssKb,
      peak_children_cpu_percent: peak.cpu,
      allow_ms_alone: { median: median(msOf(baseline)), p95: p95(msOf(baseline)), outcomes: tally(baseline) },
      allow_ms_during_flood: { median: median(msOf(allowDuring)), p95: p95(msOf(allowDuring)), n: allowDuring.length, outcomes: tally(allowDuring) },
      deny_outcomes: tally(denies),
      trials: { alone: baseline, during: allowDuring, denies },
      chain: verifyRefusals(sibling).status,
    };
    results.dead_holder_lock = { lock_left_after_flood: lockLeft, unlock: unlock.kind };
    say(`2. flood: ${issued} refusals at ${N.rate}/s, ${N.concurrency} at once (outcomes ${JSON.stringify(results.flood.deny_outcomes)}): ${recorded} recorded (unrecorded share ${results.flood.unrecorded_share}), peak ${peak.count} children, ${peak.rssKb} KiB, ${peak.cpu}% CPU; allow median ${results.flood.allow_ms_alone.median}ms alone ${JSON.stringify(results.flood.allow_ms_alone.outcomes)}, ${results.flood.allow_ms_during_flood.median}ms during (p95 ${results.flood.allow_ms_during_flood.p95}ms) ${JSON.stringify(results.flood.allow_ms_during_flood.outcomes)}; chain ${results.flood.chain}`);
    say(`4. dead-holder lock: left after the flood: ${lockLeft}; operator unlock: ${unlock.kind}`);
  }

  // 3. An allow per harness with N.children children running (stalled in their fsync).
  {
    const dir = home(true);
    const sibling = join(dir, ".approval", "log", "refusals.jsonl");
    const alone = {};
    for (const kind of HARNESS_KINDS) {
      const rows = [];
      for (let index = 0; index < N.timing; index += 1) rows.push(trial(await runHook(kind, dir, ALLOW, "alone", `x-${kind}-${index}`)));
      alone[kind] = { median_ms: median(msOf(rows)), outcomes: tally(rows), trials: rows };
    }
    // Each child writes its own file (one lock each), so all of them are alive
    // at once inside their stalled fsync, as a flood across many homes would be.
    // The stall outlives every trial below by a margin; each trial still counts
    // the live children at its start and end and is marked invalid if any died.
    const stallMs = HARNESS_KINDS.length * N.timing * 2_000 + 30_000;
    const stalled = cleanEnv({ APPROVAL_REFUSAL_CHILD_STALL_MS: String(stallMs) });
    const kidFiles = [];
    for (let index = 0; index < N.children; index += 1) {
      const logDir = join(scratch, "kids", `k-${index}`, "log");
      mkdirSync(logDir, { recursive: true });
      const path = join(logDir, "refusals.jsonl");
      kidFiles.push(path);
      const message = JSON.stringify({ v: 1, refusals_path: path, policy_path: join(dir, "APPROVAL.md"), task: `hook:children:${index}`, payload: payload() });
      const kid = spawn(process.execPath, [CHILD], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: stalled });
      kid.stdin.end(`${message}\n`);
      kid.unref();
    }
    await sleep(1_500);
    const running = childStats();
    const during = {};
    for (const kind of HARNESS_KINDS) {
      const rows = [];
      for (let index = 0; index < N.timing; index += 1) {
        const startChildren = childStats().count;
        const row = trial(await runHook(kind, dir, ALLOW, "with-children", `y-${kind}-${index}`));
        const endChildren = childStats().count;
        rows.push({ ...row, children_start: startChildren, children_end: endChildren, valid: startChildren === N.children && endChildren === N.children });
      }
      const valid = rows.filter((row) => row.valid);
      during[kind] = { median_ms_valid: median(msOf(valid)), valid: valid.length, invalid: rows.length - valid.length, outcomes: tally(rows), trials: rows };
    }
    results.allow_with_children = { children_started: N.children, children_running: running.count, children_rss_kb: running.rssKb, stall_ms: stallMs, alone, with_children: during };
    say(`3. allow with ${running.count} of ${N.children} children running (${running.rssKb} KiB, stall ${stallMs}ms): per harness alone ${JSON.stringify(Object.fromEntries(Object.entries(alone).map(([k, v]) => [k, [v.median_ms, v.outcomes]])))}, with children ${JSON.stringify(Object.fromEntries(Object.entries(during).map(([k, v]) => [k, [v.median_ms_valid, v.outcomes, `${v.valid} valid, ${v.invalid} invalid`]])))}`);
    await waitQuiet(sibling, stallMs + 30_000);
    results.allow_with_children.children_records = kidFiles.filter((path) => lines(path).length === 1).length;
  }

  // 5. One record's bytes at its largest, and the cap record's own append failing.
  {
    const long = "x".repeat(200);
    const worst = refusalPayload(
      { code: "hook-harness-cap-too-short", harness: "claude-code", callKind: "native_tool", segments: Array.from({ length: 40 }, () => ({ class: long, rule: long })), classes: Array.from({ length: 20 }, () => long) },
      { command_hmac: `hmac-sha256:${"f".repeat(64)}`, hmac_key_id: "f".repeat(16) },
      "f".repeat(64),
    );
    const dir = home(true);
    const sibling = join(dir, ".approval", "log", "refusals.jsonl");
    appendRefusal(sibling, { event: "audit.call_refused", task: `hook:${"s".repeat(500)}:${"t".repeat(500)}`, payload: worst });
    const first = statSync(sibling).size;
    appendRefusal(sibling, { event: "audit.call_refused", task: `hook:${"s".repeat(500)}:${"t".repeat(500)}`, payload: worst });
    const largest = statSync(sibling).size - first;
    const real = appendWriteLayer();
    setAppendWriteLayerForTests({ ...real, fsync: () => { throw Object.assign(new Error("EIO: injected for the measurement"), { code: "EIO" }); } });
    let capFailure;
    try {
      capFailure = appendRefusal(sibling, { event: "audit.call_refused", task: "hook:cap:x", payload: payload() }, { capBytes: 1 });
    } finally {
      setAppendWriteLayerForTests(null);
    }
    const next = appendRefusal(sibling, { event: "audit.call_refused", task: "hook:cap:y", payload: payload() }, { capBytes: 1 });
    results.record_bound = {
      largest_record_bytes: largest,
      note: "segments at 32, classes at 8, every name hashed, a 1,024-character task: the most one refusal record can be",
      cap_record_append_failure: { outcome: capFailure.outcome, event: capFailure.record?.event ?? null, then: next.outcome === "not-written" ? next.reason : next.outcome },
    };
    say(`5. largest refusal record: ${largest} bytes; a cap record whose fsync fails: ${capFailure.outcome} (${capFailure.record?.event ?? "-"}), and the next writer: ${results.record_bound.cap_record_append_failure.then}`);
  }

  // 6. The time a recorded deny adds, per harness.
  {
    const off = home(false);
    const on = home(true);
    const added = {};
    for (const kind of HARNESS_KINDS) {
      const offRows = [];
      const onRows = [];
      for (let index = 0; index < N.timing; index += 1) {
        offRows.push(trial(await runHook(kind, off, DENY, "time", `off-${kind}-${index}`)));
        onRows.push(trial(await runHook(kind, on, DENY, "time", `on-${kind}-${index}`)));
      }
      const offMs = median(msOf(offRows));
      const onMs = median(msOf(onRows));
      added[kind] = { off_median_ms: offMs, on_median_ms: onMs, added_ms: Math.round(((onMs ?? 0) - (offMs ?? 0)) * 10) / 10, off_outcomes: tally(offRows), on_outcomes: tally(onRows), trials: { off: offRows, on: onRows } };
    }
    await waitQuiet(join(on, ".approval", "log", "refusals.jsonl"));
    results.deny_added_ms = added;
    say(`6. time a recorded deny adds to the hook, per harness: ${JSON.stringify(Object.fromEntries(Object.entries(added).map(([k, v]) => [k, { off: v.off_median_ms, on: v.on_median_ms, added: v.added_ms, off_outcomes: v.off_outcomes, on_outcomes: v.on_outcomes }])))}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (JSON_OUT) process.stdout.write(`${JSON.stringify({ smoke: SMOKE, ...results })}\n`);
