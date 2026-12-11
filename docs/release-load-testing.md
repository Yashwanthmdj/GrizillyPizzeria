# Mandatory isolated load testing (release gate)

Critical correctness failures **block deployment**.  
**Never** run heavy load against live production. **Never** initiate real charges.

## Tiers

| Concurrent active users | Harness | Blocking (correctness) | Reported (performance) |
|-------------------------|---------|------------------------|------------------------|
| 100 | `staging-ops-load.ts` via `release-load-gate.mjs` | 0 duplicate orders; error rate &lt; 1%; unique ids match placed | place/accept/sync p95 + RSS |
| 200 | same | same | same |
| 300 | same | same | same |

Critical correctness failures **block** deploy. Latency misses are recorded and must be reviewed, but alone they do not override a clean correctness result on an isolated laptop/VPS size mismatch.

Additional isolated probes (non-production base URL only):

- `npm run staging:loadtest -- --base http://127.0.0.1:3100 --users 100`
- `scripts/staging-http-load.mjs` — HTTP latency / error rates
- `scripts/staging-browser-network.mjs` — slow / unstable network browser conditions
- `scripts/staging-duplicate-retry-probe.ts` — payment/order idempotency under retries

## Local release gate (smoke)

```bash
node scripts/release-load-gate.mjs
node scripts/release-load-gate.mjs --seconds 40 --tiers 100,200,300
```

Reports land in `staging/reports/release-gate/`. Exit code `2` = **block deploy** (correctness only).

## Sustained + mobile network chaos (mandatory readiness)

```bash
npm run test:sustained-load
# equivalent:
node scripts/release-sustained-load.mjs --seconds 900 --tiers 100,200,300
```

Uses `--network-chaos` (delay / disconnect / reconnect). Reports in `staging/reports/sustained-load/`.  
Also see `scripts/staging-browser-network.mjs` for HTTP/SSE slow-network probes against an isolated staging URL.

## What is measured

- Response-time percentiles (place, accept, status, browse, sync)
- Error rate and sample messages
- Duplicate order ids / payment consistency targets
- SQLite / process memory (RSS/heap) samples
- Sync bus catch-up timeouts

## Production rule

Load gates run on **isolated** data directories (`GRIZZLY_DATA_DIR` under `staging/load-runs`).  
Production URLs and live Razorpay keys are refused by harness guards.
