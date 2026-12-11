#!/usr/bin/env bash
# Deploy contact-sync code + enable restricted 5-phone allowlist test.
# Preserves DB, credentials, order confirmations. Does not send WhatsApp messages.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="backups/contact-sync-${STAMP}"
ROLLBACK_TAG="grizzly-pizzeria:pre-contact-sync-${STAMP}"
ALLOWLIST="${CONTACT_SYNC_TEST_ALLOWLIST:?set CONTACT_SYNC_TEST_ALLOWLIST to exactly 5 comma-separated phones}"

mkdir -p "$BACKUP_DIR" backups
echo "== backup database =="
cp -a data/grizzly.db "$BACKUP_DIR/grizzly.db"
sqlite3 data/grizzly.db "PRAGMA integrity_check;" | tee "$BACKUP_DIR/integrity.txt"
sha256sum data/grizzly.db | tee "$BACKUP_DIR/grizzly.db.sha256"

RUNNING_IMAGE="$(docker inspect grizzly-pizzeria-web-1 --format '{{.Image}}' 2>/dev/null || true)"
if [[ -n "$RUNNING_IMAGE" ]]; then
  docker tag "$RUNNING_IMAGE" "$ROLLBACK_TAG"
  echo "ok rollback tag $ROLLBACK_TAG"
  echo "$ROLLBACK_TAG" > "$BACKUP_DIR/rollback-image.txt"
fi

# Preserve non-Interakt fingerprint
FINGER_BEFORE="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_BEFORE="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"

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

echo "== set restricted contact-sync flags (keep order confirmations) =="
upsert INTERAKT_CONTACT_SYNC_ENABLED true
upsert INTERAKT_CONTACT_SYNC_ALLOW_ALL false
upsert INTERAKT_CONTACT_SYNC_ALLOWLIST "$ALLOWLIST"
upsert INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE 180
upsert INTERAKT_MARKETING_APPROVED false
upsert INTERAKT_LIVE_SEND false
# Do not touch ORDER_CONFIRMATION_APPROVED / allowlist for messages
chmod 600 .env || true

FINGER_AFTER="$(grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' .env | sha256sum | awk '{print $1}')"
CONFIRM_AFTER="$(grep -E '^INTERAKT_ORDER_CONFIRMATION_APPROVED=' .env | head -1 || true)"
if [[ "$FINGER_BEFORE" != "$FINGER_AFTER" ]]; then
  echo "FAIL non-Interakt env changed" >&2
  exit 1
fi
if [[ "$CONFIRM_BEFORE" != "$CONFIRM_AFTER" ]]; then
  echo "FAIL order confirmation flag changed unexpectedly" >&2
  exit 1
fi
echo "ok preserved $CONFIRM_AFTER"

echo "== rebuild web =="
docker compose build web
docker compose up -d --no-deps --force-recreate web

for i in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "try=$i local=$code"
  [[ "$code" == "200" ]] && break
  sleep 2
done
curl -s -o /dev/null -w "home=%{http_code}\n" https://thegrizzlypizzeria.com/ || true

echo "== runtime flags =="
docker compose exec -T web node -e '
const mask=v=>{const d=String(v||"").replace(/\D/g,"");return d?("***"+d.slice(-4)+"(n="+Math.floor(d.length/10)+")"):"(empty)"};
const list=String(process.env.INTERAKT_CONTACT_SYNC_ALLOWLIST||"").split(/[,\s]+/).filter(Boolean);
console.log("ORDER_CONFIRMATION_APPROVED="+process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED);
console.log("CONTACT_SYNC_ENABLED="+process.env.INTERAKT_CONTACT_SYNC_ENABLED);
console.log("CONTACT_SYNC_ALLOW_ALL="+process.env.INTERAKT_CONTACT_SYNC_ALLOW_ALL);
console.log("CONTACT_SYNC_ALLOWLIST_count="+list.length);
console.log("CONTACT_SYNC_ALLOWLIST_last4="+list.map(p=>String(p).replace(/\D/g,"").slice(-4)).join(","));
console.log("MARKETING="+process.env.INTERAKT_MARKETING_APPROVED);
console.log("LIVE_SEND="+process.env.INTERAKT_LIVE_SEND);
'

echo "BACKUP_DIR=$BACKUP_DIR"
echo "ROLLBACK_TAG=$ROLLBACK_TAG"
echo "DEPLOY_OK"
