//! HTTP handlers and the router.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH, REFERRER_POLICY, USER_AGENT,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::Utc;
use governor::middleware::NoOpMiddleware;
use nyctraincal_core::pages::{self, Page};
use nyctraincal_core::{Feed, Line, MTA_ALERTS_URL, MTA_TRIP_FEED_URLS, live_trains};
use tower::ServiceBuilder;
use tower::limit::ConcurrencyLimitLayer;
use tower_governor::GovernorLayer;
use tower_governor::governor::{GovernorConfig, GovernorConfigBuilder};
use tracing::{error, info};

use crate::assets::{self, Asset};
use crate::client_ip::{self, ClientIpKeyExtractor, TrustedProxies};
use crate::config::GtagId;
use crate::mta::{CachedFeed, FeedSource};
use crate::statsz;
use crate::usage::{Client, Usage};

/// Feeds change slowly and the server caches them for 30 seconds anyway.
const FEED_CACHE_CONTROL: &str = "public, max-age=60";
/// Train positions go stale fast; the page polls about this often.
const TRAINS_CACHE_CONTROL: &str = "public, max-age=15";
const ANALYTICS_CACHE_CONTROL: &str = "public, max-age=3600";
/// The site's own files may be kept but must be checked with us before each
/// use (a short 304 when unchanged), so a deploy shows at once. Without
/// this, Cloudflare kept scripts and styles for four hours after a deploy.
const ASSET_CACHE_CONTROL: &str = "public, no-cache";
const MAX_ALERTS: usize = 100;
const MAX_CONCURRENT_API_REQUESTS: usize = 50;

/// Per-client limits on the API routes: about 10 requests a second, bursts of
/// 20. The client is found through trusted proxies (see `client_ip`).
pub(crate) type RateLimit = GovernorConfig<ClientIpKeyExtractor, NoOpMiddleware>;

pub(crate) fn rate_limit(trusted_proxies: TrustedProxies) -> Option<RateLimit> {
    GovernorConfigBuilder::default()
        .key_extractor(ClientIpKeyExtractor::new(trusted_proxies))
        .per_millisecond(100)
        .burst_size(20)
        .finish()
}

pub(crate) struct AppState<S> {
    feed: Arc<CachedFeed<S>>,
    analytics_js: Arc<str>,
    usage: Arc<Usage>,
    /// For the client IP behind each counted device (see `usage`).
    trusted_proxies: Arc<TrustedProxies>,
}

// A derive would require `S: Clone`; only the Arcs are cloned.
impl<S> Clone for AppState<S> {
    fn clone(&self) -> Self {
        Self {
            feed: Arc::clone(&self.feed),
            analytics_js: Arc::clone(&self.analytics_js),
            usage: Arc::clone(&self.usage),
            trusted_proxies: Arc::clone(&self.trusted_proxies),
        }
    }
}

impl<S: FeedSource> AppState<S> {
    pub(crate) fn new(
        source: S,
        gtag_id: Option<&GtagId>,
        usage: Arc<Usage>,
        trusted_proxies: TrustedProxies,
    ) -> Self {
        Self {
            feed: Arc::new(CachedFeed::new(source)),
            analytics_js: gtag_id.map(analytics_js).unwrap_or_default().into(),
            usage,
            trusted_proxies: Arc::new(trusted_proxies),
        }
    }
}

/// Loads gtag.js and configures it. Served as a file rather than inlined so
/// the HTML stays the same with and without analytics.
fn analytics_js(id: &GtagId) -> String {
    format!(
        "(function () {{
  var script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id={id}';
  document.head.appendChild(script);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () {{ window.dataLayer.push(arguments); }};
  window.gtag('js', new Date());
  window.gtag('config', '{id}');
}})();
"
    )
}

pub(crate) fn router<S: FeedSource>(state: AppState<S>, rate_limit: Arc<RateLimit>) -> Router {
    let api = Router::new()
        .route("/api/calendars/train/{line}", get(calendar::<S>))
        .route("/api/lines/{line}/alerts.json", get(alerts::<S>))
        .route("/api/trains.json", get(trains::<S>))
        .layer(
            ServiceBuilder::new()
                .layer(GovernorLayer::new(rate_limit))
                .layer(ConcurrencyLimitLayer::new(MAX_CONCURRENT_API_REQUESTS)),
        );

    Router::new()
        .route("/analytics.js", get(analytics::<S>))
        .route("/healthz", get(healthz))
        .route("/statsz", get(statsz_page::<S>))
        .route("/trains/{line}", get(train_page))
        .route("/live", get(live_page))
        .route("/sitemap.xml", get(sitemap))
        .merge(api)
        .fallback(get(static_file))
        .with_state(state)
}

