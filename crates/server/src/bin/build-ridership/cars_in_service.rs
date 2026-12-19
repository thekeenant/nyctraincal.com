//! How many subway cars the static GTFS schedule has running in each hour
//! of a weekday, a Saturday and a Sunday, for the riders-per-car estimate.

use std::collections::HashMap;
use std::path::Path;

use anyhow::Context;
use serde::de::DeserializeOwned;

use super::{DayType, Week};

/// Cars in a train by route, as the lines usually run; ten otherwise. These
/// are typical lengths, not each train's: the feed does not say.
const CARS: [(&str, f64); 11] = [
    ("7", 11.0),
    ("7X", 11.0),
    ("GS", 6.0),
    ("FS", 2.0),
    ("H", 4.0),
    ("G", 5.0),
    ("L", 8.0),
    ("J", 8.0),
    ("Z", 8.0),
    ("M", 8.0),
    ("SI", 3.0),
];
const USUAL_CARS: f64 = 10.0;
const DAY_SECONDS: u32 = 24 * 3600;

#[derive(serde::Deserialize)]
struct CalendarRow {
    service_id: String,
    friday: u8,
    saturday: u8,
    sunday: u8,
}

#[derive(serde::Deserialize)]
#[expect(clippy::struct_field_names, reason = "the GTFS column names")]
struct TripRow {
    route_id: String,
    trip_id: String,
    service_id: String,
}

#[derive(serde::Deserialize)]
struct StopTimeRow {
    trip_id: String,
    arrival_time: String,
}

/// Average cars running in each hour, per day type, from `gtfs` (the
/// unzipped static subway feed). A trip runs from its first stop's time to
/// its last; times past midnight count toward the early hours.
pub(crate) fn cars_in_service(gtfs: &Path) -> anyhow::Result<Week> {
    let mut day_of: HashMap<String, DayType> = HashMap::new();
    for s in read::<CalendarRow>(gtfs, "calendar.txt")? {
        let day = if s.friday == 1 {
            DayType::Weekday
        } else if s.saturday == 1 {
            DayType::Saturday
        } else if s.sunday == 1 {
            DayType::Sunday
        } else {
            continue;
        };
        day_of.insert(s.service_id, day);
    }
    let mut trips: HashMap<String, (DayType, f64)> = HashMap::new();
    for t in read::<TripRow>(gtfs, "trips.txt")? {
        let Some(&day) = day_of.get(&t.service_id) else {
            continue;
        };
        let cars = CARS
            .iter()
            .find(|(route, _)| *route == t.route_id)
            .map_or(USUAL_CARS, |&(_, cars)| cars);
        trips.insert(t.trip_id, (day, cars));
    }
    let mut spans: HashMap<String, (u32, u32)> = HashMap::new();
    for s in read::<StopTimeRow>(gtfs, "stop_times.txt")? {
        if !trips.contains_key(&s.trip_id) {
            continue;
        }
        let at = seconds(&s.arrival_time)?;
        let span = spans.entry(s.trip_id).or_insert((at, at));
        span.0 = span.0.min(at);
        span.1 = span.1.max(at);
    }

    let mut car_seconds = [[0.0; 24]; 3];
    for (trip, (from, to)) in spans {
        let (day, cars) = trips[&trip];
        for (hour, total) in car_seconds[day.index()].iter_mut().enumerate() {
            let start = u32::try_from(hour)? * 3600;
            // The same hour of the next day, for trips that run past midnight.
            for start in [start, start + DAY_SECONDS] {
                let overlap = to.min(start + 3600).saturating_sub(from.max(start));
                *total += f64::from(overlap) * cars;
            }
        }
    }
    Ok(car_seconds.map(|day| day.map(|s| s / 3600.0)))
}

fn read<T: DeserializeOwned>(gtfs: &Path, file: &str) -> anyhow::Result<Vec<T>> {
    let path = gtfs.join(file);
    let mut reader =
        csv::Reader::from_path(&path).with_context(|| format!("opening {}", path.display()))?;
    reader
        .deserialize()
        .collect::<Result<_, _>>()
        .with_context(|| format!("reading {}", path.display()))
}

/// Seconds after midnight of a GTFS time, which may pass 24:00:00.
fn seconds(time: &str) -> anyhow::Result<u32> {
    let mut parts = time.split(':').map(str::parse::<u32>);
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Ok(h)), Some(Ok(m)), Some(Ok(s))) => Ok(h * 3600 + m * 60 + s),
        _ => anyhow::bail!("bad GTFS time {time}"),
    }
}
