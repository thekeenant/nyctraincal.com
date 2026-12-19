//! The HTTP routes. Same contract as the Docker server in `crates/server`.

use chrono::{DateTime, Utc};
use nyctraincal_core::Line;
use nyctraincal_core::pages::{self, Page};
use worker::{Date, Headers, Request, Response, Result, RouteContext, Router, console_error};

use crate::{analytics, mta};

/// How long browsers and CDNs may keep a calendar or alert list.
const API_CACHE_CONTROL: &str = "public, max-age=60";
const SCRIPT_CACHE_CONTROL: &str = "public, max-age=3600";
/// Most alerts one JSON response lists.
const MAX_ALERTS: usize = 100;
/// Train positions go stale fast; the page polls about this often.
const TRAINS_CACHE_CONTROL: &str = "public, max-age=15";
/// Pages and the sitemap may be kept but are checked before each use, as on
/// the server, so a deploy shows at once.
const PAGE_CACHE_CONTROL: &str = "public, no-cache";

pub(crate) fn router() -> Router<'static, ()> {
    Router::new()
        .get_async("/api/calendars/train/:line", calendar)
        .get_async("/api/lines/:line/alerts.json", alerts)
        .get_async("/api/trains.json", trains)
        .get("/analytics.js", analytics_script)
        .get("/healthz", |_, _| Response::ok("ok"))
        .get_async("/", |req, ctx| page(req, ctx, Page::Home))
        .get_async("/index.html", |req, ctx| page(req, ctx, Page::Home))
        .get_async("/trains/:line", train_page)
        .get_async("/live", |req, ctx| page(req, ctx, Page::Live))
        .get_async("/live.html", |req, ctx| page(req, ctx, Page::Live))
        .get("/sitemap.xml", |_, _| {
            with_headers(
                Response::ok(pages::sitemap())?,
                "application/xml; charset=utf-8",
                PAGE_CACHE_CONTROL,
            )
        })
        .or_else_any_method_async("/api/*rest", |_, _| async {
            Response::error("Not found", 404)
        })
        .or_else_any_method_async("/*rest", assets)
}

async fn calendar(_req: Request, ctx: RouteContext<()>) -> Result<Response> {
    let Some(line) = parse_line(&ctx) else {
        return Response::error("Unknown line", 404);
    };
    let now = now()?;
    let feed = match mta::feed(now).await {
        Ok(feed) => feed,
        Err(failure) => return upstream_failure(&failure),
    };
    with_headers(
        Response::ok(feed.calendar_for(line))?,
        "text/calendar; charset=utf-8",
        API_CACHE_CONTROL,
    )
}

async fn alerts(_req: Request, ctx: RouteContext<()>) -> Result<Response> {
    let Some(line) = parse_line(&ctx) else {
        return Response::error("Unknown line", 404);
    };
    let now = now()?;
    let feed = match mta::feed(now).await {
        Ok(feed) => feed,
        Err(failure) => return upstream_failure(&failure),
    };
    let mut events = feed.upcoming_for(line, now);
    events.truncate(MAX_ALERTS);
    with_headers(
        Response::from_json(&events)?,
        "application/json",
        API_CACHE_CONTROL,
    )
}

async fn trains(_req: Request, _ctx: RouteContext<()>) -> Result<Response> {
    match mta::trains(now()?).await {
        Ok(live) => with_headers(
            Response::from_json(&live)?,
            "application/json",
            TRAINS_CACHE_CONTROL,
        ),
        Err(failure) => {
            console_error!("{failure}");
            Response::error("Could not reach the MTA train feeds", 502)
        }
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "the Router fixes the handler signature"
)]
fn analytics_script(_req: Request, ctx: RouteContext<()>) -> Result<Response> {
    // An unset var serves the empty script, the same as an empty one.
    let gtag_id = ctx
        .env
        .var("GTAG_ID")
        .map(|var| var.to_string())
        .unwrap_or_default();
    with_headers(
        Response::ok(analytics::script(&gtag_id))?,
        "application/javascript; charset=utf-8",
        SCRIPT_CACHE_CONTROL,
    )
}

/// The calendar page for a line, with the line's own head; unknown lines
/// 404, as on the server.
async fn train_page(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    let Some(line) = parse_line(&ctx) else {
        return Response::error("Not found", 404);
    };
    page(req, ctx, Page::Line(line)).await
}

/// A page from the assets with `page`'s own head written in, the same
/// rewrite the server does. The assets answer `/` with `index.html` and
/// `/live` with `live.html`; asking for the `.html` name gets a redirect.
async fn page(req: Request, ctx: RouteContext<()>, page: Page) -> Result<Response> {
    let mut url = req.url()?;
    url.set_path(match page {
        Page::Home | Page::Line(_) => "/",
        Page::Live => "/live",
    });
    url.set_query(None);
    let mut asset = ctx
        .env
        .assets("ASSETS")?
        .fetch(url.to_string(), None)
        .await?;
    if asset.status_code() != 200 {
        return Ok(asset);
    }
    let html = pages::render(&asset.text().await?, page);
    with_headers(
        Response::ok(html)?,
        "text/html; charset=utf-8",
        PAGE_CACHE_CONTROL,
    )
}

/// The Worker only runs first for the paths in `run_worker_first`, so this is
/// a fallback for anything the router reaches without a route of its own.
async fn assets(req: Request, ctx: RouteContext<()>) -> Result<Response> {
    ctx.env.assets("ASSETS")?.fetch_request(req).await
}

fn parse_line(ctx: &RouteContext<()>) -> Option<Line> {
    ctx.param("line")?.parse().ok()
}

fn upstream_failure(failure: &mta::FeedFailure) -> Result<Response> {
    console_error!("{failure}");
    Response::error("Could not reach the MTA alerts feed", 502)
}

fn with_headers(response: Response, content_type: &str, cache_control: &str) -> Result<Response> {
    let headers = Headers::new();
    headers.set("Content-Type", content_type)?;
    headers.set("Cache-Control", cache_control)?;
    Ok(response.with_headers(headers))
}

/// The Workers clock, which only advances across I/O; close enough for
/// deciding which alerts have ended.
fn now() -> Result<DateTime<Utc>> {
    let millis = i64::try_from(Date::now().as_millis())
        .map_err(|_| worker::Error::RustError("clock out of range".into()))?;
    DateTime::from_timestamp_millis(millis)
        .ok_or_else(|| worker::Error::RustError("clock out of range".into()))
}
