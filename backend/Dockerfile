# CME Nexus API: host-agnostic production image.
#   docker build -t cme-nexus-api ./backend
#   docker run -p 5000:5000 -e DATABASE_URL=... -e JWT_SECRET=... -e FRONTEND_URL=... cme-nexus-api
#
# On start the container applies pending Prisma migrations, then starts the API.
# Set MIGRATE_ON_START=false if your host runs `prisma migrate deploy` as a separate release step.

# ---- base: Node plus OpenSSL and CA certificates (needed by Prisma's migration engine,
# and for TLS connections to managed PostgreSQL) ----
FROM node:24-bookworm-slim AS base
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- dependencies: production packages and the generated Prisma client ----
FROM base AS deps
COPY package.json package-lock.json prisma.config.js ./
COPY prisma ./prisma
# `npm ci` runs the postinstall script, which generates the Prisma client.
RUN npm ci --omit=dev && npm cache clean --force

# ---- runtime ----
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=5000

COPY --from=deps /app/node_modules ./node_modules
COPY package.json prisma.config.js ./
COPY prisma ./prisma
COPY src ./src
COPY scripts/make-admin.js ./scripts/make-admin.js

# Certificate PDFs are written here; mount a volume to keep them across restarts.
RUN mkdir -p /app/certificates && chown node:node /app/certificates
USER node

EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "if [ \"$MIGRATE_ON_START\" != \"false\" ]; then ./node_modules/.bin/prisma migrate deploy; fi && exec node src/server.js"]
