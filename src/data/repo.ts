import { uid } from "@/lib/id";
import { TAX_RATE, billOptions, cartSubtotal, computeBill, repriceLines, unitPrice, validateCoupon } from "@/services/pricing";
import { canTransition } from "@/services/orders";
import { canOrder } from "@/services/outlet-status";
import { countsTowardKitchen } from "@/services/payment-status";
import { evaluateScan } from "@/services/scan";
import { findBySlug } from "@/services/slug";
import {
  DEFAULT_LOYALTY,
  DEFAULT_SETTINGS,
  defaultCoupons,
  defaultWorkers,
  MENU,
  OUTLETS,
} from "@/services/seed";
import { cookQueue, minutesPerOrder, waitForNewOrder, waitForOrder } from "@/services/wait";
import { buildAnalytics, type Period } from "@/services/analytics";
import type {
  AttendanceRecord,
  AuditEntry,
  CartLine,
  ContactMessage,
  Coupon,
  Customer,
  DB,
  KitchenWorker,
  LineStatus,
  LoyaltyRule,
  MenuItem,
  Order,
  OrderStatus,
  Outlet,
  PaymentMethod,
  ShopSettings,
  Staff,
} from "@/services/types";
import { exec, parseJson, serialize } from "./db";
import { rupeesToPaise } from "./razorpay";
import { assertCustomerPassword, hashPassword, verifyPassword } from "./passwords";
import {
  ensureStaffSecurityMigration,
  kitchenOutletPatchAllowed,
  provisionStaffAccountsFromEnv,
  rotateStaffPasswordFromEnv as rotateStaffPasswordFromEnvImpl,
} from "./staff-security";
import {
  emailIssue,
  normalizeEmail,
  normalizePhone,
  normalizeUsername,
  phoneIssue,
  usernameIssue,
} from "@/lib/customer-auth";
import { enqueueContactSyncSafe } from "./interakt-contact-sync";
import { enqueueOrderConfirmationSafe } from "./whatsapp-outbox";
import type { AuthSession } from "./session";
import { getSyncVersion, publishSync } from "./sync-bus";

const FAIL_LIMIT = 5;
const LOCK_MS = 15 * 60_000;
const hits = new Map<string, number[]>();

function rateOk(key: string, limit = 10, windowMs = 10 * 60_000) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length <= limit;
}

function rec(row: object) {
  return row as Record<string, unknown>;
}
function s(row: object, key: string) {
  const v = rec(row)[key];
  return v == null ? "" : String(v);
}
function n(row: object, key: string) {
  return Number(rec(row)[key] ?? 0);
}
function maybeS(row: object, key: string) {
  const v = rec(row)[key];
  return v == null ? undefined : String(v);
}
function maybeN(row: object, key: string) {
  const v = rec(row)[key];
  return v == null ? undefined : Number(v);
}
function env(key: string) {
  const v = process.env[key]?.trim();
  return v ? v : undefined;
}

async function meta(key: string) {
  const rs = await exec("SELECT value FROM meta WHERE key = ?", [key]);
  const row = rs.rows[0];
  return row ? maybeS(row, "value") ?? null : null;
}

async function setMeta(key: string, value: string) {
  await exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
    key,
    value,
  ]);
}

export async function ensureSeed() {
  return serialize(async () => {
    const ready = await meta("seeded");
    if (!ready) {
      for (const o of OUTLETS) {
        await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [o.id, JSON.stringify(o)]);
      }
      for (const c of defaultCoupons()) {
        await exec("INSERT OR REPLACE INTO coupons (id, data) VALUES (?, ?)", [c.id, JSON.stringify(c)]);
      }
      await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [JSON.stringify(DEFAULT_SETTINGS)]);
      await exec("INSERT OR REPLACE INTO loyalty (id, data) VALUES ('shop', ?)", [JSON.stringify(DEFAULT_LOYALTY)]);
      for (const w of defaultWorkers()) {
        await exec(
          "INSERT OR REPLACE INTO workers (id, outlet_id, name, phone, role, active) VALUES (?, ?, ?, ?, ?, ?)",
          [w.id, w.outletId, w.name, w.phone ?? null, w.role, w.active ? 1 : 0],
        );
      }
      await setMeta("nextNumber", "101");
      await setMeta("seeded", "4");
    }
    const catalog = await meta("catalog");
    if (catalog !== "board-v9-webp-optimized-2026") {
      // Upsert seeded board items only — never DELETE (preserves owner-added menu rows).
      for (const m of MENU) {
        await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [
          m.id,
          JSON.stringify({ ...m, veg: true }),
        ]);
      }
      await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [JSON.stringify(DEFAULT_SETTINGS)]);
      await exec("INSERT OR REPLACE INTO loyalty (id, data) VALUES ('shop', ?)", [JSON.stringify(DEFAULT_LOYALTY)]);
      await setMeta("catalog", "board-v9-webp-optimized-2026");
    }
    await fillBlankZomatoLink();
    await applyGstWithoutPackaging();
    await applyShopContacts();
    await ensureSingleDefaultOutlet();
    await ensureStaffSecurityMigration();
    await provisionStaffAccountsFromEnv();
  });
}

/** Fresh shops get Outlet 1 only; drop the old seeded Outlet 2 so admins add dens themselves. */
async function ensureSingleDefaultOutlet() {
  if ((await meta("outlets_layout")) === "single-default-v1") return;
  const primary = OUTLETS[0];
  if (primary) {
    const existing = await exec("SELECT id FROM outlets WHERE id = ?", [primary.id]);
    if (!existing.rows.length) {
      await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [
        primary.id,
        JSON.stringify(primary),
      ]);
    }
  }
  const o2 = await exec("SELECT data FROM outlets WHERE id = ?", ["o2"]);
  if (o2.rows[0]) {
    const data = parseJson<Outlet | null>(s(o2.rows[0], "data"), null);
    if (data && (data.short === "Outlet 2" || /Kavuri Hills/i.test(data.address ?? ""))) {
      await exec("DELETE FROM outlets WHERE id = ?", ["o2"]);
    }
  }
  await setMeta("outlets_layout", "single-default-v1");
}

async function loadOutlets(): Promise<Outlet[]> {
  const rs = await exec("SELECT data FROM outlets");
  return rs.rows.map((r) => parseJson<Outlet>(s(r, "data"), OUTLETS[0]!));
}

async function loadMenu(): Promise<MenuItem[]> {
  const rs = await exec("SELECT data FROM menu_items");
  return rs.rows
    .map((r) => parseJson<MenuItem>(s(r, "data"), MENU[0]!))
    .map((m) => ({ ...m, veg: true }));
}

async function loadOrders(): Promise<Order[]> {
  const rs = await exec("SELECT data FROM orders ORDER BY created_at DESC");
  return rs.rows.map((r) => parseJson<Order>(s(r, "data"), null as unknown as Order)).filter(Boolean);
}

async function loadOrdersForPhone(phone: string): Promise<Order[]> {
  const rs = await exec("SELECT data FROM orders WHERE phone = ? ORDER BY created_at DESC", [phone]);
  return rs.rows.map((r) => parseJson<Order>(s(r, "data"), null as unknown as Order)).filter(Boolean);
}

/** Kitchen board: open tickets + recently closed (48h) — SQL-scoped when outlet known. */
async function loadKitchenOrders(outletId: string | undefined): Promise<Order[]> {
  const horizon = Date.now() - 48 * 3600_000;
  if (!outletId) {
    const all = await loadOrders();
    return kitchenRelevantOrders(all, undefined);
  }
  const rs = await exec(
    `SELECT data FROM orders
     WHERE outlet_id = ?
       AND (status NOT IN ('Collected', 'Rejected') OR created_at >= ?)
     ORDER BY created_at DESC`,
    [outletId, horizon],
  );
  return rs.rows.map((r) => parseJson<Order>(s(r, "data"), null as unknown as Order)).filter(Boolean);
}

/** Open cook-queue tickets for one outlet (wait ETA) — avoids full history read. */
async function loadCookingOrdersForOutlet(outletId: string): Promise<Order[]> {
  const rs = await exec(
    `SELECT data FROM orders
     WHERE outlet_id = ?
       AND status IN ('Placed', 'Accepted', 'Preparing')
     ORDER BY created_at ASC`,
    [outletId],
  );
  return rs.rows
    .map((r) => parseJson<Order>(s(r, "data"), null as unknown as Order))
    .filter((o): o is Order => !!o?.id);
}

/** Kitchen board: open tickets + recently closed (48h). */
function kitchenRelevantOrders(orders: Order[], outletId: string | undefined) {
  const horizon = Date.now() - 48 * 3600_000;
  return orders.filter((o) => {
    if (outletId && o.outletId !== outletId) return false;
    if (o.status === "Collected" || o.status === "Rejected") return o.createdAt >= horizon;
    return true;
  });
}

/** Strip accidental data-URLs so snapshots stay tiny even before migration finishes. */
function slimMenuItem(item: MenuItem): MenuItem {
  if (!item.image || item.image.length <= 500) return item;
  if (/^data:image\//i.test(item.image)) {
    return { ...item, image: "" };
  }
  return item;
}

/** Cook tickets older than this no longer count toward a customer's wait. */
const ESTIMATE_WINDOW_MS = 12 * 60 * 60 * 1000;

function withoutReadyEstimate(order: Order): Order {
  if (order.readyInMinutes == null) return order;
  const { readyInMinutes: _drop, ...stored } = order;
  return stored;
}

function annotateReady(order: Order, cooking: Order[], outlet: Outlet | undefined, now = Date.now()): Order {
  const fresh = cooking.filter((ticket) => now - ticket.createdAt < ESTIMATE_WINDOW_MS);
  const raw = waitForOrder(fresh, order.outletId, order.id, minutesPerOrder(outlet));
  const readyInMinutes = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  return { ...order, readyInMinutes };
}

