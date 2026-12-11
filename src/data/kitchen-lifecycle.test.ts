import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = path.join(process.cwd(), ".tmp-kitchen-lifecycle");

describe("kitchen order lifecycle + collection QR", () => {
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
      /* ignore */
    }
  });

  async function paidOrder(lineCount = 1) {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name: "Kitchen Guest", phone: "919911223344" });
    const auth = {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
    const cart = Array.from({ length: lineCount }, (_, i) => ({
      key: `k${i + 1}`,
      lineId: `ln${i + 1}`,
      itemId: item.id,
      name: item.name,
      image: "",
      veg: true as const,
      toppings: [] as string[],
      unitPrice: item.price,
      qty: 1,
      prepMinutes: item.prepMinutes ?? 8,
      lineStatus: "queued" as const,
    }));
    const placed = await repo.placeOrder(auth, {
      payment: "online",
      awaitPayment: true,
      name: "Kitchen Guest",
      cart,
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: `chk_kitchen_${Date.now()}_${lineCount}`,
    });
    const paid = await repo.grantOrderBenefits(placed, { paid: true, paymentStatus: "PAID" });
    return {
      repo,
      paid,
      kitchen: {
        kind: "staff" as const,
        username: "kitchen.outlet1",
        role: "kitchen" as const,
        outletId: "o1",
        staffName: "Kitchen",
      },
    };
  }

  it("requires authorized stage actions — setLineReady does not auto-walk stages", async () => {
    const { repo, paid, kitchen } = await paidOrder();
    expect(paid.status).toBe("Placed");

    await expect(repo.setLineReady(kitchen, paid.id, paid.lines[0]!.lineId)).rejects.toThrow(/Accept/i);
    await expect(repo.setOrderStatus(kitchen, paid.id, "Ready")).rejects.toThrow(/Can't move/i);
    await expect(repo.setOrderStatus(kitchen, paid.id, "Preparing")).rejects.toThrow(/Can't move/i);

    const accepted = await repo.setOrderStatus(kitchen, paid.id, "Accepted");
    expect(accepted.status).toBe("Accepted");
    const lined = await repo.setLineReady(kitchen, accepted.id, accepted.lines[0]!.lineId);
    expect(lined.status).toBe("Accepted");
    expect(lined.lines[0]?.lineStatus).toBe("ready");
    expect(lined.qrToken).toBeFalsy();

    const preparing = await repo.setOrderStatus(kitchen, lined.id, "Preparing");
    expect(preparing.status).toBe("Preparing");
    const ready = await repo.setOrderStatus(kitchen, preparing.id, "Ready");
    expect(ready.status).toBe("Ready");
    expect(ready.qrToken).toBeTruthy();
    expect(ready.history.map((h) => h.status)).toEqual(
      expect.arrayContaining(["Placed", "Accepted", "Preparing", "Ready"]),
    );
  });

  it("rejects unpaid online confirmation and QR before Ready", async () => {
    const repo = await import("./repo");
    const guest = await repo.identifyCustomer({ name: "Unpaid", phone: "919900000001" });
    const auth = {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    const menu = (await repo.snapshot({ customer: auth })).menu;
    const item = menu[0]!;
    const unpaid = await repo.placeOrder(auth, {
      payment: "online",
      awaitPayment: true,
      name: "Unpaid",
      cart: [
        {
          key: "u1",
          lineId: "ul1",
          itemId: item.id,
          name: item.name,
          image: "",
          veg: true,
          toppings: [],
          unitPrice: item.price,
          qty: 1,
          prepMinutes: 8,
          lineStatus: "queued",
        },
      ],
      outletId: "o1",
      redeemStepId: null,
      couponCode: null,
      checkoutKey: "chk_unpaid_online_001",
    });
    expect(unpaid.paid).toBe(false);
    expect(unpaid.qrToken).toBeFalsy();

    const kitchen = {
      kind: "staff" as const,
      username: "kitchen.outlet1",
      role: "kitchen" as const,
      outletId: "o1",
      staffName: "Kitchen",
    };
    await expect(repo.setLineReady(kitchen, unpaid.id, unpaid.lines[0]!.lineId)).rejects.toThrow(
      /not paid/i,
    );
    await expect(repo.setOrderStatus(kitchen, unpaid.id, "Accepted")).rejects.toThrow(/not paid/i);

    const { isCollectionQrVisible } = await import("@/services/collection-qr");
    expect(isCollectionQrVisible(unpaid)).toBe(false);
  });

  it("rejects online handover by QR or order number before Ready; allows after Ready", async () => {
    const { repo, paid, kitchen } = await paidOrder();
    const accepted = await repo.setOrderStatus(kitchen, paid.id, "Accepted");
    const preparing = await repo.setOrderStatus(kitchen, accepted.id, "Preparing");
    await repo.setLineReady(kitchen, preparing.id, preparing.lines[0]!.lineId);

    const { evaluateScan } = await import("@/services/scan");
    const earlyNumber = evaluateScan([preparing], String(preparing.number), preparing.outletId);
    expect(earlyNumber.ok).toBe(false);
    if (!earlyNumber.ok) expect(earlyNumber.reason).toMatch(/Ready/i);

    await expect(repo.confirmPickup(kitchen, preparing.id)).rejects.toThrow(/Ready/i);

    const ready = await repo.setOrderStatus(kitchen, preparing.id, "Ready");
    const byNumber = evaluateScan([ready], String(ready.number), ready.outletId);
    expect(byNumber.ok).toBe(true);
    const byQr = evaluateScan(
      [ready],
      JSON.stringify({ id: ready.id, o: ready.outletId, t: ready.qrToken }),
      ready.outletId,
    );
    expect(byQr.ok).toBe(true);

    const { isCollectionQrVisible } = await import("@/services/collection-qr");
    expect(isCollectionQrVisible(ready)).toBe(true);

    const collected = await repo.confirmPickup(kitchen, ready.id);
    expect(collected.status).toBe("Collected");
    expect(collected.qrUsed).toBe(true);
    expect(isCollectionQrVisible(collected)).toBe(false);

    await expect(repo.confirmPickup(kitchen, ready.id)).rejects.toThrow(/already collected/i);
    const reuse = evaluateScan(
      [collected],
      JSON.stringify({ id: collected.id, o: collected.outletId, t: ready.qrToken }),
      collected.outletId,
    );
    expect(reuse.ok).toBe(false);
  });

  it("preserves individual item prep and Ready-order remaining-line handover", async () => {
    const { repo, paid, kitchen } = await paidOrder(2);
    const accepted = await repo.setOrderStatus(kitchen, paid.id, "Accepted");
    const preparing = await repo.setOrderStatus(kitchen, accepted.id, "Preparing");
    const oneReady = await repo.setLineReady(kitchen, preparing.id, preparing.lines[0]!.lineId);
    expect(oneReady.status).toBe("Preparing");
    expect(oneReady.lines[0]?.lineStatus).toBe("ready");
    expect(oneReady.lines[1]?.lineStatus).not.toBe("ready");

    // Order-level Ready still requires the authorized stage action.
    const ready = await repo.setOrderStatus(kitchen, oneReady.id, "Ready");
    expect(ready.status).toBe("Ready");
    expect(ready.qrToken).toBeTruthy();
    expect(ready.lines.every((l) => l.lineStatus === "ready")).toBe(true);

    // Simulate partial Ready handoff: one line already collected, one still ready.
    const partial = {
      ...ready,
      lines: ready.lines.map((l, i) =>
        i === 0
          ? { ...l, lineStatus: "collected" as const, collectedAt: Date.now() }
          : { ...l, lineStatus: "ready" as const },
      ),
      status: "Ready" as const,
      qrUsed: false,
    };
    await repo.saveOrder(partial);
    const { evaluateScan } = await import("@/services/scan");
    expect(evaluateScan([partial], String(partial.number), partial.outletId).ok).toBe(true);
    const finished = await repo.confirmPickup(kitchen, partial.id);
    expect(finished.lines.every((l) => l.lineStatus === "collected")).toBe(true);
    expect(finished.status).toBe("Collected");
  });

  it("rejects historical completed checkoutKey at repository placeOrder", async () => {
    const { repo, paid } = await paidOrder();
    const key = paid.checkoutKey!;
    await repo.saveOrder({
      ...paid,
      status: "Collected",
      qrToken: "hist_tok",
      qrUsed: true,
    });
    const guest = await repo.identifyCustomer({ name: "Kitchen Guest", phone: "919911223344" });
    const auth = {
      kind: "customer" as const,
      phone: guest.phone,
      customerName: guest.name,
      credentialVersion: guest.credentialVersion ?? 1,
    };
    await expect(
      repo.placeOrder(auth, {
        payment: "online",
        awaitPayment: true,
        name: "Kitchen Guest",
        cart: paid.lines.map((l) => ({ ...l, lineStatus: "queued" as const })),
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: key,
      }),
    ).rejects.toThrow(/already completed|new order/i);
  });
});
