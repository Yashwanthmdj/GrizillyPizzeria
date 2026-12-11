import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Period } from "@/services/analytics";
import type {
  Coupon,
  KitchenWorker,
  LoyaltyRule,
  MenuItem,
  OrderStatus,
  Outlet,
  PaymentMethod,
  Role,
  ShopSettings,
} from "@/services/types";

type AuthSession = {
  kind?: "staff" | "customer";
  username?: string;
  role?: Role;
  outletId?: string;
  staffName?: string;
  phone?: string;
  customerName?: string;
  credentialVersion?: number;
};

async function identities() {
  const { readIdentities } = await import("@/data/session");
  return readIdentities();
}

async function staffActor(): Promise<AuthSession | null> {
  const { staff } = await identities();
  if (!staff?.username) return null;
  const { activeStaff } = await import("@/data/repo");
  const live = await activeStaff(staff);
  if (!live) {
    const { staffAuth } = await import("@/data/session");
    await (await staffAuth()).clear();
    return null;
  }
  return live;
}

async function customerActor(): Promise<AuthSession | null> {
  const { customer } = await identities();
  if (!customer?.phone) return null;
  const { activeCustomer } = await import("@/data/repo");
  const live = await activeCustomer(customer);
  if (!live) {
    const { customerAuth } = await import("@/data/session");
    await (await customerAuth()).clear();
    return null;
  }
  return live;
}

export const getShopFn = createServerFn({ method: "GET" }).handler(async () => {
  const { snapshot } = await import("@/data/repo");
  return snapshot(await identities());
});

/** Incremental changes since a sync version token. Gap → client must full-snapshot. */
export const getSyncFn = createServerFn({ method: "GET" })
  .validator(z.object({ since: z.number().int().nonnegative() }))
  .handler(async ({ data }) => {
    const { changesSince, filterSyncEvents, syncAudienceFromIdent } = await import("@/data/sync-bus");
    const ident = await identities();
    const audience = syncAudienceFromIdent(ident);
    const batch = changesSince(data.since);
    if (batch.gap) {
      return { version: batch.version, resync: true as const, events: [] };
    }
    return {
      version: batch.version,
      resync: false as const,
      events: filterSyncEvents(batch.events, audience),
    };
  });

export const getAuthFn = createServerFn({ method: "GET" }).handler(async () => {
  const { customer, staff } = await identities();
  const { activeCustomer, activeStaff } = await import("@/data/repo");
  const liveCustomer = await activeCustomer(customer);
  if (customer?.phone && !liveCustomer) {
    const { customerAuth } = await import("@/data/session");
    await (await customerAuth()).clear();
  }
  const liveStaff = await activeStaff(staff);
  if (staff?.username && !liveStaff) {
    const { staffAuth } = await import("@/data/session");
    await (await staffAuth()).clear();
  }
  return {
    staff: liveStaff
      ? {
          username: liveStaff.username!,
          name: liveStaff.staffName ?? liveStaff.username!,
          role: liveStaff.role!,
          outletId: liveStaff.outletId,
        }
      : null,
    phone: liveCustomer?.phone ?? null,
    customerName: liveCustomer?.customerName ?? null,
  };
});

export const staffLoginFn = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1), password: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { staffLogin } = await import("@/data/repo");
    const { staffAuth } = await import("@/data/session");
    const staff = await staffLogin(data.username, data.password);
    const session = await staffAuth();
    // Update in place — clearing first can race with concurrent staff requests.
    await session.update({
      kind: "staff",
      username: staff.username,
      role: staff.role,
      staffName: staff.name,
      credentialVersion: staff.credentialVersion,
      ...(staff.outletId ? { outletId: staff.outletId } : {}),
    });
    return {
      username: staff.username,
      name: staff.name,
      role: staff.role,
      ...(staff.outletId ? { outletId: staff.outletId } : {}),
    };
  });

export const rotateStaffPasswordFromEnvFn = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const { rotateStaffPasswordFromEnv } = await import("@/data/repo");
    return rotateStaffPasswordFromEnv(await staffActor(), data.username);
  });

