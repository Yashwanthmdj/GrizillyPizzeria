#!/usr/bin/env node
/**
 * Local Interakt smoke checks without Postman.
 * Never prints the API key or OTP.
 *
 * Default (safe): offline HMAC + config checks only. Never sends WhatsApp.
 *
 *   npm run test:interakt
 *
 * Live send is OPT-IN only (explicit dual flags). Do not use in CI or routine checks:
 *
 *   INTERAKT_LIVE_SEND=true INTERAKT_TEST_PHONE=10digits npm run test:interakt
 */
import { createHmac } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvFile() {
  const file = resolve(process.cwd(), ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const i = trimmed.indexOf("=");
    if (i < 0) continue;
    const key = trimmed.slice(0, i).trim();
    let val = trimmed.slice(i + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnvFile();

const countryCode = process.env.INTERAKT_DEFAULT_COUNTRY_CODE || "+91";
const orderTemplate =
  process.env.INTERAKT_ORDER_CONFIRMATION_TEMPLATE || "grizzly_order_confirmation";
const orderLang = process.env.INTERAKT_ORDER_CONFIRMATION_LANG || "en";
const orderApproved = ["1", "true", "yes"].includes(
  (process.env.INTERAKT_ORDER_CONFIRMATION_APPROVED || "").toLowerCase(),
);
const marketingApproved = ["1", "true", "yes"].includes(
  (process.env.INTERAKT_MARKETING_APPROVED || "").toLowerCase(),
);
const liveSend = ["1", "true", "yes"].includes((process.env.INTERAKT_LIVE_SEND || "").toLowerCase());
const testPhone = (process.env.INTERAKT_TEST_PHONE || "").replace(/\D/g, "");
const apiKey = process.env.INTERAKT_API_KEY?.trim() || "";
const enabled = ["1", "true", "yes"].includes((process.env.INTERAKT_ENABLED || "").toLowerCase());

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function webhookSig(secret, body) {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function maskPhone(p) {
  return p.replace(/\d(?=\d{4})/g, "*");
}

async function main() {
  console.log("Interakt smoke — offline checks (no WhatsApp send)");

  const sample = '{"foo":1,"bar":2}';
  const sig = webhookSig("examplekey", sample);
  assert(sig.startsWith("sha256="), "signature prefix");
  assert(sig.length > 20, "signature length");
  console.log("ok  webhook HMAC shape");

  assert(/^\+?\d+$/.test(countryCode.replace(/\s/g, "")), "country code");
  console.log("ok  country code configured as", countryCode);

  assert(orderTemplate === "grizzly_order_confirmation", "order confirmation template name");
  console.log("ok  order confirmation template", orderTemplate, "lang", orderLang);

  console.log(
    "ok  approval gates",
    `order=${orderApproved ? "ON" : "OFF"}`,
    `marketing=${marketingApproved ? "ON" : "OFF"}`,
  );
  console.log("ok  API key", apiKey ? `PRESENT (len ${apiKey.length})` : "MISSING");
  console.log("ok  INTERAKT_ENABLED", enabled);

  if (!liveSend) {
    console.log("skip live send — default is offline-only");
    console.log("hint set INTERAKT_LIVE_SEND=true and INTERAKT_TEST_PHONE only for a deliberate test");
    console.log("Done (offline).");
    return;
  }

  if (!enabled || !apiKey) {
    console.error("fail live send requested but INTERAKT_ENABLED/API key missing");
    process.exitCode = 1;
    return;
  }
  if (!testPhone || testPhone.length !== 10) {
    console.error("fail live send requested but INTERAKT_TEST_PHONE must be a 10-digit mobile");
    process.exitCode = 1;
    return;
  }

  // Deliberate live path only — kept minimal; prefer order-confirmation controlled test via app.
  const { randomInt } = await import("node:crypto");
  const baseUrl = (process.env.INTERAKT_API_BASE_URL || "https://api.interakt.ai").replace(/\/$/, "");
  const otpTemplate = process.env.INTERAKT_OTP_TEMPLATE || "grizzly_login_otp";
  const otpLang = process.env.INTERAKT_OTP_LANG || "en";
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");

  console.log("Interakt smoke — LIVE SEND to", maskPhone(testPhone), "(explicit opt-in)");
  const res = await fetch(`${baseUrl}/v1/public/message/`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      countryCode,
      phoneNumber: testPhone,
      type: "Template",
      callbackData: "smoke-otp-live",
      template: {
        name: otpTemplate,
        languageCode: otpLang,
        bodyValues: [code],
        buttonValues: { "0": [code] },
      },
    }),
  });

  if (!res.ok) {
    console.error("fail API status", res.status, "(body redacted)");
    process.exitCode = 1;
    return;
  }
  console.log("ok  live OTP template accepted for", maskPhone(testPhone));
  console.log("Done (live).");
}

main().catch((err) => {
  console.error("fail", err instanceof Error ? err.message : "unknown");
  process.exitCode = 1;
});
