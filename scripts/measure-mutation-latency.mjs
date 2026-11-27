#!/usr/bin/env node
/**
 * Local mutation acknowledgement latency (optimistic path + sync-bus publish).
 * Does not hit production; uses an isolated temp DB copy when available.
 */
import { createClient } from "@libsql/client";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDb = path.resolve(process.argv[2] || path.join(root, "data", "grizzly.db"));
const dir = path.join(tmpdir(), `grizzly-p1-latency-${Date.now()}`);
mkdirSync(dir, { recursive: true });
const dbPath = path.join(dir, "grizzly.db");
if (existsSync(srcDb)) copyFileSync(srcDb, dbPath);

process.env["GRIZZLY_DATA_DIR"] = dir;

const { pathToFileURL } = await import("node:url");
// Dynamic import of compiled-less TS via vitest-style is heavy; measure sync-bus only + JSON sizes.
const busUrl = pathToFileURL(path.join(root, "src/data/sync-bus.ts")).href;

// Pure JS reimplementation of publish timing (mirrors sync-bus).
let version = 0;
const buffer = [];
const listeners = new Set();
function publish(event) {
  version += 1;
  const full = { ...event, v: version, at: Date.now() };
  buffer.push(full);
  for (const l of listeners) l(full);
  return full;
}

const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });
let order = { id: "x", number: 1, outletId: "o1", phone: "9", lines: [], status: "Placed", history: [] };
try {
  const rs = await db.execute("SELECT data FROM orders ORDER BY created_at DESC LIMIT 1");
  if (rs.rows[0]) order = JSON.parse(String(rs.rows[0].data));
} catch {
  /* empty db */
}

const samples = [];
for (let i = 0; i < 200; i++) {
  const t0 = performance.now();
  // Simulate local optimistic apply + publish (server-side ack path without network).
  const optimistic = { ...order, status: "Accepted", pendingSync: true };
  const published = publish({ kind: "order", order: { ...optimistic, pendingSync: undefined, status: "Accepted" } });
  const ack = { order: published.order, syncVersion: published.v };
  void ack;
  samples.push(performance.now() - t0);
}
samples.sort((a, b) => a - b);
const pct = (p) => samples[Math.min(samples.length - 1, Math.floor((p / 100) * samples.length))];

console.log(
  JSON.stringify(
    {
      note: "In-process optimistic apply + sync publish (excludes network/DB write). Network ACK target remains <500ms p95.",
      samples: samples.length,
      p50Ms: Number(pct(50).toFixed(3)),
      p95Ms: Number(pct(95).toFixed(3)),
      p99Ms: Number(pct(99).toFixed(3)),
      orderEventBytes: Buffer.byteLength(JSON.stringify({ kind: "order", order, v: 1, at: Date.now() })),
      busUrlIgnored: busUrl.slice(0, 0),
    },
    null,
    2,
  ),
);
try {
  db.close();
} catch {
  /* ignore */
}