function slimOrder(order: Order): Order {
  let changed = false;
  const lines = order.lines.map((line) => {
    if (line.image && (line.image.length > 500 || /^data:image\//i.test(line.image))) {
      changed = true;
      return { ...line, image: "" };
    }
    return line;
  });
  return changed ? { ...order, lines } : order;
}

export async function getOrderById(id: string) {
  const rs = await exec("SELECT data FROM orders WHERE id = ?", [id]);
  const row = rs.rows[0];
  if (!row) return null;
  const order = parseJson<Order | null>(s(row, "data"), null);
  return order?.id ? order : null;
}

/** Signed-in customer's own order, with a wait computed from that outlet's cook queue. */
export async function customerOrderView(auth: AuthSession | null, id: string): Promise<Order> {
  if (auth?.kind !== "customer" || !auth.phone) throw new Error("Sign in to continue.");
  const order = await getOrderById(id);
  const phone = normalizePhone(auth.phone);
  if (!order || normalizePhone(order.phone) !== phone) throw new Error("Order not found.");
  const [cooking, outlets] = await Promise.all([
    loadCookingOrdersForOutlet(order.outletId),
    loadOutlets(),
  ]);
  const outlet = outlets.find((item) => item.id === order.outletId);
  return slimOrder(annotateReady(order, cooking, outlet));
}

async function loadCoupons(): Promise<Coupon[]> {
  const rs = await exec("SELECT data FROM coupons");
  return rs.rows.map((r) => parseJson<Coupon>(s(r, "data"), null as unknown as Coupon)).filter(Boolean);
}

/** Keep an owner-saved Zomato URL. Fill the official store link only while the field is blank. */
async function fillBlankZomatoLink() {
  const official = DEFAULT_SETTINGS.zomatoUrl?.trim();
  if (!official) return;
  const rs = await exec("SELECT data FROM settings WHERE id = 'shop'");
  const raw = rs.rows[0] ? s(rs.rows[0], "data") : "";
  let stored: Record<string, unknown> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    stored = {};
  }
  const savedZomato = stored["zomatoUrl"];
  if (typeof savedZomato === "string" && savedZomato.trim()) return;
  await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [
    JSON.stringify({ ...DEFAULT_SETTINGS, ...stored, zomatoUrl: official }),
  ]);
}

/** Every order is GST at 5% on the food total. Packaging is not charged. */
async function applyGstWithoutPackaging() {
  const rs = await exec("SELECT data FROM settings WHERE id = 'shop'");
  const raw = rs.rows[0] ? s(rs.rows[0], "data") : "";
  let stored: Record<string, unknown> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    stored = {};
  }
  if (stored["taxPercent"] !== 5 || stored["packagingFee"] !== 0) {
    await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [
      JSON.stringify({ ...DEFAULT_SETTINGS, ...stored, taxPercent: 5, packagingFee: 0 }),
    ]);
  }
  const orders = await loadOrders();
  const now = Date.now();
  for (const order of orders) {
    const taxable = Math.max(0, order.subtotal - Math.max(0, order.discount || 0));
    const tax = Math.round(taxable * TAX_RATE);
    const total = taxable + tax;
    if ((order.packaging ?? 0) === 0 && order.tax === tax && order.total === total) continue;
    const { razorpayOrderId: _oldRazorpayOrder, ...rest } = order;
    const next: Order = order.paid ? { ...order, packaging: 0, tax, total } : { ...rest, packaging: 0, tax, total };
    await saveOrder(next);
    if (!order.paid) {
      await exec(
        `UPDATE payments
         SET amount_paise = ?, razorpay_order_id = NULL, updated_at = ?
         WHERE order_id = ? AND status NOT IN ('PAID', 'CAPTURED')`,
        [rupeesToPaise(total), now, order.id],
      );
    }
  }
}

const SHOP_PHONE = "7981104597";
const SHOP_EMAIL = "thegrizzlypizzeria@gmail.com";
const OUTLET1_MAP = "https://maps.app.goo.gl/9apAQMGRWYVwQNSi6";

/** Replace the seeded placeholder phone, email, and Outlet 1 map. Keep a value the owner already changed. */
async function applyShopContacts() {
  const rs = await exec("SELECT data FROM settings WHERE id = 'shop'");
  const raw = rs.rows[0] ? s(rs.rows[0], "data") : "";
  let stored: Record<string, unknown> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    stored = {};
  }
  const next = { ...DEFAULT_SETTINGS, ...stored };
  let settingsChanged = false;
  if (stored["phone"] === "9000000001" || stored["phone"] == null) {
    next.phone = SHOP_PHONE;
    settingsChanged = true;
  }
  if (stored["whatsapp"] === "9000000001" || stored["whatsapp"] == null) {
    next.whatsapp = SHOP_PHONE;
    settingsChanged = true;
  }
  if (stored["email"] === "hello@grizzlypizzeria.com" || stored["email"] == null) {
    next.email = SHOP_EMAIL;
    settingsChanged = true;
  }
  if (
    stored["cancellationText"] ===
    "Cancel from My orders before the kitchen accepts. After accept, call the outlet — food already in the oven cannot be cancelled."
  ) {
    next.cancellationText = DEFAULT_SETTINGS.cancellationText;
    settingsChanged = true;
  }
  if (settingsChanged) {
    await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [JSON.stringify(next)]);
  }

  const outlets = await loadOutlets();
  for (const outlet of outlets) {
    let changed = false;
    if (outlet.id === "o1") {
      if (outlet.phone === "9000000001") {
        outlet.phone = SHOP_PHONE;
        changed = true;
      }
      if (outlet.mapUrl.includes("maps.google.com/?q=Kavuri")) {
        outlet.mapUrl = OUTLET1_MAP;
        changed = true;
      }
    }
    if (outlet.id === "o2" && outlet.phone === "9000000002") {
      outlet.phone = SHOP_PHONE;
      changed = true;
    }
    if (!changed) continue;
    await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [outlet.id, JSON.stringify(outlet)]);
  }
}

async function loadSettings(): Promise<ShopSettings> {
  const rs = await exec("SELECT data FROM settings WHERE id = 'shop'");
  return {
    ...DEFAULT_SETTINGS,
    ...parseJson(rs.rows[0] ? s(rs.rows[0], "data") : null, DEFAULT_SETTINGS),
  };
}

async function loadLoyalty(): Promise<LoyaltyRule> {
  const rs = await exec("SELECT data FROM loyalty WHERE id = 'shop'");
  return parseJson(rs.rows[0] ? s(rs.rows[0], "data") : null, DEFAULT_LOYALTY);
}

function mapCustomerRow(r: object): Customer {
  return {
    phone: s(r, "phone"),
    name: s(r, "name"),
    username: maybeS(r, "username"),
    email: maybeS(r, "email"),
    points: n(r, "points"),
    lifetimePoints: n(r, "lifetime_points"),
    visits: n(r, "visits"),
    streak: n(r, "streak"),
    lastVisit: maybeN(r, "last_visit"),
    history: parseJson(s(r, "history"), [] as Customer["history"]),
    waMarketingConsent: n(r, "wa_marketing_consent") === 1,
    waMarketingConsentAt: maybeN(r, "wa_marketing_consent_at"),
    waMarketingConsentSource: maybeS(r, "wa_marketing_consent_source") ?? undefined,
  };
}

async function loadCustomers(): Promise<Customer[]> {
  const rs = await exec(
    `SELECT phone, name, username, email, points, lifetime_points, visits, streak, last_visit, history,
            wa_marketing_consent, wa_marketing_consent_at, wa_marketing_consent_source
     FROM customers`,
  );
  return rs.rows.map((r) => mapCustomerRow(r));
}

async function loadCustomerByPhone(phone: string): Promise<Customer | null> {
  const rs = await exec(
    `SELECT phone, name, username, email, points, lifetime_points, visits, streak, last_visit, history,
            wa_marketing_consent, wa_marketing_consent_at, wa_marketing_consent_source
     FROM customers WHERE phone = ?`,
    [phone],
  );
  const row = rs.rows[0];
  return row ? mapCustomerRow(row) : null;
}

async function loadStaffPublic(): Promise<Staff[]> {
  const rs = await exec("SELECT username, name, role, outlet_id, active FROM staff WHERE active = 1");
  return rs.rows.map((r) => ({
    username: s(r, "username"),
    name: s(r, "name"),
    role: s(r, "role") as Staff["role"],
    outletId: maybeS(r, "outlet_id"),
  }));
}

async function loadWorkers(): Promise<KitchenWorker[]> {
  const rs = await exec("SELECT id, outlet_id, name, phone, role, active FROM workers");
  return rs.rows.map((r) => ({
    id: s(r, "id"),
    outletId: s(r, "outlet_id"),
    name: s(r, "name"),
    phone: maybeS(r, "phone"),
    role: s(r, "role") as KitchenWorker["role"],
    active: n(r, "active") === 1,
  }));
}

async function loadAttendance(): Promise<AttendanceRecord[]> {
  const rs = await exec(
    "SELECT id, worker_id, outlet_id, worker_name, clock_in, clock_out FROM attendance ORDER BY clock_in DESC",
  );
  return rs.rows.map((r) => ({
    id: s(r, "id"),
    workerId: s(r, "worker_id"),
    outletId: s(r, "outlet_id"),
    workerName: s(r, "worker_name"),
    clockIn: n(r, "clock_in"),
    clockOut: maybeN(r, "clock_out"),
  }));
}

