# Deploying NYC Train Cal

Two targets serve the same routes. Production uses Docker; the Worker is
ready but not deployed. Run one of them for a domain, not both.

## Environments

- Local: `npm --prefix live ci && npm --prefix live run build`, then
  `cargo run -p nyctraincal-server --bin nyctraincal` on
  http://localhost:3000. The Docker image and the Worker's build command
  build the live map themselves.
- Production: https://nyctraincal.com, the Docker image on the owner's VPS
  behind Caddy, which terminates TLS.

No staging. The only data the service keeps is the usage counts behind
`/statsz` (a JSON file on a volume), so a bad deploy is fixed by rolling
back (below).

## Secrets

| Name | What | Where it is set |
| --- | --- | --- |
| `GTAG_ID` | Google Analytics id. Optional; unset means no analytics. Not secret, but kept out of the repo. | The server's environment (compose file), or `[vars]` in `crates/worker/wrangler.toml` |
| Cloudflare login | Only for a Worker deploy | `npx wrangler login` on the machine that deploys |

The MTA feed needs no key. The image publish uses the workflow's own
`GITHUB_TOKEN`; there are no repository secrets.

## Docker image

`.github/workflows/docker.yml` builds the root `Dockerfile` and pushes to
`ghcr.io/thekeenant/nyctraincal.com` (a fork publishes to its own
`ghcr.io/<owner>/<repo>`). Tags:

| Tag | When |
| --- | --- |
| `latest` | every push to `main` that passes CI |
| `sha-<short sha>` | every build; use it to pin or roll back |
| `X.Y.Z`, `X.Y`, `vX.Y.Z` | a release tag `vX.Y.Z` (CONTRIBUTING.md) |

Each image carries build provenance and an SBOM.

## Docker on a VPS

`compose.yaml` on the server:

```yaml
services:
  nyctraincal:
    image: ghcr.io/thekeenant/nyctraincal.com:latest
    restart: unless-stopped
    environment:
      PORT: "3000"
      GTAG_ID: ""   # optional
      # Proxies whose client-IP headers are trusted for rate limiting. The
      # default (loopback and private ranges) fits Caddy on the same Docker
      # network. Use "none" if the container is published directly.
      # TRUSTED_PROXIES: "172.16.0.0/12"
      # The image already sets USAGE_FILE=/data/usage.json.
    volumes:
      - nyctraincal-data:/data   # usage counts for /statsz
    networks: [web]

volumes:
  nyctraincal-data:

networks:
  web:
    external: true   # the network Caddy is on
```

Caddyfile:

```
nyctraincal.com {
	encode zstd gzip
	reverse_proxy nyctraincal:3000
}

www.nyctraincal.com {
	redir https://nyctraincal.com{uri} permanent
}
```

Keep serving any host name that was ever public (for example with the same
`reverse_proxy` block) rather than redirecting it: subscription URLs live in
people's calendars for years, and not every calendar app follows redirects.

### Rolling out an update

Merging to `main` deploys. Once every CI job passes, CI publishes `latest`, and
Watchtower on the server looks for a new image every 5 minutes and swaps the
container. So merge only what may go live now.

To skip the wait, run on the server:

```bash
docker compose pull nyctraincal
docker compose up -d nyctraincal
```

Then check:

```bash
curl -fsS https://nyctraincal.com/healthz
curl -fsS https://nyctraincal.com/api/calendars/train/A.ics | head -5
curl -fsS https://nyctraincal.com/api/lines/A/alerts.json | head -c 300
scripts/dev/main-ci.sh
```

The container stops cleanly on SIGTERM, so `up -d` swaps it with a moment of
downtime at most. Calendar apps retry on their next refresh.

### Rolling back

Point the compose file at the last good image and restart:

```yaml
    image: ghcr.io/thekeenant/nyctraincal.com:sha-1a2b3c4   # or :0.3.0
```

```bash
docker compose up -d nyctraincal
```

Then fix `main` and set the image back to `latest`. While it is pinned,
merges do not go live.

## Cloudflare Workers

The Worker serves the API from Rust compiled to wasm32 and `web/` as static
assets. Everything is in `crates/worker`.

One-time setup:

1. The domain's zone must be on the Cloudflare account.
2. Give the host a proxied (orange cloud) DNS record. If nothing else serves
   it, an `AAAA` record to `100::` works.
3. In `crates/worker/wrangler.toml`, uncomment `routes` and set the pattern
   (`nyctraincal.com/*`) and `zone_name`. Set `GTAG_ID` under `[vars]` if
   wanted.
4. `cargo install worker-build --locked`, then in `crates/worker`:
   `npm ci` and `npx wrangler login`.

Deploy (the build runs `worker-build --release` first):

```bash
cd crates/worker
npx wrangler deploy
```

Check with the same `curl` commands as above. Test locally first with
`npx wrangler dev`.

Rolling back: `npx wrangler rollback` returns to the previous version. To
leave Workers entirely, remove the route (or the DNS record's proxy) and
point DNS back at the VPS.

Switching production from Docker to Workers is a DNS change: deploy the
Worker with its route, then move the DNS record to proxied. Keep the VPS
running until the Worker answers every check.

## Versions

One version for all crates, in `[workspace.package]` in the root
`Cargo.toml`, released with cargo-release as `vX.Y.Z` (CONTRIBUTING.md).
Nothing else is versioned: the site ships inside the image or the Worker.

## Monitoring

- `GET /healthz` for an uptime probe.
- `GET /statsz` for usage: calendar devices and fetches per line and day,
  saved to `USAGE_FILE` every minute and on shutdown. The server only.
- Server logs go to stdout (`docker compose logs nyctraincal`); set
  `RUST_LOG` to change the level. Worker logs: `npx wrangler tail`.
- Problems are filed as GitHub issues.
