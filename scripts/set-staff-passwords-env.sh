#!/usr/bin/env bash
# Securely set GRIZZLY_OWNER_PASSWORD and GRIZZLY_KITCHEN1_PASSWORD in .env
# without echoing values. Preserves all other keys. Sets .env to mode 600.
#
# Values that contain # or spaces are written with double quotes so Compose
# env_file parsing does not truncate at #. Quotes are file syntax, not password
# bytes. Always rotate via scripts/run-staff-rotate-safe.sh (docker compose run).
# Never use `docker run --env-file` for staff secrets.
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
  if grep -qE "^${key}=" "$ENV_FILE"; then
    # Replace value only; keep key name. Uses a temp file (no sed -i password in argv of ps).
    local tmp
    tmp="$(mktemp)"
    awk -v k="$key" -v v="$val" '
      BEGIN { done=0 }
      $0 ~ "^"k"=" {
        # Quote if value contains # or spaces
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
  else
    if [[ "$val" == *#* || "$val" == *" "* ]]; then
      printf '%s="%s"\n' "$key" "$val" >> "$ENV_FILE"
    else
      printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
    fi
  fi
}

echo "Enter a NEW strong owner password (hidden):"
read -r -s OWNER_PW
echo
echo "Confirm owner password:"
read -r -s OWNER_PW2
echo
if [[ "$OWNER_PW" != "$OWNER_PW2" ]]; then
  echo "Owner passwords did not match." >&2
  exit 1
fi
if [[ ${#OWNER_PW} -lt 10 ]]; then
  echo "Owner password must be at least 10 characters." >&2
  exit 1
fi

echo "Enter a NEW strong Outlet 1 kitchen password (hidden, must differ):"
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
if [[ "$OWNER_PW" == "$KITCHEN_PW" ]]; then
  echo "Owner and kitchen passwords must be different." >&2
  exit 1
fi

upsert GRIZZLY_OWNER_PASSWORD "$OWNER_PW"
upsert GRIZZLY_KITCHEN1_PASSWORD "$KITCHEN_PW"
# Ensure usernames exist without changing unrelated keys
grep -qE '^GRIZZLY_OWNER_USER=' "$ENV_FILE" || echo 'GRIZZLY_OWNER_USER=owner' >> "$ENV_FILE"
grep -qE '^GRIZZLY_KITCHEN1_USER=' "$ENV_FILE" || echo 'GRIZZLY_KITCHEN1_USER=kitchen.outlet1' >> "$ENV_FILE"

chmod 600 "$ENV_FILE"
unset OWNER_PW OWNER_PW2 KITCHEN_PW KITCHEN_PW2
echo "Updated staff password env keys only. .env mode set to 600. Values not printed."