async function loadAudit(): Promise<AuditEntry[]> {
  const rs = await exec("SELECT id, at, actor, action, detail FROM audit ORDER BY at DESC LIMIT 400");
  return rs.rows.map((r) => ({
    id: s(r, "id"),
    at: n(r, "at"),
    actor: s(r, "actor"),
    action: s(r, "action"),
    detail: s(r, "detail"),
  }));
}

async function loadMessages(): Promise<ContactMessage[]> {
  const rs = await exec("SELECT data FROM messages ORDER BY id DESC LIMIT 200");
  return rs.rows.map((r) => parseJson<ContactMessage>(s(r, "data"), null as unknown as ContactMessage)).filter(Boolean);
}

async function stamp(actor: string, action: string, detail: string) {
  await exec("INSERT INTO audit (id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)", [
    `aud_${uid()}`,
    Date.now(),
    actor,
    action,
    detail,
  ]);
}

function withWait(outlets: Outlet[], orders: Order[]) {
  return outlets.map((o) => {
    const per = minutesPerOrder(o);
    const queueLength = cookQueue(orders, o.id).length;
    return {
      ...o,
      minutesPerOrder: per,
      fallbackWaitMinutes: per,
      queueLength,
      waitMinutes: (queueLength + 1) * per,
    };
  });
}

async function attachShopper(db: DB, customer: AuthSession | null): Promise<DB> {
  if (!customer?.phone) return db;
  if (db.customers.some((c) => c.phone === customer.phone)) return db;
  const [meRow, mineRaw] = await Promise.all([
    loadCustomerByPhone(customer.phone),
    loadOrdersForPhone(customer.phone),
  ]);
  const me = meRow ? [meRow] : [];
  const mine = mineRaw.map(slimOrder);
  const seen = new Set(db.orders.map((o) => o.id));
  return {
    ...db,
    customers: me,
    orders: [...mine.filter((o) => !seen.has(o.id)), ...db.orders],
  };
}

export async function snapshot(ident: {
  staff?: AuthSession | null;
  customer?: AuthSession | null;
}): Promise<DB> {
  await ensureSeed();
  const staff = ident.staff?.kind === "staff" ? ident.staff : null;
  const customer = ident.customer?.kind === "customer" ? ident.customer : null;
  const nextNumber = Number((await meta("nextNumber")) ?? 101);

  if (staff?.role === "owner") {
    // Full slim history keeps admin filters/analytics/search working without multi‑MB blobs.
    const [outlets, menuRaw, ordersRaw, coupons, settings, loyalty, workers, attendance, customers, staffRows, audit, messages] =
      await Promise.all([
        loadOutlets(),
        loadMenu(),
        loadOrders(),
        loadCoupons(),
        loadSettings(),
        loadLoyalty(),
        loadWorkers(),
        loadAttendance(),
        loadCustomers(),
        loadStaffPublic(),
        loadAudit(),
        loadMessages(),
      ]);
    const menu = menuRaw.map(slimMenuItem);
    const orders = ordersRaw.map(slimOrder);
    return {
      version: 3,
      outlets: withWait(outlets, orders),
      menu,
      orders,
      customers,
      coupons,
      settings,
      loyalty,
      audit,
      messages,
      staff: staffRows,
      workers,
      attendance,
      nextNumber,
      syncVersion: getSyncVersion(),
    };
  }

  if (staff) {
    const outletId = staff.outletId;
    const [outlets, menuRaw, scopedRaw, coupons, settings, loyalty, workers, attendance] = await Promise.all([
      loadOutlets(),
      loadMenu(),
      loadKitchenOrders(outletId),
      loadCoupons(),
      loadSettings(),
      loadLoyalty(),
      loadWorkers(),
      loadAttendance(),
    ]);
    const menu = menuRaw.map(slimMenuItem);
    const scoped = scopedRaw.map(slimOrder);
    const kitchen: DB = {
      version: 3,
      outlets: withWait(outlets, scoped),
      menu,
      orders: scoped,
      customers: [],
      coupons,
      settings,
      loyalty,
      audit: [],
      messages: [],
      staff: [],
      workers: workers.filter((w) => !outletId || w.outletId === outletId),
      attendance: attendance.filter((a) => !outletId || a.outletId === outletId),
      nextNumber,
      syncVersion: getSyncVersion(),
    };
    return attachShopper(kitchen, customer);
  }

  const [outlets, menuRaw, coupons, settings, loyalty, mineRaw, meRow] = await Promise.all([
    loadOutlets(),
    loadMenu(),
    loadCoupons(),
    loadSettings(),
    loadLoyalty(),
    customer?.phone ? loadOrdersForPhone(customer.phone) : Promise.resolve([] as Order[]),
    customer?.phone ? loadCustomerByPhone(customer.phone) : Promise.resolve(null),
  ]);
  const menu = menuRaw.map(slimMenuItem);
  // Wait ETA only needs open cook tickets — not the customer's full history.
  const cookByOutlet = await Promise.all(
    outlets.map(async (o) => [o.id, await loadCookingOrdersForOutlet(o.id)] as const),
  );
  const outletById = new Map(outlets.map((o) => [o.id, o]));
  const cookMap = new Map(cookByOutlet);
  const mine = mineRaw.map((order) =>
    annotateReady(slimOrder(order), cookMap.get(order.outletId) ?? [], outletById.get(order.outletId)),
  );
  const cookFlat = cookByOutlet.flatMap(([, list]) => list);
  const me = meRow ? [meRow] : [];
  return {
    version: 3,
    outlets: withWait(outlets, cookFlat),
    menu,
    orders: mine,
    customers: me,
    coupons,
    settings,
    loyalty,
    audit: [],
    messages: [],
    staff: [],
    workers: [],
    attendance: [],
    nextNumber,
    syncVersion: getSyncVersion(),
  };
}

export type StaffAuthResult = Staff & { credentialVersion: number };

export async function staffLogin(username: string, password: string): Promise<StaffAuthResult> {
  await ensureSeed();
  const u = username.trim().toLowerCase();
  if (!rateOk(`staff:${u}`)) throw new Error("Too many attempts. Wait a few minutes.");
  const rs = await exec(
    "SELECT username, name, role, outlet_id, password_hash, failed_attempts, locked_until, active, credential_version FROM staff WHERE username = ?",
    [u],
  );
  const row = rs.rows[0];
  // Generic error — do not reveal whether the username exists, is inactive, or the password is wrong.
  const deny = () => {
    throw new Error("Wrong username or password.");
  };
  if (!row) {
    await verifyPassword(password, await dummyPasswordHash());
    deny();
  }
  const locked = maybeN(row!, "locked_until") ?? 0;
  if (locked > Date.now()) throw new Error("This account is locked. Try again later.");
  const active = n(row!, "active");
  // Treat missing column / pre-migration rows as active (DEFAULT 1).
  if (active === 0) {
    await verifyPassword(password, await dummyPasswordHash());
    deny();
  }
  const ok = await verifyPassword(password, s(row!, "password_hash"));
  if (!ok) {
    const fails = n(row!, "failed_attempts") + 1;
    const lock = fails >= FAIL_LIMIT ? Date.now() + LOCK_MS : null;
    await exec("UPDATE staff SET failed_attempts = ?, locked_until = ? WHERE username = ?", [fails, lock, u]);
    deny();
  }
  const role = s(row!, "role") as Staff["role"];
  const outletId = maybeS(row!, "outlet_id");
  if (role === "kitchen") {
    if (!outletId) deny();
    const outlets = await loadOutlets();
    if (!outlets.some((o) => o.id === outletId)) deny();
  }
  await exec("UPDATE staff SET failed_attempts = 0, locked_until = NULL WHERE username = ?", [u]);
  await stamp(s(row!, "name"), "auth.staff", "Signed in");
  return {
    username: s(row!, "username"),
    name: s(row!, "name"),
    role,
    outletId,
    credentialVersion: n(row!, "credential_version") || 1,
  };
}

/** Validate a staff session on every protected request. */
export async function activeStaff(session: AuthSession | null): Promise<AuthSession | null> {
  if (session?.kind !== "staff" || !session.username) return null;
  const rs = await exec(
    "SELECT username, name, role, outlet_id, active, credential_version FROM staff WHERE username = ?",
    [session.username],
  );
  const row = rs.rows[0];
  if (!row) return null;
  if (n(row, "active") === 0) return null;
  const version = n(row, "credential_version") || 1;
  if ((session.credentialVersion ?? 1) !== version) return null;
  const role = s(row, "role") as Staff["role"];
  const outletId = maybeS(row, "outlet_id");
  if (role === "kitchen") {
    if (!outletId) return null;
    const outlets = await loadOutlets();
    if (!outlets.some((o) => o.id === outletId)) return null;
  }
  return {
    kind: "staff",
    username: s(row, "username"),
    role,
    staffName: s(row, "name"),
    credentialVersion: version,
    ...(outletId ? { outletId } : {}),
  };
}

export async function rotateStaffPasswordFromEnv(auth: AuthSession | null, username: string) {
  return rotateStaffPasswordFromEnvImpl(auth, username);
}

const CUSTOMER_AUTH_COLS =
  "phone, name, username, email, password_hash, failed_attempts, locked_until, credential_version";

let dummyHash: Promise<string> | null = null;
function dummyPasswordHash() {
  dummyHash ??= hashPassword("grizzly-dummy-login-timing");
  return dummyHash;
}

function requireIdentity(issue: string | null) {
  if (issue) throw new Error(issue);
}

async function findCustomerRow(login: string) {
  const raw = login.trim();
  if (!raw) return exec(`SELECT ${CUSTOMER_AUTH_COLS} FROM customers WHERE phone = ?`, [""]);
  if (raw.includes("@")) {
    return exec(`SELECT ${CUSTOMER_AUTH_COLS} FROM customers WHERE lower(email) = ?`, [normalizeEmail(raw)]);
  }
  if (!phoneIssue(raw)) {
    return exec(`SELECT ${CUSTOMER_AUTH_COLS} FROM customers WHERE phone = ?`, [normalizePhone(raw)]);
  }
  return exec(`SELECT ${CUSTOMER_AUTH_COLS} FROM customers WHERE lower(username) = ?`, [normalizeUsername(raw)]);
}

