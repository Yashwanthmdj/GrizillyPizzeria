#!/usr/bin/env bash
# Upsert ONLY Interakt keys into an existing production .env.
# Never replaces the whole file. Never prints secret values.
# Preserves Razorpay, staff passwords, session settings, and all other keys.
#
# Usage on VPS:
#   bash scripts/set-interakt-env.sh /path/to/interakt.env.fragment
#   # default target is ./ .env in the app root
#
# Optional:
#   ENV_FILE=/home/grizzly/grizzly-pizzeria/.env bash scripts/set-interakt-env.sh ./interakt.env.fragment
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
FRAGMENT="${1:-}"

if [[ -z "$FRAGMENT" || ! -f "$FRAGMENT" ]]; then
  echo "Usage: bash scripts/set-interakt-env.sh /path/to/interakt.env.fragment" >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing target .env at $ENV_FILE — refusing to create a new production env file." >&2
  exit 1
fi

# Snapshot non-Interakt fingerprints so we can prove they were preserved.
fingerprint_others() {
  grep -E '^(GRIZZLY_|RAZORPAY_|HOST|PORT|NODE_ENV)' "$ENV_FILE" | sha256sum | awk '{print $1}'
}
BEFORE="$(fingerprint_others)"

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

parse_val() {
  local raw="$1"
  if [[ ${#raw} -ge 2 ]]; then
    if [[ "${raw:0:1}" == '"' && "${raw: -1}" == '"' ]]; then
      raw="${raw:1:${#raw}-2}"
    elif [[ "${raw:0:1}" == "'" && "${raw: -1}" == "'" ]]; then
      raw="${raw:1:${#raw}-2}"
    fi
  fi
  printf '%s' "$raw"
}

ALLOWED='^(INTERAKT_API_KEY|INTERAKT_API_BASE_URL|INTERAKT_ENABLED|INTERAKT_DEFAULT_COUNTRY_CODE|INTERAKT_OTP_TEMPLATE|INTERAKT_OTP_LANG|INTERAKT_ORDER_CONFIRMATION_TEMPLATE|INTERAKT_ORDER_CONFIRMATION_LANG|INTERAKT_ORDER_CONFIRMATION_APPROVED|INTERAKT_MARKETING_TEMPLATE|INTERAKT_MARKETING_APPROVED|INTERAKT_WEBHOOK_SECRET|INTERAKT_ORDER_CONFIRMATION_ALLOWLIST|INTERAKT_LIVE_SEND|INTERAKT_TEST_PHONE|INTERAKT_CONTACT_SYNC_ENABLED|INTERAKT_CONTACT_SYNC_ALLOW_ALL|INTERAKT_CONTACT_SYNC_ALLOWLIST|INTERAKT_CONTACT_SYNC_MAX_PER_MINUTE)$'

updated=0
while IFS= read -r line || [[ -n "$line" ]]; do
  trimmed="$(echo "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  [[ -z "$trimmed" || "$trimmed" == \#* ]] && continue
  key="${trimmed%%=*}"
  raw="${trimmed#*=}"
  [[ "$key" =~ $ALLOWED ]] || continue
  val="$(parse_val "$raw")"
  # Hard safety: never enable sends from a fragment merge alone.
  if [[ "$key" == "INTERAKT_ORDER_CONFIRMATION_APPROVED" || "$key" == "INTERAKT_MARKETING_APPROVED" || "$key" == "INTERAKT_LIVE_SEND" || "$key" == "INTERAKT_CONTACT_SYNC_ENABLED" || "$key" == "INTERAKT_CONTACT_SYNC_ALLOW_ALL" ]]; then
    val="false"
  fi
  upsert "$key" "$val"
  updated=$((updated + 1))
  echo "ok  upserted $key (value not shown)"
done < "$FRAGMENT"

chmod 600 "$ENV_FILE" || true
AFTER="$(fingerprint_others)"
if [[ "$BEFORE" != "$AFTER" ]]; then
  echo "fail non-Interakt env keys changed unexpectedly" >&2
  exit 1
fi

echo "ok  updated $updated Interakt keys in $ENV_FILE"
echo "ok  non-Interakt keys fingerprint unchanged"
echo "ok  send flags forced false (confirmation/marketing/live)"
echo "next restart web container ONLY when you intend to load the new env (not done by this script)"
