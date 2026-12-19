//! Builds `web/ridership.json`, how many people enter each station of the
//! live map in an average hour, from the MTA's real counts:
//!
//! ```text
//! curl -LO https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip
//! unzip gtfs_subway.zip -d gtfs
//! cargo run -p nyctraincal-server --bin build-ridership -- gtfs [answers folder]
//! ```
//!
//! With an answers folder, each answer from data.ny.gov is kept there and
//! reused by the next run.
//!
//! It reads `web/subway-map.json` for the map's stations and asks NY Open
//! Data (data.ny.gov, Socrata) for sums it computes on its side, so nothing
//! like the billion raw rows is downloaded:
//!
//! - "MTA Subway Hourly Ridership: 2020-2024" (`wujg-7c2s`) for 2021 to 2024
//!   and "MTA Subway Hourly Ridership: Beginning 2025" (`5wq4-mkjj`) for
//!   2025: entries (MetroCard and OMNY taps, free transfers included) by
//!   station complex and hour. Summed per complex, day of week and hour of
//!   day, one query a month (a year at once times out), then per month and
//!   day of week for the whole system, one query a year.
//! - "MTA Subway Stations" (`39hk-dx4f`): the GTFS stop id of each station
//!   and the complex it belongs to.
//!
//! The years are the last five full ones, 2021 to 2025. Each hour's count is
//! divided by how many such days the five years had, which gives average
//! entries per hour for a weekday, a Saturday and a Sunday. A complex shared
//! by several map stations (Times Sq-42 St, with the Port Authority stop, is
//! five) is split evenly among them, so its crowd is not drawn five times;
//! the file lists those groups so a card can give the whole count. Staten
//! Island Railway stops without fare control get a share of St George's
//! riders (see `split_among_stops`) and are listed as estimates. The month
//! factors say how much busier each month is than its year's average for
//! that kind of day, averaged over the five years.
//!
//! Riders per car is an estimate: the system's entries in an hour, each
//! riding `TRIP_MINUTES`, over the cars the static GTFS schedule runs then
//! (see `cars_in_service`).
//!
//! The data is the MTA's, published on data.ny.gov under the OPEN-NY Terms
//! of Use (https://data.ny.gov/dataset/OPEN-NY-Terms-Of-Use/77gx-ii52) with
//! attribution to the Metropolitan Transportation Authority. Each yearly
//! query scans a year of rows on their side and takes several minutes.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use chrono::{Datelike, NaiveDate, Weekday};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::task::JoinSet;
use tracing::info;

mod cars_in_service;

const FIRST_YEAR: i32 = 2021;
const LAST_YEAR: i32 = 2025;
/// The 2020-2024 dataset, and the one that starts in 2025.
const HOURLY_UNTIL_2024: &str = "wujg-7c2s";
const HOURLY_FROM_2025: &str = "5wq4-mkjj";
const STATIONS: &str = "39hk-dx4f";
/// The Staten Island Railway's terminal, where its fares are taken.
const ST_GEORGE: &str = "S31";
/// Queries in flight at once, and tries per query.
const PARALLEL_QUERIES: usize = 6;
const MAX_TRIES: u32 = 3;
/// About how long a subway ride lasts, for the riders-per-car estimate.
const TRIP_MINUTES: f64 = 25.0;
/// The tram to Roosevelt Island has a complex id too but is not on the map.
const MODES: &str = "transit_mode in ('subway', 'staten_island_railway')";
/// A station's 72 hours are one string of these, one character an hour:
/// character `k` stands for `(1 + peak) ^ (k / 63) - 1` entries, so every
/// step is the same ratio (about 17%) and zero stays zero.
const LEVELS: &[u8; 64] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum DayType {
    Weekday,
    Saturday,
    Sunday,
}

impl DayType {
    const ALL: [DayType; 3] = [DayType::Weekday, DayType::Saturday, DayType::Sunday];

