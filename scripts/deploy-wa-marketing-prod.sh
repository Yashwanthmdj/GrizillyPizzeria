#!/usr/bin/env bash
# Deploy WhatsApp Marketing owner dashboard + opt-out management.
# Preserves DB, credentials, order confirmations, contact sync.
# Forces marketing send gates OFF. Does not send WhatsApp messages.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="backups/wa-marketing-${STAMP}"
ROLLBACK_TAG="grizzly-pizzeria:pre-wa-marketing-${STAMP}"

mkdir -p "$BACKUP_DIR" backups

echo "== backup database =="
if [[ ! -f data/grizzly.db ]]; then
  echo "fail data/grizzly.db missing" >&2
  exit 1
fi
cp -a data/grizzly.db "$BACKUP_DIR/grizzly.db"
if [[ -f data/session.key ]]; then
  cp -a data/session.key "$BACKUP_DIR/session.key"
  echo "ok session.key backed up (bytes $(wc -c < data/session.key))"
fi
sqlite3 data/grizzly.db "PRAGMA integrity_check;" | tee "$BACKUP_DIR/integrity.txt"
sha256sum data/grizzly.db | tee "$BACKUP_DIR/grizzly.db.sha256"
sqlite3 data/grizzly.db "
SELECT 'customers=' || COUNT(*) FROM customers;
SELECT 'orders=' || COUNT(*) FROM orders;
SELECT 'outbox_marketing_pending=' || COUNT(*) FROM whatsapp_outbox WHERE kind='marketing' AND status IN ('pending','sending');
SELECT 'outbox_order_confirm_sentish=' || COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status IN ('sent','delivered','read');
" | tee "$BACKUP_DIR/counts.txt"
if sqlite3 data/grizzly.db "SELECT name FROM sqlite_master WHERE name='wa_marketing_suppression';" | grep -q wa_marketing_suppression; then
  sqlite3 data/grizzly.db "SELECT 'wa_suppression=' || COUNT(*) FROM wa_marketing_suppression;" | tee -a "$BACKUP_DIR/counts.txt"
else
  echo "wa_suppression=TABLE_NOT_YET" | tee -a "$BACKUP_DIR/counts.txt"
fi

echo "== tag running image for rollback =="
RUNNING_IMAGE="$(docker inspect grizzly-pizzeria-web-1 --format '{{.Image}}' 2>/dev/null || true)"
if [[ -n "$RUNNING_IMAGE" ]]; then
  docker tag "$RUNNING_IMAGE" "$ROLLBACK_TAG"
  echo "ok rollback tag $ROLLBACK_TAG"
  echo "$ROLLBACK_TAG" > "$BACKUP_DIR/rollback-image.txt"
else
  echo "warn no running web container to tag"
fi

FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_BEFORE="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"
SYNC_BEFORE="$(grep -E '^INTERAKT_CONTACT_SYNC_ENABLED=' .env | head -1 || true)"
ALLOW_ALL_BEFORE="$(grep -E '^INTERAKT_CONTACT_SYNC_ALLOW_ALL=' .env | head -1 || true)"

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

echo "== force marketing gates OFF; prepare controlled-test allowlist; preserve order confirm + contact sync =="
upsert INTERAKT_MARKETING_APPROVED false
upsert INTERAKT_MARKETING_SEND_ENABLED false
upsert INTERAKT_MARKETING_BULK_ENABLED false
upsert INTERAKT_MARKETING_ALLOW_ALL false
upsert INTERAKT_MARKETING_COST_INR 0.958
# Personal controlled-test phone only — no bulk, no sends until SEND_ENABLED is armed later.
upsert INTERAKT_MARKETING_ALLOWLIST 8269519060
upsert INTERAKT_LIVE_SEND false
# Never clear/alter order confirmation or contact sync here.
chmod 600 .env || true

FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_AFTER="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"
SYNC_AFTER="$(grep -E '^INTERAKT_CONTACT_SYNC_ENABLED=' .env | head -1 || true)"
ALLOW_ALL_AFTER="$(grep -E '^INTERAKT_CONTACT_SYNC_ALLOW_ALL=' .env | head -1 || true)"
if [[ "$FINGER_BEFORE" != "$FINGER_AFTER" ]]; then
  echo "FAIL non-Interakt env fingerprint changed" >&2
  exit 1
fi
if [[ "$CONFIRM_BEFORE" != "$CONFIRM_AFTER" ]]; then
  echo "FAIL order confirmation flag changed" >&2
  exit 1
