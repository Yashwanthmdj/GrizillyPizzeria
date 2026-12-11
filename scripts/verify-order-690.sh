#!/usr/bin/env bash
# One-shot verification for controlled WhatsApp confirmation test (order #690).
# Read-only except when DISABLE_APPROVED=1 (upserts APPROVED=false + recreate web).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Recreate/env mutation path requires explicit approval (same gate as deploys).
if [[ "${DISABLE_APPROVED:-}" == "1" ]]; then
  # shellcheck source=require-deploy-approval.sh
  source "$SCRIPT_DIR/require-deploy-approval.sh"
fi
cd /home/grizzly/grizzly-pizzeria
DB=data/grizzly.db
ORDER_NUM=690

echo "== 1) Order #$ORDER_NUM =="
sqlite3 -header -column "$DB" "
SELECT
  id,
  number,
  outlet_id,
  status,
  substr(replace(replace(phone,'+',''),' ',''),-4) AS phone_last4,
  json_extract(data,'\$.customerName') AS customer_name,
  json_extract(data,'\$.bill.total') AS bill_total,
  json_extract(data,'\$.payment.status') AS payment_status_json,
  datetime(created_at/1000,'unixepoch') AS created_utc
FROM orders
WHERE number = $ORDER_NUM;
"

ORDER_ID="$(sqlite3 "$DB" "SELECT id FROM orders WHERE number = $ORDER_NUM LIMIT 1;")"
if [[ -z "$ORDER_ID" ]]; then
  echo "FAIL: order #$ORDER_NUM not found"
  exit 1
fi
echo "ORDER_ID=$ORDER_ID"

echo
echo "== 1b) Payments for order =="
sqlite3 -header -column "$DB" "
SELECT
  id,
  status,
  amount_paise,
  currency,
  method,
  CASE WHEN razorpay_order_id IS NOT NULL AND razorpay_order_id != '' THEN 1 ELSE 0 END AS has_rz_order,
  CASE WHEN razorpay_payment_id IS NOT NULL AND razorpay_payment_id != '' THEN 1 ELSE 0 END AS has_rz_payment,
  datetime(created_at/1000,'unixepoch') AS created_utc,
  datetime(COALESCE(paid_at,0)/1000,'unixepoch') AS paid_utc,
  substr(COALESCE(error,''),1,80) AS erro
FROM payments
WHERE order_id = '$ORDER_ID'
ORDER BY created_at;
"

PAID_COUNT="$(sqlite3 "$DB" "SELECT COUNT(*) FROM payments WHERE order_id='$ORDER_ID' AND status IN ('paid','captured','verified');")"
echo "PAID_LIKE_ROWS=$PAID_COUNT"

echo
echo "== 2) Visibility / persistence =="
sqlite3 -header -column "$DB" "
SELECT number, status, outlet_id,
  substr(replace(replace(phone,'+',''),' ',''),-4) AS phone_last4
FROM orders WHERE number = $ORDER_NUM;
"
echo "OK persisted (customer dashboard uses phone+orders; kitchen uses outlet orders)"

echo
echo "== 3) Outbox order_confirmation for this order =="
sqlite3 -header -column "$DB" "
SELECT
  id,
  idempotency_key,
  status,
  template_name,
  attempts,
  substr(phone,-4) AS phone_last4,
  substr(COALESCE(provider_message_id,''),1,24) AS provider_message_id,
  datetime(created_at/1000,'unixepoch') AS created_utc,
  datetime(COALESCE(sent_at,0)/1000,'unixepoch') AS sent_utc,
  substr(COALESCE(last_error,''),1,100) AS last_erro
FROM whatsapp_outbox
WHERE kind='order_confirmation'
  AND (
    idempotency_key = 'order_confirm:$ORDER_ID'
    OR idempotency_key LIKE '%$ORDER_ID%'
    OR CAST(json_extract(payload,'\$.orderNumber') AS TEXT) = '$ORDER_NUM'
    OR CAST(json_extract(payload,'\$.order_number') AS TEXT) = '$ORDER_NUM'
  )
ORDER BY created_at;
"

OUTBOX_COUNT="$(sqlite3 "$DB" "
SELECT COUNT(*) FROM whatsapp_outbox
WHERE kind='order_confirmation'
  AND (
    idempotency_key = 'order_confirm:$ORDER_ID'
    OR idempotency_key LIKE '%$ORDER_ID%'
    OR CAST(json_extract(payload,'\$.orderNumber') AS TEXT) = '$ORDER_NUM'
    OR CAST(json_extract(payload,'\$.order_number') AS TEXT) = '$ORDER_NUM'
  );
")"
echo "OUTBOX_COUNT=$OUTBOX_COUNT"

PROVIDER_ID="$(sqlite3 "$DB" "
SELECT provider_message_id FROM whatsapp_outbox
WHERE kind='order_confirmation'
  AND idempotency_key = 'order_confirm:$ORDER_ID'
LIMIT 1;
")"
echo "PROVIDER_MESSAGE_ID=${PROVIDER_ID:-none}"

echo
echo "== 4) Webhook events for this provider message =="
if [[ -n "${PROVIDER_ID:-}" ]]; then
  sqlite3 -header -column "$DB" "
  SELECT
    event_type,
    substr(provider_message_id,1,24) AS provider_id,
    datetime(received_at/1000,'unixepoch') AS received_utc
  FROM whatsapp_webhook_events
  WHERE provider_message_id = '$PROVIDER_ID'
  ORDER BY received_at;
  "
  WEBHOOK_COUNT="$(sqlite3 "$DB" "SELECT COUNT(*) FROM whatsapp_webhook_events WHERE provider_message_id='$PROVIDER_ID';")"
  echo "WEBHOOK_COUNT=$WEBHOOK_COUNT"
