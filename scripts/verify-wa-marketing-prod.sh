#!/usr/bin/env bash
# Post-deploy verification for WhatsApp Marketing (no real promotional sends).
# Restarts the web container — treat as a production mutation entry point.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

echo "== health =="
for path in / /checkout /admin /admin/login /admin/whatsapp /kitchen /kitchen/login; do
  code="$(curl -s -o /dev/null -w '%{http_code}' "https://thegrizzlypizzeria.com${path}" || true)"
  echo "https://thegrizzlypizzeria.com${path} -> ${code}"
done

echo "== unauthenticated /admin/whatsapp shell =="
html="$(curl -sL 'https://thegrizzlypizzeria.com/admin/whatsapp' | tr '\n' ' ' | head -c 8000)"
if echo "$html" | grep -qi 'Owner login'; then
  echo "ok redirects/shows owner login for unauthenticated access"
elif echo "$html" | grep -qi 'WhatsApp Marketing'; then
  echo "warn page HTML mentions WhatsApp Marketing without obvious login gate in first bytes"
else
  echo "ok no public marketing dashboard body exposed in first bytes"
fi

echo "== DB post-deploy counts =="
sqlite3 data/grizzly.db "
SELECT 'customers=' || COUNT(*) FROM customers;
SELECT 'orders=' || COUNT(*) FROM orders;
SELECT 'wa_suppression=' || COUNT(*) FROM wa_marketing_suppression;
SELECT 'wa_campaigns=' || COUNT(*) FROM wa_campaigns;
SELECT 'outbox_marketing_any=' || COUNT(*) FROM whatsapp_outbox WHERE kind='marketing';
SELECT 'outbox_marketing_pending=' || COUNT(*) FROM whatsapp_outbox WHERE kind='marketing' AND status IN ('pending','sending');
SELECT 'outbox_order_confirm_pending=' || COUNT(*) FROM whatsapp_outbox WHERE kind='order_confirmation' AND status IN ('pending','sending');
SELECT 'consent_true=' || COUNT(*) FROM customers WHERE wa_marketing_consent=1;
"

echo "== suppression persistence across restart =="
docker inspect grizzly-pizzeria-web-1 --format '{{json .HostConfig.Binds}}'
sqlite3 data/grizzly.db "INSERT OR REPLACE INTO wa_marketing_suppression(phone,reason,source,created_at,interakt_sync_status) VALUES('9000999888','deploy_persist_probe','deploy_probe',strftime('%s','now')*1000,'pending');"
before="$(sqlite3 data/grizzly.db "SELECT phone||'|'||reason||'|'||COALESCE(interakt_sync_status,'') FROM wa_marketing_suppression WHERE phone='9000999888';")"
echo "before=$before"
docker compose restart web >/dev/null
for i in $(seq 1 20); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  echo "restart_try=$i local=$code"
  if [[ "$code" == "200" ]]; then break; fi
  sleep 2
done
after="$(sqlite3 data/grizzly.db "SELECT phone||'|'||reason||'|'||COALESCE(interakt_sync_status,'') FROM wa_marketing_suppression WHERE phone='9000999888';")"
echo "after=$after"
sqlite3 data/grizzly.db "DELETE FROM wa_marketing_suppression WHERE phone='9000999888' AND source='deploy_probe';"
if [[ "$before" != "$after" || -z "$after" ]]; then
  echo "FAIL suppression did not persist" >&2
  exit 2
fi
echo "ok suppression persisted across restart"

