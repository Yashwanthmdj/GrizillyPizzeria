#!/usr/bin/env node
/**
 * Mandatory isolated load gate for release procedure.
 * Runs 100 / 200 / 300 concurrent active-user tiers against in-process staging harness.
 * NEVER accepts a production URL. Critical correctness failures block (exit 2).
 *
 *   node scripts/release-load-gate.mjs
 *   node scripts/release-load-gate.mjs --seconds 45 --tiers 100,200,300
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const seconds = Math.max(20, Number(flag("--seconds", "40")) || 40);
const tiers = String(flag("--tiers", "100,200,300"))
  .split(",")
  .map((x) => Number(x.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);
const outDir = path.resolve(flag("--out", path.join(root, "staging", "reports", "release-gate")));
mkdirSync(outDir, { recursive: true });

if (!tiers.length) {
  console.error("No tiers specified");
  process.exit(2);
}

const summary = [];
let blocked = false;

for (const users of tiers) {
  const label = `release-${users}`;
  console.log(`\n=== Load tier ${users} users / ${seconds}s (isolated) ===`);
  const cmd = [
    "npx tsx --import ./scripts/asset-stub-register.mjs scripts/staging-ops-load.ts",
    `--users ${users}`,
    `--seconds ${seconds}`,
    `--label ${label}`,
    `--out "${outDir}"`,
  ].join(" ");
  const result = spawnSync(cmd, {
    cwd: root,
    encoding: "utf8",
    shell: true,
    env: {
      ...process.env,
      INTERAKT_ENABLED: "false",
      RAZORPAY_MODE: "test",
      GRIZZLY_MOCK_RAZORPAY: "1",
    },
    timeout: Math.max(180_000, (seconds + 120) * 1000),
  });

  const reportFile = path.join(outDir, `${label}-sustained.json`);
  let report = null;
  if (existsSync(reportFile)) {
    try {
      report = JSON.parse(readFileSync(reportFile, "utf8"));
    } catch {
      report = null;
    }
  }

  const duplicates = report?.counts?.duplicates ?? null;
  const errorRate = report?.counts?.errorRate ?? null;
  const uniqueOk = report?.targets?.uniqueMatchesPlaced !== false && duplicates === 0;
  const correctnessOk =
    !!report &&
    duplicates === 0 &&
    typeof errorRate === "number" &&
    errorRate < 0.01 &&
    uniqueOk;
  // Latency targets are measured and reported; only correctness blocks deploy.
  const performanceOk = report?.targets?.passed === true;
  const criticalFail = !correctnessOk;

  if (criticalFail) blocked = true;

  summary.push({
    users,
    exitCode: result.status,
    correctnessOk,
    performanceOk,
    passed: correctnessOk,
    duplicates,
    errorRate,
    placeP95: report?.latencyMs?.placeOrder?.p95 ?? null,
    acceptP95: report?.latencyMs?.accept?.p95 ?? null,
    rssMaxMB: report?.memory?.rssMB?.max ?? null,
    reportFile: existsSync(reportFile) ? reportFile : null,
    stderrTail: (result.stderr || "").split("\n").slice(-8).join("\n"),
  });

  if (criticalFail) {
    console.error(`Tier ${users} CRITICAL correctness FAILED — blocking release gate`);
  } else if (!performanceOk) {
    console.warn(`Tier ${users} correctness OK; latency targets missed (non-blocking for deploy gate)`);
  } else {
    console.log(`Tier ${users} passed (correctness + latency)`);
  }
}

const gatePath = path.join(outDir, `gate-${Date.now()}.json`);
const gate = {
  at: new Date().toISOString(),
  seconds,
  tiers,
  blocked,
  summary,
  policy: {
    neverAgainstProduction: true,
    criticalCorrectnessBlocksDeploy: true,
    networkInstabilityNote:
      "HTTP slow/unstable network simulation is covered by scripts/staging-browser-network.mjs and staging-http-load.mjs on an isolated staging base URL — not live production.",
  },
};
writeFileSync(gatePath, JSON.stringify(gate, null, 2));
console.log(JSON.stringify({ gatePath, blocked, summary }, null, 2));
process.exit(blocked ? 2 : 0);
