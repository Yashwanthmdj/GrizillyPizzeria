# Grizzly Pizzeria

Pickup ordering for Grizzly Pizzeria, two outlets in Madhapur, Hyderabad. Customers build a box, kitchens run the live board with real wait times, and the owner watches both outlets.

## Stack

TanStack Start, TanStack Router (file routes in `src/routes`), Vite, React 19, Tailwind 4, SQLite via libSQL (`data/grizzly.db`), scrypt password hashes, encrypted staff/customer sessions.

Package manager: **npm**. Node **>= 20.19** (see `.nvmrc`).

## Run

```sh
nvm use
npm install
npm run dev
```

Dev server: http://localhost:5173

```sh
npm run build
npm run preview
npm test
npm run lint
```

`npm run build` emits a Node server (Nitro `node-server`) for a Hostinger VPS. On Vercel the same build uses the Vercel preset, so there is no `dist` folder to set as the output directory. Leave that project setting empty. Set `GRIZZLY_SESSION_PASSWORD` (32+ characters) in the Vercel environment. The shop database on Vercel lives in the instance’s temporary disk and resets when that instance goes away.

## Staff logins

Staff passwords are scrypt-hashed in SQLite. Set `GRIZZLY_OWNER_PASSWORD` and `GRIZZLY_KITCHEN1_PASSWORD` in the host environment (see `.env.example`). There are **no password fallbacks in source**. Startup only *creates* missing staff rows from env — it never overwrites existing hashes. Rotate with the owner-only `rotateStaffPasswordFromEnv` server function after updating env. The obsolete `kitchen.outlet2` account is deactivated.

Default usernames (override with env): `owner`, `kitchen.outlet1`.

Customer sessions use name + phone. Staff and customer cookies are AES-encrypted httpOnly. Five failed staff attempts lock the account for 15 minutes.

Coupons: `BEAR50` (Rs 50 off, min Rs 399), `SLICE10` (10% off, min Rs 299).

## Kitchen wait times

Each menu item has prep minutes. Clock cooks in on **Crew**. Wait is a queue simulation: one cook handles one unit at a time, so fries can leave while a pizza is still in the oven. Customers show the same QR as items become ready; remaining items stay on the ticket.

## Project structure

- `src/routes` — file routes. Do not edit `src/routeTree.gen.ts` by hand.
- `src/services/api.ts` — the only data access components should use.
- `src/data` — SQLite, auth, order and attendance logic.
- `src/services/pricing.ts` — bill, coupons, loyalty maths.
- `public/brand` — logo and bear mark.

## Interakt WhatsApp

Server-side only. Copy `.env.example` to `.env` and set:

- `INTERAKT_API_KEY` — Secret Key from Interakt → Settings → Developer Setting
- `INTERAKT_ENABLED=true`
- `INTERAKT_DEFAULT_COUNTRY_CODE=+91`
- `INTERAKT_ORDER_CONFIRMATION_TEMPLATE=grizzly_order_confirmation`
- Keep `INTERAKT_ORDER_CONFIRMATION_APPROVED` / `INTERAKT_MARKETING_APPROVED` as `false` until template variables are verified and Meta marks them APPROVED
- Marketing/campaign dashboard: `/admin/whatsapp`. Templates `grizzly_marketing` (name + offer) and `grizzly_campaign` (name + campaign + offer + expiry): header NONE, static Order Now → https://thegrizzlypizzeria.com (no image/headerValues)
- Keep `INTERAKT_MARKETING_SEND_ENABLED=false` until the manual STOP/suppression reconciliation workflow is verified. Sends also require a fresh opt-out reconcile in the owner UI (`/admin/whatsapp` → Opt Out Customer + Mark opt-outs reconciled). Stale reconcile pauses campaign dispatch.
- Owner opt-out revokes local consent, suppresses the number, cancels pending marketing outbox rows, and pushes `whatsapp_opted_in=false` via User Track. Utility order confirmations are not gated by marketing opt-out.
- Optional marketing consent checkbox on checkout/sign-in is unchecked by default; never auto-subscribe existing customers.
- `INTERAKT_WEBHOOK_SECRET` — required; unsigned webhook requests are rejected

