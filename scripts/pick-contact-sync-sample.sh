#!/usr/bin/env bash
set -euo pipefail
cd /home/grizzly/grizzly-pizzeria
sqlite3 -header -column data/grizzly.db <<'SQL'
SELECT
  c.phone,
  c.name,
  c.points,
  c.wa_marketing_consent AS consent,
  (SELECT COUNT(*) FROM orders o WHERE o.phone = c.phone AND o.status = 'Collected') AS collected,
  (SELECT COUNT(*) FROM orders o
     WHERE o.phone = c.phone AND o.status != 'Rejected'
       AND (json_extract(o.data,'$.paid') = 1
            OR lower(CAST(json_extract(o.data,'$.paid') AS TEXT)) = 'true'
            OR json_extract(o.data,'$.paymentStatus') = 'PAID')
  ) AS paid_any
FROM customers c
ORDER BY collected DESC, COALESCE(c.last_visit, 0) DESC
LIMIT 15;
SQL
