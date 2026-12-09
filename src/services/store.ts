import { useSyncExternalStore } from "react";
import { emptyCatalog } from "./seed";
import type { CartLine, DB, MenuItem, Order, Outlet, Session, Staff } from "./types";
import { preferOrder } from "./optimistic";
import { getAuthFn, getShopFn, getSyncFn } from "@/services/rpc";
import type { SyncEvent } from "@/data/sync-bus";
import { sseReconnectDelayMs } from "./sse-reconnect";

function normalizeLine(l: CartLine): CartLine {
  const image =
    typeof l.image === "string" && l.image.length <= 500 && !/^data:image\//i.test(l.image)
      ? l.image
      : "";
  return {
    ...l,
    image,
    lineId: l.lineId || l.key,
    prepMinutes: l.prepMinutes || 12,
    lineStatus: l.lineStatus || "queued",
  };
}

const SESSION_KEY = "grizzly-session-v3";
/** HTTP polling fallback when SSE is down. */
const POLL_MS_MIN = 2000;
const POLL_MS_MAX = 8000;

const emptySession: Session = {
  outletId: null,
  cart: [],
  phone: null,
  customerName: null,
  staff: null,
  myOrders: [],
  redeemStepId: null,
  couponCode: null,
};

let db: DB = emptyCatalog();
let session: Session = { ...emptySession };
let storeReady = false;
let syncVersion = 0;
let started = false;

const dbListeners = new Set<() => void>();
const orderListeners = new Set<() => void>();
const menuListeners = new Set<() => void>();
const outletListeners = new Set<() => void>();
const sessionListeners = new Set<() => void>();

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollDelay = POLL_MS_MIN;
let syncing: Promise<void> | null = null;
let bootstraping: Promise<void> | null = null;
let refreshSeq = 0;
let syncSeq = 0;
let sse: EventSource | null = null;
let sseMode = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;

function readLocal(): Partial<Session> {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Partial<Session>) : {};
  } catch {
    return {};
  }
}

function persistLocal() {
  if (typeof window === "undefined") return;
  const slim: Partial<Session> = {
    outletId: session.outletId,
    cart: session.cart,
    myOrders: session.myOrders,
    redeemStepId: session.redeemStepId,
    couponCode: session.couponCode,
    kitchenOutlet: session.kitchenOutlet,
    phone: session.phone,
    customerName: session.customerName,
    signedOut: session.signedOut,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(slim));
}

function emit(set: Set<() => void>) {
  set.forEach((l) => l());
}

function emitDb() {
  emit(dbListeners);
}
function emitOrders() {
  emit(orderListeners);
  emitDb();
}
function emitMenu() {
  emit(menuListeners);
  emitDb();
}
function emitOutlets() {
  emit(outletListeners);
  emitDb();
}
function emitSession() {
  emit(sessionListeners);
}
function emitAll() {
  emitDb();
  emit(orderListeners);
  emit(menuListeners);
  emit(outletListeners);
  emitSession();
}

export function getDB(): DB {
  return db;
}

export function getSession(): Session {
  return session;
}

export function getSyncToken(): number {
  return syncVersion;
}

export function setSession(fn: (s: Session) => Session) {
  session = fn(session);
  persistLocal();
  emitSession();
}

export function advanceSyncVersion(v: number) {
  if (v > syncVersion) syncVersion = v;
}

const removedOrderIds = new Set<string>();

export function restoreRemovedOrder(id: string) {
  removedOrderIds.delete(id);
}

export function removeLocalOrder(id: string) {
  removedOrderIds.add(id);
  db = { ...db, orders: db.orders.filter((o) => o.id !== id) };
  if (session.myOrders.includes(id)) {
    session = { ...session, myOrders: session.myOrders.filter((orderId) => orderId !== id) };
    persistLocal();
    emitSession();
  }
  emitOrders();
}

/** Merge a just-placed / mutated order into the local snapshot. */
export function upsertLocalOrder(order: Order) {
  if (removedOrderIds.has(order.id)) return;
  const existing = db.orders.find((o) => o.id === order.id);
  const next = existing ? preferOrder(existing, order) : order;
  db = {
    ...db,
    orders: [next, ...db.orders.filter((o) => o.id !== order.id)],
  };
  emitOrders();
}

export function upsertLocalMenuItem(item: MenuItem) {
  db = {
    ...db,
    menu: [item, ...db.menu.filter((m) => m.id !== item.id)],
  };
  emitMenu();
}

