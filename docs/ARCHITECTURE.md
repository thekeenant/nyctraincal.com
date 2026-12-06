# NYC Train Cal architecture

How the system is put together, for an engineer who has not read the code.
Keep it current: a new crate, route or boundary is added here in the same
PR.

## Repo map

| Path | What it is |
| --- | --- |
| `crates/core/` | Pure logic: parse the feed, turn alerts into events, write iCalendar, the `Line` type. No I/O. Builds native and wasm32. |
| `crates/core/proto/` | The MTA's GTFS-Realtime protos (vendored as is), compiled by `build.rs` with rust-protobuf 3. |
| `crates/core/tests/` | Golden tests: a saved feed in `fixtures/`, every line's expected calendar in `fixtures/expected/`. |
| `crates/server/` | The axum server for Docker. Binary `nyctraincal`; `fetch-fixture` saves a fresh feed for the tests. |
| `crates/worker/` | The Cloudflare Workers build (workers-rs), with `wrangler.toml`. |
| `web/` | The static site: one HTML page, `app.css`, `app.js`. No build step. |
| `Dockerfile` | Builds the server image. |
| `.github/workflows/` | CI (`ci.yml`) and the image publish (`docker.yml`). |
| `scripts/dev/` | Worktree helpers, main's CI status, the conventions check. |

## System diagram

```mermaid
flowchart LR
  MTA["MTA GTFS-Realtime<br/>subway alerts feed"] -- "protobuf over HTTPS,<br/>cached 30 s" --> Edge
  subgraph Edge["server (Docker) or worker (Cloudflare)"]
    Core["nyctraincal-core<br/>parse, convert, write .ics"]
  end
  Edge -- ".ics per line" --> Cal["Calendar apps<br/>Google, Apple, Outlook"]
  Edge -- "alerts.json + static files" --> Page["The page in web/"]
```

## Data flow

1. A request arrives for a line's calendar or alerts JSON.
2. The edge (server or Worker) gets the feed bytes: from its cache if the
   last fetch is under 30 seconds old (`FEED_CACHE_SECONDS`), else from the
   MTA (`MTA_ALERTS_URL`). One cached fetch serves every line.
3. `Feed::parse(bytes, now)` in core decodes the protobuf and converts each
   alert into `CalendarEvent`s, once for all lines.
4. Core filters the events for the line and returns either iCalendar text
   (`calendar_for`) or the upcoming events (`upcoming_for`), which the edge
   serializes as JSON.
5. The edge adds headers (content type, `Cache-Control`) and responds.

Calendar apps poll the `.ics` URL on their own schedule; Google can take
hours. Nothing is pushed.

## Layers

- **core** (`crates/core`): domain logic. Depends on no other crate here,
  on no runtime, and does no I/O. Takes bytes and `now`, returns values.
- **edges** (`crates/server`, `crates/worker`): fetch, cache, route,
  headers. Each depends on core, never on the other.
- **site** (`web/`): talks to the edges only through the public routes.

Imports point down only: edges to core. Logic both edges need goes into
core, so the two targets cannot drift.

## Routes

Both edges serve the same routes with the same responses.

| Route | Server | Worker |
| --- | --- | --- |
| `GET /api/calendars/train/{line}[.ics]` | handler | Worker first |
| `GET /api/lines/{line}/alerts.json` | handler | Worker first |
| `GET /analytics.js` | handler (empty without `GTAG_ID`) | Worker first |
| `GET /healthz` | handler | Worker first |
| `GET /trains/{line}` | serves `index.html` | asset fallback to `index.html` |
| everything else | files from `web/` | static assets |

The server embeds `web/` into release builds (debug builds read it from
disk). The Worker serves `web/` through the `ASSETS` binding and runs its own
code only for the routes marked "Worker first" (`run_worker_first` in
`wrangler.toml`).

## Representations

Each thing has one shape per layer and one conversion per boundary.

| Shape | Where | Converted by |
| --- | --- | --- |
| Feed bytes (protobuf) | edge cache | `Feed::parse` |
| Generated `FeedMessage` | core only, never exported | `alerts.rs` |
| `CalendarEvent` | core | `ics.rs` (iCalendar), serde (the alerts JSON) |
| `Line` | parsed from the URL at the edge | `Line`'s `FromStr` (`UnknownLine` on failure) |

## Shared mechanisms

| Concern | Module |
| --- | --- |
| Alert to event rules | `crates/core/src/alerts.rs` |
| iCalendar output | `crates/core/src/ics.rs` |
| Line names and route matching | `crates/core/src/line.rs` |
| Feed URL and cache time | `MTA_ALERTS_URL`, `FEED_CACHE_SECONDS` in `crates/core/src/lib.rs` |
| Feed fetch and cache | `crates/server/src/mta.rs` (in-memory), `crates/worker/src/mta.rs` (Cache API) |
| Theme tokens and line colors | `web/app.css` |

## Identity and access

None. There are no accounts and no user data. Every route is public and
read-only. Analytics is optional and off unless `GTAG_ID` is set.

## Constraints to know before changing things

- Subscription URLs live in people's calendars for years. Never rename or
  remove a route; add new ones.
- Core must keep building for `wasm32-unknown-unknown`: no I/O, threads,
  clocks or native-only crates in it.
- The alert type (planned work, delays and so on) comes from the MTA's
  Mercury proto2 extensions, which is why the protos are compiled with
  rust-protobuf (docs/DECISIONS.md).
- The MTA may change the feed at any time. A change in the feed shows up
  as a golden diff when a new fixture is saved.
