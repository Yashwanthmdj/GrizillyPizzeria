#!/usr/bin/env node
/**
 * Idempotent migration: extract data:image/* from menu_items + orders into
 * WebP files under data/menu-images/uploads/, replace with lightweight URLs.
 *
 * Usage:
 *   GRIZZLY_DATA_DIR=/path/to/data node scripts/migrate-embedded-images.mjs
 *   node scripts/migrate-embedded-images.mjs --db /path/to/copy.db --uploads /path/to/uploads
 *
 * Never prints image payloads. Safe to re-run.
 */
import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

const dataDir = process.env.GRIZZLY_DATA_DIR
  ? path.resolve(process.env.GRIZZLY_DATA_DIR)
  : path.join(root, "data");
const dbPath = path.resolve(arg("--db", path.join(dataDir, "grizzly.db")));
const uploadsDir = path.resolve(arg("--uploads", path.join(dataDir, "menu-images", "uploads")));
const META_KEY = "embedded_images_migrated_v1";
const MAX_EDGE = 1280;
const WEBP_QUALITY = 82;
const URL_PREFIX = "/menu-images/uploads/";

if (!existsSync(dbPath)) {
  console.error("Database not found:", dbPath);
  process.exit(1);
}

mkdirSync(uploadsDir, { recursive: true });

const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });
const hashToUrl = new Map();

function isData(v) {
  return typeof v === "string" && /^data:image\//i.test(v.trim());
}
function isLight(v) {
  return typeof v === "string" && v.length > 0 && v.length <= 500 && !isData(v) && (v.startsWith("/") || v.startsWith("http"));
}

function parseDataUrl(dataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error("invalid data url");
  return Buffer.from(m[2], "base64");
}

async function persist(buffer, prefix) {
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 16);
  if (hashToUrl.has(hash)) return { url: hashToUrl.get(hash), wrote: false, hash };
  const filename = `${prefix}-${hash}.webp`;
  const dest = path.join(uploadsDir, filename);
  const url = `${URL_PREFIX}${filename}`;
  if (!existsSync(dest)) {
    const webp = await sharp(buffer)
      .rotate()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toBuffer();
    writeFileSync(dest, webp, { mode: 0o644 });
  }
  hashToUrl.set(hash, url);
  return { url, wrote: true, hash };
}

function sizeOf(obj) {
  return Buffer.byteLength(JSON.stringify(obj), "utf8");
}

const stats = {
  menuConverted: 0,
  menuSkipped: 0,
  orderLinesConverted: 0,
  orderRowsTouched: 0,
  filesWritten: 0,
  bytesBefore: 0,
  bytesAfter: 0,
};

try {
  const marker = await db.execute({ sql: "SELECT value FROM meta WHERE key = ?", args: [META_KEY] });
  const force = args.includes("--force");
  if (marker.rows[0] && !force) {
    console.info("[migrate-images] already applied (", META_KEY, "). Use --force to re-scan.");
  }

  // Seed hash map from existing uploads
  // (re-run safety)
  const menuRows = await db.execute("SELECT id, data FROM menu_items");
  for (const row of menuRows.rows) {
    const item = JSON.parse(String(row.data));
    stats.bytesBefore += sizeOf(item);
    if (!isData(item.image)) {
      stats.menuSkipped += 1;
      stats.bytesAfter += sizeOf(item);
      continue;
    }
    const buf = parseDataUrl(item.image);
    const saved = await persist(buf, `menu-${String(row.id).replace(/[^a-zA-Z0-9_-]/g, "")}`);
    if (saved.wrote) stats.filesWritten += 1;
    item.image = saved.url;
    await db.execute({
      sql: "INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)",
      args: [row.id, JSON.stringify(item)],
    });
    stats.menuConverted += 1;
    stats.bytesAfter += sizeOf(item);
  }

  // itemId -> image url after menu pass
  const menuUrlById = new Map();
  const menuAgain = await db.execute("SELECT id, data FROM menu_items");
  for (const row of menuAgain.rows) {
    const item = JSON.parse(String(row.data));
    if (isLight(item.image)) menuUrlById.set(String(row.id), item.image);
  }

  const orderRows = await db.execute("SELECT id, data FROM orders");
  for (const row of orderRows.rows) {
    const order = JSON.parse(String(row.data));
    const before = sizeOf(order);
    stats.bytesBefore += before;
    let changed = false;
    const lines = Array.isArray(order.lines) ? order.lines : [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || typeof line !== "object") continue;
      if (isData(line.image)) {
        const buf = parseDataUrl(line.image);
        const prefix = `ord-${String(row.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24)}`;
        const saved = await persist(buf, prefix);
        if (saved.wrote) stats.filesWritten += 1;
        line.image = saved.url;
        stats.orderLinesConverted += 1;
        changed = true;
      } else if (!isLight(line.image) || !line.image) {
        const fromMenu = line.itemId ? menuUrlById.get(String(line.itemId)) : null;
        if (fromMenu && line.image !== fromMenu) {
          line.image = fromMenu;
          changed = true;
        } else if (isData(line.image)) {
          line.image = "";
          changed = true;
        }
      }
    }
    order.lines = lines;
    const after = sizeOf(order);
    stats.bytesAfter += after;
    if (changed) {
      stats.orderRowsTouched += 1;
      await db.execute({
        sql: "UPDATE orders SET data = ? WHERE id = ?",
        args: [JSON.stringify(order), row.id],
      });
    }
  }

  await db.execute({
    sql: "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    args: [META_KEY, String(Date.now())],
  });

  console.info("[migrate-images] ok", {
    db: dbPath,
    uploads: uploadsDir,
    ...stats,
    beforeMB: Number((stats.bytesBefore / 1024 / 1024).toFixed(2)),
    afterMB: Number((stats.bytesAfter / 1024 / 1024).toFixed(2)),
  });
} catch (err) {
  console.error("[migrate-images] failed:", err instanceof Error ? err.message : "unknown");
  process.exit(1);
} finally {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
