#!/usr/bin/env bash
set -euo pipefail
cd /home/grizzly/grizzly-pizzeria
echo -n "customers="
sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM customers;'
echo -n "marketing_consented="
sqlite3 data/grizzly.db 'SELECT COUNT(*) FROM customers WHERE wa_marketing_consent = 1;'
