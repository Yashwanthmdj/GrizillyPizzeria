import { createHmac, timingSafeEqual } from "node:crypto";
import { loadLocalEnv } from "./load-env";

loadLocalEnv();

export type InteraktDeliveryStatus = "queued" | "sent" | "delivered" | "read" | "failed";

export type InteraktSendResult = {
  accepted: boolean;
  providerMessageId?: string;
  skipped?: boolean;
  reason?: string;
  /** Provider rejected because the contact is opted out — do not retry marketing. */
  terminalOptOut?: boolean;
};

/** Detect Interakt/Meta marketing opt-out rejections from API error text. */
export function isProviderMarketingOptOutError(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const t = reason.toLowerCase();
  return (
    /\bopt[-\s]?out\b/.test(t) ||
    /\bopted[-\s]?out\b/.test(t) ||
    /\bunsubscrib/.test(t) ||
    /whatsapp[_\s-]?opted[_\s-]?in/.test(t) ||
    /not opted in/.test(t) ||
    /has not opted/.test(t) ||
    /marketing.*blocked/.test(t)
  );
}

export type InteraktTemplatePayload = {
  name: string;
  languageCode?: string;
  headerValues?: string[];
  bodyValues?: string[];
  buttonValues?: Record<string, string[]>;
  fileName?: string;
};

export type NormalizedPhone = {
  countryCode: string;
  phoneNumber: string;
  e164Digits: string;
};

type InteraktConfig = {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultCountryCode: string;
  otpTemplate: string;
  otpLanguage: string;
  orderConfirmationTemplate: string;
  orderConfirmationLanguage: string;
  orderConfirmationApproved: boolean;
  marketingTemplate: string;
  marketingApproved: boolean;
  /** Async User Track contact sync. Off by default until controlled activation. */
  contactSyncEnabled: boolean;
  /**
   * When true and allowlist is empty, every customer may sync.
   * Default false — enablement alone never opens unrestricted sync.
   */
  contactSyncAllowAll: boolean;
  /** Max User Track calls per minute (Growth public API share; leave headroom for messages). */
  contactSyncMaxPerMinute: number;
  webhookSecret: string;
  timeoutMs: number;
};

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_RETRIES = 2;
/** Growth plan public API cap is 300/min; contact sync defaults lower to leave room for templates. */
const DEFAULT_CONTACT_SYNC_MAX_PER_MINUTE = 180;

