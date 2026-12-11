/**
 * Permanent reliability flows — synthetic data only. No live Razorpay charges.
 * Covers audit P0 scenarios at the authoritative server layer.
 */
/** @vitest-environment jsdom */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateScan } from "@/services/scan";
import { isCollectionQrVisible } from "@/services/collection-qr";
import {
  clearCheckoutAttempt,
  resolveCheckoutAttempt,
  rotateCheckoutAttempt,
} from "@/services/checkout-attempt";

const root = path.join(process.cwd(), ".tmp-reliability-flows");

describe("production reliability flows (synthetic)", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "false";
    process.env["RAZORPAY_MODE"] = "test";
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_reliability";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_reliability_0001";
    process.env["GRIZZLY_MOCK_RAZORPAY"] = "1";
    process.env["GRIZZLY_ALLOW_MOCK_RAZORPAY"] = "1";
    process.env["NODE_ENV"] = "test";
    const store = new Map<string, string>();
    const fake: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key) => (store.has(key) ? store.get(key)! : null),
      key: (index) => [...store.keys()][index] ?? null,
      removeItem: (key) => {
        store.delete(key);
      },
      setItem: (key, value) => {
        store.set(key, String(value));
      },
    };
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: fake });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { ...(globalThis as { window?: object }).window, localStorage: fake },
    });
    clearCheckoutAttempt();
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
    clearCheckoutAttempt();
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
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

  function kitchen() {
    return {
      kind: "staff" as const,
      username: "kitchen.outlet1",
      role: "kitchen" as const,
      outletId: "o1",
      staffName: "Kitchen",
    };
  }

  async function cartFor(auth: Awaited<ReturnType<typeof customer>>) {
    const repo = await import("./repo");
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    return {
      item,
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
    };
  }

  async function placeUnpaid(auth: Awaited<ReturnType<typeof customer>>, key: string) {
    const repo = await import("./repo");
    const { cart } = await cartFor(auth);
    return repo.placeOrder(auth, {
      payment: "online",
      awaitPayment: true,
      name: auth.customerName ?? "Guest",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: key,
    });
  }

  it("new customer: unpaid place → no QR; pay → kitchen stages → QR → collect once", async () => {
    const repo = await import("./repo");
    const auth = await customer("New Guest", "919900100001");
    const unpaid = await placeUnpaid(auth, "chk_new_customer_0001");
    expect(unpaid.paid).toBe(false);
    expect(isCollectionQrVisible(unpaid)).toBe(false);

    const paid = await repo.grantOrderBenefits(unpaid, { paid: true, paymentStatus: "PAID" });
    const k = kitchen();
    await expect(repo.setLineReady(k, paid.id, paid.lines[0]!.lineId)).rejects.toThrow(/Accept/i);

    const accepted = await repo.setOrderStatus(k, paid.id, "Accepted");
    const preparing = await repo.setOrderStatus(k, accepted.id, "Preparing");
    const ready = await repo.setOrderStatus(k, preparing.id, "Ready");
    expect(ready.qrToken).toBeTruthy();
    expect(isCollectionQrVisible(ready)).toBe(true);

    const byNumber = evaluateScan([ready], String(ready.number), "o1");
    expect(byNumber.ok).toBe(true);

    const collected = await repo.confirmPickup(k, ready.id);
    expect(collected.qrUsed).toBe(true);
    expect(isCollectionQrVisible(collected)).toBe(false);
    await expect(repo.confirmPickup(k, ready.id)).rejects.toThrow(/already collected/i);
  });

  it("returning identical cart + historical #587-shaped key cannot reopen Collected", async () => {
    const repo = await import("./repo");
    const { exec } = await import("./db");
    const auth = await customer("raksha", "7879314430");
    const { cart } = await cartFor(auth);
    const staleKey = "chk_0j3bjmb_5f";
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
      qrToken: "hist_tok_587",
      qrUsed: true,
      createdAt: daysAgo,
    });
    await exec(
      `INSERT INTO payments
        (id, order_id, checkout_key, fingerprint, method, status, amount_paise, currency, created_at, updated_at, paid_at)
       VALUES (?, ?, ?, NULL, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
      ["pay_587_syn", first.id, staleKey, Math.round(first.total * 100), daysAgo, daysAgo, daysAgo],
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
    ).rejects.toThrow(/already completed/i);

    const razorpay = await import("./razorpay");
    vi.spyOn(razorpay, "createProviderOrder").mockResolvedValue({
      id: "order_rzp_return_fresh",
      amountPaise: Math.round(first.total * 100),
      currency: "INR",
    });
    const next = await payments.startOnlineCheckout(auth, {
      name: "raksha",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_return_fresh_attempt_01",
    });
    expect(next.alreadyPaid).toBe(false);
    if (!next.alreadyPaid) expect(next.orderId).not.toBe(first.id);
  });

  it("payment abandon leaves order unpaid without QR; confirm before second charge", async () => {
    const repo = await import("./repo");
    const payments = await import("./payments");
    const razorpay = await import("./razorpay");
    vi.spyOn(razorpay, "createProviderOrder").mockResolvedValue({
      id: "order_rzp_abandon",
      amountPaise: 19900,
      currency: "INR",
    });
    const auth = await customer("Abandon", "919900100002");
    const { cart } = await cartFor(auth);
    const session = await payments.startOnlineCheckout(auth, {
      name: "Abandon",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_abandon_attempt_01",
    });
    expect(session.alreadyPaid).toBe(false);
    if (session.alreadyPaid) return;
    const order = await repo.getOrderById(session.orderId);
    expect(order?.paid).toBe(false);
    expect(order?.qrToken).toBeFalsy();

    // Uncertain outcome: poll paymentStatus — must not claim paid.
    const status = await payments.paymentStatus({ customer: auth, staff: null }, session.orderId);
    expect(status.paid).toBe(false);

    // Same attempt key retries PENDING (idempotent) — does not create a second Razorpay order.
    const again = await payments.startOnlineCheckout(auth, {
      name: "Abandon",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_abandon_attempt_01",
    });
    expect(again.alreadyPaid).toBe(false);
    if (!again.alreadyPaid) {
      expect(again.orderId).toBe(session.orderId);
      expect(again.razorpayOrderId).toBe(session.razorpayOrderId);
    }
  });

  it("successful settle + simulated disconnect recovery via settleCapturedPayment", async () => {
    const repo = await import("./repo");
    const payments = await import("./payments");
    const razorpay = await import("./razorpay");
    vi.spyOn(razorpay, "createProviderOrder").mockResolvedValue({
      id: "order_rzp_recover",
      amountPaise: 25900,
      currency: "INR",
    });
    const auth = await customer("Recover", "919900100003");
    const { cart } = await cartFor(auth);
    const session = await payments.startOnlineCheckout(auth, {
      name: "Recover",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_recover_attempt_01",
    });
    if (session.alreadyPaid) return;

    const settled = await payments.settleCapturedPayment({
      razorpayOrderId: session.razorpayOrderId,
      payment: {
        id: "pay_recover_sim",
        order_id: session.razorpayOrderId,
        amount: session.amountPaise,
        currency: "INR",
        status: "captured",
      },
    });
    expect(settled.paid).toBe(true);

    // Duplicate callback after "disconnect" must not create a second order.
    const again = await payments.settleCapturedPayment({
      razorpayOrderId: session.razorpayOrderId,
      payment: {
        id: "pay_recover_sim",
        order_id: session.razorpayOrderId,
        amount: session.amountPaise,
        currency: "INR",
        status: "captured",
      },
    });
    expect(again.id).toBe(settled.id);
    const rows = await (await import("./db")).exec(
      "SELECT COUNT(*) AS c FROM payments WHERE order_id = ? AND status = 'PAID'",
      [settled.id],
    );
    expect(Number((rows.rows[0] as { c?: number })["c"] ?? 0)).toBe(1);
  });

  it("refresh + multi-tab share checkout attempt; rotate after completed key", () => {
    const a = resolveCheckoutAttempt("fp_shared_cart");
    // Simulated second tab / refresh:
    const b = resolveCheckoutAttempt("fp_shared_cart", Date.now(), null);
    expect(b.key).toBe(a.key);
    const rotated = rotateCheckoutAttempt("fp_shared_cart");
    expect(rotated.key).not.toBe(a.key);
  });

  it("repeated Pay Online with same key stays idempotent (no duplicate unpaid orders)", async () => {
    const payments = await import("./payments");
    const razorpay = await import("./razorpay");
    let creates = 0;
    vi.spyOn(razorpay, "createProviderOrder").mockImplementation(async () => {
      creates += 1;
      return { id: `order_rzp_dup_${creates}`, amountPaise: 19900, currency: "INR" };
    });
    const auth = await customer("DblClick", "919900100004");
    const { cart } = await cartFor(auth);
    const key = "chk_double_click_same";
    const [x, y] = await Promise.all([
      payments.startOnlineCheckout(auth, {
        name: "DblClick",
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: key,
      }),
      payments.startOnlineCheckout(auth, {
        name: "DblClick",
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: key,
      }),
    ]);
    expect(x.alreadyPaid).toBe(false);
    expect(y.alreadyPaid).toBe(false);
    if (!x.alreadyPaid && !y.alreadyPaid) {
      expect(x.orderId).toBe(y.orderId);
      expect(x.razorpayOrderId).toBe(y.razorpayOrderId);
    }
    expect(creates).toBe(1);
  });

  it("online Preparing rejects order-number handover; counter Preparing with ready line allowed", () => {
    const onlinePrep = {
      id: "o1",
      number: 100,
      outletId: "o1",
      status: "Preparing" as const,
      payment: "online" as const,
      paid: true,
      qrToken: "tok",
      lines: [{ lineStatus: "ready" as const }, { lineStatus: "preparing" as const }],
    };
    expect(evaluateScan([onlinePrep], "100", "o1").ok).toBe(false);

    const counterPrep = {
      ...onlinePrep,
      payment: "counter" as const,
      paid: false,
      qrToken: undefined,
    };
    expect(evaluateScan([counterPrep], "100", "o1").ok).toBe(true);
  });

  it("rejects unpaid online kitchen accept and QR visibility", async () => {
    const repo = await import("./repo");
    const auth = await customer("Unpaid", "919900100005");
    const unpaid = await placeUnpaid(auth, "chk_unpaid_gate_01");
    await expect(repo.setOrderStatus(kitchen(), unpaid.id, "Accepted")).rejects.toThrow(/not paid/i);
    expect(isCollectionQrVisible(unpaid)).toBe(false);
  });
});
