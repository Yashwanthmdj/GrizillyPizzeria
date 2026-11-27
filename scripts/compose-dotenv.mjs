/**
 * Compose-compatible .env parsing for ops CLIs.
 *
 * Quotes around values are FILE SYNTAX (Compose env_file rules), not secret
 * bytes. Apply parseComposeEnvValue only when reading a .env file.
 * Do NOT re-strip already-resolved process.env values — a legitimate password
 * may start/end with a quote character.
 *
 * Never load staff/Razorpay secrets via `docker run --env-file` (literal quotes).
 * Use `docker compose run` so the app and CLI share one parser, or call
 * loadComposeDotEnv() on the mounted .env file.
 */
import { existsSync, readFileSync } from "node:fs";

export function parseComposeEnvValue(raw) {
  let val = String(raw).trim();
  if (val.length >= 2) {
    const a = val[0];
    const b = val[val.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) {
      val = val.slice(1, -1);
    }
  }
  return val;
}

/** @returns {{ loaded: number }} */
export function loadComposeDotEnv(filePath, { override = false } = {}) {
  if (!existsSync(filePath)) return { loaded: 0 };
  let loaded = 0;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const i = trimmed.indexOf("=");
    if (i < 0) continue;
    const key = trimmed.slice(0, i).trim();
    if (!key) continue;
    if (!override && process.env[key] !== undefined) continue;
    process.env[key] = parseComposeEnvValue(trimmed.slice(i + 1));
    loaded += 1;
  }
  return { loaded };
}
