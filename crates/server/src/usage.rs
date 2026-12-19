//! Daily usage counts: how often each line's feeds are fetched, by which kind
//! of client, and by how many distinct devices.
//!
//! Calendar apps fetch the `.ics` feeds directly, so page analytics never see
//! them. A device is a salted hash of the client IP and User-Agent; the salt is
//! random per day and dropped when the day ends, along with the hashes, so past
//! days keep only counts and no IP is ever stored.

use std::collections::{BTreeMap, BTreeSet};
use std::hash::{BuildHasher, DefaultHasher, Hash, Hasher, RandomState};
use std::io;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use chrono::{Days, NaiveDate};
use nyctraincal_core::Line;
use serde::{Deserialize, Serialize};

/// Days kept in the file; older ones are dropped.
const KEPT_DAYS: u64 = 400;

/// Who fetched a feed: a calendar app for the `.ics` feed, or the site's own
/// preview for `alerts.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Client {
    Apple,
    Google,
    Outlook,
    OtherCalendar,
    Preview,
}

impl Client {
    /// The calendar app behind an `.ics` request, from its User-Agent.
    pub(crate) fn of_calendar(user_agent: &str) -> Self {
        let apple = ["dataaccessd", "CalendarAgent", "iOS/", "macOS/", "iCal"];
        if apple.iter().any(|tag| user_agent.contains(tag)) {
            Client::Apple
        } else if user_agent.contains("Google") {
            Client::Google
        } else if ["Microsoft", "Outlook", "Exchange"]
            .iter()
            .any(|tag| user_agent.contains(tag))
        {
            Client::Outlook
        } else {
            Client::OtherCalendar
        }
    }

    pub(crate) const ALL: [Client; 5] = [
        Client::Apple,
        Client::Google,
        Client::Outlook,
        Client::OtherCalendar,
        Client::Preview,
    ];
}

/// One line's counts for one client on one day.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Tally {
    pub(crate) fetches: u64,
    pub(crate) devices: u64,
    /// Today's device hashes, so a device is counted once. Empty for past days.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    seen: BTreeSet<u64>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub(crate) struct Day {
    /// Today's salt; dropped with the hashes when the day ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    salt: Option<u64>,
    /// Keyed by line name (`Line::as_str`).
    pub(crate) lines: BTreeMap<String, BTreeMap<Client, Tally>>,
}