function envFlag(name: string, fallback = false) {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

export function interaktConfig(): InteraktConfig {
  return {
    enabled: envFlag("INTERAKT_ENABLED", false),
    apiKey: process.env["INTERAKT_API_KEY"]?.trim() ?? "",
    baseUrl: (process.env["INTERAKT_API_BASE_URL"]?.trim() || "https://api.interakt.ai").replace(/\/$/, ""),
    defaultCountryCode: process.env["INTERAKT_DEFAULT_COUNTRY_CODE"]?.trim() || "+91",
    otpTemplate: process.env["INTERAKT_OTP_TEMPLATE"]?.trim() || "grizzly_login_otp",
    // Must match Interakt/Meta template language exactly (grizzly_login_otp is en).
    otpLanguage: process.env["INTERAKT_OTP_LANG"]?.trim() || "en",
    orderConfirmationTemplate:
      process.env["INTERAKT_ORDER_CONFIRMATION_TEMPLATE"]?.trim() || "grizzly_order_confirmation",
    orderConfirmationLanguage: process.env["INTERAKT_ORDER_CONFIRMATION_LANG"]?.trim() || "en",
    // Keep false until approved template placeholders are verified — do not guess.
    orderConfirmationApproved: envFlag("INTERAKT_ORDER_CONFIRMATION_APPROVED", false),
    marketingTemplate: process.env["INTERAKT_MARKETING_TEMPLATE"]?.trim() || "grizzly_marketing",
    marketingApproved: envFlag("INTERAKT_MARKETING_APPROVED", false),
    contactSyncEnabled: envFlag("INTERAKT_CONTACT_SYNC_ENABLED", false),
    contactSyncAllowAll: envFlag("INTERAKT_CONTACT_SYNC_ALLOW_ALL", false),
    contactSyncMaxPerMinute: Math.max(
      30,
      Math.min(
        280,
        Number(process.env["INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE"] ?? DEFAULT_CONTACT_SYNC_MAX_PER_MINUTE) ||
          DEFAULT_CONTACT_SYNC_MAX_PER_MINUTE,
      ),
    ),
    webhookSecret: process.env["INTERAKT_WEBHOOK_SECRET"]?.trim() ?? "",
    timeoutMs: Number(process.env["INTERAKT_TIMEOUT_MS"] ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}

/** Comma/space-separated 10-digit mobiles. Empty + ALLOW_ALL=false ⇒ no contact may sync. */
export function contactSyncAllowlist(): string[] {
  const raw = process.env["INTERAKT_CONTACT_SYNC_ALLOWLIST"]?.trim() ?? "";
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((p) => p.replace(/\D/g, ""))
    .map((p) => (p.length === 12 && p.startsWith("91") ? p.slice(2) : p))
    .filter((p) => p.length === 10);
}

export function isContactSyncPhoneAllowed(phone: string): boolean {
  const cfg = interaktConfig();
  if (!cfg.contactSyncEnabled) return false;
  const allow = contactSyncAllowlist();
  if (allow.length) {
    try {
      return allow.includes(normalizeInteraktPhone(phone).phoneNumber);
    } catch {
      return false;
    }
  }
  return cfg.contactSyncAllowAll === true;
}

export function normalizeInteraktPhone(raw: string, defaultCountryCode = "+91"): NormalizedPhone {
  const digits = raw.replace(/\D/g, "");
  const ccDigits = defaultCountryCode.replace(/\D/g, "") || "91";
  let national = digits;
  let countryCode = `+${ccDigits}`;

  if (digits.length === 10) {
    national = digits;
  } else if (digits.length === 12 && digits.startsWith(ccDigits)) {
    national = digits.slice(ccDigits.length);
    countryCode = `+${ccDigits}`;
  } else if (digits.length > 10 && digits.startsWith("91") && digits.length === 12) {
    national = digits.slice(2);
    countryCode = "+91";
  } else if (digits.length >= 11 && digits.length <= 15) {
    // Best-effort: last 10 as national for IN-style numbers, else keep as-is under default CC.
    national = digits.slice(-10);
  } else {
    throw new Error("Enter a valid mobile number.");
  }

  if (national.length < 8 || national.length > 12) {
    throw new Error("Enter a valid mobile number.");
  }

  return {
    countryCode,
    phoneNumber: national,
    e164Digits: `${countryCode.replace(/\D/g, "")}${national}`,
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authHeader(apiKey: string) {
  // Interakt expects: Authorization: Basic <API_KEY>
  // The dashboard secret key is already the Basic credential value.
  return `Basic ${apiKey}`;
}

/** Mask all but last 4 digits for logs. */
export function maskPhone(raw: string) {
  const d = raw.replace(/\D/g, "");
  if (d.length < 4) return "****";
  return `${"*".repeat(Math.max(0, d.length - 4))}${d.slice(-4)}`;
}

/** Sanitized view of an Interakt request — never includes OTP, key, or full phone. */
export function describeInteraktPayload(body: Record<string, unknown>) {
  const template =
    body["template"] && typeof body["template"] === "object"
      ? (body["template"] as Record<string, unknown>)
      : {};
  const bodyValues = Array.isArray(template["bodyValues"]) ? template["bodyValues"] : [];
  const buttonValues =
    template["buttonValues"] && typeof template["buttonValues"] === "object"
      ? (template["buttonValues"] as Record<string, unknown>)
      : {};
  const button0 = Array.isArray(buttonValues["0"]) ? buttonValues["0"] : [];
  return {
    topKeys: Object.keys(body).sort(),
    templateKeys: Object.keys(template).sort(),
    templateName: typeof template["name"] === "string" ? template["name"] : null,
    languageCode: typeof template["languageCode"] === "string" ? template["languageCode"] : null,
    countryCode: typeof body["countryCode"] === "string" ? body["countryCode"] : null,
    phoneMasked: typeof body["phoneNumber"] === "string" ? maskPhone(String(body["phoneNumber"])) : null,
    type: typeof body["type"] === "string" ? body["type"] : null,
    bodyValueCount: bodyValues.length,
    button0Count: button0.length,
    bodyAndButtonLengthsMatch:
      bodyValues.length === 1 &&
      button0.length === 1 &&
      typeof bodyValues[0] === "string" &&
      typeof button0[0] === "string" &&
      bodyValues[0].length === button0[0].length,
    hasCallbackData: Object.prototype.hasOwnProperty.call(body, "callbackData"),
  };
}

/**
 * Docs-minimal Authentication / Copy Code payload for Interakt.
 * @see https://www.interakt.shop/resource-center/send-whatsapp-authentication-template/
 */
export function buildAuthenticationOtpRequest(input: {
  phone: string;
  code: string;
  templateName?: string;
  languageCode?: string;
  countryCode?: string;
}) {
  const cfg = interaktConfig();
  const phone = normalizeInteraktPhone(input.phone, input.countryCode || cfg.defaultCountryCode);
  if (phone.countryCode === "+91" && phone.phoneNumber.length !== 10) {
    throw new Error("Enter a valid 10-digit mobile number.");
  }
  if (!/^\d{4,15}$/.test(input.code)) {
    throw new Error("Invalid OTP format");
  }
  return {
    countryCode: phone.countryCode,
    phoneNumber: phone.phoneNumber,
    type: "Template" as const,
    template: {
      name: input.templateName || cfg.otpTemplate,
      languageCode: input.languageCode || cfg.otpLanguage,
      bodyValues: [input.code],
      buttonValues: { "0": [input.code] },
    },
  };
}

export type InteraktTrackUserResult = {
  accepted: boolean;
  skipped?: boolean;
  reason?: string;
  status?: number;
};

export type InteraktContactTraits = {
  name: string;
  total_completed_orders: number;
  total_purchase_value: number;
  last_order_date: string | null;
  loyalty_points: number;
  marketing_consent: boolean;
  /** Interakt campaign gate — mirrors our explicit consent only; never auto-true. */
  whatsapp_opted_in: boolean;
};

/** Interakt rejects traits containing newline/tab/3+ consecutive spaces. */
export function sanitizeInteraktTraitString(raw: string, maxLen = 120): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {3,}/g, "  ")
    .trim()
    .slice(0, maxLen);
}

export function buildInteraktContactTraits(input: {
  name: string;
  totalCompletedOrders: number;
  totalPurchaseValue: number;
  lastOrderAtMs: number | null;
  loyaltyPoints: number;
  marketingConsent: boolean;
}): InteraktContactTraits {
  const consented = input.marketingConsent === true;
  return {
    name: sanitizeInteraktTraitString(input.name || "Guest") || "Guest",
    total_completed_orders: Math.max(0, Math.floor(input.totalCompletedOrders)),
    total_purchase_value: Math.max(0, Math.round(input.totalPurchaseValue * 100) / 100),
    last_order_date: input.lastOrderAtMs ? new Date(input.lastOrderAtMs).toISOString() : null,
    loyalty_points: Math.max(0, Math.floor(input.loyaltyPoints)),
    marketing_consent: consented,
    // Never invent opt-in for historical customers.
    whatsapp_opted_in: consented,
  };
}

/**
 * Build Track User traits for Interakt.
 * Opt-out protection: never send whatsapp_opted_in=true (would overwrite a STOP/unsubscribe).
 * When local consent is false, explicitly push whatsapp_opted_in=false.
 * When local consent is true, omit whatsapp_opted_in so Interakt's native opt-out is preserved.
 */
export function buildTrackUserTraitsPayload(
  traits: InteraktContactTraits,
  opts?: { interaktAlreadyOptedOut?: boolean },
): Record<string, string | number | boolean> {
  const payload: Record<string, string | number | boolean> = {
    name: traits.name,
    total_completed_orders: traits.total_completed_orders,
    total_purchase_value: traits.total_purchase_value,
    loyalty_points: traits.loyalty_points,
    marketing_consent: traits.marketing_consent,
  };
  if (traits.last_order_date) payload["last_order_date"] = traits.last_order_date;

  const mustStayOptedOut = opts?.interaktAlreadyOptedOut === true || traits.whatsapp_opted_in !== true;
  if (mustStayOptedOut) {
    payload["whatsapp_opted_in"] = false;
  }
  // If local consent is true and Interakt is not known opted-out, omit whatsapp_opted_in entirely.
  return payload;
}

export function buildTrackUserRequest(input: {
  phone: string;
  traits: InteraktContactTraits;
  countryCode?: string;
  interaktAlreadyOptedOut?: boolean;
}) {
  const cfg = interaktConfig();
  const phone = normalizeInteraktPhone(input.phone, input.countryCode || cfg.defaultCountryCode);
  if (phone.countryCode === "+91" && phone.phoneNumber.length !== 10) {
    throw new Error("Enter a valid 10-digit mobile number.");
  }
  // Phone is the stable unique key — omit userId to avoid colliding with dashboard-created contacts.
  return {
    countryCode: phone.countryCode,
    phoneNumber: phone.phoneNumber,
    traits: buildTrackUserTraitsPayload(input.traits, {
      interaktAlreadyOptedOut: input.interaktAlreadyOptedOut === true,
    }),
  };
}

/**
 * User Track API — create/update contact traits (not a WhatsApp message).
 * @see https://www.interakt.shop/resource-center/user-and-event-track-api/
 */
export async function trackUser(input: {
  phone: string;
  traits: InteraktContactTraits;
  countryCode?: string;
  interaktAlreadyOptedOut?: boolean;
  /**
   * Marketing STOP / owner opt-out path: push traits even when the contact-sync
   * enablement or allowlist gates would otherwise skip (still needs API key).
   */
  bypassSyncGates?: boolean;
}): Promise<InteraktTrackUserResult> {
  const cfg = interaktConfig();
  if (!cfg.enabled) {
    return { accepted: false, skipped: true, reason: "Interakt disabled" };
  }
  if (!cfg.apiKey) {
    return { accepted: false, skipped: true, reason: "Interakt API key missing" };
  }
  if (!input.bypassSyncGates) {
    if (!cfg.contactSyncEnabled) {
      return { accepted: false, skipped: true, reason: "Contact sync disabled" };
    }
    if (!isContactSyncPhoneAllowed(input.phone)) {
      return { accepted: false, skipped: true, reason: "Phone not on contact sync allowlist" };
    }
  }

  let body: Record<string, unknown>;
  try {
    body = buildTrackUserRequest(input) as unknown as Record<string, unknown>;
  } catch (err) {
    return {
      accepted: false,
      reason: err instanceof Error ? err.message : "Invalid phone",
    };
  }

  const url = `${cfg.baseUrl}/v1/public/track/users/`;
  const phoneMasked = maskPhone(String(body["phoneNumber"] ?? ""));
  console.info("[interakt] track user", {
    url,
    phoneMasked,
    traitKeys: Object.keys((body["traits"] as object) ?? {}).sort(),
  });

  let lastError = "Interakt track user failed";
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: authHeader(cfg.apiKey),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429 || res.status >= 500) {
        lastError = res.status === 429 ? "Interakt rate limited" : "Interakt unavailable";
        if (attempt < MAX_RETRIES) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        console.error("[interakt] track user failed", { status: res.status, reason: lastError, phoneMasked });
        return { accepted: false, reason: lastError, status: res.status };
      }

      const text = await res.text();
      let json: { result?: boolean; message?: string } = {};
      try {
        json = text ? (JSON.parse(text) as typeof json) : {};
      } catch {
        json = {};
      }

      if (!res.ok || json.result === false) {
        console.error("[interakt] track user rejected", {
          status: res.status,
          message: json.message ?? "rejected",
          phoneMasked,
        });
        return {
          accepted: false,
          reason: json.message || "Could not sync Interakt contact.",
          status: res.status,
        };
      }

      console.info("[interakt] track user accepted", { status: res.status, phoneMasked });
      return { accepted: true, status: res.status };
    } catch (err) {
      clearTimeout(timer);
      const aborted = err instanceof Error && err.name === "AbortError";
      lastError = aborted ? "Interakt timeout" : "Interakt network error";
      console.error("[interakt] track user error", { reason: lastError, attempt, phoneMasked });
      if (attempt < MAX_RETRIES) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      return { accepted: false, reason: lastError };
    }
  }

  return { accepted: false, reason: lastError };
}

