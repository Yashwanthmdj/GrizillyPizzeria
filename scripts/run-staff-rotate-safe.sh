#!/usr/bin/env bash
# Safe production staff password rotation using Docker Compose env_file parsing
# (same mechanism as the web service). Never use `docker run --env-file` here.
set -euo pipefail
ROOT="${1:-/home/grizzly/grizzly-pizzeria}"
cd "$ROOT"

if [[ ! -f .env ]]; then
  echo "Missing .env" >&2
  exit 1
fi
if [[ ! -f data/grizzly.db ]]; then
  echo "Missing production database" >&2
  exit 1
fi
if [[ ! -f scripts/rotate-staff-passwords.mjs ]]; then
  echo "Missing rotate CLI in project" >&2
  exit 1
fi

# Compose injects env_file with quote-as-syntax rules; data volume is shared with web.
docker compose run --rm --no-deps \
  -e GRIZZLY_STAFF_ROTATE_CONFIRM=YES \
  -e GRIZZLY_DATA_DIR=/app/data \
  --entrypoint node \
  web \
  scripts/rotate-staff-passwords.mjs
