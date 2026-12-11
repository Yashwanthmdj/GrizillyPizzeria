import { uid } from "@/lib/id";
import {
  interaktConfig,
  isProviderMarketingOptOutError,
  mapInteraktWebhookType,
  sendMarketingTemplate,
  sendOrderConfirmation,
  sendTemplate,
  type InteraktDeliveryStatus,
} from "./interakt";
import { exec, parseJson, serialize } from "./db";
import {
  shouldApplyDeliveryStatus,
  sanitizeProviderError,
  syncRecipientFromOutbox,
} from "./wa-campaign-reporting";

export type OutboxKind = "order_confirmation" | "order_status" | "marketing" | "otp" | "template";
export type OutboxStatus = "pending" | "sending" | InteraktDeliveryStatus | "skipped";

type OutboxRow = {
  id: string;
  idempotency_key: string;
  kind: OutboxKind;
  phone: string;
  template_name: string;
  payload: string;
  status: OutboxStatus;
  provider_message_id: string | null;
  attempts: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  sent_at: number | null;
};

function row(r: object) {
  return r as Record<string, unknown>;
}
function s(r: object, key: string) {
  const v = row(r)[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function n(r: object, key: string) {
  return Number(row(r)[key] ?? 0);
}
function maybeS(r: object, key: string) {
  const v = row(r)[key];
  return typeof v === "string" ? v : null;
}

export async function enqueueWhatsApp(input: {
  idempotencyKey: string;
  kind: OutboxKind;
  phone: string;
  templateName: string;
  payload: Record<string, unknown>;
}) {
  const now = Date.now();
  const id = `wa_${uid()}`;
  await exec(
    `INSERT INTO whatsapp_outbox
      (id, idempotency_key, kind, phone, template_name, payload, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
     ON CONFLICT(idempotency_key) DO NOTHING`,
    [
      id,
      input.idempotencyKey,
      input.kind,
      input.phone,
      input.templateName,
      JSON.stringify(input.payload),
      now,
      now,
    ],
  );
  return input.idempotencyKey;
}

async function loadByIdempotency(key: string) {
  const rs = await exec("SELECT * FROM whatsapp_outbox WHERE idempotency_key = ?", [key]);
  return rs.rows[0] ?? null;
}

async function mark(
  id: string,
  patch: {
    status: OutboxStatus;
    providerMessageId?: string | null;
    lastError?: string | null;
    attempts?: number;
    sentAt?: number | null;
  },
) {
  const now = Date.now();
  await exec(
    `UPDATE whatsapp_outbox
     SET status = ?, provider_message_id = COALESCE(?, provider_message_id),
         last_error = ?, attempts = COALESCE(?, attempts),
         sent_at = COALESCE(?, sent_at), updated_at = ?
     WHERE id = ?`,
    [
      patch.status,
      patch.providerMessageId ?? null,
      patch.lastError ?? null,
      patch.attempts ?? null,
      patch.sentAt ?? null,
      now,
      id,
    ],
  );
  const keyRs = await exec(`SELECT idempotency_key FROM whatsapp_outbox WHERE id = ?`, [id]);
  const key = maybeS(keyRs.rows[0] ?? {}, "idempotency_key");
  if (key?.startsWith("mkt:")) {
    void syncRecipientFromOutbox({
      idempotencyKey: key,
      status: patch.status,
      providerMessageId: patch.providerMessageId ?? null,
      failureDetail: patch.lastError ?? null,
      failureCode: patch.status === "failed" ? "send_failed" : null,
    }).catch(() => undefined);
  }
}

async function dispatchRow(raw: object) {
  const id = s(raw, "id");
  const kind = s(raw, "kind") as OutboxKind;
  const phone = s(raw, "phone");
  const templateName = s(raw, "template_name");
  const attempts = n(raw, "attempts") + 1;
  const payload = parseJson<Record<string, unknown>>(maybeS(raw, "payload"), {});
  const status = s(raw, "status");

  if (status === "sent" || status === "delivered" || status === "read" || status === "skipped") {
    return;
  }

  // Marketing only: recheck consent + suppression immediately before provider call.
  // Order confirmations are Utility/transactional and must NOT be blocked by marketing opt-out.
  if (kind === "marketing") {
    const { isSuppressed, isMarketingPhoneAllowed } = await import("./wa-marketing");
    const normalized = phone.replace(/\D/g, "").slice(-10);
    if (!isMarketingPhoneAllowed(normalized)) {
      await mark(id, { status: "skipped", lastError: "not_on_marketing_allowlist", attempts });
      return;
    }
    if (await isSuppressed(normalized)) {
      await mark(id, { status: "skipped", lastError: "suppressed", attempts });
      return;
    }
    const consentRs = await exec("SELECT wa_marketing_consent FROM customers WHERE phone = ?", [normalized]);
    const consent = Number((consentRs.rows[0] as Record<string, unknown> | undefined)?.["wa_marketing_consent"] ?? 0);
    if (consent !== 1) {
      await mark(id, { status: "skipped", lastError: "consent_revoked", attempts });
      return;
    }
  }

  await mark(id, { status: "sending", attempts });

  const callbackData = String(payload["callbackData"] ?? id);
  const bodyValues = Array.isArray(payload["bodyValues"]) ? (payload["bodyValues"] as string[]) : undefined;
  const buttonValues =
    payload["buttonValues"] && typeof payload["buttonValues"] === "object"
      ? (payload["buttonValues"] as Record<string, string[]>)
      : undefined;

  let result;
  if (kind === "order_confirmation") {
    result = await sendOrderConfirmation({
      phone,
      customerName: String(payload["customerName"] ?? "Guest"),
      orderNumber: String(payload["orderNumber"] ?? ""),
      orderTotal: String(payload["orderTotal"] ?? ""),
      callbackData,
    });
  } else if (kind === "marketing") {
    const headerValues = Array.isArray(payload["headerValues"])
      ? (payload["headerValues"] as string[])
      : undefined;
    const languageCode =
      typeof payload["languageCode"] === "string" ? payload["languageCode"] : "en";
    result = await sendMarketingTemplate({
      phone,
      callbackData,
      templateName,
      languageCode,
      ...(bodyValues ? { bodyValues } : {}),
      ...(headerValues?.length ? { headerValues } : {}),
    });
  } else {
    result = await sendTemplate({
      phone,
      callbackData,
      template: {
        name: templateName,
        languageCode: "en",
        ...(bodyValues ? { bodyValues } : {}),
        ...(buttonValues ? { buttonValues } : {}),
      },
    });
  }

  if (result.skipped) {
    await mark(id, { status: "skipped", lastError: result.reason ?? "skipped", attempts });
    return;
  }
  if (!result.accepted) {
    // Provider opt-out rejections are terminal for marketing — never retry.
    const terminal =
      kind === "marketing" &&
      (result.terminalOptOut === true || isProviderMarketingOptOutError(result.reason));
    await mark(id, {
      status: terminal ? "skipped" : "failed",
      lastError: terminal ? `provider_opt_out:${result.reason ?? "opted out"}` : result.reason ?? "send failed",
      attempts,
    });
    return;
  }
  await mark(id, {
    status: "sent",
    providerMessageId: result.providerMessageId ?? null,
    lastError: null,
    attempts,
    sentAt: Date.now(),
  });
}

/** Process one pending outbox row by idempotency key (safe to call fire-and-forget). */
export async function processWhatsAppOutbox(idempotencyKey: string) {
  try {
    return await serialize(async () => {
      const raw = await loadByIdempotency(idempotencyKey);
      if (!raw) return;
      await dispatchRow(raw);
    });
  } catch (err) {
    // Never reject into void callers (tests/tear-down can close the DB mid-flight).
    console.error("[whatsapp-outbox] process failed", {
      reason: err instanceof Error ? err.message : "unknown",
    });
  }
}

export function orderConfirmationKey(orderId: string) {
  return `order_confirm:${orderId}`;
}

export function enqueueOrderConfirmationSafe(input: {
  orderId: string;
  phone: string;
  customerName: string;
  orderNumber: number;
  orderTotal: number;
}) {
  const cfg = interaktConfig();
  const key = orderConfirmationKey(input.orderId);
  void (async () => {
    try {
      await enqueueWhatsApp({
        idempotencyKey: key,
        kind: "order_confirmation",
        phone: input.phone,
        templateName: cfg.orderConfirmationTemplate,
        payload: {
          customerName: input.customerName,
          orderNumber: input.orderNumber,
          orderTotal: input.orderTotal,
          callbackData: key,
        },
      });
      await processWhatsAppOutbox(key);
    } catch (err) {
      console.error("[whatsapp-outbox] order confirmation enqueue failed", {
        reason: err instanceof Error ? err.message : "unknown",
      });
    }
  })();
}

export async function recordWebhookEvent(input: {
  eventKey: string;
  eventType: string;
  providerMessageId?: string | null;
  payload: unknown;
  failureCode?: string | null;
  failureDetail?: string | null;
}) {
  const now = Date.now();
  try {
    await exec(
      `INSERT INTO whatsapp_webhook_events (id, event_key, event_type, provider_message_id, payload, received_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        `whe_${uid()}`,
        input.eventKey,
        input.eventType,
        input.providerMessageId ?? null,
        JSON.stringify(input.payload),
        now,
      ],
    );
  } catch {
    return { duplicate: true as const };
  }

  const status = mapInteraktWebhookType(input.eventType);
  if (status && input.providerMessageId) {
    const existing = await exec(
      `SELECT id, status, idempotency_key, last_error FROM whatsapp_outbox WHERE provider_message_id = ?`,
      [input.providerMessageId],
    );
    for (const row of existing.rows) {
      const current = s(row as object, "status");
      if (!shouldApplyDeliveryStatus(current, status)) continue;
      const failDetail =
        status === "failed"
          ? sanitizeProviderError(input.failureDetail) || sanitizeProviderError(input.failureCode) || "provider_failed"
          : null;
      const failCode = status === "failed" ? sanitizeProviderError(input.failureCode, 40) : null;
      await exec(
        `UPDATE whatsapp_outbox
         SET status = ?,
             last_error = COALESCE(?, last_error),
             updated_at = ?
         WHERE id = ?`,
        [status, failDetail, now, s(row as object, "id")],
      );
      const key = maybeS(row as object, "idempotency_key");
      if (key?.startsWith("mkt:")) {
        await syncRecipientFromOutbox({
          idempotencyKey: key,
          status,
          providerMessageId: input.providerMessageId,
          failureCode: failCode,
          failureDetail: failDetail,
        });
      }
    }
  }
  return { duplicate: false as const };
}

/**
 * Cancel queued promotional (marketing) outbox rows for a phone.
 * Does not touch order_confirmation / transactional rows.
 */
export async function cancelPendingMarketingForPhone(phoneRaw: string) {
  const phone = phoneRaw.replace(/\D/g, "").slice(-10);
  const now = Date.now();
  const rs = await exec(
    `SELECT id FROM whatsapp_outbox
     WHERE kind = 'marketing'
       AND status IN ('pending', 'sending', 'failed')
       AND (
         phone = ?
         OR phone = ?
         OR replace(replace(phone, '+', ''), ' ', '') LIKE ?
       )`,
    [phone, `91${phone}`, `%${phone}`],
  );
  let cancelled = 0;
  for (const row of rs.rows) {
    const id = String((row as Record<string, unknown>)["id"] ?? "");
    if (!id) continue;
    await exec(
      `UPDATE whatsapp_outbox
       SET status = 'skipped', last_error = 'customer_opted_out', updated_at = ?
       WHERE id = ? AND status IN ('pending', 'sending', 'failed')`,
      [now, id],
    );
    cancelled += 1;
  }
  await exec(
    `UPDATE wa_campaign_recipients
     SET status = 'skipped', last_error = 'customer_opted_out', updated_at = ?
     WHERE phone = ? AND status IN ('queued', 'pending', 'sending')`,
    [now, phone],
  );
  return { phone, cancelled };
}

export async function setMarketingConsent(phone: string, consented: boolean, source: string) {
  const now = Date.now();
  const normalized = phone.replace(/\D/g, "").slice(-10);
  if (consented) {
    const { isSuppressed } = await import("./wa-marketing");
    if (await isSuppressed(normalized)) {
      throw new Error("This number is on the WhatsApp marketing suppression list.");
    }
  }
  await exec(
    `UPDATE customers
     SET wa_marketing_consent = ?, wa_marketing_consent_at = ?, wa_marketing_consent_source = ?
     WHERE phone = ?`,
    [consented ? 1 : 0, now, source, normalized || phone],
  );
  const { enqueueContactSyncSafe } = await import("./interakt-contact-sync");
  enqueueContactSyncSafe(normalized || phone);
}

export async function enqueueMarketingIfConsented(input: {
  phone: string;
  bodyValues?: string[];
  headerValues?: string[];
  campaignKey: string;
  templateName?: string;
}) {
  const cfg = interaktConfig();
  if (!cfg.marketingApproved) {
    return { ok: false as const, reason: "Marketing template not approved" };
  }
  const phone = input.phone.replace(/\D/g, "").slice(-10);
  const { isSuppressed } = await import("./wa-marketing");
  if (await isSuppressed(phone)) {
    return { ok: false as const, reason: "Phone is suppressed from WhatsApp marketing" };
  }
  const rs = await exec("SELECT wa_marketing_consent FROM customers WHERE phone = ?", [phone]);
  const consent = Number((rs.rows[0] as Record<string, unknown> | undefined)?.["wa_marketing_consent"] ?? 0);
  if (!consent) {
    return { ok: false as const, reason: "Customer has not consented to WhatsApp marketing" };
  }
  const key = `marketing:${input.campaignKey}:${phone}`;
  await enqueueWhatsApp({
    idempotencyKey: key,
    kind: "marketing",
    phone,
    templateName: input.templateName || cfg.marketingTemplate,
    payload: {
      bodyValues: input.bodyValues ?? [],
      ...(input.headerValues?.length ? { headerValues: input.headerValues } : {}),
      callbackData: key,
    },
  });
  void processWhatsAppOutbox(key);
  return { ok: true as const };
}

export type { OutboxRow };
