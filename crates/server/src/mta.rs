//! Fetching the MTA alerts feed, with one cached copy shared by every line.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use moka::future::Cache;
use nyctraincal_core::{FEED_CACHE_SECONDS, MTA_ALERTS_URL};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// Where the raw feed bytes come from: the MTA in production, a fixture in tests.
pub(crate) trait FeedSource: Send + Sync + 'static {
    fn fetch(&self) -> impl Future<Output = Result<Bytes, FetchError>> + Send;
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum FetchError {
    #[error("request to the MTA failed: {0}")]
    Request(#[from] reqwest::Error),
    #[error("the MTA answered with status {0}")]
    Status(reqwest::StatusCode),
}

/// Fetches the live feed over HTTPS.
pub(crate) struct MtaFeed {
    client: reqwest::Client,
}

impl MtaFeed {
    pub(crate) fn new() -> Result<Self, FetchError> {
        let client = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent(concat!("nyctraincal/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Self { client })
    }
}

impl FeedSource for MtaFeed {
    async fn fetch(&self) -> Result<Bytes, FetchError> {
        let response = self.client.get(MTA_ALERTS_URL).send().await?;
        let status = response.status();
        if !status.is_success() {
            return Err(FetchError::Status(status));
        }
        Ok(response.bytes().await?)
    }
}

/// Keeps the last successful fetch for [`FEED_CACHE_SECONDS`]. The bytes are
/// cached rather than parsed calendars so every line shares one upstream call;
/// concurrent misses wait on the same fetch. Failures are not cached.
pub(crate) struct CachedFeed<S> {
    source: S,
    cache: Cache<(), Bytes>,
}

impl<S: FeedSource> CachedFeed<S> {
    pub(crate) fn new(source: S) -> Self {
        let cache = Cache::builder()
            .max_capacity(1)
            .time_to_live(Duration::from_secs(u64::from(FEED_CACHE_SECONDS)))
            .build();
        Self { source, cache }
    }

    /// The feed bytes, and whether they came from the cache.
    pub(crate) async fn bytes(&self) -> Result<(Bytes, CacheStatus), Arc<FetchError>> {
        let entry = self
            .cache
            .entry(())
            .or_try_insert_with(self.source.fetch())
            .await?;
        let status = if entry.is_fresh() {
            CacheStatus::Miss
        } else {
            CacheStatus::Hit
        };
        Ok((entry.into_value(), status))
    }
}

/// Whether a request was served from the cached feed or caused a fetch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CacheStatus {
    Hit,
    Miss,
}

impl CacheStatus {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            CacheStatus::Hit => "hit",
            CacheStatus::Miss => "miss",
        }
    }
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    struct Fixed;

    impl FeedSource for Fixed {
        async fn fetch(&self) -> std::result::Result<Bytes, FetchError> {
            Ok(Bytes::from_static(b"feed"))
        }
    }

    #[gtest]
    #[tokio::test]
    async fn first_read_misses_and_the_next_hits() {
        let feed = CachedFeed::new(Fixed);
        let (_, first) = feed.bytes().await.unwrap();
        let (bytes, second) = feed.bytes().await.unwrap();
        expect_that!(first, eq(CacheStatus::Miss));
        expect_that!(second, eq(CacheStatus::Hit));
        expect_that!(bytes, eq(&Bytes::from_static(b"feed")));
    }
}
