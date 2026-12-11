import { mkdirSync } from "node:fs";
import { createClient, type Client, type InValue } from "@libsql/client";
import { dataDir, dbFile } from "./paths";

let client: Client | null = null;
let boot: Promise<Client> | null = null;
let writes: Promise<unknown> = Promise.resolve();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outlets (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS menu_items (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT,
  email TEXT,
  password_hash TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  lifetime_points INTEGER NOT NULL DEFAULT 0,
  visits INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  last_visit INTEGER,
  history TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS otp_challenges (
  phone TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  payload TEXT,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
  username TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  outlet_id TEXT,
  password_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER
);
CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  outlet_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  outlet_id TEXT NOT NULL,
  worker_name TEXT NOT NULL,
  clock_in INTEGER NOT NULL,
  clock_out INTEGER
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  outlet_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL,
  checkout_key TEXT
);
CREATE TABLE IF NOT EXISTS coupons (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS loyalty (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS whatsapp_outbox (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  phone TEXT NOT NULL,
  template_name TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  provider_message_id TEXT,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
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
);
CREATE TABLE IF NOT EXISTS wa_marketing_suppression (
  phone TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wa_marketing_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wa_campaigns (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  audience TEXT NOT NULL,
  payload TEXT NOT NULL,
  recipient_count INTEGER NOT NULL DEFAULT 0,
  estimated_cost_inr REAL NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  dispatched_by TEXT
);
CREATE TABLE IF NOT EXISTS wa_campaign_recipients (
  campaign_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT,
  last_error TEXT,
  provider_message_id TEXT,
  failure_code TEXT,
  failure_detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, phone)
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  checkout_key TEXT,
  fingerprint TEXT,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  method TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  currency TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER,
  error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS payments_checkout_key ON payments(checkout_key) WHERE checkout_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_rz_order ON payments(razorpay_order_id) WHERE razorpay_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_rz_payment ON payments(razorpay_payment_id) WHERE razorpay_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);
CREATE TABLE IF NOT EXISTS razorpay_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  razorpay_payment_id TEXT,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_outlet_created ON orders(outlet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_phone_created ON orders(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_outlet_status ON orders(outlet_id, status);
CREATE INDEX IF NOT EXISTS attendance_worker_open ON attendance(worker_id, clock_out);
CREATE INDEX IF NOT EXISTS workers_outlet ON workers(outlet_id);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC);
`;

/**
 * Additive migrations that must run after CREATE TABLE IF NOT EXISTS.
 * Never put column-dependent indexes in SCHEMA alone — existing prod DBs skip CREATE TABLE
 * and would fail the index before ALTER TABLE can add the column.
 */
const ADDITIVE_MIGRATIONS = [
  "ALTER TABLE customers ADD COLUMN username TEXT",
  "ALTER TABLE customers ADD COLUMN wa_marketing_consent INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE customers ADD COLUMN wa_marketing_consent_at INTEGER",
  "ALTER TABLE customers ADD COLUMN wa_marketing_consent_source TEXT",
  "ALTER TABLE customers ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE customers ADD COLUMN locked_until INTEGER",
  "ALTER TABLE customers ADD COLUMN credential_version INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE staff ADD COLUMN active INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE staff ADD COLUMN credential_version INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE orders ADD COLUMN checkout_key TEXT",
  "CREATE UNIQUE INDEX IF NOT EXISTS customers_username_ci ON customers(lower(username)) WHERE username IS NOT NULL AND username <> ''",
  "CREATE UNIQUE INDEX IF NOT EXISTS customers_email_ci ON customers(lower(email)) WHERE email IS NOT NULL AND email <> ''",
  "CREATE INDEX IF NOT EXISTS orders_outlet_created ON orders(outlet_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS orders_phone_created ON orders(phone, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS orders_outlet_status ON orders(outlet_id, status)",
  "CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_key ON orders(checkout_key) WHERE checkout_key IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS attendance_worker_open ON attendance(worker_id, clock_out)",
  "CREATE INDEX IF NOT EXISTS workers_outlet ON workers(outlet_id)",
  "CREATE INDEX IF NOT EXISTS audit_at ON audit(at DESC)",
  `CREATE TABLE IF NOT EXISTS interakt_contact_sync (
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
  )`,
  "CREATE INDEX IF NOT EXISTS interakt_contact_sync_status_updated ON interakt_contact_sync(status, updated_at)",
  `CREATE TABLE IF NOT EXISTS wa_marketing_suppression (
    phone TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  "ALTER TABLE wa_marketing_suppression ADD COLUMN interakt_sync_status TEXT",
  "ALTER TABLE wa_marketing_suppression ADD COLUMN interakt_sync_error TEXT",
  "ALTER TABLE wa_marketing_suppression ADD COLUMN interakt_sync_at INTEGER",
  `CREATE TABLE IF NOT EXISTS wa_marketing_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS wa_campaigns (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    audience TEXT NOT NULL,
    payload TEXT NOT NULL,
    recipient_count INTEGER NOT NULL DEFAULT 0,
    estimated_cost_inr REAL NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    dispatched_at INTEGER,
    dispatched_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS wa_campaign_recipients (
    campaign_id TEXT NOT NULL,
    phone TEXT NOT NULL,
    status TEXT NOT NULL,
    idempotency_key TEXT,
    last_error TEXT,
    provider_message_id TEXT,
    failure_code TEXT,
    failure_detail TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (campaign_id, phone)
  )`,
  "CREATE INDEX IF NOT EXISTS wa_campaigns_created ON wa_campaigns(created_at DESC)",
  "CREATE INDEX IF NOT EXISTS wa_campaign_recipients_campaign ON wa_campaign_recipients(campaign_id)",
  "ALTER TABLE wa_campaign_recipients ADD COLUMN provider_message_id TEXT",
  "ALTER TABLE wa_campaign_recipients ADD COLUMN failure_code TEXT",
  "ALTER TABLE wa_campaign_recipients ADD COLUMN failure_detail TEXT",
];

export async function getClient() {
  if (client) return client;
  if (!boot) {
    boot = (async () => {
      mkdirSync(dataDir(), { recursive: true });
      const url = `file:${dbFile().replace(/\\/g, "/")}`;
      const db = createClient({ url });
      // Base schema: tolerate no-ops / already-exists. Do not abort boot on a single stmt.
      for (const stmt of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) {
        try {
          await db.execute(stmt);
        } catch (error) {
          const msg = String((error as Error)?.message || error);
          // Unexpected base-schema failures should still surface for brand-new installs.
          if (!/already exists|duplicate column|no such column/i.test(msg)) {
            throw error;
          }
        }
      }
      for (const alter of ADDITIVE_MIGRATIONS) {
        try {
          await db.execute(alter);
        } catch {
          /* already present, or unique index waiting on cleanup */
        }
      }
      client = db;
      return db;
    })();
  }
  return boot;
}

/** Test-only: drop the singleton so the next exec() opens GRIZZLY_DATA_DIR fresh. */
export function resetDbClientForTests() {
  if (!process.env["GRIZZLY_DATA_DIR"]?.trim()) {
    throw new Error("resetDbClientForTests requires GRIZZLY_DATA_DIR");
  }
  try {
    client?.close();
  } catch {
    /* already closed */
  }
  client = null;
  boot = null;
  writes = Promise.resolve();
}

export async function exec(sql: string, args: InValue[] = []) {
  const db = await getClient();
  return db.execute({ sql, args });
}

export function serialize<T>(fn: () => Promise<T>) {
  const run = writes.then(fn, fn);
  writes = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
