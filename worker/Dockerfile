FROM node:22-alpine AS sdk-builder

WORKDIR /sdk
COPY sdk/package*.json ./
RUN npm ci
COPY sdk/tsconfig.json ./
COPY sdk/src/ ./src/
RUN npm run build

FROM node:22-alpine AS worker-builder

# Native build tools live ONLY in the builder stage (never shipped in runtime image, SEC-11).
RUN apk add --no-cache python3 build-base

WORKDIR /sdk
COPY --from=sdk-builder /sdk ./

WORKDIR /app
COPY worker/package*.json ./
RUN npm ci
COPY worker/tsconfig.json ./
COPY worker/src/ ./src/
RUN npm run build

# Produce a clean production-only node_modules tree (with compiled node-pty) inside builder
RUN rm -rf node_modules && npm ci --omit=dev && \
    find node_modules/node-pty/prebuilds -type f -name 'spawn-helper' -exec chmod +x {} \; 2>/dev/null || true

FROM node:22-alpine

RUN addgroup -S app && adduser -S app -G app

WORKDIR /sdk
COPY --from=sdk-builder --chown=app:app /sdk/package.json ./
COPY --from=sdk-builder --chown=app:app /sdk/dist ./dist

WORKDIR /app
COPY --from=worker-builder --chown=app:app /app/package.json ./
COPY --from=worker-builder --chown=app:app /app/node_modules ./node_modules
COPY --from=worker-builder --chown=app:app /app/dist ./dist

RUN mkdir -p /app/logs && chmod 0700 /app/logs && chown app:app /app/logs

USER app

CMD ["node", "dist/index.js"]
