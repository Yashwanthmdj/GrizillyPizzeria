#!/usr/bin/env node
/**
 * Controlled one-shot sync for INTERAKT_CONTACT_SYNC_ALLOWLIST phones.
 * Runs inside the web container. Uses User Track API only — never sends WhatsApp.
 *
 *   node scripts/interakt-contact-sync-five.mjs
 */
import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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

function allowlist() {
  return String(process.env.INTERAKT_CONTACT_SYNC_ALLOWLIST || "")
    .split(/[,\s]+/)
    .map((p) => p.replace(/\D/g, ""))
    .map((p) => (p.length === 12 && p.startsWith("91") ? p.slice(2) : p))
    .filter((p) => p.length === 10);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mask(phone) {
  const d = String(phone).replace(/\D/g, "");
  return d.length >= 4 ? `***${d.slice(-4)}` : "****";
}

async function main() {
  if (!envFlag("INTERAKT_CONTACT_SYNC_ENABLED")) {
    throw new Error("INTERAKT_CONTACT_SYNC_ENABLED must be true");
  }
  if (envFlag("INTERAKT_CONTACT_SYNC_ALLOW_ALL")) {
    throw new Error("Refusing to run while INTERAKT_CONTACT_SYNC_ALLOW_ALL=true");
  }
  if (envFlag("INTERAKT_MARKETING_APPROVED") || envFlag("INTERAKT_LIVE_SEND")) {
    throw new Error("Refusing while marketing/live-send is enabled");
  }

  const phones = allowlist();
  if (phones.length !== 5) {
    throw new Error(`Allowlist must contain exactly 5 phones (got ${phones.length})`);
  }

  const apiKey = (process.env.INTERAKT_API_KEY || "").trim();
  const baseUrl = (process.env.INTERAKT_API_BASE_URL || "https://api.interakt.ai").replace(/\/$/, "");
  if (!apiKey) throw new Error("INTERAKT_API_KEY missing");

  const maxPerMin = Math.max(30, Math.min(280, Number(process.env.INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE || 180)));
  const gapMs = Math.ceil(60_000 / maxPerMin);

  const dbPath = existsSync("/app/data/grizzly.db")
    ? "/app/data/grizzly.db"
    : path.resolve("data/grizzly.db");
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

  const results = [];
  let lastAt = 0;

  async function pacedFetch(url, init) {
    const wait = Math.max(0, lastAt + gapMs - Date.now());
    if (wait) await sleep(wait);
    lastAt = Date.now();
    return fetch(url, init);
  }

  for (const phone of phones) {
    const cust = await db.execute({
      sql: `SELECT phone, name, points, wa_marketing_consent FROM customers WHERE phone = ?`,
      args: [phone],
    });
    const c = cust.rows[0];
    if (!c) {
      results.push({ phone: mask(phone), ok: false, reason: "customer_not_found" });
      continue;
    }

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
    const lastAtMs = Number(st.last_order_at || 0);
    if (lastAtMs > 0) traits.last_order_date = new Date(lastAtMs).toISOString();
    // Never push whatsapp_opted_in=true; push false when not consented.
    if (!consent) traits.whatsapp_opted_in = false;

    const hash = createHash("sha256")
      .update(JSON.stringify(traits, Object.keys(traits).sort()))
      .digest("hex")
      .slice(0, 32);

    // Best-effort Contacts Retrieval (counts toward shared pace).
    let retrieval = { available: false, status: null };
    try {
      const rr = await pacedFetch(`${baseUrl}/v1/public/apis/users/?offset=0&limit=5`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          filters: [{ trait: "phone_number", op: "eq", val: phone }],
        }),
      });
      retrieval = { available: rr.ok, status: rr.status };
      if (rr.ok) {
        const body = await rr.json().catch(() => ({}));
        const rows = body.results || body.data || body.users || [];
        const match = rows.find((r) => String(r.phone_number || "").replace(/\D/g, "").endsWith(phone));
        const optedIn = match?.traits?.whatsapp_opted_in;
        if (optedIn === false || optedIn === "false" || optedIn === 0) {
          traits.whatsapp_opted_in = false;
        }
      }
    } catch {
      retrieval = { available: false, status: null };
    }

    const trackRes = await pacedFetch(`${baseUrl}/v1/public/track/users/`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        countryCode: "+91",
        phoneNumber: phone,
        traits,
      }),
    });
    const trackText = await trackRes.text();
    let trackJson = {};
    try {
      trackJson = trackText ? JSON.parse(trackText) : {};
    } catch {
      trackJson = {};
    }
    const accepted = trackRes.ok && trackJson.result !== false;
    const now = Date.now();
    await db.execute({
      sql: `INSERT INTO interakt_contact_sync
              (phone, payload_hash, payload, status, attempts, last_error, last_synced_hash, last_synced_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
            ON CONFLICT(phone) DO UPDATE SET
              payload_hash=excluded.payload_hash,
              payload=excluded.payload,
              status=excluded.status,
              attempts=interakt_contact_sync.attempts+1,
              last_error=excluded.last_error,
              last_synced_hash=excluded.last_synced_hash,
              last_synced_at=excluded.last_synced_at,
              updated_at=excluded.updated_at`,
      args: [
        phone,
        hash,
        JSON.stringify(traits),
        accepted ? "synced" : "failed",
        accepted ? null : trackJson.message || `HTTP ${trackRes.status}`,
        accepted ? hash : null,
        accepted ? now : null,
        now,
        now,
      ],
    });

    results.push({
      phone: mask(phone),
      ok: accepted,
      status: trackRes.status,
      retrievalStatus: retrieval.status,
      retrievalAvailable: retrieval.available,
      traits: {
        name: traits.name,
        total_completed_orders: traits.total_completed_orders,
        total_purchase_value: traits.total_purchase_value,
        loyalty_points: traits.loyalty_points,
        marketing_consent: traits.marketing_consent,
        whatsapp_opted_in: Object.prototype.hasOwnProperty.call(traits, "whatsapp_opted_in")
          ? traits.whatsapp_opted_in
          : "(omitted)",
        last_order_date: traits.last_order_date || null,
      },
      message: trackJson.message || null,
    });
  }

  console.log(JSON.stringify({ synced: results.filter((r) => r.ok).length, results }, null, 2));
  if (results.some((r) => !r.ok)) process.exit(1);
}

main().catch((err) => {
  console.error("fail", err instanceof Error ? err.message : err);
  process.exit(1);
});
