/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHECKOUT_ATTEMPT_STORAGE_KEY,
  CHECKOUT_ATTEMPT_TTL_MS,
  clearCheckoutAttempt,
  readCheckoutAttempt,
  resolveCheckoutAttempt,
  rotateCheckoutAttempt,
  writeCheckoutAttempt,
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

describe("checkout attempt persistence", () => {
  beforeEach(() => {
    resetStore();
  });
  afterEach(() => {
    resetStore();
  });

  it("reuses the same key across refresh for the same fingerprint", () => {
    const a = resolveCheckoutAttempt("fp_cart_a");
    const b = resolveCheckoutAttempt("fp_cart_a");
    expect(b.key).toBe(a.key);
    expect(readCheckoutAttempt()?.key).toBe(a.key);
  });

  it("issues a new key when the cart fingerprint changes", () => {
    const a = resolveCheckoutAttempt("fp_cart_a");
    const b = resolveCheckoutAttempt("fp_cart_b");
    expect(b.key).not.toBe(a.key);
  });

  it("expires stale identities after TTL", () => {
    const now = 1_700_000_000_000;
    writeCheckoutAttempt({
      fingerprint: "fp_old",
      key: "chk_stale_attempt_key_01",
      createdAt: now - CHECKOUT_ATTEMPT_TTL_MS - 1,
    });
    expect(readCheckoutAttempt(now)).toBeNull();
    const next = resolveCheckoutAttempt("fp_old", now);
    expect(next.key).not.toBe("chk_stale_attempt_key_01");
  });

  it("rotate forces a new key for the same fingerprint", () => {
    const a = resolveCheckoutAttempt("fp_same");
    const b = rotateCheckoutAttempt("fp_same");
    expect(b.key).not.toBe(a.key);
    expect(localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY)).toContain(b.key);
  });

  it("clear removes persisted identity after paid checkout", () => {
    resolveCheckoutAttempt("fp_paid");
    clearCheckoutAttempt();
    expect(readCheckoutAttempt()).toBeNull();
  });
});
