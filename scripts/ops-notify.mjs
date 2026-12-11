#!/usr/bin/env node
/**
 * Owner notification sink — free / no paid subscription required.
 *
 * Default: append a human-readable alert to ops-alerts/owner-inbox.txt
 * Optional (still free): pipe to local `mail` / PowerShell Send-MailMessage if configured.
 *
 * Never sends customer PII. Never charges. Never mutates business records.
 *
 *   node scripts/ops-notify.mjs --file ./ops-alerts/pending-notify.json
 *
 * Proposed production wiring (manual activation only — not enabled by this local work):
 * 1. Cron every 5 minutes: ops-monitor.mjs --notify
 * 2. Owner inbox file on VPS + optional daily email digest via system mailer
 * 3. Optional free Telegram bot (BotFather) via OWNER_TELEGRAM_BOT_TOKEN + OWNER_TELEGRAM_CHAT_ID
 *    — only if the owner already has a bot; do not purchase SaaS monitors
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function flag(name, fallback = "") {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const file = path.resolve(flag("--file", ""));
if (!file || !existsSync(file)) {
  console.error("Pass --file pointing at a pending-notify.json payload");
  process.exit(2);
}

const payload = JSON.parse(readFileSync(file, "utf8"));
const alertsDir = path.dirname(file);
mkdirSync(alertsDir, { recursive: true });
const inbox = path.join(alertsDir, "owner-inbox.txt");

const lines = [
  `=== Grizzly alert ${payload.at || new Date().toISOString()} ===`,
  ...((payload.findings || []).map(
    (f) =>
      `[${f.severity}] ${f.code} count=${f.count} samples=${(f.samples || []).slice(0, 3).join(",")}`,
  )),
  "Action: inspect read-only findings; do not auto-refund or restart from this alert.",
  "",
];
appendFileSync(inbox, lines.join("\n"));

const telegramToken = process.env["OWNER_TELEGRAM_BOT_TOKEN"]?.trim();
const telegramChat = process.env["OWNER_TELEGRAM_CHAT_ID"]?.trim();
/** When "1", never call Telegram HTTP — only write a ready-to-send payload (local prep). */
const telegramPrepareOnly = process.env["OWNER_TELEGRAM_PREPARE_ONLY"]?.trim() === "1";
let telegram = {
  attempted: false,
  ok: false,
  prepared: false,
  note: "Set OWNER_TELEGRAM_BOT_TOKEN + OWNER_TELEGRAM_CHAT_ID after BotFather setup. Leave OWNER_TELEGRAM_PREPARE_ONLY=1 until owner approves live alerts.",
};

if (telegramToken && telegramChat) {
  const text = lines.slice(0, -1).join("\n").slice(0, 3500);
  const preparedPath = path.join(alertsDir, "telegram-outbox.json");
  writeFileSync(
    preparedPath,
    JSON.stringify(
      {
        chat_id: telegramChat,
        text,
        preparedAt: new Date().toISOString(),
        liveSend: !telegramPrepareOnly,
      },
      null,
      2,
    ),
  );
  telegram.prepared = true;
  if (telegramPrepareOnly) {
    telegram.ok = true;
    telegram.note = "Prepared telegram-outbox.json only — live send suppressed.";
  } else {
    telegram.attempted = true;
    try {
      const res = await fetch(`https://api.telegram.org/bot${telegramToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: telegramChat, text }),
      });
      telegram.ok = res.ok;
    } catch {
      telegram.ok = false;
    }
  }
}

const mailTo = process.env["OWNER_ALERT_EMAIL"]?.trim();
let mail = { attempted: false, ok: false, note: "not configured" };
if (mailTo) {
  mail.attempted = true;
  mail.note =
    "Set OWNER_ALERT_EMAIL only with a local MTA / Send-MailMessage relay. This script writes mail-outbox.txt for a free cron mailer to pick up — it does not purchase email SaaS.";
  writeFileSync(
    path.join(alertsDir, "mail-outbox.txt"),
    `To: ${mailTo}\nSubject: Grizzly Pizzeria alert\n\n${lines.join("\n")}`,
  );
  mail.ok = true;
}

console.log(
  JSON.stringify(
    {
      ok: true,
      inbox,
      telegram,
      mail,
      findingCount: (payload.findings || []).length,
    },
    null,
    2,
  ),
);