/// Every failure a handler can return, mapped to a status and plain copy here.
#[derive(Debug)]
enum ApiError {
    UnknownLine,
    Upstream,
    UpstreamTrains,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            ApiError::UnknownLine => (StatusCode::NOT_FOUND, "Unknown subway line.\n"),
            ApiError::Upstream => (
                StatusCode::BAD_GATEWAY,
                "Could not load MTA alerts. Try again in a minute.\n",
            ),
            ApiError::UpstreamTrains => (
                StatusCode::BAD_GATEWAY,
                "Could not load MTA train positions. Try again in a minute.\n",
            ),
        }
        .into_response()
    }
}

fn parse_line(input: &str) -> Result<Line, ApiError> {
    input.parse().map_err(|_| ApiError::UnknownLine)
}

/// Which feed route a request hit, for the request log.
#[derive(Debug, Clone, Copy)]
enum FeedRoute {
    Ics,
    AlertsJson,
}

impl FeedRoute {
    const fn as_str(self) -> &'static str {
        match self {
            FeedRoute::Ics => "ics",
            FeedRoute::AlertsJson => "alerts_json",
        }
    }
}

const MAX_LOGGED_USER_AGENT_CHARS: usize = 120;

/// The User-Agent for the request log, so the owner can see which calendar
/// services poll the feeds. Truncated; `-` when missing. No IP is logged.
fn user_agent(headers: &HeaderMap) -> String {
    match headers.get(USER_AGENT) {
        Some(value) => String::from_utf8_lossy(value.as_bytes())
            .chars()
            .take(MAX_LOGGED_USER_AGENT_CHARS)
            .collect(),
        None => "-".to_owned(),
    }
}

