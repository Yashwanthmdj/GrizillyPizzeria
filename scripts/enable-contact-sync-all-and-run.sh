#!/usr/bin/env bash
# Enable ALLOW_ALL, recreate web, preflight messaging risk, run full batch sync.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

echo "== 1) customer counts =="
CUSTOMERS="$(sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM customers;')"
CONSENTED="$(sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM customers WHERE wa_marketing_consent=1;')"
ALREADY="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM interakt_contact_sync WHERE status='synced';")"
echo "customers=$CUSTOMERS consented=$CONSENTED already_synced=$ALREADY"

echo "== 2) outbox snapshot BEFORE (messaging preflight) =="
sqlite3 -header -column data/grizzly.db <<'SQL'
SELECT kind, status, COUNT(*) AS n
FROM whatsapp_outbox
GROUP BY kind, status
ORDER BY kind, status;
SQL
OUTBOX_TOTAL_BEFORE="$(sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM whatsapp_outbox;')"
MARKETING_PENDING_BEFORE="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='marketing' AND status IN ('pending','sending');")"
echo "outbox_total_before=$OUTBOX_TOTAL_BEFORE marketing_pending_before=$MARKETING_PENDING_BEFORE"

echo "== 3) messaging-risk verification =="
# Our app only sends WA via whatsapp_outbox message API — User Track never enqueues templates.
# Live Interakt "trait updated" ongoing campaigns are a dashboard concern; we refuse if our marketing send path is on.
docker compose exec -T web node -e '
const bad=[];
if(String(process.env.INTERAKT_MARKETING_APPROVED).toLowerCase()==="true") bad.push("MARKETING_APPROVED");
if(String(process.env.INTERAKT_LIVE_SEND).toLowerCase()==="true") bad.push("LIVE_SEND");
console.log(JSON.stringify({
  orderConfirmationApproved: process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED,
  marketingApproved: process.env.INTERAKT_MARKETING_APPROVED,
  liveSend: process.env.INTERAKT_LIVE_SEND,
  contactSyncEnabled: process.env.INTERAKT_CONTACT_SYNC_ENABLED,
  note: "User Track does not call /message/. Event Track is not used. Campaign risk only if Interakt dashboard has live trait-updated ongoing campaigns."
},null,2));
if(bad.length){ console.error("refuse", bad.join(",")); process.exit(1); }
'
if [[ "$MARKETING_PENDING_BEFORE" != "0" ]]; then
  echo "FAIL marketing outbox pending/sending before bulk — abort" >&2
  exit 1
fi
echo "ok messaging preflight: no marketing outbox activity; User Track path only"

echo "== 4) enable ALLOW_ALL (preserve order confirmations) =="
FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_BEFORE="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"

upsert() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$val" '
    BEGIN { done=0 }
    $0 ~ "^"k"=" {
      printf "%s=%s\n", k, v; done=1; next
    }
    { print }
    END { if (!done) printf "%s=%s\n", k, v }
  ' .env > "$tmp"
  mv "$tmp" .env
}

upsert INTERAKT_CONTACT_SYNC_ENABLED true
upsert INTERAKT_CONTACT_SYNC_ALLOW_ALL true
upsert INTERAKT_CONTACT_SYNC_ALLOWLIST ""
upsert INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE 180
upsert INTERAKT_MARKETING_APPROVED false
upsert INTERAKT_LIVE_SEND false
chmod 600 .env || true

FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_AFTER="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"
if [[ "$FINGER_BEFORE" != "$FINGER_AFTER" ]]; then
  echo "FAIL non-Interakt env changed" >&2
  exit 1
fi
if [[ "$CONFIRM_BEFORE" != "$CONFIRM_AFTER" ]]; then
  echo "FAIL order confirmation flag changed" >&2
  exit 1
fi
echo "ok preserved $CONFIRM_AFTER"

echo "== 5) recreate web only =="
docker compose up -d --no-deps --force-recreate web
for i in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  [[ "$code" == "200" ]] && break
  sleep 2
done
curl -s -o /dev/null -w "home=%{http_code}\n" https://thegrizzlypizzeria.com/ || true

echo "== runtime =="
docker compose exec -T web node -e 'console.log(JSON.stringify({ORDER_CONFIRMATION_APPROVED:process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED,CONTACT_SYNC_ENABLED:process.env.INTERAKT_CONTACT_SYNC_ENABLED,CONTACT_SYNC_ALLOW_ALL:process.env.INTERAKT_CONTACT_SYNC_ALLOW_ALL,ALLOWLIST:process.env.INTERAKT_CONTACT_SYNC_ALLOWLIST,MAX:process.env.INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE,MARKETING:process.env.INTERAKT_MARKETING_APPROVED,LIVE:process.env.INTERAKT_LIVE_SEND},null,2))'

echo "== 6) copy bulk script + run =="
tr -d '\r' < /tmp/interakt-contact-sync-all.mjs > /tmp/interakt-contact-sync-all.lf.mjs
docker compose cp /tmp/interakt-contact-sync-all.lf.mjs web:/app/scripts/interakt-contact-sync-all.mjs
# ~502 contacts @ 180/min ≈ 3+ minutes; allow generous wall time via nohup? run foreground.
set +e
docker compose exec -T web node /app/scripts/interakt-contact-sync-all.mjs --batch-size 50
SYNC_EXIT=$?
set -e
echo "sync_exit=$SYNC_EXIT"

echo "== 7) outbox snapshot AFTER =="
sqlite3 -header -column data/grizzly.db <<'SQL'
SELECT kind, status, COUNT(*) AS n
FROM whatsapp_outbox
GROUP BY kind, status
ORDER BY kind, status;
SQL
OUTBOX_TOTAL_AFTER="$(sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM whatsapp_outbox;')"
MARKETING_AFTER="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='marketing';")"
echo "outbox_total_after=$OUTBOX_TOTAL_AFTER marketing_rows=$MARKETING_AFTER"
if [[ "$OUTBOX_TOTAL_AFTER" -lt "$OUTBOX_TOTAL_BEFORE" ]]; then
  echo "WARN outbox shrunk unexpectedly"
fi
# New marketing rows would indicate accidental messaging path
MARKETING_NEW=$(( MARKETING_AFTER ))
echo "marketing_outbox_rows=$MARKETING_NEW"

echo "== 8) sync queue summary =="
sqlite3 -header -column data/grizzly.db <<'SQL'
SELECT status, COUNT(*) AS n FROM interakt_contact_sync GROUP BY status;
SQL
FAILED_N="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM interakt_contact_sync WHERE status='failed';")"
SYNCED_N="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM interakt_contact_sync WHERE status='synced';")"
echo "synced=$SYNCED_N failed=$FAILED_N customers=$CUSTOMERS"

if [[ -f data/contact-sync-full-report.json ]]; then
  echo "== report file present =="
  wc -c data/contact-sync-full-report.json
fi

echo "FULL_SYNC_DONE exit=$SYNC_EXIT"
exit "$SYNC_EXIT"
