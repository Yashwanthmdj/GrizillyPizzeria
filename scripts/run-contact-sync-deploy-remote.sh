#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=require-deploy-approval.sh
source "$SCRIPT_DIR/require-deploy-approval.sh"
cd /home/grizzly/grizzly-pizzeria
for f in scripts/deploy-contact-sync-test.sh scripts/interakt-contact-sync-five.mjs; do
  sed -i 's/\r$//' "$f"
done
chmod +x scripts/deploy-contact-sync-test.sh
export CONTACT_SYNC_TEST_ALLOWLIST="8269519060,8179972790,8106332202,7879314430,7840879328"
# Nested deploy script still requires the same explicit approval.
DEPLOY_APPROVED=YES bash scripts/deploy-contact-sync-test.sh
