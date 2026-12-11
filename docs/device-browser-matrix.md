# Browser & device verification matrix (P2)

Repeatable checklist for customer-facing reliability.  
Distinguish **actual device** verification from **browser simulation**.

## Simulation (automated / local)

| Surface | Method | Notes |
|---------|--------|-------|
| Desktop Chrome | Playwright `chromium` project (`e2e/reliability.spec.ts`) | Automated; synthetic payments |
| Checkout attempt persistence | Playwright refresh + multi-tab contexts | localStorage TTL + fingerprint rotate |
| Slow / unstable network | `scripts/staging-browser-network.mjs` | Simulation only |
| Old cached frontend | E2E “legacy key” scenario + Caddy hashed `/assets` policy | Simulation of stale `checkoutKey` |

Simulation **does not** prove iOS Safari gesture, Android WebView, or real camera QR scan behaviour.

## Actual device verification (manual, before major releases)

Mark each cell: Pass / Fail / N/A. Use a **test** Razorpay mode or kitchen-only path — never production live charges for exploratory clicks.

| Device / browser | New session | Returning session | Pay Online | Cancel / abandon | Refresh mid-checkout | Multi-tab | Collection QR | Counter order |
|------------------|-------------|-------------------|------------|------------------|----------------------|-----------|---------------|---------------|
| Android + Chrome | | | | | | | | |
| Android + Samsung Internet (if used) | | | | | | | | |
| iPhone + Safari | | | | | | | | |
| iPhone + Chrome (iOS) | | | | | | | | |
| Desktop Windows + Chrome | | | | | | | | |
| Desktop macOS + Safari | | | | | | | | |
| Desktop + Firefox (if supported) | | | | | | | | |

### Outdated cached frontend

| Check | Actual device | Simulation |
|-------|---------------|------------|
| Hard-reload after deploy still completes new checkout | ☐ | Playwright legacy-key + server reject |
| Stale content-hash / completed attempt cannot reopen Collected | ☐ | `#587` synthetic / e2e scenario |
| Cart + login survive soft refresh | ☐ | Session storage + identify flows |

## Sign-off

- Date:
- Build / commit:
- Tester:
- Blocking failures (if any):
