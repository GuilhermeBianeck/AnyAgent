FROM node:22-alpine
RUN adduser -D -u 10001 relay
WORKDIR /app
COPY package.json ./
COPY src ./src
USER relay
ENV RELAY_HOST=0.0.0.0
ENV RELAY_PORT=8788
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8788/healthz || exit 1
CMD ["node", "src/index.mjs"]
