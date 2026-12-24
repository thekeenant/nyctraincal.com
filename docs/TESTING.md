# Testing

Everything runs locally and in CI with no network access to the MTA: the
tests read a saved feed.

## Kinds of test

| Kind | What it catches | Command | Runs |
| --- | --- | --- | --- |
| Format and lint | style drift, clippy findings, the strict workspace lints | `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings` | local, every push and PR |
| Unit | logic in core's pure functions, route handlers | `cargo test --workspace` | local, every push and PR |
| Calendar goldens | any change in a line's calendar output | `cargo test -p nyctraincal-core --test goldens` | local, every push and PR |
| Worker build | code that does not compile for wasm32 or a broken Worker bundle | `cargo clippy -p nyctraincal-worker --target wasm32-unknown-unknown -- -D warnings`, then `worker-build --release` in `crates/worker` | local when the Worker changes, every push and PR |
| Live map | type errors, lint findings, broken placement or walker rules, a broken bundle | in `live/`: `npx prettier --check . && npm run typecheck && npm run lint && npm test && npm run build` | local when `live/` changes, every push and PR |
| Live map on a phone | cards covering a followed person or a button, phone layout in light and dark | in `live/`: `LIVE_URL=http://localhost:3300 npm run test:phone` (below) | local, against a running server |
| Conventions | files over 1,000 lines, grab-bag names, em-dashes, secret files, unpinned actions | `scripts/dev/check-conventions.sh` | local, every push and PR |
| Live checks | the deployed service, DNS, TLS | the `curl` commands in docs/DEPLOYMENT.md | after deploy |

Use `-j8` on a shared machine. `cargo` commands without `--workspace` skip
the Worker, which builds only for wasm32 (`default-members` in the root
`Cargo.toml`).

## Goldens

- The saved feed: `crates/core/tests/fixtures/subway-alerts-<date>.pb`.
- The expected output: one calendar per line in
  `crates/core/tests/fixtures/expected/<line>.ics`.
- `crates/core/tests/goldens.rs` parses the feed with a fixed `now` and
  compares every line's calendar with its file.

After a change that is meant to change the output:

```bash
UPDATE_GOLDENS=1 cargo test -p nyctraincal-core --test goldens
git diff crates/core/tests/fixtures/expected/
```

Read the diff: every changed event should follow from the code change.
Never edit an expected file by hand (a hook blocks it).

The page heads work the same way: `web/index.html` and `web/live.html` hold
the head block `crates/core/src/pages.rs` writes for them, and
`crates/core/tests/page_heads.rs` fails when they differ. After changing a
title, description or share card in `pages.rs`:

```bash
UPDATE_GOLDENS=1 cargo test -p nyctraincal-core --test page_heads
git diff web/
```

To test against today's feed, save a new fixture and regenerate:

```bash
cargo run -p nyctraincal-server --bin fetch-fixture
```

Point `FIXTURE` in `goldens.rs` at the new file, regenerate the goldens and
review the whole diff in its own commit. A new fixture is also how a change
in the MTA's feed shows up.

## Writing tests

- googletest matchers (`expect_that!`, `matches_pattern!`) in new and
  touched tests, so one run reports every broken expectation.
- Unit tests sit in `#[cfg(test)] mod tests` next to the code; integration
  tests in the crate's `tests/`, one file per behavior.
- A bug fix starts with a test that fails before the fix.
- Never call the live MTA feed from `cargo test`. The server's feed source
  is a trait so tests can hand it saved bytes.

## Site

The calendar page has no test suite. For a UI change, check it in a browser at a
phone width and a desktop width, in light and dark, with:

- a line with alerts, a line with none, and the feed failing;
- long alert text;
- keyboard only, and reduced motion on.

## Live map on a phone

`live/e2e/` holds Playwright tests that drive `/live` at 390 by 844 in
light and dark: the Live trains card folded and open, the person card
folded and open, the train card, a followed person, and a stop under the
open card at 500 by 600. Each test fails if a card covers the followed
person's dot (read through `?debug`) or if a button on screen is not the
top element at its center. `home-backdrop.spec.ts` drives the calendar
page's live map backdrop at the phone size and at 1440 by 900: it fades in
with moving trains, every link and button stays the top element at its
center, it stops drawing when scrolled away, and it holds still for reduced
motion. Screenshots go to `live/e2e/screenshots/`
(gitignored), named `<state>-<light|dark>.png`; look at them after a UI
change.

They need the live MTA feed, so they run against a server you start
yourself and are not in CI:

```bash
cargo build -p nyctraincal-server --bin nyctraincal
PORT=3300 target/debug/nyctraincal &   # a debug build reads web/ from disk
cd live && npm run build && LIVE_URL=http://localhost:3300 npm run test:phone
```

`@playwright/test` is a devDependency of `live/`, pinned to the version
whose Chromium is already in `~/.cache/ms-playwright` on the dev machine.
On a machine without it, run `npx playwright install chromium` once.

## Flakes

Find the cause and wait on the real condition. No added retries.

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull
request, in three jobs: format, clippy and tests; the Worker (wasm clippy
and `worker-build`); and the conventions check. Read a failed run with
`gh run view <id> --log-failed`. `scripts/dev/main-ci.sh` prints main's
latest completed run.