export function upsertLocalOutlet(outlet: Outlet) {
  const exists = db.outlets.some((o) => o.id === outlet.id);
  db = {
    ...db,
    outlets: exists
      ? db.outlets.map((o) => (o.id === outlet.id ? { ...o, ...outlet } : o))
      : [...db.outlets, outlet],
  };
  emitOutlets();
}

export function upsertLocalWorker(worker: import("./types").KitchenWorker) {
  db = {
    ...db,
    workers: [worker, ...db.workers.filter((w) => w.id !== worker.id)],
  };
  emitDb();
}

export function upsertLocalAttendance(record: import("./types").AttendanceRecord) {
  db = {
    ...db,
    attendance: [record, ...db.attendance.filter((a) => a.id !== record.id)],
  };
  emitDb();
}

function applySyncEvent(event: SyncEvent) {
  if (event.v <= syncVersion) return;
  switch (event.kind) {
    case "order":
      if (!removedOrderIds.has(event.order.id)) upsertLocalOrder(event.order);
      break;
    case "order.delete":
      removeLocalOrder(event.id);
      break;
    case "menu":
      upsertLocalMenuItem(event.item);
      break;
    case "menu.delete":
      db = { ...db, menu: db.menu.filter((m) => m.id !== event.id) };
      emitMenu();
      break;
    case "outlet":
      upsertLocalOutlet(event.outlet);
      break;
    case "settings":
      db = { ...db, settings: event.settings };
      emitDb();
      break;
    case "loyalty":
      db = { ...db, loyalty: event.loyalty };
      emitDb();
      break;
    case "coupon":
      db = {
        ...db,
        coupons: [event.coupon, ...db.coupons.filter((c) => c.id !== event.coupon.id)],
      };
      emitDb();
      break;
    case "coupon.delete":
      db = { ...db, coupons: db.coupons.filter((c) => c.id !== event.id) };
      emitDb();
      break;
    case "worker":
      db = {
        ...db,
        workers: [event.worker, ...db.workers.filter((w) => w.id !== event.worker.id)],
      };
      emitDb();
      break;
    case "attendance":
      db = {
        ...db,
        attendance: [event.record, ...db.attendance.filter((a) => a.id !== event.record.id)],
      };
      emitDb();
      break;
  }
  syncVersion = event.v;
}

function mergeOrders(server: Order[], myOrderIds: string[], local: Order[]) {
  const localById = new Map(local.map((o) => [o.id, o]));
  const byId = new Map<string, Order>();
  for (const o of server) {
    if (removedOrderIds.has(o.id)) continue;
    const existing = localById.get(o.id);
    byId.set(o.id, existing ? preferOrder(existing, o) : o);
  }
  for (const o of local) {
    if (removedOrderIds.has(o.id) || byId.has(o.id)) continue;
    if (o.pendingSync || myOrderIds.includes(o.id)) byId.set(o.id, o);
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || b.number - a.number);
}

/** Full catalog bootstrap / recovery after a sync gap. Never overlaps itself. */
export async function refreshShop() {
  if (bootstraping) return bootstraping;
  const seq = ++refreshSeq;
  bootstraping = (async () => {
    try {
      const [snap, auth] = await Promise.all([getShopFn(), getAuthFn()]);
      if (seq !== refreshSeq) return; // stale full response
      const previous = session;
      const pending = db.orders.filter((o) => o.pendingSync);
      db = {
        ...snap,
        workers: snap.workers ?? [],
        attendance: snap.attendance ?? [],
        orders: mergeOrders(snap.orders, previous.myOrders, [...pending, ...db.orders]),
      };
      if (typeof snap.syncVersion === "number") {
        // After a restart the server cursor is lower. Keeping the old one
        // makes every new kitchen event look stale.
        if (snap.syncVersion < syncVersion) syncVersion = snap.syncVersion;
        else syncVersion = Math.max(syncVersion, snap.syncVersion);
      }

      const serverPhone = auth.phone;
      const serverName = auth.customerName;
      const signedOut = !!previous.signedOut && !serverPhone;
      session = {
        ...previous,
        phone: serverPhone ?? (signedOut ? null : previous.phone),
        customerName: serverName ?? (signedOut ? null : previous.customerName),
        staff: (auth.staff as Staff | null) ?? null,
        signedOut: serverPhone ? false : signedOut,
      };
      storeReady = true;
      persistLocal();
      emitAll();
    } catch (error) {
      // Slow / flaky network: keep cart, auth, and last good snapshot.
      console.error(error);
      storeReady = true;
      emitAll();
    } finally {
      bootstraping = null;
    }
  })();
  return bootstraping;
}

