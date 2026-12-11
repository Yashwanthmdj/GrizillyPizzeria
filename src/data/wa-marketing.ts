/**
 * WhatsApp marketing / campaign orchestration.
 * Sends stay gated until INTERAKT_MARKETING_APPROVED and opt-out reconciliation are satisfied.
 */
import { uid } from "@/lib/id";
import {
  APPROVED_MARKETING_TEMPLATES,
  buildMarketingBodyValues,
  previewMarketingBody,
  type MarketingTemplateKind,
} from "./wa-marketing-templates";
import { interaktConfig, normalizeInteraktPhone } from "./interakt";
import { exec, parseJson, serialize } from "./db";
import { enqueueWhatsApp, processWhatsAppOutbox } from "./whatsapp-outbox";
import {
  CAMPAIGN_STATUS_LABEL,
  loadCampaignRecipientReport,
  reconcileCampaignDelivery,
  type CampaignDeliveryStats,
} from "./wa-campaign-reporting";

export type AudienceFilter =
  | "all_eligible"
  | "repeat"
  | "new"
  | "inactive"
  | "high_value"
  | "selected";

export type CampaignDraftInput = {
  kind: MarketingTemplateKind;
  title: string;
  promotionalOffer?: string | undefined;
  campaignName?: string | undefined;
  exclusiveOffer?: string | undefined;
  offerExpiryDate?: string | undefined;
  audience: AudienceFilter;
  selectedPhones?: string[] | undefined;
  highValueMinInr?: number | undefined;
  inactiveDays?: number | undefined;
};

export type EligibleRecipient = {
  phone: string;
  name: string;
  visits: number;
  points: number;
  lastVisit: number | null;
  purchaseTotal: number;
};

