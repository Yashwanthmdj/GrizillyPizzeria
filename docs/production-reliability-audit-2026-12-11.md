# Production Reliability Audit — 2026-12-11

**Scope:** Audit + documentation only. No production business-logic changes, no real payments, no WhatsApp sends, no additional deploys beyond the already-approved ops-lifecycle release.

**Sources:** Local source (post ops-lifecycle), sanitized production SQLite probes, response headers, runtime image tags, existing tests/staging harnesses.

---

## 1. Current production reliability assessment

**Overall:** Post–ops-lifecycle deploy, core payment/order integrity checks look **healthy**. The confirmed `#587` checkout-reuse class of failure is **closed** by server-side guards that are present in the running image. No live anomalies were found for paid↔order mismatch, unpaid QR issuance, or duplicate Razorpay payment IDs.

| Area | Assessment |
|------|------------|
| Payment ↔ order consistency (30d) | **Good** — 0 paid orders missing PAID payment rows; 0 PAID payments with unpaid orders |
| Unpaid online Ready/QR | **Good** — 0 rows |
| Duplicate `razorpay_payment_id` | **Good** — 0 |
| `#587` historical record | Intact Collected/PAID/`qrUsed` (not reopened by new checkout path) |
| Kitchen/QR server rules | Deployed markers present in runtime bundle |
| Observability | **Weak** — console logging only; no alerting |
| E2E browser automation | **Missing** |
| Load / multi-device proof | **Partial** — staging scripts exist; not a continuous gate |
| Cache / old-frontend | **Mostly OK** — hashed assets long-cached; HTML not year-cached in probe |

**Live snapshot (audit probe):** orders≈618, payments≈653, customers=549; last 14d payments PAID=499, PENDING=28, FAILED=22, UNPAID=19; stuck PENDING (>2h)=27 (consistent with abandoned checkouts, not confirmed defects).

**Running image:** `grizzly-pizzeria:latest` started 2026-12-11T06:33:54Z; rollback retained `pre-ops-lifecycle-20261211T063138Z`.

---

## 2. Confirmed remaining defects

**No new P0 confirmed customer defects** were evidenced in sanitized production data at audit time.

### Residual / operational findings (not the same as open #587)

| Finding | Class | Evidence | Notes |
|---------|-------|----------|-------|
| ~27 stuck PENDING payments (>2h, 14d) | Expected / monitor | SQL count | Abandoned or incomplete Razorpay attempts; not unpaid “confirmed” orders |
| `reportError` → `console.error` only | Gap | `src/lib/report-error.ts` | No paging/alerting |
| No Playwright/Cypress e2e suite | Gap | Repo search = 0 e2e specs | Staging browser/network scripts exist but are not CI deploy gates |
| Module-scoped `onlineCheckoutAttempt` key | Theoretical multi-tab | `src/services/api.ts` | Per-tab JS isolate usually OK; shared storage cart + two tabs can race — server still authoritative |
| Checkout attempt key not in `localStorage` | Theoretical refresh mid-pay | In-memory attempt + DB PENDING reuse by fingerprint | Refresh may mint new key; PENDING fingerprint reuse mitigates duplicate Razorpay orders |
| Docker log grep empty for 48h razorpay strings | Observability gap | Probe | May indicate low volume, log rotation, or limited capture — not proof of zero errors |
| Prod Ranch description text “Creamy cheese” | Non-critical product copy | Menu UI | Images/colors verified; description is DB content (do not change without approval) |

---

## 3. Yesterday’s checkout incident (#587) — residual risk

**Root cause (confirmed earlier):** stale/content-hash `checkoutKey` + overly broad `alreadyPaid` path returned a historical Collected paid order to a returning customer with an identical cart.

**Safeguards now in place:**
- Payments: `allowAlreadyPaidShortCircuit` only for recent **Placed** paid orders without QR; completed keys throw “already completed”.
- Fingerprint reuse: **PENDING only**.
- Client: rotate attempt key once on “already completed” without clearing login/`myOrders`.
- Repo: refuse placeOrder reuse for paid / Collected / `qrUsed` / QR-issued keys.
- Regression: `checkout-paid-reuse.test.ts` with synthetic `#587`-shaped keys.

**Residual risk rating:** **Low** for the exact reopen-to-Collected failure mode, assuming deployed code remains. Residual theoretical risks are multi-tab races, very old frontends that never rotate keys (server still rejects), and operator-facing confusion when “already completed” forces a retry (correct behaviour).

---

## 4. Existing safeguards and limitations

