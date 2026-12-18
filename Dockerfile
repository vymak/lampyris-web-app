# Lampyris web: an unofficial web client for Firefly III.
# Build:  docker build -t lampyris-web .
# Run:    docker run -d -p 8090:8080 -e FIREFLY_URL=http://your-firefly:8080 --read-only lampyris-web

# ---- Build the static app (every dependency, type check, unit tests) ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm test && npx vite build

# ---- Production dependencies of the server only (imapflow for the e-mail statement sync) ----
# The browser libraries (React, …) are bundled into dist/ and are devDependencies, so they stay out of the image.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts && npm cache clean --force

# ---- Runtime: Node serves dist/, forwards /proxy/api/v1 to Firefly III and, when enabled, reads statements over IMAP ----
FROM node:24-alpine
LABEL org.opencontainers.image.title="Lampyris web" \
      org.opencontainers.image.description="Unofficial web client for a self-hosted Firefly III server" \
      org.opencontainers.image.url="https://www.lampyris.app" \
      org.opencontainers.image.source="https://github.com/vymak/lampyris-web-app" \
      org.opencontainers.image.licenses="PolyForm-Strict-1.0.0"
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/server.mjs"]
