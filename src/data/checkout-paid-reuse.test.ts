import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.join(process.cwd(), ".tmp-checkout-paid-reuse");

describe("online checkout must not reopen paid historical orders", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "false";
    process.env["RAZORPAY_MODE"] = "test";
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_checkout_reuse";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_checkout_reuse_0001";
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
    vi.restoreAllMocks();
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  async function authAndCart() {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name: "raksha", phone: "7879314430" });
    const auth = {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.id === "g2") ?? menu[0]!;
    const cart = [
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
    return { auth, cart, item };
  }

  it("rejects stale PAID checkoutKey instead of alreadyPaid → Collected tracking", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const { auth, cart } = await authAndCart();
    const staleKey = "chk_0j3bjmb_5f";
    const order = await repo.placeOrderUnlocked(auth, {
      payment: "online",
      awaitPayment: true,
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: staleKey,
    });
    // Simulate historical Collected + PAID (order #587 shape).
    const collected = {
      ...order,
      paid: true,
      paymentStatus: "PAID" as const,
      status: "Collected" as const,
      qrToken: "tok_test_qr",
      qrUsed: true,
      history: [
        ...order.history,
        { status: "Collected" as const, at: Date.now() - 86_400_000 },
      ],
      createdAt: Date.now() - 4 * 86_400_000,
    };
    await repo.saveOrder(collected);
    const now = Date.now() - 4 * 86_400_000;
    // Fingerprint left null so the guard under test is the PAID/Collected short-circuit
    // (content-hash key collision), not the mid-checkout cart-change check.
    await exec(
      `INSERT INTO payments
        (id, order_id, checkout_key, fingerprint, method, status, amount_paise, currency, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, NULL, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
      ["pay_stale_587", order.id, staleKey, Math.round(order.total * 100), now, now, now],
    );

    const payments = await import("./payments");
    await expect(
      payments.startOnlineCheckout(auth, {
        name: "raksha",
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: staleKey,
      }),
    ).rejects.toThrow(/already completed|new order/i);
  });

  it("reuses PENDING fingerprint attempt but never PAID fingerprint", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const razorpay = await import("./razorpay");
    let rz = 0;
    vi.spyOn(razorpay, "createProviderOrder").mockImplementation(async () => {
      rz += 1;
      return { id: `order_rzp_pending_${rz}`, amountPaise: 10000, currency: "INR" };
    });
    const { auth, cart } = await authAndCart();
    const key1 = "chk_pending_attempt_001";
    const session1 = await (await import("./payments")).startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key1,
    });
    expect(session1.alreadyPaid).toBe(false);
    if (session1.alreadyPaid) return;

    // Same cart fingerprint, new checkout key — should reuse PENDING payment/order.
    const session2 = await (await import("./payments")).startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_pending_attempt_002",
    });
    expect(session2.alreadyPaid).toBe(false);
    if (!session2.alreadyPaid) {
      expect(session2.orderId).toBe(session1.orderId);
      expect(session2.razorpayOrderId).toBe(session1.razorpayOrderId);
    }

    // Mark PAID + Collected; fingerprint reuse must not return alreadyPaid.
    const order = await repo.getOrderById(session1.orderId);
    expect(order).toBeTruthy();
    await repo.saveOrder({
      ...order!,
      paid: true,
      paymentStatus: "PAID",
      status: "Collected",
      qrToken: "tok2",
      qrUsed: true,
    });
    await exec(`UPDATE payments SET status = 'PAID', paid_at = ? WHERE order_id = ?`, [
      Date.now(),
      session1.orderId,
    ]);

    await expect(
      (await import("./payments")).startOnlineCheckout(auth, {
        name: "raksha",
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: "chk_fresh_after_collected_003",
      }),
    ).resolves.toMatchObject({ alreadyPaid: false });
  });

  it("returning customer days later: identical cart + stale key cannot reopen Collected order", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const razorpay = await import("./razorpay");
    let rz = 0;
    vi.spyOn(razorpay, "createProviderOrder").mockImplementation(async () => {
      rz += 1;
      return { id: `order_rzp_return_${rz}`, amountPaise: 33400, currency: "INR" };
    });
    const { auth, cart } = await authAndCart();
    const staleKey = "chk_0j3bjmb_5f"; // production #587 content-hash key shape

    const first = await repo.placeOrderUnlocked(auth, {
      payment: "online",
      awaitPayment: true,
      name: "raksha",
      cart,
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
      qrToken: "42oixbewe2l4nruaddjuxwz2",
      qrUsed: true,
      createdAt: daysAgo,
      history: [...first.history, { status: "Collected", at: daysAgo + 600_000 }],
    });
    await exec(
      `INSERT INTO payments
        (id, order_id, checkout_key, fingerprint, method, status, amount_paise, currency, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, NULL, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
      ["pay_587_hist", first.id, staleKey, Math.round(first.total * 100), daysAgo, daysAgo, daysAgo],
    );

    const payments = await import("./payments");
    // Simulated reopen: same account, same items, old content-hash key still presented.
    await expect(
      payments.startOnlineCheckout(auth, {
        name: "raksha",
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: staleKey,
      }),
    ).rejects.toThrow(/already completed/i);

    // Fresh attempt key (new purchase after reopen) starts a new unpaid checkout — not #first.
    const next = await payments.startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_return_visit_fresh_key_01",
    });
    expect(next.alreadyPaid).toBe(false);
    if (!next.alreadyPaid) {
      expect(next.orderId).not.toBe(first.id);
      expect(next.number).not.toBe(first.number);
    }
    const created = await repo.getOrderById(!next.alreadyPaid ? next.orderId : "");
    expect(created?.paid).toBe(false);
    expect(created?.qrToken).toBeFalsy();
    expect(created?.status).toBe("Placed");
  });

  it("returning customer with different items also gets a new unpaid order", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const razorpay = await import("./razorpay");
    let rz = 0;
    vi.spyOn(razorpay, "createProviderOrder").mockImplementation(async () => {
      rz += 1;
      return { id: `order_rzp_diff_${rz}`, amountPaise: 20000, currency: "INR" };
    });
    const { auth, cart, item } = await authAndCart();
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const other = menu.find((m) => m.id !== item.id && m.availability?.["o1"] !== false) ?? menu[1] ?? item;
    const otherCart = [
      {
        ...cart[0]!,
        key: "k2",
        lineId: "ln2",
        itemId: other.id,
        name: other.name,
        unitPrice: other.price,
      },
    ];

    const prior = await repo.placeOrderUnlocked(auth, {
      payment: "online",
      awaitPayment: true,
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_prior_identical_cart",
    });
    await repo.saveOrder({
      ...prior,
      paid: true,
      paymentStatus: "PAID",
      status: "Collected",
      qrToken: "qr_prior",
      qrUsed: true,
      createdAt: Date.now() - 86_400_000,
    });
    await exec(
      `INSERT INTO payments (id, order_id, checkout_key, method, status, amount_paise, currency, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
      [
        "pay_prior",
        prior.id,
        "chk_prior_identical_cart",
        Math.round(prior.total * 100),
        Date.now() - 86_400_000,
        Date.now() - 86_400_000,
        Date.now() - 86_400_000,
      ],
    );

    const next = await (await import("./payments")).startOnlineCheckout(auth, {
      name: "raksha",
      cart: otherCart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_different_items_visit_02",
    });
    expect(next.alreadyPaid).toBe(false);
    if (!next.alreadyPaid) expect(next.orderId).not.toBe(prior.id);
  });

  it("same-purchase Pay retry still reuses PENDING (duplicate payment protection)", async () => {
    const razorpay = await import("./razorpay");
    vi.spyOn(razorpay, "createProviderOrder").mockResolvedValue({
      id: "order_rzp_dup_guard",
      amountPaise: 10000,
      currency: "INR",
    });
    const { auth, cart } = await authAndCart();
    const payments = await import("./payments");
    const a = await payments.startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_dup_guard_same",
    });
    const b = await payments.startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_dup_guard_same",
    });
    expect(a.alreadyPaid).toBe(false);
    expect(b.alreadyPaid).toBe(false);
    if (!a.alreadyPaid && !b.alreadyPaid) {
      expect(a.orderId).toBe(b.orderId);
      expect(a.razorpayOrderId).toBe(b.razorpayOrderId);
    }
  });
});
