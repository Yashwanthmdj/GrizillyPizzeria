#!/usr/bin/env node
/**
 * Full customer contact sync (User Track only — never sends WhatsApp).
 * Batches of 50, shared 180/min pace, skips unchanged synced rows.
 *
 *   node scripts/interakt-contact-sync-all.mjs
 *   node scripts/interakt-contact-sync-all.mjs --batch-size 50
 */
import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

function envFlag(name, fallback = false) {
  const raw = (process.env[name] || "").trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

function sanitize(raw, maxLen = 120) {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {3,}/g, "  ")
    .trim()
    .slice(0, maxLen);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mask(phone) {
  const d = String(phone).replace(/\D/g, "");
  return d.length >= 4 ? `***${d.slice(-4)}` : "****";
}

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 10) return d;
  if (d.length > 10) return d.slice(-10);
  throw new Error("invalid_phone");
}

function argNum(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return fallback;
}

function traitHash(traits) {
  const ordered = {};
  for (const k of Object.keys(traits).sort()) ordered[k] = traits[k];
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex").slice(0, 32);
}

async function main() {
  if (!envFlag("INTERAKT_CONTACT_SYNC_ENABLED")) {
    throw new Error("INTERAKT_CONTACT_SYNC_ENABLED must be true");
  }
  if (!envFlag("INTERAKT_CONTACT_SYNC_ALLOW_ALL")) {
    throw new Error("INTERAKT_CONTACT_SYNC_ALLOW_ALL must be true for full sync");
  }
  if (envFlag("INTERAKT_MARKETING_APPROVED") || envFlag("INTERAKT_LIVE_SEND")) {
    throw new Error("Refusing while marketing/live-send is enabled");
  }

  const apiKey = (process.env.INTERAKT_API_KEY || "").trim();
  const baseUrl = (process.env.INTERAKT_API_BASE_URL || "https://api.interakt.ai").replace(/\/$/, "");
  if (!apiKey) throw new Error("INTERAKT_API_KEY missing");

  const maxPerMin = Math.max(
    30,
    Math.min(280, Number(process.env.INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE || 180) || 180),
  );
  const gapMs = Math.ceil(60_000 / maxPerMin);
  const batchSize = Math.max(1, Math.min(100, argNum("--batch-size", 50) || 50));
  const maxRetries = 2;

  const dbPath = existsSync("/app/data/grizzly.db") ? "/app/data/grizzly.db" : path.resolve("data/grizzly.db");
  const db = createClient({ url: `file:${dbPath}` });

  await db.execute(`
    CREATE TABLE IF NOT EXISTS interakt_contact_sync (
      phone TEXT PRIMARY KEY,
      payload_hash TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_synced_hash TEXT,
      last_synced_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  const outboxBefore = await db.execute(
    `SELECT kind, status, COUNT(*) AS n FROM whatsapp_outbox GROUP BY kind, status`,
  );

  const customers = await db.execute(
    `SELECT phone, name, points, wa_marketing_consent FROM customers ORDER BY phone ASC`,
  );

  const summary = {
    totalCustomers: customers.rows.length,
    successfullySynchronized: 0,
    alreadySynchronized: 0,
    failed: [],
    skippedInvalidPhone: 0,
    marketingConsentCount: 0,
    batches: 0,
    maxPerMinute: maxPerMin,
    batchSize,
    outboxBefore: outboxBefore.rows,
  };

  let lastAt = 0;
  async function pacedTrack(body) {
    const wait = Math.max(0, lastAt + gapMs - Date.now());
    if (wait) await sleep(wait);
    lastAt = Date.now();
    return fetch(`${baseUrl}/v1/public/track/users/`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  const rows = customers.rows;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    summary.batches += 1;
    const batch = rows.slice(offset, offset + batchSize);
    console.error(`[contact-sync] batch ${summary.batches} size=${batch.length} offset=${offset}`);

    for (const c of batch) {
      let phone;
      try {
        phone = normalizePhone(c.phone);
      } catch {
        summary.skippedInvalidPhone += 1;
        continue;
      }

      if (Number(c.wa_marketing_consent || 0) === 1) summary.marketingConsentCount += 1;

      const stats = await db.execute({
        sql: `SELECT
                COUNT(*) AS order_count,
                COALESCE(SUM(CAST(json_extract(data, '$.total') AS REAL)), 0) AS purchase_total,
                MAX(created_at) AS last_order_at
              FROM orders
              WHERE replace(replace(phone, '+', ''), ' ', '') LIKE '%' || ?
                AND status = 'Collected'`,
        args: [phone],
      });
      const st = stats.rows[0] || {};
      const consent = Number(c.wa_marketing_consent || 0) === 1;
      const traits = {
        name: sanitize(c.name) || "Guest",
        total_completed_orders: Math.max(0, Math.floor(Number(st.order_count || 0))),
        total_purchase_value: Math.max(0, Math.round(Number(st.purchase_total || 0) * 100) / 100),
        loyalty_points: Math.max(0, Math.floor(Number(c.points || 0))),
        marketing_consent: consent,
      };
      const lastOrderAt = Number(st.last_order_at || 0);
      if (lastOrderAt > 0) traits.last_order_date = new Date(lastOrderAt).toISOString();
      // Never push whatsapp_opted_in=true. Push false when not consented; omit when consented.
      if (!consent) traits.whatsapp_opted_in = false;

      const hash = traitHash(traits);
      const existing = await db.execute({
        sql: `SELECT status, last_synced_hash FROM interakt_contact_sync WHERE phone = ?`,
        args: [phone],
      });
      const prev = existing.rows[0];
      if (prev && prev.status === "synced" && prev.last_synced_hash === hash) {
        summary.alreadySynchronized += 1;
        continue;
      }

      let accepted = false;
      let lastError = "unknown";
      let attempts = 0;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        attempts = attempt + 1;
        try {
          const res = await pacedTrack({
            countryCode: "+91",
            phoneNumber: phone,
            traits,
          });
          const text = await res.text();
          let json = {};
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = {};
          }
          if (res.status === 429 || res.status >= 500) {
            lastError = res.status === 429 ? "rate_limited" : `http_${res.status}`;
            if (attempt < maxRetries) {
              await sleep(500 * (attempt + 1));
              continue;
            }
            break;
          }
          if (res.ok && json.result !== false) {
            accepted = true;
            lastError = null;
            break;
          }
          lastError = json.message || `http_${res.status}`;
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : "network_error";
          if (attempt < maxRetries) {
            await sleep(500 * (attempt + 1));
            continue;
          }
        }
      }

      const now = Date.now();
      await db.execute({
        sql: `INSERT INTO interakt_contact_sync
                (phone, payload_hash, payload, status, attempts, last_error, last_synced_hash, last_synced_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(phone) DO UPDATE SET
                payload_hash=excluded.payload_hash,
                payload=excluded.payload,
                status=excluded.status,
                attempts=excluded.attempts,
                last_error=excluded.last_error,
                last_synced_hash=excluded.last_synced_hash,
                last_synced_at=excluded.last_synced_at,
                updated_at=excluded.updated_at`,
        args: [
          phone,
          hash,
          JSON.stringify(traits),
          accepted ? "synced" : "failed",
          attempts,
          accepted ? null : lastError,
          accepted ? hash : null,
          accepted ? now : null,
          now,
          now,
        ],
      });

      if (accepted) summary.successfullySynchronized += 1;
      else summary.failed.push({ phone: mask(phone), reason: lastError, attempts });
    }
  }

  const outboxAfter = await db.execute(
    `SELECT kind, status, COUNT(*) AS n FROM whatsapp_outbox GROUP BY kind, status`,
  );
  const syncStats = await db.execute(
    `SELECT status, COUNT(*) AS n FROM interakt_contact_sync GROUP BY status`,
  );
  const consented = await db.execute(
    `SELECT COUNT(*) AS n FROM customers WHERE wa_marketing_consent = 1`,
  );

  const report = {
    ...summary,
    marketingConsentCount: Number(consented.rows[0]?.n || 0),
    queueByStatus: syncStats.rows,
    outboxAfter: outboxAfter.rows,
    note:
      "User Track only. whatsapp_opted_in never set true. Duplicates prevented by phoneNumber unique key on Interakt.",
  };

  const outFile = existsSync("/app/data")
    ? "/app/data/contact-sync-full-report.json"
    : path.resolve("data/contact-sync-full-report.json");
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.error(`[contact-sync] wrote ${outFile}`);
  if (summary.failed.length) process.exit(2);
}

main().catch((err) => {
  console.error("fail", err instanceof Error ? err.message : err);
  process.exit(1);
});
