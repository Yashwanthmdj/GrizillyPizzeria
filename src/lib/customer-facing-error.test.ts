import { describe, expect, it } from "vitest";
import { customerFacingError } from "./customer-facing-error";

describe("customerFacingError", () => {
  it("explains interrupted connectivity without claiming payment success", () => {
    const msg = customerFacingError(new Error("Failed to fetch"));
    expect(msg).toMatch(/Connection was interrupted/i);
    expect(msg).not.toMatch(/is paid|payment succeeded|order is ready|collection QR/i);
  });

  it("explains uncertain verification without asking for a duplicate charge", () => {
    const msg = customerFacingError(new Error("Could not confirm the payment with Razorpay. Try again."));
    expect(msg).toMatch(/not confirm|wait/i);
    expect(msg).toMatch(/not be asked to pay twice|before trying again/i);
  });

  it("keeps short business errors", () => {
    expect(customerFacingError(new Error("This outlet isn't taking orders right now."))).toMatch(
      /isn't taking orders/i,
    );
  });
});
