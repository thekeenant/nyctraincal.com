//! Live train positions from a saved A, C, E trip feed.

use chrono::{TimeZone, Utc};
use googletest::prelude::*;
use nyctraincal_core::{Motion, live_trains};

const ACE_FEED: &[u8] = include_bytes!("fixtures/subway-trips-ace-2026-12-18.pb");

#[gtest]
fn finds_running_trains_on_the_lines_in_the_feed() {
    let now = Utc.timestamp_opt(1_797_000_000, 0).unwrap();
    let live = live_trains(&[ACE_FEED], now).unwrap();
    let trains = &live.trains;

    expect_that!(live.generated_at, eq(1_797_000_000));

    expect_that!(trains.len(), gt(20));
    for train in trains {
        expect_that!(
            train.route.as_str(),
            any![eq("A"), eq("C"), eq("E"), eq("H"), eq("FS")]
        );
        expect_that!(
            train
                .next_stop
                .chars()
                .last()
                .is_some_and(|c| c.is_ascii_digit()),
            eq(true)
        );
    }
    expect_that!(
        trains
            .iter()
            .filter(|t| t.motion == Motion::Stopped)
            .count(),
        gt(0)
    );
    expect_that!(trains.iter().filter(|t| t.shape.is_some()).count(), gt(0));
}

#[gtest]
fn lists_each_trains_stops_ahead_in_order_from_the_next() {
    let now = Utc.timestamp_opt(1_797_000_000, 0).unwrap();
    let live = live_trains(&[ACE_FEED], now).unwrap();
    expect_that!(
        live.trains.iter().filter(|t| t.upcoming.len() > 3).count(),
        gt(10)
    );
    for train in &live.trains {
        expect_that!(train.upcoming.len(), le(nyctraincal_core::UPCOMING_STOPS));
        if let Some((first, _)) = train.upcoming.first() {
            expect_that!(first, eq(&train.next_stop));
        }
        let times: Vec<i64> = train.upcoming.iter().map(|(_, t)| *t).collect();
        expect_that!(times.windows(2).all(|w| w[0] <= w[1]), eq(true));
    }
}

#[gtest]
fn rejects_bytes_that_are_not_a_feed() {
    expect_that!(
        live_trains(
            &[b"not a feed".as_slice()],
            Utc.timestamp_opt(0, 0).unwrap()
        ),
        err(anything())
    );
}
