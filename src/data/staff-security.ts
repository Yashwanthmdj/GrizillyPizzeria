import { randomBytes } from "node:crypto";
import { assertStaffPassword, hashPassword, verifyPassword } from "./passwords";
import { exec, serialize } from "./db";
import type { AuthSession } from "./session";

type StaffRole = "owner" | "kitchen";

export type StaffSecretSpec = {
  username: string;
  name: string;
  role: StaffRole;
  outletId?: string;
  passwordEnvKey: string;
};

/**
 * Read process.env as Compose already resolved it.
 * Do not strip quotes here — that would corrupt a password that legitimately
 * starts/ends with a quote. File-syntax quotes are handled only by Compose
 * env_file / scripts/compose-dotenv.mjs when parsing .env files.
 */
function env(key: string) {
  const v = process.env[key];
  return v?.trim() ? v.trim() : undefined;
}

/** Account templates — passwords come only from env, never from source literals. */
export function staffAccountSpecs(): StaffSecretSpec[] {
  return [
    {
      username: (env("GRIZZLY_OWNER_USER") ?? "owner").toLowerCase(),
      name: "Owner",
      role: "owner",
      passwordEnvKey: "GRIZZLY_OWNER_PASSWORD",
    },
    {
      username: (env("GRIZZLY_KITCHEN1_USER") ?? "kitchen.outlet1").toLowerCase(),
      name: "Outlet 1 Kitchen",
      role: "kitchen",
      outletId: "o1",
      passwordEnvKey: "GRIZZLY_KITCHEN1_PASSWORD",
    },
  ];
}

export function readStaffPasswordFromEnv(envKey: string): string | null {
  const password = env(envKey);
  if (!password) return null;
  if (password.length < 10) {
    console.error(
      `[staff] ${envKey} is too short after parse; quote values that contain #. Account not provisioned/rotated.`,
    );
    return null;
  }
  return password;
}

/**
 * Create missing staff rows from env passwords only.
 * Never overwrites an existing password_hash (restarts are safe).
 * Never reactivates deactivated accounts (e.g. kitchen.outlet2).
 */
export async function provisionStaffAccountsFromEnv() {
  const specs = staffAccountSpecs();
  for (const spec of specs) {
    const existing = await exec("SELECT username, active FROM staff WHERE username = ?", [spec.username]);
    if (existing.rows.length) continue;
    const password = readStaffPasswordFromEnv(spec.passwordEnvKey);
    if (!password) {
      console.warn(
        `[staff] ${spec.username} is missing and ${spec.passwordEnvKey} is unset — not creating a staff account.`,
      );
      continue;
    }
    assertStaffPassword(password);
    const hash = await hashPassword(password);
    await exec(
      `INSERT INTO staff (username, name, role, outlet_id, password_hash, failed_attempts, locked_until, active, credential_version)
       VALUES (?, ?, ?, ?, ?, 0, NULL, 1, 1)`,
      [spec.username, spec.name, spec.role, spec.outletId ?? null, hash],
    );
  }
}

/** Idempotent Phase-1 staff security migration. */
export async function ensureStaffSecurityMigration() {
  const marker = "staff_security_v1";
  const rs = await exec("SELECT value FROM meta WHERE key = ?", [marker]);
  await deactivateObsoleteKitchenOutlet2();
  if (rs.rows[0]) return;
  await exec(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [marker, String(Date.now())],
  );
}

async function deactivateObsoleteKitchenOutlet2() {
  const usernames = ["kitchen.outlet2"];
  const envUser = env("GRIZZLY_KITCHEN2_USER");
  if (envUser) usernames.push(envUser.toLowerCase());
  for (const username of [...new Set(usernames)]) {
    await exec("UPDATE staff SET active = 0 WHERE lower(username) = ?", [username]);
  }
}

async function rotateOneStaffFromEnv(
  username: string,
  passwordEnvKey: string,
  actor: string,
): Promise<{ username: string; credentialVersion: number }> {
  const u = username.trim().toLowerCase();
  const kitchen2 = (env("GRIZZLY_KITCHEN2_USER") ?? "kitchen.outlet2").toLowerCase();
  if (u === kitchen2 || u === "kitchen.outlet2") {
    throw new Error("That staff account is deactivated.");
  }
  const password = readStaffPasswordFromEnv(passwordEnvKey);
  if (!password) throw new Error(`Set ${passwordEnvKey} before rotating.`);
  assertStaffPassword(password);

  const row = await exec(
    "SELECT username, active, credential_version FROM staff WHERE username = ?",
    [u],
  );
  const current = row.rows[0];
  if (!current) throw new Error(`Staff account not found: ${u}`);
  if (Number(current["active"] ?? 1) !== 1) throw new Error("That staff account is deactivated.");
  const nextVersion = (Number(current["credential_version"] ?? 1) || 1) + 1;
  const hash = await hashPassword(password);
  await exec(
    "UPDATE staff SET password_hash = ?, credential_version = ?, failed_attempts = 0, locked_until = NULL, active = 1 WHERE username = ?",
    [hash, nextVersion, u],
  );
  await exec("INSERT INTO audit (id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)", [
    `aud_${Date.now()}_${randomBytes(4).toString("hex")}`,
    Date.now(),
    actor,
    "staff.password_rotate",
    u,
  ]);
  return { username: u, credentialVersion: nextVersion };
}

