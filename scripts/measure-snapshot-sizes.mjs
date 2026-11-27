#!/usr/bin/env node
/** Measure role payload sizes from a SQLite DB (read-only). */
import { createClient } from "@libsql/client";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(process.argv[2] || path.join(root, "data", "grizzly.db"));
const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });

function parse(row) {
  return JSON.parse(String(row.data));
}
function slimMenu(item) {
  if (item.image && (item.image.length > 500 || /^data:image\//i.test(item.image))) {
    return { ...item, image: "" };
  }
  return item;
}
function slimOrder(order) {
  return {
    ...order,
    lines: (order.lines || []).map((l) =>
      l.image && (l.image.length > 500 || /^data:image\//i.test(l.image)) ? { ...l, image: "" } : l,
    ),
  };
}
function bytes(obj) {
  return Buffer.byteLength(JSON.stringify(obj), "utf8");
}

const t0 = performance.now();
const orderRows = await db.execute("SELECT data FROM orders ORDER BY created_at DESC");
const orders = orderRows.rows.map(parse).map(slimOrder);
const t1 = performance.now();
const menuRows = await db.execute("SELECT data FROM menu_items");
const menu = menuRows.rows.map(parse).map(slimMenu);
const t2 = performance.now();
const custRows = await db.execute("SELECT phone FROM customers");
const t3 = performance.now();

const horizon = Date.now() - 48 * 3600_000;
const kitchen = orders.filter((o) => !(o.status === "Collected" || o.status === "Rejected") || o.createdAt >= horizon);
const owner = { menu, orders, customers: custRows.rows.length };
const kitchenPayload = { menu, orders: kitchen };
const customerPayload = { menu, orders: [] };

const ownerB = bytes({ menu, orders });
const kitchenB = bytes(kitchenPayload);
const customerB = bytes(customerPayload);
const serT0 = performance.now();
JSON.stringify({ menu, orders });
const serT1 = performance.now();

console.log(
  JSON.stringify(
    {
      db: dbPath,
      orders: orders.length,
      menu: menu.length,
      queryOrdersMs: Number((t1 - t0).toFixed(1)),
      queryMenuMs: Number((t2 - t1).toFixed(1)),
      serializeOrdersMenuMs: Number((serT1 - serT0).toFixed(1)),
      ownerOrdersMenuBytes: ownerB,
      ownerOrdersMenuKB: Number((ownerB / 1024).toFixed(1)),
      kitchenBytes: kitchenB,
      kitchenKB: Number((kitchenB / 1024).toFixed(1)),
      customerMenuOnlyBytes: customerB,
      customerMenuOnlyKB: Number((customerB / 1024).toFixed(1)),
      dataUrlMenuLeft: menu.filter((m) => /^data:image\//i.test(m.image || "")).length,
      dataUrlOrderLinesLeft: orders.reduce(
        (n, o) => n + (o.lines || []).filter((l) => /^data:image\//i.test(l.image || "")).length,
        0,
      ),
    },
    null,
    2,
  ),
);
try {
  db.close();
} catch {}
