#!/usr/bin/env node
/**
 * Securely write INTERAKT_WEBHOOK_SECRET into local .env only.
 * - Never prints the secret
 * - Never commits anything
 * - Reads from stdin (paste then Enter)
 *
 * Usage (PowerShell):
 *   npm run secret:interakt-webhook
 *
 * Then paste the same secret you entered in Interakt Developer Settings, press Enter.
 */
import { createInterface } from "node:readline";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const envPath = resolve(process.cwd(), ".env");
if (!existsSync(envPath)) {
  console.error("fail .env not found — copy .env.example first");
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });

function askHidden(prompt) {
  return new Promise((resolveAsk) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      rl.question(prompt, (answer) => resolveAsk(answer));
      return;
    }
    process.stdout.write(prompt);
    let value = "";
    const onData = (buf) => {
      const str = buf.toString("utf8");
      for (const ch of str) {
        if (ch === "\n" || ch === "\r") {
          stdin.off("data", onData);
          stdin.setRawMode?.(false);
          process.stdout.write("\n");
          resolveAsk(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.off("data", onData);
          stdin.setRawMode?.(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u0008" || ch === "\u007f") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

const secret = (await askHidden("Paste INTERAKT_WEBHOOK_SECRET (hidden), then Enter: ")).trim();
rl.close();

if (!secret || secret.length < 16) {
  console.error("fail secret missing or too short (use 16+ characters)");
  process.exit(1);
}
if (/[\r\n]/.test(secret)) {
  console.error("fail secret must be a single line");
  process.exit(1);
}

const raw = readFileSync(envPath, "utf8");
const line = `INTERAKT_WEBHOOK_SECRET=${secret}`;
let next;
if (/^INTERAKT_WEBHOOK_SECRET=/m.test(raw)) {
  next = raw.replace(/^INTERAKT_WEBHOOK_SECRET=.*$/m, line);
} else {
  next = `${raw.replace(/\s*$/, "")}\n${line}\n`;
}
writeFileSync(envPath, next, { encoding: "utf8", mode: 0o600 });

console.log("ok  INTERAKT_WEBHOOK_SECRET written to .env");
console.log("ok  length", secret.length, "(value not shown)");
console.log("ok  .env is gitignored — do not commit it");
console.log("next set the same value on production host env, then restart the app");
