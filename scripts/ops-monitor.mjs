#!/usr/bin/env node
/**
 * Read-only production reliability monitor (local / VPS cron — do not auto-activate).
 *
 * - Never modifies orders, payments, refunds, or restarts services.
 * - Never prints phones, names, payment secrets, or full PII.
 * - Writes sanitized findings + deduped alerts under the alerts directory.
 *
 * Usage:
 *   node scripts/ops-monitor.mjs --db ./data/grizzly.db
 *   node scripts/ops-monitor.mjs --db /var/lib/grizzly/grizzly.db --alerts ./ops-alerts --notify
 *
 * --notify only appends/queues owner notifications via ops-notify.mjs (still local-safe).
 */
import { createClient } from "@libsql/client";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { markFindingNotified, shouldNotifyFinding } from "./ops-dedupe.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function flag(name, fallback = "") {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const wantNotify = args.includes("--notify");
const dryRun = args.includes("--dry-run");

const dbPath = path.resolve(flag("--db", path.join(root, "data", "grizzly.db")));
const alertsDir = path.resolve(flag("--alerts", path.join(root, "ops-alerts")));
const cooldownMin = Math.max(5, Number(flag("--cooldown-min", "60")) || 60);
const slowMs = Math.max(500, Number(flag("--slow-ms", "3000")) || 3000);
const heartbeatMaxAgeMin = Math.max(1, Number(flag("--heartbeat-max-age-min", "15")) || 15);

mkdirSync(alertsDir, { recursive: true });
const statePath = path.join(alertsDir, "alert-state.json");
const heartbeatPath = path.join(alertsDir, "heartbeat.json");
const findingsPath = path.join(alertsDir, `findings-${new Date().toISOString().slice(0, 13)}.json`);

function loadState() {
  try {
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    return { lastSent: {} };
  }
}