    fn of(day: Weekday) -> Self {
        match day {
            Weekday::Sat => DayType::Saturday,
            Weekday::Sun => DayType::Sunday,
            _ => DayType::Weekday,
        }
    }

    /// Socrata's `date_extract_dow` counts from Sunday, 0.
    fn from_socrata(dow: u32) -> anyhow::Result<Self> {
        match dow {
            0 => Ok(DayType::Sunday),
            1..=5 => Ok(DayType::Weekday),
            6 => Ok(DayType::Saturday),
            _ => bail!("day of week {dow}"),
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

#[derive(serde::Deserialize)]
struct StationRow {
    gtfs_stop_id: String,
    complex_id: String,
    /// IRT, BMT, IND or SIR.
    division: String,
}

/// Socrata returns every aggregate as a string.
#[derive(serde::Deserialize)]
struct HourRow {
    station_complex_id: String,
    dow: String,
    hh: String,
    r: String,
}

#[derive(serde::Deserialize)]
struct MonthRow {
    m: String,
    dow: String,
    r: String,
}

#[derive(serde::Deserialize)]
struct MapFile {
    stations: Vec<(String, String, i64, i64)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Output {
    source: &'static str,
    years: [i32; 2],
    /// The busiest station-hour, in entries, which the levels scale to.
    peak: f64,
    /// Entries per hour on the whole map, per day type and hour.
    system: Week,
    /// Each month's average day over the year's, per day type.
    months: [[f64; 12]; 3],
    /// GTFS stop id to 72 levels: weekday, Saturday, Sunday, hours 0 to 23.
    stations: BTreeMap<String, String>,
    /// Map stops that are one complex, whose counts add up to its count.
    shared: Vec<Vec<String>>,
    /// Stops whose count is an estimated share, not their own.
    estimated: Vec<String>,
    /// Estimated riders in an average car, per day type and hour.
    riders_per_car: Week,
}

/// Entries per hour for each day type and hour of the day.
type Week = [[f64; 24]; 3];
/// The whole system's entries by year, then day type and month.
type MonthSums = BTreeMap<i32, [[f64; 12]; 3]>;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_target(false).init();
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web");
    let gtfs = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .context("usage: build-ridership <gtfs folder> [answers folder]")?;
    let cache = std::env::args().nth(2).map(PathBuf::from);
    let cars = cars_in_service::cars_in_service(&gtfs)?;

    let map_text = std::fs::read_to_string(web.join("subway-map.json"))
        .context("reading web/subway-map.json")?;
    let map: MapFile = serde_json::from_str(&map_text).context("parsing subway-map.json")?;
    let map_stops: Vec<String> = map.stations.into_iter().map(|s| s.0).collect();

    let stations: Vec<StationRow> = query(
        cache.as_deref(),
        "stations",
        STATIONS,
        &[
            ("$select", "gtfs_stop_id,complex_id,division"),
            ("$limit", "5000"),
        ],
    )
    .await?;
    let stations: HashMap<String, StationRow> = stations
        .into_iter()
        .map(|s| (s.gtfs_stop_id.clone(), s))
        .collect();

    let (by_complex, month_sums) = fetch_years(cache.as_deref()).await?;
    let Split {
        per_stop,
        shared,
        estimated,
    } = split_among_stops(&map_stops, &stations, &by_complex)?;
    let mut system = [[0.0; 24]; 3];
    for week in per_stop.values() {
        for (d, day) in week.iter().enumerate() {
            for (h, entries) in day.iter().enumerate() {
                system[d][h] += entries;
            }
        }
    }
    let mut riders_per_car = [[0.0; 24]; 3];
    for d in 0..3 {
        for h in 0..24 {
            let riding = system[d][h] * TRIP_MINUTES / 60.0;
            riders_per_car[d][h] = (riding / cars[d][h] * 10.0).round() / 10.0;
        }
    }

    let peak = per_stop
        .values()
        .flatten()
        .flatten()
        .fold(0.0_f64, |a, &b| a.max(b));
    if peak <= 0.0 {
        bail!("no ridership at all");
    }
    let stations = per_stop
        .into_iter()
        .map(|(stop, counts)| {
            let levels = counts
                .iter()
                .flatten()
                .map(|&entries| char::from(LEVELS[level(entries, peak)]))
                .collect();
            (stop, levels)
        })
        .collect();

    let output = Output {
        source: "MTA Subway Hourly Ridership, data.ny.gov wujg-7c2s and 5wq4-mkjj; stations 39hk-dx4f",
        years: [FIRST_YEAR, LAST_YEAR],
        peak: peak.round(),
        system: system.map(|day| day.map(f64::round)),
        months: month_factors(&month_sums),
        stations,
        shared,
        estimated,
        riders_per_car,
    };
    let path = web.join("ridership.json");
    let text = serde_json::to_string(&output)?;
    std::fs::write(&path, &text).with_context(|| format!("writing {}", path.display()))?;
    info!(path = %path.display(), bytes = text.len(), peak, "saved");
    Ok(())
}

/// Asks for average entries per hour by complex, a month of rows per query
/// (a whole year times out on their side), and the whole system's entries
/// by day type and month.
async fn fetch_years(cache: Option<&Path>) -> anyhow::Result<(HashMap<String, Week>, MonthSums)> {
    let mut months = JoinSet::new();
    for year in FIRST_YEAR..=LAST_YEAR {
        let range = between(year, 1, year + 1, 1);
        let cache = cache.map(Path::to_path_buf);
        months.spawn(async move {
            info!(year, "asking for entries by month");
            query::<Vec<MonthRow>>(
                cache.as_deref(),
                &format!("months-{year}"),
                dataset(year),
                &[
                    (
                        "$select",
                        "date_extract_m(transit_timestamp) as m,date_extract_dow(transit_timestamp) as dow,sum(ridership) as r",
                    ),
                    ("$where", &range),
                    ("$group", "m,dow"),
                    ("$limit", "1000"),
                ],
            )
            .await
            .with_context(|| format!("entries by month in {year}"))
            .map(|rows| (year, rows))
        });
    }
    let mut month_sums = MonthSums::new();
    while let Some(answer) = months.join_next().await {
        let (year, rows) = answer.context("a query task failed")??;
        let sums = month_sums.entry(year).or_default();
        for row in rows {
            let day = DayType::from_socrata(row.dow.parse()?)?;
            let month: usize = row.m.parse()?;
            if !(1..=12).contains(&month) {
                bail!("month {month}");
            }
            sums[day.index()][month - 1] += row.r.parse::<f64>()?;
        }
    }

    let days = days_by_type(FIRST_YEAR, LAST_YEAR);
    let mut by_complex: HashMap<String, Week> = HashMap::new();
    let all_months: Vec<(i32, u32)> = (FIRST_YEAR..=LAST_YEAR)
        .flat_map(|year| (1..=12).map(move |month| (year, month)))
        .collect();
    for batch in all_months.chunks(PARALLEL_QUERIES) {
        let mut hours = JoinSet::new();
        for &(year, month) in batch {
            let range = if month == 12 {
                between(year, 12, year + 1, 1)
            } else {
                between(year, month, year, month + 1)
            };
            let cache = cache.map(Path::to_path_buf);
            hours.spawn(async move {
                info!(year, month, "asking for entries by complex and hour");
                query::<Vec<HourRow>>(
                    cache.as_deref(),
                    &format!("hours-{year}-{month:02}"),
                    dataset(year),
                    &[
                        (
                            "$select",
                            "station_complex_id,date_extract_dow(transit_timestamp) as dow,date_extract_hh(transit_timestamp) as hh,sum(ridership) as r",
                        ),
                        ("$where", &range),
                        ("$group", "station_complex_id,dow,hh"),
                        ("$limit", "1000000"),
                    ],
                )
                .await
                .with_context(|| format!("entries by hour in {year}-{month:02}"))
            });
        }
        while let Some(rows) = hours.join_next().await {
            for row in rows.context("a query task failed")?? {
                let day = DayType::from_socrata(row.dow.parse()?)?;
                let hour: usize = row.hh.parse()?;
                if hour >= 24 {
                    bail!("hour {hour}");
                }
                let entries: f64 = row.r.parse()?;
                let cell = by_complex.entry(row.station_complex_id).or_default();
                cell[day.index()][hour] += entries / days[day.index()];
            }
        }
    }
    Ok((by_complex, month_sums))
}

/// The dataset that holds `year`.
fn dataset(year: i32) -> &'static str {
    if year <= 2024 {
        HOURLY_UNTIL_2024
    } else {
        HOURLY_FROM_2025
    }
}

/// A SoQL filter for the modes on the map from the start of one month to
/// the start of another.
fn between(year: i32, month: u32, end_year: i32, end_month: u32) -> String {
    format!(
        "{MODES} AND transit_timestamp >= '{year}-{month:02}-01T00:00:00' AND transit_timestamp < '{end_year}-{end_month:02}-01T00:00:00'"
    )
}

/// Gives each map station an even share of its complex.
///
/// The Staten Island Railway takes fares only at St George and
/// Tompkinsville, so its other stops have no count: riders who board there
/// pay on the way out at St George. Half of St George's count is taken to
/// be those riders and spread evenly over the stops with none.
fn split_among_stops(
    map_stops: &[String],
    stations: &HashMap<String, StationRow>,
    by_complex: &HashMap<String, Week>,
) -> anyhow::Result<Split> {
    let mut stops_in: HashMap<&str, u32> = HashMap::new();
    for stop in map_stops {
        let station = stations
            .get(stop)
            .with_context(|| format!("map station {stop} is not in the MTA's station list"))?;
        *stops_in.entry(station.complex_id.as_str()).or_default() += 1;
    }

    let mut per_stop = BTreeMap::new();
    let mut unmeasured_sir = Vec::new();
    for stop in map_stops {
        let station = &stations[stop];
        let complex = station.complex_id.as_str();
        let Some(counts) = by_complex.get(complex) else {
            if station.division == "SIR" {
                unmeasured_sir.push(stop.clone());
            } else {
                info!(stop, complex, "no ridership; written as zero");
                per_stop.insert(stop.clone(), [[0.0; 24]; 3]);
            }
            continue;
        };
        let share = 1.0 / f64::from(stops_in[complex]);
        per_stop.insert(stop.clone(), counts.map(|day| day.map(|e| e * share)));
    }

    let st_george = per_stop
        .get_mut(ST_GEORGE)
        .context("St George has no ridership")?;
    *st_george = st_george.map(|day| day.map(|e| e / 2.0));
    let spread = 1.0 / f64::from(u32::try_from(unmeasured_sir.len())?);
    let each = st_george.map(|day| day.map(|e| e * spread));
    for stop in &unmeasured_sir {
        per_stop.insert(stop.clone(), each);
    }

    let mut by_complex_stops: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for stop in map_stops {
        by_complex_stops
            .entry(stations[stop].complex_id.as_str())
            .or_default()
            .push(stop.clone());
    }
    let shared = by_complex_stops
        .into_values()
        .filter(|stops| stops.len() > 1)
        .collect();
    Ok(Split {
        per_stop,
        shared,
        estimated: unmeasured_sir,
    })
}

/// Each map stop's share, the stops that are one complex, and the stops
/// whose share is an estimate.
struct Split {
    per_stop: BTreeMap<String, Week>,
    shared: Vec<Vec<String>>,
    estimated: Vec<String>,
}

/// Each month's average day over its year's, per day type, averaged over
/// the years and kept to three places. Taking each year on its own keeps
/// the recovery after 2020 (2021 ended far busier than it began) out of the
/// seasons.
fn month_factors(month_sums: &MonthSums) -> [[f64; 12]; 3] {
    let mut factors = [[0.0; 12]; 3];
    for (&year, sums) in month_sums {
        let days = days_by_type(year, year);
        let month_days = days_by_type_and_month(year, year);
        for day in DayType::ALL {
            let d = day.index();
            let year_average = sums[d].iter().sum::<f64>() / days[d];
            for m in 0..12 {
                factors[d][m] += sums[d][m] / month_days[d][m] / year_average;
            }
        }
    }
    let years = f64::from(LAST_YEAR - FIRST_YEAR + 1);
    factors.map(|day| day.map(|sum| (sum / years * 1000.0).round() / 1000.0))
}

/// The level whose entries are nearest `entries` on the log scale.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is rounded and clamped to 0..=63 first"
)]
fn level(entries: f64, peak: f64) -> usize {
    let scaled = 63.0 * (1.0 + entries.max(0.0)).ln() / (1.0 + peak).ln();
    scaled.round().clamp(0.0, 63.0) as usize
}