fi
if [[ "$SYNC_BEFORE" != "$SYNC_AFTER" || "$ALLOW_ALL_BEFORE" != "$ALLOW_ALL_AFTER" ]]; then
  echo "FAIL contact sync flags changed" >&2
  exit 1
fi
echo "ok preserved $CONFIRM_AFTER"
echo "ok preserved $SYNC_AFTER"
echo "ok preserved $ALLOW_ALL_AFTER"

echo "== rebuild and recreate web only =="
docker compose build web
docker compose up -d --no-deps --force-recreate web

echo "== wait for health =="
for i in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  [[ "$code" == "200" ]] && break
  sleep 2
  if [[ "$i" -eq 40 ]]; then
    echo "fail local health" >&2
    exit 1
  fi
done

HOME_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/ || true)"
CHECKOUT_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/checkout || true)"
ADMIN_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/admin/whatsapp || true)"
KITCHEN_CODE="$(curl -s -o /dev/null -w '%{http_code}' https://thegrizzlypizzeria.com/kitchen || true)"
echo "home=$HOME_CODE checkout=$CHECKOUT_CODE admin_whatsapp=$ADMIN_CODE kitchen=$KITCHEN_CODE"

echo "== additive migration check (suppression sync columns after boot) =="
sqlite3 data/grizzly.db "PRAGMA table_info(wa_marketing_suppression);" | tee "$BACKUP_DIR/suppression-schema.txt"
for col in interakt_sync_status interakt_sync_error interakt_sync_at; do
  if ! grep -q "$col" "$BACKUP_DIR/suppression-schema.txt"; then
    echo "FAIL missing additive column $col" >&2
    exit 2
  fi
done
echo "ok additive opt-out sync columns present"

echo "== runtime flags =="
docker compose exec -T web node -e '
const keys = [
  "INTERAKT_ENABLED",
  "INTERAKT_ORDER_CONFIRMATION_APPROVED",
  "INTERAKT_ORDER_CONFIRMATION_ALLOWLIST",
  "INTERAKT_CONTACT_SYNC_ENABLED",
  "INTERAKT_CONTACT_SYNC_ALLOW_ALL",
  "INTERAKT_MARKETING_APPROVED",
  "INTERAKT_MARKETING_SEND_ENABLED",
  "INTERAKT_MARKETING_BULK_ENABLED",
  "INTERAKT_MARKETING_ALLOW_ALL",
  "INTERAKT_MARKETING_ALLOWLIST",
  "INTERAKT_MARKETING_COST_INR",
  "INTERAKT_LIVE_SEND",
];
for (const k of keys) {
  const v = process.env[k];
  if (v == null || v === "") console.log(k + "=MISSING_OR_EMPTY");
  else if (k === "INTERAKT_MARKETING_ALLOWLIST") console.log(k + "_masked=***" + String(v).replace(/\D/g,"").slice(-4));
  else if (/ALLOWLIST/i.test(k)) console.log(k + "_len=" + String(v).length);
  else console.log(k + "=" + v);
}
'

echo "== marketing send still blocked; bulk off; cost + allowlist prepared =="
docker compose exec -T web node -e '
const on = (v) => { v=String(v||"").toLowerCase(); return v==="true"||v==="1"||v==="yes"; };
const approved = process.env.INTERAKT_MARKETING_APPROVED;
const send = process.env.INTERAKT_MARKETING_SEND_ENABLED;
const bulk = process.env.INTERAKT_MARKETING_BULK_ENABLED;
const allowAll = process.env.INTERAKT_MARKETING_ALLOW_ALL;
const live = process.env.INTERAKT_LIVE_SEND;
const cost = process.env.INTERAKT_MARKETING_COST_INR;
const allow = String(process.env.INTERAKT_MARKETING_ALLOWLIST||"").replace(/\D/g,"");
if (on(approved) || on(send) || on(live) || on(bulk) || on(allowAll)) {
  console.error("FAIL marketing/live/bulk/allow_all flag enabled");
  process.exit(2);
}
if (String(cost) !== "0.958") {
  console.error("FAIL expected INTERAKT_MARKETING_COST_INR=0.958 got " + cost);
  process.exit(2);
}
if (allow !== "8269519060") {
  console.error("FAIL expected marketing allowlist personal test phone");
  process.exit(2);
}
console.log("ok marketing gates disabled; bulk off; cost 0.958; allowlist ready");
'

echo "BACKUP_DIR=$BACKUP_DIR"
echo "ROLLBACK_TAG=$ROLLBACK_TAG"
echo "DEPLOY_OK"
