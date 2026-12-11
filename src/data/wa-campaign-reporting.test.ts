import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_STATUS_LABEL,
  computeStatsFromRows,
  deriveCampaignRollupStatus,
  extractWebhookFailure,
  maskPhone,
  recipientStatusFromOutbox,
  sanitizeProviderError,
  shouldApplyDeliveryStatus,
} from "./wa-campaign-reporting";

describe("delivery status ranking", () => {
  it("does not regress read/delivered on late failed webhooks", () => {
    expect(shouldApplyDeliveryStatus("delivered", "failed")).toBe(false);
    expect(shouldApplyDeliveryStatus("read", "failed")).toBe(false);
    expect(shouldApplyDeliveryStatus("read", "delivered")).toBe(false);
    expect(shouldApplyDeliveryStatus("sent", "failed")).toBe(true);
    expect(shouldApplyDeliveryStatus("failed", "delivered")).toBe(true);
    expect(shouldApplyDeliveryStatus("delivered", "read")).toBe(true);
  });
});

describe("campaign rollup", () => {
  it("labels draft as Queued and derives partial/completed/failed", () => {
    expect(CAMPAIGN_STATUS_LABEL["draft"]).toBe("Queued");
    expect(CAMPAIGN_STATUS_LABEL["partially_delivered"]).toBe("Partially Delivered");

    const partial = computeStatsFromRows([
      { rstatus: "queued", ostatus: "delivered", hasProviderId: true },
      { rstatus: "queued", ostatus: "read", hasProviderId: true },
      { rstatus: "queued", ostatus: "failed", hasProviderId: true },
    ]);
    expect(partial.accepted).toBe(3);
    expect(partial.delivered).toBe(1);
    expect(partial.read).toBe(1);
    expect(partial.failed).toBe(1);
    expect(partial.successPct).toBe(66.7);
    expect(
      deriveCampaignRollupStatus({ currentStatus: "dispatched", stats: partial }),
    ).toBe("partially_delivered");

    const done = computeStatsFromRows([
      { rstatus: "queued", ostatus: "delivered", hasProviderId: true },
      { rstatus: "queued", ostatus: "read", hasProviderId: true },
    ]);
    expect(deriveCampaignRollupStatus({ currentStatus: "dispatched", stats: done })).toBe("completed");

    const failed = computeStatsFromRows([
      { rstatus: "queued", ostatus: "failed", hasProviderId: true },
      { rstatus: "queued", ostatus: "failed", hasProviderId: true },
    ]);
    expect(deriveCampaignRollupStatus({ currentStatus: "dispatched", stats: failed })).toBe("failed");
  });

  it("maps birthday-bash verified mix to partially_delivered 60%", () => {
    const rows = [
      ...Array.from({ length: 8 }, () => ({
        rstatus: "queued",
        ostatus: "delivered",
        hasProviderId: true,
      })),
      { rstatus: "queued", ostatus: "read", hasProviderId: true },
      ...Array.from({ length: 6 }, () => ({
        rstatus: "queued",
        ostatus: "failed",
        hasProviderId: true,
      })),
    ];
    const stats = computeStatsFromRows(rows);
    expect(stats.total).toBe(15);
    expect(stats.accepted).toBe(15);
    expect(stats.delivered).toBe(8);
    expect(stats.read).toBe(1);
    expect(stats.failed).toBe(6);
    expect(stats.queued).toBe(0);
    expect(stats.successPct).toBe(60);
    expect(deriveCampaignRollupStatus({ currentStatus: "sent", stats })).toBe("partially_delivered");
  });
});

describe("sanitization and masking", () => {
  it("masks phones and strips sensitive fragments", () => {
    expect(maskPhone("8269519060")).toBe("***9060");
    expect(sanitizeProviderError("User 8269519060 failed token=abc123 secret:xyz")).toContain("[phone]");
    expect(sanitizeProviderError("User 8269519060 failed token=abc123 secret:xyz")).toContain("[redacted]");
    expect(sanitizeProviderError("User 8269519060 failed token=abc123 secret:xyz")).not.toContain("8269519060");
  });

  it("extracts webhook failure fields when present", () => {
    expect(
      extractWebhookFailure({
        error_code: "131026",
        error_message: "Message undeliverable",
      }),
    ).toEqual({ code: "131026", detail: "Message undeliverable" });
    expect(extractWebhookFailure({})).toEqual({ code: null, detail: null });
  });

  it("maps pending outbox to queued recipient display", () => {
    expect(recipientStatusFromOutbox("pending", "queued")).toBe("queued");
    expect(recipientStatusFromOutbox("read", "queued")).toBe("read");
  });
});