export async function activeCustomer(session: AuthSession | null) {
  if (session?.kind !== "customer" || !session.phone) return null;
  const rs = await exec("SELECT credential_version FROM customers WHERE phone = ?", [session.phone]);
  const row = rs.rows[0];
  if (!row) return null;
  const version = n(row, "credential_version") || 1;
  if ((session.credentialVersion ?? 1) !== version) return null;
  return session;
}

export async function customerPasswordLogin(input: { username: string; password: string }) {
  await ensureSeed();
  const login = input.username.trim();
  if (!login) throw new Error("Enter your username, email or phone.");
  if (!input.password) throw new Error("Enter your password.");
  const rateKey = login.includes("@")
    ? normalizeEmail(login)
    : !phoneIssue(login)
      ? normalizePhone(login)
      : normalizeUsername(login);
  if (!rateOk(`cust-login:${rateKey}`, 8, 10 * 60_000)) {
    throw new Error("Too many attempts. Wait a few minutes.");
  }
  const rs = await findCustomerRow(login);
  const row = rs.rows[0];
  if (!row) {
    await verifyPassword(input.password, await dummyPasswordHash());
    throw new Error("Wrong username or password.");
  }
  const locked = maybeN(row, "locked_until") ?? 0;
  if (locked > Date.now()) throw new Error("Too many attempts. Try again in a few minutes.");
  const ok = await verifyPassword(input.password, s(row, "password_hash"));
  const phone = s(row, "phone");
  if (!ok) {
    const fails = n(row, "failed_attempts") + 1;
    const lock = fails >= FAIL_LIMIT ? Date.now() + LOCK_MS : null;
    await exec("UPDATE customers SET failed_attempts = ?, locked_until = ? WHERE phone = ?", [fails, lock, phone]);
    throw new Error("Wrong username or password.");
  }
  await exec("UPDATE customers SET failed_attempts = 0, locked_until = NULL WHERE phone = ?", [phone]);
  return {
    phone,
    name: s(row, "name"),
    username: maybeS(row, "username") ?? normalizeUsername(login),
    credentialVersion: n(row, "credential_version") || 1,
  };
}

export async function registerCustomer(input: {
  username: string;
  email: string;
  phone: string;
  password: string;
  /** Optional explicit opt-in only — never default true. */
  waMarketingConsent?: boolean | undefined;
}) {
  await ensureSeed();
  requireIdentity(usernameIssue(input.username));
  requireIdentity(emailIssue(input.email));
  requireIdentity(phoneIssue(input.phone));
  assertCustomerPassword(input.password);
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (!rateOk(`cust-register:${phone}`, 5, 15 * 60_000) || !rateOk(`cust-register:${email}`, 5, 15 * 60_000)) {
    throw new Error("Too many attempts. Wait a few minutes.");
  }
  const passwordHash = await hashPassword(input.password);

  return serialize(async () => {
    const takenPhone = await exec("SELECT phone FROM customers WHERE phone = ?", [phone]);
    if (takenPhone.rows.length) throw new Error("That phone number is already registered. Sign in.");
    const takenUser = await exec("SELECT phone FROM customers WHERE lower(username) = ?", [username]);
    if (takenUser.rows.length) throw new Error("That username is already registered.");
    const takenEmail = await exec("SELECT phone FROM customers WHERE lower(email) = ?", [email]);
    if (takenEmail.rows.length) throw new Error("That email is already registered. Sign in.");
    const consent = input.waMarketingConsent === true;
    try {
      await exec(
        `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, failed_attempts, credential_version, wa_marketing_consent, wa_marketing_consent_at, wa_marketing_consent_source)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, '[]', 0, 1, ?, ?, ?)`,
        [
          phone,
          username,
          username,
          email,
          passwordHash,
          consent ? 1 : 0,
          consent ? Date.now() : null,
          consent ? "register" : null,
        ],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/unique/i.test(message)) throw new Error("That phone, email or username is already registered.");
      throw error;
    }
    enqueueContactSyncSafe(phone);
    return { phone, name: username, username, credentialVersion: 1 };
  });
}

/**
 * Simple shopper identify: name + phone only (no password).
 * Creates the customer on first visit and reuses them by phone for visit tracking.
 */
export async function identifyCustomer(input: {
  name: string;
  phone: string;
  /** Optional explicit opt-in only — never default true; ignored when already registered unless true. */
  waMarketingConsent?: boolean | undefined;
}) {
  await ensureSeed();
  const name = input.name.trim();
  if (name.length < 2) throw new Error("Enter your name.");
  requireIdentity(phoneIssue(input.phone));
  const phone = normalizePhone(input.phone);
  if (!rateOk(`cust-identify:${phone}`, 20, 10 * 60_000)) {
    throw new Error("Too many attempts. Wait a few minutes.");
  }

  return serialize(async () => {
    const existing = await exec(
      "SELECT phone, name, username, credential_version FROM customers WHERE phone = ?",
      [phone],
    );
    const row = existing.rows[0];
    const consent = input.waMarketingConsent === true;
    if (row) {
      await exec("UPDATE customers SET name = ? WHERE phone = ?", [name, phone]);
      if (consent) {
        const { isSuppressed } = await import("./wa-marketing");
        if (!(await isSuppressed(phone))) {
          await exec(
            `UPDATE customers SET wa_marketing_consent = 1, wa_marketing_consent_at = ?, wa_marketing_consent_source = ?
             WHERE phone = ? AND wa_marketing_consent = 0`,
            [Date.now(), "checkout_identify", phone],
          );
        }
      }
      enqueueContactSyncSafe(phone);
      return {
        phone,
        name,
        username: maybeS(row, "username") ?? phone,
        credentialVersion: n(row, "credential_version") || 1,
      };
    }
    const passwordHash = await hashPassword(`guest:${phone}:${randomGuestSecret()}`);
    const username = `g_${phone}`;
    try {
      await exec(
        `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, failed_attempts, credential_version, wa_marketing_consent, wa_marketing_consent_at, wa_marketing_consent_source)
         VALUES (?, ?, ?, NULL, ?, 0, 0, 0, 0, '[]', 0, 1, ?, ?, ?)`,
        [phone, name, username, passwordHash, consent ? 1 : 0, consent ? Date.now() : null, consent ? "checkout_identify" : null],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/unique/i.test(message)) {
        await exec("UPDATE customers SET name = ? WHERE phone = ?", [name, phone]);
        enqueueContactSyncSafe(phone);
        return { phone, name, username, credentialVersion: 1 };
      }
      throw error;
    }
    enqueueContactSyncSafe(phone);
    return { phone, name, username, credentialVersion: 1 };
  });
}

function randomGuestSecret() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function changeCustomerPassword(
  auth: AuthSession | null,
  input: { currentPassword: string; newPassword: string },
) {
  if (auth?.kind !== "customer" || !auth.phone) throw new Error("Sign in first.");
  assertCustomerPassword(input.newPassword);
  if (input.currentPassword === input.newPassword) throw new Error("Choose a different password.");
  if (!rateOk(`cust-pw:${auth.phone}`, 5, 15 * 60_000)) {
    throw new Error("Too many attempts. Wait a few minutes.");
  }
  const phone = auth.phone;
  return serialize(async () => {
    const rs = await exec("SELECT password_hash, credential_version FROM customers WHERE phone = ?", [phone]);
    const row = rs.rows[0];
    if (!row) throw new Error("Sign in first.");
    const ok = await verifyPassword(input.currentPassword, s(row, "password_hash"));
    if (!ok) throw new Error("Current password is wrong.");
    const credentialVersion = (n(row, "credential_version") || 1) + 1;
    await exec("UPDATE customers SET password_hash = ?, credential_version = ?, failed_attempts = 0, locked_until = NULL WHERE phone = ?", [
      await hashPassword(input.newPassword),
      credentialVersion,
      phone,
    ]);
    return { credentialVersion };
  });
}

export async function saveOrder(order: Order) {
  const stored = withoutReadyEstimate(order);
  await exec(
    `INSERT INTO orders (id, number, outlet_id, phone, status, created_at, data, checkout_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status = excluded.status,
       data = excluded.data,
       checkout_key = COALESCE(excluded.checkout_key, orders.checkout_key)`,
    [
      stored.id,
      stored.number,
      stored.outletId,
      stored.phone,
      stored.status,
      stored.createdAt,
      JSON.stringify(stored),
      stored.checkoutKey ?? null,
    ],
  );
  await publishOrderView(stored);
}

/** Persist already happened. Publish this ticket and the outlet queue so waits move. */
async function publishOrderView(order: Order) {
  try {
    const [cooking, outlets] = await Promise.all([
      loadCookingOrdersForOutlet(order.outletId),
      loadOutlets(),
    ]);
    const outlet = outlets.find((item) => item.id === order.outletId);
    const tickets = cooking.filter((ticket) => countsTowardKitchen(ticket) || ticket.id === order.id);
    if (!tickets.some((ticket) => ticket.id === order.id)) tickets.push(order);
    const seen = new Set<string>();
    for (const ticket of tickets) {
      if (seen.has(ticket.id)) continue;
      seen.add(ticket.id);
      publishSync({ kind: "order", order: slimOrder(annotateReady(ticket, cooking, outlet)) });
    }
  } catch (error) {
    console.error("order sync publish failed", error);
    publishSync({ kind: "order", order: slimOrder(order) });
  }
}

function assertCheckoutKey(key: string) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) {
    throw new Error("Checkout session is invalid. Refresh and try again.");
  }
}

