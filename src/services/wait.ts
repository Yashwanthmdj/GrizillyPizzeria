import { countsTowardKitchen } from "./payment-status";
import type { AttendanceRecord, KitchenWorker, Order, Outlet } from "./types";

const COOKING: Order["status"][] = ["Placed", "Accepted", "Preparing"];
const BOARD: Order["status"][] = ["Placed", "Accepted", "Preparing", "Ready"];

export function clockedInCount(
  workers: KitchenWorker[],
  attendance: AttendanceRecord[],
  outletId: string,
  now = Date.now(),
  roles?: KitchenWorker["role"][],
) {
  const live = new Set(
    attendance
      .filter((a) => a.outletId === outletId && a.clockIn <= now && !a.clockOut)
      .map((a) => a.workerId),
  );
  return workers.filter(
    (w) =>
      w.outletId === outletId &&
      w.active &&
      live.has(w.id) &&
      (!roles || roles.includes(w.role)),
  ).length;
}

export function minutesPerOrder(
  outlet: Pick<Outlet, "waitMinutes" | "minutesPerOrder" | "fallbackWaitMinutes"> | undefined,
) {
  const n = outlet?.minutesPerOrder ?? outlet?.fallbackWaitMinutes ?? outlet?.waitMinutes ?? 10;
  return Math.max(1, Math.round(n));
}

function byOldest(a: Order, b: Order) {
  return a.createdAt - b.createdAt || a.number - b.number;
}

function byNewest(a: Order, b: Order) {
  return b.createdAt - a.createdAt || b.number - a.number;
}

/**
 * Kitchen board:
 * - New tickets (Placed) stay on top until accepted (newest first among them).
 * - Once accepted, they join the cook queue by arrival order (oldest first).
 */
export function liveQueue(orders: Order[], outletId: string) {
  const live = orders.filter(
    (o) => o.outletId === outletId && BOARD.includes(o.status) && countsTowardKitchen(o),
  );
  const fresh = live.filter((o) => o.status === "Placed").sort(byNewest);
  const queued = live.filter((o) => o.status !== "Placed").sort(byOldest);
  return [...fresh, ...queued];
}

/** Tickets still occupying a cook slot (not handed over, not sitting ready). */
export function cookQueue(orders: Order[], outletId: string) {
  return orders
    .filter((o) => o.outletId === outletId && COOKING.includes(o.status) && countsTowardKitchen(o))
    .sort(byOldest);
}

/** 5 tickets already cooking → the next (6th) is 6 × minutesPerOrder. */
export function waitForNewOrder(orders: Order[], outletId: string, perOrder: number) {
  return (cookQueue(orders, outletId).length + 1) * Math.max(1, perOrder);
}

export function waitForOrder(orders: Order[], outletId: string, orderId: string, perOrder: number) {
  const i = cookQueue(orders, outletId).findIndex((o) => o.id === orderId);
  if (i < 0) return 0;
  return (i + 1) * Math.max(1, perOrder);
}

/** Same queue slot keeps the original promise so a refresh does not restart the clock. */
export function trackingDeadline(
  order: Pick<Order, "waitMinutes" | "promisedAt">,
  slotMinutes: number,
  now: number,
) {
  const slot = Number.isFinite(slotMinutes) ? Math.max(0, Math.round(slotMinutes)) : 0;
  const sameSlot = order.waitMinutes == null || order.waitMinutes === slot;
  if (sameSlot && Number.isFinite(order.promisedAt)) return order.promisedAt;
  const base = Number.isFinite(now) ? now : 0;
  return base + slot * 60_000;
}

export function minutesUntil(deadline: number, now: number) {
  if (!Number.isFinite(deadline) || !Number.isFinite(now)) return 0;
  const mins = Math.ceil((deadline - now) / 60_000);
  if (!Number.isFinite(mins)) return 0;
  return Math.max(0, mins);
}
