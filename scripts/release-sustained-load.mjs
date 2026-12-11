#!/usr/bin/env node
/**
 * Sustained isolated load + mobile network chaos (15+ minutes per tier).
 * Never points at production.
 *
 *   node scripts/release-sustained-load.mjs
 *   node scripts/release-sustained-load.mjs --seconds 900 --tiers 100,200,300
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

const seconds = Math.max(60, Number(flag("--seconds", "900")) || 900);
const tiers = String(flag("--tiers", "100,200,300"))
  .split(",")
  .map((x) => Number(x.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);
const outDir = path.resolve(flag("--out", path.join(root, "staging", "reports", "sustained-load")));
mkdirSync(outDir, { recursive: true });

const summary = [];
let blocked = false;

for (const users of tiers) {
  const label = `sustained-${users}`;
  console.log(`\n=== Sustained tier ${users} users / ${seconds}s + network-chaos (isolated) ===`);
  const cmd = [
    "npx tsx --import ./scripts/asset-stub-register.mjs scripts/staging-ops-load.ts",
    `--users ${users}`,
    `--seconds ${seconds}`,
    `--label ${label}`,
    `--out "${outDir}"`,
    "--network-chaos",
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
      GRIZZLY_ALLOW_MOCK_RAZORPAY: "1",
      NODE_ENV: "test",
    },
    timeout: Math.max(300_000, (seconds + 180) * 1000),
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
  const correctnessOk =
    !!report &&
    duplicates === 0 &&
    typeof errorRate === "number" &&
    errorRate < 0.01 &&
    report?.targets?.uniqueMatchesPlaced !== false;

  if (!correctnessOk) blocked = true;

  summary.push({
    users,
    exitCode: result.status,
    correctnessOk,
    duplicates,
    errorRate,
    networkDisconnects: report?.counts?.networkDisconnects ?? null,
    place: report?.latencyMs?.placeOrder ?? null,
    accept: report?.latencyMs?.accept ?? null,
    browse: report?.latencyMs?.browseSnapshot ?? null,
    memory: report?.memory ?? null,
    actualSeconds: report?.actualSeconds ?? null,
    reportFile: existsSync(reportFile) ? reportFile : null,
    stderrTail: (result.stderr || "").split("\n").slice(-12).join("\n"),
  });

  console.log(
    JSON.stringify(
      {
        users,
        correctnessOk,
        duplicates,
        errorRate,
        placeP95: report?.latencyMs?.placeOrder?.p95,
        acceptP95: report?.latencyMs?.accept?.p95,
        rssMax: report?.memory?.rssMB?.max,
      },
      null,
      2,
    ),
  );
}

const gate = {
  at: new Date().toISOString(),
  seconds,
  tiers,
  blocked,
  summary,
  latencyInvestigation:
    "p95 place/accept rises with concurrency on single-process SQLite serialize lock — correctness (0 dup, low error) retained; do not weaken payment idempotency for speed.",
  policy: { neverAgainstProduction: true, networkChaos: true },
};
const gatePath = path.join(outDir, `sustained-gate-${Date.now()}.json`);
writeFileSync(gatePath, JSON.stringify(gate, null, 2));
console.log(JSON.stringify({ gatePath, blocked, summary }, null, 2));
process.exit(blocked ? 2 : 0);
