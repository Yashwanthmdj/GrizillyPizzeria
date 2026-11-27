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
- Keep `INTERAKT_ORDER_CONFIRMATION_APPROVED` / `INTERAKT_MARKETING_APPROVED` as `false` until Meta marks those templates APPROVED

OTP template in use: `grizzly_login_otp` (Copy Code). Register, password reset, and “Sign in with WhatsApp code” send a 6-digit OTP. Codes are hashed in SQLite (`otp_challenges`); plaintext is never returned to the client.

Order confirmation enqueues to `whatsapp_outbox` after `placeOrder` but does not send until the approval flag is true. Checkout never waits on WhatsApp.

Webhook endpoint (register after you have HTTPS): `POST /api/interakt-webhook` with `INTERAKT_WEBHOOK_SECRET` matching Interakt Developer Settings.

Local checks (no Postman):

```sh
npm test                 # includes mocked Interakt unit tests
npm run test:interakt    # offline HMAC + optional live OTP when INTERAKT_TEST_PHONE is set
```

## // INTEGRATION: points

- `src/lib/report-error.ts` — error reporting (Sentry or similar).
- Checkout — connect a payment provider.
- `src/routes/admin.menu.tsx` — image upload is still a data-URL on the item.