OTP template name: `grizzly_login_otp` (Copy Code). OTP login RPCs are paused — customers sign in with name + mobile only.

Order confirmation enqueues to `whatsapp_outbox` once after verified payment (`grantOrderBenefits`) and does not send until `INTERAKT_ORDER_CONFIRMATION_APPROVED=true`. Checkout never waits on WhatsApp. Skipped/failed historical outbox rows are not auto-resent.

### Interakt contact sync (User Track API)

Async contact upserts (`POST /v1/public/track/users/`) sync name, mobile, completed-order stats, loyalty points, and **explicit** marketing consent. Gated by `INTERAKT_CONTACT_SYNC_ENABLED` (default `false`). Never blocks login/checkout/payment/kitchen. Never auto-sets `whatsapp_opted_in` for historical customers.

Dry-run bulk tool (no API calls):

```bash
npm run contact-sync:dry
node scripts/interakt-contact-sync-bulk.mjs --limit 25
```

Controlled execute (requires sync enabled + explicit `--limit`; still sends **no** WhatsApp messages):

```bash
INTERAKT_CONTACT_SYNC_ENABLED=true node scripts/interakt-contact-sync-bulk.mjs --execute --limit 5
```

**Opt-out note:** Interakt native STOP/unsubscribe is best observed via inbound `message_received` webhooks (Advanced+) or by polling the Contacts Retrieval API. Growth delivery webhooks alone do not expose STOP. Until inbound webhooks are enabled, website consent remains the source of truth for `whatsapp_opted_in` we push upstream.

Webhook endpoint (register after you have HTTPS): `POST /api/interakt-webhook` with `INTERAKT_WEBHOOK_SECRET` matching Interakt Developer Settings.

Local checks (no Postman):

```sh
npm test                 # includes mocked Interakt unit tests
npm run test:interakt    # offline only by default — never sends WhatsApp
```

Live smoke send (explicit opt-in only, not for CI):

```sh
INTERAKT_LIVE_SEND=true INTERAKT_TEST_PHONE=10digits npm run test:interakt
```

### Interakt webhook setup

Registered callback (production): `https://thegrizzlypizzeria.com/api/interakt-webhook`

**Local secret (never paste into chat / git):**

```sh
npm run secret:interakt-webhook
```

Paste the same secret already saved in Interakt Developer Settings. The script writes `INTERAKT_WEBHOOK_SECRET` into `.env` without printing it. `.env` is gitignored.

**Production Interakt env (upsert only — never replace `.env`):**

```sh
# on workstation (writes .tmp/interakt.env.fragment, secrets not printed)
npm run export:interakt-env

# scp fragment to VPS, then on VPS in /home/grizzly/grizzly-pizzeria:
bash scripts/set-interakt-env.sh /path/to/interakt.env.fragment
rm -f /path/to/interakt.env.fragment
# restart web ONLY when ready to load env (not automatic)
```

Compose (`docker-compose.yml` on VPS): `web` service uses `env_file: .env`, mounts `./data:/app/data` (preserves `grizzly.db` + `session.key`), publishes `127.0.0.1:3000`. Caddy already no-stores `/api/interakt-webhook`.

Verification (docs-aligned):
- Header: `Interakt-Signature: sha256=<hmac-sha256-hex of raw body>`
- Events handled: `message_api_sent` | `message_api_delivered` | `message_api_read` | `message_api_failed`
- Inbound `message_received` is acknowledged and ignored (no plan upgrade required)
- Unsigned / bad signature → `401`; missing secret → `503`
- Outbound Interakt API: Growth plan **300 req/min**; client retries on HTTP 429

## // INTEGRATION: points

- `src/lib/report-error.ts` — error reporting (Sentry or similar).
- Checkout — connect a payment provider.
- `src/routes/admin.menu.tsx` — image upload is still a data-URL on the item.
