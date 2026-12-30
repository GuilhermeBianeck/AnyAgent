# Root Dockerfile for Glama inspection & container MCP deployment (builds hub/ from repo root).
FROM node:22-alpine AS builder

WORKDIR /app
COPY hub/package*.json ./
RUN npm ci
COPY hub/tsconfig.json ./
COPY hub/src/ ./src/
RUN npm run build

FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.GuilhermeBianeck/anyagent"
LABEL org.opencontainers.image.source="https://github.com/GuilhermeBianeck/AnyAgent"
LABEL org.opencontainers.image.licenses="MIT"

RUN addgroup -S app && adduser -S app -G app

WORKDIR /app
COPY hub/package*.json ./
RUN npm ci --omit=dev && chown -R app:app /app
COPY --from=builder --chown=app:app /app/dist ./dist

RUN mkdir -p /app/data /app/logs /app/run && chmod 0700 /app/data /app/logs /app/run && chown app:app /app/data /app/logs /app/run
VOLUME /app/data

ENV ANYAGENT_HEADLESS=1
ENV MCP_HOST=0.0.0.0
ENV UI_HOST=0.0.0.0

USER app
EXPOSE 8080 3000 3030

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.MCP_PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--no-warnings=ExperimentalWarning", "dist/index.js"]
