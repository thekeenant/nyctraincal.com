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

- **Usage counts in a JSON file, server only** (2026-12-19, #26). The server
  counts feed fetches per day, line and client (Apple, Google, Outlook,
  other calendar, page preview), and distinct devices from a hash of client
  IP and User-Agent with a random salt per day. The salt and hashes are
  dropped when the day ends, so no IP is stored and past days keep only
  counts. It is saved to `USAGE_FILE` every minute and shown at `/statsz`,
  open to anyone, since it holds only totals. Why: calendar apps fetch the
  feeds directly, so Google Analytics never sees subscribers, and the
  request log is lost on each restart. A JSON file of a few kilobytes a day
  needs no database. The Worker does not serve `/statsz`: it has no storage,
  and it is not deployed. Google fetches each feed once for all its users,
  so Google counts show only which lines have a subscriber.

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

- **The live map is strict TypeScript with a Vite build** (2026-12-18). The
  owner's rule, from github.com/thekeenant/bootstrap: front-end code is
  TypeScript or Rust, not plain JavaScript. `live/` follows bootstrap's
  TypeScript setup (strict tsconfig, typescript-eslint strictTypeChecked,
  Prettier, Vitest) and builds one ES module into `web/build/live.js`,
  which is gitignored; the Docker image, the Worker's build command and CI
  build it. Rust compiled to wasm was weighed and not chosen: the per-frame
  logic (placing about 570 trains and 60 walkers) takes well under a
  millisecond, and the cost is drawing, which wasm would do through the
  same canvas calls. If drawing gets slow again the next step is WebGL,
  which TypeScript reaches the same way. TypeScript is pinned to 6.0
  because typescript-eslint supports up to 6.0. This replaces "no build
  step" in site rule 1 for the live map; the calendar page's `app.js`
  moves to TypeScript separately.

- **The live map draws lines once per view and moves only trains and
  people** (2026-12-18). The owner asked for a smooth, steady drawing, not
  a stop-motion shake. Bends are fixed to the ground in meters, so they
  keep their shape as the map zooms, smaller bends on top, also in meters. Each color is one path and one
  stroke, which is what makes a redraw after zooming fast.

- **Zoomed in, the live map's lines are ropes that trains carry** (2026-12-18).
  The owner asked for the look and feel of the reference drawing, studied
  frame by frame: a train is its line where it is, with paper between its
  cars and every line under it gone; lines are elastic, so a train drags
  lines it crosses and they spring back; cars are about twice the line's
  width. Once a line is 4 px wide, each track is a string of nodes 8 m
  apart on damped springs (`live/src/ropes.ts`), drawn every frame
  (`live/src/ink.ts`) and cut at each train's outline, so lines end exactly
  at trains at the frame rate. Routes on one drawn line (N, Q, R and W) are
  grouped: their trains space out, and opposing trains move to their right
  to pass. Zoomed out the cached drawing stays, since there trains are too
  small to move lines.

- **The live map's parks come from NYC Parks, topped up from
  OpenStreetMap** (2026-12-18). NYC Open Data's Parks Properties
  (https://data.cityofnewyork.us/resource/enfh-gkve.geojson) covers every
  park the city runs, but not the waterfront and state parks run by others:
  Hudson River Park, Domino Park, Gantry Plaza, Marsha P. Johnson and
  Shirley Chisholm State Parks and more; NYC's planimetric open space layer
  (y6ja-fw4f) has the same gap. Those few come from OpenStreetMap by id,
  through Nominatim's lookup (one request, GeoJSON out), and the page
  credits OpenStreetMap as its license (ODbL) asks. Pieces under 10,000
  square meters (about 2.5 acres) and highway verges, medians, cemeteries
  and lots are left out, which keeps playgrounds and triangles off the map
  and the parks to about 127 KB of `subway-map.json`. Sources:
  https://www.openstreetmap.org/copyright and
  https://nominatim.org/release-docs/latest/api/Lookup/.

- **The calendar page shows the live map as a backdrop** (2026-12-18). The
  owner asked for a sneak preview of `/live` on the home page, as the
  background of a big part of the screen, without distracting from picking
  a line. A full-width band behind the title draws real trains around Times
  Sq-42 St with the same code as `/live` (lines, ropes, trains, pencil), as
  a second Vite entry, `web/build/home-backdrop.js`; the code the two pages
  share goes in hashed chunks under `web/build/chunks/`. The band has no
  people, cards or gestures, only a "See the live map" link. It loads after
  the page's `load` event and an idle callback, so first paint and the
  line picker never wait on it or on `subway-map.json`; it draws only while
  on screen with the tab in front, and draws a still frame for reduced
  motion. It is faded (`--backdrop-alpha`) under a wash of `--bg`, and the
  hero text carries a soft `--bg` halo. Measured on screenshots at 390 and
  1440 wide, the muted lede keeps 5:1 or better against 99% of the band
  under it in both themes, before the halo.
  Speed (2026-12-18): the first version built the whole network and ran
  every train, which Lighthouse on a throttled phone scored at about 64 on
  `/` (37 s of total blocking time). The backdrop now builds only the track
  within 3 km by 2.2 km of Times Sq, one shape per route variant that runs
  the same there (216 shapes become about 67), follows only trains heading
  for a stop on that track, draws at most 30 frames a second at one canvas
  pixel per CSS pixel, and loads only once the band is on screen. That put
  `/` back at 99 to 100.

- **Real maps under the live map: OpenFreeMap streets, NYS aerial photos**
  (2026-12-18). The owner asked for a toggle to "a real openstreet map
  background", with options "kinda like google maps". `/live` has a layer
  button in the corner with three choices: Paper (the hand-drawn map, the
  default), Streets and Satellite. The choice is kept in `localStorage`.
  - Streets: OpenFreeMap's hosted vector tiles, `positron` in light theme
    and `dark` in dark theme, drawn by MapLibre GL JS. OpenFreeMap is free
    with no key, no account, no request limit and no cookies, and allows
    commercial use (https://openfreemap.org/,
    https://openfreemap.org/tos/). Its credit is required:
    "OpenFreeMap © OpenMapTiles © OpenStreetMap contributors"
    (https://openfreemap.org/#attribution), shown along the map's bottom
    edge while Streets is on. Alternatives: OpenStreetMap's own raster
    tiles (raster only, and the OSM Foundation's tile usage policy limits
    third-party use, https://operations.osmfoundation.org/policies/tiles/),
    MapTiler, Stadia, Mapbox (keys and accounts, paid past a free tier).
  - Satellite: New York State ITS's 2024 orthoimagery
    (https://orthos.its.ny.gov/arcgis/rest/services/wms/2024/MapServer),
    about 30 cm a pixel citywide, as cached Web Mercator tiles with CORS,
    over USGS The National Map's imagery (public domain, to zoom 16) where
    the state's flight stops. The state says the imagery is "available at
    no cost" and that "web services are also available for use in GIS
    software or map applications" (https://gis.ny.gov/orthoimagery-faqs,
    https://gis.ny.gov/orthoimagery); USGS map services are public domain
    with no usage restrictions
    (https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map).
    The state publishes no formal license text; if one is wanted in
    writing, nysgis@its.ny.gov is the contact. Rejected: Esri World
    Imagery (its terms need an ArcGIS account and key outside ArcGIS),
    NYC's own tiles (moved behind a developer portal that needs sign-up).
  - MapLibre GL JS 5 is installed from npm and bundled by Vite, as its own
    chunk (about 305 KB gzipped) loaded only when Streets or Satellite is
    picked: Paper loads no map library and no tiles. It never takes input;
    our gestures drive it. Alternatives: Leaflet with raster tiles (no
    vector streets in dark theme without a paid style), drawing the vector
    tiles ourselves (far more code).
  - Alignment: our map is in meters on a flat projection from 40.73,
    -73.95; MapLibre draws Web Mercator. Each frame the view moves,
    `live/src/map-camera.ts` turns the view's middle back into latitude
    and longitude exactly, sets the zoom so north and south match, and
    stretches the map east and west by the rest (0.5% to 0.9% across the
    system; left out, the edges of a desktop screen drift by about 6 px).
    Measured against MapLibre's own projection, points across the screen
    land within 0.01 px at street zoom and 0.6 px zoomed all the way out,
    at Times Sq, Atlantic Av, Flushing, Coney Island and the Bronx.
    MapLibre draws in the same frame (`redraw()`), so it never trails a
    pan or a followed train.
  - With a real map on, our paper, water, shoreline and parks are hidden, and the
    lanes that put lines sharing a street side by side close up, so every
    line runs on its own street; lines that share one draw over each
    other, as their tracks do.

## Search and sharing

- **Each page's head is written by the edges, from core** (2026-12-18).
  The calendar page is one HTML file for every line, so before this every
  `/trains/{line}` page told Google its canonical URL was the home page
  (Lighthouse on production flagged it) and shared the home page's title.
  `crates/core/src/pages.rs` now owns every page's title, description,
  canonical URL, Open Graph and Twitter card tags and JSON-LD, and
  `pages::render` swaps them in between the `<!-- page head -->` markers
  when the server or the Worker serves a page. The files in `web/` keep
  their own page's block (kept equal by `crates/core/tests/page_heads.rs`,
  refreshed with `UPDATE_GOLDENS=1`), so they read right when served as is.
  The Worker now runs first for the pages and `/sitemap.xml` to do the same
  rewrite; it still does not stamp `?v=` links, as before. Google says a
  page's canonical and title should be in the HTML it is served, not
  changed later by script, so `app.js` only sets the same titles when the
  reader picks a line. Sources:
  https://developers.google.com/search/docs/appearance/title-link,
  https://developers.google.com/search/docs/appearance/snippet,
  https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls,
  https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics.
- **Titles and copy use the words riders search for** (2026-12-18). The
  owner asked for the best SEO possible, keywords included. Titles lead with
  what the page is and end with the site's name, as Google suggests: "A
  train service alerts calendar | NYC Train Cal", "Live NYC subway map |
  NYC Train Cal". A line is "A train" (what riders say and search) and the
  copy says delays as well as planned work, since every MTA alert, delays
  included, goes into the calendars. No `<meta name="keywords">`: Google
  ignores it. On a line page the line's name is the page's `h1`, since the
  home page's `h1` is hidden there.
- **Structured data: `WebSite` and `WebApplication` on the home page,
  `BreadcrumbList` on the others** (2026-12-18). Google reads the site's
  name from `WebSite` on the home page only. `WebApplication` says what the
  site is and that it is free; it earns no rich result without ratings,
  which the site does not have and should not invent. Source:
  https://developers.google.com/search/docs/appearance/site-names.
- **The sitemap is generated, with no `lastmod`** (2026-12-18).
  `/sitemap.xml` lists the home page, every line and `/live` from
  `Line::ALL`, so a new line is listed without anyone remembering to. Google
  ignores `priority` and `changefreq` and uses `lastmod` only when it is
  accurate; the pages change with the feed, so there is no honest date to
  give. `robots.txt` points to it. Source:
  https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap.
- **robots.txt keeps only the calendar files out** (2026-12-18). It used to
  disallow all of `/api/`, which also kept Google from the alerts JSON and
  `trains.json` it needs to render the line pages and the live map (Google
  renders with the page's own requests, and robots.txt applies to them).
  Now only `/api/calendars/` is disallowed. Source:
  https://developers.google.com/search/docs/crawling-indexing/robots/intro.
- **Share images are screenshots of the live map with a card** (2026-12-18).
  `web/share-calendar.jpg` (home and line pages) and `web/share-live.jpg`
  (`/live`), 1200 by 630 as Open Graph previews expect, JPEG at quality 85
  for about 100 KB each. Made by screenshotting `/live` at 1200 by 630
  (zoomed out three steps, card and controls hidden) with Playwright, then
  laying a card from `app.css` over it and screenshotting again. Remake
  them the same way if the map's look changes.
- **No origin compression; Cloudflare compresses** (2026-12-18).
  Production responses reach browsers as zstd from Cloudflare (checked with
  `curl`), so the server does not compress; a local Lighthouse run flags
  "text compression" for that reason only.

- **The live map's water is the Census Bureau's TIGER hydrography, and the
  parks are cut to the shore** (2026-12-18). The owner found it hard to see
  where the land is, and saw park green past the shoreline. The water
  (rivers, bays, the ocean and lakes) comes from the TIGER areal
  hydrography, through TIGERweb's query service as GeoJSON, for a box
  around the city: it covers New Jersey, Westchester and Nassau shores as
  well as the city's, in one consistent dataset, and is public domain.
  NYC's shoreline-clipped borough boundaries only cover the city, so water
  drawn as "outside the boroughs" would flood New Jersey; OpenStreetMap's
  water polygons are built for the whole planet (a download near 1 GB) and
  would need assembling. The builder merges the pieces, cuts them to the
  box, drops ponds and islands under 50,000 square meters (they do not
  read at map zoom; Liberty Island just stays) and simplifies to 20 m: the
  water is soft shading, not a street map. Its rings are stored as a first
  point and then steps, which gzip packs to about half; only the water, so
  the other layers keep their format. The page has to load fast on phones,
  and the whole file stays near 140 KB gzipped (122 KB before the water):
  at 10 m and plain points the water alone was 96 KB gzipped. The parks
  are cut to the borough land, reach up to 25 m out over the real water,
  and are then cut out of the water as drawn, all in the builder: no green
  lies on drawn water and none stops short of a simplified shore. The page
  draws the faint shoreline along the water's own edge so line and
  shading agree; the borough outlines it drew before (25 m, from another
  dataset, so off from the water by up to tens of meters) are dropped from
  the file. Polygon union, intersection, difference and buffer come from
  the `geo` crate, in the builder only. Sources:
  https://www.census.gov/programs-surveys/geography/guidance/tiger-data-products-guide.html
  and https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Hydro/MapServer/1.

- **The live map's crowds can follow real ridership, 2021 to 2025**
  (2026-12-18). The owner asked for dots at stations and on trains in
  proportion to real average ridership over the past five years. The
  source is the MTA's hourly entry counts by station complex on NY Open
  Data: "MTA Subway Hourly Ridership: 2020-2024"
  (https://data.ny.gov/d/wujg-7c2s) for 2021 to 2024 and "Beginning 2025"
  (https://data.ny.gov/d/5wq4-mkjj) for 2025, the last five full years
  (2026 is not over). Complexes map to the map's GTFS stop ids through "MTA
  Subway Stations" (https://data.ny.gov/d/39hk-dx4f), which covers all 496
  map stations. The MTA publishes it under the OPEN-NY Terms of Use
  (https://data.ny.gov/dataset/OPEN-NY-Terms-Of-Use/77gx-ii52), with
  attribution to the MTA (https://www.mta.info/open-data). `build-ridership` asks Socrata for
  sums by complex, day of week and hour (SoQL `$group`), one query a month
  (a year at once times out),
  instead of downloading the billion raw rows, and divides by the number of
  such days. A complex shared by several map stations is split evenly
  among them. The Staten Island Railway takes fares only at St George and
  Tompkinsville, so its other 19 stops have no count; half of St George's
  count (riders who boarded elsewhere and paid on the way out) is spread
  evenly over them. Each station's 72 hourly averages (weekday, Saturday, Sunday)
  are one character each on a 64-step log scale (about 17% a step), which
  keeps `web/ridership.json` at 42 KB; plain numbers were about 125 KB.
  Five Decembers are in the data, so the file also has a factor per month
  and day type, each year's month over that year's average, averaged over
  the years so the post-2020 recovery does not read as a season.
  `live/src/ridership.ts` looks it all up by New York time through `Intl`
  (DST included). 2021 ran at about 59% of 2025, so the five-year average
  is about 16% under 2025; the map only uses the counts relative to the
  busiest hour, so that does not change the picture.
  Wired in the same day: a platform keeps round(40 * sqrt(busyness))
  people and gains sqrt(busyness) a second, and a new train seats 1 to
  round(1 + 7 * systemFactor) riders a car (8 seats), all at the shared
  clock's hour so everyone sees the same crowd. The square root keeps
  ordinary stops visible next to Midtown; a phone's view of Midtown wants
  about 590 people at 8am and 80 at 3am, under the 1,200 drawn at once.
  The station card gives the hour's five-year average for the whole
  complex, rounded to two figures; Staten Island stops, whose count is an
  estimated share, get no line. The train card's riders per car is an
  estimate: the hour's entries riding 25 minutes each, over the cars the
  static GTFS schedule runs then at typical train lengths (about 27 at 8am
  on a December weekday, 2 at 3am).
