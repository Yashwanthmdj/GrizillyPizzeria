#!/usr/bin/env bash
# One-shot: extract reliability tarball into production tree without touching .env/data.
set -euo pipefail
ROOT=/home/grizzly/grizzly-pizzeria
TGZ=/home/grizzly/grizzly-reliability-sync.tgz
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
STAGE="/home/grizzly/sync-staging-${STAMP}"

test -f "$TGZ"
test -d "$ROOT"
test -f "$ROOT/.env"
test -f "$ROOT/data/grizzly.db"

FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV|INTERAKT_)' "$ROOT/.env" | sha256sum | awk '{print $1}')"
echo "finger_before=$FINGER_BEFORE"

mkdir -p "$STAGE"
tar -xzf "$TGZ" -C "$STAGE"
test -f "$STAGE/scripts/deploy-reliability-prod.sh"
test -f "$STAGE/scripts/ops-monitor.mjs"

rsync -a \
  --exclude '.env' \
  --exclude 'data/' \
  --exclude 'backups/' \
  --exclude 'node_modules/' \
  --exclude 'ops-alerts/' \
  "$STAGE/" "$ROOT/"

test -f "$ROOT/.env"
test -f "$ROOT/data/grizzly.db"
FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV|INTERAKT_)' "$ROOT/.env" | sha256sum | awk '{print $1}')"
echo "finger_after=$FINGER_AFTER"
test "$FINGER_BEFORE" = "$FINGER_AFTER"

test -f "$ROOT/scripts/deploy-reliability-prod.sh"
test -f "$ROOT/scripts/ops-monitor.mjs"
test -f "$ROOT/src/routes/order.\$id.tsx"
echo "SYNC_OK stamp=$STAMP"
ls -la "$ROOT/src/data/order-completion-isolation.test.ts" 2>/dev/null || echo "WARN: isolation test missing (non-blocking for runtime)"