export const staffLogoutFn = createServerFn({ method: "POST" }).handler(async () => {
  const { staffAuth } = await import("@/data/session");
  const session = await staffAuth();
  await session.clear();
  return { ok: true };
});

async function startCustomerSession(user: {
  phone: string;
  name: string;
  username?: string;
  credentialVersion?: number;
}) {
  const { customerAuth } = await import("@/data/session");
  const session = await customerAuth();
  // Update in place — clearing first can race with checkout/payment refreshes and drop the shopper.
  await session.update({
    kind: "customer",
    phone: user.phone,
    customerName: user.name,
    credentialVersion: user.credentialVersion ?? 1,
    ...(user.username ? { username: user.username } : {}),
  });
  return user;
}

function otpPaused(): never {
  throw new Error("WhatsApp codes are turned off for now. Sign in with your password.");
}

export const customerPasswordLoginFn = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1), password: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { customerPasswordLogin } = await import("@/data/repo");
    return startCustomerSession(await customerPasswordLogin(data));
  });

export const registerCustomerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      username: z.string().min(1).max(40),
      email: z.string().min(3).max(120),
      phone: z.string().min(10).max(15),
      password: z.string().min(1).max(64),
      waMarketingConsent: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { registerCustomer } = await import("@/data/repo");
    return startCustomerSession(await registerCustomer(data));
  });

/** Name + phone only — used for checkout and the simple sign-in page. */
export const identifyCustomerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(2).max(80),
      phone: z.string().min(10).max(15),
      waMarketingConsent: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { identifyCustomer } = await import("@/data/repo");
    return startCustomerSession(await identifyCustomer(data));
  });

export const changeCustomerPasswordFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      currentPassword: z.string().min(1).max(64),
      newPassword: z.string().min(1).max(64),
    }),
  )
  .handler(async ({ data }) => {
    const auth = await customerActor();
    const { changeCustomerPassword } = await import("@/data/repo");
    const next = await changeCustomerPassword(auth, data);
    const { customerAuth } = await import("@/data/session");
    const session = await customerAuth();
    await session.update({ credentialVersion: next.credentialVersion });
    return { ok: true as const };
  });

export const requestCustomerOtpFn = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1) }))
  .handler(async () => otpPaused());

export const requestPhoneLoginOtpFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10).max(15) }))
  .handler(async () => otpPaused());

export const verifyCustomerOtpFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10), code: z.string().min(1) }))
  .handler(async () => otpPaused());

export const setMarketingConsentFn = createServerFn({ method: "POST" })
  .validator(z.object({ consented: z.boolean(), source: z.string().min(1).max(64) }))
  .handler(async ({ data }) => {
    const auth = await customerActor();
    if (!auth?.phone) throw new Error("Sign in first.");
    const { setMarketingConsent } = await import("@/data/whatsapp-outbox");
    await setMarketingConsent(auth.phone, data.consented, data.source);
    return { ok: true };
  });

export const sendMarketingCampaignFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      phone: z.string().min(10),
      campaignKey: z.string().min(1).max(64),
      bodyValues: z.array(z.string()).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { enqueueMarketingIfConsented } = await import("@/data/whatsapp-outbox");
    return enqueueMarketingIfConsented({
      phone: data.phone,
      campaignKey: data.campaignKey,
      ...(data.bodyValues ? { bodyValues: data.bodyValues } : {}),
    });
  });

const audienceSchema = z.enum([
  "all_eligible",
  "repeat",
  "new",
  "inactive",
  "high_value",
  "selected",
]);

const campaignDraftSchema = z.object({
  kind: z.enum(["marketing", "campaign"]),
  title: z.string().min(1).max(120),
  promotionalOffer: z.string().max(1024).optional(),
  campaignName: z.string().max(1024).optional(),
  exclusiveOffer: z.string().max(1024).optional(),
  offerExpiryDate: z.string().max(1024).optional(),
  audience: audienceSchema,
  selectedPhones: z.array(z.string()).max(500).optional(),
  highValueMinInr: z.number().min(100).max(100000).optional(),
  inactiveDays: z.number().int().min(7).max(365).optional(),
});

