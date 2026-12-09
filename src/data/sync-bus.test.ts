import { describe, expect, it, beforeEach } from "vitest";
import {
  changesSince,
  filterSyncEvents,
  getSyncVersion,
  publishSync,
  resetSyncBusForTests,
  subscribeSync,
} from "./sync-bus";
import type { Order } from "@/services/types";

function sampleOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "ord_1",
    number: 101,
    outletId: "o1",
    customerName: "Ada",
    phone: "9000000001",
    lines: [],
    subtotal: 100,
    tax: 5,
    discount: 0,
    total: 105,
    pointsUsed: 0,
    pointsEarned: 0,
    payment: "counter",
    paid: true,
    status: "Placed",
    createdAt: Date.now(),
    promisedAt: Date.now() + 600_000,
    history: [{ status: "Placed", at: Date.now() }],
    ...overrides,
  };
}

describe("sync-bus", () => {
  beforeEach(() => {
    resetSyncBusForTests();
  });

  it("increments version and retains events", () => {
    const a = publishSync({ kind: "order", order: sampleOrder() });
    const b = publishSync({ kind: "menu.delete", id: "m1" });
    expect(a.v).toBe(1);
    expect(b.v).toBe(2);
    expect(getSyncVersion()).toBe(2);
    const batch = changesSince(0);
    expect(batch.gap).toBe(false);
    expect(batch.events.map((e) => e.v)).toEqual([1, 2]);
  });

  it("returns only events after since and detects ring-buffer gaps", () => {
    for (let i = 0; i < 5; i++) publishSync({ kind: "menu.delete", id: `m${i}` });
    expect(changesSince(3).events.map((e) => e.v)).toEqual([4, 5]);
    resetSyncBusForTests();
    for (let i = 0; i < 1001; i++) publishSync({ kind: "menu.delete", id: `x${i}` });
    // oldest retained is 2; asking from 0 means the first event fell out of the ring.
    expect(changesSince(0).gap).toBe(true);
    expect(changesSince(1000).events.map((e) => e.v)).toEqual([1001]);
    expect(changesSince(1000).gap).toBe(false);
  });

  it("treats a cursor ahead of this process as a gap so clients resync", () => {
    publishSync({ kind: "menu.delete", id: "m1" });
    const ahead = changesSince(50);
    expect(ahead.gap).toBe(true);
    expect(ahead.events).toEqual([]);
    expect(ahead.version).toBe(1);
  });

  it("notifies subscribers without holding state beyond the ring", () => {
    const seen: number[] = [];
    const stop = subscribeSync((e) => seen.push(e.v));
    publishSync({ kind: "outlet", outlet: { id: "o1" } as never });
    stop();
    publishSync({ kind: "outlet", outlet: { id: "o2" } as never });
    expect(seen).toEqual([1]);
  });

  it("filters orders by kitchen outlet and customer phone", () => {
    publishSync({ kind: "order", order: sampleOrder({ outletId: "o1", phone: "111" }) });
    publishSync({ kind: "order", order: sampleOrder({ id: "ord_2", outletId: "o2", phone: "222" }) });
    publishSync({ kind: "menu.delete", id: "m1" });
    const all = changesSince(0).events;
    const kitchen = filterSyncEvents(all, { role: "kitchen", outletId: "o1" });
    expect(kitchen.filter((e) => e.kind === "order")).toHaveLength(1);
    expect(kitchen.some((e) => e.kind === "menu.delete")).toBe(true);
    const customer = filterSyncEvents(all, { role: "customer", phone: "222" });
    expect(customer.filter((e) => e.kind === "order")).toHaveLength(1);
    const owner = filterSyncEvents(all, { role: "owner" });
    expect(owner.filter((e) => e.kind === "order")).toHaveLength(2);
  });
});
