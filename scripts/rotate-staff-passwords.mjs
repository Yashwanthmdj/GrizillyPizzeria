#!/usr/bin/env node
/**
 * Production staff password cutover (Phase 1).
 *
 * Preferred usage (Compose env_file parsing — same as the web service):
 *   docker compose run --rm --no-deps \
 *     -e GRIZZLY_STAFF_ROTATE_CONFIRM=YES \
 *     --entrypoint node web scripts/rotate-staff-passwords.mjs
 *
 * Or via: bash scripts/run-staff-rotate-safe.sh
 *
 * Never use `docker run --env-file` for this script when .env values are quoted;
 * Docker keeps quotes as literal characters and will hash the wrong password.
 *
 * Requires GRIZZLY_OWNER_PASSWORD and GRIZZLY_KITCHEN1_PASSWORD in the environment
 * (Compose-injected) or in a mounted .env loaded with Compose-compatible parsing.
 * Never prints password values.
 */
import { createClient } from "@libsql/client";
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadComposeDotEnv } from "./compose-dotenv.mjs";

const scrypt = promisify(scryptCb);
const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Fill only missing keys from mounted .env using Compose quote rules (file syntax).
loadComposeDotEnv(path.join(root, ".env"), { override: false });

function env(key) {
  // Values already resolved by Compose or loadComposeDotEnv — do not re-strip quotes.
  const v = process.env[key]?.trim();
  return v || "";
}

async function hashPassword(plain) {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(plain, salt, KEY_LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt}$${key.toString("hex")}`;
}

function assertStaffPassword(plain) {
  if (plain.length < 10) throw new Error("Staff password is too short.");
}

if (env("GRIZZLY_STAFF_ROTATE_CONFIRM") !== "YES") {
  console.error("Refusing: set GRIZZLY_STAFF_ROTATE_CONFIRM=YES for this process only.");
  process.exit(1);
}

const ownerUser = (env("GRIZZLY_OWNER_USER") || "owner").toLowerCase();
const kitchenUser = (env("GRIZZLY_KITCHEN1_USER") || "kitchen.outlet1").toLowerCase();
const ownerPw = env("GRIZZLY_OWNER_PASSWORD");
const kitchenPw = env("GRIZZLY_KITCHEN1_PASSWORD");

if (!ownerPw || !kitchenPw) {
  console.error("Refusing: both GRIZZLY_OWNER_PASSWORD and GRIZZLY_KITCHEN1_PASSWORD must be set.");
  process.exit(1);
}
assertStaffPassword(ownerPw);
assertStaffPassword(kitchenPw);

const dataDir = env("GRIZZLY_DATA_DIR") || path.join(root, "data");
const dbPath = path.join(dataDir, "grizzly.db");
if (!existsSync(dbPath)) {
  console.error("Database not found at expected path (path omitted from logs).");
  process.exit(1);
}

const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });

async function ensureColumns() {
  for (const sql of [
    "ALTER TABLE staff ADD COLUMN active INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE staff ADD COLUMN credential_version INTEGER NOT NULL DEFAULT 1",
  ]) {
    try {
      await db.execute(sql);
    } catch {
      /* already present */
    }
  }
}

async function rotate(username, password) {
  const rs = await db.execute({
    sql: "SELECT username, active, credential_version FROM staff WHERE username = ?",
    args: [username],
  });
  const row = rs.rows[0];
  if (!row) throw new Error(`Staff account missing: ${username}`);
  if (Number(row.active ?? 1) === 0) throw new Error(`Staff account inactive: ${username}`);
  const nextVersion = (Number(row.credential_version ?? 1) || 1) + 1;
  const hash = await hashPassword(password);
  await db.execute({
    sql: "UPDATE staff SET password_hash = ?, credential_version = ?, failed_attempts = 0, locked_until = NULL, active = 1 WHERE username = ?",
    args: [hash, nextVersion, username],
  });
  await db.execute({
    sql: "INSERT INTO audit (id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)",
    args: [
      `aud_${Date.now()}_${randomBytes(4).toString("hex")}`,
      Date.now(),
      "maintenance-cli",
      "staff.password_rotate",
      username,
    ],
  });
  return nextVersion;
}

try {
  await ensureColumns();
  // Both passwords validated above before any write — no half-rotation of credentials.
  await db.execute({
    sql: "UPDATE staff SET active = 0 WHERE lower(username) IN (?, ?)",
    args: ["kitchen.outlet2", (env("GRIZZLY_KITCHEN2_USER") || "kitchen.outlet2").toLowerCase()],
  });
  const ownerVersion = await rotate(ownerUser, ownerPw);
  const kitchenVersion = await rotate(kitchenUser, kitchenPw);
  console.info("[staff-rotate] ok", {
    owner: ownerUser,
    ownerCredentialVersion: ownerVersion,
    kitchen: kitchenUser,
    kitchenCredentialVersion: kitchenVersion,
    deactivated: "kitchen.outlet2",
    note: "password values never logged",
  });
} catch (err) {
  console.error("[staff-rotate] failed:", err instanceof Error ? err.message : "unknown");
  process.exit(1);
} finally {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
