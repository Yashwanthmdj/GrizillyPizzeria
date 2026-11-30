/**
 * Verify placeOrder retries with the same checkoutKey do not create duplicates,
 * while a different key still creates a legitimate second order.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

process.env["GRIZZLY_DATA_DIR"] = path.resolve(
  "staging/load-runs",
  `dup-retry-${Date.now()}`,
);
process.env["INTERAKT_ENABLED"] = "false";
process.env["RAZORPAY_MODE"] = "test";
mkdirSync(process.env["GRIZZLY_DATA_DIR"], { recursive: true });

const { resetDbClientForTests } = await import("../src/data/db");
resetDbClientForTests();
const repo = await import("../src/data/repo");
const { setStaffPasswordForTests } = await import("../src/data/staff-security");
const { resetSyncBusForTests } = await import("../src/data/sync-bus");

resetSyncBusForTests();
await repo.ensureSeed();
await setStaffPasswordForTests("kitchen.outlet1", "KitchenLoad#Test1", {
  role: "kitchen",
  outletId: "o1",
  name: "Kitchen 1",
});

const guest = await repo.identifyCustomer({ name: "Dup Retry", phone: "919999000111" });
const auth = {
  kind: "customer" as const,
  phone: guest.phone,
  customerName: guest.name,
  credentialVersion: guest.credentialVersion ?? 1,
};
const menu = (await repo.snapshot({ customer: auth })).menu;
const item = menu.find((m) => m.availability?.o1 !== false) ?? menu[0]!;
const cart = [
  {
    key: "k1",
    lineId: "ln1",
    itemId: item.id,
    name: item.name,
    image: item.image ?? "",
    veg: true as const,
    toppings: [] as string[],
    unitPrice: item.price,
    qty: 1,
    prepMinutes: item.prepMinutes ?? 10,
    lineStatus: "queued" as const,
  },
];

const base = {
  payment: "online" as const,
  awaitPayment: true,
  name: "Dup Retry",
  cart,
  outletId: "o1",
  redeemStepId: null,
  couponCode: null,
};

const sameKey = "chk_same_attempt_retry_001";
const [a, b] = await Promise.allSettled([
  repo.placeOrder(auth, { ...base, checkoutKey: sameKey }),
  repo.placeOrder(auth, { ...base, checkoutKey: sameKey }),
]);

const ids: string[] = [];
if (a.status === "fulfilled") ids.push(a.value.id);
if (b.status === "fulfilled") ids.push(b.value.id);
const uniqueSame = [...new Set(ids)];

const other = await repo.placeOrder(auth, {
  ...base,
  checkoutKey: "chk_separate_legit_order_002",
});

const report = {
  sameKeyResults: {
    a: a.status === "fulfilled" ? { id: a.value.id } : { error: String(a.reason) },
    b: b.status === "fulfilled" ? { id: b.value.id } : { error: String(b.reason) },
  },
  sameKeyUniqueIds: uniqueSame,
  separateOrderId: other.id,
  sameKeyCollapsed: uniqueSame.length === 1,
  separateIsDifferent: !uniqueSame.includes(other.id),
  passed: uniqueSame.length === 1 && !uniqueSame.includes(other.id),
};

const out = path.resolve("staging/reports/duplicate-retry-probe.json");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.passed ? 0 : 2);
