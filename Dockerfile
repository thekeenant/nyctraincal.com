# syntax=docker/dockerfile:1

# Builder: the same Rust version as rust-toolchain.toml.
FROM rust:1.92-bookworm AS builder
WORKDIR /app

# Only what the server build needs. rust-toolchain.toml is left out on
# purpose: it would make rustup fetch the wasm32 target, which only the
# Worker uses.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY web ./web

# Cache mounts keep the registry and compiled dependencies between builds,
# so a source change only recompiles the workspace crates. `-p` builds the
# server alone; the Worker crate only builds for wasm32.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build -p nyctraincal-server --bin nyctraincal --release --locked \
  && cp target/release/nyctraincal /usr/local/bin/nyctraincal

# Runtime: glibc and CA certificates only. TLS is rustls, so no OpenSSL.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=builder /usr/local/bin/nyctraincal /usr/local/bin/nyctraincal
ENV PORT=3000
EXPOSE 3000
USER nonroot
ENTRYPOINT ["/usr/local/bin/nyctraincal"]
