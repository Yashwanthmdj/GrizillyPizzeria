import { canTransition } from "./orders";
import type { MenuItem, Order, OrderStatus } from "./types";

/** Mirror kitchen status transitions locally before the server responds. */
export function optimisticOrderStatus(current: Order, status: OrderStatus, reason?: string): Order {
  if (status !== "Collected" && !canTransition(current.status, status)) {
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
      l.lineStatus !== "collected" ? { ...l, lineStatus: "ready" as const, readyAt: l.readyAt ?? now } : l,
    );
  }
  if (status === "Collected") {
    lines = lines.map((l) =>
      l.lineStatus === "ready" ? { ...l, lineStatus: "collected" as const, collectedAt: now } : l,
    );
  }
  return {
    ...current,
    status: status === "Collected" && lines.every((l) => l.lineStatus === "collected") ? "Collected" : status,
    lines,
    rejectReason: reason ?? current.rejectReason,
    history: [...current.history, { status, at: now }],
    pendingSync: true,
  };
}

export function optimisticLineReady(current: Order, lineId: string): Order {
  if (current.status === "Placed") {
    throw new Error("Accept the order before marking items ready.");
  }
  if (current.status === "Collected" || current.status === "Rejected") {
    throw new Error(`Can't update lines on a ${current.status.toLowerCase()} order.`);
  }
  const now = Date.now();
  const lines = current.lines.map((l) =>
    l.lineId === lineId && l.lineStatus !== "collected"
      ? { ...l, lineStatus: "ready" as const, readyAt: now }
      : l,
  );
  // Mirror server: line prep does not auto-advance kitchen stages.
  return { ...current, lines, pendingSync: true };
}

export function optimisticMenuAvailability(
  item: MenuItem,
  outletId: string,
  available: boolean,
): MenuItem {
  return {
    ...item,
    availability: { ...item.availability, [outletId]: available },
  };
}

/** Prefer the newer order; server-confirmed always beats pending optimistic. */
export function preferOrder(a: Order, b: Order): Order {
  if (a.pendingSync && !b.pendingSync) return stripPending(b);
  if (b.pendingSync && !a.pendingSync) return stripPending(a);
  // Collected / qrUsed must never lose to a stale Ready+QR snapshot (reconnect / multi-tab).
  const terminal = (o: Order) => o.status === "Collected" || o.qrUsed === true;
  if (terminal(a) !== terminal(b)) return stripPending(terminal(a) ? a : b);
  const aAt = a.history[a.history.length - 1]?.at ?? a.createdAt;
  const bAt = b.history[b.history.length - 1]?.at ?? b.createdAt;
  if (bAt !== aAt) return bAt > aAt ? stripPending(b) : stripPending(a);
  // Payment confirmation does not append history, so a paid copy must beat
  // an unpaid copy of the same status or a stale snapshot hides a paid order.
  if (a.paid !== b.paid) return stripPending(a.paid ? a : b);
  const rank = (s: OrderStatus) =>
    ["Placed", "Accepted", "Preparing", "Ready", "Collected", "Rejected"].indexOf(s);
  return rank(b.status) >= rank(a.status) ? stripPending(b) : stripPending(a);
}

function stripPending(order: Order): Order {
  if (!order.pendingSync) return order;
  const { pendingSync: _p, ...rest } = order;
  return rest;
}

export function confirmedOrder(order: Order): Order {
  return stripPending(order);
}