else
  echo "No provider_message_id on outbox row; showing latest webhook events:"
  sqlite3 -header -column "$DB" "
  SELECT event_type, substr(COALESCE(provider_message_id,''),1,24) AS provider_id,
    datetime(received_at/1000,'unixepoch') AS received_utc
  FROM whatsapp_webhook_events ORDER BY received_at DESC LIMIT 20;
  "
fi

echo
echo "== 5) Duplicates / failures / recent errors =="
sqlite3 -header -column "$DB" "
SELECT status, COUNT(*) AS n
FROM whatsapp_outbox
WHERE kind='order_confirmation'
GROUP BY status;
"
echo "-- failed/skipped recent order_confirmation --"
sqlite3 -header -column "$DB" "
SELECT id, status, attempts, substr(phone,-4) AS phone_last4,
  substr(COALESCE(last_error,''),1,120) AS last_error,
  datetime(created_at/1000,'unixepoch') AS created_utc
FROM whatsapp_outbox
WHERE kind='order_confirmation' AND status IN ('failed','skipped','error')
ORDER BY created_at DESC LIMIT 10;
"
echo "-- duplicate idempotency keys (should be empty) --"
sqlite3 -header -column "$DB" "
SELECT idempotency_key, COUNT(*) AS n
FROM whatsapp_outbox
WHERE kind='order_confirmation'
GROUP BY idempotency_key
HAVING n > 1;
"
echo "-- recent web error log lines (masked) --"
docker compose logs --tail=200 web 2>/dev/null | grep -iE 'interakt|whatsapp|outbox|order_confirm|error' | grep -viE 'secret|api.?key|authorization' | tail -40 || true

echo
echo "== runtime flags BEFORE any change =="
docker compose exec -T web node -e '
const mask=(v)=>{const d=String(v||"").replace(/\D/g,"");return d?("***"+d.slice(-4)):"(empty)"};
console.log("INTERAKT_ORDER_CONFIRMATION_APPROVED="+process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED);
console.log("INTERAKT_MARKETING_APPROVED="+process.env.INTERAKT_MARKETING_APPROVED);
console.log("INTERAKT_LIVE_SEND="+process.env.INTERAKT_LIVE_SEND);
console.log("INTERAKT_ENABLED="+process.env.INTERAKT_ENABLED);
console.log("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST="+mask(process.env.INTERAKT_ORDER_CONFIRMATION_ALLOWLIST));
console.log("INTERAKT_OTP_TEMPLATE="+process.env.INTERAKT_OTP_TEMPLATE);
'

if [[ "${DISABLE_APPROVED:-0}" != "1" ]]; then
  echo
  echo "Verification only complete. Set DISABLE_APPROVED=1 to flip APPROVED=false and recreate web."
  exit 0
fi

echo
echo "== 6) Disable INTERAKT_ORDER_CONFIRMATION_APPROVED (preserve allowlist) =="
# Snapshot allowlist + non-Interakt fingerprint
ALLOWLIST_BEFORE="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_ALLOWLIST=' .env | head -1 || true)"
FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
APPROVED_BEFORE="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"
echo "APPROVED_BEFORE=$APPROVED_BEFORE"
echo "ALLOWLIST_present=$([[ -n \"$ALLOWLIST_BEFORE\" ]] && echo yes || echo no)"

TMP="$(mktemp)"
awk '
  BEGIN { done=0 }
  $0 ~ /^INTERAKT_ORDER_CONFIRMATION_APPROVED=/ {
    print "INTERAKT_ORDER_CONFIRMATION_APPROVED=false"
    done=1
    next
  }
  { print }
  END {
    if (!done) print "INTERAKT_ORDER_CONFIRMATION_APPROVED=false"
  }
' .env > "$TMP"
mv "$TMP" .env
chmod 600 .env || true

ALLOWLIST_AFTER="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_ALLOWLIST=' .env | head -1 || true)"
FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
APPROVED_AFTER="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"

if [[ "$ALLOWLIST_BEFORE" != "$ALLOWLIST_AFTER" ]]; then
  echo "FAIL: allowlist changed unexpectedly" >&2
  exit 1
fi
if [[ "$FINGER_BEFORE" != "$FINGER_AFTER" ]]; then
  echo "FAIL: non-Interakt env fingerprint changed" >&2
  exit 1
fi
echo "APPROVED_AFTER=$APPROVED_AFTER"
echo "ok allowlist unchanged; non-Interakt fingerprint unchanged"

echo
echo "== recreate web only =="
docker compose up -d --force-recreate --no-deps web
for i in $(seq 1 20); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  if [[ "$code" == "200" ]]; then break; fi
  sleep 2
done

echo
echo "== runtime flags AFTER recreate =="
docker compose exec -T web node -e '
const mask=(v)=>{const d=String(v||"").replace(/\D/g,"");return d?("***"+d.slice(-4)):"(empty)"};
console.log("INTERAKT_ORDER_CONFIRMATION_APPROVED="+process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED);
console.log("INTERAKT_MARKETING_APPROVED="+process.env.INTERAKT_MARKETING_APPROVED);
console.log("INTERAKT_LIVE_SEND="+process.env.INTERAKT_LIVE_SEND);
console.log("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST="+mask(process.env.INTERAKT_ORDER_CONFIRMATION_ALLOWLIST));
'

echo
echo "== ensure no historical outbox was requeued =="
sqlite3 -header -column "$DB" "
SELECT id, status, attempts,
  datetime(updated_at/1000,'unixepoch') AS updated_utc
FROM whatsapp_outbox
WHERE kind='order_confirmation'
  AND idempotency_key = 'order_confirm:$ORDER_ID';
"

echo "DONE"