export const getWhatsAppMarketingDashboardFn = createServerFn({ method: "GET" }).handler(async () => {
  const auth = await staffActor();
  if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
  const { getMarketingDashboard } = await import("@/data/wa-marketing");
  return getMarketingDashboard();
});

export const previewWhatsAppAudienceFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      audience: audienceSchema,
      selectedPhones: z.array(z.string()).max(500).optional(),
      highValueMinInr: z.number().min(100).max(100000).optional(),
      inactiveDays: z.number().int().min(7).max(365).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { resolveAudience, estimateCampaignCost } = await import("@/data/wa-marketing");
    const recipients = await resolveAudience(data);
    return { count: recipients.length, cost: estimateCampaignCost(recipients.length), sample: recipients.slice(0, 8) };
  });

export const createWhatsAppCampaignDraftFn = createServerFn({ method: "POST" })
  .validator(campaignDraftSchema)
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { createCampaignDraft } = await import("@/data/wa-marketing");
    return createCampaignDraft(auth.staffName || auth.username || "owner", data);
  });

export const dispatchWhatsAppCampaignFn = createServerFn({ method: "POST" })
  .validator(z.object({ campaignId: z.string().min(3), confirmToken: z.string().min(3) }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { dispatchCampaign } = await import("@/data/wa-marketing");
    return dispatchCampaign(auth.staffName || auth.username || "owner", data.campaignId, data.confirmToken);
  });

export const testWhatsAppMarketingFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      phone: z.string().min(10).max(15),
      kind: z.enum(["marketing", "campaign"]),
      promotionalOffer: z.string().max(1024).optional(),
      campaignName: z.string().max(1024).optional(),
      exclusiveOffer: z.string().max(1024).optional(),
      offerExpiryDate: z.string().max(1024).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { enqueueMarketingTest } = await import("@/data/wa-marketing");
    return enqueueMarketingTest(data);
  });

export const reconcileWhatsAppOptOutsFn = createServerFn({ method: "POST" })
  .validator(z.object({ note: z.string().min(8).max(500) }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { recordOptOutReconciliation } = await import("@/data/wa-marketing");
    return recordOptOutReconciliation(auth.staffName || auth.username || "owner", data.note);
  });

export const addWhatsAppSuppressionFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10).max(15), reason: z.string().min(2).max(200) }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { addSuppression } = await import("@/data/wa-marketing");
    return addSuppression(data.phone, data.reason, "owner_manual");
  });

export const optOutWhatsAppCustomerFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10).max(15), reason: z.string().min(2).max(200).optional() }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { optOutCustomer } = await import("@/data/wa-marketing");
    return optOutCustomer({
      phone: data.phone,
      ...(data.reason ? { reason: data.reason } : {}),
      actor: auth.staffName || auth.username || "owner",
    });
  });

export const retryWhatsAppOptOutInteraktSyncFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10).max(15) }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { retryOptOutInteraktSync } = await import("@/data/wa-marketing");
    return retryOptOutInteraktSync(data.phone);
  });

export const removeWhatsAppSuppressionFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string().min(10).max(15) }))
  .handler(async ({ data }) => {
    const auth = await staffActor();
    if (!auth || auth.role !== "owner") throw new Error("Owner access only.");
    const { removeSuppression } = await import("@/data/wa-marketing");
    return removeSuppression(data.phone);
  });

export const customerLogoutFn = createServerFn({ method: "POST" }).handler(async () => {
  const { customerAuth } = await import("@/data/session");
  const session = await customerAuth();
  await session.clear();
  return { ok: true };
});

export const updateProfileFn = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string(), email: z.string() }))
  .handler(async ({ data }) => {
    const { updateProfile } = await import("@/data/repo");
    const { customerAuth } = await import("@/data/session");
    const next = await updateProfile(await customerActor(), data);
    const session = await customerAuth();
    await session.update({ customerName: next.name });
    return next;
  });

