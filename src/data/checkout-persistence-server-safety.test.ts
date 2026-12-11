/**
 * Server-side proofs that localStorage attempt keys cannot reopen #587-class history,
 * collide across customers, or duplicate unpaid orders.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.join(process.cwd(), ".tmp-checkout-persist-safety");

describe("checkout persistence server safety (synthetic)", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "false";
    process.env["RAZORPAY_MODE"] = "test";
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_persist_safety";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_persist_safety_0001";
    process.env["GRIZZLY_MOCK_RAZORPAY"] = "1";
    process.env["GRIZZLY_ALLOW_MOCK_RAZORPAY"] = "1";
    process.env["NODE_ENV"] = "test";
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    const { resetSyncBusForTests } = await import("./sync-bus");
    resetSyncBusForTests();
    const repo = await import("./repo");
    await repo.ensureSeed();
    const { forceTestOutletOpen } = await import("./test-force-outlet-open");
    await forceTestOutletOpen();
  }, 20_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  async function authFor(name: string, phone: string) {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name, phone });
    return {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
  }

  async function cart(auth: Awaited<ReturnType<typeof authFor>>) {
    const repo = await import("./repo");
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    return [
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
    ];
  }

  it("reproduces #587: historical Collected key is permanently blocked; fresh key is a new order", async () => {
    const repo = await import("./repo");
    const payments = await import("./payments");
    const auth = await authFor("raksha", "7879314430");
    const lines = await cart(auth);
    const staleKey = "chk_0j3bjmb_5f";
    const first = await repo.placeOrderUnlocked(auth, {
      payment: "online",
      awaitPayment: true,
      name: "raksha",
      cart: lines,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: staleKey,
    });
    const daysAgo = Date.now() - 4 * 86_400_000;
    await repo.saveOrder({
      ...first,
      paid: true,
      paymentStatus: "PAID",
      status: "Collected",
      qrToken: "hist_tok_587_persist",
      qrUsed: true,
      createdAt: daysAgo,
    });
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO payments
        (id, order_id, checkout_key, fingerprint, method, status, amount_paise, currency, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, NULL, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
      ["pay_587_persist", first.id, staleKey, Math.round(first.total * 100), daysAgo, daysAgo, daysAgo],
    );

    await expect(
      payments.startOnlineCheckout(auth, {
        name: "raksha",
        cart: lines,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: staleKey,
      }),
    ).rejects.toThrow(/already completed/i);

    const fresh = await payments.startOnlineCheckout(auth, {
      name: "raksha",
      cart: lines,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_fresh_after_587_persist",
    });
    expect(fresh.alreadyPaid).toBe(false);
    if (!fresh.alreadyPaid) expect(fresh.orderId).not.toBe(first.id);
  });

  it("same attempt key cannot create two unpaid orders; different customers cannot share a key", async () => {
    const payments = await import("./payments");
    const a = await authFor("Alice", "919900500001");
    const b = await authFor("Bob", "919900500002");
    const cartA = await cart(a);
    const cartB = await cart(b);
    const key = "chk_shared_attempt_cross_customer";

    const first = await payments.startOnlineCheckout(a, {
      name: "Alice",
      cart: cartA,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key,
    });
    const again = await payments.startOnlineCheckout(a, {
      name: "Alice",
      cart: cartA,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key,
    });
    expect(first.alreadyPaid).toBe(false);
    expect(again.alreadyPaid).toBe(false);
    if (!first.alreadyPaid && !again.alreadyPaid) {
      expect(again.orderId).toBe(first.orderId);
    }

    await expect(
      payments.startOnlineCheckout(b, {
        name: "Bob",
        cart: cartB,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: key,
      }),
    ).rejects.toThrow(/another customer|invalid|changed/i);
  });

  it("after capture, clearing attempt and using a new key starts a separate purchase", async () => {
    const payments = await import("./payments");
    const auth = await authFor("Repeat", "919900500003");
    const lines = await cart(auth);
    const key1 = "chk_first_purchase_persist";
    const session = await payments.startOnlineCheckout(auth, {
      name: "Repeat",
      cart: lines,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key1,
    });
    if (session.alreadyPaid) throw new Error("unexpected alreadyPaid");
    const paid = await payments.settleCapturedPayment({
      razorpayOrderId: session.razorpayOrderId,
      payment: {
        id: "pay_persist_first",
        order_id: session.razorpayOrderId,
        amount: session.amountPaise,
        currency: "INR",
        status: "captured",
        captured: true,
      },
    });
    expect(paid.paid).toBe(true);

    // Same recent attempt may short-circuit as alreadyPaid (not a new charge).
    const sameAttempt = await payments.startOnlineCheckout(auth, {
      name: "Repeat",
      cart: lines,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key1,
    });
    expect(sameAttempt.alreadyPaid).toBe(true);
    if (sameAttempt.alreadyPaid) expect(sameAttempt.orderId).toBe(paid.id);

    // New attempt key after client clear/rotate → separate purchase, never the paid ticket as unpaid checkout.
    const next = await payments.startOnlineCheckout(auth, {
      name: "Repeat",
      cart: lines,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_second_purchase_persist",
    });
    expect(next.alreadyPaid).toBe(false);
    if (!next.alreadyPaid) expect(next.orderId).not.toBe(paid.id);
  });
});
