FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

RUN npm run build

FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

WORKDIR /app

COPY --from=builder /app/.output ./.output
# Phase 1 cutover CLI (standalone; shares Compose-compatible dotenv with ops scripts)
COPY --from=builder /app/scripts/rotate-staff-passwords.mjs ./scripts/rotate-staff-passwords.mjs
COPY --from=builder /app/scripts/compose-dotenv.mjs ./scripts/compose-dotenv.mjs
COPY --from=builder /app/scripts/run-staff-rotate-safe.sh ./scripts/run-staff-rotate-safe.sh
COPY --from=builder /app/scripts/redact-env-lines.mjs ./scripts/redact-env-lines.mjs
COPY --from=builder /app/scripts/migrate-embedded-images.mjs ./scripts/migrate-embedded-images.mjs
COPY --from=builder /app/scripts/measure-snapshot-sizes.mjs ./scripts/measure-snapshot-sizes.mjs
COPY --from=builder /app/scripts/measure-raw-payload.mjs ./scripts/measure-raw-payload.mjs
COPY --from=builder /app/scripts/interakt-contact-sync-five.mjs ./scripts/interakt-contact-sync-five.mjs
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json

USER root
# sharp native bindings are required for upload WebP conversion + image migration.
RUN npm ci --omit=dev \
  && node -e "require('sharp'); console.log('sharp-ok', require('sharp').versions)" \
  && chown -R node:node /app

USER node

EXPOSE 3000

CMD ["node", ".output/server/index.mjs"]