echo "== runtime flags =="
docker compose exec -T web node -e '
const on=v=>{v=String(v||"").toLowerCase();return v==="true"||v==="1"||v==="yes"};
const out={
  INTERAKT_ENABLED: process.env.INTERAKT_ENABLED,
  INTERAKT_ORDER_CONFIRMATION_APPROVED: process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED,
  INTERAKT_ORDER_CONFIRMATION_ALLOWLIST_empty: !String(process.env.INTERAKT_ORDER_CONFIRMATION_ALLOWLIST||"").trim(),
  INTERAKT_CONTACT_SYNC_ENABLED: process.env.INTERAKT_CONTACT_SYNC_ENABLED,
  INTERAKT_CONTACT_SYNC_ALLOW_ALL: process.env.INTERAKT_CONTACT_SYNC_ALLOW_ALL,
  INTERAKT_MARKETING_APPROVED: process.env.INTERAKT_MARKETING_APPROVED,
  INTERAKT_MARKETING_SEND_ENABLED: process.env.INTERAKT_MARKETING_SEND_ENABLED,
  INTERAKT_MARKETING_BULK_ENABLED: process.env.INTERAKT_MARKETING_BULK_ENABLED,
  INTERAKT_MARKETING_ALLOW_ALL: process.env.INTERAKT_MARKETING_ALLOW_ALL,
  INTERAKT_MARKETING_COST_INR: process.env.INTERAKT_MARKETING_COST_INR,
  INTERAKT_MARKETING_ALLOWLIST_masked: "***" + String(process.env.INTERAKT_MARKETING_ALLOWLIST||"").replace(/\D/g,"").slice(-4),
  INTERAKT_LIVE_SEND: process.env.INTERAKT_LIVE_SEND,
  marketingArmed: on(process.env.INTERAKT_MARKETING_APPROVED) && on(process.env.INTERAKT_MARKETING_SEND_ENABLED),
};
console.log(JSON.stringify(out,null,2));
if (out.marketingArmed || on(process.env.INTERAKT_LIVE_SEND) || on(process.env.INTERAKT_MARKETING_APPROVED) || on(process.env.INTERAKT_MARKETING_SEND_ENABLED) || on(process.env.INTERAKT_MARKETING_BULK_ENABLED) || on(process.env.INTERAKT_MARKETING_ALLOW_ALL)) {
  console.error("FAIL marketing/live/bulk/allow_all flag enabled");
  process.exit(2);
}
if (String(process.env.INTERAKT_MARKETING_COST_INR) !== "0.958") {
  console.error("FAIL expected cost 0.958");
  process.exit(2);
}
if (String(process.env.INTERAKT_MARKETING_ALLOWLIST||"").replace(/\D/g,"") !== "8269519060") {
  console.error("FAIL expected personal marketing allowlist");
  process.exit(2);
}
if (!on(process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED)) {
  console.error("FAIL order confirmation not approved");
  process.exit(2);
}
if (!on(process.env.INTERAKT_CONTACT_SYNC_ENABLED)) {
  console.error("FAIL contact sync disabled");
  process.exit(2);
}
'

echo "== bundled marketing UI markers =="
docker compose exec -T web node -e '
const fs=require("fs");
function walk(d,acc=[]) {
  for (const f of fs.readdirSync(d,{withFileTypes:true})) {
    const p=d+"/"+f.name;
    if (f.isDirectory()) walk(p,acc);
    else if (/whatsapp|wa-marketing|rpc/i.test(f.name)) acc.push(p);
  }
  return acc;
}
const files=walk("/app/.output/server");
let text="";
for (const f of files) {
  try { text += fs.readFileSync(f,"utf8"); } catch {}
}
const checks={
  stopLine: text.includes("T&C apply. Reply STOP to opt out."),
  orderNow: text.includes("Order Now"),
  exploreOffers: text.includes("Explore Offers"),
  optOutCustomer: text.includes("Opt Out Customer"),
  reconcile: text.includes("Mark opt-outs reconciled") || text.includes("opt-out reconciliation"),
  retrySync: text.includes("Retry sync"),
};
console.log(JSON.stringify({files: files.length, ...checks}, null, 2));
if (!checks.stopLine || !checks.orderNow || !checks.optOutCustomer || !checks.retrySync) process.exit(2);
if (checks.exploreOffers) {
  console.error("WARN Explore Offers still present in bundle (should be Order Now only)");
}
'

echo "== no historical marketing requeue =="
pending="$(sqlite3 data/grizzly.db "SELECT COUNT(*) FROM whatsapp_outbox WHERE kind='marketing' AND status IN ('pending','sending');")"
echo "marketing_pending=$pending"
if [[ "$pending" != "0" ]]; then
  echo "FAIL unexpected marketing pending rows" >&2
  exit 2
fi

echo "VERIFY_OK"
