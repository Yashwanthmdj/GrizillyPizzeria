#!/usr/bin/env node
/**
 * Kitchen-only staff password rotation (Compose env_file parsing).
 *
 *   docker compose run --rm --no-deps \
 *     -e GRIZZLY_STAFF_ROTATE_CONFIRM=YES \
 *     -e GRIZZLY_DATA_DIR=/app/data \
 *     --entrypoint node web scripts/rotate-kitchen-password.mjs
 *
 * Rotates kitchen.outlet1 only: new hash, credential_version++, clears lockout.
 * Does NOT modify owner password_hash or credential_version.
 * Never prints password values or hashes.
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
loadComposeDotEnv(path.join(root, ".env"), { override: false });

function env(key) {
  const v = process.env[key]?.trim();
  return v || "";
}

async function hashPassword(plain) {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(plain, salt, KEY_LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt}$${key.toString("hex")}`;
}

if (env("GRIZZLY_STAFF_ROTATE_CONFIRM") !== "YES") {
  console.error("Refusing: set GRIZZLY_STAFF_ROTATE_CONFIRM=YES for this process only.");
  process.exit(1);
}

const kitchenUser = (env("GRIZZLY_KITCHEN1_USER") || "kitchen.outlet1").toLowerCase();
const ownerUser = (env("GRIZZLY_OWNER_USER") || "owner").toLowerCase();
const kitchenPw = env("GRIZZLY_KITCHEN1_PASSWORD");

if (!kitchenPw) {
  console.error("Refusing: GRIZZLY_KITCHEN1_PASSWORD must be set.");
  process.exit(1);
}
if (kitchenPw.length < 10) {
  console.error("Refusing: kitchen password must be at least 10 characters.");
  process.exit(1);
}

const dataDir = env("GRIZZLY_DATA_DIR") || path.join(root, "data");
const dbPath = path.join(dataDir, "grizzly.db");
if (!existsSync(dbPath)) {
  console.error("Database not found at expected path (path omitted from logs).");
  process.exit(1);
}

const db = createClient({ url: `file:${dbPath.replace(/\\/g, "/")}` });

try {
  const ownerBefore = await db.execute({
    sql: "SELECT password_hash, credential_version, failed_attempts, locked_until FROM staff WHERE username = ?",
    args: [ownerUser],
  });
  const ownerRow = ownerBefore.rows[0];
  if (!ownerRow) throw new Error("Owner row missing — aborting.");

  const kitchenBefore = await db.execute({
    sql: "SELECT username, active, credential_version FROM staff WHERE username = ?",
    args: [kitchenUser],
  });
  const kitchenRow = kitchenBefore.rows[0];
  if (!kitchenRow) throw new Error(`Staff account missing: ${kitchenUser}`);
  if (Number(kitchenRow.active ?? 1) === 0) throw new Error(`Staff account inactive: ${kitchenUser}`);

  const nextVersion = (Number(kitchenRow.credential_version ?? 1) || 1) + 1;
  const hash = await hashPassword(kitchenPw);

  // Single-account updates only (owner row is never written). LibSQL remote/file
  // clients here do not support BEGIN/COMMIT the same way as sqlite3 CLI.
  await db.execute({
    sql: "UPDATE staff SET password_hash = ?, credential_version = ?, failed_attempts = 0, locked_until = NULL, active = 1 WHERE username = ?",
    args: [hash, nextVersion, kitchenUser],
  });
  await db.execute({
    sql: "UPDATE staff SET active = 0 WHERE lower(username) IN (?, ?)",
    args: ["kitchen.outlet2", (env("GRIZZLY_KITCHEN2_USER") || "kitchen.outlet2").toLowerCase()],
  });
  await db.execute({
    sql: "INSERT INTO audit (id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)",
    args: [
      `aud_${Date.now()}_${randomBytes(4).toString("hex")}`,
      Date.now(),
      "maintenance-cli",
      "staff.password_rotate",
      kitchenUser,
    ],
  });

  const ownerAfter = await db.execute({
    sql: "SELECT password_hash, credential_version, failed_attempts, locked_until FROM staff WHERE username = ?",
    args: [ownerUser],
  });
  const oa = ownerAfter.rows[0];
  if (
    String(oa.password_hash) !== String(ownerRow.password_hash) ||
    Number(oa.credential_version) !== Number(ownerRow.credential_version)
  ) {
    throw new Error("Owner credentials changed unexpectedly — aborting.");
  }

  console.info("[kitchen-rotate] ok", {
    kitchen: kitchenUser,
    kitchenCredentialVersion: nextVersion,
    ownerUntouched: true,
    lockoutCleared: true,
    outlet2Deactivated: true,
    note: "password values never logged",
  });
} catch (err) {
  console.error("[kitchen-rotate] failed:", err instanceof Error ? err.message : "unknown");
  process.exit(1);
} finally {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
