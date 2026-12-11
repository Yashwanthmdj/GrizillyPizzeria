import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.join(process.cwd(), ".tmp-wa-confirm-tests");

describe("order confirmation outbox", () => {
  let dataDir: string;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "true";
    process.env["INTERAKT_API_KEY"] = "test-key";
    process.env["INTERAKT_ORDER_CONFIRMATION_TEMPLATE"] = "grizzly_order_confirmation";
    process.env["INTERAKT_ORDER_CONFIRMATION_LANG"] = "en";
    process.env["INTERAKT_ORDER_CONFIRMATION_APPROVED"] = "false";
    process.env["INTERAKT_MARKETING_APPROVED"] = "false";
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
      /* Windows may briefly lock SQLite */
    }
  });

  it("returns immediately, skips send when unapproved, and keeps one key per order", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { enqueueOrderConfirmationSafe, orderConfirmationKey, processWhatsAppOutbox } =
      await import("./whatsapp-outbox");
    const { exec } = await import("./db");

    const orderId = "ord_confirm_async_1";
    const key = orderConfirmationKey(orderId);
    expect(key).toBe("order_confirm:ord_confirm_async_1");

    const started = Date.now();
    enqueueOrderConfirmationSafe({
      orderId,
      phone: "9876543210",
      customerName: "Asha",
      orderNumber: 501,
      orderTotal: 399,
    });
    expect(Date.now() - started).toBeLessThan(50);

    await new Promise((r) => setTimeout(r, 120));
    expect(fetchMock).not.toHaveBeenCalled();

    const rs = await exec("SELECT status, last_error, template_name FROM whatsapp_outbox WHERE idempotency_key = ?", [
      key,
    ]);
    expect(rs.rows.length).toBe(1);
    const row = rs.rows[0] as Record<string, unknown>;
    expect(row["status"]).toBe("skipped");
    expect(String(row["last_error"] ?? "")).toMatch(/not approved/i);
    expect(row["template_name"]).toBe("grizzly_order_confirmation");

    // Re-process must not resurrect skipped historical rows or call Interakt.
    await processWhatsAppOutbox(key);
    expect(fetchMock).not.toHaveBeenCalled();
    const again = await exec("SELECT status FROM whatsapp_outbox WHERE idempotency_key = ?", [key]);
    expect((again.rows[0] as Record<string, unknown>)["status"]).toBe("skipped");
  });
});
