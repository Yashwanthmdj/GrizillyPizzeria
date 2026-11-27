#!/usr/bin/env bash
# Update ONLY Razorpay credential keys in .env (hidden input).
# Preserves staff passwords, RAZORPAY_MODE (unless explicitly changed), and all other keys.
# Sets .env mode 600. Never prints secret values.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${1:-$ROOT/.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing .env at expected path." >&2
  exit 1
fi

upsert() {
  local key="$1"
  local val="$2"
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

current() {
  local key="$1" line raw
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n1 || true)"
  raw="${line#${key}=}"
  if [[ ${#raw} -ge 2 ]]; then
    if [[ "${raw:0:1}" == '"' && "${raw: -1}" == '"' ]]; then
      raw="${raw:1:${#raw}-2}"
    elif [[ "${raw:0:1}" == "'" && "${raw: -1}" == "'" ]]; then
      raw="${raw:1:${#raw}-2}"
    fi
  fi
  printf '%s' "$raw"
}

STAFF_BEFORE="$(grep -E '^GRIZZLY_(OWNER|KITCHEN1)_PASSWORD=' "$ENV_FILE" | sha256sum | awk '{print $1}')"
MODE_BEFORE="$(current RAZORPAY_MODE)"
OLD_KEY_ID="$(current RAZORPAY_KEY_ID)"
OLD_KEY_SECRET="$(current RAZORPAY_KEY_SECRET)"
OLD_WH_SECRET="$(current RAZORPAY_WEBHOOK_SECRET)"

echo "Razorpay Live credential update (hidden). Staff passwords will not be touched."
echo "Current KEY_ID prefix: ${OLD_KEY_ID:0:8}… (length ${#OLD_KEY_ID})"
echo "Current MODE: ${MODE_BEFORE:-unset}"

echo "Enter NEW RAZORPAY_KEY_ID (or press Enter to keep current):"
read -r KEY_ID
echo
if [[ -z "$KEY_ID" ]]; then KEY_ID="$OLD_KEY_ID"; fi

echo "Enter NEW RAZORPAY_KEY_SECRET (hidden, required):"
read -r -s KEY_SECRET
echo
echo "Confirm RAZORPAY_KEY_SECRET:"
read -r -s KEY_SECRET2
echo
if [[ "$KEY_SECRET" != "$KEY_SECRET2" ]]; then
  echo "Key secrets did not match." >&2
  exit 1
fi
if [[ ${#KEY_SECRET} -lt 10 ]]; then
  echo "Key secret looks too short." >&2
  exit 1
fi
if [[ "$KEY_SECRET" == "$OLD_KEY_SECRET" ]]; then
  echo "New key secret must differ from the compromised value." >&2
  exit 1
fi

echo "Enter NEW RAZORPAY_WEBHOOK_SECRET (hidden, required):"
read -r -s WH_SECRET
echo
echo "Confirm RAZORPAY_WEBHOOK_SECRET:"
read -r -s WH_SECRET2
echo
if [[ "$WH_SECRET" != "$WH_SECRET2" ]]; then
  echo "Webhook secrets did not match." >&2
  exit 1
fi
if [[ ${#WH_SECRET} -lt 10 ]]; then
  echo "Webhook secret looks too short." >&2
  exit 1
fi
if [[ "$WH_SECRET" == "$OLD_WH_SECRET" ]]; then
  echo "New webhook secret must differ from the compromised value." >&2
  exit 1
fi

if [[ "$KEY_ID" != rzp_live_* && "$KEY_ID" != rzp_test_* ]]; then
  echo "KEY_ID must start with rzp_live_ or rzp_test_." >&2
  exit 1
fi
if [[ "${MODE_BEFORE,,}" == "live" && "$KEY_ID" != rzp_live_* ]]; then
  echo "RAZORPAY_MODE is live; KEY_ID must be rzp_live_…" >&2
  exit 1
fi

upsert RAZORPAY_KEY_ID "$KEY_ID"
upsert RAZORPAY_KEY_SECRET "$KEY_SECRET"
upsert RAZORPAY_WEBHOOK_SECRET "$WH_SECRET"
# Keep mode unless missing
if ! grep -qE '^RAZORPAY_MODE=' "$ENV_FILE"; then
  echo 'RAZORPAY_MODE=live' >> "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"

STAFF_AFTER="$(grep -E '^GRIZZLY_(OWNER|KITCHEN1)_PASSWORD=' "$ENV_FILE" | sha256sum | awk '{print $1}')"
MODE_AFTER="$(current RAZORPAY_MODE)"
if [[ "$STAFF_BEFORE" != "$STAFF_AFTER" ]]; then
  echo "FATAL: staff password lines changed unexpectedly." >&2
  exit 2
fi
if [[ "$MODE_BEFORE" != "$MODE_AFTER" ]]; then
  echo "FATAL: RAZORPAY_MODE changed unexpectedly." >&2
  exit 3
fi

unset KEY_SECRET KEY_SECRET2 WH_SECRET WH_SECRET2 OLD_KEY_SECRET OLD_WH_SECRET
echo "Updated Razorpay credential env keys only. Staff + MODE preserved. .env mode 600. Values not printed."
