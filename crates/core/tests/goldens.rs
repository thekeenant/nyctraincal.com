//! The calendars made from a saved MTA feed must match the files in
//! `tests/fixtures/expected/`. After an intended change, rewrite them with
//! `UPDATE_GOLDENS=1 cargo test -p nyctraincal-core` and review the diff.

#![expect(
    clippy::unwrap_used,
    reason = "test helpers fail the test on a missing fixture"
)]

use std::fs;
use std::path::Path;

use chrono::{TimeZone, Utc};
use googletest::prelude::*;
use nyctraincal_core::{Feed, Line};

const FIXTURE: &str = "tests/fixtures/subway-alerts-2025-12-15.pb";

fn feed() -> Feed {
    let bytes = fs::read(FIXTURE).unwrap();
    // The fixture's header has a timestamp, so this time is never used.
    let now = Utc.with_ymd_and_hms(2000, 1, 1, 0, 0, 0).unwrap();
    Feed::parse(&bytes, now).unwrap()
}

fn check(name: &str, actual: &str) {
    let path = Path::new("tests/fixtures/expected").join(format!("{name}.ics"));
    if std::env::var_os("UPDATE_GOLDENS").is_some() {
        fs::write(&path, actual).unwrap();
        return;
    }
    let expected = fs::read_to_string(&path).unwrap();
    expect_true!(
        actual == expected,
        "{name}.ics differs from {}",
        path.display()
    );
}

#[gtest]
fn each_line_calendar_matches_its_golden() {
    let feed = feed();
    for line in Line::ALL {
        check(line.as_str(), &feed.calendar_for(line));
    }
}

#[gtest]
fn all_lines_calendar_matches_its_golden() {
    check("all", &feed().calendar_for_all());
}

#[gtest]
fn parses_every_alert_in_the_fixture() {
    expect_that!(feed().events().len(), gt(0));
}

#[gtest]
fn rejects_bytes_that_are_not_a_feed() {
    expect_that!(
        Feed::parse(
            b"not a protobuf",
            Utc.with_ymd_and_hms(2000, 1, 1, 0, 0, 0).unwrap()
        )
        .is_err(),
        eq(true)
    );
}

#[gtest]
fn upcoming_skips_ended_alerts_and_sorts_by_start() {
    let feed = feed();
    let now = Utc.with_ymd_and_hms(2025, 12, 15, 12, 0, 0).unwrap();
    let upcoming = feed.upcoming_for(Line::A, now);
    expect_that!(upcoming.len(), gt(0));
    expect_true!(upcoming.iter().all(|event| event.end_or_default() > now));
    expect_true!(
        upcoming
            .windows(2)
            .all(|pair| pair[0].start <= pair[1].start)
    );
}
