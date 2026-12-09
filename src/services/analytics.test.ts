import { describe, expect, it } from "vitest";
import { buildAnalytics } from "./analytics";
import type { MenuItem, Order, Outlet } from "./types";

const menu: MenuItem[] = [
  {
    id: "m1",
    name: "Margherita",
    description: "Tomato",
    category: "Pizzas",
    veg: true,
    price: 200,
    image: "",
    availability: { o1: true },
    priceOverride: {},
    prepMinutes: 16,
  },
];
const outlets: Outlet[] = [
  {
    id: "o1",
    name: "Outlet 1",
    short: "Outlet 1",
    address: "Madhapur",
    hours: "11-23",
    openHour: 11,
    closeHour: 23,
    mapUrl: "https://maps.google.com",
    phone: "9000000001",
    waitMinutes: 20,
    isOpen: true,
    pauseOrders: false,
  },
];

function order(
  partial: Partial<Order> & Pick<Order, "id" | "total" | "status" | "createdAt">,
): Order {
  return {
    number: 1,
    outletId: "o1",
    customerName: "A",
    phone: "9999999999",
    lines: [
      {
        key: "k",
        lineId: "ln_k",
        itemId: "m1",
        name: "Margherita",
        image: "",
        veg: true,
        toppings: [],
        unitPrice: partial.total,
        qty: 1,
        prepMinutes: 16,
        lineStatus: "queued",
      },
    ],
    subtotal: partial.total,
    tax: 0,
    discount: 0,
    pointsUsed: 0,
    pointsEarned: 0,
    payment: "online",
    paid: true,
    history: [],
    promisedAt: partial.createdAt,
    ...partial,
  };
}

describe("analytics", () => {
  it("sums live orders when the period already has enough of them", () => {
    const now = new Date("2026-10-30T18:00:00").getTime();
    const orders = [1, 2, 3].map((n) =>
      order({
        id: `o${n}`,
        total: 100 * n,
        status: "Collected",
        createdAt: now - n * 60_000,
        phone: `900000000${n}`,
      }),
    );
    const result = buildAnalytics({ orders, menu, outlets, outletId: "all", period: "today", now });
    expect(result.sample).toBe(false);
    expect(result.revenue).toBe(600);
    expect(result.orders).toBe(3);
    expect(result.completed).toBe(3);
    expect(result.online).toBe(3);
    expect(result.onlineAmount).toBe(600);
    expect(result.menuItemOrders.find((item) => item.name === "Margherita")?.orders).toBe(3);
    expect(result.offline).toBe(0);
  });

  it("counts a repeated checkout once and keeps offline payments separate", () => {
    const now = new Date("2026-10-30T18:00:00+05:30").getTime();
    const online = order({
      id: "paid-online",
      number: 10,
      total: 200,
      status: "Collected",
      createdAt: now,
      payment: "online",
      paid: true,
      checkoutKey: "chk_same_attempt",
    });
    const duplicate = order({
      id: "paid-online-retry",
      number: 11,
      total: 200,
      status: "Collected",
      createdAt: now + 1000,
      payment: "online",
      paid: true,
      checkoutKey: "chk_same_attempt",
    });
    const offline = order({
      id: "paid-counter",
      number: 12,
      total: 150,
      status: "Collected",
      createdAt: now,
      payment: "counter",
      paid: true,
    });
    const result = buildAnalytics({
      orders: [online, duplicate, offline],
      menu,
      outlets,
      outletId: "all",
      period: "today",
      now,
    });
    expect(result.online).toBe(1);
    expect(result.onlineAmount).toBe(200);
    expect(result.offline).toBe(1);
    expect(result.offlineAmount).toBe(150);
    expect(result.exportRows[0]?.slice(0, 4)).toEqual(["number", "name", "phone", "outlet"]);
    expect(result.exportRows).toHaveLength(3);
    expect(result.exportRows.slice(1).map((row) => row[1])).toEqual(["A", "A"]);
    expect(result.exportRows.some((row) => row[7]?.includes("1× Margherita"))).toBe(true);
    expect(result.exportRows[0]).not.toContain("status");
    expect(result.exportRows[0]).not.toContain("promised");
    expect(result.dailyPayments).toEqual([
      {
        date: "30 Oct 2026",
        onlineCount: 1,
        onlineAmount: 200,
        offlineCount: 1,
        offlineAmount: 150,
      },
    ]);
  });

  it("shows yesterday and the day before as their own shop days", () => {
    const now = new Date("2026-10-30T18:00:00+05:30").getTime();
    const orders = [
      order({ id: "today", total: 400, status: "Collected", createdAt: now, paid: true }),
      order({
        id: "yesterday",
        total: 150,
        status: "Collected",
        createdAt: now - 24 * 60 * 60 * 1000,
        paid: true,
      }),
      order({
        id: "earlier",
        total: 80,
        status: "Collected",
        createdAt: now - 48 * 60 * 60 * 1000,
        paid: true,
      }),
    ];
    const yesterday = buildAnalytics({ orders, menu, outlets, outletId: "all", period: "yesterday", now });
    const dayBefore = buildAnalytics({ orders, menu, outlets, outletId: "all", period: "dayBefore", now });
    expect(yesterday.sample).toBe(false);
    expect(yesterday.revenue).toBe(150);
    expect(yesterday.orders).toBe(1);
    expect(dayBefore.sample).toBe(false);
    expect(dayBefore.revenue).toBe(80);
    expect(dayBefore.orders).toBe(1);
  });

  it("fills a year with labelled sample history when real data is thin", () => {
    const result = buildAnalytics({
      orders: [],
      menu,
      outlets,
      outletId: "all",
      period: "year",
      now: new Date("2026-10-30T18:00:00").getTime(),
    });
    expect(result.sample).toBe(true);
    expect(result.notice).toMatch(/SAMPLE/);
    expect(result.revenue).toBeGreaterThan(0);
    expect(result.revenueSeries.length).toBe(12);
    expect(result.exportRows).toHaveLength(1);
    expect(result.exportRows[0]).toContain("name");
  });
});