| Safeguard | Limitation |
|-----------|------------|
| SQLite write `serialize()` | Single-node; contention under extreme concurrency needs measured headroom |
| Razorpay verify + webhook settle + duplicate-capture plan | Depends on webhook secret/config health; client must still call confirm/resume on flaky networks |
| `confirmRazorpayPayment` after dismiss/fail UI | Helps recovery; not a full offline queue |
| SSE reconnect backoff tests | Tracking UX depends on client remaining open; limited offline proof |
| Deploy `DEPLOY_APPROVED=YES` gate | Ops discipline; does not replace regression gates |
| Staging load/duplicate probes (`scripts/staging-*`) | Not wired as mandatory pre-deploy CI |

---

## 5. Missing automated tests (priority)

1. **E2E browser:** returning customer identical cart → new unpaid checkout (synthetic); abandon payment → no QR; Ready-only QR; stage actions required.
2. **Multi-tab checkout** race (two Pay clicks / two keys).
3. **Payment recovery:** verify path after simulated disconnect post-capture.
4. **Stale client:** call checkout RPC with historical completed key without client rotate → server reject.
5. **Cache/version:** ensure HTML document is not immutable long-cache (header assertion in CI).
6. **Load:** periodic staging run of `staging-http-load` / `staging-ops-load` with recorded p95 — not against live.

---

## 6. Recommended monitoring and alerting (no paid purchase without approval)

Lightweight, privacy-safe options using existing stack:

1. **SQL health cron (5–15 min)** on VPS: anomaly counts from §1 queries → append sanitized file + optional local webhook/email if count > 0.
2. **Structured app metrics counters** (in-process): `checkout_start`, `checkout_reject_completed_key`, `payment_verify_ok/fail`, `duplicate_capture`, `qr_issue`, `illegal_transition` — emit to stdout JSON for Caddy/docker log ship later.
3. **Correlation id** per checkout attempt (`checkoutKey` already exists) — log only key suffix + order number, never phone/PAN.
4. **Alert rules (propose):** paid-without-order > 0; unpaid-with-QR > 0; verify failures spike; p95 API latency threshold; disk/SQLite lock errors.
5. Defer Sentry/Datadog until owner approves a paid/free-tier choice (`reportError` already stubbed).

---

## 7. Prioritized corrective action plan

| Priority | Action | Approval needed to implement? |
|----------|--------|-------------------------------|
| P0 | Keep permanent ops rule + incident registry updated every incident | Done this audit |
| P0 | Add e2e smoke for `#587` returning identical cart + payment abandon/QR gates | Yes (code) |
| P0 | Sanitized anomaly cron + alert path | Yes (ops/code) |
| P1 | Persist checkout attempt key across refresh in session storage (still server-validated) | Yes |
| P1 | Explicit HTML `Cache-Control: no-cache` (or short) at Caddy if missing under all paths | Yes |
| P1 | Wire staging load + duplicate probes into pre-deploy checklist | Yes |
| P2 | Multi-device manual matrix checklist (Android/iPhone × Chrome/Safari) | Process |
| P2 | Optional Sentry-free error digest from docker logs | Yes |

**Do not implement without explicit owner approval.**

---

## 8. Proposed measurable reliability targets

| Metric | Target (propose) | Measurement |
|--------|------------------|-------------|
| Paid order without PAID payment row | **0** | SQL cron |
| Unpaid online with QR / Ready kitchen progress | **0** | SQL cron |
| Duplicate Razorpay payment id rows | **0** | SQL |
| Checkout “reopen Collected” incidents | **0** | Incident registry + support |
| Payment verify success after customer completes Razorpay | **≥ 99.5%** of captured payments settle within 2 min | payments table + webhook |
| False “success” without server paid | **0** | Code + e2e |
| Critical regression suite | **100% pass** before deploy | CI / local gate |
| Staging load p95 checkout start | Track baseline; no live overload | staging harness |

---

## 9. Approved business invariants (summary)

Documented permanently in `.cursor/rules/grizzly-permanent-ops.mdc`:

1. One authoritative online flow ending in server-verified payment before kitchen/QR.
2. DB is source of truth for paid/status/QR.
3. No historical order as new checkout outcome; unique attempt keys; PENDING-only reuse.
4. Mandatory kitchen stages via authorized actions.
5. Collection only when paid + Ready + unused QR (online).
6. Counter workflow preserved separately.
7. Ranch creamy white / Marinara tomato red.
8. No deploy without backup, rollback tag, critical tests green, and explicit approval.
9. No real payments / marketing sends in automated tests.
10. Lifetime applicability — not a temporary project phase.
