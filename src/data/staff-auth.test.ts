import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDbClientForTests } from "./db";
import {
  provisionStaffAccountsFromEnv,
  setStaffPasswordForTests,
  staffAccountSpecs,
  staffPasswordMatches,
} from "./staff-security";

const LEGACY_DEFAULTS = ["Grizzly#Owner26", "Grizzly#Kitchen1", "Grizzly#Kitchen2"] as const;

describe("staff authentication security (Phase 1)", () => {
  let dataDir: string;
  let prevDataDir: string | undefined;
  let prevOwnerPw: string | undefined;
  let prevKitchenPw: string | undefined;

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), "grizzly-staff-"));
    prevDataDir = process.env["GRIZZLY_DATA_DIR"];
    prevOwnerPw = process.env["GRIZZLY_OWNER_PASSWORD"];
    prevKitchenPw = process.env["GRIZZLY_KITCHEN1_PASSWORD"];
    process.env["GRIZZLY_DATA_DIR"] = dataDir;
    delete process.env["GRIZZLY_OWNER_PASSWORD"];
    delete process.env["GRIZZLY_KITCHEN1_PASSWORD"];
    resetDbClientForTests();
  });

  afterEach(() => {
    resetDbClientForTests();
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* Windows may keep a brief lock on the closed libsql file */
    }
    if (prevDataDir === undefined) delete process.env["GRIZZLY_DATA_DIR"];
    else process.env["GRIZZLY_DATA_DIR"] = prevDataDir;
    if (prevOwnerPw === undefined) delete process.env["GRIZZLY_OWNER_PASSWORD"];
    else process.env["GRIZZLY_OWNER_PASSWORD"] = prevOwnerPw;
    if (prevKitchenPw === undefined) delete process.env["GRIZZLY_KITCHEN1_PASSWORD"];
    else process.env["GRIZZLY_KITCHEN1_PASSWORD"] = prevKitchenPw;
  });

  async function repo() {
    resetDbClientForTests();
    return import("./repo");
  }

  it("does not embed legacy default staff passwords in staff security modules", () => {
    const files = [
      path.join(process.cwd(), "src/data/repo.ts"),
      path.join(process.cwd(), "src/data/staff-security.ts"),
      path.join(process.cwd(), "README.md"),
      path.join(process.cwd(), ".env.example"),
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const legacy of LEGACY_DEFAULTS) {
        expect(text.includes(legacy), `${file} still contains a legacy default`).toBe(false);
      }
    }
    expect(staffAccountSpecs().every((s) => s.passwordEnvKey.startsWith("GRIZZLY_"))).toBe(true);
  });

  it("accepts valid owner and kitchen.outlet1 passwords", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner", name: "Owner" });
    await setStaffPasswordForTests("kitchen.outlet1", "KitchenTest#1a", {
      role: "kitchen",
      outletId: "o1",
      name: "Outlet 1 Kitchen",
    });
    const owner = await r.staffLogin("owner", "OwnerTest#Pass1");
    expect(owner.role).toBe("owner");
    expect(owner.credentialVersion).toBeGreaterThanOrEqual(1);
    const kitchen = await r.staffLogin("kitchen.outlet1", "KitchenTest#1a");
    expect(kitchen.role).toBe("kitchen");
    expect(kitchen.outletId).toBe("o1");
  });

  it("rejects invalid passwords with a generic error", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner" });
    await expect(r.staffLogin("owner", "definitely-wrong!!")).rejects.toThrow(/Wrong username or password/i);
    await expect(r.staffLogin("nobody", "OwnerTest#Pass1")).rejects.toThrow(/Wrong username or password/i);
  });

  it("rejects inactive staff and obsolete outlet2", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("kitchen.outlet2", "KitchenTest#2a", {
      role: "kitchen",
      outletId: "o2",
      active: false,
      name: "Outlet 2 Kitchen",
    });
    await expect(r.staffLogin("kitchen.outlet2", "KitchenTest#2a")).rejects.toThrow(
      /Wrong username or password/i,
    );
    const dead = await r.activeStaff({
      kind: "staff",
      username: "kitchen.outlet2",
      role: "kitchen",
      outletId: "o2",
      credentialVersion: 1,
    });
    expect(dead).toBeNull();
  });

  it("rejects kitchen login when assigned outlet is missing", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("kitchen.ghost", "KitchenTest#9a", {
      role: "kitchen",
      outletId: "o-missing",
      name: "Ghost",
    });
    await expect(r.staffLogin("kitchen.ghost", "KitchenTest#9a")).rejects.toThrow(
      /Wrong username or password/i,
    );
  });

  it("does not overwrite existing password hashes on provision/restart", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner" });
    process.env["GRIZZLY_OWNER_PASSWORD"] = "OwnerTest#Pass2Different";
    await provisionStaffAccountsFromEnv();
    expect(await staffPasswordMatches("owner", "OwnerTest#Pass1")).toBe(true);
    expect(await staffPasswordMatches("owner", "OwnerTest#Pass2Different")).toBe(false);
  });

  it("rotates password from env and invalidates prior credential versions", async () => {
    const r = await repo();
    await r.ensureSeed();
    const v1 = await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner", name: "Owner" });
    const session = {
      kind: "staff" as const,
      username: "owner",
      role: "owner" as const,
      staffName: "Owner",
      credentialVersion: v1,
    };
    expect(await r.activeStaff(session)).not.toBeNull();

    process.env["GRIZZLY_OWNER_PASSWORD"] = "OwnerTest#Rotated99";
    const rotated = await r.rotateStaffPasswordFromEnv(session, "owner");
    expect(rotated.credentialVersion).toBeGreaterThan(v1);
    expect(await staffPasswordMatches("owner", "OwnerTest#Pass1")).toBe(false);
    expect(await staffPasswordMatches("owner", "OwnerTest#Rotated99")).toBe(true);
    expect(await r.activeStaff(session)).toBeNull();
    await expect(r.staffLogin("owner", "OwnerTest#Pass1")).rejects.toThrow(/Wrong username or password/i);
    const next = await r.staffLogin("owner", "OwnerTest#Rotated99");
    expect(next.credentialVersion).toBe(rotated.credentialVersion);
  });

  it("rotates owner and kitchen together without leaving a half-rotated state", async () => {
    const { rotateAuthorizedStaffPasswordsFromEnv } = await import("./staff-security");
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner", name: "Owner" });
    await setStaffPasswordForTests("kitchen.outlet1", "KitchenTest#1a", {
      role: "kitchen",
      outletId: "o1",
      name: "Outlet 1 Kitchen",
    });

    process.env["GRIZZLY_OWNER_PASSWORD"] = "OwnerTest#BothRot1";
    // Missing kitchen password must abort before any write.
    delete process.env["GRIZZLY_KITCHEN1_PASSWORD"];
    process.env["GRIZZLY_STAFF_ROTATE_CONFIRM"] = "YES";
    await expect(rotateAuthorizedStaffPasswordsFromEnv()).rejects.toThrow(/KITCHEN1/);
    expect(await staffPasswordMatches("owner", "OwnerTest#Pass1")).toBe(true);

    process.env["GRIZZLY_KITCHEN1_PASSWORD"] = "KitchenTest#BothRot1";
    const result = await rotateAuthorizedStaffPasswordsFromEnv();
    expect(result.rotated.map((x) => x.username).sort()).toEqual(["kitchen.outlet1", "owner"]);
    expect(await staffPasswordMatches("owner", "OwnerTest#BothRot1")).toBe(true);
    expect(await staffPasswordMatches("kitchen.outlet1", "KitchenTest#BothRot1")).toBe(true);
    delete process.env["GRIZZLY_STAFF_ROTATE_CONFIRM"];
  });

  it("blocks kitchen from owner-only APIs and cross-outlet outlet edits", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("kitchen.outlet1", "KitchenTest#1a", {
      role: "kitchen",
      outletId: "o1",
      name: "Outlet 1 Kitchen",
    });
    const kitchen = await r.staffLogin("kitchen.outlet1", "KitchenTest#1a");
    expect(kitchen.outletId).toBe("o1");
    const auth = {
      kind: "staff" as const,
      username: kitchen.username,
      role: kitchen.role,
      staffName: kitchen.name,
      outletId: kitchen.outletId!,
      credentialVersion: kitchen.credentialVersion,
    };

    await expect(
      r.upsertMenuItem(auth, {
        id: "m_hack",
        name: "Hack",
        description: "x",
        category: "Pizzas",
        veg: true,
        price: 100,
        image: "/x.webp",
        availability: { o1: true },
        priceOverride: {},
        prepMinutes: 10,
      }),
    ).rejects.toThrow(/Owner access only/i);

    await expect(r.getAnalytics(auth, "all", "today")).rejects.toThrow(/Owner access only/i);

    await expect(
      r.updateOutlet(auth, "o1", { address: "Should not change" }),
    ).rejects.toThrow(/Kitchen can only change/i);

    const { exec } = await import("./db");
    const menu = await exec("SELECT id FROM menu_items LIMIT 1");
    const itemId = String(menu.rows[0]!["id"]);
    await expect(r.setMenuAvailability(auth, itemId, "o1", false)).resolves.toBeTruthy();
    await expect(r.updateOutlet(auth, "o1", { pauseOrders: true })).resolves.toMatchObject({
      id: "o1",
      pauseOrders: true,
    });
    await expect(r.updateOutlet(auth, "o9", { pauseOrders: true })).rejects.toThrow(/Wrong outlet/i);
  });

  it("keeps DB-backed lockout after repeated failures", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner" });
    for (let i = 0; i < 5; i++) {
      await expect(r.staffLogin("owner", "bad-password!!")).rejects.toThrow();
    }
    await expect(r.staffLogin("owner", "OwnerTest#Pass1")).rejects.toThrow(/locked/i);
  });

  it("deactivates kitchen.outlet2 during security migration and does not reactivate it", async () => {
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("kitchen.outlet2", "KitchenTest#2a", {
      role: "kitchen",
      outletId: "o2",
      active: true,
      name: "Outlet 2 Kitchen",
    });
    // Re-run seed/migration path.
    await r.ensureSeed();
    process.env["GRIZZLY_KITCHEN2_PASSWORD"] = "KitchenTest#2a";
    await provisionStaffAccountsFromEnv();
    await expect(r.staffLogin("kitchen.outlet2", "KitchenTest#2a")).rejects.toThrow(
      /Wrong username or password/i,
    );
    delete process.env["GRIZZLY_KITCHEN2_PASSWORD"];
  });

  it("rotates passwords that contain # when env is Compose-resolved (unquoted)", async () => {
    const { rotateAuthorizedStaffPasswordsFromEnv } = await import("./staff-security");
    const r = await repo();
    await r.ensureSeed();
    await setStaffPasswordForTests("owner", "OwnerTest#Pass1", { role: "owner", name: "Owner" });
    await setStaffPasswordForTests("kitchen.outlet1", "KitchenTest#1a", {
      role: "kitchen",
      outletId: "o1",
      name: "Outlet 1 Kitchen",
    });

    // Compose env_file yields the inner value (quotes are file syntax only).
    process.env["GRIZZLY_OWNER_PASSWORD"] = "OwnerTest#Compose99";
    process.env["GRIZZLY_KITCHEN1_PASSWORD"] = "KitchenTest#Compose99";
    process.env["GRIZZLY_STAFF_ROTATE_CONFIRM"] = "YES";
    try {
      await rotateAuthorizedStaffPasswordsFromEnv();
    } finally {
      delete process.env["GRIZZLY_STAFF_ROTATE_CONFIRM"];
    }

    expect(await staffPasswordMatches("owner", "OwnerTest#Compose99")).toBe(true);
    expect(await staffPasswordMatches("kitchen.outlet1", "KitchenTest#Compose99")).toBe(true);
    expect(await staffPasswordMatches("owner", "OwnerTest#Pass1")).toBe(false);
  });
});
