/**
 * Boots db.ts against a real production DB copy and asserts additive checkout_key migration.
 * Skips when TMP_PROD_DB is unset.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const src = process.env["TMP_PROD_DB"]?.trim();

describe.runIf(!!src)("schema migrate against production DB copy", () => {
  let dataDir = "";
  /** Counts from the isolated copy before app boot (must survive additive migration). */
  let baseline: Record<string, number> = {};

  beforeAll(async () => {
    if (!src || !existsSync(src)) throw new Error(`TMP_PROD_DB missing: ${src}`);
    dataDir = path.join(process.cwd(), ".tmp-prod-schema", `run-${Date.now()}`);
    mkdirSync(dataDir, { recursive: true });
    copyFileSync(src, path.join(dataDir, "grizzly.db"));
    process.env["GRIZZLY_DATA_DIR"] = dataDir;

    // Read baseline via a short-lived client before migration boot assertions.
    const { createClient } = await import("@libsql/client");
    const probe = createClient({ url: `file:${path.join(dataDir, "grizzly.db")}` });
    const count = async (table: string) => {
      const rs = await probe.execute(`SELECT COUNT(*) AS c FROM ${table}`);
      const row = rs.rows[0] as Record<string, unknown>;
      return Number(row["c"] ?? row["COUNT(*)"] ?? 0);
    };
    baseline = {
      orders: await count("orders"),
      customers: await count("customers"),
      payments: await count("payments"),
      staff: await count("staff"),
      menu_items: await count("menu_items"),
    };
    probe.close();
    expect(baseline["orders"]).toBeGreaterThan(0);
    expect(baseline["customers"]).toBeGreaterThan(0);
  });

  afterAll(async () => {
    try {
      const { resetDbClientForTests } = await import("./db");
      resetDbClientForTests();
    } catch {
      /* ignore */
    }
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* windows lock */
    }
  });

  it("adds orders.checkout_key and boots without SQLITE_ERROR", async () => {
    const { resetDbClientForTests, exec, getClient } = await import("./db");
    resetDbClientForTests();
    await getClient();

    const cols = await exec("PRAGMA table_info(orders)");
    const names = cols.rows.map((r) => String((r as { name?: string }).name ?? r[1] ?? ""));
    // libsql may return object rows
    const colNames = cols.rows.map((r) => {
      const rec = r as Record<string, unknown>;
      return String(rec["name"] ?? rec["Name"] ?? "");
    });
    expect(colNames.includes("checkout_key") || names.includes("checkout_key")).toBe(true);

    // Query paths that previously failed
    await expect(exec("SELECT checkout_key FROM orders LIMIT 1")).resolves.toBeTruthy();
    await expect(
      exec("SELECT data FROM orders WHERE checkout_key IS NULL LIMIT 1"),
    ).resolves.toBeTruthy();

    const counts = await exec("SELECT COUNT(*) AS c FROM orders");
    const orderCount = Number((counts.rows[0] as { c?: number; "COUNT(*)"?: number })["c"] ?? (counts.rows[0] as { "COUNT(*)"?: number })["COUNT(*)"] ?? 0);
    expect(orderCount).toBeGreaterThan(0);

    // Idempotent staff / customer tables still readable
    await expect(exec("SELECT username, credential_version FROM staff LIMIT 1")).resolves.toBeTruthy();
    await expect(exec("SELECT phone, credential_version FROM customers LIMIT 1")).resolves.toBeTruthy();
  });

  it("preserves record counts after migration boot", async () => {
    const { exec } = await import("./db");
    const q = async (table: string) => {
      const rs = await exec(`SELECT COUNT(*) AS c FROM ${table}`);
      const row = rs.rows[0] as Record<string, unknown>;
      return Number(row["c"] ?? row["COUNT(*)"] ?? 0);
    };
    expect(await q("orders")).toBe(baseline["orders"]);
    expect(await q("customers")).toBe(baseline["customers"]);
    expect(await q("payments")).toBe(baseline["payments"]);
    expect(await q("staff")).toBe(baseline["staff"]);
    expect(await q("menu_items")).toBe(baseline["menu_items"]);
  });
});
