import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPROVED_MARKETING_TEMPLATES,
  buildMarketingBodyValues,
  previewMarketingBody,
} from "./wa-marketing-templates";

const root = path.join(process.cwd(), ".tmp-wa-marketing-tests");

describe("approved marketing templates", () => {
  it("locks owner-screenshot-verified preview wording and CTA configs", () => {
    expect(APPROVED_MARKETING_TEMPLATES.marketing.name).toBe("grizzly_marketing");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.name).toBe("grizzly_campaign");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.languageCode).toBe("en");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.languageCode).toBe("en");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.bodyText).toContain("Hey {{1}}! 🐻🍕");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.bodyText).toContain("🔥 Today's Special: {{2}}");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyText).toContain("Hey {{1}}! ❤️");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyText).toContain("🎉 {{2}}");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyText).toContain("Available until {{4}}.");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyText).not.toContain("Offer ends");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.bodyText).toContain("T&C apply. Reply STOP to opt out.");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyText).toContain("T&C apply. Reply STOP to opt out.");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.header.format).toBe("NONE");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.footer.format).toBe("NONE");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.header.format).toBe("NONE");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.footer.format).toBe("NONE");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.button.text).toBe("Order Now");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.button.text).toBe("Order Now");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.button.dynamicUrl).toBe(false);
    expect(APPROVED_MARKETING_TEMPLATES.marketing.ctaUrl).toBe("https://thegrizzlypizzeria.com");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.ctaUrl).toBe("https://thegrizzlypizzeria.com");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyVariables).toHaveLength(4);
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyVariables[1]?.example).toBe("Weekend Bear Bundle");
    expect(APPROVED_MARKETING_TEMPLATES.campaign.bodyVariables[1]?.example).not.toContain("🎉");
    expect(APPROVED_MARKETING_TEMPLATES.marketing.verification.ownerScreenshotVerified).toBe(true);
    expect(APPROVED_MARKETING_TEMPLATES.campaign.verification.ownerScreenshotVerified).toBe(true);
  });

  it("keeps provisional marketing cost at ₹0.958 estimated without whole-rupee rounding", async () => {
    delete process.env["INTERAKT_MARKETING_COST_INR"];
    const { estimateCampaignCost, marketingCostInrPerMessage, DEFAULT_MARKETING_COST_INR } =
      await import("./wa-marketing");
    const { formatMarketingCostInr } = await import("@/services/pricing");
    expect(DEFAULT_MARKETING_COST_INR).toBe(0.958);
    expect(marketingCostInrPerMessage()).toBe(0.958);
    const one = estimateCampaignCost(1);
    expect(one.rateInr).toBe(0.958);
    expect(one.estimatedCostInr).toBe(0.958);
    expect(one.rateSource).toBe("estimated");
    expect(formatMarketingCostInr(one.estimatedCostInr)).toBe("₹0.958");
    expect(formatMarketingCostInr(14.37)).toBe("₹14.37");
    expect(formatMarketingCostInr(14.370)).toBe("₹14.37");
    expect(formatMarketingCostInr(Math.round(0.958))).not.toBe("₹0.958");
    expect(estimateCampaignCost(2).estimatedCostInr).toBe(1.916);
  });

  it("builds body values in template order", () => {
    expect(
      buildMarketingBodyValues({
        kind: "marketing",
        customerName: "Asha",
        promotionalOffer: "20% off",
      }),
    ).toEqual(["Asha", "20% off"]);
    expect(
      buildMarketingBodyValues({
        kind: "campaign",
        customerName: "Bo",
        campaignName: "Bundle",
        exclusiveOffer: "BOGO",
        offerExpiryDate: "Sun",
      }),
    ).toEqual(["Bo", "Bundle", "BOGO", "Sun"]);
  });

  it("previews owner-verified greeting, Available until, STOP, and friendly empty placeholders", () => {
    const marketing = previewMarketingBody("marketing", ["Asha", "20% off"]);
    expect(marketing).toContain("Hey Asha! 🐻🍕");
    expect(marketing).toContain("Today's Special: 20% off");
    expect(marketing).toContain("T&C apply. Reply STOP to opt out.");
    expect(marketing).not.toMatch(/\{\{\d+\}\}/);

    const empty = previewMarketingBody("marketing", ["", ""]);
    expect(empty).toContain("[Customer name]");
    expect(empty).toContain("[your promotional offer]");
    expect(empty).not.toMatch(/\{\{\d+\}\}/);

    const campaign = previewMarketingBody("campaign", ["Test", "Bundle", "BOGO", "Sunday"]);
    expect(campaign).toContain("Hey Test! ❤️");
    expect(campaign).toContain("🎉 Bundle");
    expect(campaign).toContain("Available until Sunday.");
    expect(campaign).not.toContain("Offer ends");
    expect(campaign).toContain("T&C apply. Reply STOP to opt out.");
  });

  it("rejects placeholder offer copy", () => {
    expect(() =>
      buildMarketingBodyValues({
        kind: "marketing",
        customerName: "Asha",
        promotionalOffer: "Example offer text",
      }),
    ).toThrow(/example|real/i);
  });
});

