#!/usr/bin/env node
/**
 * HTTP/SSE staging load against local isolated server only.
 *   node scripts/staging-http-load.mjs --base http://127.0.0.1:3100 --users 50 --seconds 120
 */
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const base = String(flag("--base", "")).replace(/\/$/, "");
const users = Math.max(1, Number(flag("--users", "50")) || 50);
const seconds = Math.max(20, Number(flag("--seconds", "120")) || 120);
const label = flag("--label", `http-${users}`);
/** Long-lived SSE per user (realistic) vs brief open/close churn. */
const steadySse = args.includes("--steady-sse");
const sseTimeoutMs = Math.max(2000, Number(flag("--sse-timeout-ms", steadySse ? "15000" : "8000")) || 8000);
const outDir = path.resolve(flag("--out", path.join(process.cwd(), "staging", "reports")));
mkdirSync(outDir, { recursive: true });

if (!base || /201\.18\.204\.130|grizzlypizzeria\.com/i.test(base)) {
  console.error("Refusing: pass staging --base only (localhost / isolated host).");
  process.exit(1);
}

const pageLat = [];
const assetLat = [];
const syncLat = [];
const menuLat = [];
let errors = 0;
const errorSamples = [];
let bytes = 0;
let sseAlive = 0;
let sseClosed = 0;

function pct(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function fetchTimed(url, bucket) {
  const t0 = performance.now();
  const res = await fetch(url, { redirect: "follow" });
  const buf = Buffer.from(await res.arrayBuffer());
  bytes += buf.length;
  bucket.push(performance.now() - t0);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return { res, buf };
}

async function openSseBrief(since = 0) {
  const t0 = performance.now();
  const res = await fetch(`${base}/api/sync/stream?since=${since}`, {
    headers: { Accept: "text/event-stream" },
    signal: AbortSignal.timeout(sseTimeoutMs),
  });
  if (!res.ok) throw new Error(`sse ${res.status}`);
  sseAlive += 1;
  const reader = res.body.getReader();
  const { value } = await reader.read();
  if (value) bytes += value.byteLength;
  await reader.cancel().catch(() => {});
  sseClosed += 1;
  syncLat.push(performance.now() - t0);
}

/** Hold one SSE open for the whole run; poll menu lightly (realistic customer tab). */
async function steadyWorker(id, endAt) {
  let reader = null;
  let ctrl = null;
  try {
    const t0 = performance.now();
    ctrl = new AbortController();
    const res = await fetch(`${base}/api/sync/stream?since=0`, {
      headers: { Accept: "text/event-stream" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`sse ${res.status}`);
    sseAlive += 1;
    reader = res.body.getReader();
    const first = await reader.read();
    if (first.value) bytes += first.value.byteLength;
    syncLat.push(performance.now() - t0);

    // Keep reading heartbeats/events without closing
    const pump = (async () => {
      while (Date.now() < endAt) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) bytes += value.byteLength;
      }
    })();

    while (Date.now() < endAt) {
      try {
        await fetchTimed(`${base}/menu`, menuLat);
        if (id % 5 === 0) await fetchTimed(`${base}/`, pageLat);
        if (id % 11 === 0) await fetchTimed(`${base}/brand/bear.png`, assetLat);
      } catch (error) {
        errors += 1;
        if (errorSamples.length < 10) errorSamples.push(String(error.message || error));
      }
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 3000));
    }
    ctrl.abort();
    await pump.catch(() => {});
  } catch (error) {
    errors += 1;
    if (errorSamples.length < 10) errorSamples.push(String(error.message || error));
  } finally {
    try {
      await reader?.cancel();
    } catch {
      /* ignore */
    }
    sseClosed += 1;
  }
}

async function worker(id, endAt) {
  while (Date.now() < endAt) {
    try {
      await fetchTimed(`${base}/`, pageLat);
      await fetchTimed(`${base}/menu`, menuLat);
      // Hit a few hashed assets from homepage is heavy; sample public brand once
      if (id % 7 === 0) await fetchTimed(`${base}/brand/bear.png`, assetLat);
      await openSseBrief(0);
    } catch (error) {
      errors += 1;
      if (errorSamples.length < 10) errorSamples.push(String(error.message || error));
    }
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
  }
}

const start = Date.now();
const endAt = start + seconds * 1000;
const runWorker = steadySse ? steadyWorker : worker;
await Promise.all(Array.from({ length: users }, (_, i) => runWorker(i, endAt)));
const dur = (Date.now() - start) / 1000;
const ops = pageLat.length + menuLat.length + syncLat.length + assetLat.length;
const report = {
  label,
  base,
  users,
  seconds,
  steadySse,
  actualSeconds: Number(dur.toFixed(1)),
  ops,
  rps: Number((ops / dur).toFixed(2)),
  errors,
  errorRate: Number((errors / Math.max(ops, 1)).toFixed(4)),
  bytesMB: Number((bytes / 1e6).toFixed(2)),
  sseOpened: sseAlive,
  sseClosed,
  latencyMs: {
    home: { p50: pct(pageLat, 50), p95: pct(pageLat, 95), p99: pct(pageLat, 99), n: pageLat.length },
    menu: { p50: pct(menuLat, 50), p95: pct(menuLat, 95), p99: pct(menuLat, 99), n: menuLat.length },
    sseFirstChunk: { p50: pct(syncLat, 50), p95: pct(syncLat, 95), p99: pct(syncLat, 99), n: syncLat.length },
    asset: { p50: pct(assetLat, 50), p95: pct(assetLat, 95), n: assetLat.length },
  },
  errorSamples,
  passed: errors / Math.max(ops, 1) < 0.01 && pct(menuLat, 95) < 5000 && pct(syncLat, 95) < 8000,
};
const file = path.join(outDir, `${label}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ reportFile: file, ...report }, null, 2));
process.exit(report.passed ? 0 : 2);