/** Lightweight incremental pull. Skips if a pull is already in flight. */
export async function pullSync() {
  if (syncing || bootstraping) return syncing ?? bootstraping;
  const seq = ++syncSeq;
  const since = syncVersion;
  syncing = (async () => {
    try {
      const batch = await getSyncFn({ data: { since } });
      if (seq !== syncSeq) return; // superseded
      if (batch.resync) {
        if (typeof batch.version === "number" && batch.version < syncVersion) syncVersion = batch.version;
        await refreshShop();
        return;
      }
      if (batch.version < syncVersion) return; // stale packet
      for (const event of batch.events) applySyncEvent(event);
      if (batch.version > syncVersion) syncVersion = batch.version;
      pollDelay = POLL_MS_MIN;
    } catch (error) {
      console.error(error);
      pollDelay = Math.min(POLL_MS_MAX, Math.round(pollDelay * 1.5));
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

function clearPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll() {
  clearPoll();
  if (sseMode) return;
  pollTimer = setTimeout(() => {
    void pullSync().finally(() => {
      if (!sseMode) schedulePoll();
    });
  }, pollDelay);
}

function closeSse() {
  if (sse) {
    sse.close();
    sse = null;
  }
  sseMode = false;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = sseReconnectDelayMs(reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    openSse();
  }, delay);
}

function openSse() {
  if (typeof window === "undefined" || typeof EventSource === "undefined") {
    schedulePoll();
    return;
  }
  closeSse();
  try {
    const es = new EventSource(`/api/sync/stream?since=${syncVersion}`);
    sse = es;

    const markLive = () => {
      sseMode = true;
      reconnectAttempt = 0;
      clearPoll();
    };

    es.addEventListener("ready", markLive);

    es.addEventListener("change", (msg) => {
      markLive();
      try {
        const event = JSON.parse((msg as MessageEvent).data) as SyncEvent;
        applySyncEvent(event);
      } catch (error) {
        console.error(error);
      }
    });

    es.addEventListener("resync", (msg) => {
      markLive();
      try {
        const payload = JSON.parse((msg as MessageEvent).data) as { version?: number };
        if (typeof payload.version === "number") syncVersion = payload.version;
        else syncVersion = 0;
      } catch {
        syncVersion = 0;
      }
      void refreshShop();
    });

    es.onerror = () => {
      closeSse();
      schedulePoll();
      scheduleReconnect();
    };
  } catch {
    schedulePoll();
  }
}

export function bootStore() {
  if (typeof window === "undefined" || started) return;
  started = true;
  const saved = readLocal();
  session = {
    ...emptySession,
    ...saved,
    staff: null,
    cart: (saved.cart ?? []).map(normalizeLine),
  };
  void refreshShop().then(() => {
    openSse();
    if (!sseMode) schedulePoll();
  });
}

export function teardownStore() {
  clearPoll();
  closeSse();
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  started = false;
}

function subscribeDb(l: () => void) {
  dbListeners.add(l);
  bootStore();
  return () => {
    dbListeners.delete(l);
  };
}

function subscribeOrders(l: () => void) {
  orderListeners.add(l);
  bootStore();
  return () => {
    orderListeners.delete(l);
  };
}

function subscribeMenu(l: () => void) {
  menuListeners.add(l);
  bootStore();
  return () => {
    menuListeners.delete(l);
  };
}

function subscribeOutlets(l: () => void) {
  outletListeners.add(l);
  bootStore();
  return () => {
    outletListeners.delete(l);
  };
}

function subscribeSession(l: () => void) {
  sessionListeners.add(l);
  bootStore();
  return () => {
    sessionListeners.delete(l);
  };
}

export function useDB(): DB {
  return useSyncExternalStore(subscribeDb, getDB, emptyCatalog);
}

export function useOrders(): Order[] {
  return useSyncExternalStore(
    subscribeOrders,
    () => db.orders,
    () => emptyCatalog().orders,
  );
}

export function useMenu(): MenuItem[] {
  return useSyncExternalStore(
    subscribeMenu,
    () => db.menu,
    () => emptyCatalog().menu,
  );
}

export function useOutlets(): Outlet[] {
  return useSyncExternalStore(
    subscribeOutlets,
    () => db.outlets,
    () => emptyCatalog().outlets,
  );
}

export function useSession(): Session {
  return useSyncExternalStore(subscribeSession, getSession, () => emptySession);
}

export function useStoreReady() {
  return useSyncExternalStore(
    subscribeDb,
    () => storeReady,
    () => false,
  );
}
