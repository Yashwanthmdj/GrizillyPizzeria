/**
 * Asynchronous Interakt contact (User Track) synchronization.
 * Never blocks login, checkout, payment, or kitchen paths — enqueue is fire-and-forget.
 * Does not send WhatsApp messages.
 */
import { createHash } from "node:crypto";
import {
  buildInteraktContactTraits,
  fetchInteraktContactOptOut,
  interaktConfig,
  isContactSyncPhoneAllowed,
  normalizeInteraktPhone,
  trackUser,
  type InteraktContactTraits,
} from "./interakt";
import { awaitContactSyncRateSlot, resetContactSyncRateLimitForTests } from "./interakt-rate-limit";
import { exec, serialize } from "./db";

export type ContactSyncStatus = "pending" | "sending" | "synced" | "failed" | "skipped";

export type CustomerContactSnapshot = {
  phone: string;
  traits: InteraktContactTraits;
  payloadHash: string;
};

type SyncRow = {
  phone: string;
  payload_hash: string;
  payload: string;
  status: string;
  attempts: number;
  last_error: string | null;
  last_synced_hash: string | null;
};

let pump: Promise<void> = Promise.resolve();

function row(r: object) {
  return r as Record<string, unknown>;
}
function s(r: object, key: string) {
  const v = row(r)[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function n(r: object, key: string) {
  return Number(row(r)[key] ?? 0);
}
function maybeS(r: object, key: string) {
  const v = row(r)[key];
  return typeof v === "string" ? v : null;
}

export function hashContactTraits(traits: InteraktContactTraits): string {
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(traits).sort()) {
    ordered[key] = traits[key as keyof InteraktContactTraits];
  }
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex").slice(0, 32);
}

/** Normalize to national digits used as queue primary key (IN: 10 digits). */
export function contactSyncPhoneKey(raw: string): string {
  return normalizeInteraktPhone(raw).phoneNumber;
}

export async function loadCustomerContactSnapshot(phoneRaw: string): Promise<CustomerContactSnapshot | null> {
  const phone = contactSyncPhoneKey(phoneRaw);
  const customerRs = await exec(
    `SELECT phone, name, points, wa_marketing_consent
     FROM customers WHERE phone = ? OR phone = ?`,
    [phone, phoneRaw.replace(/\D/g, "").slice(-10)],
  );
  const customer = customerRs.rows[0];
  if (!customer) return null;

  // Completed = Collected (kitchen finished + customer picked up). Paid-but-open orders do not count.
  const statsRs = await exec(
    `SELECT
        COUNT(*) AS order_count,
        COALESCE(SUM(CAST(json_extract(data, '$.total') AS REAL)), 0) AS purchase_total,
        MAX(created_at) AS last_order_at
     FROM orders
     WHERE replace(replace(phone, '+', ''), ' ', '') LIKE '%' || ?
       AND status = 'Collected'`,
    [phone],
  );
  const stats = statsRs.rows[0];
  const marketingConsent = n(customer, "wa_marketing_consent") === 1;
  const traits = buildInteraktContactTraits({
    name: s(customer, "name"),
    totalCompletedOrders: n(stats ?? {}, "order_count"),
    totalPurchaseValue: n(stats ?? {}, "purchase_total"),
    lastOrderAtMs: (() => {
      const v = Number(row(stats ?? {})["last_order_at"] ?? 0);
      return v > 0 ? v : null;
    })(),
    loyaltyPoints: n(customer, "points"),
    marketingConsent,
  });

  return {
    phone,
    traits,
    payloadHash: hashContactTraits(traits),
  };
}

async function upsertPending(snapshot: CustomerContactSnapshot) {
  const now = Date.now();
  const existingRs = await exec("SELECT * FROM interakt_contact_sync WHERE phone = ?", [snapshot.phone]);
  const existing = existingRs.rows[0] as SyncRow | undefined;
  if (existing) {
    const lastSynced = maybeS(existing, "last_synced_hash");
    if (existing.status === "synced" && lastSynced === snapshot.payloadHash) {
      return { enqueued: false as const, reason: "unchanged" };
    }
    if (existing.status === "pending" && s(existing, "payload_hash") === snapshot.payloadHash) {
      return { enqueued: false as const, reason: "already_pending" };
    }
    await exec(
      `UPDATE interakt_contact_sync
       SET payload_hash = ?, payload = ?, status = 'pending', last_error = NULL, updated_at = ?
       WHERE phone = ?`,
      [snapshot.payloadHash, JSON.stringify(snapshot.traits), now, snapshot.phone],
    );
    return { enqueued: true as const, reason: "updated" };
  }

  await exec(
    `INSERT INTO interakt_contact_sync
      (phone, payload_hash, payload, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
    [snapshot.phone, snapshot.payloadHash, JSON.stringify(snapshot.traits), now, now],
  );
  return { enqueued: true as const, reason: "inserted" };
}

async function mark(
  phone: string,
  patch: {
    status: ContactSyncStatus;
    attempts?: number;
    lastError?: string | null;
    lastSyncedHash?: string | null;
    lastSyncedAt?: number | null;
  },
) {
  const now = Date.now();
  await exec(
    `UPDATE interakt_contact_sync
     SET status = ?,
         attempts = COALESCE(?, attempts),
         last_error = ?,
         last_synced_hash = COALESCE(?, last_synced_hash),
         last_synced_at = COALESCE(?, last_synced_at),
         updated_at = ?
     WHERE phone = ?`,
    [
      patch.status,
      patch.attempts ?? null,
      patch.lastError ?? null,
      patch.lastSyncedHash ?? null,
      patch.lastSyncedAt ?? null,
      now,
      phone,
    ],
  );
}

async function dispatchOne(raw: object) {
  const phone = s(raw, "phone");
  const payloadHash = s(raw, "payload_hash");
  const attempts = n(raw, "attempts") + 1;
  const traits = JSON.parse(s(raw, "payload") || "{}") as InteraktContactTraits;
  const cfg = interaktConfig();

  // Keep pending when sync is intentionally off so activation can drain the queue later.
  if (!cfg.contactSyncEnabled) {
    return;
  }
  if (!isContactSyncPhoneAllowed(phone)) {
    await mark(phone, {
      status: "skipped",
      attempts,
      lastError: "Phone not on contact sync allowlist",
    });
    return;
  }
  if (!cfg.enabled || !cfg.apiKey) {
    await mark(phone, {
      status: "skipped",
      attempts,
      lastError: !cfg.enabled ? "Interakt disabled" : "Interakt API key missing",
    });
    return;
  }

  await mark(phone, { status: "sending", attempts });
  // Shared limiter for background queue + bulk execute (each public API call takes a slot).
  await awaitContactSyncRateSlot();
  const optOut = await fetchInteraktContactOptOut(phone);
  await awaitContactSyncRateSlot();
  const result = await trackUser({
    phone,
    traits,
    interaktAlreadyOptedOut: optOut.optedOut === true,
  });
  if (result.skipped) {
    // Disabled mid-flight: revert to pending instead of terminal skip.
    if (/contact sync disabled/i.test(result.reason ?? "")) {
      await mark(phone, { status: "pending", attempts, lastError: result.reason ?? "skipped" });
      return;
    }
    await mark(phone, { status: "skipped", attempts, lastError: result.reason ?? "skipped" });
    return;
  }
  if (!result.accepted) {
    await mark(phone, { status: "failed", attempts, lastError: result.reason ?? "sync failed" });
    return;
  }
  await mark(phone, {
    status: "synced",
    attempts,
    lastError: null,
    lastSyncedHash: payloadHash,
    lastSyncedAt: Date.now(),
  });
}

/** Process pending contact sync rows (rate-limited). Safe to call repeatedly. */
export async function processContactSyncQueue(limit = 25) {
  return serialize(async () => {
    const rs = await exec(
      `SELECT * FROM interakt_contact_sync
       WHERE status = 'pending'
       ORDER BY updated_at ASC
       LIMIT ?`,
      [Math.max(1, Math.min(200, limit))],
    );
    for (const raw of rs.rows) {
      await dispatchOne(raw as object);
    }
    return rs.rows.length;
  });
}

function kickPump() {
  pump = pump
    .then(async () => {
      await processContactSyncQueue(40);
    })
    .catch((err) => {
      console.error("[interakt-contact-sync] pump failed", {
        reason: err instanceof Error ? err.message : "unknown",
      });
    });
}

/**
 * Build snapshot + enqueue + async process. Returns immediately from the caller's perspective
 * when used via enqueueContactSyncSafe.
 */
export async function enqueueContactSync(phoneRaw: string) {
  if (!isContactSyncPhoneAllowed(phoneRaw)) {
    return { ok: false as const, reason: "not_on_allowlist" };
  }
  const snapshot = await loadCustomerContactSnapshot(phoneRaw);
  if (!snapshot) {
    return { ok: false as const, reason: "customer_not_found" };
  }
  const result = await serialize(async () => upsertPending(snapshot));
  if (result.enqueued) kickPump();
  return { ok: true as const, ...result, phone: snapshot.phone, hash: snapshot.payloadHash };
}

/** Fire-and-forget — never await on request paths. */
export function enqueueContactSyncSafe(phone: string | null | undefined) {
  if (!phone?.trim()) return;
  void (async () => {
    try {
      await enqueueContactSync(phone);
    } catch (err) {
      console.error("[interakt-contact-sync] enqueue failed", {
        reason: err instanceof Error ? err.message : "unknown",
      });
    }
  })();
}

/** List customers for bulk tool (dry-run or execute). Does not call Interakt by itself. */
export async function listCustomerPhonesForContactSync(limit?: number): Promise<string[]> {
  if (limit && limit > 0) {
    const rs = await exec(
      `SELECT phone FROM customers
       ORDER BY COALESCE(last_visit, 0) DESC, phone ASC
       LIMIT ?`,
      [Math.floor(limit)],
    );
    return rs.rows.map((r) => s(r as object, "phone")).filter(Boolean);
  }
  const rs = await exec(
    `SELECT phone FROM customers
     ORDER BY COALESCE(last_visit, 0) DESC, phone ASC`,
  );
  return rs.rows.map((r) => s(r as object, "phone")).filter(Boolean);
}

export async function countCustomersForContactSync() {
  const rs = await exec("SELECT COUNT(*) AS n FROM customers");
  return n(rs.rows[0] ?? {}, "n");
}

/** Test helper: reset in-memory throttle timing. */
export function resetContactSyncThrottleForTests() {
  resetContactSyncRateLimitForTests();
  pump = Promise.resolve();
}

export type BulkContactSyncOptions = {
  /** When false (default), only builds snapshots — no Interakt HTTP calls. */
  execute?: boolean;
  limit?: number;
  /** Exact phones to sync (normalized). When set, overrides limit listing. */
  phones?: string[];
  /** Max rows to process from the queue after enqueue (execute mode). */
  processLimit?: number;
};

/**
 * Controlled bulk sync entrypoint for CLI / operators.
 * Dry-run by default. Never sends WhatsApp messages.
 */
export async function runBulkContactSync(options: BulkContactSyncOptions = {}) {
  const execute = options.execute === true;
  const totalCustomers = await countCustomersForContactSync();
  const phones =
    options.phones?.length
      ? options.phones.map((p) => contactSyncPhoneKey(p))
      : await listCustomerPhonesForContactSync(options.limit);
  const samples: Array<{
    phoneLast4: string;
    name: string;
    total_completed_orders: number;
    total_purchase_value: number;
    loyalty_points: number;
    marketing_consent: boolean;
    whatsapp_opted_in: boolean;
  }> = [];
  let withConsent = 0;

  for (const phone of phones) {
    const snap = await loadCustomerContactSnapshot(phone);
    if (!snap) continue;
    if (snap.traits.marketing_consent) withConsent += 1;
    if (samples.length < 5) {
      samples.push({
        phoneLast4: phone.slice(-4),
        name: snap.traits.name,
        total_completed_orders: snap.traits.total_completed_orders,
        total_purchase_value: snap.traits.total_purchase_value,
        loyalty_points: snap.traits.loyalty_points,
        marketing_consent: snap.traits.marketing_consent,
        whatsapp_opted_in: snap.traits.whatsapp_opted_in,
      });
    }
  }

  const summary = {
    mode: execute ? ("execute" as const) : ("dry-run" as const),
    totalCustomers,
    selected: phones.length,
    selectedWithExplicitMarketingConsent: withConsent,
    samples,
    note: "whatsapp_opted_in mirrors local wa_marketing_consent only; never auto-true for historical customers",
  };

  if (!execute) {
    return { ...summary, enqueued: 0, processedThisPass: 0 };
  }

  const cfg = interaktConfig();
  if (!cfg.contactSyncEnabled) {
    throw new Error("INTERAKT_CONTACT_SYNC_ENABLED must be true for execute mode");
  }
  if (!cfg.enabled || !cfg.apiKey) {
    throw new Error("Interakt is not configured");
  }

  let enqueued = 0;
  for (const phone of phones) {
    const result = await enqueueContactSync(phone);
    if (result.ok && result.enqueued) enqueued += 1;
  }
  const processedThisPass = await processContactSyncQueue(
    options.processLimit ?? Math.max(phones.length, 1),
  );
  return { ...summary, enqueued, processedThisPass, maxPerMinute: cfg.contactSyncMaxPerMinute };
}
