/**
 * Campaign delivery reporting: status ranks, rollup labels, outbox↔recipient sync.
 * Never sends WhatsApp messages.
 */
import { exec } from "./db";

/** Canonical campaign rollup statuses (DB + API). */
export type CampaignRollupStatus =
  | "draft"
  | "dispatching"
  | "dispatched"
  | "completed"
  | "partially_delivered"
  | "failed";

/** Recipient / outbox delivery statuses we track. */
export type DeliveryTrackStatus =
  | "queued"
  | "pending"
  | "sending"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "skipped";

export const CAMPAIGN_STATUS_LABEL: Record<string, string> = {
  draft: "Queued",
  dispatching: "Dispatching",
  sending: "Dispatching", // legacy
  dispatched: "Dispatched",
  sent: "Dispatched", // legacy — reconcile replaces
  completed: "Completed",
  partially_delivered: "Partially Delivered",
  failed: "Failed",
};

const DELIVERY_RANK: Record<string, number> = {
  skipped: 0,
  queued: 1,
  pending: 1,
  sending: 2,
  sent: 3,
  failed: 3,
  delivered: 4,
  read: 5,
};

/**
 * Prevent out-of-order webhooks from regressing a stronger delivery state.
 * Allows sent→failed; blocks delivered/read→failed or read→delivered.
 */
export function shouldApplyDeliveryStatus(current: string, next: string): boolean {
  if (!next) return false;
  if (current === next) return true;
  const cr = DELIVERY_RANK[current] ?? 0;
  const nr = DELIVERY_RANK[next] ?? 0;
  if (nr > cr) return true;
  if (current === "sent" && next === "failed") return true;
  if (current === "failed" && (next === "delivered" || next === "read")) return true;
  return false;
}

export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  if (d.length < 4) return "***";
  return `***${d.slice(-4)}`;
}

