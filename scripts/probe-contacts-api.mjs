#!/usr/bin/env node
const key = process.env.INTERAKT_API_KEY;
const base = (process.env.INTERAKT_API_BASE_URL || "https://api.interakt.ai").replace(/\/$/, "");
if (!key) {
  console.error("missing key");
  process.exit(1);
}
const res = await fetch(`${base}/v1/public/apis/users/?offset=0&limit=1`, {
  method: "POST",
  headers: {
    Authorization: `Basic ${key}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ filters: [] }),
});
const text = await res.text();
let body = null;
try {
  body = JSON.parse(text);
} catch {
  body = text.slice(0, 300);
}
const keys = body && typeof body === "object" ? Object.keys(body) : [];
console.log(
  JSON.stringify(
    {
      status: res.status,
      ok: res.ok,
      topKeys: keys,
      hasResults:
        Array.isArray(body?.results) || Array.isArray(body?.data) || Array.isArray(body?.users),
      sampleMessage: typeof body === "object" ? body.message || body.error || null : null,
    },
    null,
    2,
  ),
);