/// Loads the feed, counts the request (see `usage`) and writes the one log
/// line per feed request.
async fn load_feed<S: FeedSource>(
    state: &AppState<S>,
    line: Line,
    route: FeedRoute,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<Feed, ApiError> {
    let (bytes, cache) = state.feed.bytes(MTA_ALERTS_URL).await.map_err(|err| {
        error!(error = %err, "fetching the MTA feed failed");
        ApiError::Upstream
    })?;
    info!(
        line = line.as_str(),
        route = route.as_str(),
        cache = cache.as_str(),
        user_agent = user_agent(headers),
        "feed request"
    );
    let agent = user_agent(headers);
    let client = match route {
        FeedRoute::Ics => Client::of_calendar(&agent),
        FeedRoute::AlertsJson => Client::Preview,
    };
    let ip: IpAddr = client_ip::client_ip(peer.ip(), headers, &state.trusted_proxies);
    state
        .usage
        .record(Utc::now().date_naive(), line, client, ip, &agent);
    Feed::parse(&bytes, Utc::now()).map_err(|err| {
        error!(error = %err, "parsing the MTA feed failed");
        ApiError::Upstream
    })
}

async fn calendar<S: FeedSource>(
    State(state): State<AppState<S>>,
    Path(line): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let line = parse_line(&line)?;
    let feed = load_feed(&state, line, FeedRoute::Ics, peer, &headers).await?;
    Ok((
        [
            (CONTENT_TYPE, "text/calendar; charset=utf-8"),
            (CACHE_CONTROL, FEED_CACHE_CONTROL),
        ],
        feed.calendar_for(line),
    )
        .into_response())
}

async fn alerts<S: FeedSource>(
    State(state): State<AppState<S>>,
    Path(line): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let line = parse_line(&line)?;
    let feed = load_feed(&state, line, FeedRoute::AlertsJson, peer, &headers).await?;
    let events: Vec<_> = feed
        .upcoming_for(line, Utc::now())
        .into_iter()
        .take(MAX_ALERTS)
        .collect();
    Ok(([(CACHE_CONTROL, FEED_CACHE_CONTROL)], Json(events)).into_response())
}

/// Every running train. The eight feeds are fetched together; a feed that
/// fails only hides its lines, so the map stays useful when one is down.
async fn trains<S: FeedSource>(State(state): State<AppState<S>>) -> Result<Response, ApiError> {
    let mut fetches = tokio::task::JoinSet::new();
    for url in MTA_TRIP_FEED_URLS {
        let feed = Arc::clone(&state.feed);
        fetches.spawn(async move { (url, feed.bytes(url).await) });
    }
    let mut feeds = Vec::with_capacity(MTA_TRIP_FEED_URLS.len());
    while let Some(joined) = fetches.join_next().await {
        match joined {
            Ok((_, Ok((bytes, _)))) => feeds.push(bytes),
            Ok((url, Err(err))) => error!(url, error = %err, "fetching an MTA trip feed failed"),
            Err(err) => error!(error = %err, "an MTA trip feed fetch did not finish"),
        }
    }
    if feeds.is_empty() {
        return Err(ApiError::UpstreamTrains);
    }
    let slices: Vec<&[u8]> = feeds.iter().map(AsRef::as_ref).collect();
    let live = live_trains(&slices, Utc::now()).map_err(|err| {
        error!(error = %err, "parsing an MTA trip feed failed");
        ApiError::UpstreamTrains
    })?;
    info!(
        trains = live.trains.len(),
        feeds = feeds.len(),
        "trains request"
    );
    Ok(([(CACHE_CONTROL, TRAINS_CACHE_CONTROL)], Json(live)).into_response())
}

async fn analytics<S: FeedSource>(State(state): State<AppState<S>>) -> Response {
    (
        [
            (CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (CACHE_CONTROL, ANALYTICS_CACHE_CONTROL),
        ],
        state.analytics_js.to_string(),
    )
        .into_response()
}

/// The usage counts. Not cached: they change with every fetch.
async fn statsz_page<S: FeedSource>(State(state): State<AppState<S>>) -> Response {
    (
        [
            (CONTENT_TYPE, "text/html; charset=utf-8"),
            (CACHE_CONTROL, "no-store"),
        ],
        statsz::page(&state.usage, Utc::now().date_naive()),
    )
        .into_response()
}

async fn healthz() -> &'static str {
    "ok"
}

/// The single-page app handles `/trains/{line}` itself, with the line's own
/// head written in by the server; unknown lines 404 here.
async fn train_page(Path(line): Path<String>, request: HeaderMap) -> Response {
    match parse_line(&line) {
        Ok(line) => page_response(Page::Line(line), &request),
        Err(_) => not_found(),
    }
}

async fn live_page(request: HeaderMap) -> Response {
    page_response(Page::Live, &request)
}

async fn sitemap() -> Response {
    (
        [
            (CONTENT_TYPE, "application/xml; charset=utf-8"),
            (CACHE_CONTROL, ASSET_CACHE_CONTROL),
        ],
        pages::sitemap(),
    )
        .into_response()
}

async fn static_file(uri: Uri, request: HeaderMap) -> Response {
    match uri.path().trim_start_matches('/') {
        "" | "index.html" => page_response(Page::Home, &request),
        "live.html" => page_response(Page::Live, &request),
        path if path.ends_with('/') => asset_response(&format!("{path}index.html"), &request),
        path => asset_response(path, &request),
    }
}

fn page_response(page: Page, request: &HeaderMap) -> Response {
    match assets::page(page) {
        Some(asset) => serve(asset, request),
        None => not_found(),
    }
}

fn asset_response(path: &str, request: &HeaderMap) -> Response {
    match assets::get(path) {
        Some(asset) => serve(asset, request),
        None => not_found(),
    }
}

fn serve(asset: Asset, request: &HeaderMap) -> Response {
    let etag = match asset.etag.as_deref().map(HeaderValue::from_str) {
        None => None,
        Some(Ok(value)) => Some(value),
        Some(Err(_)) => {
            error!(etag = asset.etag, "invalid entity tag");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let unchanged = etag.as_ref().is_some_and(|etag| {
        request
            .get_all(IF_NONE_MATCH)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .any(|tag| {
                let tag = tag.trim();
                tag == "*" || tag.trim_start_matches("W/").as_bytes() == etag.as_bytes()
            })
    });
    let mut cached = HeaderMap::new();
    cached.insert(CACHE_CONTROL, HeaderValue::from_static(ASSET_CACHE_CONTROL));
    if let Some(etag) = etag {
        cached.insert(ETAG, etag);
    }
    if unchanged {
        return (StatusCode::NOT_MODIFIED, cached).into_response();
    }
    let is_html = asset.is_html();
    let Ok(content_type) = HeaderValue::from_str(&asset.content_type) else {
        error!(content_type = asset.content_type, "invalid content type");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let mut response = (cached, [(CONTENT_TYPE, content_type)], asset.body).into_response();
    let headers = response.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    if is_html {
        headers.insert(
            REFERRER_POLICY,
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        );
    }
    response
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not found.\n").into_response()
}

#[cfg(test)]
mod tests {
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::body::{Body, to_bytes};
    use axum::extract::ConnectInfo;
    use axum::http::Request;
    use bytes::Bytes;
    use googletest::prelude::*;
    use tower::ServiceExt;

    use super::*;
    use crate::mta::FetchError;

    const FIXTURE: &[u8] = include_bytes!("../../core/tests/fixtures/subway-alerts-2025-12-15.pb");
    const ACE_FIXTURE: &[u8] =
        include_bytes!("../../core/tests/fixtures/subway-trips-ace-2026-12-18.pb");
    const EXPECTED_A: &str = include_str!("../../core/tests/fixtures/expected/A.ics");

    /// Serves the saved feed and counts how often it was asked.
    #[derive(Default)]
    struct FixtureFeed {
        fetches: Arc<AtomicUsize>,
    }

    /// The saved alerts and A, C, E feeds. The other trip feeds are down, so
    /// the trains route also shows it copes with a partial outage.
    impl FeedSource for FixtureFeed {
        async fn fetch(&self, url: &'static str) -> std::result::Result<Bytes, FetchError> {
            self.fetches.fetch_add(1, Ordering::SeqCst);
            match url {
                MTA_ALERTS_URL => Ok(Bytes::from_static(FIXTURE)),
                url if url.ends_with("gtfs-ace") => Ok(Bytes::from_static(ACE_FIXTURE)),
                _ => Err(FetchError::Status(reqwest::StatusCode::SERVICE_UNAVAILABLE)),
            }
        }
    }

    struct DownFeed;

    impl FeedSource for DownFeed {
        async fn fetch(&self, _url: &'static str) -> std::result::Result<Bytes, FetchError> {
            Err(FetchError::Status(reqwest::StatusCode::SERVICE_UNAVAILABLE))
        }
    }

    fn app<S: FeedSource>(source: S, gtag_id: Option<&str>) -> Router {
        let gtag_id = gtag_id.map(|id| id.parse().unwrap());
        let rate_limit = Arc::new(rate_limit(TrustedProxies::default()).unwrap());
        let usage = Arc::new(Usage::default());
        router(
            AppState::new(source, gtag_id.as_ref(), usage, TrustedProxies::default()),
            rate_limit,
        )
    }

    struct Reply {
        status: StatusCode,
        content_type: String,
        cache_control: String,
        body: String,
    }

    async fn get(app: Router, path: &str) -> Reply {
        get_from(app, path, PUBLIC_PEER, None).await
    }

    const PUBLIC_PEER: [u8; 4] = [203, 0, 113, 10];
    const CADDY_PEER: [u8; 4] = [172, 18, 0, 2];

    /// A request from `peer` (which a real socket provides), optionally
    /// claiming to be for `client` through `CF-Connecting-IP`.
    async fn get_from(app: Router, path: &str, peer: [u8; 4], client: Option<&str>) -> Reply {
        let mut request = Request::get(path);
        if let Some(client) = client {
            request = request.header("cf-connecting-ip", client);
        }
        let mut request = request.body(Body::empty()).unwrap();
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from((peer, 4000))));
        let response = app.oneshot(request).await.unwrap();
        let header = |name| {
            response
                .headers()
                .get(name)
                .map(|value: &HeaderValue| value.to_str().unwrap().to_owned())
                .unwrap_or_default()
        };
        let status = response.status();
        let content_type = header(CONTENT_TYPE);
        let cache_control = header(CACHE_CONTROL);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        Reply {
            status,
            content_type,
            cache_control,
            body: String::from_utf8(body.to_vec()).unwrap(),
        }
    }

    #[gtest]
    #[tokio::test]
    async fn calendar_matches_the_golden_file() {
        let reply = get(
            app(FixtureFeed::default(), None),
            "/api/calendars/train/A.ics",
        )
        .await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.content_type, eq("text/calendar; charset=utf-8"));
        expect_that!(reply.cache_control, eq("public, max-age=60"));
        expect_true!(reply.body == EXPECTED_A, "body differs from expected/A.ics");
    }

    #[gtest]
    #[tokio::test]
    async fn calendar_accepts_lowercase_and_no_suffix() {
        let lowercase = get(
            app(FixtureFeed::default(), None),
            "/api/calendars/train/a.ics",
        )
        .await;
        expect_that!(lowercase.status, eq(StatusCode::OK));
        expect_true!(lowercase.body == EXPECTED_A);
        let bare = get(app(FixtureFeed::default(), None), "/api/calendars/train/A").await;
        expect_true!(bare.body == EXPECTED_A);
    }

    #[gtest]
    #[tokio::test]
    async fn statsz_counts_calendar_devices_behind_the_proxy() {
        let app = app(FixtureFeed::default(), None);
        for client in ["198.51.100.7", "198.51.100.7", "198.51.100.8"] {
            get_from(
                app.clone(),
                "/api/calendars/train/E.ics",
                CADDY_PEER,
                Some(client),
            )
            .await;
        }
        let reply = get(app, "/statsz").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.cache_control, eq("no-store"));
        expect_that!(
            reply.body,
            contains_substring(
                "<tr><td>E</td><td>0</td><td></td><td>0</td><td>2</td><td>0</td></tr>"
            )
        );
    }

    #[gtest]
    #[tokio::test]
    async fn unknown_line_is_not_found() {
        let reply = get(
            app(FixtureFeed::default(), None),
            "/api/calendars/train/X.ics",
        )
        .await;
        expect_that!(reply.status, eq(StatusCode::NOT_FOUND));
        expect_that!(reply.body, contains_substring("Unknown subway line"));
        let alerts = get(
            app(FixtureFeed::default(), None),
            "/api/lines/X/alerts.json",
        )
        .await;
        expect_that!(alerts.status, eq(StatusCode::NOT_FOUND));
    }

    #[gtest]
    #[tokio::test]
    async fn alerts_json_is_an_array() {
        let reply = get(
            app(FixtureFeed::default(), None),
            "/api/lines/A/alerts.json",
        )
        .await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.content_type, eq("application/json"));
        expect_that!(reply.cache_control, eq("public, max-age=60"));
        let json: serde_json::Value = serde_json::from_str(&reply.body).unwrap();
        expect_true!(json.is_array(), "not an array: {}", reply.body);
        expect_that!(json.as_array().unwrap().len(), le(MAX_ALERTS));
    }

    #[gtest]
    #[tokio::test]
    async fn upstream_failure_is_bad_gateway_without_details() {
        for path in ["/api/calendars/train/A.ics", "/api/lines/A/alerts.json"] {
            let reply = get(app(DownFeed, None), path).await;
            expect_that!(reply.status, eq(StatusCode::BAD_GATEWAY), "{path}");
            expect_that!(reply.body, not(contains_substring("503")), "{path}");
        }
    }

    #[gtest]
    #[tokio::test]
    async fn lines_share_one_cached_fetch() {
        let source = FixtureFeed::default();
        let fetches = Arc::clone(&source.fetches);
        let app = app(source, None);
        let first = get(app.clone(), "/api/calendars/train/A.ics").await;
        let second = get(app, "/api/lines/7/alerts.json").await;
        expect_that!(first.status, eq(StatusCode::OK));
        expect_that!(second.status, eq(StatusCode::OK));
        expect_that!(fetches.load(Ordering::SeqCst), eq(1));
    }

    #[gtest]
    #[tokio::test]
    async fn analytics_is_empty_without_a_gtag_id() {
        let reply = get(app(FixtureFeed::default(), None), "/analytics.js").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(
            reply.content_type,
            eq("application/javascript; charset=utf-8")
        );
        expect_that!(reply.cache_control, eq("public, max-age=3600"));
        expect_that!(reply.body, eq(""));
    }

    #[gtest]
    #[tokio::test]
    async fn analytics_loads_gtag_for_the_configured_id() {
        let reply = get(
            app(FixtureFeed::default(), Some("G-TEST123")),
            "/analytics.js",
        )
        .await;
        expect_that!(
            reply.body,
            contains_substring("googletagmanager.com/gtag/js?id=G-TEST123")
        );
        expect_that!(reply.body, contains_substring("'config', 'G-TEST123'"));
    }

    #[gtest]
    #[tokio::test]
    async fn healthz_is_ok() {
        let reply = get(app(FixtureFeed::default(), None), "/healthz").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.body, eq("ok"));
    }

    #[gtest]
    #[tokio::test]
    async fn index_and_train_pages_serve_the_app() {
        for path in ["/", "/index.html", "/trains/A", "/trains/si"] {
            let reply = get(app(FixtureFeed::default(), None), path).await;
            expect_that!(reply.status, eq(StatusCode::OK), "{path}");
            expect_that!(reply.content_type, eq("text/html; charset=utf-8"), "{path}");
        }
    }

    #[gtest]
    #[tokio::test]
    async fn each_page_has_its_own_title_and_canonical() {
        for (path, title, canonical) in [
            (
                "/",
                "NYC subway service alerts in your calendar | NYC Train Cal",
                "https://nyctraincal.com/",
            ),
            (
                "/index.html",
                "NYC subway service alerts in your calendar | NYC Train Cal",
                "https://nyctraincal.com/",
            ),
            (
                "/trains/A",
                "A train service alerts calendar | NYC Train Cal",
                "https://nyctraincal.com/trains/A",
            ),
            (
                "/trains/si",
                "Staten Island Railway service alerts calendar | NYC Train Cal",
                "https://nyctraincal.com/trains/SI",
            ),
            (
                "/live",
                "Live NYC subway map | NYC Train Cal",
                "https://nyctraincal.com/live",
            ),
        ] {
            let reply = get(app(FixtureFeed::default(), None), path).await;
            expect_that!(
                reply.body,
                contains_substring(format!("<title>{title}</title>")),
                "{path}"
            );
            expect_that!(
                reply.body,
                contains_substring(format!("<link rel=\"canonical\" href=\"{canonical}\">")),
                "{path}"
            );
            expect_that!(reply.body.matches("<title>").count(), eq(1), "{path}");
        }
    }

    #[gtest]
    #[tokio::test]
    async fn sitemap_lists_every_page() {
        let reply = get(app(FixtureFeed::default(), None), "/sitemap.xml").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.content_type, eq("application/xml; charset=utf-8"));
        expect_that!(reply.body, eq(&pages::sitemap()));
        expect_that!(
            reply.body,
            contains_substring("<loc>https://nyctraincal.com/trains/7</loc>")
        );
    }

    #[gtest]
    #[tokio::test]
    async fn robots_txt_points_to_the_sitemap_and_keeps_calendars_out() {
        let reply = get(app(FixtureFeed::default(), None), "/robots.txt").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.content_type, eq("text/plain; charset=utf-8"));
        expect_that!(
            reply.body,
            contains_substring("Sitemap: https://nyctraincal.com/sitemap.xml")
        );
        expect_that!(reply.body, contains_substring("Disallow: /api/calendars/"));
        // Google renders the pages with the alerts and trains JSON, so those
        // must stay crawlable.
        expect_that!(reply.body, not(contains_substring("Disallow: /api/\n")));
    }

    #[gtest]
    #[tokio::test]
    async fn site_files_are_checked_before_each_use() {
        for path in ["/", "/live", "/app.css", "/trains/A"] {
            let reply = get(app(FixtureFeed::default(), None), path).await;
            expect_that!(reply.cache_control, eq(ASSET_CACHE_CONTROL), "{path}");
        }
    }

    #[gtest]
    #[tokio::test]
    async fn an_unchanged_site_file_is_not_sent_again() {
        let send = |tag: Option<String>| {
            let mut request = Request::get("/app.css");
            if let Some(tag) = tag {
                request = request.header(IF_NONE_MATCH, tag);
            }
            let mut request = request.body(Body::empty()).unwrap();
            request
                .extensions_mut()
                .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))));
            app(FixtureFeed::default(), None).oneshot(request)
        };
        let first = send(None).await.unwrap();
        let tag = first
            .headers()
            .get(ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        expect_that!(first.status(), eq(StatusCode::OK));
        let again = send(Some(format!("W/{tag}"))).await.unwrap();
        expect_that!(again.status(), eq(StatusCode::NOT_MODIFIED));
        let other = send(Some("\"0000\"".to_owned())).await.unwrap();
        expect_that!(other.status(), eq(StatusCode::OK));
    }

    #[gtest]
    #[tokio::test]
    async fn html_has_security_headers() {
        let mut request = Request::get("/").body(Body::empty()).unwrap();
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))));
        let response = app(FixtureFeed::default(), None)
            .oneshot(request)
            .await
            .unwrap();
        expect_that!(
            response.headers().get(X_CONTENT_TYPE_OPTIONS),
            some(eq(&HeaderValue::from_static("nosniff")))
        );
        expect_that!(
            response.headers().get(REFERRER_POLICY),
            some(eq(&HeaderValue::from_static(
                "strict-origin-when-cross-origin"
            )))
        );
    }

    /// Sends more than the burst allowance, each request claiming a
    /// different client, and returns how many were rate limited.
    async fn limited_count(peer: [u8; 4]) -> usize {
        let app = app(FixtureFeed::default(), None);
        let mut limited = 0;
        // An unknown line still passes through the limiter but answers in
        // microseconds, so the burst runs out before any slot refills.
        for n in 0..40 {
            let client = format!("198.51.100.{n}");
            let reply = get_from(app.clone(), "/api/calendars/train/X", peer, Some(&client)).await;
            if reply.status == StatusCode::TOO_MANY_REQUESTS {
                limited += 1;
            }
        }
        limited
    }

    #[gtest]
    #[tokio::test]
    async fn clients_behind_a_trusted_proxy_are_limited_separately() {
        expect_that!(limited_count(CADDY_PEER).await, eq(0));
    }

    #[gtest]
    #[tokio::test]
    async fn an_untrusted_peer_cannot_dodge_the_limit_with_headers() {
        expect_that!(limited_count(PUBLIC_PEER).await, gt(0));
    }

    #[gtest]
    fn user_agent_is_truncated_or_a_dash() {
        let mut headers = HeaderMap::new();
        expect_that!(user_agent(&headers), eq("-"));
        headers.insert(
            USER_AGENT,
            HeaderValue::from_static("Google-Calendar-Importer"),
        );
        expect_that!(user_agent(&headers), eq("Google-Calendar-Importer"));
        let long = "x".repeat(300);
        headers.insert(USER_AGENT, HeaderValue::from_str(&long).unwrap());
        expect_that!(user_agent(&headers).len(), eq(MAX_LOGGED_USER_AGENT_CHARS));
    }

    #[gtest]
    #[tokio::test]
    async fn unknown_paths_are_not_found() {
        for path in ["/trains/X", "/nope.css", "/api/unknown", "/../Cargo.toml"] {
            let reply = get(app(FixtureFeed::default(), None), path).await;
            expect_that!(reply.status, eq(StatusCode::NOT_FOUND), "{path}");
        }
    }

    #[gtest]
    #[tokio::test]
    async fn trains_lists_running_trains_from_the_trip_feeds() {
        let reply = get(app(FixtureFeed::default(), None), "/api/trains.json").await;
        expect_that!(reply.status, eq(StatusCode::OK));
        expect_that!(reply.content_type, eq("application/json"));
        expect_that!(reply.cache_control, eq("public, max-age=15"));
        let body: serde_json::Value = serde_json::from_str(&reply.body).unwrap();
        let trains = body["trains"].as_array().unwrap();
        expect_that!(trains.len(), gt(20));
        expect_that!(body["generatedAt"].as_i64(), some(gt(0)));
        expect_that!(
            trains[0]["direction"].as_str(),
            some(any![eq("N"), eq("S")])
        );
        expect_that!(
            trains[0]["motion"].as_str(),
            some(any![eq("stopped"), eq("moving")])
        );
    }

    #[gtest]
    #[tokio::test]
    async fn trains_is_a_bad_gateway_when_every_feed_is_down() {
        let reply = get(app(DownFeed, None), "/api/trains.json").await;
        expect_that!(reply.status, eq(StatusCode::BAD_GATEWAY));
    }
}
