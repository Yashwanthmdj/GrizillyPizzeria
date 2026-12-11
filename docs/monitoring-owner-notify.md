# Production monitoring & owner notification (local-ready)

Lightweight, privacy-safe, **read-only** monitoring designed for the existing VPS.  
**Not activated in production by this change** — await explicit owner approval before cron or live notify.

## What it watches

| Code | Meaning |
|------|---------|
| `PAID_WITHOUT_CONFIRMED_ORDER` | Verified PAID payment without a confirmed paid order |
| `ONLINE_ORDER_PAID_WITHOUT_PAYMENT_ROW` | Online order marked paid without PAID payment row |
| `UNPAID_WITH_COLLECTION_QR` | Unpaid online order with collection QR token |
| `DUPLICATE_PAYMENT_IDENTIFIERS` | Duplicate Razorpay payment ids |
| `INVALID_ORDER_TRANSITION` | Unpaid online order in Accepted/Preparing/Ready/Collected |
| `HISTORICAL_CHECKOUT_KEY_REUSE` | Same checkout key paid across multiple orders |
| `CHECKOUT_OR_VERIFY_FAILURES` | Spike of failed payment rows (24h) |
| `API_OR_AUDIT_FAILURE_SPIKE` | Audit spike (best-effort) |
| `HOST_MEMORY_PRESSURE` / `HOST_CPU_LOAD` / `DATABASE_SIZE_PRESSURE` | VPS resource pressure |

## Local commands (safe)

```bash
node scripts/ops-monitor.mjs --db ./data/grizzly.db --alerts ./ops-alerts
node scripts/ops-monitor.mjs --db ./data/grizzly.db --alerts ./ops-alerts --notify --dry-run
node scripts/ops-notify.mjs --file ./ops-alerts/pending-notify.json
```

## Hard guarantees

- Read-only against business records (no order/payment mutations).
- Never auto-refund, never retry payments, never restart production services from an alert.
- Alert dedupe via `ops-alerts/alert-state.json` + `--cooldown-min` (default 60).
- **Critical findings with new sample ids or higher counts bypass the cooldown** so a new incident is not silenced for an hour (`scripts/ops-dedupe.mjs`).
- Heartbeat: each successful run writes `ops-alerts/heartbeat.json`. Watch with `npm run ops:heartbeat` / `ops-heartbeat-watch.mjs`.
- Logs/alerts use order/payment ids only — no phones, names, or secrets.
- Overhead: typically tens of ms + a few MB RSS for the Node process (see monitor JSON `overhead`).

## Recommended free owner notification (no paid SaaS)

1. **Primary (zero cost):** cron writes findings; `ops-notify.mjs` appends `ops-alerts/owner-inbox.txt` on the VPS. Owner checks via SSH or a simple daily `cat` mailer.
2. **Optional free email:** set `OWNER_ALERT_EMAIL` and have a local MTA / PowerShell task pick up `mail-outbox.txt` (no SendGrid/Mailgun purchase required).
3. **Optional free Telegram (prepared, not live until approved):**
   - Create a bot with BotFather; note chat id.
   - Set `OWNER_TELEGRAM_BOT_TOKEN`, `OWNER_TELEGRAM_CHAT_ID`, and keep **`OWNER_TELEGRAM_PREPARE_ONLY=1`** so notify only writes `telegram-outbox.json` (no HTTP send).
   - Remove `OWNER_TELEGRAM_PREPARE_ONLY` only after explicit owner approval to activate live alerts.
   - Do not buy a monitoring SaaS product for this.

## Proposed VPS cron (activate only after approval)

```cron
*/5 * * * * cd /path/to/app && node scripts/ops-monitor.mjs --db /path/to/grizzly.db --alerts /var/lib/grizzly/ops-alerts --notify >> /var/log/grizzly-monitor.log 2>&1
```

Do **not** enable this until the owner explicitly approves production monitoring activation.
