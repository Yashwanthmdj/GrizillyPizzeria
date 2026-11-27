import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetDbClientForTests } from "./db";
import { setStaffPasswordForTests } from "./staff-security";
import { changesSince, getSyncVersion, resetSyncBusForTests } from "./sync-bus";

describe("P1 sync performance smoke", () => {
  let dir: string;
  let prevDataDir: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "grizzly-sync-perf-"));
    prevDataDir = process.env["GRIZZLY_DATA_DIR"];
    process.env["GRIZZLY_DATA_DIR"] = dir;
    resetDbClientForTests();
    resetSyncBusForTests();
  });

  afterEach(() => {
    resetDbClientForTests();
    resetSyncBusForTests();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* windows locks */
    }
    if (prevDataDir === undefined) delete process.env["GRIZZLY_DATA_DIR"];
    else process.env["GRIZZLY_DATA_DIR"] = prevDataDir;
  });

  it("order status mutation returns entity and publishes a small event under 5KB", async () => {
    resetDbClientForTests();
    const r = await import("./repo");
    await r.ensureSeed();
    await setStaffPasswordForTests("kitchen.outlet1", "KitchenTest#1a", {
      role: "kitchen",
      outletId: "o1",
      name: "Outlet 1 Kitchen",
    });

    const order = {
      id: "ord_perf_1",
      number: 999,
      outletId: "o1",
      customerName: "Perf",
      phone: "9111111111",
      lines: [
        {
          key: "k",
          lineId: "ln1",
          itemId: "m1",
          name: "Test",
          image: "",
          veg: true,
          toppings: [],
          unitPrice: 100,
          qty: 1,
          prepMinutes: 8,
          lineStatus: "queued" as const,
        },
      ],
      subtotal: 100,
      tax: 5,
      discount: 0,
      total: 105,
      pointsUsed: 0,
      pointsEarned: 0,
      payment: "counter" as const,
      paid: true,
      status: "Placed" as const,
      history: [{ status: "Placed" as const, at: Date.now() }],
      createdAt: Date.now(),
      promisedAt: Date.now() + 600000,
    };
    await r.saveOrder(order);
    const before = getSyncVersion(); // includes place event; measure status deltas after this

    const auth = {
      kind: "staff" as const,
      username: "kitchen.outlet1",
      role: "kitchen" as const,
      outletId: "o1",
      staffName: "Kitchen",
    };

    const samples: number[] = [];
    const t0 = performance.now();
    const accepted = await r.setOrderStatus(auth, "ord_perf_1", "Accepted");
    samples.push(performance.now() - t0);
    expect(accepted.status).toBe("Accepted");

    const t1 = performance.now();
    const preparing = await r.setOrderStatus(auth, "ord_perf_1", "Preparing");
    samples.push(performance.now() - t1);
    expect(preparing.status).toBe("Preparing");

    const t2 = performance.now();
    const ready = await r.setOrderStatus(auth, "ord_perf_1", "Ready");
    samples.push(performance.now() - t2);
    expect(ready.status).toBe("Ready");

    expect(getSyncVersion()).toBe(before + 3);
    const batch = changesSince(before);
    expect(batch.gap).toBe(false);
    expect(batch.events).toHaveLength(3);
    const size = Buffer.byteLength(JSON.stringify(batch.events));
    expect(size).toBeLessThan(5 * 1024);
    const one = Buffer.byteLength(JSON.stringify(batch.events[0]));
    expect(one).toBeLessThan(5 * 1024);

    samples.sort((a, b) => a - b);
    const p95 = samples[samples.length - 1]!;
    expect(p95).toBeLessThan(500);
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        mutationSamples: samples.length,
        mutationP95Ms: Number(p95.toFixed(1)),
        eventBatchBytes: size,
        syncVersion: getSyncVersion(),
      }),
    );
  });
});