const cartLineSchema = z.object({
  key: z.string(),
  lineId: z.string(),
  itemId: z.string(),
  name: z.string(),
  image: z.string(),
  veg: z.boolean(),
  size: z.enum(["Regular", "Small", "Medium", "Large"]).optional(),
  toppings: z.array(z.string()),
  note: z.string().optional(),
  unitPrice: z.number(),
  qty: z.number(),
  prepMinutes: z.number(),
  lineStatus: z.enum(["queued", "preparing", "ready", "collected"]),
  startedAt: z.number().optional(),
  readyAt: z.number().optional(),
  collectedAt: z.number().optional(),
  etaAt: z.number().optional(),
});

/** Retired: online confirmation must go through Razorpay checkout + verified capture. */
export const placeOrderFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      payment: z.literal("online"),
      name: z.string(),
      notes: z.string().optional(),
      scheduledFor: z.number().optional(),
      cart: z.array(cartLineSchema),
      outletId: z.string().nullable(),
      redeemStepId: z.string().nullable(),
      couponCode: z.string().nullable(),
      checkoutKey: z.string().min(8).max(80).optional(),
    }),
  )
  .handler(async () => {
    throw new Error(
      "Direct placeOrder is disabled. Use Pay Online checkout so Razorpay can verify payment.",
    );
  });

export const validateCheckoutFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      cart: z.array(cartLineSchema).min(1),
      outletId: z.string().nullable(),
      redeemStepId: z.string().nullable(),
      couponCode: z.string().nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const { validateCheckout } = await import("@/data/repo");
    return validateCheckout(await customerActor(), data);
  });

export const setOrderStatusFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string(),
      status: z.enum(["Placed", "Accepted", "Preparing", "Ready", "Collected", "Rejected"]),
      reason: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { setOrderStatus } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const order = await setOrderStatus(await staffActor(), data.id, data.status as OrderStatus, data.reason);
    return { order, syncVersion: getSyncVersion() };
  });

export const setLineReadyFn = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string(), lineId: z.string() }))
  .handler(async ({ data }) => {
    const { setLineReady } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const order = await setLineReady(await staffActor(), data.orderId, data.lineId);
    return { order, syncVersion: getSyncVersion() };
  });

export const verifyScanFn = createServerFn({ method: "POST" })
  .validator(z.object({ raw: z.string(), outletId: z.string() }))
  .handler(async ({ data }) => {
    const { collectPickup } = await import("@/data/repo");
    return collectPickup(await staffActor(), data.raw, data.outletId);
  });

export const confirmPickupFn = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string() }))
  .handler(async ({ data }) => {
    const { confirmPickup } = await import("@/data/repo");
    return confirmPickup(await staffActor(), data.orderId);
  });

export const updateOutletFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), patch: z.record(z.any()) }))
  .handler(async ({ data }) => {
    const { updateOutlet } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const outlet = await updateOutlet(await staffActor(), data.id, data.patch as Partial<Outlet>);
    return { outlet, syncVersion: getSyncVersion() };
  });

export const createOutletFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      short: z.string().min(1).max(40),
      address: z.string().min(3).max(200),
      hours: z.string().max(80).optional(),
      phone: z.string().max(15).optional(),
      openHour: z.number().min(0).max(23).optional(),
      closeHour: z.number().min(1).max(24).optional(),
      mapUrl: z.string().max(500).optional(),
      minutesPerOrder: z.number().min(1).max(120).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createOutlet } = await import("@/data/repo");
    const { hours, phone, openHour, closeHour, mapUrl, minutesPerOrder, ...rest } = data;
    return createOutlet(await staffActor(), {
      ...rest,
      ...(hours !== undefined ? { hours } : {}),
      ...(phone !== undefined ? { phone } : {}),
      ...(openHour !== undefined ? { openHour } : {}),
      ...(closeHour !== undefined ? { closeHour } : {}),
      ...(mapUrl !== undefined ? { mapUrl } : {}),
      ...(minutesPerOrder !== undefined ? { minutesPerOrder } : {}),
    });
  });

