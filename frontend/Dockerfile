# CME Nexus frontend for the local Docker stack: builds the Vite app and serves it with nginx.
# Production still deploys to Vercel; this image is for running everything locally.
#   docker compose up -d --build frontend
#
# VITE_* values are baked into the JavaScript at build time, so changing them needs a rebuild.

# ---- build ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# The browser calls the API directly, so these are addresses as seen from your machine.
ARG VITE_API_URL=http://localhost:5000/api
ARG VITE_SITE_URL=http://localhost:5173
ENV VITE_API_URL=$VITE_API_URL \
    VITE_SITE_URL=$VITE_SITE_URL
RUN npm run build

# ---- serve ----
FROM nginx:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1