/**
 * Explicit password rotation from environment (owner-authorized RPC).
 * Prefer rotateAuthorizedStaffPasswordsFromEnv for production cutover.
 */
export async function rotateStaffPasswordFromEnv(
  auth: AuthSession | null,
  username: string,
): Promise<{ username: string; credentialVersion: number }> {
  if (auth?.kind !== "staff" || auth.role !== "owner") {
    throw new Error("Owner access only.");
  }
  const u = username.trim().toLowerCase();
  const spec = staffAccountSpecs().find((s) => s.username === u);
  if (!spec) throw new Error("Unknown staff account.");
  return serialize(() =>
    rotateOneStaffFromEnv(u, spec.passwordEnvKey, auth.staffName ?? auth.username ?? "Owner"),
  );
}

/**
 * Maintenance cutover: rotate owner + kitchen1 in one write lock and deactivate outlet2.
 * Requires GRIZZLY_STAFF_ROTATE_CONFIRM=YES and both password env vars.
 * No browser session — safe if owner cookie would otherwise be invalidated mid-flow.
 */
export async function rotateAuthorizedStaffPasswordsFromEnv(): Promise<{
  rotated: { username: string; credentialVersion: number }[];
  deactivated: string[];
}> {
  if (env("GRIZZLY_STAFF_ROTATE_CONFIRM") !== "YES") {
    throw new Error("Refusing rotation: set GRIZZLY_STAFF_ROTATE_CONFIRM=YES for this process only.");
  }
  const specs = staffAccountSpecs();
  for (const spec of specs) {
    if (!readStaffPasswordFromEnv(spec.passwordEnvKey)) {
      throw new Error(`Missing ${spec.passwordEnvKey}; aborting so no account is left half-rotated.`);
    }
  }

  return serialize(async () => {
    await deactivateObsoleteKitchenOutlet2();
    const rotated: { username: string; credentialVersion: number }[] = [];
    for (const spec of specs) {
      rotated.push(await rotateOneStaffFromEnv(spec.username, spec.passwordEnvKey, "maintenance-cli"));
    }
    return { rotated, deactivated: ["kitchen.outlet2"] };
  });
}

/** Test helper: set a password directly without env (isolated DBs only). */
export async function setStaffPasswordForTests(
  username: string,
  password: string,
  opts?: { active?: boolean; role?: StaffRole; outletId?: string | null; name?: string },
) {
  if (!process.env["GRIZZLY_DATA_DIR"]?.trim()) {
    throw new Error("setStaffPasswordForTests requires GRIZZLY_DATA_DIR");
  }
  assertStaffPassword(password);
  const hash = await hashPassword(password);
  const u = username.toLowerCase();
  const existing = await exec("SELECT username, credential_version FROM staff WHERE username = ?", [u]);
  if (existing.rows[0]) {
    const nextVersion = (Number(existing.rows[0]!["credential_version"] ?? 1) || 1) + 1;
    await exec(
      "UPDATE staff SET password_hash = ?, credential_version = ?, active = ?, failed_attempts = 0, locked_until = NULL WHERE username = ?",
      [hash, nextVersion, (opts?.active ?? true) ? 1 : 0, u],
    );
    return nextVersion;
  }
  await exec(
    `INSERT INTO staff (username, name, role, outlet_id, password_hash, failed_attempts, locked_until, active, credential_version)
     VALUES (?, ?, ?, ?, ?, 0, NULL, ?, 1)`,
    [
      u,
      opts?.name ?? u,
      opts?.role ?? "kitchen",
      opts?.outletId ?? null,
      hash,
      (opts?.active ?? true) ? 1 : 0,
    ],
  );
  return 1;
}

export async function staffPasswordMatches(username: string, password: string) {
  const rs = await exec("SELECT password_hash FROM staff WHERE username = ?", [username.toLowerCase()]);
  const row = rs.rows[0];
  if (!row) return false;
  return verifyPassword(password, String(row["password_hash"] ?? ""));
}

export function kitchenOutletPatchAllowed(patch: Record<string, unknown>) {
  const allowed = new Set([
    "isOpen",
    "forceOpen",
    "pauseOrders",
    "waitMinutes",
    "minutesPerOrder",
    "fallbackWaitMinutes",
  ]);
  return Object.keys(patch).every((k) => allowed.has(k));
}
