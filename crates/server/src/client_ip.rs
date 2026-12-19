//! The client's IP for rate limiting, read through trusted reverse proxies.
//!
//! In production Cloudflare and Caddy sit in front of the server, so the TCP
//! peer is Caddy for every request. Forwarding headers name the real client,
//! but anyone can send them, so they are only read when the peer is a proxy
//! we trust.

use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::sync::Arc;

use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request};
use ipnet::IpNet;
use tower_governor::GovernorError;
use tower_governor::key_extractor::KeyExtractor;

/// Address ranges whose forwarding headers are believed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TrustedProxies(Vec<IpNet>);

/// Loopback and private ranges: Caddy reaches the container over a Docker
/// network, and nothing on the public internet has these addresses.
const DEFAULT_TRUSTED: [&str; 6] = [
    "127.0.0.0/8",
    "::1/128",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "fc00::/7",
];

impl Default for TrustedProxies {
    fn default() -> Self {
        Self(
            DEFAULT_TRUSTED
                .iter()
                .filter_map(|range| range.parse().ok())
                .collect(),
        )
    }
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
#[error("not an IP address or CIDR range: {0:?}")]
pub(crate) struct InvalidRange(String);

impl FromStr for TrustedProxies {
    type Err = InvalidRange;

    /// A comma-separated list of CIDR ranges or single IPs; `none` trusts no one.
    fn from_str(input: &str) -> Result<Self, Self::Err> {
        if input.trim().eq_ignore_ascii_case("none") {
            return Ok(Self(Vec::new()));
        }
        input
            .split(',')
            .map(str::trim)
            .map(|item| {
                item.parse::<IpNet>()
                    .or_else(|_| item.parse::<IpAddr>().map(IpNet::from))
                    .map_err(|_| InvalidRange(item.to_owned()))
            })
            .collect::<Result<_, _>>()
            .map(Self)
    }
}

impl TrustedProxies {
    fn contains(&self, ip: IpAddr) -> bool {
        let ip = ip.to_canonical();
        self.0.iter().any(|range| range.contains(&ip))
    }
}

/// The client IP for a request from `peer`. From an untrusted peer that is the
/// peer itself. From a trusted proxy it is, in order: `CF-Connecting-IP`,
/// `X-Real-IP`, or the nearest untrusted hop in `X-Forwarded-For`.
pub(crate) fn client_ip(peer: IpAddr, headers: &HeaderMap, trusted: &TrustedProxies) -> IpAddr {
    let peer = peer.to_canonical();
    if !trusted.contains(peer) {
        return peer;
    }
    let single = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<IpAddr>().ok())
    };
    single("cf-connecting-ip")
        .or_else(|| single("x-real-ip"))
        .or_else(|| forwarded_for(headers, trusted))
        .map_or(peer, |ip| ip.to_canonical())
}

/// Proxies append to `X-Forwarded-For`, so the rightmost entries are the
/// trustworthy ones. Walk from the right past our own proxies; the first
/// address that is not one of them is the client. If every hop is trusted,
/// the leftmost is the best guess.
fn forwarded_for(headers: &HeaderMap, trusted: &TrustedProxies) -> Option<IpAddr> {
    let hops: Vec<IpAddr> = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|hop| hop.trim().parse::<IpAddr>())
        .collect::<Result<_, _>>()
        .ok()?;
    hops.iter()
        .rev()
        .find(|hop| !trusted.contains(**hop))
        .or_else(|| hops.first())
        .copied()
}

/// Rate-limit key: the client IP from [`client_ip`].
#[derive(Debug, Clone)]
pub(crate) struct ClientIpKeyExtractor {
    trusted: Arc<TrustedProxies>,
}

impl ClientIpKeyExtractor {
    pub(crate) fn new(trusted: TrustedProxies) -> Self {
        Self {
            trusted: Arc::new(trusted),
        }
    }
}

