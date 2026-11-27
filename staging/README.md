# Staging load-test environment

Prepared for concurrency tiers **50 / 100 / 200 / 300** active customers.

## Safety
- Isolated `GRIZZLY_DATA_DIR` under `staging/data`
- Do not modify the live VPS DB or Caddy config from this folder
- Do not run real payments

## Quick start
```bash
node scripts/staging-prepare.mjs
cp staging/.env.staging.example staging/.env
# edit staging/.env
npm run build
# PowerShell:
$env:GRIZZLY_DATA_DIR="$(Resolve-Path ./staging/data)"
$env:PORT="3100"
node .output/server/index.mjs
```

## Load tiers
Use `scripts/loadtest-harness.mjs` against the staging URL only.

{
  "purpose": "Isolated staging for 50/100/200/300 concurrent customer load tests",
  "dataDir": "C:\\Users\\Hp\\OneDrive\\Desktop\\Grizzly\\GrizillyPizzeria\\staging\\data",
  "dbCopied": true,
  "nextSteps": [
    "Copy staging/.env.staging.example → staging/.env and fill staff/test secrets",
    "Build: npm run build",
    "Run: GRIZZLY_DATA_DIR=<staging/data> PORT=3100 node .output/server/index.mjs",
    "Optional proxy: caddy run --config ops/Caddyfile.staging.example",
    "Load harness: node scripts/loadtest-harness.mjs --base http://127.0.0.1:3100 --users 50",
    "Escalate users 50 → 100 → 200 → 300 only after prior tier is stable"
  ],
  "safety": [
    "Do not use production DB path",
    "Do not enable live Razorpay keys",
    "Do not point Caddy at the live site address"
  ]
}
