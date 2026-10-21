# Multi-stage Dockerfile for BiteWise Rust backend
FROM rust:1-bookworm AS builder

WORKDIR /app

# Cache dependencies
COPY Cargo.toml Cargo.lock ./

# Copy source and data
COPY src ./src
COPY data ./data

# Build optimized release binary
RUN cargo build --release

# Minimal runtime image
FROM debian:bookworm-slim AS runner

WORKDIR /app

# ca-certificates are required for outbound TLS calls to LLM APIs (OpenAI, Anthropic, Gemini)
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*

# Run as non-root user
RUN groupadd -g 10001 bitewise && \
    useradd -u 10001 -g bitewise -s /bin/sh -m bitewise

COPY --from=builder --chown=bitewise:bitewise /app/target/release/bitewise-backend /app/bitewise-backend

USER bitewise

ENV BITEWISE_BIND=0.0.0.0:8080 \
    RUST_LOG=bitewise_backend=info,tower_http=info

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1

CMD ["/app/bitewise-backend"]