async function orderByCheckoutKey(key: string): Promise<Order | null> {
  const rs = await exec("SELECT data FROM orders WHERE checkout_key = ? LIMIT 1", [key]);
  const raw = rs.rows[0] ? s(rs.rows[0], "data") : null;
  return raw ? parseJson<Order>(raw, null as unknown as Order) : null;
}

type PlaceInput = {
  payment: PaymentMethod;
  /** Online checkout only. Keeps the order unpaid until Razorpay capture is verified. */
  awaitPayment?: boolean;
  name: string;
  notes?: string;
  scheduledFor?: number;
  cart: CartLine[];
  outletId: string | null;
  redeemStepId: string | null;
  couponCode: string | null;
  /**
   * Per-attempt client key. Retries / concurrent submits with the same key return
   * the existing order. A new key (or omitted) creates a separate legitimate order.
   */
  checkoutKey?: string;
};

/** Coupon, points and WhatsApp run once. A later call only applies payment fields. */
export async function grantOrderBenefits(order: Order, extra?: Partial<Order>) {
  if (order.benefitsApplied) {
    const next = { ...order, ...extra };
    await saveOrder(next);
    return next;
  }
  const now = Date.now();
  if (order.couponCode) {
    const coupons = await loadCoupons();
    const coupon = coupons.find((c) => c.code.toLowerCase() === order.couponCode!.toLowerCase());
    if (coupon) {
      await exec("INSERT OR REPLACE INTO coupons (id, data) VALUES (?, ?)", [
        coupon.id,
        JSON.stringify({ ...coupon, used: coupon.used + 1 }),
      ]);
    }
  }
  if (order.pointsUsed > 0) {
    const customer = await loadCustomerByPhone(order.phone);
    if (customer) {
      const deduct = Math.min(customer.points, order.pointsUsed);
      if (deduct > 0) {
        await exec("UPDATE customers SET points = ?, history = ? WHERE phone = ?", [
          customer.points - deduct,
          JSON.stringify([
            { at: now, delta: -deduct, label: `Redeemed on order #${order.number}` },
            ...customer.history,
          ]),
          customer.phone,
        ]);
      }
    }
  }
  const next: Order = { ...order, ...extra, benefitsApplied: true };
  // Persist + sync publish first so customer/kitchen see the paid order before WhatsApp.
  await saveOrder(next);
  // Fire-and-forget outbox. Never await — checkout/payment paths must not wait on Interakt.
  enqueueOrderConfirmationSafe({
    orderId: next.id,
    phone: next.phone,
    customerName: next.customerName,
    orderNumber: next.number,
    orderTotal: next.total,
  });
  // Contact traits update is async and never awaited on the payment path.
  enqueueContactSyncSafe(next.phone);
  return next;
}

export async function placeOrder(auth: AuthSession | null, input: PlaceInput) {
  if (input.payment !== "online") {
    throw new Error("Pay at the counter is closed. Pay online to place this order.");
  }
  if (!input.awaitPayment) {
    throw new Error("Online orders are confirmed only after Razorpay verifies the payment.");
  }
  const phone = auth?.kind === "customer" ? auth.phone : undefined;
  if (!phone) throw new Error("Sign in to place an order.");
  if (!input.outletId || !input.cart.length) throw new Error("Missing outlet or cart.");

  // Heavy catalog reads happen outside the write lock to cut contention under concurrency.
  const [outlets, menu, coupons, settings, loyalty, customer] = await Promise.all([
    loadOutlets(),
    loadMenu(),
    loadCoupons(),
    loadSettings(),
    loadLoyalty(),
    loadCustomerByPhone(phone),
  ]);
  const outletPreview = outlets.find((o) => o.id === input.outletId);
  if (!outletPreview) throw new Error("Unknown outlet.");
  if (!canOrder(outletPreview)) throw new Error("This outlet isn't taking orders right now.");
  for (const line of input.cart) {
    const item = menu.find((m) => m.id === line.itemId);
    if (!item) throw new Error(`"${line.name}" is no longer on the menu.`);
    if (item.availability[outletPreview.id] === false) {
      throw new Error(`"${item.name}" is sold out at this outlet.`);
    }
  }
  const lines = repriceLines(input.cart, menu, outletPreview.id).map((line) => ({
    ...line,
    lineId: line.lineId || uid(),
    prepMinutes: line.prepMinutes || settings.defaultPrepMinutes,
    lineStatus: "queued" as const,
  }));
  const subtotal = cartSubtotal(lines);
  let step = loyalty.steps.find((x) => x.id === input.redeemStepId) ?? null;
  if (step && (customer?.points ?? 0) < step.points) step = null;
  const coupon = input.couponCode
    ? (coupons.find((c) => c.code.toLowerCase() === input.couponCode!.toLowerCase()) ?? null)
    : null;
  if (coupon) {
    const check = validateCoupon(coupon, subtotal, Date.now());
    if (!check.ok) throw new Error(check.reason);
  }
  const bill = computeBill(lines, loyalty, step, billOptions(settings, coupon, menu));

  return serialize(() =>
    placeOrderUnlocked(auth, input, {
      phone,
      lines,
      bill,
      coupon,
      customerName: input.name.trim() || auth?.customerName || customer?.name || "Guest",
    }),
  );
}

/** Caller must already hold the write lock. Online orders skip benefits until payment is captured. */
export async function placeOrderUnlocked(
  auth: AuthSession | null,
  input: PlaceInput,
  prepared?: {
    phone: string;
    lines: CartLine[];
    bill: ReturnType<typeof computeBill>;
    coupon: Coupon | null;
    customerName: string;
  },
) {
  const phone = prepared?.phone ?? (auth?.kind === "customer" ? auth.phone : undefined);
  if (!phone) throw new Error("Sign in to place an order.");
  if (!input.outletId || !input.cart.length) throw new Error("Missing outlet or cart.");
  if (input.payment === "online" && !input.awaitPayment) {
    throw new Error("Online orders are confirmed only after Razorpay verifies the payment.");
  }

  // Idempotent retry: same checkoutKey → same unpaid in-flight order (no duplicate).
  // Never return a paid / Collected / QR-issued historical ticket for a new purchase.
  if (input.checkoutKey) {
    assertCheckoutKey(input.checkoutKey);
    const existing = await orderByCheckoutKey(input.checkoutKey);
    if (existing) {
      if (existing.phone !== phone) {
        throw new Error("Checkout session is invalid. Refresh and try again.");
      }
      const terminal =
        existing.paid ||
        existing.paymentStatus === "PAID" ||
        existing.status === "Collected" ||
        existing.qrUsed === true ||
        Boolean(existing.qrToken);
      if (terminal) {
        throw new Error(
          "This checkout session was already completed. Refresh the page and place a new order.",
        );
      }
      return existing;
    }
  }

  // Inside the lock: re-check live outlet/availability + allocate number + persist.
  const [outlets, cooking, menu] = await Promise.all([
    loadOutlets(),
    loadCookingOrdersForOutlet(input.outletId),
    prepared ? Promise.resolve(null) : loadMenu(),
  ]);
  const outlet = outlets.find((o) => o.id === input.outletId);
  if (!outlet) throw new Error("Unknown outlet.");
  if (!canOrder(outlet)) throw new Error("This outlet isn't taking orders right now.");

  let lines = prepared?.lines;
  let bill = prepared?.bill;
  let coupon = prepared?.coupon ?? null;
  if (!lines || !bill) {
    const menuLive = menu ?? (await loadMenu());
    for (const line of input.cart) {
      const item = menuLive.find((m) => m.id === line.itemId);
      if (!item) throw new Error(`"${line.name}" is no longer on the menu.`);
      if (item.availability[outlet.id] === false) {
        throw new Error(`"${item.name}" is sold out at this outlet.`);
      }
    }
    const settings = await loadSettings();
    const loyalty = await loadLoyalty();
    const coupons = await loadCoupons();
    const customer = await loadCustomerByPhone(phone);
    lines = repriceLines(input.cart, menuLive, outlet.id).map((line) => ({
      ...line,
      lineId: line.lineId || uid(),
      prepMinutes: line.prepMinutes || settings.defaultPrepMinutes,
      lineStatus: "queued" as const,
    }));
    const subtotal = cartSubtotal(lines);
    let step = loyalty.steps.find((x) => x.id === input.redeemStepId) ?? null;
    if (step && (customer?.points ?? 0) < step.points) step = null;
    coupon = input.couponCode
      ? (coupons.find((c) => c.code.toLowerCase() === input.couponCode!.toLowerCase()) ?? null)
      : null;
    if (coupon) {
      const check = validateCoupon(coupon, subtotal, Date.now());
      if (!check.ok) throw new Error(check.reason);
    }
    bill = computeBill(lines, loyalty, step, billOptions(settings, coupon, menuLive));
  } else {
    // Fast re-check availability without rebuilding the bill.
    const menuLive = await loadMenu();
    for (const line of input.cart) {
      const item = menuLive.find((m) => m.id === line.itemId);
      if (!item || item.availability[outlet.id] === false) {
        throw new Error(`"${line.name}" is sold out at this outlet.`);
      }
    }
  }

  const now = Date.now();
  const number = Number((await meta("nextNumber")) ?? 101);
  const kitchenCooks = cooking.filter(countsTowardKitchen);
  const waitMins = waitForNewOrder(kitchenCooks, outlet.id, minutesPerOrder(outlet));
  const order: Order = {
    id: `ord_${number}_${uid()}`,
    number,
    outletId: outlet.id,
    customerName: prepared?.customerName || input.name.trim() || auth?.customerName || "Guest",
    phone,
    lines,
    ...bill,
    payment: "online",
    paid: false,
    paymentStatus: "PENDING",
    status: "Placed",
    history: [{ status: "Placed", at: now }],
    createdAt: now,
    promisedAt: input.scheduledFor ?? now + waitMins * 6e4,
    waitMinutes: waitMins,
    ...(coupon?.code ? { couponCode: coupon.code } : {}),
    ...(input.scheduledFor ? { scheduledFor: input.scheduledFor } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.checkoutKey ? { checkoutKey: input.checkoutKey } : {}),
  };
  try {
    await saveOrder(order);
  } catch (error) {
    // Concurrent retry won the unique checkout_key race — return the winner.
    if (input.checkoutKey && /UNIQUE|constraint|checkout_key/i.test(String(error))) {
      const winner = await orderByCheckoutKey(input.checkoutKey);
      if (winner && winner.phone === phone) return winner;
    }
    throw error;
  }
  await setMeta("nextNumber", String(number + 1));
  await stamp(order.customerName, "order.place", `#${order.number} placed (online, unpaid)`);
  return order;
}

