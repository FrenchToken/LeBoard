# syntax=docker/dockerfile:1.7

# ── Stage 1: Install dependencies & build Vite client bundle ──────────────────
FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY vendor ./vendor

RUN npm ci

COPY tsconfig.json vite.config.ts index.html ./
COPY shared ./shared
COPY server ./server
COPY src ./src
COPY public ./public
COPY skills ./skills
COPY scripts ./scripts
COPY templates ./templates

RUN npm run build

# ── Stage 2: Minimal production runtime ───────────────────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    MB_AUTH_MODE=oauth \
    MB_DEV_AUTH=0 \
    MB_HOST=0.0.0.0 \
    PORT=47831 \
    MB_TRUST_PROXY=1 \
    MASTER_BOARD_DATA_DIR=/data

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/vendor ./vendor
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/src ./src
COPY --from=builder /app/skills ./skills
COPY --from=builder /app/public ./public
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/templates ./templates

RUN mkdir -p /data && chown -R node:node /app /data

USER node

VOLUME ["/data"]
EXPOSE 47831

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47831) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npx", "tsx", "server/index.ts"]
