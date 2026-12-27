# Multi-stage static Alpine container for `anyagent-worker-lite` (<10 MB RSS)
FROM rust:1.94-alpine AS builder
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM alpine:3.21
RUN apk add --no-cache ca-certificates bubblewrap && adduser -D -u 10001 anyagent
COPY --from=builder /src/target/release/anyagent-worker-lite /usr/local/bin/anyagent-worker-lite
USER anyagent
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/anyagent-worker-lite"]