describe("wa marketing safety", () => {
  let dataDir: string;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "true";
    process.env["INTERAKT_API_KEY"] = "test-key";
    process.env["INTERAKT_MARKETING_APPROVED"] = "false";
    process.env["INTERAKT_MARKETING_SEND_ENABLED"] = "false";
    process.env["INTERAKT_MARKETING_BULK_ENABLED"] = "false";
    process.env["INTERAKT_MARKETING_ALLOW_ALL"] = "false";
    process.env["INTERAKT_MARKETING_ALLOWLIST"] = "";
    process.env["INTERAKT_CONTACT_SYNC_ENABLED"] = "false";
    process.env["GRIZZLY_SESSION_PASSWORD"] = "x".repeat(32);
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* Windows lock */
    }
  });

  it("creates drafts without image URLs and never enables send by default", async () => {
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES
         ('9000000001', 'Yes', 'y', NULL, 'x', 0, 0, 2, 1, '[]', 1),
         ('9000000002', 'No', 'n', NULL, 'x', 0, 0, 2, 1, '[]', 0),
         ('9000000003', 'Stop', 's', NULL, 'x', 0, 0, 2, 1, '[]', 1)`,
    );
    const { addSuppression, resolveAudience, marketingSendEnabled, dispatchCampaign, createCampaignDraft } =
      await import("./wa-marketing");
    await addSuppression("9000000003", "STOP", "test");
    const eligible = await resolveAudience({ audience: "all_eligible" });
    expect(eligible.map((r) => r.phone)).toEqual(["9000000001"]);
    expect(marketingSendEnabled()).toBe(false);

    const draft = await createCampaignDraft("owner", {
      kind: "marketing",
      title: "Test",
      promotionalOffer: "Hello",
      audience: "all_eligible",
    });
    expect(draft.preview.header.format).toBe("NONE");
    const result = await dispatchCampaign("owner", draft.id, draft.id);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/disabled|reconcile/i);
  });

  it("keeps bulk dispatch disabled independently of send flags + allowlist", async () => {
    process.env["INTERAKT_MARKETING_APPROVED"] = "true";
    process.env["INTERAKT_MARKETING_SEND_ENABLED"] = "true";
    process.env["INTERAKT_MARKETING_BULK_ENABLED"] = "false";
    process.env["INTERAKT_MARKETING_ALLOWLIST"] = "9000000011";
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000011', 'Yes', 'y2', NULL, 'x', 0, 0, 1, 1, '[]', 1)`,
    );
    const {
      createCampaignDraft,
      dispatchCampaign,
      enqueueMarketingTest,
      recordOptOutReconciliation,
      marketingBulkEnabled,
      isMarketingPhoneAllowed,
    } = await import("./wa-marketing");
    expect(marketingBulkEnabled()).toBe(false);
    expect(isMarketingPhoneAllowed("9000000011")).toBe(true);
    await recordOptOutReconciliation("owner", "Reviewed Interakt inbox STOP list today");
    const draft = await createCampaignDraft("owner", {
      kind: "marketing",
      title: "Test",
      promotionalOffer: "Offer",
      audience: "all_eligible",
    });
    const bulkBlocked = await dispatchCampaign("owner", draft.id, draft.id);
    expect(bulkBlocked.ok).toBe(false);
    if (!bulkBlocked.ok) expect(bulkBlocked.reason).toMatch(/bulk/i);

    const testOk = await enqueueMarketingTest({
      phone: "9000000011",
      kind: "marketing",
      promotionalOffer: "Offer",
    });
    expect(testOk.ok).toBe(true);
  });

  it("requires fresh opt-out reconciliation even when send flags are on", async () => {
    process.env["INTERAKT_MARKETING_APPROVED"] = "true";
    process.env["INTERAKT_MARKETING_SEND_ENABLED"] = "true";
    process.env["INTERAKT_MARKETING_BULK_ENABLED"] = "true";
    process.env["INTERAKT_MARKETING_ALLOWLIST"] = "9000000011";
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000011', 'Yes', 'y2', NULL, 'x', 0, 0, 1, 1, '[]', 1)`,
    );
    const { createCampaignDraft, dispatchCampaign, recordOptOutReconciliation, optOutReconciliationStatus } =
      await import("./wa-marketing");
    const draft = await createCampaignDraft("owner", {
      kind: "marketing",
      title: "Test",
      promotionalOffer: "Offer",
      audience: "all_eligible",
    });
    const blocked = await dispatchCampaign("owner", draft.id, draft.id);
    expect(blocked.ok).toBe(false);
    expect((await optOutReconciliationStatus()).fresh).toBe(false);

    await recordOptOutReconciliation("owner", "Reviewed Interakt inbox STOP list today");
    expect((await optOutReconciliationStatus()).fresh).toBe(true);
    const allowed = await dispatchCampaign("owner", draft.id, draft.id);
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.enqueued).toBe(1);
  });

  it("blocks test send without consent or allowlist even when armed", async () => {
    process.env["INTERAKT_MARKETING_APPROVED"] = "true";
    process.env["INTERAKT_MARKETING_SEND_ENABLED"] = "true";
    process.env["INTERAKT_MARKETING_ALLOWLIST"] = "9000000044";
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES
         ('9000000044', 'No', 'n44', NULL, 'x', 0, 0, 1, 1, '[]', 0),
         ('9000000055', 'Yes', 'y55', NULL, 'x', 0, 0, 1, 1, '[]', 1)`,
    );
    const { enqueueMarketingTest, recordOptOutReconciliation } = await import("./wa-marketing");
    await recordOptOutReconciliation("owner", "Reviewed Interakt inbox STOP list today");
    const noConsent = await enqueueMarketingTest({
      phone: "9000000044",
      kind: "marketing",
      promotionalOffer: "Offer",
    });
    expect(noConsent.ok).toBe(false);
    if (!noConsent.ok) expect(noConsent.reason).toMatch(/consent/i);
    const notAllowlisted = await enqueueMarketingTest({
      phone: "9000000055",
      kind: "marketing",
      promotionalOffer: "Offer",
    });
    expect(notAllowlisted.ok).toBe(false);
    if (!notAllowlisted.ok) expect(notAllowlisted.reason).toMatch(/allowlist/i);
  });

  it("optOutCustomer revokes consent, suppresses, cancels promos, and pushes Interakt opt-out", async () => {
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000022', 'Asha', 'asha', NULL, 'x', 0, 0, 1, 1, '[]', 1)`,
    );
    const { enqueueWhatsApp } = await import("./whatsapp-outbox");
    await enqueueWhatsApp({
      idempotencyKey: "mkt:test:9000000022",
      kind: "marketing",
      phone: "9000000022",
      templateName: "grizzly_marketing",
      payload: { bodyValues: ["Asha", "Deal"] },
    });
    await enqueueWhatsApp({
      idempotencyKey: "order_confirm:keep",
      kind: "order_confirmation",
      phone: "9000000022",
      templateName: "grizzly_order_confirmation",
      payload: { customerName: "Asha", orderNumber: "1", orderTotal: "100" },
    });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { optOutCustomer, isSuppressed, resolveAudience } = await import("./wa-marketing");
    const result = await optOutCustomer({
      phone: "9000000022",
      reason: "Customer replied STOP",
      actor: "owner",
    });

    expect(result.cancelledPending).toBe(1);
    expect(result.interakt.accepted).toBe(true);
    expect(result.interakt.syncStatus).toBe("synced");
    expect(result.note).toMatch(/cannot be recalled/i);
    expect(await isSuppressed("9000000022")).toBe(true);

    const syncRow = await exec(
      `SELECT interakt_sync_status FROM wa_marketing_suppression WHERE phone = '9000000022'`,
    );
    expect(String((syncRow.rows[0] as unknown as { interakt_sync_status: string }).interakt_sync_status)).toBe(
      "synced",
    );

    const consent = await exec(`SELECT wa_marketing_consent FROM customers WHERE phone = '9000000022'`);
    expect(Number((consent.rows[0] as unknown as { wa_marketing_consent: number }).wa_marketing_consent)).toBe(0);

    const marketing = await exec(
      `SELECT status, last_error FROM whatsapp_outbox WHERE idempotency_key = 'mkt:test:9000000022'`,
    );
    expect(String((marketing.rows[0] as unknown as { status: string }).status)).toBe("skipped");
    expect(String((marketing.rows[0] as unknown as { last_error: string }).last_error)).toBe("customer_opted_out");

    const order = await exec(
      `SELECT status FROM whatsapp_outbox WHERE idempotency_key = 'order_confirm:keep'`,
    );
    expect(String((order.rows[0] as unknown as { status: string }).status)).toBe("pending");

    expect(await resolveAudience({ audience: "all_eligible" })).toEqual([]);

    expect(fetchMock).toHaveBeenCalled();
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(call[0])).toContain("/v1/public/track/users/");
    const body = JSON.parse(String(call[1].body));
    expect(body.traits.whatsapp_opted_in).toBe(false);
    expect(body.traits.marketing_consent).toBe(false);
  });

  it("removing suppression does not restore marketing consent", async () => {
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000066', 'Stop', 'stop66', NULL, 'x', 0, 0, 1, 1, '[]', 0)`,
    );
    const { addSuppression, removeSuppression, isSuppressed } = await import("./wa-marketing");
    // addSuppression also forces consent=0
    await addSuppression("9000000066", "STOP", "test");
    expect(await isSuppressed("9000000066")).toBe(true);
    const removed = await removeSuppression("9000000066");
    expect(removed.consentRestored).toBe(false);
    expect(removed.marketingConsent).toBe(false);
    expect(await isSuppressed("9000000066")).toBe(false);
    const consent = await exec(`SELECT wa_marketing_consent FROM customers WHERE phone = '9000000066'`);
    expect(Number((consent.rows[0] as unknown as { wa_marketing_consent: number }).wa_marketing_consent)).toBe(0);
  });

  it("audience personalization uses customer name and cost stays estimated at ₹0.958", async () => {
    process.env["INTERAKT_MARKETING_ALLOW_ALL"] = "true";
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000077', 'Sruti', 'sruti77', NULL, 'x', 0, 0, 3, 1, '[]', 1)`,
    );
    const { resolveAudience, estimateCampaignCost, buildCampaignPreview } = await import("./wa-marketing");
    const eligible = await resolveAudience({ audience: "all_eligible" });
    expect(eligible).toEqual([
      expect.objectContaining({ phone: "9000000077", name: "Sruti" }),
    ]);
    const cost = estimateCampaignCost(eligible.length);
    expect(cost.rateInr).toBe(0.958);
    expect(cost.rateSource).toBe("estimated");
    expect(cost.estimatedCostInr).toBe(0.958);
    const preview = buildCampaignPreview({
      kind: "campaign",
      title: "t",
      campaignName: "Bundle",
      exclusiveOffer: "BOGO",
      offerExpiryDate: "Sun",
      audience: "all_eligible",
      sampleName: eligible[0]!.name,
    });
    expect(preview.bodyValues[0]).toBe("Sruti");
    expect(preview.button.url).toBe("https://thegrizzlypizzeria.com");
    expect(preview.bodyPreview).toContain("Hey Sruti! ❤️");
    expect(preview.bodyPreview).toContain("Available until Sun.");
    expect(preview.bodyPreview).toContain("T&C apply. Reply STOP to opt out.");
  });

  it("skips marketing outbox when consent revoked before dispatch", async () => {
    process.env["INTERAKT_MARKETING_ALLOWLIST"] = "9000000033";
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES ('9000000033', 'Bo', 'bo', NULL, 'x', 0, 0, 1, 1, '[]', 0)`,
    );
    const { enqueueWhatsApp, processWhatsAppOutbox } = await import("./whatsapp-outbox");
    await enqueueWhatsApp({
      idempotencyKey: "mkt:recheck:9000000033",
      kind: "marketing",
      phone: "9000000033",
      templateName: "grizzly_marketing",
      payload: { bodyValues: ["Bo", "Deal"] },
    });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await processWhatsAppOutbox("mkt:recheck:9000000033");
    const row = await exec(`SELECT status, last_error FROM whatsapp_outbox WHERE idempotency_key = 'mkt:recheck:9000000033'`);
    expect(String((row.rows[0] as unknown as { status: string }).status)).toBe("skipped");
    expect(String((row.rows[0] as unknown as { last_error: string }).last_error)).toBe("consent_revoked");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
