//! Builds `web/subway-map.json`, the track and station geometry the live map
//! draws, from the MTA's static subway GTFS:
//!
//! ```text
//! curl -LO https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip
//! unzip gtfs_subway.zip -d gtfs
//! curl -Lo boroughs.geojson https://data.cityofnewyork.us/resource/gthc-hcne.geojson
//! cargo run -p nyctraincal-server --bin build-subway-map -- gtfs boroughs.geojson
//! ```
//!
//! The borough outlines (NYC Open Data, "Borough Boundaries", shorelines
//! clipped) are drawn faintly behind the lines, simplified much harder than
//! the track.
//!
//! Coordinates are meters east and south of a point in Manhattan, rounded to
//! the meter, and each shape is simplified to within a few meters. That keeps
//! the file small enough to load with the page. Rerun it when the MTA
//! publishes new shapes; the live feed names shapes by these ids.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tracing::info;

/// The projection's origin, near the middle of the system.
const ORIGIN_LAT: f64 = 40.73;
const ORIGIN_LON: f64 = -73.95;
const METERS_PER_DEGREE_LAT: f64 = 110_540.0;
const METERS_PER_DEGREE_LON_AT_EQUATOR: f64 = 111_320.0;
/// Points closer than this to the simplified line are dropped.
const SIMPLIFY_METERS: f64 = 5.0;
const LAND_SIMPLIFY_METERS: f64 = 25.0;
/// Islands and piers smaller than this across are left out.
const MIN_LAND_METERS: f64 = 250.0;

#[derive(serde::Deserialize)]
struct StopRow {
    stop_id: String,
    stop_name: String,
    stop_lat: f64,
    stop_lon: f64,
    location_type: Option<u8>,
}

#[derive(serde::Deserialize)]
#[expect(clippy::struct_field_names, reason = "named for the GTFS columns")]
struct TripRow {
    route_id: String,
    trip_id: String,
    direction_id: u8,
    shape_id: Option<String>,
}

#[derive(serde::Deserialize)]
struct StopTimeRow {
    trip_id: String,
    stop_id: String,
    stop_sequence: u32,
}

#[derive(serde::Deserialize)]
#[expect(clippy::struct_field_names, reason = "named for the GTFS columns")]
struct ShapePointRow {
    shape_id: String,
    shape_pt_sequence: u32,
    shape_pt_lat: f64,
    shape_pt_lon: f64,
}

#[derive(Serialize)]
struct SubwayMap {
    /// `[id, name, x, y]` for every station a shape stops at.
    stations: Vec<(String, String, i64, i64)>,
    shapes: BTreeMap<String, Shape>,
    /// Flat `[x0, y0, x1, y1, ...]` rings of the borough shorelines.
    land: Vec<Vec<i64>>,
}

#[derive(Serialize)]
struct Shape {
    route: String,
    direction: &'static str,
    /// How many scheduled trips use it; the page draws and falls back to the
    /// busiest shapes first.
    trips: usize,
    /// Flat `[x0, y0, x1, y1, ...]`.
    points: Vec<i64>,
    /// `[station id, meters along the shape]`, in running order.
    stops: Vec<(String, i64)>,
}

#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

fn project(lat: f64, lon: f64) -> Point {
    let lon_scale = METERS_PER_DEGREE_LON_AT_EQUATOR * ORIGIN_LAT.to_radians().cos();
    Point {
        x: (lon - ORIGIN_LON) * lon_scale,
        y: (ORIGIN_LAT - lat) * METERS_PER_DEGREE_LAT,
    }
}

fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_target(false).init();
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let (Some(dir), Some(boroughs)) = (args.next(), args.next()) else {
        bail!("usage: build-subway-map <unzipped gtfs_subway folder> <boroughs.geojson>");
    };
    let land = land_outlines(&boroughs)?;

    let stops: Vec<StopRow> = read(&dir, "stops.txt")?;
    let trips: Vec<TripRow> = read(&dir, "trips.txt")?;
    let stop_times: Vec<StopTimeRow> = read(&dir, "stop_times.txt")?;
    let shape_points: Vec<ShapePointRow> = read(&dir, "shapes.txt")?;

    // One trip stands for each shape; all trips on a shape stop alike.
    let mut trip_counts: HashMap<&str, usize> = HashMap::new();
    let mut sample_trip: HashMap<&str, &TripRow> = HashMap::new();
    for trip in &trips {
        let Some(shape) = trip.shape_id.as_deref().filter(|s| !s.is_empty()) else {
            continue;
        };
        *trip_counts.entry(shape).or_default() += 1;
        sample_trip.entry(shape).or_insert(trip);
    }
    let sample_trip_ids: HashMap<&str, &str> = sample_trip
        .iter()
        .map(|(shape, trip)| (trip.trip_id.as_str(), *shape))
        .collect();

    let mut stops_by_shape: HashMap<&str, Vec<(u32, &str)>> = HashMap::new();
    for row in &stop_times {
        if let Some(shape) = sample_trip_ids.get(row.trip_id.as_str()) {
            stops_by_shape
                .entry(shape)
                .or_default()
                .push((row.stop_sequence, station_of(&row.stop_id)));
        }
    }

    let mut points_by_shape: HashMap<&str, Vec<(u32, Point)>> = HashMap::new();
    for row in &shape_points {
        points_by_shape
            .entry(row.shape_id.as_str())
            .or_default()
            .push((
                row.shape_pt_sequence,
                project(row.shape_pt_lat, row.shape_pt_lon),
            ));
    }

    let station_points: HashMap<&str, (&str, Point)> = stops
        .iter()
        .filter(|s| s.location_type == Some(1))
        .map(|s| {
            (
                s.stop_id.as_str(),
                (s.stop_name.as_str(), project(s.stop_lat, s.stop_lon)),
            )
        })
        .collect();

    let mut shapes = BTreeMap::new();
    let mut used_stations = BTreeMap::new();
    for (shape_id, trip) in &sample_trip {
        let (Some(points), Some(stop_list)) = (
            points_by_shape.get_mut(shape_id),
            stops_by_shape.get_mut(shape_id),
        ) else {
            continue;
        };
        points.sort_by_key(|(seq, _)| *seq);
        stop_list.sort_by_key(|(seq, _)| *seq);
        let line = simplify(
            &points.iter().map(|(_, p)| *p).collect::<Vec<_>>(),
            SIMPLIFY_METERS,
        );

        let mut placed = Vec::new();
        let mut from_segment = 0;
        for (_, station) in stop_list.iter() {
            let Some((name, at)) = station_points.get(station) else {
                continue;
            };
            let (segment, along) = locate(&line, *at, from_segment);
            from_segment = segment;
            placed.push(((*station).to_owned(), meters(along)));
            used_stations.insert((*station).to_owned(), ((*name).to_owned(), *at));
        }

        shapes.insert(
            (*shape_id).to_owned(),
            Shape {
                route: trip.route_id.clone(),
                direction: if trip.direction_id == 0 { "N" } else { "S" },
                trips: trip_counts.get(shape_id).copied().unwrap_or_default(),
                points: line
                    .iter()
                    .flat_map(|p| [meters(p.x), meters(p.y)])
                    .collect(),
                stops: placed,
            },
        );
    }

    write_map(&SubwayMap {
        stations: used_stations
            .into_iter()
            .map(|(id, (name, p))| (id, name, meters(p.x), meters(p.y)))
            .collect(),
        shapes,
        land,
    })
}

fn write_map(map: &SubwayMap) -> anyhow::Result<()> {
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/subway-map.json");
    let json = serde_json::to_string(map)?;
    std::fs::write(&out, &json).with_context(|| format!("writing {}", out.display()))?;
    info!(
        path = %out.display(),
        bytes = json.len(),
        shapes = map.shapes.len(),
        stations = map.stations.len(),
        "saved"
    );
    Ok(())
}

fn read<T: DeserializeOwned>(dir: &Path, file: &str) -> anyhow::Result<Vec<T>> {
    let path = dir.join(file);
    let mut reader =
        csv::Reader::from_path(&path).with_context(|| format!("opening {}", path.display()))?;
    reader
        .deserialize()
        .collect::<Result<_, _>>()
        .with_context(|| format!("reading {}", path.display()))
}

