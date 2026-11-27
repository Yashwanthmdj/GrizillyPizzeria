#!/usr/bin/env node
/** Raw (unslimmed) orders+menu JSON size from a DB file. */
import { createClient } from "@libsql/client";
import path from "node:path";

const dbPath = path.resolve(process.argv[2]);
const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });
const t0 = performance.now();
const orders = (await db.execute("SELECT data FROM orders")).rows.map((r) => JSON.parse(String(r.data)));
const t1 = performance.now();
const menu = (await db.execute("SELECT data FROM menu_items")).rows.map((r) => JSON.parse(String(r.data)));
const t2 = performance.now();
const payload = JSON.stringify({ orders, menu });
const t3 = performance.now();
const bytes = Buffer.byteLength(payload, "utf8");
console.log(
  JSON.stringify({
    db: dbPath,
    queryOrdersMs: Number((t1 - t0).toFixed(1)),
    queryMenuMs: Number((t2 - t1).toFixed(1)),
    serializeMs: Number((t3 - t2).toFixed(1)),
    bytes,
    kb: Number((bytes / 1024).toFixed(1)),
    mb: Number((bytes / 1024 / 1024).toFixed(2)),
    dataUrlMenu: menu.filter((m) => /^data:image\//i.test(m.image || "")).length,
  }),
);
try {
  db.close();
} catch {}
