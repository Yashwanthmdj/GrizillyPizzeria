/** @vitest-environment jsdom */
/**
 * Safety proofs for checkout-attempt localStorage persistence.
 * Complements server #587 coverage in reliability-flows / checkout-paid-reuse.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  CHECKOUT_ATTEMPT_STORAGE_KEY,
  clearCheckoutAttempt,
  readCheckoutAttempt,
  resolveCheckoutAttempt,
  rotateCheckoutAttempt,
} from "./checkout-attempt";

function resetStore() {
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
}

describe("checkout persistence safety", () => {
  beforeEach(() => resetStore());

  it("does not let a stale completed key linger after successful payment clear", () => {
    const a = resolveCheckoutAttempt("fp_paid_cart");
    expect(readCheckoutAttempt()?.key).toBe(a.key);
    clearCheckoutAttempt();
    expect(readCheckoutAttempt()).toBeNull();
    expect(localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY)).toBeNull();
    const next = resolveCheckoutAttempt("fp_paid_cart");
    expect(next.key).not.toBe(a.key);
  });

  it("isolates fingerprints so two cart identities never share a key (no cross-customer reuse)", () => {
    const a = resolveCheckoutAttempt("fp_customer_a_cart");
    const b = resolveCheckoutAttempt("fp_customer_b_cart");
    expect(a.key).not.toBe(b.key);
    // Single localStorage slot: B overwrites A. Returning to A must not reuse B's key.
    const aAgain = resolveCheckoutAttempt("fp_customer_a_cart");
    expect(aAgain.key).not.toBe(b.key);
  });

  it("multi-tab refresh keeps one attempt; rotate after completed-key recovery", () => {
    const tab1 = resolveCheckoutAttempt("fp_tabs");
    const tab2 = resolveCheckoutAttempt("fp_tabs", Date.now(), null);
    expect(tab2.key).toBe(tab1.key);
    const afterPaid = rotateCheckoutAttempt("fp_tabs");
    expect(afterPaid.key).not.toBe(tab1.key);
    expect(resolveCheckoutAttempt("fp_tabs").key).toBe(afterPaid.key);
  });

  it("ignores malformed or foreign localStorage payloads", () => {
    localStorage.setItem(CHECKOUT_ATTEMPT_STORAGE_KEY, "{not-json");
    expect(readCheckoutAttempt()).toBeNull();
    localStorage.setItem(
      CHECKOUT_ATTEMPT_STORAGE_KEY,
      JSON.stringify({ fingerprint: "fp_x", key: "bad key!!", createdAt: Date.now() }),
    );
    expect(readCheckoutAttempt()).toBeNull();
  });

  it("cart change rotates attempt so historical purchase fingerprints cannot silently resume", () => {
    const first = resolveCheckoutAttempt("fp_margherita");
    const second = resolveCheckoutAttempt("fp_margherita_extra_cheese");
    expect(second.key).not.toBe(first.key);
  });
});