/// How many weekdays, Saturdays and Sundays the years had.
fn days_by_type(first: i32, last: i32) -> [f64; 3] {
    days_by_type_and_month(first, last).map(|months| months.iter().sum())
}

/// How many of each day type each month had, over the years.
fn days_by_type_and_month(first: i32, last: i32) -> [[f64; 12]; 3] {
    let mut days = [[0.0; 12]; 3];
    let mut date = NaiveDate::from_ymd_opt(first, 1, 1);
    while let Some(day) = date.filter(|d| d.year() <= last) {
        days[DayType::of(day.weekday()).index()][day.month0() as usize] += 1.0;
        date = day.succ_opt();
    }
    days
}

/// Runs one SoQL query against a data.ny.gov dataset; the sums happen
/// there. With a cache folder, the answer is kept as `<name>.json` and
/// reused on the next run, since each yearly query takes minutes.
async fn query<T: DeserializeOwned>(
    cache: Option<&Path>,
    name: &str,
    dataset: &str,
    params: &[(&str, &str)],
) -> anyhow::Result<T> {
    let kept = cache.map(|dir| dir.join(format!("{name}.json")));
    let text = if let Some(path) = kept.as_deref().filter(|path| path.exists()) {
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?
    } else {
        let url = reqwest::Url::parse_with_params(
            &format!("https://data.ny.gov/resource/{dataset}.json"),
            params,
        )?;
        let mut tries = 0;
        let response = loop {
            tries += 1;
            let response = reqwest::get(url.clone())
                .await
                .with_context(|| format!("requesting {dataset}"))?;
            let status = response.status();
            if status.is_success() {
                break response;
            }
            // A busy server times out now and then; the same query works later.
            let busy = status == reqwest::StatusCode::REQUEST_TIMEOUT
                || status == reqwest::StatusCode::TOO_MANY_REQUESTS
                || status.is_server_error();
            if !busy || tries == MAX_TRIES {
                bail!("data.ny.gov answered {status} for {dataset} {name}");
            }
            info!(name, %status, "trying again in a minute");
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        };
        let text = response.text().await.context("reading the answer")?;
        if let Some(path) = &kept {
            std::fs::write(path, &text).with_context(|| format!("writing {}", path.display()))?;
        }
        text
    };
    serde_json::from_str(&text).with_context(|| format!("parsing the answer from {dataset}"))
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn levels_span_zero_to_the_peak_in_equal_ratios() {
        expect_that!(level(0.0, 7000.0), eq(0));
        expect_that!(level(7000.0, 7000.0), eq(63));
        // Each step is about 15% at this peak, so 10% more is one step at most.
        let a = level(1000.0, 7000.0);
        expect_that!(level(1100.0, 7000.0), any![eq(a), eq(a + 1)]);
    }

    #[gtest]
    fn counts_the_day_types_of_a_year() {
        // 2025 had 52 Saturdays and 52 Sundays; its December 4 of each.
        expect_that!(days_by_type(2025, 2025), eq([261.0, 52.0, 52.0]));
        let december = days_by_type_and_month(2025, 2025).map(|months| months[11]);
        expect_that!(december, eq([23.0, 4.0, 4.0]));
    }
}
