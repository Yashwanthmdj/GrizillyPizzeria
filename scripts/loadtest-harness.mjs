#!/usr/bin/env node
/**
 * Lightweight concurrency smoke harness for STAGING only.
 * Simulates N clients polling sync + fetching shop snapshot.
 * Does not place real payments or mutate production.
 *
 *   node scripts/loadtest-harness.mjs --base http://127.0.0.1:3100 --users 50 --seconds 20
 */
const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const base = String(flag("--base", "")).replace(/\/$/, "");
const users = Math.max(1, Number(flag("--users", "50")) || 50);
const seconds = Math.max(5, Number(flag("--seconds", "20")) || 20);

if (!base || /grizzly|201\.18\.204\.130/i.test(base)) {
  console.error("Refusing to run: pass an explicit staging --base URL (not production).");
  console.error("Example: node scripts/loadtest-harness.mjs --base http://127.0.0.1:3100 --users 50");
  process.exit(1);
}

const latencies = [];
const errors = [];
let syncBytes = 0;
let shopBytes = 0;
let ops = 0;

async function oneCycle(id) {
  const t0 = performance.now();
  try {
    const shop = await fetch(`${base}/`);
    const html = await shop.text();
    shopBytes += html.length;
    // Prefer sync RPC shape if exposed; otherwise hit SSE ready with short Abort.
    const sync = await fetch(`${base}/api/sync/stream?since=0`, {
      headers: { Accept: "text/event-stream" },
      signal: AbortSignal.timeout(2500),
    }).catch(() => null);
    if (sync?.ok && sync.body) {
      const reader = sync.body.getReader();
      const { value } = await reader.read();
      if (value) syncBytes += value.byteLength;
      await reader.cancel().catch(() => {});
    }
    latencies.push(performance.now() - t0);
    ops += 1;
  } catch (error) {
    errors.push(String(error?.message || error));
  }
}

console.log(JSON.stringify({ starting: true, base, users, seconds }, null, 2));
const end = Date.now() + seconds * 1000;
const workers = Array.from({ length: users }, (_, i) =>
  (async () => {
    while (Date.now() < end) {
      await oneCycle(i);
      await new Promise((r) => setTimeout(r, 800 + Math.random() * 1200));
    }
  })(),
);
await Promise.all(workers);

latencies.sort((a, b) => a - b);
const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0;

const report = {
  base,
  users,
  seconds,
  ops,
  errors: errors.length,
  errorSamples: errors.slice(0, 5),
  cycleP50Ms: Number(pct(50).toFixed(1)),
  cycleP95Ms: Number(pct(95).toFixed(1)),
  avgShopBytes: ops ? Math.round(shopBytes / ops) : 0,
  avgSyncChunkBytes: ops ? Math.round(syncBytes / ops) : 0,
  nextTierHint: users < 300 ? `Re-run with --users ${users < 100 ? 100 : users < 200 ? 200 : 300}` : "At 300 — review errors/p95 before go-live",
};

console.log(JSON.stringify(report, null, 2));
if (errors.length > ops * 0.05) process.exit(2);
