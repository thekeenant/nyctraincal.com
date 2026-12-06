FROM mcr.microsoft.com/devcontainers/rust:1-bookworm

# The project's toolchain (rust-toolchain.toml, with the wasm32 target) is
# installed by postCreateCommand. These are the dev tools on top.
RUN cargo install cargo-watch cargo-release --locked \
    && cargo install worker-build --version 0.9.0 --locked \
    && chown -R vscode:vscode /usr/local/cargo /usr/local/rustup
