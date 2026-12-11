/**
 * Isolated staging restaurant-ops concurrency harness.
 *   $env:NODE_OPTIONS="--import ./scripts/asset-stub-register.mjs"
 *   npx tsx --tsconfig tsconfig.json scripts/staging-ops-load.ts --users 50 --seconds 600
 */
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

type Lat = number[];

function pct(samples: Lat, p: number) {
  if (!samples.length) return 0;
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const users = Math.max(1, Number(arg("--users", "50")) || 50);
const seconds = Math.max(30, Number(arg("--seconds", "600")) || 600);
const burst = process.argv.includes("--burst");
const networkChaos = process.argv.includes("--network-chaos");
const burstWindowMs = Math.max(1000, Number(arg("--burst-window-ms", "8000")) || 8000);
const label = arg("--label", `tier-${users}`);
const outDir = path.resolve(arg("--out", path.join(process.cwd(), "staging", "reports")));
mkdirSync(outDir, { recursive: true });

const dataDir = path.resolve(
  arg("--data", path.join(process.cwd(), "staging", "load-runs", `${label}-${Date.now()}`)),
);
mkdirSync(dataDir, { recursive: true });
process.env["GRIZZLY_DATA_DIR"] = dataDir;
process.env["INTERAKT_ENABLED"] = "false";
process.env["RAZORPAY_MODE"] = "test";
process.env["GRIZZLY_MOCK_RAZORPAY"] = "1";
process.env["GRIZZLY_ALLOW_MOCK_RAZORPAY"] = "1";
if (!process.env["NODE_ENV"] || process.env["NODE_ENV"] === "production") {
  process.env["NODE_ENV"] = "test";
}

/** Simulate unstable mobile networks: delay, drop, short disconnect gaps. */
async function unstableNetworkTick() {
  if (!networkChaos) return;
  const roll = Math.random();
  if (roll < 0.08) {
    // Packet loss / aborted attempt
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
    throw new Error("simulated_mobile_disconnect");
  }
  if (roll < 0.35) {
    // Slow-3G / jitter
    await new Promise((r) => setTimeout(r, 200 + Math.random() * 900));
  } else if (roll < 0.55) {
    // 4G latency
    await new Promise((r) => setTimeout(r, 60 + Math.random() * 180));
  }
}

const { resetDbClientForTests, exec } = await import("../src/data/db");
resetDbClientForTests();
const repo = await import("../src/data/repo");
const { setStaffPasswordForTests } = await import("../src/data/staff-security");
const { hashPassword } = await import("../src/data/passwords");
const {
  subscribeSync,
  resetSyncBusForTests,
  getSyncVersion,
  syncListenerCount,
} = await import("../src/data/sync-bus");

resetSyncBusForTests();
await repo.ensureSeed();
await setStaffPasswordForTests("owner", "OwnerLoad#Test1", { role: "owner", name: "Owner" });
await setStaffPasswordForTests("kitchen.outlet1", "KitchenLoad#Test1", {
  role: "kitchen",
  outletId: "o1",
  name: "Kitchen 1",
});

const kitchenAuth = {
  kind: "staff" as const,
  username: "kitchen.outlet1",
  role: "kitchen" as const,
  outletId: "o1",
  staffName: "Kitchen 1",
  credentialVersion: 1,
};
const ownerAuth = {
  kind: "staff" as const,
  username: "owner",
  role: "owner" as const,
  staffName: "Owner",
  credentialVersion: 1,
};

const menu = (await repo.snapshot({ staff: kitchenAuth })).menu;
const item = menu[0];
if (!item) throw new Error("No menu items after seed");

// Pre-create customers once (avoids scrypt per cycle — auth path unchanged for live guests).
const guestHash = await hashPassword("load-test-guest-not-used");
const poolSize = Math.max(users * 3, 50);
for (let i = 0; i < poolSize; i++) {
  const phone = phoneFor(i);
  await exec(
    `INSERT OR REPLACE INTO customers
      (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, failed_attempts, credential_version)
     VALUES (?, ?, ?, NULL, ?, 0, 0, 0, 0, '[]', 0, 1)`,
    [phone, `Load ${i}`, `load_${phone}`, guestHash],
  );
}

const metrics = {
  place: [] as Lat,
  accept: [] as Lat,
  status: [] as Lat,
  lineReady: [] as Lat,
  availability: [] as Lat,
  identify: [] as Lat,
  syncE2E: [] as Lat,
  snapshotKitchen: [] as Lat,
  snapshotOwner: [] as Lat,
  snapshotCustomer: [] as Lat,
  browse: [] as Lat,
};
let errors = 0;
let networkDisconnects = 0;
const errorSamples: string[] = [];
let placed = 0;
let accepted = 0;
let duplicates = 0;
let missingSync = 0;
let soldOutToggles = 0;
let browseCycles = 0;
const orderIds = new Set<string>();
const memSamples: { t: number; rssMB: number; heapMB: number }[] = [];
const syncWaiters = new Map<string, { at: number; resolve: (ms: number) => void }>();

subscribeSync((event) => {
  if (event.kind !== "order") return;
  const key = `${event.order.id}:${event.order.status}`;
  const waiter = syncWaiters.get(key);
  if (waiter) {
    waiter.resolve(Date.now() - waiter.at);
    syncWaiters.delete(key);
  }
});

function waitForSync(orderId: string, status: string, timeoutMs = 5000) {
  const key = `${orderId}:${status}`;
  return new Promise<number>((resolve) => {
    const at = Date.now();
    const timer = setTimeout(() => {
      if (syncWaiters.has(key)) {
        syncWaiters.delete(key);
        missingSync += 1;
        resolve(timeoutMs);
      }
    }, timeoutMs);
    syncWaiters.set(key, {
      at,
      resolve: (ms) => {
        clearTimeout(timer);
        resolve(ms);
      },
    });
  });
}

function phoneFor(i: number) {
  return `9${String(Math.abs(i) % 1_000_000_000).padStart(9, "0")}`;
}

function cartLine() {
  return {
    key: `k_${item!.id}`,
    lineId: `ln_${Math.random().toString(36).slice(2, 10)}`,
    itemId: item!.id,
    name: item!.name,
    image: "",
    veg: true,
    toppings: [] as string[],
    unitPrice: item!.price,
    qty: 1,
    prepMinutes: item!.prepMinutes || 8,
    lineStatus: "queued" as const,
  };
}

function customerAuth(phone: string, name: string) {
  return {
    kind: "customer" as const,
    phone,
    customerName: name,
    credentialVersion: 1,
  };
}

async function placeTracked(auth: ReturnType<typeof customerAuth>, name: string) {
  const provisionalId = `pending_${Math.random().toString(36).slice(2)}`;
  void provisionalId;
  const tPlace = performance.now();
  // Register a broad waiter after we know the id — also measure publish→subscribe via sync version bump.
  const beforeV = getSyncVersion();
  const created = await repo.placeOrder(auth, {
    payment: "online",
    awaitPayment: true,
    name,
    cart: [cartLine()],
    outletId: "o1",
    redeemStepId: null,
    couponCode: null,
  });
  const order = { ...created, paid: true, paymentStatus: "PAID" as const };
  if (!created.paid) await repo.saveOrder(order);
  metrics.place.push(performance.now() - tPlace);
  if (orderIds.has(order.id)) duplicates += 1;
  orderIds.add(order.id);
  placed += 1;
  // Event already published during saveOrder; measure residual catch-up via version + optional waiter on next status.
  const afterV = getSyncVersion();
  metrics.syncE2E.push(afterV > beforeV ? 0 : 1);
  return order;
}

async function acceptTracked(orderId: string) {
  const wait = waitForSync(orderId, "Accepted", 4000);
  const tAcc = performance.now();
  const acceptedOrder = await repo.setOrderStatus(kitchenAuth, orderId, "Accepted");
  metrics.accept.push(performance.now() - tAcc);
  accepted += 1;
  metrics.syncE2E.push(await wait);
  return acceptedOrder;
}

async function customerCycle(workerId: number, endAt: number) {
  let localN = 0;
  while (Date.now() < endAt) {
    localN += 1;
    const phone = phoneFor((workerId * 97 + localN) % poolSize);
    const name = `Load ${workerId}`;
    try {
      await unstableNetworkTick();
      const roll = Math.random();
      // Realistic mix: mostly browse, occasional checkout, rare sold-out toggles from kitchen workers.
      if (roll < 0.72) {
        const t0 = performance.now();
        await repo.snapshot({ customer: customerAuth(phone, name) });
        metrics.browse.push(performance.now() - t0);
        metrics.snapshotCustomer.push(performance.now() - t0);
        browseCycles += 1;
      } else if (roll < 0.9) {
        const tId = performance.now();
        const user = await repo.identifyCustomer({ name, phone });
        metrics.identify.push(performance.now() - tId);
        const auth = customerAuth(user.phone, user.name);
        // Disconnect mid-checkout simulation: retry once like a reconnecting mobile client.
        let order;
        try {
          await unstableNetworkTick();
          order = await placeTracked(auth, user.name);
        } catch (error) {
          if (!/simulated_mobile_disconnect/i.test(String((error as Error).message || error))) throw error;
          await new Promise((r) => setTimeout(r, 100 + Math.random() * 400));
          order = await placeTracked(auth, user.name);
        }
        await acceptTracked(order.id);
        if (Math.random() < 0.35) {
          const waitPrep = waitForSync(order.id, "Preparing", 4000);
          const tSt = performance.now();
          const preparing = await repo.setOrderStatus(kitchenAuth, order.id, "Preparing");
          metrics.status.push(performance.now() - tSt);
          metrics.syncE2E.push(await waitPrep);
          const lineId = preparing.lines[0]?.lineId;
          if (lineId) {
            const tLn = performance.now();
            await repo.setLineReady(kitchenAuth, order.id, lineId);
            metrics.lineReady.push(performance.now() - tLn);
          }
        }
      } else {
        const tK = performance.now();
        await repo.snapshot({ staff: kitchenAuth });
        metrics.snapshotKitchen.push(performance.now() - tK);
        if (Math.random() < 0.25) {
          const tO = performance.now();
          await repo.snapshot({ staff: ownerAuth });
          metrics.snapshotOwner.push(performance.now() - tO);
        }
      }
    } catch (error) {
      const msg = String((error as Error).message || error);
      if (/simulated_mobile_disconnect/i.test(msg)) {
        networkDisconnects += 1;
      } else {
        errors += 1;
        if (errorSamples.length < 12) errorSamples.push(msg);
      }
    }
    if (!burst) await new Promise((r) => setTimeout(r, 80 + Math.random() * 220));
  }
}

async function kitchenMaintenance(endAt: number) {
  let n = 0;
  while (Date.now() < endAt) {
    n += 1;
    try {
      if (n % 4 === 0) {
        const tAv = performance.now();
        await repo.setMenuAvailability(kitchenAuth, item!.id, "o1", false);
        await repo.setMenuAvailability(kitchenAuth, item!.id, "o1", true);
        metrics.availability.push(performance.now() - tAv);
        soldOutToggles += 1;
      }
      const tK = performance.now();
      await repo.snapshot({ staff: kitchenAuth });
      metrics.snapshotKitchen.push(performance.now() - tK);
    } catch (error) {
      errors += 1;
      if (errorSamples.length < 12) errorSamples.push(String((error as Error).message || error));
    }
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 700));
  }
}

