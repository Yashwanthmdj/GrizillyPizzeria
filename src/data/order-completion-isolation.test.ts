/**
 * Permanent invariant: Order A lifecycle → QR gone → return → identical cart → Order B independent.
 * Synthetic data only. No live Razorpay charges.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectionTicketPhase,
  isCollectionQrVisible,
} from "@/services/collection-qr";
import { preferOrder } from "@/services/optimistic";
import { evaluateScan } from "@/services/scan";
import {
  clearCheckoutAttempt,
  resolveCheckoutAttempt,
  rotateCheckoutAttempt,
} from "@/services/checkout-attempt";

const root = path.join(process.cwd(), ".tmp-order-completion-isolation");

describe("order completion + new purchase isolation (permanent)", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "false";
    process.env["RAZORPAY_MODE"] = "test";
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_completion";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_completion_0001";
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
      value: { localStorage: fake },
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
    clearCheckoutAttempt();
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("Order A collect removes QR; return + identical cart opens independent Order B", async () => {
    const repo = await import("./repo");
    const payments = await import("./payments");
    const guest = await repo.identifyCustomer({ name: "Lifetime Guest", phone: "919900700001" });
    const auth = {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    const kitchen = {
      kind: "staff" as const,
      username: "kitchen.outlet1",
      role: "kitchen" as const,
      outletId: "o1",
      staffName: "Kitchen",
    };
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    const identicalCart = [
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

    // 1–3: place, pay, Ready → QR
    const attemptA = resolveCheckoutAttempt("fp_identical_cart");
    const sessionA = await payments.startOnlineCheckout(auth, {
      name: "Lifetime Guest",
      cart: identicalCart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: attemptA.key,
    });
    expect(sessionA.alreadyPaid).toBe(false);
    if (sessionA.alreadyPaid) return;

    const paidA = await payments.settleCapturedPayment({
      razorpayOrderId: sessionA.razorpayOrderId,
      payment: {
        id: "pay_iso_a",
        order_id: sessionA.razorpayOrderId,
        amount: sessionA.amountPaise,
        currency: "INR",
        status: "captured",
        captured: true,
      },
    });
    expect(paidA.paid).toBe(true);
    clearCheckoutAttempt(); // paid checkout clears attempt identity

    await repo.setOrderStatus(kitchen, paidA.id, "Accepted");
    await repo.setOrderStatus(kitchen, paidA.id, "Preparing");
    const readyA = await repo.setOrderStatus(kitchen, paidA.id, "Ready");
    expect(readyA.qrToken).toBeTruthy();
    expect(isCollectionQrVisible(readyA)).toBe(true);
    expect(collectionTicketPhase(readyA)).toBe("show_qr");

    const tokenPayload = JSON.stringify({
      id: readyA.id,
      o: readyA.outletId,
      t: readyA.qrToken,
    });
    expect(evaluateScan([readyA], tokenPayload, "o1").ok).toBe(true);

    // 4–5: handover → QR gone; reuse rejected; failed scan must not collect
    const failed = evaluateScan([readyA], "999999", "o1");
    expect(failed.ok).toBe(false);
    const stillReady = await repo.getOrderById(readyA.id);
    expect(stillReady?.status).toBe("Ready");
    expect(stillReady?.qrUsed).not.toBe(true);

    const collectedA = await repo.confirmPickup(kitchen, readyA.id);
    expect(collectedA.status).toBe("Collected");
    expect(collectedA.qrUsed).toBe(true);
    expect(isCollectionQrVisible(collectedA)).toBe(false);
    expect(collectionTicketPhase(collectedA)).toBe("collected");
    await expect(repo.confirmPickup(kitchen, readyA.id)).rejects.toThrow(/already collected/i);
    expect(evaluateScan([collectedA], tokenPayload, "o1").ok).toBe(false);
    expect(evaluateScan([collectedA], String(collectedA.number), "o1").ok).toBe(false);

    // Stale Ready+QR sync must not resurrect usable QR
    const staleReady = { ...readyA, history: [...readyA.history, { status: "Ready" as const, at: Date.now() + 10_000 }] };
    const merged = preferOrder(collectedA, staleReady);
    expect(merged.status).toBe("Collected");
    expect(isCollectionQrVisible(merged)).toBe(false);

    // 6–10: “return” — same login + identical cart → fresh Razorpay attempt, not Order A
    const attemptB = rotateCheckoutAttempt("fp_identical_cart");
    expect(attemptB.key).not.toBe(attemptA.key);
    await expect(
      payments.startOnlineCheckout(auth, {
        name: "Lifetime Guest",
        cart: identicalCart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: attemptA.key,
      }),
    ).rejects.toThrow(/already completed/i);

    const sessionB = await payments.startOnlineCheckout(auth, {
      name: "Lifetime Guest",
      cart: identicalCart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: attemptB.key,
    });
    expect(sessionB.alreadyPaid).toBe(false);
    if (sessionB.alreadyPaid) return;
    expect(sessionB.orderId).not.toBe(paidA.id);
    expect(sessionB.razorpayOrderId).not.toBe(sessionA.razorpayOrderId);

    // 11: Order A still in history (My Orders source)
    const listed = await repo.getOrderById(paidA.id);
    expect(listed?.status).toBe("Collected");
    expect(collectionTicketPhase(listed!)).toBe("collected");

    // 12: Order B full independent lifecycle
    const paidB = await payments.settleCapturedPayment({
      razorpayOrderId: sessionB.razorpayOrderId,
      payment: {
        id: "pay_iso_b",
        order_id: sessionB.razorpayOrderId,
        amount: sessionB.amountPaise,
        currency: "INR",
        status: "captured",
        captured: true,
      },
    });
    await repo.setOrderStatus(kitchen, paidB.id, "Accepted");
    await repo.setOrderStatus(kitchen, paidB.id, "Preparing");
    const readyB = await repo.setOrderStatus(kitchen, paidB.id, "Ready");
    expect(readyB.qrToken).toBeTruthy();
    expect(readyB.qrToken).not.toBe(collectedA.qrToken);
    expect(isCollectionQrVisible(readyB)).toBe(true);
    const collectedB = await repo.confirmPickup(kitchen, readyB.id);
    expect(collectedB.id).not.toBe(collectedA.id);
    expect(collectionTicketPhase(collectedB)).toBe("collected");
  });
});
