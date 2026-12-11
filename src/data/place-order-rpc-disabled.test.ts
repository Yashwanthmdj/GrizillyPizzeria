import { describe, expect, it } from "vitest";

describe("unused placeOrder RPC is disabled", () => {
  it("client api.placeOrder refuses unpaid confirmation shortcuts", async () => {
    const { placeOrder } = await import("@/services/api");
    await expect(
      placeOrder({ payment: "online", name: "Nope" }),
    ).rejects.toThrow(/disabled|Pay Online|Razorpay/i);
  });

  it("repo placeOrder without awaitPayment refuses confirmation", async () => {
    const repo = await import("./repo");
    await expect(
      repo.placeOrder(
        {
          kind: "customer",
          phone: "919900000099",
          customerName: "X",
          credentialVersion: 1,
        },
        {
          payment: "online",
          name: "X",
          cart: [],
          outletId: "o1",
          redeemStepId: null,
          couponCode: null,
        },
      ),
    ).rejects.toThrow(/Razorpay verifies|awaitPayment|confirmed only after/i);
  });
});