/** Strip phones, emails, long tokens; keep short provider codes/messages. */
export function sanitizeProviderError(raw: unknown, maxLen = 180): string | null {
  if (raw == null) return null;
  let text = typeof raw === "string" ? raw : JSON.stringify(raw);
  text = text
    .replace(/\b\d{10,15}\b/g, "[phone]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b(Bearer|token|api[_-]?key|secret)[=:\s]+[^\s,;]+/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.slice(0, maxLen);
}

export function extractWebhookFailure(data: Record<string, unknown>): {
  code: string | null;
  detail: string | null;
} {
  const errObj =
    data["error"] && typeof data["error"] === "object"
      ? (data["error"] as Record<string, unknown>)
      : null;
  const messageObj =
    data["message"] && typeof data["message"] === "object"
      ? (data["message"] as Record<string, unknown>)
      : null;
  const codeRaw =
    data["error_code"] ??
    data["errorCode"] ??
    data["code"] ??
    errObj?.["code"] ??
    errObj?.["error_code"] ??
    messageObj?.["error_code"] ??
    messageObj?.["code"];
  const detailRaw =
    data["error_message"] ??
    data["errorMessage"] ??
    data["reason"] ??
    data["status_message"] ??
    errObj?.["message"] ??
    errObj?.["title"] ??
    messageObj?.["error"] ??
    messageObj?.["status"];
  const code = codeRaw != null ? sanitizeProviderError(String(codeRaw), 40) : null;
  const detail = detailRaw != null ? sanitizeProviderError(detailRaw) : null;
  return { code, detail };
}

export type CampaignDeliveryStats = {
  total: number;
  queued: number;
  pending: number;
  sending: number;
  accepted: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
  successPct: number;
};

function n(r: object, key: string) {
  return Number((r as Record<string, unknown>)[key] ?? 0);
}
function s(r: object, key: string) {
  const v = (r as Record<string, unknown>)[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function maybeS(r: object, key: string) {
  const v = (r as Record<string, unknown>)[key];
  return typeof v === "string" && v ? v : null;
}

/** Map outbox row status → recipient status for display. */
export function recipientStatusFromOutbox(ostatus: string | null | undefined, rstatus: string): string {
  if (rstatus === "skipped") return "skipped";
  if (!ostatus) return rstatus === "queued" ? "queued" : rstatus || "queued";
  if (ostatus === "pending") return "queued";
  if (ostatus === "sending") return "sending";
  if (ostatus === "sent") return "sent";
  if (ostatus === "delivered") return "delivered";
  if (ostatus === "read") return "read";
  if (ostatus === "failed") return "failed";
  if (ostatus === "skipped") return "skipped";
  return rstatus || "queued";
}

export function deriveCampaignRollupStatus(input: {
  currentStatus: string;
  stats: CampaignDeliveryStats;
}): CampaignRollupStatus {
  const { currentStatus, stats } = input;
  if (currentStatus === "draft") return "draft";
  if (currentStatus === "dispatching" || currentStatus === "sending") {
    // Still enqueueing — keep dispatching until callers flip to dispatched.
    if (stats.queued + stats.pending + stats.sending === stats.total && stats.accepted === 0) {
      return "dispatching";
    }
  }

  const terminal = stats.delivered + stats.read + stats.failed + stats.skipped;
  const inFlight = stats.queued + stats.pending + stats.sending + stats.sent;
  const success = stats.delivered + stats.read;

  if (stats.total === 0) return "dispatched";

  if (terminal >= stats.total) {
    if (success === 0) return "failed";
    if (stats.failed === 0) return "completed";
    return "partially_delivered";
  }
  if (inFlight > 0 || stats.accepted > 0) return "dispatched";
  return "dispatched";
}

export function computeStatsFromRows(
  rows: Array<{ rstatus: string; ostatus: string | null; hasProviderId: boolean }>,
): CampaignDeliveryStats {
  const stats: CampaignDeliveryStats = {
    total: 0,
    queued: 0,
    pending: 0,
    sending: 0,
    accepted: 0,
    sent: 0,
    delivered: 0,
    read: 0,
    failed: 0,
    skipped: 0,
    successPct: 0,
  };
  for (const row of rows) {
    stats.total += 1;
    if (row.hasProviderId || ["sent", "delivered", "read", "failed"].includes(row.ostatus || "")) {
      stats.accepted += 1;
    }
    const eff = recipientStatusFromOutbox(row.ostatus, row.rstatus);
    if (eff === "skipped") stats.skipped += 1;
    else if (eff === "read") stats.read += 1;
    else if (eff === "delivered") stats.delivered += 1;
    else if (eff === "failed") stats.failed += 1;
    else if (eff === "sent") stats.sent += 1;
    else if (eff === "sending") stats.sending += 1;
    else if (eff === "pending") stats.pending += 1;
    else stats.queued += 1;
  }
  const denom = Math.max(1, stats.total - stats.skipped);
  stats.successPct = Math.round(((stats.delivered + stats.read) / denom) * 1000) / 10;
  return stats;
}

/**
 * Sync one campaign's recipient rows from outbox (no sends).
 * Safe for duplicate calls and out-of-order webhook catch-up.
 */
export async function reconcileCampaignDelivery(campaignId: string) {
  const recipients = await exec(
    `SELECT r.phone, r.status AS rstatus, r.idempotency_key, r.last_error, r.updated_at,
            o.status AS ostatus, o.provider_message_id, o.last_error AS oerror, o.updated_at AS oupdated
     FROM wa_campaign_recipients r
     LEFT JOIN whatsapp_outbox o ON o.idempotency_key = r.idempotency_key
     WHERE r.campaign_id = ?`,
    [campaignId],
  );
  const now = Date.now();
  const statRows: Array<{ rstatus: string; ostatus: string | null; hasProviderId: boolean }> = [];

  for (const row of recipients.rows) {
    const rstatus = s(row as object, "rstatus");
    const ostatus = maybeS(row as object, "ostatus");
    const pmid = maybeS(row as object, "provider_message_id");
    const oerror = maybeS(row as object, "oerror");
    const next = recipientStatusFromOutbox(ostatus, rstatus);
    statRows.push({ rstatus, ostatus, hasProviderId: Boolean(pmid) });

    if (rstatus === "skipped") continue;
    if (rstatus !== next && !shouldApplyDeliveryStatus(rstatus, next)) continue;

    const failureCode =
      next === "failed" ? sanitizeProviderError(oerror?.split(":")[0] ?? "provider_failed", 40) : null;
    const failureDetail = next === "failed" ? sanitizeProviderError(oerror) : null;

    await exec(
      `UPDATE wa_campaign_recipients
       SET status = ?,
           provider_message_id = COALESCE(?, provider_message_id),
           last_error = COALESCE(?, last_error),
           failure_code = COALESCE(?, failure_code),
           failure_detail = COALESCE(?, failure_detail),
           updated_at = ?
       WHERE campaign_id = ? AND phone = ?`,
      [next, pmid, failureDetail, failureCode, failureDetail, now, campaignId, s(row as object, "phone")],
    );
  }

  const stats = computeStatsFromRows(statRows);
  const camp = await exec(`SELECT status FROM wa_campaigns WHERE id = ?`, [campaignId]);
  const current = s(camp.rows[0] ?? {}, "status") || "draft";
  if (current === "draft") {
    return { stats, status: "draft" as CampaignRollupStatus };
  }
  let rollup = deriveCampaignRollupStatus({ currentStatus: current, stats });
  // After enqueue finished, never stay on dispatching if we have recipients
  if ((current === "dispatching" || current === "sending") && stats.total > 0 && stats.accepted === 0) {
    const stillOnlyQueued = stats.queued + stats.pending === stats.total - stats.skipped;
    rollup = stillOnlyQueued ? "dispatching" : "dispatched";
  }
  if (current === "sent" || current === "dispatched" || current === "completed" || current === "partially_delivered" || current === "failed" || current === "dispatching" || current === "sending") {
    // Prefer derived terminal/partial labels once any acceptance exists or all terminal
    rollup = deriveCampaignRollupStatus({
      currentStatus: current === "sending" ? "dispatching" : current === "sent" ? "dispatched" : current,
      stats,
    });
    if (rollup === "dispatching" && (stats.accepted > 0 || stats.sent + stats.delivered + stats.read + stats.failed > 0)) {
      rollup = deriveCampaignRollupStatus({ currentStatus: "dispatched", stats });
    }
  }

  await exec(`UPDATE wa_campaigns SET status = ?, updated_at = ?, recipient_count = ? WHERE id = ?`, [
    rollup,
    now,
    stats.total,
    campaignId,
  ]);
  return { stats, status: rollup };
}

/** Apply outbox status change onto matching campaign recipient (idempotent, no-regress). */
export async function syncRecipientFromOutbox(input: {
  idempotencyKey: string;
  status: string;
  providerMessageId?: string | null;
  failureCode?: string | null;
  failureDetail?: string | null;
}) {
  if (!input.idempotencyKey.startsWith("mkt:")) return;
  // mkt:{campaignId}:{phone}
  const parts = input.idempotencyKey.split(":");
  if (parts.length < 3) return;
  const campaignId = parts[1]!;
  const phone = parts.slice(2).join(":");
  const rs = await exec(
    `SELECT status FROM wa_campaign_recipients WHERE campaign_id = ? AND phone = ?`,
    [campaignId, phone],
  );
  if (!rs.rows.length) return;
  const current = s(rs.rows[0] as object, "status");
  if (current === "skipped") return;
  const next = recipientStatusFromOutbox(input.status, current);
  if (!shouldApplyDeliveryStatus(current, next)) return;
  const now = Date.now();
  const failCode = next === "failed" ? sanitizeProviderError(input.failureCode, 40) : null;
  const failDetail = next === "failed" ? sanitizeProviderError(input.failureDetail) : null;
  await exec(
    `UPDATE wa_campaign_recipients
     SET status = ?,
         provider_message_id = COALESCE(?, provider_message_id),
         last_error = COALESCE(?, last_error),
         failure_code = COALESCE(?, failure_code),
         failure_detail = COALESCE(?, failure_detail),
         updated_at = ?
     WHERE campaign_id = ? AND phone = ?`,
    [next, input.providerMessageId ?? null, failDetail, failCode, failDetail, now, campaignId, phone],
  );
  await reconcileCampaignDelivery(campaignId);
}

export async function loadCampaignRecipientReport(campaignId: string) {
  const rs = await exec(
    `SELECT r.phone, r.status, r.idempotency_key, r.last_error, r.failure_code, r.failure_detail,
            r.provider_message_id, r.updated_at,
            o.status AS ostatus, o.provider_message_id AS opmid, o.last_error AS oerror
     FROM wa_campaign_recipients r
     LEFT JOIN whatsapp_outbox o ON o.idempotency_key = r.idempotency_key
     WHERE r.campaign_id = ?
     ORDER BY r.phone`,
    [campaignId],
  );
  return rs.rows.map((row) => {
    const phone = s(row as object, "phone");
    const rstatus = s(row as object, "status");
    const ostatus = maybeS(row as object, "ostatus");
    const status = recipientStatusFromOutbox(ostatus, rstatus);
    const pmid = maybeS(row as object, "provider_message_id") || maybeS(row as object, "opmid");
    const failureCode = maybeS(row as object, "failure_code");
    const failureDetail =
      maybeS(row as object, "failure_detail") ||
      (status === "failed" ? sanitizeProviderError(maybeS(row as object, "oerror") || maybeS(row as object, "last_error")) : null);
    return {
      phoneMasked: maskPhone(phone),
      status,
      statusLabel: status.charAt(0).toUpperCase() + status.slice(1),
      providerMessageId: pmid,
      failureCode,
      failureReason: failureDetail,
      updatedAt: n(row as object, "updated_at") || null,
      accepted: Boolean(pmid) || ["sent", "delivered", "read", "failed"].includes(status),
    };
  });
}
