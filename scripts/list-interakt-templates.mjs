#!/usr/bin/env node
/** Read-only: list Interakt templates (no sends). */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

function loadEnv() {
  const file = resolve(process.cwd(), ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadEnv();

const key = process.env.INTERAKT_API_KEY?.trim();
const base = (process.env.INTERAKT_API_BASE_URL || "https://api.interakt.ai").replace(/\/$/, "");
if (!key) {
  console.error("missing INTERAKT_API_KEY");
  process.exit(1);
}

const names = ["grizzly_marketing", "grizzly_campaign", "grizzly_order_confirmation"];
const urls = [
  `${base}/v1/public/track/templates/?offset=0&limit=50`,
  `${base}/v1/public/apis/templates/?offset=0&limit=50`,
  `${base}/v1/public/template/?offset=0&limit=50`,
];

for (const url of urls) {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Basic ${key}`, "Content-Type": "application/json" },
    });
    const text = await res.text();
    console.log("GET", url, "status", res.status, text.slice(0, 400));
  } catch (e) {
    console.log("GET fail", url, e.message);
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Basic ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const text = await res.text();
    console.log("POST", url, "status", res.status, text.slice(0, 400));
  } catch (e) {
    console.log("POST fail", url, e.message);
  }
}

for (const name of names) {
  const url = `${base}/v1/public/track/templates/?templateName=${encodeURIComponent(name)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Basic ${key}` },
  });
  console.log("byName", name, res.status, (await res.text()).slice(0, 500));
}
