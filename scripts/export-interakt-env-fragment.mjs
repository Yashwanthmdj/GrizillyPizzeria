#!/usr/bin/env node
/**
 * Export ONLY Interakt keys from local .env into a temporary fragment file
 * for secure scp to the VPS. Never prints secret values.
 *
 * Safety locks written into the fragment (regardless of local .env):
 *   INTERAKT_ORDER_CONFIRMATION_APPROVED=false
 *   INTERAKT_MARKETING_APPROVED=false
 *   INTERAKT_LIVE_SEND=false
 *
 * Usage:
 *   node scripts/export-interakt-env-fragment.mjs
 *   # writes .tmp/interakt.env.fragment (mode 600)
 *
 * On VPS (later):
 *   bash scripts/set-interakt-env.sh /path/to/interakt.env.fragment
 * then delete the fragment on both machines.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import { parseComposeEnvValue } from "./compose-dotenv.mjs";

const root = resolve(process.cwd());
const envPath = resolve(root, ".env");
const outDir = resolve(root, ".tmp");
const outPath = resolve(outDir, "interakt.env.fragment");

if (!existsSync(envPath)) {
  console.error("fail .env missing");
  process.exit(1);
}

const wanted = [
  "INTERAKT_API_KEY",
  "INTERAKT_API_BASE_URL",
  "INTERAKT_ENABLED",
  "INTERAKT_DEFAULT_COUNTRY_CODE",
  "INTERAKT_OTP_TEMPLATE",
  "INTERAKT_OTP_LANG",
  "INTERAKT_ORDER_CONFIRMATION_TEMPLATE",
  "INTERAKT_ORDER_CONFIRMATION_LANG",
  "INTERAKT_WEBHOOK_SECRET",
  "INTERAKT_ORDER_CONFIRMATION_ALLOWLIST",
  "INTERAKT_TEST_PHONE",
];

const map = new Map();
for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const i = trimmed.indexOf("=");
  if (i < 0) continue;
  const key = trimmed.slice(0, i).trim();
  if (!wanted.includes(key)) continue;
  map.set(key, parseComposeEnvValue(trimmed.slice(i + 1)));
}

const required = ["INTERAKT_API_KEY", "INTERAKT_WEBHOOK_SECRET"];
for (const key of required) {
  if (!map.get(key)?.trim()) {
    console.error(`fail ${key} missing or empty in local .env`);
    process.exit(1);
  }
}

// Prefer explicit allowlist; otherwise seed from TEST_PHONE for controlled testing later.
if (!map.get("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST")?.trim() && map.get("INTERAKT_TEST_PHONE")?.trim()) {
  map.set("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST", map.get("INTERAKT_TEST_PHONE").replace(/\D/g, ""));
}

function quoteIfNeeded(val) {
  if (/[#\s]/.test(val)) return `"${val}"`;
  return val;
}

const lines = [
  "# Interakt-only fragment. Merge with scripts/set-interakt-env.sh — do not replace production .env.",
  `# generated_at=${new Date().toISOString()}`,
  `INTERAKT_API_KEY=${quoteIfNeeded(map.get("INTERAKT_API_KEY"))}`,
  `INTERAKT_API_BASE_URL=${quoteIfNeeded(map.get("INTERAKT_API_BASE_URL") || "https://api.interakt.ai")}`,
  `INTERAKT_ENABLED=${quoteIfNeeded(map.get("INTERAKT_ENABLED") || "true")}`,
  `INTERAKT_DEFAULT_COUNTRY_CODE=${quoteIfNeeded(map.get("INTERAKT_DEFAULT_COUNTRY_CODE") || "+91")}`,
  `INTERAKT_OTP_TEMPLATE=${quoteIfNeeded(map.get("INTERAKT_OTP_TEMPLATE") || "grizzly_login_otp")}`,
  `INTERAKT_OTP_LANG=${quoteIfNeeded(map.get("INTERAKT_OTP_LANG") || "en")}`,
  `INTERAKT_ORDER_CONFIRMATION_TEMPLATE=${quoteIfNeeded(map.get("INTERAKT_ORDER_CONFIRMATION_TEMPLATE") || "grizzly_order_confirmation")}`,
  `INTERAKT_ORDER_CONFIRMATION_LANG=${quoteIfNeeded(map.get("INTERAKT_ORDER_CONFIRMATION_LANG") || "en")}`,
  // Hard-locked off until the controlled test window.
  "INTERAKT_ORDER_CONFIRMATION_APPROVED=false",
  `INTERAKT_MARKETING_TEMPLATE=${quoteIfNeeded(map.get("INTERAKT_MARKETING_TEMPLATE") || "grizzly_weekend_offer")}`,
  "INTERAKT_MARKETING_APPROVED=false",
  `INTERAKT_WEBHOOK_SECRET=${quoteIfNeeded(map.get("INTERAKT_WEBHOOK_SECRET"))}`,
  `INTERAKT_ORDER_CONFIRMATION_ALLOWLIST=${quoteIfNeeded(map.get("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST") || "")}`,
  "INTERAKT_LIVE_SEND=false",
  "",
];

mkdirSync(outDir, { recursive: true });
writeFileSync(outPath, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
try {
  chmodSync(outPath, 0o600);
} catch {
  /* Windows may ignore mode */
}

console.log("ok  wrote Interakt-only fragment");
console.log("ok  path .tmp/interakt.env.fragment");
console.log("ok  secret lengths", {
  apiKey: map.get("INTERAKT_API_KEY").length,
  webhookSecret: map.get("INTERAKT_WEBHOOK_SECRET").length,
  allowlistSet: Boolean(map.get("INTERAKT_ORDER_CONFIRMATION_ALLOWLIST")?.trim()),
});
console.log("ok  approval flags forced OFF in fragment");
console.log("next scp fragment to VPS, run set-interakt-env.sh, then delete fragment");
