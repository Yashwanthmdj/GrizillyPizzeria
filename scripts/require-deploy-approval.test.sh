#!/usr/bin/env bash
# Local regression: production mutation entry points must stop without DEPLOY_APPROVED=YES.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail_without_approval() {
  local script="$1"
  local out=""
  local code=0
  set +e
  out="$(DEPLOY_APPROVED= bash "$script" 2>&1)"
  code=$?
  set -e
  if [[ "$code" -eq 0 ]]; then
    echo "fail: $script ran without DEPLOY_APPROVED=YES" >&2
    exit 1
  fi
  if ! grep -qi "DEPLOY BLOCKED" <<<"$out"; then
    echo "fail: $script missing DEPLOY BLOCKED message" >&2
    echo "$out" >&2
    exit 1
  fi
  echo "ok blocked $script"
}

# Named deploy scripts
fail_without_approval scripts/deploy-interakt-prod.sh
fail_without_approval scripts/deploy-wa-marketing-prod.sh
fail_without_approval scripts/deploy-contact-sync-test.sh
fail_without_approval scripts/run-contact-sync-deploy-remote.sh
fail_without_approval scripts/enable-contact-sync-all-and-run.sh
fail_without_approval scripts/activate-order-confirm-all.sh
fail_without_approval scripts/verify-wa-marketing-prod.sh
fail_without_approval scripts/run-five-sync-remote.sh

# verify-order-690 is read-only unless DISABLE_APPROVED=1 (then it recreates web).
set +e
out="$(DEPLOY_APPROVED= DISABLE_APPROVED=1 bash scripts/verify-order-690.sh 2>&1)"
code=$?
set -e
if [[ "$code" -eq 0 ]]; then
  echo "fail: verify-order-690.sh mutation path ran without DEPLOY_APPROVED=YES" >&2
  exit 1
fi
if ! grep -qi "DEPLOY BLOCKED" <<<"$out"; then
  echo "fail: verify-order-690.sh mutation path missing DEPLOY BLOCKED" >&2
  echo "$out" >&2
  exit 1
fi
echo "ok blocked scripts/verify-order-690.sh (DISABLE_APPROVED=1)"

echo "ok deploy approval gate regression (all production mutation entry points)"