export const upsertMenuItemFn = createServerFn({ method: "POST" })
  .validator(z.object({ item: z.any() }))
  .handler(async ({ data }) => {
    const { upsertMenuItem } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const item = await upsertMenuItem(await staffActor(), data.item as MenuItem);
    return { item, syncVersion: getSyncVersion() };
  });

export const setMenuAvailabilityFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      itemId: z.string().min(1),
      outletId: z.string().min(1),
      available: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    const { setMenuAvailability } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const item = await setMenuAvailability(await staffActor(), data.itemId, data.outletId, data.available);
    return { item, syncVersion: getSyncVersion() };
  });

export const deleteOrderFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { deleteOrder } = await import("@/data/repo");
    const { getSyncVersion } = await import("@/data/sync-bus");
    const result = await deleteOrder(await staffActor(), data.id);
    return { ...result, syncVersion: getSyncVersion() };
  });

export const deleteMenuItemFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteMenuItem } = await import("@/data/repo");
    await deleteMenuItem(await staffActor(), data.id);
    return { ok: true };
  });

export const updateLoyaltyFn = createServerFn({ method: "POST" })
  .validator(z.object({ rule: z.any() }))
  .handler(async ({ data }) => {
    const { updateLoyalty } = await import("@/data/repo");
    await updateLoyalty(await staffActor(), data.rule as LoyaltyRule);
    return { ok: true };
  });

export const saveCouponFn = createServerFn({ method: "POST" })
  .validator(z.object({ coupon: z.any() }))
  .handler(async ({ data }) => {
    const { saveCoupon } = await import("@/data/repo");
    await saveCoupon(await staffActor(), data.coupon as Coupon);
    return { ok: true };
  });

export const deleteCouponFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteCoupon } = await import("@/data/repo");
    await deleteCoupon(await staffActor(), data.id);
    return { ok: true };
  });

export const updateSettingsFn = createServerFn({ method: "POST" })
  .validator(z.object({ settings: z.any() }))
  .handler(async ({ data }) => {
    const { updateSettings } = await import("@/data/repo");
    await updateSettings(await staffActor(), data.settings as ShopSettings);
    return { ok: true };
  });

export const adjustPointsFn = createServerFn({ method: "POST" })
  .validator(z.object({ phone: z.string(), delta: z.number(), reason: z.string() }))
  .handler(async ({ data }) => {
    const { adjustPoints } = await import("@/data/repo");
    await adjustPoints(await staffActor(), data.phone, data.delta, data.reason);
    return { ok: true };
  });

export const saveMessageFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string(),
      phone: z.string(),
      message: z.string(),
      outletId: z.string().nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const { saveMessage } = await import("@/data/repo");
    return saveMessage(data);
  });

export const loadProductFn = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string() }))
  .handler(async ({ data }) => {
    const { loadProduct } = await import("@/data/repo");
    return loadProduct(data.slug);
  });

export const getAnalyticsFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      outletId: z.string(),
      period: z.enum(["today", "yesterday", "dayBefore", "week", "month", "year", "custom"]),
      from: z.number().optional(),
      to: z.number().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { getAnalytics } = await import("@/data/repo");
    const period: Period = data.period === "custom" ? "month" : data.period;
    return getAnalytics(await staffActor(), data.outletId, period, {
      ...(data.from ? { from: data.from } : {}),
      ...(data.to ? { to: data.to } : {}),
    });
  });

export const addWorkerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      outletId: z.string(),
      name: z.string(),
      phone: z.string().optional(),
      role: z.enum(["cook", "counter"]),
    }),
  )
  .handler(async ({ data }) => {
    const { addWorker } = await import("@/data/repo");
    return addWorker(await staffActor(), {
      outletId: data.outletId,
      name: data.name,
      role: data.role,
      ...(data.phone ? { phone: data.phone } : {}),
    });
  });

