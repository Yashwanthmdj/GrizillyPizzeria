#!/usr/bin/env node
/**
 * Safe env presence reporter for ops logs.
 * Prefer this over dumping values: prints KEY=present|missing only for known keys,
 * and redacts any KEY=value lines that look sensitive.
 *
 * Usage:
 *   node scripts/redact-env-lines.mjs --presence < keys.txt
 *   printf 'FOO=bar\nSECRET=x\n' | node scripts/redact-env-lines.mjs
 */
const SENSITIVE =
  /^(?:.*(?:PASSWORD|SECRET|TOKEN|PRIVATE|WEBHOOK).*|RAZORPAY_KEY_ID|RAZORPAY_KEY_SECRET|INTERAKT_API_KEY|GRIZZLY_SESSION_PASSWORD)$/i;

const presenceMode = process.argv.includes("--presence");

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
});
process.stdin.on("end", () => {
  const lines = buf.split(/\r?\n/);
  for (const line of lines) {
    if (!line) {
      if (!presenceMode) console.log(line);
      continue;
    }
    const m = line.match(/^\s*"?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*"?,?\s*$/);
    if (!m) {
      if (line.includes("=") && /PASSWORD|SECRET|TOKEN|KEY|WEBHOOK|PRIVATE/i.test(line)) {
        console.log("[redacted-unparsed-sensitive-line]");
        continue;
      }
      if (!presenceMode) console.log(line);
      continue;
    }
    const [, key, val] = m;
    if (presenceMode) {
      const present = val != null && String(val).length > 0;
      console.log(`${key}=${present ? "present" : "missing"}`);
      continue;
    }
    if (SENSITIVE.test(key)) {
      // Never echo original value bytes — placeholder only.
      console.log(`${key}=***REDACTED***`);
    } else {
      console.log(line);
    }
  }
});
