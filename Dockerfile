# Lampyris web: an unofficial web client for Firefly III.
# Build:  docker build -t lampyris-web .
# Run:    docker run -d -p 8090:8080 -e FIREFLY_URL=http://your-firefly:8080 lampyris-web

# ---- Build the static app ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm test && npx vite build

# ---- Runtime: Node serves dist/ and forwards /proxy/api/v1 to Firefly III (no npm dependencies) ----
FROM node:24-alpine
LABEL org.opencontainers.image.title="Lampyris web" \
      org.opencontainers.image.description="Unofficial web client for a self-hosted Firefly III server" \
      org.opencontainers.image.url="https://www.lampyris.app" \
      org.opencontainers.image.licenses="PolyForm-Strict-1.0.0"
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/server ./server
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/server.mjs"]
