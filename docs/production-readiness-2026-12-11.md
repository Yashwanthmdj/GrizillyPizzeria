# Production readiness verification — 2026-12-11 (local only)

Local implementation and testing only. **No production deploy, cron, live Telegram, or real charges.**

## 1. Sustained traffic + low-network

Harness: `npm run test:sustained-load` → `scripts/release-sustained-load.mjs`  
Flags: `--seconds 900` (15 min), `--tiers 100,200,300`, `--network-chaos` (mobile delay / disconnect / reconnect).

| Metric | Captured |
|--------|----------|
| Latency | p50 / p95 / p99 for place, accept, browse, sync |
| Errors | application error rate (simulated disconnects counted separately) |
| Correctness | duplicate order ids, unique-id match |
| Resources | RSS / heap samples during run |

### Measured sustained results (15 min/tier + network chaos, isolated laptop)

| Users | Dur (s) | Dup | Err rate | Net disconnects | place p50/p95/p99 (ms) | accept p50/p95/p99 (ms) | browse p95 | RSS max |
|------:|--------:|----:|---------:|----------------:|------------------------:|-------------------------:|-----------:|--------:|
| 100 | 913.8 | 0 | 0 | 580 | 299 / 608 / 756 | 154 / 306 / 434 | 71 | 253 MB |
| 200 | 945.6 | 0 | 0 | 600 | 265 / 590 / 759 | 142 / 307 / 409 | 65 | 250 MB |
| 300 | 949.2 | 0 | 0 | 544 | 308 / 674 / 892 | 159 / 348 / 591 | 77 | 261 MB |

Correctness gate: **passed** (`blocked: false`). Application error rate 0; simulated mobile disconnects recovered/counted separately.

**Latency investigation (500 ms place/accept target):**  
Place p95 remains ~590–674 ms under chaos — SQLite `serialize` write lock + intentional network delays, **not** payment integrity shortcuts. Accept p95 stays ≤348 ms through 300 users. Short burst runs earlier looked worse (~1.1–1.8 s) because of burst contention without steady pacing. Do **not** weaken idempotency or verification for speed. Production mitigation (owner-approved later): VPS capacity, keep serialize, monitor p95 — not mock payments.

## 2. Checkout persistence safety

Verified:

- Client: `checkout-persistence-safety.test.ts` (stale clear, fingerprint isolation, multi-tab, malformed payload, cart change rotate).
- Server: `checkout-persistence-server-safety.test.ts` — **#587 synthetic Collected key permanently rejected**; fresh key new order; cross-customer key rejection; post-pay new key is new purchase.
- Cart/login: checkout/session localStorage unchanged by attempt clear; recovery messages preserve cart.

## 3. Mock payment isolation (fail-closed)

- `mockRazorpayEnabled()` throws if `GRIZZLY_MOCK_RAZORPAY=1` under production payment runtime (`NODE_ENV=production` without allow-list, live mode, or live key).
- `assertRealProviderIds` rejects `order_mock*` / `pay_e2e_*` when settling outside an allowed mock session.
- Covered by `razorpay.test.ts` mock isolation suite.

## 4. Monitoring reliability

- Read-only SQL + host samples; never mutates orders/payments.
- Heartbeat: `ops-alerts/heartbeat.json` + `ops-heartbeat-watch.mjs`.
- Dedupe: 60 min cooldown, but **critical findings with new samples or higher counts bypass** (`ops-dedupe.mjs`).
- PII: ids only in alerts.
- Telegram: prepare-only via `OWNER_TELEGRAM_PREPARE_ONLY=1` → writes `telegram-outbox.json`, **no live send** until owner approves.

## 5. Customer experience

- `customerFacingError` + checkout/order wiring: interrupted connection and uncertain payment copy never claim paid/QR success; verify-before-retry retained.

## 6. Final verification checklist

Run locally before requesting deploy:

```bash
npx vitest run --testTimeout=30000
npm run test:e2e
npm run test:e2e:api
npx tsc --noEmit
npm run build
npm run test:sustained-load
node scripts/ops-dedupe.test.mjs
```

Await **explicit production deployment approval** before VPS deploy / cron / live notify.
