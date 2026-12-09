# syntax=docker/dockerfile:1

# The repository is an npm workspace: packages/shared (TypeScript, compiled to
# dist/), packages/api (the Express API) and packages/web (the React app).
# Every stage installs from the one root package-lock.json.

# 1. Build: compile packages/shared and build the web app into /app/build.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY packages/shared packages/shared
COPY packages/web packages/web
RUN npm run build

# 2. Production dependencies only.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# 3. Runtime: the API serves the built web app too. Commands run from /app,
# e.g. `node packages/api/scripts/create-admin.js`.
FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=4600 \
    SERVE_STATIC=true \
    STORAGE_DRIVER=local \
    STORAGE_DIR=/data/uploads
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
# shared: dist/ for the server; src/ too, for the npm run scripts (create-admin,
# reset-2fa, audit:verify), which read it directly.
COPY packages/shared packages/shared
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY packages/api packages/api
COPY --from=build /app/build ./build
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4600
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -qO- http://127.0.0.1:4600/api/v1/health >/dev/null || exit 1
CMD ["node", "packages/api/server.js"]
