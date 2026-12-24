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
| `web/` | The static site: the calendar page (`index.html`, `app.css`, `app.js`) and the live map page (`live.html`, `live.css`, `subway-map.json`, `ridership.json`). `web/build/` holds the built live map script; it is gitignored. |
| `live/` | The live map's source: strict TypeScript, built by Vite into `web/build/live.js`, with Vitest tests beside each module. `live/src/backdrop/` builds `web/build/home-backdrop.js`, the calendar page's live map backdrop, from the same drawing code. |
| `Dockerfile` | Builds the server image. |
| `.github/workflows/` | CI (`ci.yml`) and the image publish (`docker.yml`). |
| `scripts/dev/` | The check and merge commands, worktree helpers, main's CI status. |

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

## Live trains

1. `/live` loads `subway-map.json` once: each track shape's points and the
   distance along it of every stop, in meters from a point in Manhattan.
   `cargo run -p nyctraincal-server --bin build-subway-map -- <gtfs folder>
   <boroughs.geojson> <water.geojson> <parks.geojson>...` rebuilds it from
   the MTA's static subway GTFS when shapes change. The water (rivers,
   bays, the ocean and lakes, with the faint shoreline drawn along its
   edge) is the Census Bureau's TIGER areal hydrography from TIGERweb,
   merged and cut to a box around the city. The parks are NYC Parks'
   properties (https://data.cityofnewyork.us/resource/enfh-gkve.geojson)
   plus the few parks the city does not run, from OpenStreetMap, cut to
   NYC Open Data's shoreline-clipped borough boundaries
   (https://data.cityofnewyork.us/resource/gthc-hcne.geojson) and out of
   the water. The binary's doc comment has the exact downloads.
2. Every 15 seconds the page calls `GET /api/trains.json`. The edge fetches
   the eight MTA trip feeds (each cached 30 seconds, like the alerts feed),
   and `live_trains(feeds, now)` in core lists every train that has a
   vehicle: route, direction, shape id, next stop, predicted arrival, and
   whether it is stopped. A feed that fails only hides its lines.
3. The page (`live/src/`) places each train on its shape between its last
   and next stop by its arrival time, and draws it every frame over the
   lines, which are drawn once per view. The walkers are made up; they keep
   off the lines and only get on and off trains that have stopped, and each
   car keeps count of the riders it carries.
4. How many walkers a station and a train get follows real ridership:
   `ridership.json` holds each map station's average entries per hour on a
   weekday, Saturday and Sunday, from the MTA's hourly counts for 2021 to
   2025, a factor per month, and an estimate of riders per car.
   `cargo run -p nyctraincal-server --bin build-ridership -- <gtfs folder>`
   rebuilds it (its doc comment has the method), and
   `live/src/ridership.ts` looks it up by New York time. The crowd sizes
   each platform and fills each new train from it at the shared clock's
   hour, and the station and train cards say the hour's numbers; until it
   loads, the made-up counts stand in.
5. The layer button can put a real map under the lines: OpenFreeMap's
   streets or New York State's aerial photos (docs/DECISIONS.md). MapLibre
   GL JS draws it, loaded as its own chunk only when one is picked, with
   its camera set from the page's view every frame
   (`live/src/map-camera.ts`). Its tiles come straight from those
   providers to the browser; the edges are not involved.

## Layers

- **core** (`crates/core`): domain logic. Depends on no other crate here,
  on no runtime, and does no I/O. Takes bytes and `now`, returns values.
- **edges** (`crates/server`, `crates/worker`): fetch, cache, route,
  headers. Each depends on core, never on the other.
- **site** (`web/`, built partly from `live/`): talks to the edges only
  through the public routes.

Imports point down only: edges to core. Logic both edges need goes into
core, so the two targets cannot drift.

## Routes

Both edges serve the same routes with the same responses, except `/statsz`.

| Route | Server | Worker |
| --- | --- | --- |
| `GET /api/calendars/train/{line}[.ics]` | handler | Worker first |
| `GET /api/lines/{line}/alerts.json` | handler | Worker first |
| `GET /analytics.js` | handler (empty without `GTAG_ID`) | Worker first |
| `GET /api/trains.json` | handler | Worker first |
| `GET /healthz` | handler | Worker first |
| `GET /statsz` | usage counts page | not served (no storage) |
| `GET /`, `/index.html` | `index.html` with the home page's head | Worker first, same |
| `GET /trains/{line}` | `index.html` with the line's own head | Worker first, same |
| `GET /live`, `/live.html` | `live.html` with its head | Worker first, same |
| `GET /sitemap.xml` | handler | Worker first |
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
| Page titles, descriptions, canonical URLs, share cards, JSON-LD, sitemap | `crates/core/src/pages.rs` |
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
