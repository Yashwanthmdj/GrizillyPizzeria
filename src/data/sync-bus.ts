/**
 * In-memory change log + SSE fan-out.
 * Holds no DB connections or transactions — mutations publish after commits.
 */
import type {
  AttendanceRecord,
  Coupon,
  KitchenWorker,
  LoyaltyRule,
  MenuItem,
  Order,
  Outlet,
  ShopSettings,
} from "@/services/types";

export type SyncEvent =
  | { v: number; at: number; kind: "order"; order: Order }
  | { v: number; at: number; kind: "order.delete"; id: string; outletId: string; phone: string }
  | { v: number; at: number; kind: "menu"; item: MenuItem }
  | { v: number; at: number; kind: "menu.delete"; id: string }
  | { v: number; at: number; kind: "outlet"; outlet: Outlet }
  | { v: number; at: number; kind: "settings"; settings: ShopSettings }
  | { v: number; at: number; kind: "loyalty"; loyalty: LoyaltyRule }
  | { v: number; at: number; kind: "coupon"; coupon: Coupon }
  | { v: number; at: number; kind: "coupon.delete"; id: string }
  | { v: number; at: number; kind: "worker"; worker: KitchenWorker }
  | { v: number; at: number; kind: "attendance"; record: AttendanceRecord };

export type SyncAudience = {
  role?: "owner" | "kitchen" | "customer" | "anon";
  outletId?: string | undefined;
  phone?: string | undefined;
};

type Listener = (event: SyncEvent) => void;

const MAX_EVENTS = 1000;
/** Soft cap for SSE/poll subscribers (~300 customers + kitchen/owner + margin). */
export const MAX_SYNC_LISTENERS = 400;
const buffer: SyncEvent[] = [];
let version = 0;
const listeners = new Set<Listener>();

export function getSyncVersion() {
  return version;
}

export function syncListenerCount() {
  return listeners.size;
}

export function resetSyncBusForTests() {
  buffer.length = 0;
  version = 0;
  listeners.clear();
}

/** Distributive omit — plain Omit collapses union members to shared keys only. */
type SyncPublish = SyncEvent extends infer E
  ? E extends SyncEvent
    ? Omit<E, "v" | "at"> & { at?: number }
    : never
  : never;

export function publishSync(event: SyncPublish): SyncEvent {
  version += 1;
  const full = { ...event, v: version, at: event.at ?? Date.now() } as SyncEvent;
  buffer.push(full);
  if (buffer.length > MAX_EVENTS) buffer.splice(0, buffer.length - MAX_EVENTS);
  for (const listener of listeners) {
    try {
      listener(full);
    } catch (error) {
      console.error("sync listener failed", error);
    }
  }
  return full;
}

export function changesSince(since: number): {
  version: number;
  events: SyncEvent[];
  gap: boolean;
} {
  if (since < 0) since = 0;
  // A restart resets the in-memory cursor. Clients still holding the old
  // cursor must resync or every later kitchen update is ignored.
  if (since > version) {
    return { version, events: [], gap: true };
  }
  if (buffer.length === 0) {
    return { version, events: [], gap: since > 0 && since < version };
  }
  const oldest = buffer[0]!.v;
  if (since < oldest - 1 && since < version) {
    // Client missed events that fell out of the ring buffer.
    return { version, events: [], gap: true };
  }
  const events = buffer.filter((e) => e.v > since);
  return { version, events, gap: false };
}

export function subscribeSync(listener: Listener) {
  if (listeners.size >= MAX_SYNC_LISTENERS) {
    throw new Error("Sync fan-out is at capacity. Retry shortly.");
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Drop events the audience must not see. Pure — no DB. */
export function filterSyncEvents(events: SyncEvent[], audience: SyncAudience): SyncEvent[] {
  const role = audience.role ?? "anon";
  return events.filter((event) => {
    switch (event.kind) {
      case "order":
        if (role === "owner") return true;
        if (role === "kitchen") return !audience.outletId || event.order.outletId === audience.outletId;
        if (role === "customer") return !!audience.phone && event.order.phone === audience.phone;
        return false;
      case "order.delete":
        if (role === "owner") return true;
        if (role === "kitchen") return !audience.outletId || event.outletId === audience.outletId;
        if (role === "customer") return !!audience.phone && event.phone === audience.phone;
        return false;
      case "worker":
        if (role === "owner") return true;
        if (role === "kitchen") return !audience.outletId || event.worker.outletId === audience.outletId;
        return false;
      case "attendance":
        if (role === "owner") return true;
        if (role === "kitchen") return !audience.outletId || event.record.outletId === audience.outletId;
        return false;
      case "menu":
      case "menu.delete":
      case "outlet":
      case "settings":
      case "loyalty":
      case "coupon":
      case "coupon.delete":
        return true;
      default:
        return false;
    }
  });
}

export function syncAudienceFromIdent(ident: {
  staff?: { role?: string; outletId?: string } | null;
  customer?: { phone?: string } | null;
}): SyncAudience {
  if (ident.staff?.role === "owner") return { role: "owner" };
  if (ident.staff?.role === "kitchen") {
    return { role: "kitchen", outletId: ident.staff.outletId };
  }
  if (ident.customer?.phone) return { role: "customer", phone: ident.customer.phone };
  return { role: "anon" };
}