/** Online pickup QR is created only once the kitchen marks a paid order ready. */
function issuePickupQr(order: Order): Order {
  if (order.status !== "Ready" || order.payment !== "online" || !order.paid || order.qrToken) return order;
  return { ...order, qrToken: uid() + uid() };
}

/**
 * Reflect line collection onto order status only.
 * Kitchen stages (Accepted / Preparing / Ready) advance solely via setOrderStatus —
 * never auto-walked from setLineReady.
 */
function syncOrderStatus(order: Order): Order {
  const lines = order.lines;
  const now = Date.now();
  if (!lines.length) return issuePickupQr(order);
  if (lines.every((l) => l.lineStatus === "collected")) {
    let next = order;
    if (next.status !== "Collected") {
      next = {
        ...next,
        status: "Collected",
        history: [...next.history, { status: "Collected", at: now }],
        ...(next.payment === "online" ? { qrUsed: true } : {}),
      };
    } else if (next.payment === "online") {
      next = { ...next, qrUsed: true };
    }
    return next;
  }
  return issuePickupQr(order);
}

export async function setOrderStatus(auth: AuthSession | null, id: string, status: OrderStatus, reason?: string) {
  requireStaff(auth);
  return serialize(async () => {
    const current = await getOrderById(id);
    if (!current) throw new Error("Order not found.");
    guardOutlet(auth, current.outletId);
    if (current.payment === "online" && !current.paid && status !== "Rejected") {
      throw new Error("This online order is not paid yet.");
    }
    if (status === "Collected") {
      if (current.payment === "online" && !current.paid) {
        throw new Error("This online order is not paid yet.");
      }
      if (current.status === "Collected" || current.qrUsed) {
        throw new Error("This order was already collected.");
      }
      if (current.status !== "Ready") {
        throw new Error(
          current.payment === "online"
            ? "Online orders can only be handed over when Ready."
            : `Can't move an order from ${current.status} to Collected.`,
        );
      }
      const next = collectReadyLines(current);
      await finishIfCollected(next, auth);
      return next;
    }
    if (!canTransition(current.status, status)) {
      throw new Error(`Can't move an order from ${current.status} to ${status}.`);
    }
    if (status === "Rejected" && !reason?.trim()) throw new Error("A reject reason is required.");
    const now = Date.now();
    let lines = current.lines;
    if (status === "Preparing") {
      lines = lines.map((l) =>
        l.lineStatus === "queued" ? { ...l, lineStatus: "preparing" as const, startedAt: now } : l,
      );
    }
    if (status === "Ready") {
      lines = lines.map((l) =>
        l.lineStatus !== "collected"
          ? { ...l, lineStatus: "ready" as const, readyAt: l.readyAt ?? now }
          : l,
      );
    }
    const next: Order = issuePickupQr({
      ...current,
      status,
      lines,
      rejectReason: reason ?? current.rejectReason,
      history: [...current.history, { status, at: now }],
    });
    await saveOrder(next);
    await stamp(auth?.staffName ?? "Staff", "order.status", `#${next.number} → ${status}${reason ? ` (${reason})` : ""}`);
    return next;
  });
}

export async function setLineReady(auth: AuthSession | null, orderId: string, lineId: string) {
  requireStaff(auth);
  return serialize(async () => {
    const current = await getOrderById(orderId);
    if (!current) throw new Error("Order not found.");
    guardOutlet(auth, current.outletId);
    if (current.payment === "online" && !current.paid) throw new Error("This online order is not paid yet.");
    if (current.status === "Collected" || current.status === "Rejected") {
      throw new Error(`Can't update lines on a ${current.status.toLowerCase()} order.`);
    }
    // Individual item prep is allowed after Accept; stages themselves require setOrderStatus.
    if (current.status === "Placed") {
      throw new Error("Accept the order before marking items ready.");
    }
    // Remaining legal statuses: Accepted | Preparing | Ready.
    const line = current.lines.find((l) => l.lineId === lineId);
    if (!line) throw new Error("Line not found.");
    if (line.lineStatus === "collected") {
      throw new Error("That item was already handed over.");
    }
    if (line.lineStatus === "ready") return current;
    const now = Date.now();
    const lines = current.lines.map((l) =>
      l.lineId === lineId ? { ...l, lineStatus: "ready" as const, readyAt: now } : l,
    );
    // Do not auto-advance Accepted/Preparing/Ready — kitchen must use stage actions.
    const next = syncOrderStatus({ ...current, lines });
    await saveOrder(next);
    await stamp(auth?.staffName ?? "Staff", "order.line", `#${next.number} line ready`);
    return next;
  });
}

function collectReadyLines(order: Order): Order {
  const now = Date.now();
  const lines = order.lines.map((l) =>
    l.lineStatus === "ready" ? { ...l, lineStatus: "collected" as const, collectedAt: now } : l,
  );
  // Status / qrUsed updates (including Collected history) come from syncOrderStatus only.
  return syncOrderStatus({ ...order, lines });
}

async function finishIfCollected(order: Order, auth: AuthSession | null) {
  if (order.status === "Collected") {
    const now = Date.now();
    const rs = await exec(
      "SELECT phone, points, lifetime_points, visits, streak, last_visit, history FROM customers WHERE phone = ?",
      [order.phone],
    );
    const row = rs.rows[0];
    if (row) {
      const last = maybeN(row, "last_visit") ?? 0;
      const streak = last && now - last < 8 * 864e5 ? n(row, "streak") + 1 : 1;
      const history = [
        { at: now, delta: order.pointsEarned, label: `Order #${order.number}` },
        ...parseJson(s(row, "history"), [] as Customer["history"]),
      ];
      await exec(
        "UPDATE customers SET points = ?, lifetime_points = ?, visits = ?, streak = ?, last_visit = ?, history = ? WHERE phone = ?",
        [
          n(row, "points") + order.pointsEarned,
          n(row, "lifetime_points") + order.pointsEarned,
          n(row, "visits") + 1,
          streak,
          now,
          JSON.stringify(history),
          order.phone,
        ],
      );
      enqueueContactSyncSafe(order.phone);
    }
  }
  await saveOrder(order);
  await stamp(auth?.staffName ?? "Staff", "order.collect", `#${order.number}`);
}

export async function collectPickup(auth: AuthSession | null, raw: string, outletId: string) {
  requireStaff(auth);
  guardOutlet(auth, outletId);
  const orders = await loadOrders();
  const verdict = evaluateScan(orders, raw, outletId);
  const order = verdict.order ? orders.find((o) => o.id === verdict.order!.id) : undefined;
  if (!verdict.ok) {
    return order
      ? { ok: false as const, reason: verdict.reason, order }
      : { ok: false as const, reason: verdict.reason };
  }
  if (!order) return { ok: false as const, reason: "No order found" };
  return { ok: true as const, order };
}

export async function markCounterPaymentCollected(auth: AuthSession | null, orderId: string) {
  requireStaff(auth);
  return serialize(async () => {
    const current = await getOrderById(orderId);
    if (!current) throw new Error("Order not found.");
    guardOutlet(auth, current.outletId);
    if (current.payment !== "counter") throw new Error("Online payments are confirmed by Razorpay.");
    if (current.paid) return current;
    const now = Date.now();
    const next: Order = { ...current, paid: true, paymentStatus: "PAID" };
    await saveOrder(next);
    await exec(
      `UPDATE payments SET status = 'PAID', paid_at = ?, updated_at = ?, error = NULL
       WHERE order_id = ? AND method = 'PAY_AT_COUNTER'`,
      [now, now, current.id],
    );
    await stamp(auth?.staffName ?? "Staff", "payment.collect", `#${next.number} counter payment collected`);
    return next;
  });
}

export async function confirmPickup(auth: AuthSession | null, orderId: string) {
  requireStaff(auth);
  return serialize(async () => {
    const current = await getOrderById(orderId);
    if (!current) throw new Error("Order not found.");
    guardOutlet(auth, current.outletId);
    if (current.payment === "online" && !current.paid) {
      throw new Error("This online order is not paid yet.");
    }
    if (current.status === "Collected" || current.qrUsed) {
      throw new Error("This order was already collected.");
    }
    if (current.payment === "online" && current.status !== "Ready") {
      throw new Error("Online orders can only be handed over when Ready.");
    }
    const hasReady = current.lines.some((l) => l.lineStatus === "ready")
      || (current.lines.length === 0 && current.status === "Ready");
    if (!hasReady) {
      throw new Error("Nothing is ready for pickup yet.");
    }
    const next = collectReadyLines(current);
    await finishIfCollected(next, auth);
    return next;
  });
}

