import { describe, expect, it } from "vitest";
import {
  confirmedOrder,
  optimisticLineReady,
  optimisticMenuAvailability,
  optimisticOrderStatus,
  preferOrder,
} from "./optimistic";
import type { MenuItem, Order } from "./types";

function order(partial: Partial<Order> = {}): Order {
  return {
    id: "o1",
    number: 10,
    outletId: "out1",
    customerName: "Bo",
    phone: "9000000002",
    lines: [
      {
        key: "k1",
        lineId: "ln1",
        itemId: "m1",
        name: "Margherita",
        image: "",
        veg: true,
        toppings: [],
        unitPrice: 199,
        qty: 1,
        prepMinutes: 10,
        lineStatus: "queued",
      },
    ],
    subtotal: 199,
    tax: 10,
    discount: 0,
    total: 209,
    pointsUsed: 0,
    pointsEarned: 0,
    payment: "counter",
    paid: true,
    status: "Placed",
    createdAt: 1_700_000_000_000,
    promisedAt: 1_700_000_600_000,
    history: [{ status: "Placed", at: 1_700_000_000_000 }],
    ...partial,
  };
}

describe("optimistic kitchen mutations", () => {
  it("marks accept as pending until confirmed", () => {
    const next = optimisticOrderStatus(order(), "Accepted");
    expect(next.status).toBe("Accepted");
    expect(next.pendingSync).toBe(true);
    expect(confirmedOrder(next).pendingSync).toBeUndefined();
  });

  it("keeps a paid order over an unpaid copy with the same history", () => {
    const unpaid = order({ paid: false, payment: "online" });
    const paid = order({ paid: true, payment: "online" });
    expect(preferOrder(unpaid, paid).paid).toBe(true);
    expect(preferOrder(paid, unpaid).paid).toBe(true);
  });

  it("rolls preference to server-confirmed over pending", () => {
    const pending = optimisticOrderStatus(order(), "Accepted");
    const server = { ...pending, pendingSync: undefined, history: [...pending.history, { status: "Accepted" as const, at: Date.now() }] };
    expect(preferOrder(pending, server).pendingSync).toBeUndefined();
    expect(preferOrder(pending, server).status).toBe("Accepted");
  });

  it("rejects illegal transitions before hitting the network", () => {
    expect(() => optimisticOrderStatus(order({ status: "Ready" }), "Accepted")).toThrow(/Can't move/);
  });

  it("marks a line ready and may promote order status", () => {
    const accepted = order({ status: "Accepted" });
    const next = optimisticLineReady(accepted, "ln1");
    expect(next.lines[0]?.lineStatus).toBe("ready");
    expect(next.status).toBe("Ready");
    expect(next.pendingSync).toBe(true);
  });

  it("toggles menu availability locally", () => {
    const item = {
      id: "m1",
      name: "Fold",
      availability: { out1: true },
    } as unknown as MenuItem;
    const next = optimisticMenuAvailability(item, "out1", false);
    expect(next.availability["out1"]).toBe(false);
    expect(item.availability["out1"]).toBe(true);
  });
});
