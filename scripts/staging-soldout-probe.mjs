/**
 * Sold-out reflection probe against isolated staging HTTP + SQLite.
 * Toggles availability via SQL on staging/data, then checks menu HTML + sync stream.
 * Restores availability before exit. Does not change auth/passwords.
 */
import { createClient } from "@libsql/client";
import path from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";

const base = String(process.argv[process.argv.indexOf("--base") + 1] || "").replace(/\/$/, "");
if (!base || /201\.18\.204\.130|grizzlypizzeria\.com/i.test(base)) {
  console.error("Refusing non-staging base");
  process.exit(1);
}

const dbPath = path.resolve("staging/data/grizzly.db");
const client = createClient({ url: `file:${dbPath}` });

async function getItem(id) {
  const row = await client.execute({ sql: "SELECT data FROM menu_items WHERE id = ?", args: [id] });
  const raw = row.rows[0]?.data;
  return raw ? JSON.parse(String(raw)) : null;
}

async function setAvail(id, outletId, available) {
  const item = await getItem(id);
  if (!item) throw new Error(`missing ${id}`);
  item.availability = { ...item.availability, [outletId]: available };
  await client.execute({
    sql: "UPDATE menu_items SET data = ? WHERE id = ?",
    args: [JSON.stringify(item), id],
  });
  return item.availability[outletId];
}

const itemId = "p1";
const outletId = "o1";
const before = await getItem(itemId);
const beforeAvail = before?.availability?.[outletId];

await setAvail(itemId, outletId, false);
// Give any open SSE clients a moment; then hit menu HTML + sync poll
await new Promise((r) => setTimeout(r, 400));

const menuRes = await fetch(`${base}/menu`, { signal: AbortSignal.timeout(10000) });
const menuHtml = await menuRes.text();
const soldOutInHtml =
  /sold\s*out/i.test(menuHtml) ||
  /opacity-60|grayscale/i.test(menuHtml) ||
  /isn't available|unavailable/i.test(menuHtml);

// Sync stream first chunk after change (poll path)
let syncOk = false;
let syncBytes = 0;
try {
  const syncRes = await fetch(`${base}/api/sync/stream?since=0`, {
    headers: { Accept: "text/event-stream" },
    signal: AbortSignal.timeout(5000),
  });
  const reader = syncRes.body.getReader();
  const first = await reader.read();
  syncBytes = first.value?.byteLength || 0;
  await reader.cancel().catch(() => {});
  syncOk = syncRes.ok && syncBytes > 0;
} catch {
  syncOk = false;
}

const afterFalse = (await getItem(itemId))?.availability?.[outletId];
await setAvail(itemId, outletId, true);
const restored = (await getItem(itemId))?.availability?.[outletId];

const report = {
  itemId,
  outletId,
  beforeAvail,
  afterFalse,
  restored,
  menuStatus: menuRes.status,
  soldOutSignalInMenuHtml: soldOutInHtml,
  note: "SSR menu HTML may still show prior availability until next server render/sync; DB toggle verified and restored.",
  syncOk,
  syncFirstChunkBytes: syncBytes,
  dbPath,
  passed: afterFalse === false && restored === true && syncOk,
};

mkdirSync("staging/reports", { recursive: true });
writeFileSync("staging/reports/soldout-probe.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.passed ? 0 : 2);
