//! Fetching the MTA alerts feed, shared through the Cache API so every line
//! and every request in a colo reuse one upstream fetch per
//! [`FEED_CACHE_SECONDS`].

use chrono::{DateTime, Utc};
use nyctraincal_core::{FEED_CACHE_SECONDS, Feed, MTA_ALERTS_URL};
use worker::{Cache, Fetch, Headers, Response, Url, console_error};

/// Why the feed could not be produced. The route maps every variant to a 502.
#[derive(Debug)]
pub(crate) enum FeedFailure {
    Fetch(worker::Error),
    Status(u16),
    Parse(nyctraincal_core::FeedError),
}

impl std::fmt::Display for FeedFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FeedFailure::Fetch(error) => write!(f, "fetching the MTA feed failed: {error}"),
            FeedFailure::Status(status) => write!(f, "the MTA feed returned HTTP {status}"),
            FeedFailure::Parse(error) => write!(f, "{error}"),
        }
    }
}

/// The current feed, parsed. `now` stands in for missing timestamps.
pub(crate) async fn feed(now: DateTime<Utc>) -> Result<Feed, FeedFailure> {
    let bytes = feed_bytes().await?;
    Feed::parse(&bytes, now).map_err(FeedFailure::Parse)
}

async fn feed_bytes() -> Result<Vec<u8>, FeedFailure> {
    let cache = Cache::default();

    // A cache error only costs an extra upstream fetch, so log it and go on.
    match cache.get(MTA_ALERTS_URL, false).await {
        Ok(Some(mut cached)) => match cached.bytes().await {
            Ok(bytes) => return Ok(bytes),
            Err(error) => console_error!("reading the cached MTA feed failed: {error}"),
        },
        Ok(None) => {}
        Err(error) => console_error!("reading the feed cache failed: {error}"),
    }

    let bytes = fetch_upstream().await?;
    if let Err(error) = store(&cache, bytes.clone()).await {
        console_error!("caching the MTA feed failed: {error}");
    }
    Ok(bytes)
}

async fn fetch_upstream() -> Result<Vec<u8>, FeedFailure> {
    let url = Url::parse(MTA_ALERTS_URL).map_err(|error| FeedFailure::Fetch(error.into()))?;
    let mut response = Fetch::Url(url).send().await.map_err(FeedFailure::Fetch)?;
    let status = response.status_code();
    if !(200..300).contains(&status) {
        return Err(FeedFailure::Status(status));
    }
    response.bytes().await.map_err(FeedFailure::Fetch)
}

async fn store(cache: &Cache, bytes: Vec<u8>) -> worker::Result<()> {
    let headers = Headers::new();
    headers.set(
        "Cache-Control",
        &format!("public, max-age={FEED_CACHE_SECONDS}"),
    )?;
    let response = Response::from_bytes(bytes)?.with_headers(headers);
    cache.put(MTA_ALERTS_URL, response).await
}
