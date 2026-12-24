# NYC Train Cal repo rules for coding agents

Subway service alerts for each NYC subway line as calendar feeds you can
subscribe to, plus a site to pick a line, subscribe and preview its alerts, and a
hand-drawn live map of the trains (`/live`). Live at https://nyctraincal.com.

These rules exist so a fix lands in the shared mechanism, not in one place
while the same thing is done differently elsewhere. Read
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing how data
flows. Area rules in `.claude/rules/` load when you touch those files.
Hooks in `.claude/settings.json` run the fast checks when you stop and block
edits to golden files and build output. `AGENTS.md` is a symlink to this
file, for agents that read that name.

## Layout
- `crates/core/`: pure logic (feed parsing, alert to event conversion,
  iCalendar writer, `Line`). No I/O; builds native and wasm32. MTA protos in
  `proto/`, golden tests in `tests/`.
- `crates/server/`: the axum server for Docker (binary `nyctraincal`), plus
  the `fetch-fixture` binary that saves a fresh feed.
- `crates/worker/`: the same routes as a Cloudflare Worker (workers-rs,
  `wrangler.toml`).
- `web/`: the static site (HTML, CSS, JS). Both servers serve it. The live
  map's script is built into `web/build/` (gitignored) from `live/`.
- `live/`: the live map in strict TypeScript (Vite, Vitest, ESLint,
  Prettier), per bootstrap's TypeScript rules.
- `docs/`: architecture, decisions, deployment, testing, design.
- `scripts/dev/`: the check and merge commands, worktree helpers and the main
  CI status check.
- `.github/`: CI and Docker workflows, issue templates, `labels.tsv`.
- Generated code (protobuf-codegen output, in `target/`) and build output are
  gitignored. Never hand-edit or commit them. Golden files change only
  through `UPDATE_GOLDENS=1` (`.claude/protected-paths`).

## Environments
There are two: local and production. No staging.
- Local: `cargo run -p nyctraincal-server --bin nyctraincal`, then open http://localhost:3000.
  Tests use a saved feed and never call the MTA (docs/TESTING.md).
