//! Settings read from the environment once at startup.

use std::fmt;
use std::path::PathBuf;
use std::str::FromStr;

use crate::client_ip::TrustedProxies;

const DEFAULT_PORT: u16 = 3000;

/// Everything the server needs from its environment, already validated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Config {
    pub(crate) port: u16,
    pub(crate) gtag_id: Option<GtagId>,
    /// Peers whose forwarding headers name the real client (`TRUSTED_PROXIES`).
    pub(crate) trusted_proxies: TrustedProxies,
    /// Where the usage counts are saved (`USAGE_FILE`); unset keeps them in
    /// memory only.
    pub(crate) usage_file: Option<PathBuf>,
}

/// A Google Analytics measurement id. It is pasted into JavaScript, so only
/// `[A-Za-z0-9_-]` is allowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GtagId(String);

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub(crate) enum ConfigError {
    #[error("PORT must be a number from 0 to 65535, got {0:?}")]
    Port(String),
    #[error("GTAG_ID may only contain letters, digits, '_' and '-', got {0:?}")]
    GtagId(String),
    #[error(
        "TRUSTED_PROXIES must be a comma-separated list of IPs or CIDRs, or \"none\"; \
         {0:?} is neither"
    )]
    TrustedProxies(String),
}

impl Config {
    pub(crate) fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads each variable through `lookup`. An unset or blank variable means
    /// the default.
    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let port = lookup("PORT");
        let gtag_id = lookup("GTAG_ID");
        let trusted_proxies = lookup("TRUSTED_PROXIES");
        let usage_file = non_blank(lookup("USAGE_FILE").as_deref()).map(PathBuf::from);

        let port = match non_blank(port.as_deref()) {
            None => DEFAULT_PORT,
            Some(value) => value
                .parse()
                .map_err(|_| ConfigError::Port(value.to_owned()))?,
        };
        let gtag_id = non_blank(gtag_id.as_deref()).map(str::parse).transpose()?;
        let trusted_proxies = match non_blank(trusted_proxies.as_deref()) {
            None => TrustedProxies::default(),
            Some(value) => value
                .parse()
                .map_err(|_| ConfigError::TrustedProxies(value.to_owned()))?,
        };
        Ok(Self {
            port,
            gtag_id,
            trusted_proxies,
            usage_file,
        })
    }
}

fn non_blank(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

impl fmt::Display for GtagId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for GtagId {
    type Err = ConfigError;

    fn from_str(input: &str) -> Result<Self, Self::Err> {
        let valid = !input.is_empty()
            && input
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if valid {
            Ok(Self(input.to_owned()))
        } else {
            Err(ConfigError::GtagId(input.to_owned()))
        }
    }
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    fn from(vars: &[(&str, &str)]) -> std::result::Result<Config, ConfigError> {
        Config::from_lookup(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[gtest]
    fn defaults_when_unset() {
        expect_that!(
            from(&[]),
            ok(eq(&Config {
                port: 3000,
                gtag_id: None,
                trusted_proxies: TrustedProxies::default(),
                usage_file: None,
            }))
        );
    }

    #[gtest]
    fn blank_values_mean_unset() {
        expect_that!(
            from(&[("PORT", " "), ("GTAG_ID", ""), ("TRUSTED_PROXIES", "")]),
            ok(eq(&Config {
                port: 3000,
                gtag_id: None,
                trusted_proxies: TrustedProxies::default(),
                usage_file: None,
            }))
        );
    }

    #[gtest]
    fn reads_every_variable() {
        expect_that!(
            from(&[
                ("PORT", "8080"),
                ("GTAG_ID", "G-AB_12-c"),
                ("TRUSTED_PROXIES", "203.0.113.0/24"),
                ("USAGE_FILE", "/data/usage.json"),
            ]),
            ok(eq(&Config {
                port: 8080,
                gtag_id: Some(GtagId("G-AB_12-c".to_owned())),
                trusted_proxies: "203.0.113.0/24".parse().unwrap(),
                usage_file: Some(PathBuf::from("/data/usage.json")),
            }))
        );
    }

    #[gtest]
    fn rejects_a_bad_port() {
        expect_that!(
            from(&[("PORT", "http")]),
            err(eq(&ConfigError::Port("http".to_owned())))
        );
    }

    #[gtest]
    fn rejects_a_gtag_id_that_could_break_out_of_a_string() {
        expect_that!(
            from(&[("GTAG_ID", "G-1');alert(1)//")]),
            err(eq(&ConfigError::GtagId("G-1');alert(1)//".to_owned())))
        );
    }

    #[gtest]
    fn rejects_bad_trusted_proxies() {
        expect_that!(
            from(&[("TRUSTED_PROXIES", "10.0.0.0/8, caddy")]),
            err(eq(&ConfigError::TrustedProxies(
                "10.0.0.0/8, caddy".to_owned()
            )))
        );
    }
}
