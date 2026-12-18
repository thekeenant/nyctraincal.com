# Decisions

Technical and product calls, newest last. Each entry: the decision, the
reasons, the alternatives, and when. Reverting one is a new entry, not an
edit.

## Stack

- **Rust workspace split into core, server and worker** (2026-12-06). One
  crate, `nyctraincal-core`, holds all the logic as pure functions (feed
  bytes and `now` in, events and calendar text out). `nyctraincal-server`
  (axum, for Docker) and `nyctraincal-worker` (workers-rs, for Cloudflare)
  only fetch, cache and route. Why: two deploy targets must give the same
  answers, and pure logic is easy to test with a saved feed. Alternatives:
  one crate with feature flags per target (cfg branches everywhere, and the
  wasm build breaks whenever a native dependency slips in).

- **Two deploy targets; Docker is the default** (2026-12-06). Production
  runs the Docker image on the owner's VPS behind Caddy, because that
  server is already paid for. The Worker target is built in CI and ready as
  a free alternative (Cloudflare's Workers free plan) if the VPS goes away. Alternatives: Workers only (gives up a
  server that costs nothing extra); Docker only (no free fallback).

- **rust-protobuf 3 for the MTA feed** (2026-12-06). Kept over Google's
  protobuf 4 crate, which wraps the C upb runtime and does not build for
  wasm32, and over prost, which does not support proto2 extensions. The
  alert type (planned work, delays and so on) is in the MTA's Mercury proto2
  extensions, so without them every alert loses its type. rust-protobuf is
  pure Rust, generates from `build.rs` with no `protoc` install, and builds
  for wasm32.

- **googletest for tests, golden files for calendar output** (2026-12-06).
  googletest matchers print the whole value and keep going, so one run shows
  every broken expectation; it is also the owner's preferred family of
  libraries. Calendar output is checked against one expected `.ics` per
  line made from a saved feed, so any change in output is a reviewable diff.
  Alternatives: hand-written assertions per field (miss whatever nobody
  thought to assert).

## Engineering

- **Cache the feed bytes once, not each line's calendar** (2026-12-06). One
  fetch of the MTA feed, shared by every line for 30 seconds; each request
  parses and filters it. Why: parsing is fast, one upstream request per 30
  seconds is the real limit to respect, and there is one cache entry to
  reason about instead of one per line and format. Alternatives: a cache
  per line calendar (many entries that expire at different times and can
  disagree with each other).

- **Hosted GitHub runners for CI** (2026-12-06). The repo is public, so
  hosted runners are free. Not a self-hosted runner (the default in the
  owner's project template): on a public repo, a pull request from anyone
  would run code on the owner's machine.

- **Actions pinned to commit SHAs** (2026-12-06). Every action in
  `.github/workflows/` is pinned to a full SHA with the version in a comment,
  and the token defaults to `contents: read`; only the image publish job
  gets `packages: write`. Why: a moved tag cannot change what runs, and a
  compromised step cannot write to the repo.

## Product

- **JSON alerts endpoint instead of the FullCalendar month grid**
  (2026-12-06). The page previews a line's upcoming alerts as a list from
  `GET /api/lines/{line}/alerts.json`, rendered by a small script. It
  replaces a FullCalendar month grid that loaded three scripts from a CDN.
  Why: a list reads better on a phone than a month grid, the page no longer
  depends on third-party scripts, and the alerts come from the same core
  code as the calendar.

- **Analytics optional, through `GTAG_ID`** (2026-12-06). `/analytics.js`
  loads Google Analytics only when `GTAG_ID` is set; otherwise it is empty.
  Why: self-hosters get no tracking by default, and the page needs no
  change either way.

- **A second page: the live map at `/live`** (2026-12-18). The owner asked
  for a hand-drawn map of the trains running now, with made-up walkers
  going in and out of stations. It is its own page (`live.html`, three small
  ES module scripts, `live.css`) instead of a section of the calendar page,
  so the calendar page loads nothing extra. Positions come straight from the
  MTA's eight GTFS-Realtime subway trip feeds through `/api/trains.json`.
  Why not goodservice.io or Transiter: they read the same feeds, and a
  third-party service would add a dependency that can go away; the MTA
  feeds need no key. The feeds have no GPS for subway trains, so the page
  places a moving train between its last and next stop from its predicted
  arrival, against a travel time guessed from the distance. Track geometry
  is built once from the MTA's static GTFS into `web/subway-map.json` by
  `build-subway-map`. Sources: https://api.mta.info/#/subwayRealTimeFeeds
  and https://new.mta.info/developers.

- **No i18n** (2026-12-06). The site is one short English page about the New
  York subway. An i18n library would add weight and process for no reader.
  Revisit if a second language is ever requested.