/** Re-check availability + live prices before the customer commits (no writes). */
export async function validateCheckout(
  auth: AuthSession | null,
  input: {
    cart: CartLine[];
    outletId: string | null;
    redeemStepId: string | null;
    couponCode: string | null;
  },
) {
  const phone = auth?.kind === "customer" ? auth.phone : undefined;
  if (!phone) throw new Error("Sign in to place an order.");
  if (!input.outletId || !input.cart.length) throw new Error("Missing outlet or cart.");
  const [outlets, menu, coupons, settings, loyalty, customer] = await Promise.all([
    loadOutlets(),
    loadMenu(),
    loadCoupons(),
    loadSettings(),
    loadLoyalty(),
    loadCustomerByPhone(phone),
  ]);
  const outlet = outlets.find((o) => o.id === input.outletId);
  if (!outlet) throw new Error("Unknown outlet.");
  if (!canOrder(outlet)) throw new Error("This outlet isn't taking orders right now.");
  const soldOut: string[] = [];
  for (const line of input.cart) {
    const item = menu.find((m) => m.id === line.itemId);
    if (!item || item.availability[outlet.id] === false) {
      soldOut.push(line.name);
    }
  }
  if (soldOut.length) {
    throw new Error(`Sold out: ${soldOut.join(", ")}. Remove them to continue.`);
  }
  const lines = repriceLines(input.cart, menu, outlet.id);
  const subtotal = cartSubtotal(lines);
  let step = loyalty.steps.find((x) => x.id === input.redeemStepId) ?? null;
  if (step && (customer?.points ?? 0) < step.points) step = null;
  const coupon = input.couponCode
    ? (coupons.find((c) => c.code.toLowerCase() === input.couponCode!.toLowerCase()) ?? null)
    : null;
  if (coupon) {
    const check = validateCoupon(coupon, subtotal, Date.now());
    if (!check.ok) throw new Error(check.reason);
  }
  const bill = computeBill(lines, loyalty, step, billOptions(settings, coupon, menu));
  const priceChanged = lines.some((line, i) => line.unitPrice !== input.cart[i]?.unitPrice);
  return {
    ok: true as const,
    outletId: outlet.id,
    lines,
    bill,
    priceChanged,
    soldOut: [] as string[],
  };
}

export async function updateOutlet(auth: AuthSession | null, id: string, patch: Partial<Outlet>) {
  requireStaff(auth);
  guardOutlet(auth, id);
  if (auth.role === "kitchen") {
    if (!kitchenOutletPatchAllowed(patch as Record<string, unknown>)) {
      throw new Error("Kitchen can only change open/pause and wait timing for their outlet.");
    }
  }
  const rs = await exec("SELECT data FROM outlets WHERE id = ?", [id]);
  const current = parseJson<Outlet>(rs.rows[0] ? s(rs.rows[0], "data") : null, null as unknown as Outlet);
  if (!current) throw new Error("Outlet not found.");
  const merged: Outlet = { ...current, ...patch, id };
  const slot = Math.max(
    1,
    Math.min(
      120,
      Math.round(
        patch.minutesPerOrder ??
          patch.waitMinutes ??
          current.minutesPerOrder ??
          current.fallbackWaitMinutes ??
          current.waitMinutes ??
          10,
      ),
    ),
  );
  const stored: Outlet = {
    id: merged.id,
    name: merged.name,
    short: merged.short,
    address: merged.address,
    hours: merged.hours,
    openHour: merged.openHour,
    closeHour: merged.closeHour,
    mapUrl: merged.mapUrl,
    phone: merged.phone,
    waitMinutes: slot,
    minutesPerOrder: slot,
    fallbackWaitMinutes: slot,
    isOpen: merged.isOpen,
    pauseOrders: merged.pauseOrders,
    ...(merged.forceOpen ? { forceOpen: true } : {}),
  };
  await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [id, JSON.stringify(stored)]);
  await stamp(auth?.staffName ?? "Staff", "outlet.update", `${id}: ${Object.keys(patch).join(", ")}`);
  publishSync({ kind: "outlet", outlet: stored });
  return stored;
}

/** Owner adds a new den — appears for customers, kitchen, and admin. */
export async function createOutlet(
  auth: AuthSession | null,
  input: {
    short: string;
    address: string;
    hours?: string;
    phone?: string;
    openHour?: number;
    closeHour?: number;
    mapUrl?: string;
    minutesPerOrder?: number;
  },
) {
  requireOwner(auth);
  const short = input.short.trim() || "New outlet";
  const address = input.address.trim();
  if (!address) throw new Error("Enter the outlet address.");
  const slot = Math.max(1, Math.min(120, Math.round(input.minutesPerOrder ?? 10)));
  const openHour = Math.max(0, Math.min(23, Math.round(input.openHour ?? 12)));
  const closeHour = Math.max(1, Math.min(24, Math.round(input.closeHour ?? 24)));
  const hours = input.hours?.trim() || `${formatHour(openHour)} - ${formatHour(closeHour === 24 ? 0 : closeHour)}`;
  const phone = (input.phone ?? "").replace(/\D/g, "").slice(0, 10) || "7981104597";

  return serialize(async () => {
    const outlets = await loadOutlets();
    let n = outlets.length + 1;
    let id = `o${n}`;
    while (outlets.some((o) => o.id === id)) {
      n += 1;
      id = `o${n}`;
    }
    const outlet: Outlet = {
      id,
      name: `Grizzly Pizzeria - ${short}`,
      short,
      address,
      hours,
      openHour,
      closeHour,
      mapUrl: input.mapUrl?.trim() || `https://maps.google.com/?q=${encodeURIComponent(address)}`,
      phone,
      waitMinutes: slot,
      minutesPerOrder: slot,
      fallbackWaitMinutes: slot,
      isOpen: true,
      pauseOrders: false,
    };
    await exec("INSERT OR REPLACE INTO outlets (id, data) VALUES (?, ?)", [id, JSON.stringify(outlet)]);

    const menu = await loadMenu();
    for (const item of menu) {
      const nextItem = { ...item, availability: { ...item.availability, [id]: true } };
      await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [
        item.id,
        JSON.stringify(nextItem),
      ]);
      publishSync({ kind: "menu", item: slimMenuItem(nextItem) });
    }

    await stamp(auth?.staffName ?? "Owner", "outlet.create", `${id} ${short}`);
    publishSync({ kind: "outlet", outlet });
    return outlet;
  });
}

function formatHour(h: number) {
  const hour = ((h % 24) + 24) % 24;
  const suffix = hour >= 12 ? "PM" : "AM";
  const twelve = hour % 12 || 12;
  return `${twelve}:00 ${suffix}`;
}

export async function upsertMenuItem(auth: AuthSession | null, item: MenuItem) {
  requireOwner(auth);
  let image = item.image?.trim() ?? "";
  if (/^data:image\//i.test(image)) {
    const { persistDataImageUrl } = await import("./menu-image-store");
    image = await persistDataImageUrl(image, { prefix: `menu-${item.id.replace(/[^a-zA-Z0-9_-]/g, "")}` });
  }
  if (image && (image.length > 500 || /^data:/i.test(image))) {
    throw new Error("Use a normal photo file — embedded images are not allowed.");
  }
  const next: MenuItem = {
    ...item,
    image,
    veg: true,
    prepMinutes: Math.max(1, Math.round(item.prepMinutes || 8)),
  };
  await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [next.id, JSON.stringify(next)]);
  await stamp(auth?.staffName ?? "Owner", "menu.save", next.name);
  const slim = slimMenuItem(next);
  publishSync({ kind: "menu", item: slim });
  return slim;
}

/** Kitchen: toggle availability for their assigned outlet only. */
export async function setMenuAvailability(
  auth: AuthSession | null,
  itemId: string,
  outletId: string,
  available: boolean,
) {
  requireStaff(auth);
  guardOutlet(auth, outletId);
  const rs = await exec("SELECT data FROM menu_items WHERE id = ?", [itemId]);
  const item = parseJson<MenuItem>(rs.rows[0] ? s(rs.rows[0], "data") : null, null as unknown as MenuItem);
  if (!item) throw new Error("Item not found.");
  const next: MenuItem = {
    ...item,
    availability: { ...item.availability, [outletId]: available },
  };
  await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [next.id, JSON.stringify(next)]);
  await stamp(auth?.staffName ?? "Staff", "menu.availability", `${next.name} @ ${outletId}: ${available}`);
  const slim = slimMenuItem(next);
  publishSync({ kind: "menu", item: slim });
  return slim;
}

export async function deleteOrder(auth: AuthSession | null, id: string) {
  requireOwner(auth);
  const current = await getOrderById(id);
  if (!current) throw new Error("Order not found.");
  await exec("DELETE FROM orders WHERE id = ?", [id]);
  await stamp(auth?.staffName ?? "Owner", "order.delete", `#${current.number} ${current.customerName}`);
  publishSync({
    kind: "order.delete",
    id: current.id,
    outletId: current.outletId,
    phone: current.phone,
  });
  return { id: current.id };
}

export async function deleteMenuItem(auth: AuthSession | null, id: string) {
  requireOwner(auth);
  await exec("DELETE FROM menu_items WHERE id = ?", [id]);
  await stamp(auth?.staffName ?? "Owner", "menu.delete", id);
  publishSync({ kind: "menu.delete", id });
}

export async function updateLoyalty(auth: AuthSession | null, rule: LoyaltyRule) {
  requireOwner(auth);
  await exec("INSERT OR REPLACE INTO loyalty (id, data) VALUES ('shop', ?)", [JSON.stringify(rule)]);
  await stamp(auth?.staffName ?? "Owner", "loyalty.update", `${rule.pointsPerHundred} pts / Rs 100`);
  publishSync({ kind: "loyalty", loyalty: rule });
}

