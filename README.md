# NYC Train Cal

Service alerts for each New York City subway line, as a calendar you can
subscribe to. Planned work, reroutes and delays show up as events in Google
Calendar, Apple Calendar or Outlook, next to the rest of your week.

Live at https://nyctraincal.com.

It reads the MTA's public GTFS-Realtime subway alerts feed (no API key
needed) and serves one iCalendar (`.ics`) feed per line, plus a small page
to pick a line, subscribe and preview its upcoming alerts.

## Subscribe

Open https://nyctraincal.com, pick your line and choose Google, Apple,
Outlook or Copy link. Or add a calendar by URL in any calendar app:

```
https://nyctraincal.com/api/calendars/train/Q.ics
```

Calendar apps refresh subscriptions on their own schedule. Google can take
hours to show a new alert. The server caches the MTA feed for 30 seconds.

## Run it locally

You need Rust via rustup (`rust-toolchain.toml` pins the version) and
Node (`.nvmrc` pins the major) for the live map.

```bash
npm --prefix live ci && npm --prefix live run build
```

```bash
cargo run -p nyctraincal-server --bin nyctraincal
```

`npm --prefix live run watch` rebuilds the live map as you edit it.

Then open http://localhost:3000. Settings, all optional:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. |
| `GTAG_ID` | unset | Google Analytics id. Unset means no analytics. |
| `TRUSTED_PROXIES` | loopback and private ranges | Comma-separated IPs or CIDRs of reverse proxies whose `CF-Connecting-IP`, `X-Real-IP` or `X-Forwarded-For` headers are believed for rate limiting. `none` trusts no one; use it when the server is exposed directly. |

## API

| Route | Returns |
| --- | --- |
| `GET /api/calendars/train/{line}.ics` | The line's alerts as iCalendar. The `.ics` is optional. |
| `GET /api/lines/{line}/alerts.json` | The line's upcoming alerts as JSON, for the page. |
| `GET /trains/{line}` | The page, opened on that line. |
| `GET /analytics.js` | The analytics loader, empty without `GTAG_ID`. |
| `GET /api/trains.json` | Every subway train running now, with its next stop and predicted arrival. |
| `GET /live` | A hand-drawn map of the trains running now (idea and look copied from [@tessaburyy on TikTok](https://www.tiktok.com/@tessaburyy)). |
| `GET /healthz` | `200` when the server is up. |

Everything else is the static site in `web/`.

## Deploy

Two targets serve the same routes. Pick one.

- **Docker** (default): run `ghcr.io/thekeenant/nyctraincal.com` behind any
  reverse proxy. CI publishes the image, once its checks pass, on every push to `main` and every
  release tag.
- **Cloudflare Workers**: `crates/worker` builds the same service with
  workers-rs and serves `web/` as static assets. Deploy with
  `npx wrangler deploy` in `crates/worker`.

Step by step, with rollback: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Docs

- [Architecture](docs/ARCHITECTURE.md): crates, data flow, caching.
- [Decisions](docs/DECISIONS.md): why it is built this way.
- [Deployment](docs/DEPLOYMENT.md): Docker on a server, or Cloudflare Workers.
- [Testing](docs/TESTING.md): the checks and the golden calendars.
- [Design](docs/DESIGN.md): how the page looks and reads.
- [Contributing](CONTRIBUTING.md): setup, commit messages, releases.

## License

MIT. See [LICENSE](LICENSE).

Alert data comes from the MTA. This project is not affiliated with the MTA.