export const setWorkerActiveFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), active: z.boolean() }))
  .handler(async ({ data }) => {
    const { setWorkerActive } = await import("@/data/repo");
    return setWorkerActive(await staffActor(), data.id, data.active);
  });

export const clockWorkerFn = createServerFn({ method: "POST" })
  .validator(z.object({ workerId: z.string(), action: z.enum(["in", "out"]) }))
  .handler(async ({ data }) => {
    const { clockWorker } = await import("@/data/repo");
    return clockWorker(await staffActor(), data.workerId, data.action);
  });

export const setItemPrepFn = createServerFn({ method: "POST" })
  .validator(z.object({ itemId: z.string(), prepMinutes: z.number() }))
  .handler(async ({ data }) => {
    const { setItemPrep } = await import("@/data/repo");
    return setItemPrep(await staffActor(), data.itemId, data.prepMinutes);
  });

const checkoutCart = {
  name: z.string().min(1).max(80),
  notes: z.string().max(240).optional(),
  scheduledFor: z.number().optional(),
  cart: z.array(cartLineSchema).min(1),
  outletId: z.string().nullable(),
  redeemStepId: z.string().nullable(),
  couponCode: z.string().nullable(),
  checkoutKey: z.string().min(8).max(80),
};

export const startRazorpayCheckoutFn = createServerFn({ method: "POST" })
  .validator(z.object(checkoutCart))
  .handler(async ({ data }) => {
    const { startOnlineCheckout } = await import("@/data/payments");
    const { notes, scheduledFor, ...rest } = data;
    return startOnlineCheckout(await customerActor(), {
      ...rest,
      ...(notes ? { notes } : {}),
      ...(scheduledFor ? { scheduledFor } : {}),
    });
  });

export const resumeRazorpayCheckoutFn = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string() }))
  .handler(async ({ data }) => {
    const { resumeOnlineCheckout } = await import("@/data/payments");
    return resumeOnlineCheckout(await customerActor(), data.orderId);
  });

export const verifyRazorpayPaymentFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      orderId: z.string(),
      razorpayOrderId: z.string(),
      razorpayPaymentId: z.string(),
      razorpaySignature: z.string(),
    }),
  )
  .handler(async ({ data }) => {
    const auth = await customerActor();
    const { verifyOnlinePayment } = await import("@/data/payments");
    const order = await verifyOnlinePayment(auth, data);
    const { customerOrderView } = await import("@/data/repo");
    return customerOrderView(auth, order.id);
  });

export const confirmRazorpayPaymentFn = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string() }))
  .handler(async ({ data }) => {
    const auth = await customerActor();
    const { reconcileOnlinePayment } = await import("@/data/payments");
    const order = await reconcileOnlinePayment(auth, data.orderId);
    const { customerOrderView } = await import("@/data/repo");
    return customerOrderView(auth, order.id);
  });

export const getCustomerOrderFn = createServerFn({ method: "GET" })
  .validator(z.object({ orderId: z.string().min(1).max(80) }))
  .handler(async ({ data }) => {
    const { customerOrderView } = await import("@/data/repo");
    return customerOrderView(await customerActor(), data.orderId);
  });

export const paymentStatusFn = createServerFn({ method: "GET" })
  .validator(z.object({ orderId: z.string() }))
  .handler(async ({ data }) => {
    const { paymentStatus } = await import("@/data/payments");
    return paymentStatus(await identities(), data.orderId);
  });

export const markCounterCollectedFn = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string() }))
  .handler(async ({ data }) => {
    const { collectCounterPayment } = await import("@/data/payments");
    return collectCounterPayment(await staffActor(), data.orderId);
  });

export const readyFn = createServerFn({ method: "GET" }).handler(async () => {
  const { snapshot } = await import("@/data/repo");
  const db = await snapshot(await identities());
  if (!db.menu) throw new Error("Store unavailable");
  return true;
});

export type { PaymentMethod };
