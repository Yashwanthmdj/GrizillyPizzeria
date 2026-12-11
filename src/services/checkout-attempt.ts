/**
 * Persist online checkout attempt identity across refresh and tabs.
 * Server remains authoritative: completed keys are rejected and rotated.
 */
import { uid } from "@/lib/id";

export const CHECKOUT_ATTEMPT_STORAGE_KEY = "grizzly_checkout_attempt_v1";

/** Align with payments REUSE_MS — do not keep stale identities forever. */
export const CHECKOUT_ATTEMPT_TTL_MS = 2 * 60 * 60 * 1000;

export type CheckoutAttemptRecord = {
  fingerprint: string;
  key: string;
  createdAt: number;
};

function newKey() {
  return `chk_${uid()}${uid()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readCheckoutAttempt(now = Date.now()): CheckoutAttemptRecord | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CheckoutAttemptRecord;
    if (!parsed?.fingerprint || !parsed?.key || !Number.isFinite(parsed.createdAt)) return null;
    if (now - parsed.createdAt > CHECKOUT_ATTEMPT_TTL_MS) {
      store.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
      return null;
    }
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(parsed.key)) {
      store.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeCheckoutAttempt(record: CheckoutAttemptRecord) {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(CHECKOUT_ATTEMPT_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* private mode / quota */
  }
}

export function clearCheckoutAttempt() {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Same cart fingerprint → same attempt key (refresh + multi-tab).
 * Cart change or TTL expiry → new key (never silently reuse across purchases).
 */
export function resolveCheckoutAttempt(
  fingerprint: string,
  now = Date.now(),
  memory: CheckoutAttemptRecord | null = null,
): CheckoutAttemptRecord {
  const fromStore = readCheckoutAttempt(now);
  const candidate = memory && memory.fingerprint === fingerprint ? memory : null;
  const stored = fromStore && fromStore.fingerprint === fingerprint ? fromStore : null;
  const keep = stored ?? candidate;
  if (keep && keep.fingerprint === fingerprint && now - keep.createdAt <= CHECKOUT_ATTEMPT_TTL_MS) {
    if (!stored) writeCheckoutAttempt(keep);
    return keep;
  }
  const next: CheckoutAttemptRecord = {
    fingerprint,
    key: newKey(),
    createdAt: now,
  };
  writeCheckoutAttempt(next);
  return next;
}

/** Force a new attempt (after completed-key rejection or intentional new purchase). */
export function rotateCheckoutAttempt(fingerprint: string, now = Date.now()): CheckoutAttemptRecord {
  const next: CheckoutAttemptRecord = {
    fingerprint,
    key: newKey(),
    createdAt: now,
  };
  writeCheckoutAttempt(next);
  return next;
}
