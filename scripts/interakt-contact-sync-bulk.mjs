#!/usr/bin/env node
/**
 * Controlled bulk Interakt contact synchronization tool.
 *
 * Default = dry-run (no Interakt HTTP calls, no WhatsApp messages).
 *
 *   node scripts/interakt-contact-sync-bulk.mjs
 *   node scripts/interakt-contact-sync-bulk.mjs --limit 25
 *
 * Execute (requires INTERAKT_CONTACT_SYNC_ENABLED=true in env/.env):
 *
 *   node scripts/interakt-contact-sync-bulk.mjs --execute --limit 5
 *
 * Implementation runs through Vitest so TypeScript path aliases resolve.
 * Do not use --execute against production until a controlled activation plan is approved.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage:
  node scripts/interakt-contact-sync-bulk.mjs              # dry-run
  node scripts/interakt-contact-sync-bulk.mjs --limit 25
  node scripts/interakt-contact-sync-bulk.mjs --execute --limit 5
`);
  process.exit(0);
}

const execute = args.includes("--execute");
const limitIdx = args.indexOf("--limit");
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : undefined;

if (execute && (!limit || limit <= 0)) {
  console.error("fail --execute requires an explicit positive --limit for controlled runs");
  process.exit(1);
}

process.env.GRIZZLY_CONTACT_SYNC_BULK = JSON.stringify({
  execute,
  ...(Number.isFinite(limit) ? { limit } : {}),
});

const vitestCli = path.join(root, "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(
  process.execPath,
  [vitestCli, "run", "src/data/interakt-contact-sync.bulk-cli.test.ts", "--reporter=dot"],
  {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  },
);

process.exit(result.status ?? 1);