/**
 * Explicit marketing opt-out sync: always sets whatsapp_opted_in=false + marketing_consent=false.
 * Bypasses contact-sync allowlist/enable gates so STOP handling still reaches Interakt.
 * Does not send a WhatsApp message.
 */
export async function pushMarketingOptOutToInterakt(input: {
  phone: string;
  name?: string | undefined;
}): Promise<InteraktTrackUserResult> {
  const traits = buildInteraktContactTraits({
    name: input.name || "Guest",
    totalCompletedOrders: 0,
    totalPurchaseValue: 0,
    lastOrderAtMs: null,
    loyaltyPoints: 0,
    marketingConsent: false,
  });
  return trackUser({
    phone: input.phone,
    traits,
    interaktAlreadyOptedOut: true,
    bypassSyncGates: true,
  });
}

/**
 * Contacts Retrieval API (read-only). Useful later for pulling Interakt-side opt-out state.
 * Not used for automatic marketing opt-in. Requires Advanced features for inbound STOP webhooks.
 * @see https://www.interakt.shop/resource-center/user-and-event-track-api/
 */
export async function fetchInteraktContactsPage(input?: {
  offset?: number;
  limit?: number;
  filters?: Array<Record<string, unknown>>;
}): Promise<{ ok: boolean; status?: number; body?: unknown; reason?: string }> {
  const cfg = interaktConfig();
  if (!cfg.enabled || !cfg.apiKey) {
    return { ok: false, reason: "Interakt not configured" };
  }
  const offset = Math.max(0, input?.offset ?? 0);
  const limit = Math.min(100, Math.max(1, input?.limit ?? 100));
  const url = `${cfg.baseUrl}/v1/public/apis/users/?offset=${offset}&limit=${limit}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: authHeader(cfg.apiKey),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ filters: input?.filters ?? [] }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!res.ok) return { ok: false, status: res.status, body, reason: "Contacts retrieval failed" };
    return { ok: true, status: res.status, body };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      reason: err instanceof Error && err.name === "AbortError" ? "Interakt timeout" : "Interakt network error",
    };
  }
}

function traitBool(traits: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.prototype.hasOwnProperty.call(traits, key)) return undefined;
  const v = traits[key];
  if (typeof v === "boolean") return v;
  if (v === 0 || v === "0" || v === "false" || v === "False") return false;
  if (v === 1 || v === "1" || v === "true" || v === "True") return true;
  return undefined;
}

/**
 * Best-effort Interakt-side opt-out lookup via Contacts Retrieval API.
 * If the plan/API is unavailable, returns available=false and does not guess.
 */
export async function fetchInteraktContactOptOut(phoneRaw: string): Promise<{
  available: boolean;
  optedOut?: boolean;
  reason?: string;
  status?: number;
}> {
  let phone: NormalizedPhone;
  try {
    phone = normalizeInteraktPhone(phoneRaw);
  } catch {
    return { available: false, reason: "Invalid phone" };
  }

  const page = await fetchInteraktContactsPage({
    offset: 0,
    limit: 10,
    filters: [
      {
        trait: "phone_number",
        op: "eq",
        val: phone.phoneNumber,
      },
    ],
  });

  if (!page.ok) {
    return {
      available: false,
      reason: page.reason ?? "Contacts retrieval unavailable",
      ...(page.status != null ? { status: page.status } : {}),
    };
  }

  const body = page.body as {
    results?: Array<{ phone_number?: string; country_code?: string; traits?: Record<string, unknown> }>;
    data?: Array<{ phone_number?: string; country_code?: string; traits?: Record<string, unknown> }>;
    users?: Array<{ phone_number?: string; country_code?: string; traits?: Record<string, unknown> }>;
  } | null;

  const rows = body?.results ?? body?.data ?? body?.users ?? [];
  const match = rows.find((r) => {
    const digits = String(r.phone_number ?? "").replace(/\D/g, "");
    return digits === phone.phoneNumber || digits.endsWith(phone.phoneNumber);
  });
  if (!match) {
    return { available: true, optedOut: false, reason: "contact_not_found" };
  }
  const traits = match.traits && typeof match.traits === "object" ? match.traits : {};
  const optedIn = traitBool(traits, "whatsapp_opted_in");
  if (optedIn === false) return { available: true, optedOut: true };
  if (optedIn === true) return { available: true, optedOut: false };
  return { available: true, optedOut: false, reason: "opt_in_trait_absent" };
}

async function postMessage(
  cfg: InteraktConfig,
  body: Record<string, unknown>,
): Promise<InteraktSendResult> {
  if (!cfg.enabled) {
    return { accepted: false, skipped: true, reason: "Interakt disabled" };
  }
  if (!cfg.apiKey) {
    return { accepted: false, skipped: true, reason: "Interakt API key missing" };
  }

  const url = `${cfg.baseUrl}/v1/public/message/`;
  const shape = describeInteraktPayload(body);
  console.info("[interakt] request", { url, authScheme: "Basic", ...shape });

  let lastError = "Interakt request failed";

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: authHeader(cfg.apiKey),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      // Growth plan public API limit: 300 requests/minute. Back off on 429.
      if (res.status === 429 || res.status >= 500) {
        lastError = res.status === 429 ? "Interakt rate limited" : "Interakt unavailable";
        if (attempt < MAX_RETRIES) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        console.error("[interakt] send failed", { status: res.status, reason: lastError, ...shape });
        return { accepted: false, reason: lastError };
      }

      const text = await res.text();
      let json: { result?: boolean; message?: string; id?: string } = {};
      try {
        json = text ? (JSON.parse(text) as typeof json) : {};
      } catch {
        json = {};
      }

      if (!res.ok || json.result === false) {
        const providerReason = (json.message || "").trim() || "Could not send WhatsApp message.";
        const terminalOptOut = isProviderMarketingOptOutError(providerReason);
        console.error("[interakt] send rejected", {
          status: res.status,
          message: providerReason,
          providerMessageId: json.id ?? null,
          terminalOptOut,
          ...shape,
        });
        return { accepted: false, reason: providerReason, ...(terminalOptOut ? { terminalOptOut: true } : {}) };
      }

      console.info("[interakt] api accepted", {
        status: res.status,
        providerMessageId: json.id ?? null,
        interaktMessage: json.message ?? null,
        note: "API acceptance is not WhatsApp delivery",
        ...shape,
      });

      return {
        accepted: true,
        ...(json.id ? { providerMessageId: json.id } : {}),
      };
    } catch (err) {
      clearTimeout(timer);
      const aborted = err instanceof Error && err.name === "AbortError";
      lastError = aborted ? "Interakt timeout" : "Interakt network error";
      console.error("[interakt] send error", { reason: lastError, attempt, ...shape });
      if (attempt < MAX_RETRIES) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      return { accepted: false, reason: lastError };
    }
  }

  return { accepted: false, reason: lastError };
}

export async function sendTemplate(input: {
  phone: string;
  template: InteraktTemplatePayload;
  callbackData?: string;
  campaignId?: string;
}): Promise<InteraktSendResult> {
  const cfg = interaktConfig();
  const phone = normalizeInteraktPhone(input.phone, cfg.defaultCountryCode);
  const template: Record<string, unknown> = {
    name: input.template.name,
    languageCode: input.template.languageCode || "en",
  };
  if (input.template.headerValues?.length) template["headerValues"] = input.template.headerValues;
  if (input.template.bodyValues?.length) template["bodyValues"] = input.template.bodyValues;
  if (input.template.buttonValues) template["buttonValues"] = input.template.buttonValues;
  if (input.template.fileName) template["fileName"] = input.template.fileName;

  const body: Record<string, unknown> = {
    countryCode: phone.countryCode,
    phoneNumber: phone.phoneNumber,
    type: "Template",
    template,
  };
  if (input.callbackData) body["callbackData"] = input.callbackData.slice(0, 512);
  if (input.campaignId) body["campaignId"] = input.campaignId;

  return postMessage(cfg, body);
}

/**
 * Copy-code authentication template.
 * Sends the docs-minimal payload only (no callbackData / extra fields).
 * OTP must appear in bodyValues and buttonValues["0"].
 */
export async function sendAuthenticationOtp(phone: string, code: string, _callbackData?: string) {
  const cfg = interaktConfig();
  try {
    const body = buildAuthenticationOtpRequest({ phone, code });
    return postMessage(cfg, body as unknown as Record<string, unknown>);
  } catch (err) {
    return {
      accepted: false,
      reason: err instanceof Error ? err.message : "Invalid OTP request",
    } satisfies InteraktSendResult;
  }
}

/**
 * Body values for approved template `grizzly_order_confirmation`:
 * {{1}} customer name
 * {{2}} customer-facing order number (no leading # — template text already has #)
 * {{3}} paid amount in rupees (no ₹ — template text already has ₹)
 * Header/buttons: none. Footer is static ("Grizzly Pizzeria").
 *
 * Language must match Meta/Interakt exactly (`en` for plain English; not `en_US` unless
 * the template was created under that code).
 *
 * Amount uses integer paise rounding (rupees * 100) so half-rupee totals keep two decimals.
 */
export function formatOrderAmountRupees(orderTotal: string | number): string {
  const amountRaw = String(orderTotal ?? "")
    .replace(/₹/g, "")
    .replace(/\bRs\.?\b/gi, "")
    .replace(/,/g, "")
    .trim();
  const amountNum = Number(amountRaw);
  if (!Number.isFinite(amountNum)) {
    return amountRaw.replace(/[^\d.]/g, "");
  }
  const paise = Math.round(amountNum * 100);
  if (paise % 100 === 0) return String(paise / 100);
  return (paise / 100).toFixed(2);
}

export function buildOrderConfirmationBodyValues(input: {
  customerName: string;
  orderNumber: string | number;
  orderTotal: string | number;
}): [string, string, string] {
  const name = String(input.customerName ?? "").trim() || "Guest";
  const orderNumber = String(input.orderNumber ?? "")
    .trim()
    .replace(/^#+/, "");
  return [name, orderNumber, formatOrderAmountRupees(input.orderTotal)];
}

/** Comma/space-separated 10-digit mobiles. Empty = no extra gate (still requires approval flag). */
export function orderConfirmationAllowlist(): string[] {
  const raw = process.env["INTERAKT_ORDER_CONFIRMATION_ALLOWLIST"]?.trim() ?? "";
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((p) => p.replace(/\D/g, ""))
    .map((p) => (p.length === 12 && p.startsWith("91") ? p.slice(2) : p))
    .filter((p) => p.length === 10);
}

export function isOrderConfirmationPhoneAllowed(phone: string): boolean {
  const allow = orderConfirmationAllowlist();
  if (!allow.length) return true;
  try {
    const normalized = normalizeInteraktPhone(phone).phoneNumber;
    return allow.includes(normalized);
  } catch {
    return false;
  }
}

/**
 * Utility/transactional order confirmation.
 * Interakt dashboard "WhatsApp Opted = True" filters apply to marketing campaigns;
 * the Template Send API does not document blocking Utility templates when
 * whatsapp_opted_in=false. We intentionally do not consult marketing consent or
 * the local suppression list here — STOP must not stop paid-order receipts.
 */
export async function sendOrderConfirmation(input: {
  phone: string;
  customerName: string;
  orderNumber: string | number;
  orderTotal: string | number;
  callbackData?: string;
}) {
  const cfg = interaktConfig();
  if (!cfg.orderConfirmationApproved) {
    return {
      accepted: false,
      skipped: true,
      reason: "Order confirmation template not approved",
    } satisfies InteraktSendResult;
  }
  if (!isOrderConfirmationPhoneAllowed(input.phone)) {
    return {
      accepted: false,
      skipped: true,
      reason: "Phone not on order confirmation allowlist",
    } satisfies InteraktSendResult;
  }
  const bodyValues = buildOrderConfirmationBodyValues(input);
  return sendTemplate({
    phone: input.phone,
    ...(input.callbackData ? { callbackData: input.callbackData } : {}),
    template: {
      name: cfg.orderConfirmationTemplate,
      languageCode: cfg.orderConfirmationLanguage,
      bodyValues,
    },
  });
}

export async function sendOrderStatusUpdate(_input: {
  phone: string;
  templateName: string;
  bodyValues: string[];
  callbackData?: string;
}) {
  // Status templates are not approved yet — refuse to invent names.
  return {
    accepted: false,
    skipped: true,
    reason: "Order status templates not configured",
  } satisfies InteraktSendResult;
}

export async function sendMarketingTemplate(input: {
  phone: string;
  bodyValues?: string[];
  headerValues?: string[];
  templateName?: string;
  languageCode?: string;
  callbackData?: string;
}) {
  const cfg = interaktConfig();
  if (!cfg.marketingApproved) {
    return {
      accepted: false,
      skipped: true,
      reason: "Marketing template not approved",
    } satisfies InteraktSendResult;
  }
  if (!envFlag("INTERAKT_MARKETING_SEND_ENABLED", false)) {
    return {
      accepted: false,
      skipped: true,
      reason: "Marketing send disabled until opt-out workflow is verified",
    } satisfies InteraktSendResult;
  }
  const { isMarketingPhoneAllowed } = await import("./wa-marketing");
  if (!isMarketingPhoneAllowed(input.phone)) {
    return {
      accepted: false,
      skipped: true,
      reason: "Phone not on marketing allowlist",
    } satisfies InteraktSendResult;
  }
  // Prefer dedicated marketing rate budget so transactional confirmations keep headroom.
  const { awaitMarketingSendRateSlot } = await import("./interakt-rate-limit");
  await awaitMarketingSendRateSlot();
  return sendTemplate({
    phone: input.phone,
    ...(input.callbackData ? { callbackData: input.callbackData } : {}),
    template: {
      name: input.templateName || cfg.marketingTemplate,
      languageCode: input.languageCode || "en",
      ...(input.headerValues?.length ? { headerValues: input.headerValues } : {}),
      ...(input.bodyValues?.length ? { bodyValues: input.bodyValues } : {}),
    },
  });
}

export function interaktWebhookSignature(secret: string, rawBody: string | Buffer) {
  const payload = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const hex = createHmac("sha256", secret).update(payload).digest("hex");
  return `sha256=${hex}`;
}

export function verifyInteraktWebhookSignature(secret: string, rawBody: string | Buffer, header: string | null) {
  if (!secret || !header) return false;
  const expected = interaktWebhookSignature(secret, rawBody);
  const a = Buffer.from(expected);
  const b = Buffer.from(header.trim());
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function mapInteraktWebhookType(type: string): InteraktDeliveryStatus | null {
  switch (type) {
    case "message_api_sent":
    case "message_campaign_sent":
      return "sent";
    case "message_api_delivered":
    case "message_campaign_delivered":
      return "delivered";
    case "message_api_read":
    case "message_campaign_read":
      return "read";
    case "message_api_failed":
    case "message_campaign_failed":
      return "failed";
    default:
      return null;
  }
}
