import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetDbClientForTests } from "./db";

describe("validateCheckout", () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "grizzly-checkout-"));
    prev = process.env["GRIZZLY_DATA_DIR"];
    process.env["GRIZZLY_DATA_DIR"] = dir;
    resetDbClientForTests();
  });

  afterEach(() => {
    resetDbClientForTests();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* lock */
    }
    if (prev === undefined) delete process.env["GRIZZLY_DATA_DIR"];
    else process.env["GRIZZLY_DATA_DIR"] = prev;
  });

  it("rejects sold-out items and returns repriced lines when available", async () => {
    resetDbClientForTests();
    const r = await import("./repo");
    await r.ensureSeed();
    const { forceTestOutletOpen } = await import("./test-force-outlet-open");
    await forceTestOutletOpen();
    const { exec } = await import("./db");
    const menu = await exec("SELECT id, data FROM menu_items LIMIT 1");
    const row = menu.rows[0]!;
    const item = JSON.parse(String(row["data"])) as {
      id: string;
      name: string;
      availability: Record<string, boolean>;
      price: number;
      image: string;
      veg: boolean;
      prepMinutes: number;
    };
    item.availability = { ...item.availability, o1: false };
    await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [item.id, JSON.stringify(item)]);

    const phone = "9888777666";
    await exec(
      `INSERT OR REPLACE INTO customers (phone, name, password_hash, points, lifetime_points, visits, streak, history)
       VALUES (?, 'Tester', 'x', 0, 0, 0, 0, '[]')`,
      [phone],
    );

    const auth = { kind: "customer" as const, phone, customerName: "Tester" };
    const cart = [
      {
        key: "k1",
        lineId: "ln1",
        itemId: item.id,
        name: item.name,
        image: item.image || "",
        veg: true,
        toppings: [] as string[],
        unitPrice: item.price,
        qty: 1,
        prepMinutes: item.prepMinutes || 8,
        lineStatus: "queued" as const,
      },
    ];

    await expect(
      r.validateCheckout(auth, { cart, outletId: "o1", redeemStepId: null, couponCode: null }),
    ).rejects.toThrow(/sold out/i);

    item.availability = { ...item.availability, o1: true };
    await exec("INSERT OR REPLACE INTO menu_items (id, data) VALUES (?, ?)", [item.id, JSON.stringify(item)]);
    const ok = await r.validateCheckout(auth, {
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
    });
    expect(ok.ok).toBe(true);
    expect(ok.lines[0]?.itemId).toBe(item.id);
  });
});