export async function saveCoupon(auth: AuthSession | null, coupon: Coupon) {
  requireOwner(auth);
  await exec("INSERT OR REPLACE INTO coupons (id, data) VALUES (?, ?)", [coupon.id, JSON.stringify(coupon)]);
  await stamp(auth?.staffName ?? "Owner", "coupon.save", coupon.code);
  publishSync({ kind: "coupon", coupon });
}

export async function deleteCoupon(auth: AuthSession | null, id: string) {
  requireOwner(auth);
  await exec("DELETE FROM coupons WHERE id = ?", [id]);
  await stamp(auth?.staffName ?? "Owner", "coupon.delete", id);
  publishSync({ kind: "coupon.delete", id });
}

export async function updateSettings(auth: AuthSession | null, settings: ShopSettings) {
  requireOwner(auth);
  await exec("INSERT OR REPLACE INTO settings (id, data) VALUES ('shop', ?)", [JSON.stringify(settings)]);
  await stamp(auth?.staffName ?? "Owner", "settings.update", `tax ${settings.taxPercent}%`);
  publishSync({ kind: "settings", settings });
}

export async function adjustPoints(auth: AuthSession | null, phone: string, delta: number, reason: string) {
  requireOwner(auth);
  if (!reason.trim()) throw new Error("Add a reason.");
  const rs = await exec("SELECT points, lifetime_points, history FROM customers WHERE phone = ?", [phone]);
  const row = rs.rows[0];
  if (!row) throw new Error("Customer not found.");
  const now = Date.now();
  const points = Math.max(0, n(row, "points") + delta);
  const lifetime = delta > 0 ? n(row, "lifetime_points") + delta : n(row, "lifetime_points");
  const history = [{ at: now, delta, label: reason.trim() }, ...parseJson(s(row, "history"), [] as Customer["history"])];
  await exec("UPDATE customers SET points = ?, lifetime_points = ?, history = ? WHERE phone = ?", [
    points,
    lifetime,
    JSON.stringify(history),
    phone,
  ]);
  await stamp(auth?.staffName ?? "Owner", "customer.points", `${phone} ${delta}: ${reason.trim()}`);
  enqueueContactSyncSafe(phone);
}

export async function saveMessage(input: {
  name: string;
  phone: string;
  message: string;
  outletId: string | null;
}) {
  if (!input.name.trim() || input.phone.trim().length < 10 || input.message.trim().length < 8) {
    throw new Error("Name, a 10-digit phone and a short message are required.");
  }
  const message: ContactMessage = {
    id: `msg_${uid()}`,
    name: input.name.trim(),
    phone: input.phone.trim(),
    message: input.message.trim(),
    outletId: input.outletId,
    at: Date.now(),
  };
  await exec("INSERT INTO messages (id, data) VALUES (?, ?)", [message.id, JSON.stringify(message)]);
  return message;
}

export async function loadProduct(slug: string) {
  await ensureSeed();
  if (!slug || slug.length > 80) throw new Error("That link doesn't look right.");
  const menu = await loadMenu();
  return findBySlug(menu, slug) ?? null;
}

export async function getAnalytics(
  auth: AuthSession | null,
  outletId: string | "all",
  period: Period,
  range?: { from?: number; to?: number },
) {
  requireOwner(auth);
  const [orders, menu, outlets] = await Promise.all([loadOrders(), loadMenu(), loadOutlets()]);
  if (outletId !== "all" && !outlets.some((o) => o.id === outletId)) throw new Error("Unknown outlet.");
  return buildAnalytics({ orders, menu, outlets, outletId, period, from: range?.from, to: range?.to });
}

export async function updateProfile(auth: AuthSession | null, input: { name: string; email: string }) {
  if (auth?.kind !== "customer" || !auth.phone) throw new Error("Sign in first.");
  const name = input.name.trim();
  if (!name || name.length > 60) throw new Error("Enter a name up to 60 characters.");
  const email = input.email.trim() ? normalizeEmail(input.email) : "";
  if (email) requireIdentity(emailIssue(email));
  if (email) {
    const taken = await exec("SELECT phone FROM customers WHERE lower(email) = ? AND phone <> ?", [email, auth.phone]);
    if (taken.rows.length) throw new Error("That email is already registered.");
  }
  await exec("UPDATE customers SET name = ?, email = ? WHERE phone = ?", [name, email || null, auth.phone]);
  enqueueContactSyncSafe(auth.phone);
  return { name, email };
}

export async function addWorker(
  auth: AuthSession | null,
  input: { outletId: string; name: string; phone?: string; role: KitchenWorker["role"] },
) {
  requireStaff(auth);
  guardOutlet(auth, input.outletId);
  const name = input.name.trim();
  if (!name) throw new Error("Worker name is required.");
  const worker: KitchenWorker = {
    id: `w_${uid()}`,
    outletId: input.outletId,
    name,
    phone: input.phone?.trim() || undefined,
    role: input.role,
    active: true,
  };
  await exec("INSERT INTO workers (id, outlet_id, name, phone, role, active) VALUES (?, ?, ?, ?, ?, 1)", [
    worker.id,
    worker.outletId,
    worker.name,
    worker.phone ?? null,
    worker.role,
  ]);
  await stamp(auth?.staffName ?? "Staff", "worker.add", worker.name);
  publishSync({ kind: "worker", worker });
  return worker;
}

export async function setWorkerActive(auth: AuthSession | null, id: string, active: boolean) {
  requireStaff(auth);
  const rs = await exec("SELECT id, outlet_id, name, phone, role, active FROM workers WHERE id = ?", [id]);
  if (!rs.rows[0]) throw new Error("Worker not found.");
  const row = rs.rows[0];
  guardOutlet(auth, s(row, "outlet_id"));
  await exec("UPDATE workers SET active = ? WHERE id = ?", [active ? 1 : 0, id]);
  const worker: KitchenWorker = {
    id: s(row, "id"),
    outletId: s(row, "outlet_id"),
    name: s(row, "name"),
    phone: maybeS(row, "phone") || undefined,
    role: s(row, "role") as KitchenWorker["role"],
    active,
  };
  publishSync({ kind: "worker", worker });
  return worker;
}

export async function clockWorker(auth: AuthSession | null, workerId: string, action: "in" | "out") {
  requireStaff(auth);
  const rs = await exec("SELECT id, outlet_id, name, active FROM workers WHERE id = ?", [workerId]);
  const row = rs.rows[0];
  if (!row) throw new Error("Worker not found.");
  guardOutlet(auth, s(row, "outlet_id"));
  if (n(row, "active") !== 1) throw new Error("This worker is archived.");
  const now = Date.now();
  if (action === "in") {
    const open = await exec(
      "SELECT id FROM attendance WHERE worker_id = ? AND clock_out IS NULL LIMIT 1",
      [workerId],
    );
    if (open.rows.length) throw new Error("Already clocked in.");
    const rec: AttendanceRecord = {
      id: `att_${uid()}`,
      workerId,
      outletId: s(row, "outlet_id"),
      workerName: s(row, "name"),
      clockIn: now,
    };
    await exec(
      "INSERT INTO attendance (id, worker_id, outlet_id, worker_name, clock_in, clock_out) VALUES (?, ?, ?, ?, ?, NULL)",
      [rec.id, rec.workerId, rec.outletId, rec.workerName, rec.clockIn],
    );
    await stamp(auth?.staffName ?? "Staff", "attendance.in", rec.workerName);
    publishSync({ kind: "attendance", record: rec });
    return rec;
  }
  const open = await exec(
    "SELECT id, clock_in FROM attendance WHERE worker_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1",
    [workerId],
  );
  const id = open.rows[0] ? s(open.rows[0], "id") : "";
  if (!id) throw new Error("Not clocked in.");
  await exec("UPDATE attendance SET clock_out = ? WHERE id = ?", [now, id]);
  await stamp(auth?.staffName ?? "Staff", "attendance.out", s(row, "name"));
  const record: AttendanceRecord = {
    id: String(id),
    workerId,
    outletId: s(row, "outlet_id"),
    workerName: s(row, "name"),
    clockIn: open.rows[0] ? n(open.rows[0], "clock_in") : now,
    clockOut: now,
  };
  publishSync({ kind: "attendance", record });
  return record;
}

export async function setItemPrep(auth: AuthSession | null, itemId: string, prepMinutes: number) {
  requireStaff(auth);
  // Prep timing is global per item; kitchen may adjust for their board.
  const minutes = Math.max(1, Math.min(120, Math.round(prepMinutes)));
  const rs = await exec("SELECT data FROM menu_items WHERE id = ?", [itemId]);
  const item = parseJson<MenuItem>(rs.rows[0] ? s(rs.rows[0], "data") : null, null as unknown as MenuItem);
  if (!item) throw new Error("Item not found.");
  item.prepMinutes = minutes;
  await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [item.id, JSON.stringify(item)]);
  await stamp(auth?.staffName ?? "Staff", "menu.prep", `${item.name} ${minutes}m`);
  const slim = slimMenuItem(item);
  publishSync({ kind: "menu", item: slim });
  return slim;
}

export function unitPriceFor(item: MenuItem, outletId: string, size?: CartLine["size"], toppings: string[] = []) {
  return unitPrice(item, outletId, size, toppings);
}

function requireStaff(auth: AuthSession | null): asserts auth is AuthSession & { kind: "staff" } {
  if (auth?.kind !== "staff") throw new Error("Staff sign-in required.");
}

function requireOwner(auth: AuthSession | null) {
  requireStaff(auth);
  if (auth.role !== "owner") throw new Error("Owner access only.");
}

function guardOutlet(auth: AuthSession | null, outletId: string) {
  if (auth?.kind !== "staff") throw new Error("Staff sign-in required.");
  if (auth.role === "kitchen" && auth.outletId && auth.outletId !== outletId) {
    throw new Error("Wrong outlet.");
  }
}

export type { LineStatus };
