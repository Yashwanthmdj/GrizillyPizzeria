#!/usr/bin/env bash
# Run on the VPS as grizzly from /home/grizzly/grizzly-pizzeria
set -euo pipefail
ROOT="${1:-/home/grizzly/grizzly-pizzeria}"
cd "$ROOT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$ROOT/backups"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

DB="$ROOT/data/grizzly.db"
KEY="$ROOT/data/session.key"
BACKUP_DB="$BACKUP_DIR/grizzly-${STAMP}.db"

echo "== counts =="
sqlite3 "$DB" "SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'payments', COUNT(*) FROM payments UNION ALL SELECT 'staff', COUNT(*) FROM staff UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items UNION ALL SELECT 'audit', COUNT(*) FROM audit;"

echo "== sqlite backup =="
sqlite3 "$DB" ".backup '$BACKUP_DB'"
sqlite3 "$BACKUP_DB" "PRAGMA integrity_check;"
chmod 600 "$BACKUP_DB"
echo "backup=$BACKUP_DB"

echo "== session key (meta only) =="
if [[ -f "$KEY" ]]; then
  echo "session_key_bytes=$(wc -c < "$KEY" | tr -d ' ')"
  echo "session_key_mode=$(stat -c '%a' "$KEY")"
else
  echo "session_key=missing"
fi

echo "== docker image tag for rollback =="
docker tag grizzly-pizzeria:latest "grizzly-pizzeria:pre-phase1-${STAMP}" || true
docker images grizzly-pizzeria --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}}' | head -20

echo "== container =="
docker ps --filter name=grizzly-pizzeria-web -a --format '{{.Names}} {{.Image}} {{.Status}}'
echo "prep_ok stamp=$STAMP"
