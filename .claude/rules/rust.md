---
paths:
  - "**/*.rs"
  - "**/Cargo.toml"
---

# Rust

What is specific to Rust in this repo. The `rust-skills` skill has the long
rule list; this file and CLAUDE.md win where they disagree.

## Toolchain

- Pinned in `rust-toolchain.toml` (with the wasm32 target). CI and the
  Dockerfile use the same version. Why: a lint added in a new release should
  not turn CI red by surprise. Bump it in its own change.
- `cargo fmt` on every edit (a PostToolUse hook), `cargo fmt --all --check`
  in CI.
- `cargo clippy --workspace --all-targets -- -D warnings`, and for the
  Worker `cargo clippy -p nyctraincal-worker --target wasm32-unknown-unknown
  -- -D warnings`.
- `cargo test --workspace`. Limit jobs (`-j8`) on a shared machine.
- Each worktree uses its own `target/`. Never a shared `CARGO_TARGET_DIR`:
  cargo sees the same crate and hands one worktree's build to another.
- Repo tooling grows as an `xtask` crate, not shell scripts, once there is
  more than a check or two.

## Crates and where code goes

- `crates/core`: pure logic. No I/O, no clock, no async runtime, no
  platform crates. It must keep building for `wasm32-unknown-unknown`. The
  caller passes in the feed bytes and `now`.
- `crates/server` and `crates/worker`: thin edges. Fetching, caching, HTTP
  routing and headers only. Anything both need goes into core, so the two
  targets cannot drift. Both serve the same routes with the same responses.
- A new dependency in core must build for wasm32 (check with
  `cargo build -p nyctraincal-core --target wasm32-unknown-unknown`).

## Lints

Strict lints live in `[workspace.lints]` in the root `Cargo.toml`; each
crate sets `[lints] workspace = true`. `clippy.toml` allows unwrap, expect,
panic and print in tests. With `-D warnings` every `warn` fails CI. Accept a
finding on purpose with `#[expect(clippy::<lint>, reason = "...")]`, never a
bare `allow` (generated code is the one exception).

## Idioms

- No `unwrap`, `expect` or `panic!` outside tests. Return an error.
- Errors: `thiserror` for library error types in core; map to an HTTP
  status once, at the edge.
- Enums for states, newtypes for ids (`Line`, not a `String`). Parse input
  (a line name in a URL) into these types once, at the boundary.
- Self-named module files (`foo.rs` + `foo/`), no `mod.rs` under `src/`, no
  `#[path]`.
- Default to private; widen to `pub(crate)` only as far as callers need.
- Async: tokio on the server, the Workers runtime on the Worker. Do not hold
  a `std::sync` lock across `.await`.
- Prefer Google libraries where they fit: googletest for test matchers,
  protobuf for wire formats.

## Testing (docs/TESTING.md has the commands)

- **Unit:** `#[cfg(test)] mod tests` in the same file, googletest matchers
  (`expect_that!`, `matches_pattern!`), so one run shows every broken
  expectation. `matches_pattern!` expands to a self import clippy flags; put
  `#[expect(clippy::unnecessary_self_imports, reason = "googletest's
  matches_pattern! expands to one")]` on the test module.
- **Goldens:** `crates/core/tests/goldens.rs` turns the saved feed in
  `tests/fixtures/` into every line's calendar and compares it with
  `tests/fixtures/expected/*.ics`. After an intended change:
  `UPDATE_GOLDENS=1 cargo test -p nyctraincal-core`, then read the diff.
  Never hand-edit an expected file.
- **New feed sample:** `cargo run -p nyctraincal-server --bin fetch-fixture`
  saves a fresh feed; regenerate the goldens and review every change.
- Never call the live MTA feed from `cargo test`.
- Integration tests in `tests/`, one file per behavior.