impl Day {
    pub(crate) fn tally(&self, line: &str, client: Client) -> Option<&Tally> {
        self.lines
            .get(line)
            .and_then(|clients| clients.get(&client))
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    days: BTreeMap<NaiveDate, Day>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum UsageError {
    #[error("reading {0}: {1}")]
    Read(PathBuf, io::Error),
    #[error("parsing {0}: {1}")]
    Parse(PathBuf, serde_json::Error),
    #[error("writing {0}: {1}")]
    Write(PathBuf, io::Error),
    #[error("encoding the usage counts: {0}")]
    Encode(serde_json::Error),
}

/// The counts, shared by every request and saved to `file` when there is one.
#[derive(Debug, Default)]
pub(crate) struct Usage {
    store: Mutex<Store>,
    file: Option<PathBuf>,
}

impl Usage {
    /// Loads `file` when it exists; a missing file starts empty.
    pub(crate) fn load(file: Option<PathBuf>) -> Result<Self, UsageError> {
        let store = match &file {
            Some(path) => match std::fs::read(path) {
                Ok(bytes) => serde_json::from_slice(&bytes)
                    .map_err(|err| UsageError::Parse(path.clone(), err))?,
                Err(err) if err.kind() == io::ErrorKind::NotFound => Store::default(),
                Err(err) => return Err(UsageError::Read(path.clone(), err)),
            },
            None => Store::default(),
        };
        Ok(Self {
            store: Mutex::new(store),
            file,
        })
    }

    pub(crate) fn file(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    /// Counts one fetch of `line` by `client` from the device at `ip` with
    /// `user_agent`.
    pub(crate) fn record(
        &self,
        today: NaiveDate,
        line: Line,
        client: Client,
        ip: IpAddr,
        user_agent: &str,
    ) {
        let mut store = self.store.lock().unwrap_or_else(PoisonError::into_inner);
        close_past_days(&mut store, today);
        let day = store.days.entry(today).or_default();
        let salt = *day
            .salt
            .get_or_insert_with(|| RandomState::new().hash_one(today));
        let mut hasher = DefaultHasher::new();
        (salt, ip, user_agent).hash(&mut hasher);
        let device = hasher.finish();
        let tally = day
            .lines
            .entry(line.as_str().to_owned())
            .or_default()
            .entry(client)
            .or_default();
        tally.fetches += 1;
        if tally.seen.insert(device) {
            tally.devices += 1;
        }
    }

    /// The days from `from` to `to`, oldest first, each with its date.
    pub(crate) fn days(&self, from: NaiveDate, to: NaiveDate) -> Vec<(NaiveDate, Day)> {
        let store = self.store.lock().unwrap_or_else(PoisonError::into_inner);
        store
            .days
            .range(from..=to)
            .map(|(date, day)| (*date, day.clone()))
            .collect()
    }

    /// Writes the counts to the file, through a temporary file so a crash
    /// mid-write cannot leave half a file. Does nothing without a file.
    pub(crate) fn save(&self) -> Result<(), UsageError> {
        let Some(path) = &self.file else {
            return Ok(());
        };
        let bytes = {
            let store = self.store.lock().unwrap_or_else(PoisonError::into_inner);
            serde_json::to_vec(&*store).map_err(UsageError::Encode)?
        };
        let temporary = path.with_extension("json.tmp");
        std::fs::write(&temporary, bytes)
            .and_then(|()| std::fs::rename(&temporary, path))
            .map_err(|err| UsageError::Write(path.clone(), err))
    }
}

/// Forgets salts and device hashes of days before `today`, and days older than
/// `KEPT_DAYS`.
fn close_past_days(store: &mut Store, today: NaiveDate) {
    if let Some(oldest) = today.checked_sub_days(Days::new(KEPT_DAYS)) {
        store.days.retain(|date, _| *date >= oldest);
    }
    for (_, day) in store.days.range_mut(..today) {
        if day.salt.take().is_some() {
            for tally in day.lines.values_mut().flat_map(BTreeMap::values_mut) {
                tally.seen.clear();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    fn date(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[gtest]
    fn tells_calendar_apps_apart() {
        expect_that!(
            Client::of_calendar("iOS/27.2 (24B119) dataaccessd/1.0"),
            eq(Client::Apple)
        );
        expect_that!(
            Client::of_calendar("macOS/16.1 (25B78) CalendarAgent/1000"),
            eq(Client::Apple)
        );
        expect_that!(
            Client::of_calendar("Google-Calendar-Importer"),
            eq(Client::Google)
        );
        expect_that!(
            Client::of_calendar("Microsoft Office/16.0"),
            eq(Client::Outlook)
        );
        expect_that!(Client::of_calendar("curl/8.0"), eq(Client::OtherCalendar));
    }

    #[gtest]
    fn counts_fetches_and_each_device_once() {
        let usage = Usage::default();
        let today = date("2026-12-19");
        let apple = "iOS/27.2 dataaccessd/1.0";
        usage.record(today, Line::E, Client::Apple, ip("198.51.100.7"), apple);
        usage.record(today, Line::E, Client::Apple, ip("198.51.100.7"), apple);
        usage.record(today, Line::E, Client::Apple, ip("198.51.100.8"), apple);
        let days = usage.days(today, today);
        let tally = days[0].1.tally("E", Client::Apple).unwrap();
        expect_that!(tally.fetches, eq(3));
        expect_that!(tally.devices, eq(2));
    }

    #[gtest]
    fn a_past_day_keeps_counts_but_no_hashes_or_salt() {
        let usage = Usage::default();
        let ua = "Google-Calendar-Importer";
        usage.record(
            date("2026-12-18"),
            Line::G,
            Client::Google,
            ip("192.0.2.1"),
            ua,
        );
        usage.record(
            date("2026-12-19"),
            Line::G,
            Client::Google,
            ip("192.0.2.1"),
            ua,
        );
        let json = serde_json::to_string(&*usage.store.lock().unwrap()).unwrap();
        expect_that!(
            json,
            contains_substring(
                r#""2026-12-18":{"lines":{"G":{"google":{"fetches":1,"devices":1}}}}"#
            )
        );
        expect_that!(json.matches("salt").count(), eq(1));
    }

    #[gtest]
    fn drops_days_older_than_it_keeps() {
        let usage = Usage::default();
        let ua = "curl/8.0";
        usage.record(
            date("2025-01-01"),
            Line::A,
            Client::OtherCalendar,
            ip("192.0.2.1"),
            ua,
        );
        usage.record(
            date("2026-12-19"),
            Line::A,
            Client::OtherCalendar,
            ip("192.0.2.1"),
            ua,
        );
        expect_that!(
            usage.days(date("2000-01-01"), date("2026-12-19")).len(),
            eq(1)
        );
    }

    #[gtest]
    fn saves_and_loads_the_file() {
        let path =
            std::env::temp_dir().join(format!("nyctraincal-usage-{}.json", std::process::id()));
        let usage = Usage::load(Some(path.clone())).unwrap();
        let today = date("2026-12-19");
        usage.record(
            today,
            Line::L,
            Client::Preview,
            ip("192.0.2.1"),
            "Mozilla/5.0",
        );
        usage.save().unwrap();
        let loaded = Usage::load(Some(path.clone())).unwrap();
        std::fs::remove_file(&path).unwrap();
        let days = loaded.days(today, today);
        expect_that!(
            days[0].1.tally("L", Client::Preview).map(|t| t.fetches),
            some(eq(1))
        );
    }
}
