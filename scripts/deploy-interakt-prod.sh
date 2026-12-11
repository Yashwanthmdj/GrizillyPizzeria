#!/usr/bin/env bash
# Interakt-only production deploy on the VPS.
# Preserves .env, data/grizzly.db, data/session.key, uploaded images.
# Does NOT enable WhatsApp sends. Does NOT reboot the host.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="backups/interakt-deploy-${STAMP}"
ROLLBACK_TAG="grizzly-pizzeria:pre-interakt-${STAMP}"

mkdir -p "$BACKUP_DIR" backups

echo "== backup database =="
if [[ -f data/grizzly.db ]]; then
  cp -a data/grizzly.db "$BACKUP_DIR/grizzly.db"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 data/grizzly.db "PRAGMA integrity_check;" | tee "$BACKUP_DIR/integrity.txt"
  fi
  sha256sum data/grizzly.db | tee "$BACKUP_DIR/grizzly.db.sha256"
else
  echo "fail data/grizzly.db missing" >&2
  exit 1
fi
if [[ -f data/session.key ]]; then
  # copy for ops inventory only — do not print contents
  cp -a data/session.key "$BACKUP_DIR/session.key"
  echo "ok session.key backed up (bytes $(wc -c < data/session.key))"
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

echo "== verify send flags remain disabled before recreate =="
for k in INTERAKT_ORDER_CONFIRMATION_APPROVED INTERAKT_MARKETING_APPROVED INTERAKT_LIVE_SEND; do
  val="$(grep -E "^${k}=" .env | tail -n1 | cut -d= -f2- | tr -d '"' | tr -d "'")"
  echo "${k}=${val:-MISSING}"
  if [[ "${val,,}" == "true" || "${val}" == "1" || "${val,,}" == "yes" ]]; then
    echo "fail refusing deploy while ${k} is enabled" >&2
    exit 1
  fi
done

echo "== rebuild and recreate web only =="
docker compose build web
docker compose up -d --no-deps web

echo "== wait for health =="
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/ | grep -Eq '^(200|302|304)$'; then
    echo "ok local health"
    break
  fi
  sleep 2
  if [[ "$i" -eq 30 ]]; then
    echo "fail health check" >&2
    exit 1
  fi
done

echo "== presence-only Interakt env inside container =="
docker compose exec -T web node -e '
const keys=[
  "INTERAKT_API_KEY","INTERAKT_WEBHOOK_SECRET","INTERAKT_ENABLED",
  "INTERAKT_ORDER_CONFIRMATION_APPROVED","INTERAKT_MARKETING_APPROVED",
  "INTERAKT_LIVE_SEND","INTERAKT_ORDER_CONFIRMATION_TEMPLATE",
  "INTERAKT_ORDER_CONFIRMATION_LANG","INTERAKT_ORDER_CONFIRMATION_ALLOWLIST"
];
for (const k of keys) {
  const v = process.env[k];
  if (v == null || v === "") console.log(k + "=MISSING_OR_EMPTY");
  else if (/KEY|SECRET/i.test(k)) console.log(k + "=PRESENT len=" + v.length);
  else console.log(k + "=" + v);
}
'

echo "BACKUP_DIR=$BACKUP_DIR"
echo "ROLLBACK_TAG=$ROLLBACK_TAG"
echo "Done deploy (sends still disabled)."