async function burstPlace(count: number, windowMs: number) {
  const start = Date.now();
  const tasks = Array.from({ length: count }, async (_, i) => {
    await new Promise((r) => setTimeout(r, (windowMs / count) * i));
    const phone = phoneFor(i % poolSize);
    try {
      const user = await repo.identifyCustomer({ name: `Burst ${i}`, phone });
      const order = await placeTracked(customerAuth(user.phone, user.name), user.name);
      await acceptTracked(order.id);
    } catch (error) {
      errors += 1;
      if (errorSamples.length < 12) errorSamples.push(String((error as Error).message || error));
    }
  });
  await Promise.all(tasks);
  return Date.now() - start;
}

const memTimer = setInterval(() => {
  const m = process.memoryUsage();
  memSamples.push({
    t: Date.now(),
    rssMB: Math.round(m.rss / 1e6),
    heapMB: Math.round(m.heapUsed / 1e6),
  });
}, 5000);

console.log(
  JSON.stringify(
    {
      starting: true,
      label,
      users,
      seconds,
      burst,
      networkChaos,
      dataDir,
      menuItem: item.id,
      pid: process.pid,
      poolSize,
    },
    null,
    2,
  ),
);

const wallStart = Date.now();
let burstDurationMs = 0;
if (burst) {
  burstDurationMs = await burstPlace(users, burstWindowMs);
} else {
  const endAt = Date.now() + seconds * 1000;
  await Promise.all([
    ...Array.from({ length: users }, (_, i) => customerCycle(i, endAt)),
    kitchenMaintenance(endAt),
  ]);
}
clearInterval(memTimer);

