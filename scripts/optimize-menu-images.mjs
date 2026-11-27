#!/usr/bin/env node
/**
 * Convert oversized menu PNGs → WebP (+ mobile) under menu-images/optimized.
 * Keeps original PNGs untouched. Target ~50–100 KB for card size (640px).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "menu-images");
const outRoot = path.join(root, "menu-images", "optimized");

const CARD_EDGE = 640;
const MOBILE_EDGE = 360;
const QUALITY = 78;

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === "optimized" || name === "uploads") continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (/\.(png|jpe?g)$/i.test(name)) acc.push(full);
  }
  return acc;
}

function slug(filePath) {
  const rel = path.relative(srcRoot, filePath).replace(/\\/g, "/");
  const base = rel.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  const hash = createHash("sha1").update(rel).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

mkdirSync(outRoot, { recursive: true });
const files = walk(srcRoot);
const manifest = {};
const rows = [];

for (const file of files) {
  const id = slug(file);
  const before = statSync(file).size;
  const buf = readFileSync(file);
  const cardName = `${id}.webp`;
  const mobileName = `${id}-sm.webp`;
  const cardPath = path.join(outRoot, cardName);
  const mobilePath = path.join(outRoot, mobileName);

  const card = await sharp(buf)
    .rotate()
    .resize({ width: CARD_EDGE, height: CARD_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 6 })
    .toBuffer();
  writeFileSync(cardPath, card);

  const mobile = await sharp(buf)
    .rotate()
    .resize({ width: MOBILE_EDGE, height: MOBILE_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 6 })
    .toBuffer();
  writeFileSync(mobilePath, mobile);

  const key = path.relative(srcRoot, file).replace(/\\/g, "/");
  manifest[key] = {
    card: `optimized/${cardName}`,
    mobile: `optimized/${mobileName}`,
    beforeBytes: before,
    cardBytes: card.length,
    mobileBytes: mobile.length,
  };
  rows.push({
    key,
    beforeKB: Number((before / 1024).toFixed(1)),
    cardKB: Number((card.length / 1024).toFixed(1)),
    mobileKB: Number((mobile.length / 1024).toFixed(1)),
  });
}

writeFileSync(path.join(outRoot, "manifest.json"), JSON.stringify(manifest, null, 2));
const totalBefore = rows.reduce((n, r) => n + r.beforeKB, 0);
const totalCard = rows.reduce((n, r) => n + r.cardKB, 0);
console.log(
  JSON.stringify(
    {
      count: rows.length,
      totalBeforeKB: Number(totalBefore.toFixed(1)),
      totalCardKB: Number(totalCard.toFixed(1)),
      avgCardKB: Number((totalCard / Math.max(1, rows.length)).toFixed(1)),
      outDir: outRoot,
      samples: rows.slice(0, 5),
    },
    null,
    2,
  ),
);
void existsSync;