/// `A27N` and `A27S` are platforms of station `A27`.
fn station_of(stop_id: &str) -> &str {
    stop_id.strip_suffix(['N', 'S']).unwrap_or(stop_id)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the system spans about 50 km, far inside i64"
)]
fn meters(value: f64) -> i64 {
    value.round() as i64
}

/// Every outer ring of the borough multipolygons, projected and simplified.
fn land_outlines(path: &Path) -> anyhow::Result<Vec<Vec<i64>>> {
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let geojson: serde_json::Value = serde_json::from_str(&text)?;
    let Some(features) = geojson["features"].as_array() else {
        bail!("{} has no features", path.display());
    };
    let mut rings = Vec::new();
    for feature in features {
        let Some(polygons) = feature["geometry"]["coordinates"].as_array() else {
            continue;
        };
        for polygon in polygons {
            // The first ring of each polygon is its outline; the rest are holes.
            let Some(outer) = polygon.get(0).and_then(serde_json::Value::as_array) else {
                continue;
            };
            let points: Vec<Point> = outer
                .iter()
                .filter_map(|p| Some(project(p.get(1)?.as_f64()?, p.get(0)?.as_f64()?)))
                .collect();
            let (min_x, max_x) = points.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| {
                (lo.min(p.x), hi.max(p.x))
            });
            let (min_y, max_y) = points.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| {
                (lo.min(p.y), hi.max(p.y))
            });
            if (max_x - min_x).max(max_y - min_y) < MIN_LAND_METERS {
                continue;
            }
            let ring = simplify(&points, LAND_SIMPLIFY_METERS);
            if ring.len() >= 4 {
                rings.push(
                    ring.iter()
                        .flat_map(|p| [meters(p.x), meters(p.y)])
                        .collect(),
                );
            }
        }
    }
    info!(rings = rings.len(), "land");
    Ok(rings)
}

/// Ramer-Douglas-Peucker: keeps the points that bend the line by more than
/// `tolerance` meters.
fn simplify(points: &[Point], tolerance: f64) -> Vec<Point> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    let mut ranges = vec![(0, points.len() - 1)];
    while let Some((first, last)) = ranges.pop() {
        let (mut farthest, mut distance) = (first, 0.0);
        for i in first + 1..last {
            let d = distance_to_segment(points[i], points[first], points[last]).0;
            if d > distance {
                (farthest, distance) = (i, d);
            }
        }
        if distance > tolerance {
            keep[farthest] = true;
            ranges.push((first, farthest));
            ranges.push((farthest, last));
        }
    }
    points
        .iter()
        .zip(keep)
        .filter_map(|(p, k)| k.then_some(*p))
        .collect()
}

/// Distance from `p` to segment `a`-`b`, and how far along it the closest
/// point lies (0 to 1).
fn distance_to_segment(p: Point, a: Point, b: Point) -> (f64, f64) {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let length_squared = dx * dx + dy * dy;
    let t = if length_squared == 0.0 {
        0.0
    } else {
        (((p.x - a.x) * dx + (p.y - a.y) * dy) / length_squared).clamp(0.0, 1.0)
    };
    let (cx, cy) = (a.x + t * dx, a.y + t * dy);
    (((p.x - cx).powi(2) + (p.y - cy).powi(2)).sqrt(), t)
}

/// The segment of `line` nearest `p`, at or after `from_segment` so stops stay
/// in running order on lines that pass near themselves, and the distance
/// along the line to that point.
fn locate(line: &[Point], p: Point, from_segment: usize) -> (usize, f64) {
    let mut walked = 0.0;
    let mut best = (from_segment, f64::INFINITY, 0.0);
    for (i, pair) in line.windows(2).enumerate() {
        let [a, b] = [pair[0], pair[1]];
        let length = ((b.x - a.x).powi(2) + (b.y - a.y).powi(2)).sqrt();
        if i >= from_segment {
            let (distance, t) = distance_to_segment(p, a, b);
            if distance < best.1 {
                best = (i, distance, walked + t * length);
            }
        }
        walked += length;
    }
    (best.0, best.2)
}
