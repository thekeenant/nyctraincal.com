//! The Cloudflare Workers deploy target. Static files come from the `ASSETS`
//! binding; the Worker runs first only for the API, the pages, the sitemap,
//! `/analytics.js` and `/healthz` (see `wrangler.toml`).

mod analytics;
mod mta;
mod routes;

use worker::{Context, Env, Request, Response, Result, event};

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    routes::router().run(req, env).await
}
