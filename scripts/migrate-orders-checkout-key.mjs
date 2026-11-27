#!/usr/bin/env node
/**
 * Additive, idempotent: ensure orders.checkout_key exists + unique index.
 * Safe on existing production DBs. Does not delete or recreate data.
 *
 *   GRIZZLY_DATA_DIR=/app/data node scripts/migrate-orders-checkout-key.mjs
 *   node scripts/migrate-orders-checkout-key.mjs --db /path/to/grizzly.db
 */
import { createClient } from "@libsql/client";
import { existsSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const dataDir = process.env.GRIZZLY_DATA_DIR
  ? path.resolve(process.env.GRIZZLY_DATA_DIR)
  : path.resolve("data");
const dbPath = path.resolve(arg("--db", path.join(dataDir, "grizzly.db")));
if (!existsSync(dbPath)) {
  console.error("Database not found:", dbPath);
  process.exit(1);
}

const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });

async function hasColumn(table, column) {
  const rs = await db.execute(`PRAGMA table_info(${table})`);
  return rs.rows.some((r) => String(r.name ?? r[1] ?? "") === column);
}

const before = await hasColumn("orders", "checkout_key");
if (!before) {
  await db.execute("ALTER TABLE orders ADD COLUMN checkout_key TEXT");
}
await db.execute(
  "CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_key ON orders(checkout_key) WHERE checkout_key IS NOT NULL",
);
const after = await hasColumn("orders", "checkout_key");
const counts = await db.execute(
  "SELECT 'orders' AS t, COUNT(*) AS c FROM orders UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'payments', COUNT(*) FROM payments UNION ALL SELECT 'staff', COUNT(*) FROM staff UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items",
);
const integrity = await db.execute("PRAGMA integrity_check");

console.log(
  JSON.stringify(
    {
      dbPath,
      checkoutKeyBefore: before,
      checkoutKeyAfter: after,
      addedColumn: !before && after,
      counts: counts.rows,
      integrity: integrity.rows[0],
      passed: after === true,
    },
    null,
    2,
  ),
);
process.exit(after ? 0 : 2);
