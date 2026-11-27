#!/usr/bin/env node
/** Measure incremental sync event sizes (no production traffic). */
import { createClient } from "@libsql/client";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(process.argv[2] || path.join(root, "data", "grizzly.db"));
const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });

function parse(row) {
  return JSON.parse(String(row.data));
}
function slimOrder(order) {
  return {
    ...order,
    lines: (order.lines || []).map((l) =>
      l.image && (l.image.length > 500 || /^data:image\//i.test(l.image)) ? { ...l, image: "" } : l,
    ),
  };
}
function slimMenu(item) {
  if (item.image && (item.image.length > 500 || /^data:image\//i.test(item.image))) {
    return { ...item, image: "" };
  }
  return item;
}
function bytes(obj) {
  return Buffer.byteLength(JSON.stringify(obj), "utf8");
}

const orders = (await db.execute("SELECT data FROM orders ORDER BY created_at DESC LIMIT 20")).rows
  .map(parse)
  .map(slimOrder);
const menu = (await db.execute("SELECT data FROM menu_items LIMIT 5")).rows.map(parse).map(slimMenu);
const outlets = (await db.execute("SELECT data FROM outlets LIMIT 1")).rows.map(parse);

const orderEvent = { v: 42, at: Date.now(), kind: "order", order: orders[0] || { id: "none", lines: [] } };
const menuEvent = { v: 43, at: Date.now(), kind: "menu", item: menu[0] || { id: "none" } };
const outletEvent = { v: 44, at: Date.now(), kind: "outlet", outlet: outlets[0] || { id: "o1" } };
const batch = { version: 44, resync: false, events: [orderEvent, menuEvent] };

const t0 = performance.now();
for (let i = 0; i < 1000; i++) JSON.stringify(orderEvent);
const serMs = (performance.now() - t0) / 1000;

console.log(
  JSON.stringify(
    {
      db: dbPath,
      sampleOrders: orders.length,
      orderEventBytes: bytes(orderEvent),
      orderEventKB: Number((bytes(orderEvent) / 1024).toFixed(2)),
      menuEventBytes: bytes(menuEvent),
      menuEventKB: Number((bytes(menuEvent) / 1024).toFixed(2)),
      outletEventBytes: bytes(outletEvent),
      twoEventBatchBytes: bytes(batch),
      twoEventBatchKB: Number((bytes(batch) / 1024).toFixed(2)),
      serializeOrderEventUs: Number((serMs * 1000).toFixed(1)),
      targetRoutineKB: 5,
      underTarget: bytes(batch) < 5 * 1024,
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