impl KeyExtractor for ClientIpKeyExtractor {
    type Key = IpAddr;

    fn extract<T>(&self, request: &Request<T>) -> Result<Self::Key, GovernorError> {
        let peer = request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .ok_or(GovernorError::UnableToExtractKey)?
            .0
            .ip();
        Ok(client_ip(peer, request.headers(), &self.trusted))
    }
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;
    use googletest::prelude::*;

    use super::*;

    const CADDY: &str = "172.18.0.2";
    const CLIENT: &str = "198.51.100.7";
    const CLOUDFLARE: &str = "104.16.0.1";

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.append(*name, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[gtest]
    fn untrusted_peer_headers_are_ignored() {
        let spoofed = headers(&[
            ("cf-connecting-ip", "1.2.3.4"),
            ("x-real-ip", "1.2.3.4"),
            ("x-forwarded-for", "1.2.3.4"),
        ]);
        expect_that!(
            client_ip(ip(CLIENT), &spoofed, &TrustedProxies::default()),
            eq(ip(CLIENT))
        );
    }

    #[gtest]
    fn trusted_proxy_cf_connecting_ip_names_the_client() {
        let forwarded = headers(&[
            ("cf-connecting-ip", CLIENT),
            ("x-forwarded-for", CLOUDFLARE),
        ]);
        expect_that!(
            client_ip(ip(CADDY), &forwarded, &TrustedProxies::default()),
            eq(ip(CLIENT))
        );
    }

    #[gtest]
    fn trusted_proxy_x_real_ip_names_the_client() {
        let forwarded = headers(&[("x-real-ip", CLIENT)]);
        expect_that!(
            client_ip(ip(CADDY), &forwarded, &TrustedProxies::default()),
            eq(ip(CLIENT))
        );
    }

    #[gtest]
    fn forwarded_for_takes_the_nearest_untrusted_hop() {
        // The leftmost entry is whatever the client claimed; ignore it.
        let forwarded = headers(&[("x-forwarded-for", &format!("1.2.3.4, {CLIENT}, 10.0.0.5"))]);
        expect_that!(
            client_ip(ip(CADDY), &forwarded, &TrustedProxies::default()),
            eq(ip(CLIENT))
        );
    }

    #[gtest]
    fn trusted_proxy_without_headers_is_the_client() {
        expect_that!(
            client_ip(ip(CADDY), &HeaderMap::new(), &TrustedProxies::default()),
            eq(ip(CADDY))
        );
    }

    #[gtest]
    fn ipv4_mapped_peers_match_ipv4_ranges() {
        let forwarded = headers(&[("x-real-ip", CLIENT)]);
        expect_that!(
            client_ip(
                ip("::ffff:172.18.0.2"),
                &forwarded,
                &TrustedProxies::default()
            ),
            eq(ip(CLIENT))
        );
    }

    #[gtest]
    fn none_trusts_no_one() {
        let trusted: TrustedProxies = "none".parse().unwrap();
        let forwarded = headers(&[("x-real-ip", CLIENT)]);
        expect_that!(client_ip(ip(CADDY), &forwarded, &trusted), eq(ip(CADDY)));
    }

    #[gtest]
    fn parses_ranges_and_single_addresses() {
        let trusted: TrustedProxies = "203.0.113.0/24, 2001:db8::1".parse().unwrap();
        expect_true!(trusted.contains(ip("203.0.113.9")));
        expect_true!(trusted.contains(ip("2001:db8::1")));
        expect_false!(trusted.contains(ip("10.0.0.1")));
        expect_that!(
            "10.0.0.0/8, caddy".parse::<TrustedProxies>(),
            err(eq(&InvalidRange("caddy".to_owned())))
        );
    }

    #[gtest]
    fn the_defaults_all_parse() {
        expect_that!(TrustedProxies::default().0.len(), eq(DEFAULT_TRUSTED.len()));
    }
}
