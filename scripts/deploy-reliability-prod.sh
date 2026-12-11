#!/usr/bin/env bash
# Production deploy: reliability package + completed-order isolation / QR removal.
# Preserves DB, session key, Razorpay/Interakt env. Rebuilds web only.
# Usage (on VPS): DEPLOY_APPROVED=YES bash scripts/deploy-reliability-prod.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"

ROOT="${ROOT:-/home/grizzly/grizzly-pizzeria}"
cd "$ROOT"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="backups/reliability-${STAMP}"
ROLLBACK_TAG="grizzly-pizzeria:pre-reliability-${STAMP}"
mkdir -p "$BACKUP_DIR" backups
chmod 700 backups || true

echo "== preflight: refuse mock payments in production env =="
if grep -E '^[[:space:]]*GRIZZLY_MOCK_RAZORPAY=1' .env 2>/dev/null; then
  echo "FAIL: GRIZZLY_MOCK_RAZORPAY=1 must not be set in production .env" >&2
  exit 1
fi
if grep -E '^[[:space:]]*GRIZZLY_ALLOW_MOCK_RAZORPAY=1' .env 2>/dev/null; then
  echo "FAIL: GRIZZLY_ALLOW_MOCK_RAZORPAY=1 must not be set in production .env" >&2
  exit 1
fi
echo "ok mock flags absent from .env"

echo "== counts before =="
sqlite3 data/grizzly.db "SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'payments', COUNT(*) FROM payments UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items;" | tee "$BACKUP_DIR/counts-before.txt"

echo "== database backup =="
sqlite3 data/grizzly.db ".backup '$BACKUP_DIR/grizzly.db'"
sqlite3 "$BACKUP_DIR/grizzly.db" "PRAGMA integrity_check;" | tee "$BACKUP_DIR/integrity.txt"
grep -qi '^ok$' "$BACKUP_DIR/integrity.txt"
sha256sum data/grizzly.db "$BACKUP_DIR/grizzly.db" | tee "$BACKUP_DIR/sha256.txt"
chmod 600 "$BACKUP_DIR/grizzly.db" || true

if [[ -f data/session.key ]]; then
  cp -a data/session.key "$BACKUP_DIR/session.key.meta-only-copy" 2>/dev/null || true
  echo "session_key_bytes=$(wc -c < data/session.key | tr -d ' ')" | tee "$BACKUP_DIR/session-key-meta.txt"
fi

echo "== rollback image tag =="
RUNNING_IMAGE="$(docker inspect grizzly-pizzeria-web-1 --format '{{.Image}}' 2>/dev/null || true)"
if [[ -n "$RUNNING_IMAGE" ]]; then
  docker tag "$RUNNING_IMAGE" "$ROLLBACK_TAG"
  echo "ok rollback tag $ROLLBACK_TAG"
  echo "$ROLLBACK_TAG" > "$BACKUP_DIR/rollback-image.txt"
else
  echo "WARN: could not inspect running web image" >&2
fi

# Preserve env fingerprint for payment/host keys (do not rewrite .env in this deploy).
ENV_FINGER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV|INTERAKT_)' .env 2>/dev/null | sha256sum | awk '{print $1}')"
echo "env_finger=$ENV_FINGER" | tee "$BACKUP_DIR/env-finger.txt"

echo "== rebuild web (compose) =="
docker compose build web
docker compose up -d --no-deps --force-recreate web

echo "== wait for health =="
ok=0
for i in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  if [[ "$code" == "200" ]]; then ok=1; break; fi
  sleep 2
done
if [[ "$ok" != "1" ]]; then
  echo "FAIL: local health check did not return 200" >&2
  exit 1
fi

echo "== public health =="
curl -s -o /dev/null -w "home=%{http_code}\n" https://thegrizzlypizzeria.com/ || true

echo "== counts after (must not shrink) =="
sqlite3 data/grizzly.db "SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'payments', COUNT(*) FROM payments UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items;" | tee "$BACKUP_DIR/counts-after.txt"

echo "== runtime mock/payment guards =="
docker compose exec -T web node -e '
const env = process.env;
const forbidden = env.GRIZZLY_MOCK_RAZORPAY === "1" || env.GRIZZLY_ALLOW_MOCK_RAZORPAY === "1";
console.log(JSON.stringify({
  NODE_ENV: env.NODE_ENV || null,
  RAZORPAY_MODE: env.RAZORPAY_MODE || null,
  GRIZZLY_MOCK_RAZORPAY: env.GRIZZLY_MOCK_RAZORPAY || null,
  GRIZZLY_ALLOW_MOCK_RAZORPAY: env.GRIZZLY_ALLOW_MOCK_RAZORPAY || null,
  mockForbiddenInEnv: forbidden,
  keyPrefix: (env.RAZORPAY_KEY_ID || "").slice(0, 8) || null,
}, null, 2));
if (forbidden) process.exit(2);
'

echo "== bundle markers (isolation + QR phase) =="
docker compose exec -T web sh -lc '
  grep -R -l "collectionTicketPhase\|isCollectionComplete\|preferOrder\|GRIZZLY_MOCK_RAZORPAY is forbidden" /app/.output 2>/dev/null | head -5 || true
  grep -R -c "collectionTicketPhase" /app/.output 2>/dev/null | head -3 || true
'

ENV_FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV|INTERAKT_)' .env 2>/dev/null | sha256sum | awk '{print $1}')"
if [[ "$ENV_FINGER" != "$ENV_FINGER_AFTER" ]]; then
  echo "FAIL: .env payment/Interakt fingerprint changed during deploy" >&2
  exit 1
fi

echo "DEPLOY_OK stamp=$STAMP backup=$BACKUP_DIR rollback=$ROLLBACK_TAG"
