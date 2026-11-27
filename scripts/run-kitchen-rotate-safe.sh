#!/usr/bin/env bash
# Kitchen-only password rotation via Docker Compose env_file parsing.
# Does not touch owner credentials. Never use `docker run --env-file`.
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
if [[ ! -f scripts/rotate-kitchen-password.mjs ]]; then
  echo "Missing kitchen rotate CLI in project" >&2
  exit 1
fi

# Mount host script in case image layer predates this file; data + env_file from compose.
docker compose run --rm --no-deps \
  -v "$ROOT/scripts/rotate-kitchen-password.mjs:/app/scripts/rotate-kitchen-password.mjs:ro" \
  -v "$ROOT/scripts/compose-dotenv.mjs:/app/scripts/compose-dotenv.mjs:ro" \
  -e GRIZZLY_STAFF_ROTATE_CONFIRM=YES \
  -e GRIZZLY_DATA_DIR=/app/data \
  --entrypoint node \
  web \
  scripts/rotate-kitchen-password.mjs
