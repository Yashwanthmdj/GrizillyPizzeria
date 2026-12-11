#!/usr/bin/env node
/**
 * Watches ops-alerts/heartbeat.json. If the monitor has not checked in, queue a
 * sanitized owner alert (Telegram still opt-in via env; not activated by default).
 *
 *   node scripts/ops-heartbeat-watch.mjs --alerts ./ops-alerts --max-age-min 15
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function flag(name, fallback = "") {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const alertsDir = path.resolve(flag("--alerts", path.join(root, "ops-alerts")));
const maxAgeMin = Math.max(1, Number(flag("--max-age-min", "15")) || 15);
const notify = args.includes("--notify");
const dryRun = args.includes("--dry-run") || !notify;

mkdirSync(alertsDir, { recursive: true });
const heartbeatPath = path.join(alertsDir, "heartbeat.json");

let stale = false;
let detail = "missing";
if (!existsSync(heartbeatPath)) {
  stale = true;
} else {
  try {
    const hb = JSON.parse(readFileSync(heartbeatPath, "utf8"));
    const ageMin = (Date.now() - Date.parse(hb.at)) / 60_000;
    detail = `ageMin=${ageMin.toFixed(1)} last=${hb.at}`;
    if (!Number.isFinite(ageMin) || ageMin > maxAgeMin) stale = true;
  } catch {
    stale = true;
    detail = "unreadable";
  }
}

const payload = {
  at: new Date().toISOString(),
  findings: stale
    ? [
        {
          code: "MONITOR_HEARTBEAT_STALE",
          severity: "critical",
          count: 1,
          samples: [detail],
        },
      ]
    : [],
};

console.log(JSON.stringify({ ok: !stale, stale, detail, dryRun }, null, 2));

if (stale && notify && !dryRun) {
  const file = path.join(alertsDir, "pending-heartbeat-notify.json");
  writeFileSync(file, JSON.stringify(payload, null, 2));
  spawnSync(process.execPath, [path.join(root, "scripts", "ops-notify.mjs"), "--file", file], {
    cwd: root,
    stdio: "inherit",
  });
}

process.exit(stale ? 1 : 0);