- Production: https://nyctraincal.com, the Docker image
  `ghcr.io/thekeenant/nyctraincal.com` on the owner's VPS behind Caddy. The
  Worker target is built in CI but not deployed. Deploy steps:
  [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Merging to main deploys.
- Each worktree uses its own `target/` for test runs you report on.
  `scripts/dev/agent-worktree.sh` makes a worktree and prunes idle ones.

## Language rules
- rust: `.claude/rules/rust.md` (loads when you touch those files)
- proto: `.claude/rules/proto.md` (the MTA's protos are vendored as is)
- TypeScript: bootstrap's `languages/typescript.md`
  (github.com/thekeenant/bootstrap). Since 2026-12-18 the owner's rule:
  front-end code is TypeScript or Rust, never new plain JavaScript.

## Tracking work
- GitHub issues on `thekeenant/nyctraincal.com` are the only tracker: bugs,
  tasks, owner requests and ideas. No to-do lists or backlogs in the repo.
- Every task the owner asks for gets an issue before work starts. Comment
  progress and outcomes there; reference it from branches and commits
  (`Fixes #N`, `Refs #N`).
- Kind: exactly one of the labels `bug`, `task` or `enhancement` (issue
  types need an organization; this repo is a user's). Then one or more
  `area:` labels, one priority, a severity for bugs, kind labels as needed,
  one `agent:` worker label. `.github/labels.tsv` lists them all.
- Priority is the commitment: `P0` drop everything (bugs within a day),
  `P1` next (bugs within a week), `P2` and `P3` are backlog, not committed.
  Severity says how bad: `S0` down for everyone or wrong alerts on every
  calendar; `S1` a line or a calendar app broken; `S2` limited harm or a
  workaround; `S3` minor.
- Ideas are `enhancement` issues labeled `idea` and `needs decision`. Not
  committed; they need requirements and the owner's go first. Agents never
  pick up an `idea` issue.
- Anything that needs a human decision is a `needs decision` issue assigned
  to the owner with a recommendation in the body.
- Close an issue when the PR that fixes it merges. An issue that needs an
  owner step after the merge stays open with that step written on it.
- Only pick up issues labeled for you, or unlabeled ones handed to you.
- Never sit waiting. When blocked, comment what it waits on (label
  `waiting on owner` only when the owner must act) and start the next issue.

## Autonomy
- Decide technical calls yourself (libraries, architecture, tooling,
  tests): research current authoritative sources, decide, record the
  decision and sources on the issue and in `docs/DECISIONS.md`, proceed.
- Bring to the owner only: anything that costs real money (a paid plan, a
  new server), production changes outside a deploy, and steps only they can
  do (DNS, the Cloudflare account, the VPS). Assign the issue, label it
  `waiting on owner`, write one comment with exactly what to do and the
  direct link, and move on.
- Run read-only production checks yourself (`curl` the live routes). Never
  ask the owner to check something you can check.
- When the owner states a rule, write it into this file or the right doc in
  the same turn, with the date. Nothing lives only in a scratchpad or local
  memory.

## Secrets
- There are almost none. `GTAG_ID` (optional, the Google Analytics id) is
  set on the server, not in the repo. A Worker deploy uses the owner's
  Cloudflare login. [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#secrets) lists
  them.
- Never commit, print or paste a secret. Local copies (`.env*`,
  `.dev.vars`) are gitignored and agents do not read them.
- The MTA feed needs no key. Do not add one.

## Site rules (enforced in review)
Design work follows the checklist in [docs/DESIGN.md](docs/DESIGN.md)
("For agents doing design work").
1. No framework, no CDN scripts. HTML and CSS in `web/`; scripts in
   TypeScript (since 2026-12-18: the live map in `live/`, built by Vite;
   the calendar page's `app.js` is still plain JS until it moves over). Two
   pages: the calendar page and, since 2026-12-18 at the owner's request,
   the live map at `/live`.
2. Theme tokens only. Colors, radii, shadows and fonts are CSS custom
   properties in `web/app.css`. MTA line colors are data, defined once.
   Light and dark must both work.
3. Whole-row hit targets, at least 48px tall. Every icon-only button has an
   accessible label. Respect reduced motion.
4. Minimal copy: one short line max under a title, verb-first button labels,
   no em-dashes.
5. Every state a change touches renders right: loading, no alerts, feed
   error, long alert text, phone width, light and dark. Screenshot UI changes
   at a phone width in both themes.
6. English only, no i18n library: the site is one short page (decision in
   docs/DECISIONS.md).

## File organization
- Every file has one clear purpose and is named for what it is. No
  grab-bag files or modules (`util`, `utils`, `helpers`, `common`, `misc`).
- Folders group by feature, about 5 to 10 entries, no more than about 12.
  Tests sit next to the code, or in the crate's `tests/`.
- About 600 lines per file is a soft limit; split along real seams.
  `check.sh` fails source files over 1,000 lines.
- Before adding, moving or splitting a file, follow the `code-organization`
  skill.

## Code rules
- Logic both targets need lives in `crates/core`, once. The server and the
  Worker only fetch, cache and route; they serve the same routes with the
  same responses.
- Make invalid states unrepresentable: enums per variant, `Option` only for
  real absence, no sentinels or boolean combinations. Parse input (the feed,
  a line in a URL) into these types once, at the boundary.
- One shape per layer: the generated proto message, `CalendarEvent`, the
  iCalendar text and the alerts JSON, one conversion at each boundary.
- Prefer pure functions. Effects (network, clock, cache) stay at the edges;
  core takes the feed bytes and `now` as arguments.
- Deliver what was asked. No unrequested refactors, no defensive code for
  cases that cannot happen, no helpers with one caller. If a test seems
  wrong, say so instead of changing it.
- Readable code; comments explain why in 1 to 3 sentences.
- No panics or unwraps outside tests; return an error. Never swallow an
  error with `|| true` or an empty catch.
- Prefer Google libraries where they fit: googletest for test matchers,
  protobuf for wire formats.
- The public routes are a contract: calendar apps hold subscription URLs for
  years. Changes are additive; never rename or remove a route.
- No new dependency without saying why in the commit body. A dependency of
  `crates/core` must build for wasm32.
- No em-dashes anywhere: copy, comments, docs, commit messages.

## Before you say "done"
Run `scripts/dev/check.sh`: it runs the fast checks for the files you changed,
the same ones the Stop hook runs. `.bootstrap` says which level this repo keeps
to, and `check.sh` checks that too. Then run only what else the change needs.
CI runs the rest; fix forward if it goes red. How to run each kind of test is
in [docs/TESTING.md](docs/TESTING.md).
- Rust: `cargo fmt --all --check && cargo clippy --workspace --all-targets
  -- -D warnings && cargo test --workspace` (use `-j8` on a shared machine).
- Worker: `cargo clippy -p nyctraincal-worker --target
  wasm32-unknown-unknown -- -D warnings`, and `worker-build --release` in
  `crates/worker` when its build setup changed.
- Live map: in `live/`, `npx prettier --check . && npm run typecheck &&
  npm run lint && npm test && npm run build`.
- Site: for UI changes, screenshots at a phone width, light and dark.
- A change to calendar output updates the goldens with
  `UPDATE_GOLDENS=1 cargo test -p nyctraincal-core`, and you read the diff.
- When main goes red, the change that broke it is fixed first.
- State exactly what was verified and what was not. "Committed" is not
  "deployed".

## Merging and branches
- Work in your own worktree and branch. Merge your own PR once the local
  checks pass: run `scripts/dev/merge.sh`. It brings in the latest
  `origin/main`, reruns `check.sh` and squash merges. Do not wait for hosted
  CI.
- On a conflict, merge `origin/main` into the branch, fix it, rerun the
  checks. Never merge a PR that is not yours, never push to main directly.
- When everything is done the repo has 1 branch (`main`) and 0 open PRs. A
  branch with no PR for about 3 hours gets a PR or is deleted. Remove a
  worktree when its PR merges.

## Deploying
- Merging to main deploys: CI publishes the image once every job passes, and
  the server picks it up within minutes. Merge only what may go live now.
- After each merge: check main's latest completed CI run
  (`scripts/dev/main-ci.sh`), `curl` `/healthz` and one line's calendar and
  alerts JSON on the live site, and verify reported fixes there yourself
  before telling the owner.

## CI
- The repo is public, so GitHub's hosted runners are free. CI runs on every
  push to main and every pull request: format, clippy, tests, the Worker
  build and the conventions check. No self-hosted runner: on a public repo
  it would run code from anyone's pull request on the owner's machine.
- Workflows follow the `github-actions-hardening` skill: `contents: read` by
  default, third-party actions pinned to a full commit SHA with the version
  in a comment, no untrusted input in `run:` scripts.

## Commits
- Follow [CONTRIBUTING.md](CONTRIBUTING.md): imperative summary line, a body
  that says what and why, a handful of commits per logical change.
- Build output, `.env*` and keys stay out of git.
