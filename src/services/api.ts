/**
 * UI talks only to this module. Mutations hit encrypted-session server functions
 * backed by SQLite. Cart and outlet stay on the device until checkout.
 */
import { uid } from "@/lib/id";
import {
  addWorkerFn,
  adjustPointsFn,
  clockWorkerFn,
  confirmPickupFn,
  customerLogoutFn,
  changeCustomerPasswordFn,
  customerPasswordLoginFn,
  registerCustomerFn,
  identifyCustomerFn,
  createOutletFn,
  sendMarketingCampaignFn,
  setMarketingConsentFn,
  getWhatsAppMarketingDashboardFn,
  previewWhatsAppAudienceFn,
  createWhatsAppCampaignDraftFn,
  dispatchWhatsAppCampaignFn,
  testWhatsAppMarketingFn,
  reconcileWhatsAppOptOutsFn,
  addWhatsAppSuppressionFn,
  optOutWhatsAppCustomerFn,
  retryWhatsAppOptOutInteraktSyncFn,
  removeWhatsAppSuppressionFn,
  deleteCouponFn,
  deleteMenuItemFn,
  deleteOrderFn,
  getAnalyticsFn,
  getShopFn,
  loadProductFn,
  markCounterCollectedFn,
  paymentStatusFn,
  validateCheckoutFn,
  confirmRazorpayPaymentFn,
  getCustomerOrderFn,
  resumeRazorpayCheckoutFn,
  startRazorpayCheckoutFn,
  verifyRazorpayPaymentFn,
  readyFn,
  saveCouponFn,
  saveMessageFn,
  setItemPrepFn,
  setLineReadyFn,
  setOrderStatusFn,
  setWorkerActiveFn,
  staffLoginFn,
  staffLogoutFn,
  updateLoyaltyFn,
  updateOutletFn,
  updateProfileFn,
  updateSettingsFn,
  upsertMenuItemFn,
  setMenuAvailabilityFn,
  rotateStaffPasswordFromEnvFn,
  verifyScanFn,
} from "@/services/rpc";
import { cartSubtotal, unitPrice, validateCoupon } from "./pricing";
import {
  clearCheckoutAttempt,
  resolveCheckoutAttempt,
  rotateCheckoutAttempt,
  type CheckoutAttemptRecord,
} from "./checkout-attempt";
import {
  confirmedOrder,
  optimisticLineReady,
  optimisticMenuAvailability,
  optimisticOrderStatus,
} from "./optimistic";
import {
  advanceSyncVersion,
  getDB,
  getSession,
  refreshShop,
  setSession,
  upsertLocalAttendance,
  upsertLocalMenuItem,
  removeLocalOrder,
  restoreRemovedOrder,
  upsertLocalOrder,
  upsertLocalOutlet,
  upsertLocalWorker,
} from "./store";
import type {
  CartLine,
  Coupon,
  KitchenWorker,
  LoyaltyRule,
  MenuItem,
  Order,
  OrderStatus,
  Outlet,
  ShopSettings,
} from "./types";
import type { Period } from "./analytics";

/** Full snapshot — login / identity / rare owner catalog changes only. */
function bump() {
  return refreshShop();
}

const inflight = new Map<string, Promise<unknown>>();

function singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const pending = run().finally(() => {
    if (inflight.get(key) === pending) inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

export async function selectOutlet(outletId: string) {
  setSession((s) => ({ ...s, outletId }));
}

export function addToCart(
  line: Omit<CartLine, "key" | "lineId" | "lineStatus" | "prepMinutes"> &
    Partial<Pick<CartLine, "lineId" | "lineStatus" | "prepMinutes">>,
) {
  setSession((s) => {
    const item = getDB().menu.find((m) => m.id === line.itemId);
    const prepMinutes = line.prepMinutes || item?.prepMinutes || getDB().settings.defaultPrepMinutes;
    const key = `${line.itemId}|${line.size ?? ""}|${[...line.toppings].sort().join(",")}|${line.note ?? ""}`;
    const existing = s.cart.find((l) => l.key === key);
    const cart = existing
      ? s.cart.map((l) => (l.key === key ? { ...l, qty: l.qty + line.qty } : l))
      : [
          ...s.cart,
          {
            ...line,
            key,
            lineId: line.lineId || `ln_${uid()}`,
            prepMinutes,
            lineStatus: line.lineStatus ?? "queued",
          },
        ];
    return { ...s, cart };
  });
}

export function setQty(key: string, qty: number) {
  setSession((s) => ({
    ...s,
    cart:
      qty <= 0
        ? s.cart.filter((l) => l.key !== key)
        : s.cart.map((l) => (l.key === key ? { ...l, qty } : l)),
  }));
}
export function setRedeem(stepId: string | null) {
  setSession((s) => ({ ...s, redeemStepId: stepId }));
}
export function clearCoupon() {
  setSession((s) => ({ ...s, couponCode: null }));
}
export async function applyCoupon(code: string) {
  const subtotal = cartSubtotal(getSession().cart);
  const coupon = getDB().coupons.find((c) => c.code.toLowerCase() === code.trim().toLowerCase());
  if (!coupon) throw new Error("No coupon with that code.");
  const check = validateCoupon(coupon, subtotal, Date.now());
  if (!check.ok) throw new Error(check.reason);
  setSession((s) => ({ ...s, couponCode: coupon.code }));
  return coupon;
}

export async function customerPasswordLogin(username: string, password: string) {
  const user = await customerPasswordLoginFn({ data: { username, password } });
  setSession((s) => ({ ...s, phone: user.phone, customerName: user.name, signedOut: false }));
  await bump();
  return user;
}

export async function registerCustomer(input: {
  username: string;
  email: string;
  phone: string;
  password: string;
  waMarketingConsent?: boolean;
}) {
  const user = await registerCustomerFn({ data: input });
  setSession((s) => ({ ...s, phone: user.phone, customerName: user.name, signedOut: false }));
  await bump();
  return user;
}

/** Simple name + phone sign-in / checkout identity. */
export async function identifyCustomer(input: {
  name: string;
  phone: string;
  waMarketingConsent?: boolean;
}) {
  const user = await identifyCustomerFn({ data: input });
  setSession((s) => ({ ...s, phone: user.phone, customerName: user.name, signedOut: false }));
  await bump();
  return user;
}

export async function changeCustomerPassword(currentPassword: string, newPassword: string) {
  return changeCustomerPasswordFn({ data: { currentPassword, newPassword } });
}

export async function setWhatsAppMarketingConsent(consented: boolean, source = "account") {
  const result = await setMarketingConsentFn({ data: { consented, source } });
  await bump();
  return result;
}

export async function sendWhatsAppMarketingCampaign(input: {
  phone: string;
  campaignKey: string;
  bodyValues?: string[];
}) {
  return sendMarketingCampaignFn({ data: input });
}

export async function getWhatsAppMarketingDashboard() {
  return getWhatsAppMarketingDashboardFn();
}

export async function previewWhatsAppAudience(input: {
  audience: "all_eligible" | "repeat" | "new" | "inactive" | "high_value" | "selected";
  selectedPhones?: string[];
  highValueMinInr?: number;
  inactiveDays?: number;
}) {
  return previewWhatsAppAudienceFn({ data: input });
}

export async function createWhatsAppCampaignDraft(input: {
  kind: "marketing" | "campaign";
  title: string;
  promotionalOffer?: string;
  campaignName?: string;
  exclusiveOffer?: string;
  offerExpiryDate?: string;
  audience: "all_eligible" | "repeat" | "new" | "inactive" | "high_value" | "selected";
  selectedPhones?: string[];
  highValueMinInr?: number;
  inactiveDays?: number;
}) {
  return createWhatsAppCampaignDraftFn({ data: input });
}

export async function dispatchWhatsAppCampaign(campaignId: string, confirmToken: string) {
  return dispatchWhatsAppCampaignFn({ data: { campaignId, confirmToken } });
}

export async function testWhatsAppMarketing(input: {
  phone: string;
  kind: "marketing" | "campaign";
  promotionalOffer?: string;
  campaignName?: string;
  exclusiveOffer?: string;
  offerExpiryDate?: string;
}) {
  return testWhatsAppMarketingFn({ data: input });
}

export async function reconcileWhatsAppOptOuts(note: string) {
  return reconcileWhatsAppOptOutsFn({ data: { note } });
}

export async function addWhatsAppSuppression(phone: string, reason: string) {
  return addWhatsAppSuppressionFn({ data: { phone, reason } });
}

export async function optOutWhatsAppCustomer(phone: string, reason?: string) {
  return optOutWhatsAppCustomerFn({
    data: { phone, ...(reason ? { reason } : {}) },
  });
}

export async function retryWhatsAppOptOutInteraktSync(phone: string) {
  return retryWhatsAppOptOutInteraktSyncFn({ data: { phone } });
}

export async function removeWhatsAppSuppression(phone: string) {
  return removeWhatsAppSuppressionFn({ data: { phone } });
}

export function signOutCustomer() {
  void customerLogoutFn();
  setSession((s) => ({ ...s, phone: null, customerName: null, signedOut: true }));
}

export async function updateProfile(input: { name: string; email: string }) {
  const next = await updateProfileFn({ data: input });
  setSession((s) => ({ ...s, customerName: next.name }));
  await bump();
}

function checkoutPayload(input: { name: string; notes?: string | undefined; scheduledFor?: number | undefined }) {
  const s = getSession();
  return {
    name: input.name,
    notes: input.notes,
    scheduledFor: input.scheduledFor,
    cart: s.cart,
    outletId: s.outletId,
    redeemStepId: s.redeemStepId,
    couponCode: s.couponCode,
    // Per-attempt key (not a pure cart hash) so a prior paid cart cannot reopen that order.
    checkoutKey: onlineCheckoutKeyFor(s, input),
  };
}

/** Stable cart+options fingerprint for detecting mid-checkout edits (not a DB key). */
function cartContentFingerprint(
  s: ReturnType<typeof getSession>,
  input: { name: string; notes?: string | undefined },
) {
  const raw = JSON.stringify({
    outletId: s.outletId,
    coupon: s.couponCode,
    redeem: s.redeemStepId,
    name: input.name.trim(),
    notes: input.notes?.trim() ?? "",
    lines: s.cart.map((line) => ({
      id: line.itemId,
      size: line.size ?? "",
      toppings: [...line.toppings].sort(),
      qty: line.qty,
      note: line.note ?? "",
    })),
  });
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}_${raw.length.toString(36)}`;
}

/** @deprecated content-hash key — kept only for counter singleFlight grouping. */
function checkoutKeyFor(
  s: ReturnType<typeof getSession>,
  input: { name: string; notes?: string | undefined },
) {
  return `chk_${cartContentFingerprint(s, input)}`;
}

/** In-memory mirror of persisted attempt (SSR-safe); localStorage survives refresh/tabs. */
let onlineCheckoutAttempt: CheckoutAttemptRecord | null = null;

function onlineCheckoutKeyFor(
  s: ReturnType<typeof getSession>,
  input: { name: string; notes?: string | undefined },
) {
  const fingerprint = cartContentFingerprint(s, input);
  onlineCheckoutAttempt = resolveCheckoutAttempt(fingerprint, Date.now(), onlineCheckoutAttempt);
  return onlineCheckoutAttempt.key;
}

/** Force a brand-new checkout key (returning customer / stale completed session recovery). */
function rotateOnlineCheckoutAttempt(
  s: ReturnType<typeof getSession>,
  input: { name: string; notes?: string | undefined },
) {
  const fingerprint = cartContentFingerprint(s, input);
  onlineCheckoutAttempt = rotateCheckoutAttempt(fingerprint);
  return onlineCheckoutAttempt.key;
}

function rememberOrder(orderId: string) {
  setSession((ss) => ({
    ...ss,
    myOrders: ss.myOrders.includes(orderId) ? ss.myOrders : [orderId, ...ss.myOrders],
  }));
}

function finishPaidCheckout(orderId: string) {
  onlineCheckoutAttempt = null;
  clearCheckoutAttempt();
  counterCheckoutAttemptKey = null;
  setSession((ss) => ({
    ...ss,
    cart: [],
    redeemStepId: null,
    couponCode: null,
    myOrders: [orderId, ...ss.myOrders.filter((id) => id !== orderId)],
  }));
}

export async function validateCheckoutCart() {
  const s = getSession();
  const result = await validateCheckoutFn({
    data: {
      cart: s.cart,
      outletId: s.outletId,
      redeemStepId: s.redeemStepId,
      couponCode: s.couponCode,
    },
  });
  if (result.priceChanged) {
    setSession((ss) => ({
      ...ss,
      cart: result.lines.map((line, i) => ({
        ...ss.cart[i]!,
        ...line,
        key: ss.cart[i]!.key,
        lineId: ss.cart[i]!.lineId || line.lineId,
      })),
    }));
  }
  return result;
}

export async function startRazorpayCheckout(input: {
  name: string;
  notes?: string | undefined;
  scheduledFor?: number | undefined;
}) {
  await validateCheckoutCart();

  const startOnce = async () => {
    const { notes, scheduledFor, ...rest } = checkoutPayload(input);
    return startRazorpayCheckoutFn({
      data: {
        ...rest,
        ...(notes ? { notes } : {}),
        ...(scheduledFor ? { scheduledFor } : {}),
      },
    });
  };

  let session;
  try {
    session = await startOnce();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Stale content-hash / completed checkout key from a prior visit: mint a fresh key and retry once.
    // Does not clear login, myOrders, or other persistent session state.
    if (/already completed|place a new order/i.test(message)) {
      rotateOnlineCheckoutAttempt(getSession(), input);
      session = await startOnce();
    } else {
      throw err;
    }
  }

  rememberOrder(session.orderId);
  if (session.alreadyPaid) {
    // Only recent same-attempt captures — never historical Collected tickets (server-enforced).
    finishPaidCheckout(session.orderId);
  } else {
    // Keep attempt key so dismiss → Pay again reuses the PENDING Razorpay order (duplicate protection).
  }
  // The tracking page reads the order from memory. Load it before Razorpay opens.
  try {
    await getCustomerOrder(session.orderId);
  } catch {
    /* The order page retries with the signed-in phone. */
  }
  return session;
}

/** Authoritative order for the signed-in phone, including the live wait. */
export async function getCustomerOrder(orderId: string) {
  const order = await getCustomerOrderFn({ data: { orderId } });
  upsertLocalOrder(order);
  rememberOrder(order.id);
  return order;
}

export async function resumeRazorpayCheckout(orderId: string) {
  const session = await resumeRazorpayCheckoutFn({ data: { orderId } });
  if (session.alreadyPaid) finishPaidCheckout(session.orderId);
  return session;
}

export async function verifyRazorpayPayment(input: {
  orderId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}) {
  const order = await verifyRazorpayPaymentFn({ data: input });
  if (order.paid) finishPaidCheckout(order.id);
  upsertLocalOrder(order);
  return order;
}

export async function confirmRazorpayPayment(orderId: string) {
  const order = await confirmRazorpayPaymentFn({ data: { orderId } });
  upsertLocalOrder(order);
  rememberOrder(order.id);
  if (order.paid) finishPaidCheckout(order.id);
  return order;
}

export async function fetchPaymentStatus(orderId: string) {
  const status = await paymentStatusFn({ data: { orderId } });
  if (status.paid && status.payment === "online") finishPaidCheckout(status.orderId);
  return status;
}

export async function markCounterCollected(orderId: string) {
  const order = await markCounterCollectedFn({ data: { orderId } });
  upsertLocalOrder(confirmedOrder(order));
  return order;
}

/** Survives network retries for the same counter checkout attempt; cleared after success. */
let counterCheckoutAttemptKey: string | null = null;

function newCheckoutAttemptKey() {
  return `chk_${uid()}${uid()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
}

/** Retired client entry: online orders must use startOnlineCheckout / Razorpay verify. */
export async function placeOrder(_input: {
  payment: "online";
  name: string;
  notes?: string | undefined;
  scheduledFor?: number | undefined;
}): Promise<never> {
  void _input;
  throw new Error(
    "Direct placeOrder is disabled. Use Pay Online checkout so Razorpay can verify payment.",
  );
}

export async function reorder(orderId: string) {
  const d = getDB();
  const s = getSession();
  const order = d.orders.find((o) => o.id === orderId);
  if (!order) throw new Error("Order not found.");
  const outletId = s.outletId ?? order.outletId;
  if (!s.outletId) setSession((ss) => ({ ...ss, outletId }));
  const skipped: string[] = [];
  let added = 0;
  for (const line of order.lines) {
    const item = d.menu.find((m) => m.id === line.itemId);
    if (!item || item.availability[outletId] === false) {
      skipped.push(line.name);
      continue;
    }
    const toppings = line.toppings.filter(
      (name) => !item.toppings || item.toppings.some((t) => t.name === name),
    );
    addToCart({
      itemId: item.id,
      name: item.name,
      image: item.image,
      veg: item.veg,
      size: line.size,
      toppings,
      note: line.note,
      unitPrice: unitPrice(item, outletId, line.size, toppings),
      qty: line.qty,
      prepMinutes: item.prepMinutes,
    });
    added += 1;
  }
  return { added, skipped };
}

export async function deleteOrder(id: string) {
  return singleFlight(`order-delete:${id}`, async () => {
    const prev = getDB().orders.find((o) => o.id === id);
    if (!prev) throw new Error("Order not found.");
    removeLocalOrder(id);
    try {
      const result = await deleteOrderFn({ data: { id } });
      advanceSyncVersion(result.syncVersion);
      return result;
    } catch (error) {
      restoreRemovedOrder(id);
      upsertLocalOrder(prev);
      throw error;
    }
  });
}

export async function setOrderStatus(id: string, status: OrderStatus, reason?: string) {
  return singleFlight(`order-status:${id}`, async () => {
    const prev = getDB().orders.find((o) => o.id === id);
    if (!prev) throw new Error("Order not found.");
    if (prev.pendingSync) throw new Error("Still confirming the previous update…");
    const optimistic = optimisticOrderStatus(prev, status, reason);
    upsertLocalOrder(optimistic);
    try {
      const result = await setOrderStatusFn({ data: { id, status, reason } });
      upsertLocalOrder(confirmedOrder(result.order));
      advanceSyncVersion(result.syncVersion);
      return result.order;
    } catch (error) {
      upsertLocalOrder(prev);
      throw error;
    }
  });
}

export async function setLineReady(orderId: string, lineId: string) {
  return singleFlight(`line-ready:${orderId}:${lineId}`, async () => {
    const prev = getDB().orders.find((o) => o.id === orderId);
    if (!prev) throw new Error("Order not found.");
    if (prev.pendingSync) throw new Error("Still confirming the previous update…");
    upsertLocalOrder(optimisticLineReady(prev, lineId));
    try {
      const result = await setLineReadyFn({ data: { orderId, lineId } });
      upsertLocalOrder(confirmedOrder(result.order));
      advanceSyncVersion(result.syncVersion);
      return result.order;
    } catch (error) {
      upsertLocalOrder(prev);
      throw error;
    }
  });
}

export type ScanResult = { ok: true; order: Order } | { ok: false; reason: string; order?: Order };
export async function verifyScan(raw: string, outletId: string): Promise<ScanResult> {
  return verifyScanFn({ data: { raw, outletId } });
}

export async function confirmPickup(orderId: string) {
  const order = await confirmPickupFn({ data: { orderId } });
  upsertLocalOrder(confirmedOrder(order));
  return order;
}

export async function createOutlet(input: {
  short: string;
  address: string;
  hours?: string;
  phone?: string;
  openHour?: number;
  closeHour?: number;
  mapUrl?: string;
  minutesPerOrder?: number;
}) {
  const outlet = await createOutletFn({ data: input });
  upsertLocalOutlet(outlet);
  await bump();
  return outlet;
}

export async function updateOutlet(id: string, patch: Partial<Outlet>) {
  const prev = getDB().outlets.find((o) => o.id === id);
  if (prev) upsertLocalOutlet({ ...prev, ...patch, id });
  try {
    const result = await updateOutletFn({ data: { id, patch } });
    upsertLocalOutlet(result.outlet);
    advanceSyncVersion(result.syncVersion);
    return result.outlet;
  } catch (error) {
    if (prev) upsertLocalOutlet(prev);
    throw error;
  }
}
export async function upsertMenuItem(item: MenuItem) {
  const result = await upsertMenuItemFn({ data: { item } });
  upsertLocalMenuItem(result.item);
  advanceSyncVersion(result.syncVersion);
  return result.item;
}

export async function setMenuAvailability(itemId: string, outletId: string, available: boolean) {
  return singleFlight(`menu-avail:${itemId}:${outletId}`, async () => {
    const prev = getDB().menu.find((m) => m.id === itemId);
    if (!prev) throw new Error("Item not found.");
    upsertLocalMenuItem(optimisticMenuAvailability(prev, outletId, available));
    try {
      const result = await setMenuAvailabilityFn({ data: { itemId, outletId, available } });
      upsertLocalMenuItem(result.item);
      advanceSyncVersion(result.syncVersion);
      return result.item;
    } catch (error) {
      upsertLocalMenuItem(prev);
      throw error;
    }
  });
}

export async function deleteMenuItem(id: string) {
  await deleteMenuItemFn({ data: { id } });
  await bump();
}

export async function rotateStaffPasswordFromEnv(username: string) {
  return rotateStaffPasswordFromEnvFn({ data: { username } });
}
export async function updateLoyalty(rule: LoyaltyRule) {
  await updateLoyaltyFn({ data: { rule } });
  await bump();
}
export async function saveCoupon(coupon: Coupon) {
  await saveCouponFn({ data: { coupon } });
  await bump();
}
export async function deleteCoupon(id: string) {
  await deleteCouponFn({ data: { id } });
  await bump();
}
export async function updateSettings(settings: ShopSettings) {
  await updateSettingsFn({ data: { settings } });
  await bump();
}
export async function adjustPoints(phone: string, delta: number, reason: string) {
  await adjustPointsFn({ data: { phone, delta, reason } });
  await bump();
}
export async function saveMessage(input: {
  name: string;
  phone: string;
  message: string;
  outletId: string | null;
}) {
  const message = await saveMessageFn({ data: input });
  await bump();
  return message;
}

export async function loadProduct(slug: string) {
  return loadProductFn({ data: { slug } });
}

export async function getAnalytics(
  outletId: string | "all",
  period: Period,
  range?: { from?: number; to?: number },
) {
  return getAnalyticsFn({
    data: {
      outletId,
      period: period === "year" ? "year" : period,
      ...(range?.from ? { from: range.from } : {}),
      ...(range?.to ? { to: range.to } : {}),
    },
  });
}

export async function ready() {
  return readyFn();
}

export async function staffLogin(username: string, password: string) {
  const staff = await staffLoginFn({ data: { username, password } });
  setSession((s) => ({ ...s, staff }));
  await bump();
  return staff;
}
export function staffLogout() {
  void staffLogoutFn();
  setSession((s) => ({ ...s, staff: null }));
}

export async function addWorker(input: {
  outletId: string;
  name: string;
  phone?: string;
  role: KitchenWorker["role"];
}) {
  const worker = await addWorkerFn({ data: input });
  upsertLocalWorker(worker);
  return worker;
}
export async function setWorkerActive(id: string, active: boolean) {
  const worker = await setWorkerActiveFn({ data: { id, active } });
  upsertLocalWorker(worker);
  return worker;
}
export async function clockWorker(workerId: string, action: "in" | "out") {
  const rec = await clockWorkerFn({ data: { workerId, action } });
  if (rec && "workerId" in rec) upsertLocalAttendance(rec);
  return rec;
}
export async function setItemPrep(itemId: string, prepMinutes: number) {
  const item = await setItemPrepFn({ data: { itemId, prepMinutes } });
  upsertLocalMenuItem(item);
  return item;
}

export async function loadShop() {
  return getShopFn();
}
