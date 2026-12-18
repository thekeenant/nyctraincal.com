//! GTFS-Realtime trip feeds to where each subway train is headed next.
//!
//! The MTA reports no GPS for subway trains, only each trip's upcoming stops
//! with arrival times, plus whether the train is stopped at or moving toward
//! its next stop. The page places a train between stations from these.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use protobuf::Message;
use serde::Serialize;

use crate::FeedError;
use crate::proto::gtfs_realtime::FeedMessage;
use crate::proto::gtfs_realtime::vehicle_position::VehicleStopStatus;

/// The MTA's subway trip feeds, one per group of lines. No API key needed.
pub const MTA_TRIP_FEED_URLS: [&str; 8] = [
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-bdfm",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-g",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-jz",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-nqrw",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-l",
    "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-si",
];

/// Which way a train runs. The MTA marks it on every stop id (`A27N`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Direction {
    #[serde(rename = "N")]
    North,
    #[serde(rename = "S")]
    South,
}

/// Whether the train is standing at `next_stop` or on its way there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Motion {
    Stopped,
    Moving,
}

/// One running train, as the page draws it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTrain {
    pub trip_id: String,
    pub route: String,
    pub direction: Direction,
    /// The static GTFS shape the trip id names (`A..N55R`), when it has one.
    pub shape: Option<String>,
    /// Parent station id, without the direction letter.
    pub next_stop: String,
    /// Unix seconds the train is due at `next_stop`.
    pub arrival: Option<i64>,
    pub motion: Motion,
    /// The stops ahead with their predicted arrival times, `next_stop`
    /// first: parent station id and Unix seconds. At most
    /// `UPCOMING_STOPS`, enough for the next half hour or so at a stop.
    pub upcoming: Vec<(String, i64)>,
}

/// How many stops ahead each train lists. More would grow every poll of
/// `trains.json` for times too far out to show.
pub const UPCOMING_STOPS: usize = 14;

/// The `trains.json` response: every running train, and when it was read so
/// the page can correct for its own clock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTrains {
    /// Unix seconds.
    pub generated_at: i64,
    pub trains: Vec<LiveTrain>,
}

/// Every train that is running in any of the feeds. A trip counts as running
/// once the feed has a vehicle for it; trips that have not left their first
/// station yet have predictions but no vehicle.
pub fn live_trains(feeds: &[&[u8]], now: DateTime<Utc>) -> Result<LiveTrains, FeedError> {
    let mut trains = Vec::new();
    for bytes in feeds {
        let message = FeedMessage::parse_from_bytes(bytes)?;
        trains.extend(trains_in(&message));
    }
    trains.sort_by(|a, b| a.trip_id.cmp(&b.trip_id));
    Ok(LiveTrains {
        generated_at: now.timestamp(),
        trains,
    })
}

fn trains_in(message: &FeedMessage) -> Vec<LiveTrain> {
    // Vehicles by trip id: (stop the vehicle refers to, whether it is there).
    let vehicles: HashMap<&str, (&str, Motion)> = message
        .entity
        .iter()
        .filter_map(|entity| entity.vehicle.as_ref())
        .filter_map(|vehicle| {
            let trip_id = vehicle.trip.as_ref()?.trip_id.as_deref()?;
            let motion = match vehicle.current_status() {
                VehicleStopStatus::STOPPED_AT => Motion::Stopped,
                VehicleStopStatus::INCOMING_AT | VehicleStopStatus::IN_TRANSIT_TO => Motion::Moving,
            };
            Some((trip_id, (vehicle.stop_id(), motion)))
        })
        .collect();

    message
        .entity
        .iter()
        .filter_map(|entity| entity.trip_update.as_ref())
        .filter_map(|update| {
            let trip = update.trip.as_ref()?;
            let trip_id = trip.trip_id.as_deref()?;
            let &(vehicle_stop, motion) = vehicles.get(trip_id)?;
            let next = update.stop_time_update.first()?;
            let stop_id = next.stop_id.as_deref()?;
            let (next_stop, direction) = split_stop_id(stop_id)?;
            // The vehicle and the prediction can disagree for a moment while
            // a train pulls out; only call it stopped at the same stop.
            let motion = if motion == Motion::Stopped && vehicle_stop == stop_id {
                Motion::Stopped
            } else {
                Motion::Moving
            };
            let arrival = next
                .arrival
                .as_ref()
                .or(next.departure.as_ref())
                .and_then(|event| event.time);
            let upcoming = update
                .stop_time_update
                .iter()
                .filter_map(|stop| {
                    let (station, _) = split_stop_id(stop.stop_id.as_deref()?)?;
                    let time = stop
                        .arrival
                        .as_ref()
                        .or(stop.departure.as_ref())
                        .and_then(|event| event.time)?;
                    Some((station.to_owned(), time))
                })
                .take(UPCOMING_STOPS)
                .collect();
            Some(LiveTrain {
                trip_id: trip_id.to_owned(),
                route: trip.route_id.clone()?,
                direction,
                shape: shape_of(trip_id),
                next_stop: next_stop.to_owned(),
                arrival,
                motion,
                upcoming,
            })
        })
        .collect()
}

/// `A27N` is station `A27`, northbound.
fn split_stop_id(stop_id: &str) -> Option<(&str, Direction)> {
    let (station, letter) = stop_id.split_at_checked(stop_id.len().checked_sub(1)?)?;
    let direction = match letter {
        "N" => Direction::North,
        "S" => Direction::South,
        _ => return None,
    };
    Some((station, direction))
}

/// The shape part of a trip id, `089450_A..N55R` to `A..N55R`. Trip ids
/// without a numbered shape (`A..N`) name no static shape.
fn shape_of(trip_id: &str) -> Option<String> {
    let (_, shape) = trip_id.split_once('_')?;
    let numbered = shape.rsplit("..").next()?.len() > 1;
    numbered.then(|| shape.to_owned())
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn splits_stop_ids_into_station_and_direction() {
        expect_that!(split_stop_id("A27N"), some(eq(("A27", Direction::North))));
        expect_that!(split_stop_id("L08S"), some(eq(("L08", Direction::South))));
        expect_that!(split_stop_id("A27"), none());
        expect_that!(split_stop_id(""), none());
    }

    #[gtest]
    fn reads_the_shape_from_the_trip_id() {
        expect_that!(shape_of("089450_A..N55R"), some(eq("A..N55R")));
        expect_that!(shape_of("089450_A..N"), none());
        expect_that!(shape_of("no-shape"), none());
    }
}
