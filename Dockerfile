# syntax=docker/dockerfile:1

# The live map: TypeScript built into web/build/, which the server embeds.
# The same Node major as .nvmrc.
FROM node:26-bookworm-slim AS live
WORKDIR /app/live
COPY live/package.json live/package-lock.json ./
RUN npm ci
COPY live ./
RUN npm run build

# Builder: the same Rust version as rust-toolchain.toml.
FROM rust:1.92-bookworm AS builder
WORKDIR /app

# Only what the server build needs. rust-toolchain.toml is left out on
# purpose: it would make rustup fetch the wasm32 target, which only the
# Worker uses.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY web ./web
COPY --from=live /app/web/build ./web/build

# Cache mounts keep the registry and compiled dependencies between builds,
# so a source change only recompiles the workspace crates. `-p` builds the
# server alone; the Worker crate only builds for wasm32.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build -p nyctraincal-server --bin nyctraincal --release --locked \
  && cp target/release/nyctraincal /usr/local/bin/nyctraincal \
  && mkdir /data

# Runtime: glibc and CA certificates only. TLS is rustls, so no OpenSSL.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=builder /usr/local/bin/nyctraincal /usr/local/bin/nyctraincal
# The usage counts (/statsz). Owned by nonroot so a named volume mounted here
# starts writable; without a volume the counts last until the container goes.
COPY --from=builder --chown=nonroot:nonroot /data /data
ENV PORT=3000 USAGE_FILE=/data/usage.json
EXPOSE 3000
USER nonroot
ENTRYPOINT ["/usr/local/bin/nyctraincal"]
