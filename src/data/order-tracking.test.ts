import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { minutesUntil, trackingDeadline } from "@/services/wait";
import type { Order } from "@/services/types";

const root = path.join(process.cwd(), ".tmp-order-tracking-tests");

describe("tracking clock", () => {
  it("keeps the original promise while the queue slot is unchanged", () => {
    const now = 1_000_000;
    const promisedAt = now + 20 * 60_000;
    const deadline = trackingDeadline({ waitMinutes: 20, promisedAt }, 20, now + 4 * 60_000);
    expect(deadline).toBe(promisedAt);
    expect(minutesUntil(deadline, now + 4 * 60_000)).toBe(16);
  });

  it("moves the deadline when the kitchen queue slot changes and never goes negative", () => {
    const now = 5_000_000;
    const deadline = trackingDeadline({ waitMinutes: 20, promisedAt: 1_000 }, 10, now);
    expect(deadline).toBe(now + 10 * 60_000);
    expect(minutesUntil(deadline, deadline + 60_000)).toBe(0);
    expect(minutesUntil(Number.NaN, now)).toBe(0);
  });
});

describe("customer order tracking", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "false";
    process.env["RAZORPAY_MODE"] = "test";
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    const { resetSyncBusForTests } = await import("./sync-bus");
    resetSyncBusForTests();
    const repo = await import("./repo");
    await repo.ensureSeed();
    const { forceTestOutletOpen } = await import("./test-force-outlet-open");
    await forceTestOutletOpen();
  });

  afterEach(async () => {
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* Windows may keep a brief lock on the SQLite file */
    }
  });

  async function customer(name: string, phone: string) {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name, phone });
    return {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
  }

  async function place(auth: Awaited<ReturnType<typeof customer>>, key: string) {
    const repo = await import("./repo");
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    return repo.placeOrder(auth, {
      payment: "online",
      awaitPayment: true,
      name: auth.customerName ?? "Guest",
      cart: [
        {
          key: `${key}-line`,
          lineId: `${key}-line`,
          itemId: item.id,
          name: item.name,
          image: "",
          veg: true,
          toppings: [],
          unitPrice: item.price,
          qty: 1,
          prepMinutes: item.prepMinutes ?? 8,
          lineStatus: "queued",
        },
      ],
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key,
    });
  }

  it("shows a paid order with a queue wait and does not store the estimate", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const auth = await customer("Tracker", "9800000011");
    const placed = await place(auth, "chk_track_paid_0001");
    expect(placed.paid).toBe(false);
    const pending = await repo.customerOrderView(auth, placed.id);
    expect(pending.paid).toBe(false);
    expect(pending.readyInMinutes).toBe(0);

    const paid = await repo.grantOrderBenefits(placed, { paid: true, paymentStatus: "PAID" });
    const view = await repo.customerOrderView(auth, paid.id);
    expect(view.paid).toBe(true);
    expect(view.paymentStatus).toBe("PAID");
    expect(view.lines).toHaveLength(1);
    expect(view.readyInMinutes).toBeGreaterThan(0);
    expect(view.outletId).toBe("o1");

    const stored = await exec("SELECT data FROM orders WHERE id = ?", [paid.id]);
    const raw = JSON.stringify(stored.rows[0] ?? {});
    expect(raw).not.toContain("readyInMinutes");

    const other = await customer("Other", "9800000022");
    await expect(repo.customerOrderView(other, paid.id)).rejects.toThrow(/not found/i);
  });

  it("counts only this outlet's fresh tickets and keeps counter orders visible", async () => {
    const repo = await import("./repo");
    const first = await customer("First", "9800000033");
    const second = await customer("Second", "9800000044");
    const a = await repo.grantOrderBenefits(await place(first, "chk_track_queue_aaa1"), {
      paid: true,
      paymentStatus: "PAID",
    });
    const b = await repo.grantOrderBenefits(await place(second, "chk_track_queue_bbb1"), {
      paid: true,
      paymentStatus: "PAID",
    });
    const ahead = await repo.customerOrderView(first, a.id);
    const behind = await repo.customerOrderView(second, b.id);
    expect(behind.readyInMinutes).toBeGreaterThan(ahead.readyInMinutes ?? 0);

    const stale: Order = {
      ...a,
      id: "ord_stale_paid",
      number: a.number + 80,
      createdAt: Date.now() - 13 * 60 * 60 * 1000,
      checkoutKey: undefined,
    };
    await repo.saveOrder(stale);
    const still = await repo.customerOrderView(second, b.id);
    expect(still.readyInMinutes).toBe(behind.readyInMinutes);

    const counter: Order = {
      ...b,
      id: "ord_counter_visible",
      number: b.number + 90,
      payment: "counter",
      paid: false,
      paymentStatus: "UNPAID",
      status: "Placed",
      checkoutKey: undefined,
      createdAt: Date.now(),
    };
    await repo.saveOrder(counter);
    const counterView = await repo.customerOrderView(second, counter.id);
    expect(counterView.payment).toBe("counter");
    expect(counterView.lines[0]?.name).toBe(b.lines[0]?.name);
    expect(counterView.readyInMinutes).toBeGreaterThan(0);

    const kitchen = {
      kind: "staff" as const,
      username: "kitchen.outlet1",
      role: "kitchen" as const,
      outletId: "o1",
      staffName: "Kitchen",
    };
    const ready = await repo.setOrderStatus(kitchen, b.id, "Accepted");
    const preparing = await repo.setOrderStatus(kitchen, ready.id, "Preparing");
    const marked = await repo.setOrderStatus(kitchen, preparing.id, "Ready");
    const after = await repo.customerOrderView(second, b.id);
    expect(marked.status).toBe("Ready");
    expect(after.status).toBe("Ready");
    expect(after.readyInMinutes).toBe(0);
    expect(after.qrToken).toBeTruthy();
  });
});
