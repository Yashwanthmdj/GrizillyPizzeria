#!/usr/bin/env bash
# Mandatory explicit approval gate for production-mutating scripts.
# Owner must set DEPLOY_APPROVED=YES for this specific run. Never auto-deploy.
if [[ "${DEPLOY_APPROVED:-}" != "YES" ]]; then
  echo "DEPLOY BLOCKED: explicit owner approval required." >&2
  echo "Re-run with DEPLOY_APPROVED=YES only after the owner approves this deploy." >&2
  exit 1
fi
