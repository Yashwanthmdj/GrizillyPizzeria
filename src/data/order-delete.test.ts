import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuthSession } from "./session";

describe("owner order delete", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "grizzly-order-delete-"));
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
    delete process.env["GRIZZLY_DATA_DIR"];
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Windows may briefly EPERM-lock SQLite files after close; not a test failure.
    }
  });

  async function placedOrder() {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name: "Delete Check", phone: "919000000099" });
    const auth: AuthSession = {
      kind: "customer",
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    return repo.placeOrder(auth, {
      payment: "online",
      awaitPayment: true,
      name: "Delete Check",
      cart: [
        {
          key: "k1",
          lineId: "ln1",
          itemId: item.id,
          name: item.name,
          image: "",
          veg: true,
          toppings: ["Extra cheese"],
          note: "extra crisp",
          unitPrice: item.price,
          qty: 1,
          prepMinutes: item.prepMinutes ?? 8,
          lineStatus: "queued",
        },
      ],
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      notes: "Gate 2",
    });
  }

  it("lets the owner remove an order and keeps it out of the next snapshot", async () => {
    const repo = await import("./repo");
    const { setStaffPasswordForTests } = await import("./staff-security");
    const order = await placedOrder();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner", name: "Owner" });
    const owner: AuthSession = {
      kind: "staff",
      username: "owner",
      role: "owner",
      staffName: "Owner",
      credentialVersion: 1,
    };
    await repo.deleteOrder(owner, order.id);
    const snap = await repo.snapshot({ staff: owner });
    expect(snap.orders.some((row) => row.id === order.id)).toBe(false);
    await expect(
      repo.deleteOrder(
        { kind: "staff", username: "kitchen.outlet1", role: "kitchen", staffName: "Kitchen", outletId: "o1", credentialVersion: 1 },
        order.id,
      ),
    ).rejects.toThrow(/Owner access only/);
  });
});
