# syntax=docker/dockerfile:1

# 1. Build the web app.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
COPY shared ./shared
RUN npm run build

# 2. Production dependencies only.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# 3. Runtime: the API serves the built web app too.
FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=4600 \
    SERVE_STATIC=true \
    STORAGE_DRIVER=local \
    STORAGE_DIR=/data/uploads
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY server ./server
COPY shared ./shared
COPY scripts ./scripts
COPY --from=build /app/build ./build
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4600
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -qO- http://127.0.0.1:4600/api/v1/health >/dev/null || exit 1
CMD ["node", "server.js"]
