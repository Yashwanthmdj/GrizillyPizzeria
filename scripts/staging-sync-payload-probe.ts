import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = path.resolve("staging/load-runs", `payload-${Date.now()}`);
mkdirSync(dir, { recursive: true });
process.env["GRIZZLY_DATA_DIR"] = dir;
process.env["INTERAKT_ENABLED"] = "false";
process.env["RAZORPAY_MODE"] = "test";

const { resetDbClientForTests } = await import("../src/data/db");
resetDbClientForTests();
const repo = await import("../src/data/repo");
const { setStaffPasswordForTests } = await import("../src/data/staff-security");
const { subscribeSync, resetSyncBusForTests } = await import("../src/data/sync-bus");

resetSyncBusForTests();
await repo.ensureSeed();
await setStaffPasswordForTests("kitchen.outlet1", "KitchenLoad#Test1", {
  role: "kitchen",
  outletId: "o1",
  name: "K",
});

const events: unknown[] = [];
subscribeSync((e) => events.push(e));

const guest = await repo.identifyCustomer({ name: "Pay", phone: "918888777666" });
const auth = {
  kind: "customer" as const,
  phone: guest.phone,
  customerName: guest.name,
  credentialVersion: 1,
};
const menu = (await repo.snapshot({ customer: auth })).menu;
const item = menu[0]!;
const order = await repo.placeOrder(auth, {
  payment: "online",
  awaitPayment: true,
  name: "Pay",
  cart: [
    {
      key: "k",
      lineId: "l",
      itemId: item.id,
      name: item.name,
      image: "",
      veg: true,
      toppings: [],
      unitPrice: item.price,
      qty: 1,
      prepMinutes: 8,
      lineStatus: "queued",
    },
  ],
  outletId: "o1",
  redeemStepId: null,
  couponCode: null,
});
const kauth = {
  kind: "staff" as const,
  username: "kitchen.outlet1",
  role: "kitchen" as const,
  outletId: "o1",
  staffName: "K",
  credentialVersion: 1,
};
await repo.setOrderStatus(kauth, order.id, "Accepted");
await repo.setOrderStatus(kauth, order.id, "Preparing");
await repo.setMenuAvailability(kauth, item.id, "o1", false);
await repo.setMenuAvailability(kauth, item.id, "o1", true);

const sizes = events.map((e) => {
  const type = (e as { type?: string }).type ?? "unknown";
  return { type, bytes: Buffer.byteLength(JSON.stringify(e), "utf8") };
});
const sorted = [...sizes].sort((a, b) => a.bytes - b.bytes);
const max = sorted.at(-1)?.bytes ?? 0;
const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]?.bytes ?? 0;
const report = {
  n: sizes.length,
  maxBytes: max,
  p95Bytes: p95,
  under5KB: max < 5120,
  samples: sizes,
};
writeFileSync("staging/reports/sync-payload-probe.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
