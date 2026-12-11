#!/usr/bin/env bash
# Monitor WhatsApp order-confirmation outbox after a manual paid test order.
# Usage on VPS:
#   bash scripts/monitor-order-confirm.sh
#   bash scripts/monitor-order-confirm.sh <order_id_or_number>
set -euo pipefail
cd /home/grizzly/grizzly-pizzeria
FILTER="${1:-}"

echo "== recent order_confirmation outbox (phones masked) =="
sqlite3 -header -column data/grizzly.db "
SELECT
  id,
  idempotency_key,
  status,
  template_name,
  attempts,
  substr(phone,-4) AS phone_last4,
  datetime(created_at/1000, 'unixepoch') AS created_utc,
  datetime(COALESCE(sent_at,0)/1000, 'unixepoch') AS sent_utc,
  substr(COALESCE(last_error,''),1,80) AS last_error
FROM whatsapp_outbox
WHERE kind='order_confirmation'
  AND (
    '${FILTER}' = ''
    OR idempotency_key LIKE '%' || '${FILTER}' || '%'
    OR id LIKE '%' || '${FILTER}' || '%'
    OR CAST(json_extract(payload,'\$.orderNumber') AS TEXT) = '${FILTER}'
  )
ORDER BY created_at DESC
LIMIT 15;
"

echo
echo "== webhook delivery events (latest) =="
sqlite3 -header -column data/grizzly.db "
SELECT
  event_type,
  substr(COALESCE(provider_message_id,''),1,16) AS provider_id,
  datetime(received_at/1000, 'unixepoch') AS received_utc
FROM whatsapp_webhook_events
ORDER BY received_at DESC
LIMIT 15;
"

echo
echo "== runtime flags =="
docker compose exec -T web node -e '
const a=(process.env.INTERAKT_ORDER_CONFIRMATION_ALLOWLIST||"").replace(/\D/g,"");
const n=a.length===12&&a.startsWith("91")?a.slice(2):a;
console.log("APPROVED="+process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED);
console.log("ALLOWLIST_last4="+(n.slice(-4)||"none"));
console.log("LANG="+process.env.INTERAKT_ORDER_CONFIRMATION_LANG);
console.log("MARKETING="+process.env.INTERAKT_MARKETING_APPROVED);
console.log("LIVE_SEND="+process.env.INTERAKT_LIVE_SEND);
'
