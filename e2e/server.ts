/**
 * Isolated synthetic shop API for Playwright e2e.
 * Uses the real repo/payments layer + mocked Razorpay. Never charges real cards.
 *
 *   npx tsx e2e/server.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, ".tmp-e2e-server", `run-${Date.now()}`);
mkdirSync(dataDir, { recursive: true });
process.env["GRIZZLY_DATA_DIR"] = dataDir;
process.env["INTERAKT_ENABLED"] = "false";
process.env["RAZORPAY_MODE"] = "test";
process.env["RAZORPAY_KEY_ID"] = "rzp_test_e2e_harness";
process.env["RAZORPAY_KEY_SECRET"] = "e2e_secret_harness_0001";
process.env["GRIZZLY_MOCK_RAZORPAY"] = "1";
process.env["GRIZZLY_ALLOW_MOCK_RAZORPAY"] = "1";
if (!process.env["NODE_ENV"] || process.env["NODE_ENV"] === "production") {
  process.env["NODE_ENV"] = "test";
}

const { resetDbClientForTests } = await import("../src/data/db");
resetDbClientForTests();
const { resetSyncBusForTests } = await import("../src/data/sync-bus");
resetSyncBusForTests();
const repo = await import("../src/data/repo");
const payments = await import("../src/data/payments");
const { forceTestOutletOpen } = await import("../src/data/test-force-outlet-open");
const { evaluateScan } = await import("../src/services/scan");
const { isCollectionQrVisible } = await import("../src/services/collection-qr");

await repo.ensureSeed();
await forceTestOutletOpen();

let rzpSeq = 0;

function json(res: ServerResponse, status: number, body: unknown) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  });
  res.end(raw);
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function customerAuth(phone: string, name: string) {
  return {
    kind: "customer" as const,
    phone,
    customerName: name,
    credentialVersion: 1,
  };
}

function kitchenAuth() {
  return {
    kind: "staff" as const,
    username: "kitchen.outlet1",
    role: "kitchen" as const,
    outletId: "o1",
    staffName: "Kitchen",
    credentialVersion: 1,
  };
}

async function cartFor(auth: ReturnType<typeof customerAuth>) {
  const menu = (await repo.snapshot({ customer: auth })).menu;
  const item = menu.find((m) => m.availability?.["o1"] !== false) ?? menu[0]!;
  return [
    {
      key: "k1",
      lineId: "ln1",
      itemId: item.id,
      name: item.name,
      image: "",
      veg: true as const,
      toppings: [] as string[],
      unitPrice: item.price,
      qty: 1,
      prepMinutes: item.prepMinutes ?? 8,
      lineStatus: "queued" as const,
    },
  ];
}

function signPayment(orderId: string, paymentId: string) {
  const secret = process.env["RAZORPAY_KEY_SECRET"]!;
  return createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
}

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Grizzly E2E Harness</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
    button { margin: 0.25rem 0.25rem 0.25rem 0; padding: 0.5rem 0.75rem; }
    #log { white-space: pre-wrap; background: #111; color: #0f0; padding: 1rem; min-height: 8rem; }
    .row { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.5rem 0; }
    input { padding: 0.4rem; }
  </style>
</head>
<body>
  <h1>Grizzly E2E Harness</h1>
  <p>Synthetic payments only. No live Razorpay charges.</p>
  <div class="row">
    <input id="name" value="E2E Guest" />
    <input id="phone" value="919900200001" />
    <input id="checkoutKey" value="" placeholder="checkout key (auto)" style="min-width:16rem" />
  </div>
  <div class="row">
    <button id="btnIdentify" type="button">Identify</button>
    <button id="btnStart" type="button">Pay Online</button>
    <button id="btnStartAgain" type="button">Pay Online Again</button>
    <button id="btnAbandon" type="button">Simulate Abandon</button>
    <button id="btnCapture" type="button">Simulate Capture</button>
    <button id="btnDisconnect" type="button">Capture + Disconnect Recovery</button>
    <button id="btnKitchen" type="button">Kitchen Lifecycle</button>
    <button id="btnScan" type="button">Scan / Collect</button>
    <button id="btnCounter" type="button">Counter Order</button>
    <button id="btn587" type="button">Historical #587 Reuse</button>
    <button id="btnRefreshSim" type="button">Persist Attempt (refresh)</button>
  </div>
  <pre id="log"></pre>
  <script>
    const STORAGE_KEY = "grizzly_checkout_attempt_v1";
    const TTL = 2 * 60 * 60 * 1000;
    const logEl = document.getElementById("log");
    const state = { orderId: null, razorpayOrderId: null, amountPaise: 0, authPhone: null, authName: null };

    function log(msg, data) {
      const line = data === undefined ? String(msg) : String(msg) + " " + JSON.stringify(data);
      logEl.textContent += line + "\\n";
      window.__e2eLast = { msg: String(msg), data };
      window.__e2eLog = (window.__e2eLog || []).concat([line]);
    }

    function fingerprint() {
      return "fp_" + (document.getElementById("name").value || "guest") + "_" +
        (document.getElementById("phone").value || "");
    }

    function resolveAttempt() {
      const fp = fingerprint();
      const now = Date.now();
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed.fingerprint === fp && now - parsed.createdAt <= TTL) {
            document.getElementById("checkoutKey").value = parsed.key;
            return parsed.key;
          }
        }
      } catch {}
      const key = "chk_e2e_" + Math.random().toString(36).slice(2, 12);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ fingerprint: fp, key, createdAt: now }));
      document.getElementById("checkoutKey").value = key;
      return key;
    }

    function rotateAttempt() {
      const fp = fingerprint();
      const key = "chk_e2e_" + Math.random().toString(36).slice(2, 12);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ fingerprint: fp, key, createdAt: Date.now() }));
      document.getElementById("checkoutKey").value = key;
      return key;
    }

    async function api(pathname, body) {
      const res = await fetch(pathname, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }

    async function identify() {
      const name = document.getElementById("name").value;
      const phone = document.getElementById("phone").value;
      const data = await api("/api/identify", { name, phone });
      state.authName = data.name;
      state.authPhone = data.phone;
      log("identified", data);
      return data;
    }

    async function startPay() {
      await identify();
      let key = document.getElementById("checkoutKey").value || resolveAttempt();
      try {
        const data = await api("/api/checkout/start", {
          name: state.authName,
          phone: state.authPhone,
          checkoutKey: key,
        });
        state.orderId = data.orderId;
        state.razorpayOrderId = data.razorpayOrderId;
        state.amountPaise = data.amountPaise;
        log("checkout_started", data);
        window.__e2eSession = data;
        return data;
      } catch (err) {
        if (/already completed/i.test(String(err.message))) {
          key = rotateAttempt();
          const data = await api("/api/checkout/start", {
            name: state.authName,
            phone: state.authPhone,
            checkoutKey: key,
          });
          state.orderId = data.orderId;
          state.razorpayOrderId = data.razorpayOrderId;
          state.amountPaise = data.amountPaise;
          log("checkout_rotated_retry", data);
          window.__e2eSession = data;
          return data;
        }
        throw err;
      }
    }

    document.getElementById("btnIdentify").onclick = () => identify().catch((e) => log("error", e.message));
    document.getElementById("btnStart").onclick = () => startPay().catch((e) => log("error", e.message));
    document.getElementById("btnStartAgain").onclick = () => startPay().catch((e) => log("error", e.message));
    document.getElementById("btnAbandon").onclick = async () => {
      try {
        const status = await api("/api/payment/status", { orderId: state.orderId, phone: state.authPhone });
        log("abandon_status", status);
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnCapture").onclick = async () => {
      try {
        const data = await api("/api/payment/capture", {
          razorpayOrderId: state.razorpayOrderId,
          amountPaise: state.amountPaise,
        });
        localStorage.removeItem(STORAGE_KEY);
        log("captured", data);
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnDisconnect").onclick = async () => {
      try {
        const data = await api("/api/payment/capture", {
          razorpayOrderId: state.razorpayOrderId,
          amountPaise: state.amountPaise,
        });
        // Simulate client never receiving the response — recovery via confirm.
        const recovered = await api("/api/payment/confirm", {
          orderId: state.orderId,
          phone: state.authPhone,
        });
        localStorage.removeItem(STORAGE_KEY);
        log("disconnect_recovered", { captured: data, recovered });
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnKitchen").onclick = async () => {
      try {
        const data = await api("/api/kitchen/lifecycle", { orderId: state.orderId });
        log("kitchen", data);
        window.__e2eKitchen = data;
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnScan").onclick = async () => {
      try {
        const data = await api("/api/kitchen/collect", { orderId: state.orderId });
        log("collect", data);
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnCounter").onclick = async () => {
      try {
        await identify();
        const data = await api("/api/counter/place", {
          name: state.authName,
          phone: state.authPhone,
          checkoutKey: "chk_counter_" + Math.random().toString(36).slice(2, 10),
        });
        log("counter", data);
        window.__e2eCounter = data;
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btn587").onclick = async () => {
      try {
        await identify();
        const data = await api("/api/scenario/587", {
          name: state.authName,
          phone: state.authPhone,
        });
        log("scenario_587", data);
        window.__e2e587 = data;
      } catch (e) { log("error", e.message); }
    };
    document.getElementById("btnRefreshSim").onclick = () => {
      const key = resolveAttempt();
      log("attempt_persisted", { key });
    };
    // Do not auto-mint an attempt on load — that would bind the default form fingerprint
    // and break refresh / returning-session tests.
    window.__e2eReady = true;
  </script>
</body>
</html>`;

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    });
    res.end();
    return;
  }

  const url = new URL(req.url || "/", "http://127.0.0.1");

  try {
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/checkout")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE_HTML);
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, { ok: true, dataDir });
      return;
    }

    const body = req.method === "POST" ? await readBody(req) : {};

    if (url.pathname === "/api/identify") {
      const guest = await repo.identifyCustomer({
        name: String(body["name"] || "Guest"),
        phone: String(body["phone"] || "919900200001"),
      });
      json(res, 200, { ok: true, phone: guest.phone, name: guest.name });
      return;
    }

    if (url.pathname === "/api/checkout/start") {
      const phone = String(body["phone"]);
      const name = String(body["name"]);
      const auth = customerAuth(phone, name);
      const cart = await cartFor(auth);
      const session = await payments.startOnlineCheckout(auth, {
        name,
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: String(body["checkoutKey"]),
      });
      json(res, 200, { ok: true, ...session });
      return;
    }

    if (url.pathname === "/api/payment/status") {
      const auth = customerAuth(String(body["phone"]), "Guest");
      const status = await payments.paymentStatus(
        { customer: auth, staff: null },
        String(body["orderId"]),
      );
      json(res, 200, { ok: true, ...status });
      return;
    }

    if (url.pathname === "/api/payment/capture") {
      const razorpayOrderId = String(body["razorpayOrderId"]);
      const amountPaise = Number(body["amountPaise"]);
      const paymentId = `pay_e2e_${++rzpSeq}`;
      const payment = {
        id: paymentId,
        order_id: razorpayOrderId,
        amount: amountPaise,
        currency: "INR",
        status: "captured",
        captured: true,
      };
      const order = await payments.settleCapturedPayment({ razorpayOrderId, payment });
      json(res, 200, {
        ok: true,
        orderId: order.id,
        number: order.number,
        paid: order.paid,
        signature: signPayment(razorpayOrderId, paymentId),
        paymentId,
      });
      return;
    }

    if (url.pathname === "/api/payment/confirm") {
      const order = await payments.reconcileOnlinePayment(
        customerAuth(String(body["phone"]), "Guest"),
        String(body["orderId"]),
      );
      json(res, 200, {
        ok: true,
        orderId: order.id,
        paid: order.paid,
        number: order.number,
        status: order.status,
      });
      return;
    }

    if (url.pathname === "/api/kitchen/lifecycle") {
      const orderId = String(body["orderId"]);
      let order = await repo.getOrderById(orderId);
      if (!order) throw new Error("Order not found.");
      if (!order.paid) throw new Error("Order is not paid.");
      const k = kitchenAuth();
      order = await repo.setOrderStatus(k, orderId, "Accepted");
      order = await repo.setOrderStatus(k, orderId, "Preparing");
      order = await repo.setOrderStatus(k, orderId, "Ready");
      json(res, 200, {
        ok: true,
        status: order.status,
        qrVisible: isCollectionQrVisible(order),
        qrToken: order.qrToken ?? null,
        number: order.number,
      });
      return;
    }

    if (url.pathname === "/api/kitchen/collect") {
      const orderId = String(body["orderId"]);
      const order = await repo.getOrderById(orderId);
      if (!order) throw new Error("Order not found.");
      const scan = evaluateScan([order], String(order.number), "o1");
      if (!scan.ok) throw new Error(scan.reason || "Scan rejected");
      const collected = await repo.confirmPickup(kitchenAuth(), orderId);
      let reuseError: string | null = null;
      try {
        await repo.confirmPickup(kitchenAuth(), orderId);
      } catch (error) {
        reuseError = error instanceof Error ? error.message : String(error);
      }
      json(res, 200, {
        ok: true,
        qrUsed: collected.qrUsed,
        status: collected.status,
        reuseRejected: !!reuseError,
        reuseError,
      });
      return;
    }

    if (url.pathname === "/api/counter/place") {
      const auth = customerAuth(String(body["phone"]), String(body["name"]));
      const cart = await cartFor(auth);
      // Customer Pay-at-counter placement stays closed in placeOrder(); this synthesizes a
      // kitchen counter ticket to verify the preserved unpaid Preparing scan workflow.
      const seeded = await repo.placeOrderUnlocked(auth, {
        payment: "online",
        awaitPayment: true,
        name: String(body["name"]),
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: String(body["checkoutKey"]),
      });
      await repo.saveOrder({
        ...seeded,
        payment: "counter",
        paid: false,
        paymentStatus: "UNPAID",
      });
      const k = kitchenAuth();
      let current = await repo.setOrderStatus(k, seeded.id, "Accepted");
      current = await repo.setOrderStatus(k, current.id, "Preparing");
      // Counter Preparing may hand over when a line is ready (order-number entry).
      const lineId = current.lines[0]?.lineId;
      if (lineId) current = await repo.setLineReady(k, current.id, lineId);
      const scan = evaluateScan([current], String(current.number), "o1");
      json(res, 200, {
        ok: true,
        orderId: current.id,
        number: current.number,
        paid: current.paid,
        payment: current.payment,
        preparingScanOk: scan.ok,
        scanReason: scan.ok ? null : scan.reason,
      });
      return;
    }

    if (url.pathname === "/api/scenario/587") {
      const auth = customerAuth(String(body["phone"]), String(body["name"]));
      const cart = await cartFor(auth);
      const staleKey = `chk_0j3bjmb_${Date.now().toString(36).slice(-5)}`;
      const first = await repo.placeOrderUnlocked(auth, {
        payment: "online",
        awaitPayment: true,
        name: String(body["name"]),
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: staleKey,
      });
      const daysAgo = Date.now() - 4 * 86_400_000;
      await repo.saveOrder({
        ...first,
        paid: true,
        paymentStatus: "PAID",
        status: "Collected",
        qrToken: `hist_tok_587_${Date.now()}`,
        qrUsed: true,
        createdAt: daysAgo,
      });
      const { exec } = await import("../src/data/db");
      await exec(
        `INSERT INTO payments
          (id, order_id, checkout_key, fingerprint, method, status, amount_paise, currency, created_at, updated_at, paid_at)
         VALUES (?, ?, ?, NULL, 'PAY_ONLINE', 'PAID', ?, 'INR', ?, ?, ?)`,
        [`pay_e2e_587_${Date.now()}`, first.id, staleKey, Math.round(first.total * 100), daysAgo, daysAgo, daysAgo],
      );

      let rejected = false;
      let rejectMessage = "";
      try {
        await payments.startOnlineCheckout(auth, {
          name: String(body["name"]),
          cart,
          outletId: "o1",
          redeemStepId: null,
          couponCode: null,
          checkoutKey: staleKey,
        });
      } catch (error) {
        rejected = true;
        rejectMessage = error instanceof Error ? error.message : String(error);
      }

      const fresh = await payments.startOnlineCheckout(auth, {
        name: String(body["name"]),
        cart,
        outletId: "o1",
        redeemStepId: null,
        couponCode: null,
        checkoutKey: `chk_e2e_fresh_${Date.now()}`,
      });

      json(res, 200, {
        ok: true,
        historicalId: first.id,
        staleKey,
        staleRejected: rejected,
        rejectMessage,
        freshAlreadyPaid: fresh.alreadyPaid,
        freshOrderId: fresh.orderId,
        freshIsNew: !fresh.alreadyPaid && fresh.orderId !== first.id,
      });
      return;
    }

    json(res, 404, { ok: false, error: "Not found" });
  } catch (error) {
    json(res, 400, {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

const port = Number(process.env["E2E_PORT"] || 4177);
server.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ e2eServer: true, port, dataDir }));
});

function shutdown() {
  server.close(() => {
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
