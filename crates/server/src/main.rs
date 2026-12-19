//! The nyctraincal.com server: calendar feeds, alert JSON and the static site.

mod assets;
mod client_ip;
mod config;
mod mta;
mod routes;
mod statsz;
mod usage;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use tracing::info;
use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::mta::MtaFeed;
use crate::routes::AppState;
use crate::usage::Usage;

/// How often the rate limiter forgets clients it has not seen recently.
const RATE_LIMIT_CLEANUP_INTERVAL: Duration = Duration::from_secs(60);
/// How often the usage counts are written to `USAGE_FILE`; at most this much
/// is lost if the server is killed rather than stopped.
const USAGE_SAVE_INTERVAL: Duration = Duration::from_secs(60);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config = Config::from_env()?;
    let source = MtaFeed::new().context("building the HTTP client")?;
    let usage = Arc::new(Usage::load(config.usage_file.clone()).context("loading usage counts")?);
    let state = AppState::new(
        source,
        config.gtag_id.as_ref(),
        Arc::clone(&usage),
        config.trusted_proxies.clone(),
    );
    if usage.file().is_some() {
        let saved = Arc::clone(&usage);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(USAGE_SAVE_INTERVAL);
            interval.tick().await;
            loop {
                interval.tick().await;
                save(&saved).await;
            }
        });
    }
    let rate_limit = Arc::new(
        routes::rate_limit(config.trusted_proxies.clone()).context("building the rate limiter")?,
    );

    let limiter = Arc::clone(&rate_limit);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(RATE_LIMIT_CLEANUP_INTERVAL);
        loop {
            interval.tick().await;
            limiter.limiter().retain_recent();
        }
    });

    let app = routes::router(state, rate_limit);
    let address = SocketAddr::from(([0, 0, 0, 0], config.port));
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .with_context(|| format!("binding {address}"))?;
    info!(
        %address,
        analytics = config.gtag_id.is_some(),
        usage_file = ?config.usage_file,
        "listening"
    );

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .context("serving")?;
    save(&usage).await;
    info!("stopped");
    Ok(())
}

/// Writes the usage counts off the async threads; a failure is logged and the
/// next save tries again.
async fn save(usage: &Arc<Usage>) {
    let usage = Arc::clone(usage);
    match tokio::task::spawn_blocking(move || usage.save()).await {
        Ok(Ok(())) => {}
        Ok(Err(err)) => tracing::error!(error = %err, "saving usage counts failed"),
        Err(err) => tracing::error!(error = %err, "saving usage counts did not finish"),
    }
}

/// Resolves on ctrl-c or SIGTERM (what `docker stop` sends).
async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "listening for ctrl-c failed");
            std::future::pending::<()>().await;
        }
    };
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "listening for SIGTERM failed");
                std::future::pending::<()>().await;
            }
        }
    };
    tokio::select! {
        () = ctrl_c => {}
        () = terminate => {}
    }
    info!("shutting down");
}