function envFlag(name: string, fallback = false) {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

function n(r: object, key: string) {
  return Number((r as Record<string, unknown>)[key] ?? 0);
}
function s(r: object, key: string) {
  const v = (r as Record<string, unknown>)[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function maybeN(r: object, key: string) {
  const v = (r as Record<string, unknown>)[key];
  return v == null || v === "" ? null : Number(v);
}

export function marketingSendEnabled() {
  // Dual gate: template approval + explicit send enable after opt-out workflow verified.
  return envFlag("INTERAKT_MARKETING_APPROVED", false) && envFlag("INTERAKT_MARKETING_SEND_ENABLED", false);
}

/** Independent of test sends — bulk campaign dispatch stays off until explicitly armed. */
export function marketingBulkEnabled() {
  return envFlag("INTERAKT_MARKETING_BULK_ENABLED", false);
}

/** Provisional Meta/Interakt marketing conversation cost (INR). Always treated as estimated. */
export const DEFAULT_MARKETING_COST_INR = 0.958;

export function marketingCostInrPerMessage() {
  const raw = Number(process.env["INTERAKT_MARKETING_COST_INR"] ?? String(DEFAULT_MARKETING_COST_INR));
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MARKETING_COST_INR;
}

/**
 * Test-only phone allowlist for marketing sends.
 * Empty + INTERAKT_MARKETING_ALLOW_ALL≠true → fail-closed (no marketing phones allowed).
 */
export function marketingAllowlist(): string[] {
  const raw = process.env["INTERAKT_MARKETING_ALLOWLIST"]?.trim() ?? "";
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((p) => p.replace(/\D/g, ""))
    .map((p) => (p.length === 12 && p.startsWith("91") ? p.slice(2) : p))
    .filter((p) => p.length === 10);
}

export function isMarketingPhoneAllowed(phone: string): boolean {
  if (envFlag("INTERAKT_MARKETING_ALLOW_ALL", false)) return true;
  const allow = marketingAllowlist();
  if (!allow.length) return false;
  try {
    const normalized = normalizeInteraktPhone(phone).phoneNumber;
    return allow.includes(normalized);
  } catch {
    return false;
  }
}

export function marketingReconcileMaxAgeMs() {
  const hours = Number(process.env["INTERAKT_MARKETING_RECONCILE_MAX_HOURS"] ?? "24");
  return Math.max(1, hours) * 3600_000;
}

export async function getMarketingMeta(key: string) {
  const rs = await exec("SELECT value FROM wa_marketing_meta WHERE key = ?", [key]);
  return rs.rows[0] ? s(rs.rows[0] as object, "value") : null;
}

export async function setMarketingMeta(key: string, value: string) {
  await exec(
    `INSERT INTO wa_marketing_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, Date.now()],
  );
}

export async function recordOptOutReconciliation(actor: string, note: string) {
  const now = Date.now();
  await setMarketingMeta("last_optout_reconcile_at", String(now));
  await setMarketingMeta("last_optout_reconcile_by", actor.slice(0, 80));
  await setMarketingMeta("last_optout_reconcile_note", note.slice(0, 500));
  return { at: now, actor, note };
}

export async function optOutReconciliationStatus() {
  const atRaw = await getMarketingMeta("last_optout_reconcile_at");
  const at = atRaw ? Number(atRaw) : 0;
  const by = (await getMarketingMeta("last_optout_reconcile_by")) || "";
  const note = (await getMarketingMeta("last_optout_reconcile_note")) || "";
  const maxAge = marketingReconcileMaxAgeMs();
  const fresh = at > 0 && Date.now() - at <= maxAge;
  return { at: at || null, by, note, fresh, maxAgeMs: maxAge, sendEnabled: marketingSendEnabled() };
}

export type InteraktOptOutSyncStatus = "pending" | "synced" | "failed" | "skipped";

export async function listSuppressions() {
  const rs = await exec(
    `SELECT phone, reason, source, created_at, interakt_sync_status, interakt_sync_error, interakt_sync_at
     FROM wa_marketing_suppression ORDER BY created_at DESC LIMIT 500`,
  );
  return rs.rows.map((r) => ({
    phone: s(r as object, "phone"),
    reason: s(r as object, "reason"),
    source: s(r as object, "source"),
    createdAt: n(r as object, "created_at"),
    interaktSyncStatus: (s(r as object, "interakt_sync_status") || "pending") as InteraktOptOutSyncStatus,
    interaktSyncError: s(r as object, "interakt_sync_error") || null,
    interaktSyncAt: maybeN(r as object, "interakt_sync_at"),
  }));
}

async function setSuppressionInteraktSync(
  phone: string,
  status: InteraktOptOutSyncStatus,
  error: string | null,
) {
  await exec(
    `UPDATE wa_marketing_suppression
     SET interakt_sync_status = ?, interakt_sync_error = ?, interakt_sync_at = ?
     WHERE phone = ?`,
    [status, error, Date.now(), phone],
  );
}

export async function addSuppression(phoneRaw: string, reason: string, source: string) {
  const phone = normalizeInteraktPhone(phoneRaw).phoneNumber;
  await exec(
    `INSERT INTO wa_marketing_suppression (phone, reason, source, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET reason = excluded.reason, source = excluded.source, created_at = excluded.created_at`,
    [phone, reason.trim().slice(0, 200) || "manual_stop", source.slice(0, 64), Date.now()],
  );
  // Also clear marketing consent locally — never leave opted-in + suppressed.
  await exec(
    `UPDATE customers SET wa_marketing_consent = 0, wa_marketing_consent_at = ?, wa_marketing_consent_source = ?
     WHERE phone = ?`,
    [Date.now(), `suppression:${source}`.slice(0, 64), phone],
  );
  return { phone };
}

/**
 * Owner "Opt Out Customer" workflow:
 * 1) persist suppression + revoke local consent
 * 2) cancel pending/queued promotional outbox rows (cannot recall already-accepted sends)
 * 3) push whatsapp_opted_in=false to Interakt (User Track; not a WhatsApp send)
 * Failed Interakt sync is persisted on the suppression row for owner visibility + retry.
 */
export async function optOutCustomer(input: {
  phone: string;
  reason?: string | undefined;
  actor?: string | undefined;
}) {
  const reason = (input.reason || "Owner opt-out / STOP").trim().slice(0, 200);
  const source = "owner_opt_out";
  const { phone } = await addSuppression(input.phone, reason, source);
  await setSuppressionInteraktSync(phone, "pending", null);

  const nameRs = await exec(`SELECT name FROM customers WHERE phone = ?`, [phone]);
  const name = nameRs.rows[0] ? s(nameRs.rows[0] as object, "name") : "";

  const { cancelPendingMarketingForPhone } = await import("./whatsapp-outbox");
  const cancelled = await cancelPendingMarketingForPhone(phone);

  const interakt = await syncSuppressionOptOutToInterakt(phone, name || undefined);

  // Keep contact-sync queue consistent with revoked consent when sync is active.
  const { interaktConfig } = await import("./interakt");
  if (interaktConfig().contactSyncEnabled) {
    const { enqueueContactSyncSafe } = await import("./interakt-contact-sync");
    enqueueContactSyncSafe(phone);
  }

  return {
    phone,
    reason,
    source,
    actor: (input.actor || "owner").slice(0, 80),
    cancelledPending: cancelled.cancelled,
    note: "Cancelled pending/queued promotional outbox only; already-accepted Interakt messages cannot be recalled.",
    interakt: {
      accepted: interakt.accepted === true,
      skipped: interakt.skipped === true,
      reason: interakt.reason ?? null,
      syncStatus: interakt.syncStatus,
    },
  };
}

async function syncSuppressionOptOutToInterakt(phone: string, name?: string | undefined) {
  const { pushMarketingOptOutToInterakt } = await import("./interakt");
  const interakt = await pushMarketingOptOutToInterakt({
    phone,
    ...(name ? { name } : {}),
  });
  if (interakt.accepted) {
    await setSuppressionInteraktSync(phone, "synced", null);
    return { ...interakt, syncStatus: "synced" as const };
  }
  if (interakt.skipped) {
    await setSuppressionInteraktSync(phone, "skipped", interakt.reason ?? "skipped");
    return { ...interakt, syncStatus: "skipped" as const };
  }
  await setSuppressionInteraktSync(phone, "failed", interakt.reason ?? "Interakt opt-out sync failed");
  return { ...interakt, syncStatus: "failed" as const };
}

/** Safe owner retry for failed/skipped Interakt opt-out sync (local suppression already persisted). */
export async function retryOptOutInteraktSync(phoneRaw: string) {
  const phone = normalizeInteraktPhone(phoneRaw).phoneNumber;
  if (!(await isSuppressed(phone))) {
    throw new Error("Phone is not on the suppression list.");
  }
  const nameRs = await exec(`SELECT name FROM customers WHERE phone = ?`, [phone]);
  const name = nameRs.rows[0] ? s(nameRs.rows[0] as object, "name") : "";
  await setSuppressionInteraktSync(phone, "pending", null);
  const interakt = await syncSuppressionOptOutToInterakt(phone, name || undefined);
  if (interakt.accepted) {
    const { interaktConfig } = await import("./interakt");
    if (interaktConfig().contactSyncEnabled) {
      const { enqueueContactSyncSafe } = await import("./interakt-contact-sync");
      enqueueContactSyncSafe(phone);
    }
  }
  return {
    phone,
    interakt: {
      accepted: interakt.accepted === true,
      skipped: interakt.skipped === true,
      reason: interakt.reason ?? null,
      syncStatus: interakt.syncStatus,
    },
  };
}

/**
 * Remove a local suppression row only.
 * Never restores marketing consent — the customer must opt in again explicitly
 * (account/checkout consent checkbox). Interakt opt-in is not changed here.
 */
export async function removeSuppression(phoneRaw: string) {
  const phone = normalizeInteraktPhone(phoneRaw).phoneNumber;
  await exec(`DELETE FROM wa_marketing_suppression WHERE phone = ?`, [phone]);
  const consentRs = await exec(`SELECT wa_marketing_consent FROM customers WHERE phone = ?`, [phone]);
  const consent =
    consentRs.rows.length > 0 ? n(consentRs.rows[0] as object, "wa_marketing_consent") === 1 : false;
  return {
    phone,
    consentRestored: false as const,
    marketingConsent: consent,
  };
}

export async function isSuppressed(phone: string) {
  const rs = await exec(`SELECT 1 FROM wa_marketing_suppression WHERE phone = ?`, [phone]);
  return rs.rows.length > 0;
}

async function purchaseTotalsByPhone() {
  const rs = await exec(
    `SELECT
        replace(replace(phone, '+', ''), ' ', '') AS p,
        COALESCE(SUM(CAST(json_extract(data, '$.total') AS REAL)), 0) AS spend,
        COUNT(*) AS collected
     FROM orders
     WHERE status = 'Collected'
     GROUP BY p`,
  );
  const map = new Map<string, { spend: number; collected: number }>();
  for (const row of rs.rows) {
    let p = s(row as object, "p");
    if (p.length === 12 && p.startsWith("91")) p = p.slice(2);
    if (p.length > 10) p = p.slice(-10);
    map.set(p, { spend: n(row as object, "spend"), collected: n(row as object, "collected") });
  }
  return map;
}

export async function resolveAudience(input: {
  audience: AudienceFilter;
  selectedPhones?: string[] | undefined;
  highValueMinInr?: number | undefined;
  inactiveDays?: number | undefined;
}): Promise<EligibleRecipient[]> {
  const inactiveDays = Math.max(7, input.inactiveDays ?? 30);
  const highValueMin = Math.max(100, input.highValueMinInr ?? 1000);
  const cutoff = Date.now() - inactiveDays * 864e5;
  const spendMap = await purchaseTotalsByPhone();

  const customers = await exec(
    `SELECT phone, name, points, visits, last_visit, wa_marketing_consent
     FROM customers`,
  );
  const suppressed = await exec(`SELECT phone FROM wa_marketing_suppression`);
  const suppressedSet = new Set(suppressed.rows.map((r) => s(r as object, "phone")));

  let selected: Set<string> | null = null;
  if (input.audience === "selected") {
    selected = new Set(
      (input.selectedPhones ?? [])
        .map((p) => {
          try {
            return normalizeInteraktPhone(p).phoneNumber;
          } catch {
            return "";
          }
        })
        .filter(Boolean),
    );
  }

  const out: EligibleRecipient[] = [];
  for (const row of customers.rows) {
    const phone = s(row as object, "phone");
    if (!phone || suppressedSet.has(phone)) continue;
    if (n(row as object, "wa_marketing_consent") !== 1) continue;
    if (selected && !selected.has(phone)) continue;

    const visits = n(row as object, "visits");
    const lastVisit = maybeN(row as object, "last_visit");
    const purchaseTotal = spendMap.get(phone)?.spend ?? 0;
    const collected = spendMap.get(phone)?.collected ?? 0;

    if (input.audience === "repeat" && collected < 2 && visits < 2) continue;
    if (input.audience === "new" && collected > 1 && visits > 1) continue;
    if (input.audience === "inactive") {
      if (lastVisit && lastVisit >= cutoff) continue;
      if (!lastVisit && visits > 0) continue;
    }
    if (input.audience === "high_value" && purchaseTotal < highValueMin) continue;

    out.push({
      phone,
      name: s(row as object, "name") || "Guest",
      visits,
      points: n(row as object, "points"),
      lastVisit,
      purchaseTotal,
    });
  }
  return out;
}

export function estimateCampaignCost(recipientCount: number) {
  const rate = marketingCostInrPerMessage();
  return {
    recipientCount,
    rateInr: rate,
    // Keep millirupee precision so 0.958 × n does not collapse via whole-rupee rounding.
    estimatedCostInr: Math.round(recipientCount * rate * 1000) / 1000,
    currency: "INR",
    rateSource: "estimated" as const,
  };
}

export function buildCampaignPreview(input: CampaignDraftInput & { sampleName?: string }) {
  const template = APPROVED_MARKETING_TEMPLATES[input.kind];
  const bodyValues = buildMarketingBodyValues({
    kind: input.kind,
    customerName: input.sampleName || "Asha",
    promotionalOffer: input.promotionalOffer,
    campaignName: input.campaignName,
    exclusiveOffer: input.exclusiveOffer,
    offerExpiryDate: input.offerExpiryDate,
  });
  return {
    template: template.name,
    languageCode: template.languageCode,
    header: template.header,
    footer: template.footer,
    bodyValues,
    bodyPreview: previewMarketingBody(input.kind, bodyValues),
    button: template.button,
  };
}

export async function createCampaignDraft(actor: string, input: CampaignDraftInput) {
  const preview = buildCampaignPreview(input);
  const recipients = await resolveAudience(input);
  const cost = estimateCampaignCost(recipients.length);
  const id = `wac_${uid()}`;
  const now = Date.now();
  const payload = {
    kind: input.kind,
    title: input.title.trim().slice(0, 120) || preview.template,
    promotionalOffer: input.promotionalOffer ?? null,
    campaignName: input.campaignName ?? null,
    exclusiveOffer: input.exclusiveOffer ?? null,
    offerExpiryDate: input.offerExpiryDate ?? null,
    audience: input.audience,
    selectedPhones: input.selectedPhones ?? [],
    highValueMinInr: input.highValueMinInr ?? 1000,
    inactiveDays: input.inactiveDays ?? 30,
    templateName: preview.template,
    languageCode: preview.languageCode,
    button: preview.button,
  };
  await exec(
    `INSERT INTO wa_campaigns
      (id, kind, title, status, audience, payload, recipient_count, estimated_cost_inr, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.kind,
      payload.title,
      input.audience,
      JSON.stringify(payload),
      recipients.length,
      cost.estimatedCostInr,
      actor.slice(0, 80),
      now,
      now,
    ],
  );
  return {
    id,
    status: "draft" as const,
    recipientCount: recipients.length,
    cost,
    preview,
    sendEnabled: marketingSendEnabled(),
    reconcile: await optOutReconciliationStatus(),
  };
}

async function assertRecipientStillEligible(phone: string) {
  if (!isMarketingPhoneAllowed(phone)) {
    return { ok: false as const, reason: "not_on_marketing_allowlist" };
  }
  const cust = await exec(
    `SELECT wa_marketing_consent FROM customers WHERE phone = ?`,
    [phone],
  );
  if (!cust.rows.length) return { ok: false as const, reason: "customer_missing" };
  if (n(cust.rows[0] as object, "wa_marketing_consent") !== 1) {
    return { ok: false as const, reason: "consent_revoked" };
  }
  if (await isSuppressed(phone)) return { ok: false as const, reason: "suppressed" };
  return { ok: true as const };
}

/**
 * Enqueue campaign sends. Refuses unless marketing send is enabled and opt-out reconcile is fresh.
 * Never auto-opts anyone in. Rechecks consent + suppression per recipient.
 */
export async function dispatchCampaign(actor: string, campaignId: string, confirmToken: string) {
  if (!marketingSendEnabled()) {
    return {
      ok: false as const,
      reason:
        "Marketing send is disabled until INTERAKT_MARKETING_APPROVED and INTERAKT_MARKETING_SEND_ENABLED are set after opt-out verification.",
    };
  }
  if (!marketingBulkEnabled()) {
    return {
      ok: false as const,
      reason:
        "Bulk campaign dispatch is disabled (INTERAKT_MARKETING_BULK_ENABLED). Use a single allowlisted test send instead.",
    };
  }
  const reconcile = await optOutReconciliationStatus();
  if (!reconcile.fresh) {
    return {
      ok: false as const,
      reason: "Complete opt-out reconciliation before sending a campaign.",
    };
  }
  if (confirmToken !== campaignId) {
    return { ok: false as const, reason: "Confirmation token mismatch." };
  }

  return serialize(async () => {
    const rs = await exec(`SELECT * FROM wa_campaigns WHERE id = ?`, [campaignId]);
    const row = rs.rows[0];
    if (!row) throw new Error("Campaign not found.");
    const status = s(row as object, "status");
    const already =
      status === "dispatching" ||
      status === "dispatched" ||
      status === "completed" ||
      status === "partially_delivered" ||
      status === "failed" ||
      status === "sending" || // legacy
      status === "sent"; // legacy
    if (already) {
      return { ok: false as const, reason: "Campaign already dispatched." };
    }
    const payload = parseJson<CampaignDraftInput & { templateName?: string; languageCode?: string }>(
      s(row as object, "payload"),
      {} as never,
    );
    const recipients = await resolveAudience(payload);
    const now = Date.now();
    await exec(
      `UPDATE wa_campaigns SET status = 'dispatching', updated_at = ?, dispatched_at = ?, dispatched_by = ? WHERE id = ?`,
      [now, now, actor.slice(0, 80), campaignId],
    );

    let enqueued = 0;
    let skipped = 0;
    const cfg = interaktConfig();
    const templateName =
      payload.kind === "campaign"
        ? APPROVED_MARKETING_TEMPLATES.campaign.name
        : APPROVED_MARKETING_TEMPLATES.marketing.name;

    for (const r of recipients) {
      const gate = await assertRecipientStillEligible(r.phone);
      if (!gate.ok) {
        skipped += 1;
        await exec(
          `INSERT OR IGNORE INTO wa_campaign_recipients
            (campaign_id, phone, status, idempotency_key, last_error, created_at, updated_at)
           VALUES (?, ?, 'skipped', ?, ?, ?, ?)`,
          [campaignId, r.phone, `mkt:${campaignId}:${r.phone}`, gate.reason, now, now],
        );
        continue;
      }
      const bodyValues = buildMarketingBodyValues({
        kind: payload.kind,
        customerName: r.name,
        promotionalOffer: payload.promotionalOffer,
        campaignName: payload.campaignName,
        exclusiveOffer: payload.exclusiveOffer,
        offerExpiryDate: payload.offerExpiryDate,
      });
      const key = `mkt:${campaignId}:${r.phone}`;
      await enqueueWhatsApp({
        idempotencyKey: key,
        kind: "marketing",
        phone: r.phone,
        templateName,
        payload: {
          callbackData: key,
          bodyValues,
          // Approved templates: header NONE, static URL button — no headerValues/buttonValues.
          languageCode: "en",
          campaignId,
          templateKind: payload.kind,
        },
      });
      await exec(
        `INSERT OR IGNORE INTO wa_campaign_recipients
          (campaign_id, phone, status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?)`,
        [campaignId, r.phone, key, now, now],
      );
      enqueued += 1;
      // Fire-and-forget process; marketingApproved still gates actual Interakt call.
      void processWhatsAppOutbox(key);
    }

    // Enqueue finished — not "sent". Delivery outcomes come from outbox/webhooks.
    await exec(`UPDATE wa_campaigns SET status = 'dispatched', recipient_count = ?, updated_at = ? WHERE id = ?`, [
      enqueued + skipped,
      Date.now(),
      campaignId,
    ]);
    void cfg;
    return { ok: true as const, enqueued, skipped, marketingApproved: envFlag("INTERAKT_MARKETING_APPROVED", false) };
  });
}

/**
 * Single-number test path — independent of bulk dispatch.
 * Still requires send flags, fresh reconcile, allowlist, explicit consent, and no suppression.
 */
export async function enqueueMarketingTest(input: {
  phone: string;
  kind: MarketingTemplateKind;
  promotionalOffer?: string | undefined;
  campaignName?: string | undefined;
  exclusiveOffer?: string | undefined;
  offerExpiryDate?: string | undefined;
}) {
  if (!marketingSendEnabled()) {
    return {
      ok: false as const,
      reason: "Test send disabled until marketing send flags and opt-out workflow are verified.",
      dryRun: buildCampaignPreview({
        kind: input.kind,
        title: "test",
        promotionalOffer: input.promotionalOffer,
        campaignName: input.campaignName,
        exclusiveOffer: input.exclusiveOffer,
        offerExpiryDate: input.offerExpiryDate,
        audience: "selected",
        sampleName: "Test",
      }),
    };
  }
  const reconcile = await optOutReconciliationStatus();
  if (!reconcile.fresh) {
    return {
      ok: false as const,
      reason: "Complete opt-out reconciliation before sending a marketing test.",
    };
  }
  const phone = normalizeInteraktPhone(input.phone).phoneNumber;
  const gate = await assertRecipientStillEligible(phone);
  if (!gate.ok) {
    if (gate.reason === "not_on_marketing_allowlist") {
      return { ok: false as const, reason: "Phone is not on INTERAKT_MARKETING_ALLOWLIST." };
    }
    if (gate.reason === "suppressed") {
      return { ok: false as const, reason: "Phone is on the suppression list." };
    }
    if (gate.reason === "consent_revoked" || gate.reason === "customer_missing") {
      return { ok: false as const, reason: "Explicit marketing consent is required." };
    }
    return { ok: false as const, reason: gate.reason };
  }
  const bodyValues = buildMarketingBodyValues({
    kind: input.kind,
    customerName: "Test",
    promotionalOffer: input.promotionalOffer,
    campaignName: input.campaignName,
    exclusiveOffer: input.exclusiveOffer,
    offerExpiryDate: input.offerExpiryDate,
  });
  const key = `mkt_test:${uid()}:${phone}`;
  const templateName = APPROVED_MARKETING_TEMPLATES[input.kind].name;
  await enqueueWhatsApp({
    idempotencyKey: key,
    kind: "marketing",
    phone,
    templateName,
    payload: {
      callbackData: key,
      bodyValues,
      languageCode: "en",
      templateKind: input.kind,
      test: true,
    },
  });
  void processWhatsAppOutbox(key);
  return { ok: true as const, idempotencyKey: key };
}

export async function listCampaigns(limit = 40) {
  const rs = await exec(
    `SELECT id, kind, title, status, audience, recipient_count, estimated_cost_inr, created_at, updated_at, dispatched_at, payload
     FROM wa_campaigns ORDER BY created_at DESC LIMIT ?`,
    [Math.min(100, Math.max(1, limit))],
  );
  const campaigns = [];
  for (const row of rs.rows) {
    const id = s(row as object, "id");
    const reconciled = await reconcileCampaignDelivery(id);
    const stats = reconciled.stats;
    const status = reconciled.status;
    const recipients = await loadCampaignRecipientReport(id);
    campaigns.push({
      id,
      kind: s(row as object, "kind"),
      title: s(row as object, "title"),
      status,
      statusLabel: CAMPAIGN_STATUS_LABEL[status] ?? status,
      audience: s(row as object, "audience"),
      recipientCount: stats.total || n(row as object, "recipient_count"),
      estimatedCostInr: n(row as object, "estimated_cost_inr"),
      createdAt: n(row as object, "created_at"),
      updatedAt: Date.now(),
      dispatchedAt: maybeN(row as object, "dispatched_at"),
      stats: {
        total: stats.total,
        queued: stats.queued + stats.pending,
        pending: stats.pending,
        sending: stats.sending,
        accepted: stats.accepted,
        sent: stats.sent,
        delivered: stats.delivered,
        read: stats.read,
        failed: stats.failed,
        skipped: stats.skipped,
        successPct: stats.successPct,
      } as CampaignDeliveryStats,
      recipients,
    });
  }
  return campaigns;
}

/** @deprecated Prefer reconcileCampaignDelivery + stats; kept for tests. */
export async function campaignDeliveryStats(campaignId: string) {
  const { stats } = await reconcileCampaignDelivery(campaignId);
  return {
    queued: stats.queued + stats.pending,
    sent: stats.sent,
    delivered: stats.delivered,
    read: stats.read,
    failed: stats.failed,
    skipped: stats.skipped,
    accepted: stats.accepted,
    successPct: stats.successPct,
    total: stats.total,
  };
}

export async function getMarketingDashboard() {
  const consented = await exec(`SELECT COUNT(*) AS n FROM customers WHERE wa_marketing_consent = 1`);
  const suppressed = await exec(`SELECT COUNT(*) AS n FROM wa_marketing_suppression`);
  const eligible = await resolveAudience({ audience: "all_eligible" });
  const allow = marketingAllowlist();
  return {
    templates: APPROVED_MARKETING_TEMPLATES,
    sendEnabled: marketingSendEnabled(),
    bulkEnabled: marketingBulkEnabled(),
    allowlistCount: allow.length,
    allowAll: envFlag("INTERAKT_MARKETING_ALLOW_ALL", false),
    cost: estimateCampaignCost(eligible.length),
    consentedCount: n(consented.rows[0] ?? {}, "n"),
    suppressedCount: n(suppressed.rows[0] ?? {}, "n"),
    eligibleCount: eligible.length,
    reconcile: await optOutReconciliationStatus(),
    campaigns: await listCampaigns(25),
    suppressions: await listSuppressions(),
  };
}
