# Grizzly Pizzeria — Production Incident Registry

Permanent registry of confirmed production incidents and their fixes.  
Update this file whenever a real customer-facing defect is confirmed.  
Synthetic fixtures only in automated tests — never replay live customer PII.

| ID | When (approx) | Symptom | Root cause | Permanent fix | Regression coverage | Status |
|----|---------------|---------|------------|---------------|---------------------|--------|
| INC-587 | 2026-12-06 order `#587`; customer reopen ~2026-12-10 | Returning customer Pay Online redirected to historical **Collected** order instead of a new checkout | Content-hash / stale `checkoutKey` + `alreadyPaid` short-circuit reopened a paid Collected ticket | Server rejects completed/Collected/QR-issued keys; fingerprint reuse limited to **PENDING**; client rotates attempt key on “already completed”; repo `placeOrderUnlocked` refuses terminal keys | `src/data/checkout-paid-reuse.test.ts` (synthetic `#587`-shaped keys); related idempotency/kitchen suites | **Fixed in production** (checkout + ops-lifecycle deploys) |
| INC-QR-LIFECYCLE | Pre-2026-12-11 | Risk of QR visibility / kitchen stage skip / unpaid confirm paths | UI showed QR when token present; `setLineReady` could advance stages; unused `placeOrder` RPC | Collection QR gated; Ready-only online handover; mandatory Accept→Preparing→Ready actions; `placeOrder` RPC disabled; deploy approval gates | `collection-qr`, `scan`, `kitchen-lifecycle`, `place-order-rpc-disabled`, dip appearance, deploy-gate script | **Fixed in production** (`ops-lifecycle-20261211T063138Z`) |
| INC-DIP-SWAP | 2026-12-10 | Ranch/Marinara visual swap risk | Asset assignment | Correct creamy white Ranch + tomato red Marinara assets + pixel regression | `src/services/dip-appearance.test.ts` | **Fixed in production** |
| REL-2026-12-11 | 2026-12-11 (audit) | Lifetime CX risk: missing automated browser coverage, no always-on anomaly watch, checkout attempt lost on refresh, no mandatory 100/200/300 load gate | Gaps identified in production reliability audit (no new open DB anomaly at audit time) | Local safeguards: Playwright e2e harness + `reliability-flows`; checkout-attempt persistence; fail-closed mock Razorpay; read-only `ops-monitor`/`ops-notify` + heartbeat + critical dedupe bypass; Telegram prepare-only; sustained 15m×100/200/300 + network chaos; CX error copy. **Not production-activated** until explicit deploy approval | `checkout-attempt`, `checkout-persistence-*`, `reliability-flows`, `e2e/reliability.spec.ts`, mock isolation tests, `docs/production-readiness-2026-12-11.md` | **Verified locally — awaiting production deploy approval** |
| INV-COMPLETE-ISO | 2026-12-11 | Risk: Collected order still showed “QR on its way”; stale Ready+QR sync could outrank Collected | Ticket UI fell through to awaiting_ready after collect; `preferOrder` timestamp could prefer stale Ready | `collectionTicketPhase` removes QR section after collect; `preferOrder` keeps Collected/`qrUsed` over Ready+QR; permanent ops §8b; `order-completion-isolation` regression | `order-completion-isolation`, `collection-qr`, `optimistic` preferOrder | **Fixed locally — awaiting production deploy approval** |

## How to add an incident

1. Confirm with sanitized evidence (order number ok; no phones/secrets).
2. Capture root cause in code terms.
3. Ship server-side fix + automated regression (synthetic data).
4. Add a row here before requesting production deploy.
5. Mark status Fixed only after production verification.
