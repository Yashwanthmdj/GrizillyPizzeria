#!/usr/bin/env bash
# Copies scripts into the live web container and runs contact sync against prod.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria
docker compose cp /tmp/probe-contacts-api.mjs web:/app/scripts/probe-contacts-api.mjs
docker compose cp /tmp/interakt-contact-sync-five.mjs web:/app/scripts/interakt-contact-sync-five.mjs
echo "== PROBE =="
docker compose exec -T web node /app/scripts/probe-contacts-api.mjs
echo "== SYNC FIVE =="
docker compose exec -T web node /app/scripts/interakt-contact-sync-five.mjs
echo "== QUEUE =="
sqlite3 -header -column data/grizzly.db <<'SQL'
SELECT
  substr(phone, -4) AS last4,
  status,
  attempts,
  datetime(COALESCE(last_synced_at, 0) / 1000, 'unixepoch') AS synced_utc
FROM interakt_contact_sync
ORDER BY phone;
SQL
echo "== PAYLOADS =="
sqlite3 data/grizzly.db <<'SQL'
SELECT substr(phone, -4) || ' | ' || payload
FROM interakt_contact_sync
ORDER BY phone;
SQL
echo "== FLAGS =="
docker compose exec -T web node -e 'console.log(JSON.stringify({ORDER_CONFIRMATION_APPROVED:process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED,CONTACT_SYNC_ENABLED:process.env.INTERAKT_CONTACT_SYNC_ENABLED,CONTACT_SYNC_ALLOW_ALL:process.env.INTERAKT_CONTACT_SYNC_ALLOW_ALL,ALLOWLIST:process.env.INTERAKT_CONTACT_SYNC_ALLOWLIST,MARKETING:process.env.INTERAKT_MARKETING_APPROVED,LIVE_SEND:process.env.INTERAKT_LIVE_SEND},null,2))'
