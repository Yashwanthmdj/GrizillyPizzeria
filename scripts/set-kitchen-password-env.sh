#!/usr/bin/env bash
# Update ONLY GRIZZLY_KITCHEN1_PASSWORD in .env (hidden input).
# Preserves owner password and all other keys (including Razorpay). Sets mode 600.
# Values that contain # or spaces are double-quoted for Compose env_file parsing.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${1:-$ROOT/.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing .env at expected path." >&2
  exit 1
fi

current_kitchen() {
  local line raw
  line="$(grep -E '^GRIZZLY_KITCHEN1_PASSWORD=' "$ENV_FILE" | tail -n1 || true)"
  raw="${line#GRIZZLY_KITCHEN1_PASSWORD=}"
  if [[ ${#raw} -ge 2 ]]; then
    if [[ "${raw:0:1}" == '"' && "${raw: -1}" == '"' ]]; then
      raw="${raw:1:${#raw}-2}"
    elif [[ "${raw:0:1}" == "'" && "${raw: -1}" == "'" ]]; then
      raw="${raw:1:${#raw}-2}"
    fi
  fi
  printf '%s' "$raw"
}

current_owner() {
  local line raw
  line="$(grep -E '^GRIZZLY_OWNER_PASSWORD=' "$ENV_FILE" | tail -n1 || true)"
  raw="${line#GRIZZLY_OWNER_PASSWORD=}"
  if [[ ${#raw} -ge 2 ]]; then
    if [[ "${raw:0:1}" == '"' && "${raw: -1}" == '"' ]]; then
      raw="${raw:1:${#raw}-2}"
    elif [[ "${raw:0:1}" == "'" && "${raw: -1}" == "'" ]]; then
      raw="${raw:1:${#raw}-2}"
    fi
  fi
  printf '%s' "$raw"
}

upsert_kitchen() {
  local key="GRIZZLY_KITCHEN1_PASSWORD"
  local val="$1"
  local tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$val" '
    BEGIN { done=0 }
    $0 ~ "^"k"=" {
      if (v ~ /[# ]/) printf "%s=\"%s\"\n", k, v;
      else printf "%s=%s\n", k, v;
      done=1; next
    }
    { print }
    END {
      if (!done) {
        if (v ~ /[# ]/) printf "%s=\"%s\"\n", k, v;
        else printf "%s=%s\n", k, v;
      }
    }
  ' "$ENV_FILE" > "$tmp"
  mv "$tmp" "$ENV_FILE"
}

OLD_KITCHEN="$(current_kitchen)"
OWNER_PW="$(current_owner)"

echo "Enter a NEW strong kitchen.outlet1 password (hidden, min 10 chars):"
read -r -s KITCHEN_PW
echo
echo "Confirm kitchen password:"
read -r -s KITCHEN_PW2
echo

if [[ "$KITCHEN_PW" != "$KITCHEN_PW2" ]]; then
  echo "Kitchen passwords did not match." >&2
  exit 1
fi
if [[ ${#KITCHEN_PW} -lt 10 ]]; then
  echo "Kitchen password must be at least 10 characters." >&2
  exit 1
fi
if [[ -n "$OLD_KITCHEN" && "$KITCHEN_PW" == "$OLD_KITCHEN" ]]; then
  echo "New kitchen password must differ from the current/exposed value." >&2
  exit 1
fi
if [[ -n "$OWNER_PW" && "$KITCHEN_PW" == "$OWNER_PW" ]]; then
  echo "Kitchen password must differ from the owner password." >&2
  exit 1
fi

OWNER_BEFORE="$(grep -E '^GRIZZLY_OWNER_PASSWORD=' "$ENV_FILE" | tail -n1 || true)"
RZ_BEFORE="$(grep -E '^RAZORPAY_' "$ENV_FILE" | sha256sum | awk '{print $1}')"

upsert_kitchen "$KITCHEN_PW"
grep -qE '^GRIZZLY_KITCHEN1_USER=' "$ENV_FILE" || echo 'GRIZZLY_KITCHEN1_USER=kitchen.outlet1' >> "$ENV_FILE"
chmod 600 "$ENV_FILE"

OWNER_AFTER="$(grep -E '^GRIZZLY_OWNER_PASSWORD=' "$ENV_FILE" | tail -n1 || true)"
RZ_AFTER="$(grep -E '^RAZORPAY_' "$ENV_FILE" | sha256sum | awk '{print $1}')"
if [[ "$OWNER_BEFORE" != "$OWNER_AFTER" ]]; then
  echo "FATAL: owner password line changed unexpectedly." >&2
  exit 2
fi
if [[ "$RZ_BEFORE" != "$RZ_AFTER" ]]; then
  echo "FATAL: Razorpay env lines changed unexpectedly." >&2
  exit 3
fi

unset KITCHEN_PW KITCHEN_PW2 OLD_KITCHEN OWNER_PW
echo "Updated kitchen password env key only. Owner + Razorpay preserved. .env mode 600. Values not printed."
