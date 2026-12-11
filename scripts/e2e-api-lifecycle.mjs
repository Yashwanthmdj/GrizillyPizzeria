#!/usr/bin/env node
/**
 * Headless API lifecycle runner against e2e/server.ts (synthetic payments).
 * Covers the same P0 scenarios as Playwright when a browser binary cannot spawn.
 *
 *   node scripts/e2e-api-lifecycle.mjs
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 4178 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${port}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitHealth(timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(400);
  }
  throw new Error("e2e server failed to become healthy");
}

async function api(pathname, body) {
  const res = await fetch(`${base}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const child = spawn(
  "npx",
  ["tsx", "--import", "./scripts/asset-stub-register.mjs", "e2e/server.ts"],
  {
    cwd: root,
    env: {
      ...process.env,
      E2E_PORT: String(port),
      GRIZZLY_MOCK_RAZORPAY: "1",
      GRIZZLY_ALLOW_MOCK_RAZORPAY: "1",
      NODE_ENV: "test",
      INTERAKT_ENABLED: "false",
      RAZORPAY_MODE: "test",
      RAZORPAY_KEY_ID: "rzp_test_e2e_harness",
      RAZORPAY_KEY_SECRET: "e2e_secret_harness_0001",
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: true,
  },
);

let stderr = "";
child.stderr.on("data", (d) => {
  stderr += String(d);
});
child.stdout.on("data", (d) => {
  stderr += String(d);
});

const results = [];

try {
  await waitHealth();

  // 1. New customer lifecycle
  {
    const id = await api("/api/identify", { name: "API Guest", phone: "919900400001" });
    const start = await api("/api/checkout/start", {
      name: id.name,
      phone: id.phone,
      checkoutKey: "chk_api_new_customer_01",
    });
    assert(!start.alreadyPaid, "new checkout should not be already paid");
    const cap = await api("/api/payment/capture", {
      razorpayOrderId: start.razorpayOrderId,
      amountPaise: start.amountPaise,
    });
    assert(cap.paid, "capture should mark paid");
    const kitchen = await api("/api/kitchen/lifecycle", { orderId: start.orderId });
    assert(kitchen.qrVisible === true && kitchen.status === "Ready", "QR visible at Ready");
    const collect = await api("/api/kitchen/collect", { orderId: start.orderId });
    assert(collect.qrUsed && collect.reuseRejected, "collect once + reuse reject");
    results.push({ name: "new_customer_lifecycle", ok: true });
  }

  // 2. Historical #587
  {
    const id = await api("/api/identify", { name: "raksha", phone: "7879314430" });
    const s587 = await api("/api/scenario/587", { name: id.name, phone: id.phone });
    assert(s587.staleRejected && s587.freshIsNew, "#587 stale reject + fresh new");
    results.push({ name: "historical_587", ok: true });
  }

  // 3. Abandon + idempotent retry
  {
    const id = await api("/api/identify", { name: "Abandon", phone: "919900400002" });
    const start = await api("/api/checkout/start", {
      name: id.name,
      phone: id.phone,
      checkoutKey: "chk_api_abandon_01",
    });
    const status = await api("/api/payment/status", { orderId: start.orderId, phone: id.phone });
    assert(status.paid === false, "abandon remains unpaid");
    const again = await api("/api/checkout/start", {
      name: id.name,
      phone: id.phone,
      checkoutKey: "chk_api_abandon_01",
    });
    assert(again.orderId === start.orderId, "same key retries same order");
    assert(again.razorpayOrderId === start.razorpayOrderId, "same razorpay order");
    results.push({ name: "abandon_idempotent", ok: true });
  }

  // 4. Capture + disconnect recovery
  {
    const id = await api("/api/identify", { name: "Recover", phone: "919900400003" });
    const start = await api("/api/checkout/start", {
      name: id.name,
      phone: id.phone,
      checkoutKey: "chk_api_recover_01",
    });
    const cap = await api("/api/payment/capture", {
      razorpayOrderId: start.razorpayOrderId,
      amountPaise: start.amountPaise,
    });
    const recovered = await api("/api/payment/confirm", { orderId: start.orderId, phone: id.phone });
    assert(cap.paid && recovered.paid, "disconnect recovery paid");
    results.push({ name: "disconnect_recovery", ok: true });
  }

  // 5. Double pay clicks
  {
    const id = await api("/api/identify", { name: "Dbl", phone: "919900400004" });
    const key = "chk_api_double_01";
    const [a, b] = await Promise.all([
      api("/api/checkout/start", { name: id.name, phone: id.phone, checkoutKey: key }),
      api("/api/checkout/start", { name: id.name, phone: id.phone, checkoutKey: key }),
    ]);
    assert(a.orderId === b.orderId, "double click same order");
    assert(a.razorpayOrderId === b.razorpayOrderId, "double click same rzp order");
    results.push({ name: "double_pay_click", ok: true });
  }

  // 6. Counter workflow
  {
    const id = await api("/api/identify", { name: "Counter", phone: "919900400005" });
    const counter = await api("/api/counter/place", {
      name: id.name,
      phone: id.phone,
      checkoutKey: "chk_api_counter_01",
    });
    assert(counter.payment === "counter" && counter.paid === false && counter.preparingScanOk, "counter prep scan");
    results.push({ name: "counter_workflow", ok: true });
  }

  console.log(JSON.stringify({ ok: true, results }, null, 2));
  child.kill("SIGTERM");
  process.exit(0);
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: String(error?.message || error), results, stderr: stderr.slice(-2000) }, null, 2));
  child.kill("SIGTERM");
  process.exit(1);
}
