#!/usr/bin/env node
/**
 * Prepare an isolated staging data directory for concurrency load tests.
 * Never touches production paths. Copies a local SQLite DB if present.
 *
 * Usage:
 *   node scripts/staging-prepare.mjs
 *   node scripts/staging-prepare.mjs --from ./data/grizzly.db --out ./staging/data
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const fromDb = path.resolve(flag("--from", path.join(root, "data", "grizzly.db")));
const outDir = path.resolve(flag("--out", path.join(root, "staging", "data")));
mkdirSync(outDir, { recursive: true });
mkdirSync(path.join(root, "staging", "reports"), { recursive: true });

const destDb = path.join(outDir, "grizzly.db");
if (existsSync(fromDb)) {
  copyFileSync(fromDb, destDb);
} else {
  writeFileSync(path.join(outDir, "EMPTY"), "No source DB — app will seed on first boot.\n");
}

const envExample = `# Isolated staging — do not point at production credentials or live Razorpay keys.
GRIZZLY_DATA_DIR=${outDir.replace(/\\/g, "/")}
NODE_ENV=production
PORT=3100
# Use test/staff passwords from your local .env.example — never production secrets.
`;
writeFileSync(path.join(root, "staging", ".env.staging.example"), envExample);

const plan = {
  purpose: "Isolated staging for 50/100/200/300 concurrent customer load tests",
  dataDir: outDir,
  dbCopied: existsSync(destDb),
  nextSteps: [
    "Copy staging/.env.staging.example → staging/.env and fill staff/test secrets",
    "Build: npm run build",
    "Run: GRIZZLY_DATA_DIR=<staging/data> PORT=3100 node .output/server/index.mjs",
    "Optional proxy: caddy run --config ops/Caddyfile.staging.example",
    "Load harness: node scripts/loadtest-harness.mjs --base http://127.0.0.1:3100 --users 50",
    "Escalate users 50 → 100 → 200 → 300 only after prior tier is stable",
  ],
  safety: [
    "Do not use production DB path",
    "Do not enable live Razorpay keys",
    "Do not point Caddy at the live site address",
  ],
};

writeFileSync(path.join(root, "staging", "README.md"), `# Staging load-test environment

Prepared for concurrency tiers **50 / 100 / 200 / 300** active customers.

## Safety
- Isolated \`GRIZZLY_DATA_DIR\` under \`staging/data\`
- Do not modify the live VPS DB or Caddy config from this folder
- Do not run real payments

## Quick start
\`\`\`bash
node scripts/staging-prepare.mjs
cp staging/.env.staging.example staging/.env
# edit staging/.env
npm run build
# PowerShell:
$env:GRIZZLY_DATA_DIR="$(Resolve-Path ./staging/data)"
$env:PORT="3100"
node .output/server/index.mjs
\`\`\`

## Load tiers
Use \`scripts/loadtest-harness.mjs\` against the staging URL only.

${JSON.stringify(plan, null, 2)}
`);

console.log(JSON.stringify(plan, null, 2));
