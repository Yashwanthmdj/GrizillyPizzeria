import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.join(process.cwd(), ".tmp-contact-sync-tests");

describe("interakt contact sync", () => {
  let dataDir: string;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    dataDir = path.join(root, `run-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dataDir, { recursive: true });
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    process.env["INTERAKT_ENABLED"] = "true";
    process.env["INTERAKT_API_KEY"] = "test-key";
    process.env["INTERAKT_CONTACT_SYNC_ENABLED"] = "true";
    process.env["INTERAKT_CONTACT_SYNC_ALLOW_ALL"] = "false";
    process.env["INTERAKT_CONTACT_SYNC_ALLOWLIST"] = "9876543210,9123456780,9000000001";
    process.env["INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE"] = "120";
    process.env["INTERAKT_ORDER_CONFIRMATION_APPROVED"] = "true";
    process.env["INTERAKT_MARKETING_APPROVED"] = "false";
    process.env["GRIZZLY_SESSION_PASSWORD"] = "x".repeat(32);
    const { resetDbClientForTests } = await import("./db");
    resetDbClientForTests();
    const { resetContactSyncThrottleForTests } = await import("./interakt-contact-sync");
    resetContactSyncThrottleForTests();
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

  it("builds traits and never auto-opts historical customers into marketing", async () => {
    const { buildInteraktContactTraits, sanitizeInteraktTraitString } = await import("./interakt");
    expect(sanitizeInteraktTraitString("A\nB\tC   D")).toBe("A B C  D");
    const traits = buildInteraktContactTraits({
      name: "  Srutik  ",
      totalCompletedOrders: 2,
      totalPurchaseValue: 499.5,
      lastOrderAtMs: Date.UTC(2026, 11, 9, 8, 35, 0),
      loyaltyPoints: 12,
      marketingConsent: false,
    });
    expect(traits.marketing_consent).toBe(false);
    expect(traits.whatsapp_opted_in).toBe(false);
    expect(traits.name).toBe("Srutik");
    expect(traits.total_completed_orders).toBe(2);
    expect(traits.loyalty_points).toBe(12);
  });

  it("uses phone as unique track-user key without inventing userId", async () => {
    const { buildTrackUserRequest } = await import("./interakt");
    const body = buildTrackUserRequest({
      phone: "9876543210",
      traits: {
        name: "Asha",
        total_completed_orders: 1,
        total_purchase_value: 100,
        last_order_date: "2026-12-09T00:00:00.000Z",
        loyalty_points: 5,
        marketing_consent: false,
        whatsapp_opted_in: false,
      },
    });
    expect(body.phoneNumber).toBe("9876543210");
    expect(body.countryCode).toBe("+91");
    expect(body).not.toHaveProperty("userId");
    expect(body.traits["whatsapp_opted_in"]).toBe(false);

    const consented = buildTrackUserRequest({
      phone: "9876543210",
      traits: {
        name: "Asha",
        total_completed_orders: 1,
        total_purchase_value: 100,
        last_order_date: "2026-12-09T00:00:00.000Z",
        loyalty_points: 5,
        marketing_consent: true,
        whatsapp_opted_in: true,
      },
    });
    expect(consented.traits).not.toHaveProperty("whatsapp_opted_in");
    expect(consented.traits["marketing_consent"]).toBe(true);
  });

  it("enqueues by normalized phone, updates on change, and syncs asynchronously with throttle", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apis/users/")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history, wa_marketing_consent)
       VALUES (?, ?, ?, NULL, 'x', 7, 7, 1, 1, '[]', 0)`,
      ["9876543210", "Asha", "asha"],
    );
    await exec(
      `INSERT INTO orders (id, number, outlet_id, phone, status, created_at, data)
       VALUES (?, 1, 'o1', ?, 'Collected', ?, ?)`,
      [
        "ord_1",
        "9876543210",
        Date.UTC(2026, 11, 1),
        JSON.stringify({ paid: true, paymentStatus: "PAID", total: 250, customerName: "Asha" }),
      ],
    );
    // Paid but not collected must not count toward completed orders / purchase value.
    await exec(
      `INSERT INTO orders (id, number, outlet_id, phone, status, created_at, data)
       VALUES (?, 2, 'o1', ?, 'Preparing', ?, ?)`,
      [
        "ord_2",
        "9876543210",
        Date.UTC(2026, 11, 2),
        JSON.stringify({ paid: true, paymentStatus: "PAID", total: 999, customerName: "Asha" }),
      ],
    );

    const {
      enqueueContactSyncSafe,
      loadCustomerContactSnapshot,
      processContactSyncQueue,
    } = await import("./interakt-contact-sync");

    const snap = await loadCustomerContactSnapshot("9876543210");
    expect(snap?.traits.total_completed_orders).toBe(1);
    expect(snap?.traits.total_purchase_value).toBe(250); // excludes paid Preparing ₹999
    expect(snap?.traits.loyalty_points).toBe(7);
    expect(snap?.traits.whatsapp_opted_in).toBe(false);

    const started = Date.now();
    enqueueContactSyncSafe("9876543210");
    expect(Date.now() - started).toBeLessThan(50);

    await new Promise((r) => setTimeout(r, 200));
    // Pump may already have processed; force another pass for determinism.
    await processContactSyncQueue(5);

    const calls = fetchMock.mock.calls as unknown as Array<[unknown, RequestInit?]>;
    expect(calls.length).toBeGreaterThan(0);
    const trackCall = calls.find((c) => String(c[0] ?? "").includes("/track/users/"));
    expect(trackCall).toBeTruthy();
    const firstBody = JSON.parse(String(trackCall![1]?.body ?? "{}"));
    expect(firstBody.phoneNumber).toBe("9876543210");
    expect(firstBody.traits.whatsapp_opted_in).toBe(false);
    expect(firstBody.traits.marketing_consent).toBe(false);

    const synced = await exec("SELECT status, payload_hash FROM interakt_contact_sync WHERE phone = ?", [
      "9876543210",
    ]);
    expect(synced.rows.length).toBe(1);
    expect((synced.rows[0] as Record<string, unknown>)["status"]).toBe("synced");

    // Unchanged snapshot must not re-call Interakt.
    fetchMock.mockClear();
    const { enqueueContactSync } = await import("./interakt-contact-sync");
    const again = await enqueueContactSync("9876543210");
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.enqueued).toBe(false);
    await processContactSyncQueue(5);
    expect(fetchMock).not.toHaveBeenCalled();

    // Consent change updates existing contact.
    await exec("UPDATE customers SET wa_marketing_consent = 1 WHERE phone = ?", ["9876543210"]);
    const updated = await enqueueContactSync("9876543210");
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.enqueued).toBe(true);
    await processContactSyncQueue(5);
    const consentCalls = fetchMock.mock.calls as unknown as Array<[unknown, RequestInit?]>;
    const consentTrack = consentCalls.find((c) => String(c[0] ?? "").includes("/track/users/"));
    expect(consentTrack).toBeTruthy();
    const consentBody = JSON.parse(String(consentTrack![1]?.body ?? "{}"));
    // Never push whatsapp_opted_in=true (would overwrite Interakt STOP); omit instead.
    expect(consentBody.traits.whatsapp_opted_in).toBeUndefined();
    expect(consentBody.traits.marketing_consent).toBe(true);
  });

  it("never overwrites an Interakt opt-out with local consent true", async () => {
    const { buildTrackUserTraitsPayload, buildInteraktContactTraits } = await import("./interakt");
    const traits = buildInteraktContactTraits({
      name: "OptOut",
      totalCompletedOrders: 1,
      totalPurchaseValue: 10,
      lastOrderAtMs: null,
      loyaltyPoints: 0,
      marketingConsent: true,
    });
    const payload = buildTrackUserTraitsPayload(traits, { interaktAlreadyOptedOut: true });
    expect(payload["whatsapp_opted_in"]).toBe(false);
    expect(payload["marketing_consent"]).toBe(true);
  });

  it("does not enqueue when contact sync flag is off (no API, no message send)", async () => {
    process.env["INTERAKT_CONTACT_SYNC_ENABLED"] = "false";
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { exec } = await import("./db");
    await exec(
      `INSERT INTO customers (phone, name, username, email, password_hash, points, lifetime_points, visits, streak, history)
       VALUES (?, 'Bo', 'bo', NULL, 'x', 0, 0, 0, 0, '[]')`,
      ["9123456780"],
    );
    const { enqueueContactSync, processContactSyncQueue } = await import("./interakt-contact-sync");
    const result = await enqueueContactSync("9123456780");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("not_on_allowlist");
    await processContactSyncQueue(5);
    expect(fetchMock).not.toHaveBeenCalled();
    const rs = await exec("SELECT COUNT(*) AS n FROM interakt_contact_sync WHERE phone = ?", ["9123456780"]);
    expect(Number((rs.rows[0] as Record<string, unknown>)["n"] ?? 0)).toBe(0);
  });

  it("retries on 429 with eventual success", async () => {
    let trackCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apis/users/")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      trackCalls += 1;
      if (trackCalls === 1) return new Response("rate", { status: 429 });
      return new Response(JSON.stringify({ result: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { trackUser, buildInteraktContactTraits } = await import("./interakt");
    const result = await trackUser({
      phone: "9000000001",
      traits: buildInteraktContactTraits({
        name: "Retry",
        totalCompletedOrders: 0,
        totalPurchaseValue: 0,
        lastOrderAtMs: null,
        loyaltyPoints: 0,
        marketingConsent: false,
      }),
    });
    expect(result.accepted).toBe(true);
    expect(trackCalls).toBeGreaterThanOrEqual(2);
  });
});