function saveState(state) {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function readPreviousHeartbeat() {
  try {
    return JSON.parse(readFileSync(heartbeatPath, "utf8"));
  } catch {
    return null;
  }
}

async function query(client, sql, params = []) {
  const result = await client.execute({ sql, args: params });
  return result.rows;
}

function sampleIds(rows, field = "id") {
  return rows.slice(0, 5).map((r) => String(r[field] ?? r["order_id"] ?? "")).filter(Boolean);
}

async function runChecks(client) {
  const findings = [];
  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;

  // Verified PAID payments whose order is missing or not marked paid.
  const paidNoOrder = await query(
    client,
    `SELECT p.id AS payment_id, p.order_id, p.razorpay_payment_id IS NOT NULL AS has_rzp
     FROM payments p
     LEFT JOIN orders o ON o.id = p.order_id
     WHERE p.status = 'PAID' AND p.method = 'PAY_ONLINE'
       AND (o.id IS NULL OR json_extract(o.data, '$.paid') = 0 OR json_extract(o.data, '$.paid') = false)
     LIMIT 20`,
  );
  if (paidNoOrder.length) {
    findings.push({
      code: "PAID_WITHOUT_CONFIRMED_ORDER",
      severity: "critical",
      count: paidNoOrder.length,
      samples: sampleIds(paidNoOrder, "payment_id"),
    });
  }

  // Confirmed online orders without a verified PAID payment row.
  const orderNoPay = await query(
    client,
    `SELECT o.id, o.number
     FROM orders o
     LEFT JOIN payments p ON p.order_id = o.id AND p.method = 'PAY_ONLINE' AND p.status = 'PAID'
     WHERE json_extract(o.data, '$.payment') = 'online'
       AND (json_extract(o.data, '$.paid') = 1 OR json_extract(o.data, '$.paid') = true)
       AND p.id IS NULL
     LIMIT 20`,
  );
  if (orderNoPay.length) {
    findings.push({
      code: "ONLINE_ORDER_PAID_WITHOUT_PAYMENT_ROW",
      severity: "critical",
      count: orderNoPay.length,
      samples: sampleIds(orderNoPay, "id"),
    });
  }

  // Unpaid online orders that somehow have a collection QR token.
  const unpaidQr = await query(
    client,
    `SELECT o.id, o.number
     FROM orders o
     WHERE json_extract(o.data, '$.payment') = 'online'
       AND (json_extract(o.data, '$.paid') = 0 OR json_extract(o.data, '$.paid') = false OR json_extract(o.data, '$.paid') IS NULL)
       AND json_extract(o.data, '$.qrToken') IS NOT NULL
       AND length(COALESCE(json_extract(o.data, '$.qrToken'), '')) > 0
     LIMIT 20`,
  );
  if (unpaidQr.length) {
    findings.push({
      code: "UNPAID_WITH_COLLECTION_QR",
      severity: "critical",
      count: unpaidQr.length,
      samples: sampleIds(unpaidQr, "id"),
    });
  }

  // Duplicate Razorpay payment identifiers.
  const dupPay = await query(
    client,
    `SELECT razorpay_payment_id AS id, COUNT(*) AS c
     FROM payments
     WHERE razorpay_payment_id IS NOT NULL AND razorpay_payment_id != ''
     GROUP BY razorpay_payment_id
     HAVING c > 1
     LIMIT 20`,
  );
  if (dupPay.length) {
    findings.push({
      code: "DUPLICATE_PAYMENT_IDENTIFIERS",
      severity: "critical",
      count: dupPay.length,
      samples: sampleIds(dupPay, "id"),
    });
  }

  // Invalid / suspicious status combinations (online unpaid but past Placed).
  const badTransitions = await query(
    client,
    `SELECT o.id, o.number, o.status
     FROM orders o
     WHERE json_extract(o.data, '$.payment') = 'online'
       AND (json_extract(o.data, '$.paid') = 0 OR json_extract(o.data, '$.paid') = false OR json_extract(o.data, '$.paid') IS NULL)
       AND o.status IN ('Accepted', 'Preparing', 'Ready', 'Collected')
     LIMIT 20`,
  );
  if (badTransitions.length) {
    findings.push({
      code: "INVALID_ORDER_TRANSITION",
      severity: "critical",
      count: badTransitions.length,
      samples: sampleIds(badTransitions, "id"),
    });
  }

  // Historical checkout reuse smell: PAID payment rows sharing checkout_key across different orders.
  const keyReuse = await query(
    client,
    `SELECT checkout_key AS id, COUNT(DISTINCT order_id) AS c
     FROM payments
     WHERE checkout_key IS NOT NULL AND checkout_key != '' AND status = 'PAID'
     GROUP BY checkout_key
     HAVING c > 1
     LIMIT 20`,
  );
  if (keyReuse.length) {
    findings.push({
      code: "HISTORICAL_CHECKOUT_KEY_REUSE",
      severity: "critical",
      count: keyReuse.length,
      samples: sampleIds(keyReuse, "id"),
    });
  }

  // Recent failed payment attempts (verification / checkout failures).
  const failPays = await query(
    client,
    `SELECT id, order_id FROM payments
     WHERE status IN ('FAILED', 'FAILED_VERIFY') OR (error IS NOT NULL AND error != '')
       AND updated_at >= ?
     LIMIT 50`,
    [dayAgo],
  );
  if (failPays.length >= 5) {
    findings.push({
      code: "CHECKOUT_OR_VERIFY_FAILURES",
      severity: "warn",
      count: failPays.length,
      samples: sampleIds(failPays, "id"),
    });
  }

  // Audit log spikes for payment/checkout errors (if present).
  try {
    const auditFails = await query(
      client,
      `SELECT id FROM audit
       WHERE at >= ? AND (action LIKE '%payment%' OR action LIKE '%checkout%' OR detail LIKE '%fail%')
       LIMIT 50`,
      [dayAgo],
    );
    if (auditFails.length >= 15) {
      findings.push({
        code: "API_OR_AUDIT_FAILURE_SPIKE",
        severity: "warn",
        count: auditFails.length,
        samples: sampleIds(auditFails, "id"),
      });
    }
  } catch {
    /* audit table optional / schema drift */
  }

  return findings;
}

function hostPressure() {
  const mem = process.memoryUsage();
  const load = os.loadavg?.() ?? [0, 0, 0];
  const freeMem = os.freemem();
  const totalMem = os.totalmem();
  const usedRatio = 1 - freeMem / Math.max(totalMem, 1);
  const findings = [];
  if (usedRatio > 0.92) {
    findings.push({
      code: "HOST_MEMORY_PRESSURE",
      severity: "warn",
      count: 1,
      samples: [`used=${(usedRatio * 100).toFixed(1)}%`],
    });
  }
  if (load[0] > Math.max(1, os.cpus().length * 1.5)) {
    findings.push({
      code: "HOST_CPU_LOAD",
      severity: "warn",
      count: 1,
      samples: [`load1=${load[0].toFixed(2)}`],
    });
  }
  let dbBytes = 0;
  try {
    dbBytes = statSync(dbPath).size;
  } catch {
    /* missing db */
  }
  if (dbBytes > 1.5 * 1024 * 1024 * 1024) {
    findings.push({
      code: "DATABASE_SIZE_PRESSURE",
      severity: "warn",
      count: 1,
      samples: [`bytes=${dbBytes}`],
    });
  }
  return {
    findings,
    resources: {
      rssMB: Math.round(mem.rss / 1e6),
      heapMB: Math.round(mem.heapUsed / 1e6),
      freeMemMB: Math.round(freeMem / 1e6),
      totalMemMB: Math.round(totalMem / 1e6),
      load1: Number(load[0].toFixed(2)),
      dbBytes,
      slowThresholdMs: slowMs,
      note: "Monitor is read-only; response-time sampling is left to optional log tail / Caddy metrics.",
    },
  };
}

if (!existsSync(dbPath)) {
  console.error(JSON.stringify({ ok: false, error: "DB not found", dbPath }, null, 2));
  process.exit(2);
}

const t0 = Date.now();
const previousHeartbeat = readPreviousHeartbeat();
const client = createClient({ url: `file:${dbPath}`, intMode: "number" });
// Enforce read-only intent: never run mutating SQL in this file.
const { findings: dbFindings } = { findings: await runChecks(client) };
client.close();
const pressure = hostPressure();
const findings = [...dbFindings, ...pressure.findings];

// Self-detection: previous successful run too old ⇒ monitoring gap (does not mutate business DB).
if (previousHeartbeat?.at) {
  const ageMin = (Date.now() - Date.parse(previousHeartbeat.at)) / 60_000;
  if (Number.isFinite(ageMin) && ageMin > heartbeatMaxAgeMin) {
    findings.push({
      code: "MONITOR_HEARTBEAT_STALE",
      severity: "critical",
      count: 1,
      samples: [`ageMin=${ageMin.toFixed(1)}`, `last=${previousHeartbeat.at}`],
    });
  }
} else {
  findings.push({
    code: "MONITOR_HEARTBEAT_MISSING",
    severity: "warn",
    count: 1,
    samples: ["first_run_or_missing_heartbeat"],
  });
}

const elapsedMs = Date.now() - t0;

const report = {
  at: new Date().toISOString(),
  dbPath: path.basename(dbPath),
  elapsedMs,
  findingCount: findings.length,
  findings,
  resources: pressure.resources,
  policy: {
    readOnly: true,
    autoMutateOrders: false,
    autoRefund: false,
    autoRestart: false,
    cooldownMin,
    criticalNewSamplesBypassCooldown: true,
    pii: "ids_only",
  },
};

writeFileSync(findingsPath, JSON.stringify(report, null, 2));
appendFileSync(
  path.join(alertsDir, "monitor.log"),
  `${report.at} findings=${findings.length} elapsedMs=${elapsedMs}\n`,
);

// Heartbeat proves the monitor process itself is alive (owner watches age via cron / Telegram prep).
writeFileSync(
  heartbeatPath,
  JSON.stringify(
    {
      at: report.at,
      ok: true,
      elapsedMs,
      findingCount: findings.length,
      criticalCount: findings.filter((f) => f.severity === "critical").length,
      pid: process.pid,
      readOnly: true,
    },
    null,
    2,
  ),
);

const state = loadState();
const now = Date.now();
const due = [];
const dedupeLog = [];
for (const f of findings) {
  const decision = shouldNotifyFinding(state, f, now, cooldownMin);
  dedupeLog.push({ code: f.code, ...decision });
  if (decision.notify) due.push(f);
}

if (wantNotify && due.length && !dryRun) {
  const notifyScript = path.join(root, "scripts", "ops-notify.mjs");
  const payloadPath = path.join(alertsDir, "pending-notify.json");
  writeFileSync(
    payloadPath,
    JSON.stringify(
      {
        at: report.at,
        findings: due.map((f) => ({
          code: f.code,
          severity: f.severity,
          count: f.count,
          samples: f.samples,
        })),
      },
      null,
      2,
    ),
  );
  const result = spawnSync(process.execPath, [notifyScript, "--file", payloadPath], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status === 0) {
    for (const f of due) markFindingNotified(state, f, now);
    saveState(state);
  } else {
    console.error(result.stderr || result.stdout || "notify failed");
  }
} else if (due.length) {
  console.log(
    JSON.stringify(
      { notifyWouldFire: due.map((d) => d.code), cooldownMin, dedupeLog },
      null,
      2,
    ),
  );
}

console.log(
  JSON.stringify(
    {
      ok: true,
      findingsPath,
      heartbeatPath,
      findingCount: findings.length,
      critical: findings.filter((f) => f.severity === "critical").map((f) => f.code),
      elapsedMs,
      overhead: { rssMB: pressure.resources.rssMB, elapsedMs },
    },
    null,
    2,
  ),
);

process.exit(findings.some((f) => f.severity === "critical") ? 1 : 0);
