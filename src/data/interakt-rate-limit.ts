/**
 * Shared Interakt public-API rate limiters.
 * Contact sync and marketing share the Growth 300/min budget; transactional
 * order confirmations use sendTemplate's own retry/backoff and are prioritized
 * by keeping marketing at a lower dedicated ceiling.
 */
import { interaktConfig } from "./interakt";

let lastContactSlotAt = 0;
let contactChain: Promise<void> = Promise.resolve();
let lastMarketingSlotAt = 0;
let marketingChain: Promise<void> = Promise.resolve();

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function envMax(name: string, fallback: number) {
  const n = Number(process.env[name] ?? fallback);
  return Math.max(10, Math.min(200, Number.isFinite(n) ? n : fallback));
}

/** Acquire the next contact-sync API slot (serialized + paced). */
export function awaitContactSyncRateSlot(): Promise<void> {
  const run = contactChain.then(async () => {
    const cfg = interaktConfig();
    const minGapMs = Math.ceil(60_000 / Math.max(1, cfg.contactSyncMaxPerMinute));
    const wait = Math.max(0, lastContactSlotAt + minGapMs - Date.now());
    if (wait > 0) await sleep(wait);
    lastContactSlotAt = Date.now();
  });
  contactChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Marketing/campaign template sends — capped lower than contact sync to leave room for order confirmations. */
export function awaitMarketingSendRateSlot(): Promise<void> {
  const run = marketingChain.then(async () => {
    const maxPerMin = envMax("INTERAKT_MARKETING_MAX_PER_MINUTE", 60);
    const minGapMs = Math.ceil(60_000 / maxPerMin);
    const wait = Math.max(0, lastMarketingSlotAt + minGapMs - Date.now());
    if (wait > 0) await sleep(wait);
    lastMarketingSlotAt = Date.now();
  });
  marketingChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function resetContactSyncRateLimitForTests() {
  lastContactSlotAt = 0;
  contactChain = Promise.resolve();
  lastMarketingSlotAt = 0;
  marketingChain = Promise.resolve();
}