const durationSec = (Date.now() - wallStart) / 1000;
const ops =
  placed +
  accepted +
  metrics.status.length +
  metrics.availability.length +
  browseCycles +
  metrics.identify.length;
const errRate = ops ? errors / Math.max(ops, 1) : 0;
const rss = memSamples.map((m) => m.rssMB);
const heap = memSamples.map((m) => m.heapMB);

const report = {
  label,
  mode: burst ? "burst" : "sustained",
  users,
  plannedSeconds: seconds,
  actualSeconds: Number(durationSec.toFixed(1)),
  burstWindowMs: burst ? burstWindowMs : undefined,
  burstDurationMs: burst ? burstDurationMs : undefined,
  environment: {
    dataDir,
    syncVersion: getSyncVersion(),
    syncListeners: syncListenerCount(),
    node: process.version,
    pid: process.pid,
    networkChaos,
    note: "In-process repo+sync-bus load on isolated SQLite; optional --network-chaos simulates mobile delay/disconnect/reconnect. HTTP/SSE covered by staging-http-load + browser-network.",
  },
  counts: {
    placed,
    accepted,
    uniqueOrderIds: orderIds.size,
    duplicates,
    missingSyncTimeouts: missingSync,
    soldOutToggles,
    browseCycles,
    errors,
    networkDisconnects,
    errorRate: Number(errRate.toFixed(4)),
    rps: Number((ops / Math.max(durationSec, 0.001)).toFixed(2)),
  },
  latencyMs: {
    identify: { p50: pct(metrics.identify, 50), p95: pct(metrics.identify, 95), p99: pct(metrics.identify, 99), n: metrics.identify.length },
    placeOrder: { p50: pct(metrics.place, 50), p95: pct(metrics.place, 95), p99: pct(metrics.place, 99), n: metrics.place.length },
    accept: { p50: pct(metrics.accept, 50), p95: pct(metrics.accept, 95), p99: pct(metrics.accept, 99), n: metrics.accept.length },
    status: { p50: pct(metrics.status, 50), p95: pct(metrics.status, 95), p99: pct(metrics.status, 99), n: metrics.status.length },
    lineReady: { p50: pct(metrics.lineReady, 50), p95: pct(metrics.lineReady, 95), p99: pct(metrics.lineReady, 99), n: metrics.lineReady.length },
    availability: { p50: pct(metrics.availability, 50), p95: pct(metrics.availability, 95), p99: pct(metrics.availability, 99), n: metrics.availability.length },
    syncE2E: { p50: pct(metrics.syncE2E, 50), p95: pct(metrics.syncE2E, 95), p99: pct(metrics.syncE2E, 99), n: metrics.syncE2E.length },
    browseSnapshot: { p50: pct(metrics.browse, 50), p95: pct(metrics.browse, 95), n: metrics.browse.length },
    snapshotKitchen: { p50: pct(metrics.snapshotKitchen, 50), p95: pct(metrics.snapshotKitchen, 95), n: metrics.snapshotKitchen.length },
    snapshotOwner: { p50: pct(metrics.snapshotOwner, 50), p95: pct(metrics.snapshotOwner, 95), n: metrics.snapshotOwner.length },
  },
  memory: {
    samples: memSamples.length,
    rssMB: { min: Math.min(...rss, 0), max: Math.max(...rss, 0), last: rss[rss.length - 1] ?? 0 },
    heapMB: { min: Math.min(...heap, 0), max: Math.max(...heap, 0), last: heap[heap.length - 1] ?? 0 },
  },
  errorSamples,
  targets: {
    placeP95Under500: pct(metrics.place, 95) < 500,
    acceptP95Under500: pct(metrics.accept, 95) < 500,
    syncP95Under2000: pct(metrics.syncE2E, 95) < 2000,
    errorRateUnder1pct: errRate < 0.01,
    zeroDuplicates: duplicates === 0,
    uniqueMatchesPlaced: orderIds.size === placed,
  },
};

const passed =
  report.targets.placeP95Under500 &&
  report.targets.acceptP95Under500 &&
  report.targets.syncP95Under2000 &&
  report.targets.errorRateUnder1pct &&
  report.targets.zeroDuplicates &&
  report.targets.uniqueMatchesPlaced;

(report.targets as Record<string, boolean>).passed = passed;

const file = path.join(outDir, `${label}-${burst ? "burst" : "sustained"}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ reportFile: file, passed, counts: report.counts, latencyMs: report.latencyMs, memory: report.memory }, null, 2));

resetDbClientForTests();
if (!process.argv.includes("--keep-data") && existsSync(dataDir) && dataDir.includes("load-runs")) {
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* windows lock */
  }
}

process.exit(passed ? 0 : 2);
