# Contributing

## Setup

- Rust via rustup. The toolchain (with the wasm32 target) is pinned in
  `rust-toolchain.toml`; cargo installs it on first use.
- Run locally: `cargo run -p nyctraincal-server --bin nyctraincal`, then open
  http://localhost:3000.
- The Worker: `cargo install worker-build --locked`, then
  `npx wrangler dev` in `crates/worker` (needs Node).
- Or open the repo in the dev container (`.devcontainer/`).

Checks to run before a pull request are in [docs/TESTING.md](docs/TESTING.md).

## Commit messages

Follow Google's engineering-practices guide for change descriptions:
https://google.github.io/eng-practices/review/developer/cl-descriptions.html

The short version, for humans and agents alike:

- First line: a short, imperative summary of what the change does ("Add the
  W line", not "line stuff" or "Checkpoint: lines"). No trailing period. No
  made-up prefixes like "Checkpoint:" or "chore:".
- Blank line, then a body explaining what changed and why, in plain
  sentences. Skip the why only when the summary line makes it obvious.
- Describe the change itself, not the process that produced it ("Fix the
  end time of overnight alerts", not "Apply fix from debugging session").
- Reference the issue: `Fixes #N` or `Refs #N`.
- A new dependency says why in the body.
- No em-dashes.
- Trailers last, after a blank line: `Co-Authored-By:` for agent work, and
  `skip-checks: true` to skip CI for a change you checked locally.

Keep history reasonably granular: a handful of commits per logical unit of
work, not one per small edit and not one giant commit. Pure moves go in
their own commit.

## Releasing a new version

All crates share one version, `[workspace.package] version` in the root
`Cargo.toml`. `release.toml` holds the cargo-release settings.

1. Install cargo-release once: `cargo install cargo-release --locked`.
2. On an up-to-date `main` with a clean tree, preview the release (no flag
   means a dry run), then run it:

   ```bash
   cargo release minor --workspace            # dry run: shows what it would do
   cargo release minor --workspace --execute  # 0.3.0 to 0.4.0
   ```

   Use `patch` for fixes (0.3.0 to 0.3.1). The public routes never break,
   so `major` is not expected.

This bumps the version, commits `Release vX.Y.Z`, tags `vX.Y.Z` and pushes.
The tag starts the Docker workflow, which publishes
`ghcr.io/thekeenant/nyctraincal.com` with the tags `X.Y.Z`, `X.Y` and
`vX.Y.Z`. Rolling it out: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
