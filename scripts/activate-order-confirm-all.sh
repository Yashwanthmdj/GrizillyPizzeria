#!/usr/bin/env bash
# Enable automatic WhatsApp order confirmations for all customers.
# Does NOT send messages. Does NOT backfill historical outbox rows.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

echo "== preflight =="
FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
SKIPPED_BEFORE="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status='skipped';")"
READ_BEFORE="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status='read';")"
echo "skipped_before=$SKIPPED_BEFORE read_before=$READ_BEFORE"

echo
echo "== upsert env (clear allowlist, APPROVED=true; keep marketing/live false) =="
upsert() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$val" '
    BEGIN { done=0 }
    $0 ~ "^"k"=" {
      if (v == "") printf "%s=\n", k;
      else if (v ~ /[# ]/) printf "%s=\"%s\"\n", k, v;
      else printf "%s=%s\n", k, v;
      done=1; next
    }
    { print }
    END {
      if (!done) {
        if (v == "") printf "%s=\n", k;
        else if (v ~ /[# ]/) printf "%s=\"%s\"\n", k, v;
        else printf "%s=%s\n", k, v;
      }
    }
  ' .env > "$tmp"
  mv "$tmp" .env
}

upsert INTERAKT_ORDER_CONFIRMATION_ALLOWLIST ""
upsert INTERAKT_ORDER_CONFIRMATION_APPROVED true
upsert INTERAKT_MARKETING_APPROVED false
upsert INTERAKT_LIVE_SEND false
chmod 600 .env || true

FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
if [[ "$FINGER_BEFORE" != "$FINGER_AFTER" ]]; then
  echo "FAIL: non-Interakt env fingerprint changed" >&2
  exit 1
fi
echo "ok non-Interakt fingerprint unchanged"
echo "env_APPROVED=$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env)"
echo "env_ALLOWLIST_raw=$(grep -E '^INTERAKT_ORDER_CONFIRMATION_ALLOWLIST=' .env | head -1)"
echo "env_MARKETING=$(grep -E '^INTERAKT_MARKETING_APPROVED=' .env)"
echo "env_LIVE_SEND=$(grep -E '^INTERAKT_LIVE_SEND=' .env)"

echo
echo "== recreate web only =="
docker compose up -d --force-recreate --no-deps web
for i in $(seq 1 20); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  if [[ "$code" == "200" ]]; then break; fi
  sleep 2
done

HOME_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/ || true)"
CHECKOUT_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/checkout || true)"
echo "home=$HOME_CODE checkout=$CHECKOUT_CODE"

echo
echo "== runtime flags =="
docker compose exec -T web node -e '
const a=String(process.env.INTERAKT_ORDER_CONFIRMATION_ALLOWLIST||"").trim();
console.log("INTERAKT_ORDER_CONFIRMATION_APPROVED="+process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED);
console.log("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST_empty="+(a===""?"yes":"no"));
console.log("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST_len="+a.length);
console.log("INTERAKT_MARKETING_APPROVED="+process.env.INTERAKT_MARKETING_APPROVED);
console.log("INTERAKT_LIVE_SEND="+process.env.INTERAKT_LIVE_SEND);
console.log("INTERAKT_ENABLED="+process.env.INTERAKT_ENABLED);
console.log("INTERAKT_ORDER_CONFIRMATION_TEMPLATE="+process.env.INTERAKT_ORDER_CONFIRMATION_TEMPLATE);
console.log("INTERAKT_ORDER_CONFIRMATION_LANG="+process.env.INTERAKT_ORDER_CONFIRMATION_LANG);
'

echo
echo "== outbox unchanged (no backfill) =="
SKIPPED_AFTER="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status='skipped';")"
READ_AFTER="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status='read';")"
PENDING="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status IN ('pending','queued','sending');")"
echo "skipped_after=$SKIPPED_AFTER read_after=$READ_AFTER pending_or_sending=$PENDING"
if [[ "$SKIPPED_AFTER" != "$SKIPPED_BEFORE" || "$READ_AFTER" != "$READ_BEFORE" ]]; then
  echo "FAIL: outbox counts changed unexpectedly after activation" >&2
  exit 1
fi
if [[ "$PENDING" != "0" ]]; then
  echo "WARN: unexpected pending/sending confirmation rows: $PENDING" >&2
fi

echo
echo "== compose status =="
docker compose ps
echo "ACTIVATION_OK"
