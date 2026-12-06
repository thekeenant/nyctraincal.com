//! Saves the live MTA alerts feed as a test fixture:
//! `cargo run -p nyctraincal-server --bin fetch-fixture`.
//!
//! The file lands in `crates/core/tests/fixtures/subway-alerts-<date>.pb`.
//! Regenerate the goldens from it and review every change before committing.

use std::path::Path;

use anyhow::{Context, bail};
use chrono::Utc;
use nyctraincal_core::{Feed, MTA_ALERTS_URL};
use tracing::info;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_target(false).init();

    info!(url = MTA_ALERTS_URL, "fetching");
    let response = reqwest::get(MTA_ALERTS_URL)
        .await
        .context("requesting the feed")?;
    let status = response.status();
    if !status.is_success() {
        bail!("the MTA answered with status {status}");
    }
    let bytes = response.bytes().await.context("reading the feed")?;

    let now = Utc::now();
    let feed = Feed::parse(&bytes, now).context("the response is not a valid feed")?;
    info!(events = feed.events().len(), "parsed");

    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/tests/fixtures");
    let path = fixtures.join(format!("subway-alerts-{}.pb", now.format("%Y-%m-%d")));
    std::fs::write(&path, &bytes).with_context(|| format!("writing {}", path.display()))?;
    info!(path = %path.display(), bytes = bytes.len(), "saved");
    Ok(())
}
