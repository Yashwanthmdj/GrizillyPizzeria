#!/usr/bin/env bash
set -euo pipefail
cd /home/grizzly/grizzly-pizzeria
echo "== binds =="
docker inspect grizzly-pizzeria-web-1 --format '{{json .HostConfig.Binds}}'
echo "== image =="
docker images grizzly-pizzeria --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}} {{.Size}}' | head -10
echo "== data =="
ls -la data menu-images | head -50
echo "== counts =="
sqlite3 data/grizzly.db "SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'payments', COUNT(*) FROM payments UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items UNION ALL SELECT 'loyalty', COUNT(*) FROM loyalty UNION ALL SELECT 'coupons', COUNT(*) FROM coupons UNION ALL SELECT 'staff', COUNT(*) FROM staff;"
echo "== integrity =="
sqlite3 data/grizzly.db "PRAGMA integrity_check;"
echo "== caddy =="
systemctl is-active caddy 2>/dev/null || true
ls -la /etc/caddy 2>/dev/null || true
if [ -f /etc/caddy/Caddyfile ]; then head -120 /etc/caddy/Caddyfile; fi
echo "== container paths =="
docker exec grizzly-pizzeria-web-1 sh -c 'ls -la /app/data; ls -la /app/menu-images 2>/dev/null || echo no-menu-images-dir'
docker exec grizzly-pizzeria-web-1 node -e 'try{require("sharp");console.log("sharp=ok")}catch(e){console.log("sharp=missing",e.message)}'
