import { useSyncExternalStore } from "react";
import { emptyCatalog } from "./seed";
import type { CartLine, DB, Order, Session, Staff } from "./types";
import { getAuthFn, getShopFn } from "@/services/rpc";

function normalizeLine(l: CartLine): CartLine {
  return {
    ...l,
    lineId: l.lineId || l.key,
    prepMinutes: l.prepMinutes || 12,
    lineStatus: l.lineStatus || "queued",
  };
}

const SESSION_KEY = "grizzly-session-v3";
/** Shop + kitchen poll — keep responsive on kitchen without hammering slow networks. */
const POLL_MS = 5000;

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
const listeners = new Set<() => void>();
let poll: ReturnType<typeof setInterval> | null = null;
let started = false;
let refreshing: Promise<void> | null = null;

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

function emit() {
  listeners.forEach((l) => l());
}

export function getDB(): DB {
  return db;
}

export function getSession(): Session {
  return session;
}

export function setSession(fn: (s: Session) => Session) {
  session = fn(session);
  persistLocal();
  emit();
}

/** Merge a just-placed order into the local snapshot so My Orders updates immediately. */
export function upsertLocalOrder(order: Order) {
  db = {
    ...db,
    orders: [order, ...db.orders.filter((o) => o.id !== order.id)],
  };
  emit();
}

export async function refreshShop() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const [snap, auth] = await Promise.all([getShopFn(), getAuthFn()]);
      const previous = session;
      db = {
        ...snap,
        workers: snap.workers ?? [],
        attendance: snap.attendance ?? [],
        // Keep freshly placed orders that the poll has not returned yet (slow network).
        orders: mergeOrders(snap.orders, previous.myOrders, db.orders),
      };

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
      emit();
    } catch (error) {
      // Slow / flaky network: keep cart, auth, and last good snapshot.
      console.error(error);
      storeReady = true;
      emit();
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function mergeOrders(server: Order[], myOrderIds: string[], local: Order[]) {
  const byId = new Map<string, Order>();
  for (const o of server) byId.set(o.id, o);
  for (const o of local) {
    if (myOrderIds.includes(o.id) && !byId.has(o.id)) byId.set(o.id, o);
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || b.number - a.number);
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
  void refreshShop();
  poll = setInterval(() => void refreshShop(), POLL_MS);
}

export function teardownStore() {
  if (poll) clearInterval(poll);
  poll = null;
  started = false;
}

function subscribe(l: () => void) {
  listeners.add(l);
  bootStore();
  return () => {
    listeners.delete(l);
  };
}

export function useDB(): DB {
  return useSyncExternalStore(subscribe, getDB, emptyCatalog);
}

export function useSession(): Session {
  return useSyncExternalStore(subscribe, getSession, () => emptySession);
}

export function useStoreReady() {
  return useSyncExternalStore(
    subscribe,
    () => storeReady,
    () => false,
  );
}
