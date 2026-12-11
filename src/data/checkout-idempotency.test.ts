import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = path.join(process.cwd(), ".tmp-idempotency-tests");

describe("checkout idempotency", () => {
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

  async function guestAuth() {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name: "Idem Guest", phone: "919900112233" });
    return {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
  }

  async function cartInput(checkoutKey?: string) {
    const repo = await import("./repo");
    const auth = await guestAuth();
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    return {
      auth,
      input: {
        payment: "online" as const,
        awaitPayment: true,
        name: "Idem Guest",
        cart: [
          {
            key: "k1",
            lineId: "ln1",
            itemId: item.id,
            name: item.name,
            image: "",
            veg: true as const,
            toppings: [] as string[],
            unitPrice: item.price,
            qty: 1,
            prepMinutes: item.prepMinutes ?? 8,
            lineStatus: "queued" as const,
          },
        ],
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        ...(checkoutKey ? { checkoutKey } : {}),
      },
    };
  }

  it("returns the same order for concurrent retries with the same checkoutKey", async () => {
    const repo = await import("./repo");
    const { auth, input } = await cartInput("chk_retry_same_attempt_001");
    const [a, b] = await Promise.all([
      repo.placeOrder(auth, input),
      repo.placeOrder(auth, input),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.number).toBe(b.number);
  });

  it("allows a second legitimate order with a different checkoutKey", async () => {
    const repo = await import("./repo");
    const first = await cartInput("chk_legit_order_aaa");
    const second = await cartInput("chk_legit_order_bbb");
    const a = await repo.placeOrder(first.auth, first.input);
    const b = await repo.placeOrder(second.auth, second.input);
    expect(a.id).not.toBe(b.id);
    expect(b.number).toBeGreaterThan(a.number);
  });
});
