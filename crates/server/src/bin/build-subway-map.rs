//! Builds `web/subway-map.json`, the track and station geometry the live map
//! draws, from the MTA's static subway GTFS:
//!
//! ```text
//! curl -LO https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip
//! unzip gtfs_subway.zip -d gtfs
//! curl -Lo boroughs.geojson https://data.cityofnewyork.us/resource/gthc-hcne.geojson
//! curl -Lo water.geojson 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Hydro/MapServer/1/query?where=1%3D1&geometry=-74.35,40.45,-73.6,40.97&geometryType=esriGeometryEnvelope&inSR=4326&outFields=NAME&outSR=4326&f=geojson'
//! curl -Lo parks.geojson 'https://data.cityofnewyork.us/resource/enfh-gkve.geojson?$limit=50000'
//! curl -Lo more-parks.geojson -A nyctraincal-map-builder \
//!   'https://nominatim.openstreetmap.org/lookup?format=geojson&polygon_geojson=1&osm_ids=R20812866,W608663280,W25428484,W33819583,R13410907,W118524694,W367660740,W56469108,W367859701'
//! cargo run -p nyctraincal-server --bin build-subway-map -- \
//!   gtfs boroughs.geojson water.geojson parks.geojson more-parks.geojson
//! ```
//!
//! The water is the Census Bureau's TIGER areal hydrography (rivers, bays,
//! the ocean and lakes, through TIGERweb), merged into one shape and cut to
//! `WATER_BOUNDS`; the page shades it and draws the shoreline along its edge.
//! The parks are NYC Parks' properties (NYC Open Data, "Parks
//! Properties") with the sizeable kinds kept, plus the parks the city does
//! not run, from OpenStreetMap: Hudson River Park, Domino Park, Gantry Plaza,
//! Marsha P. Johnson, Shirley Chisholm, Riverbank and Roberto Clemente State
//! Parks, all of Brooklyn Bridge Park, and Hunter's Point South. They are cut
//! to the borough land (NYC Open Data, "Borough Boundaries", shorelines
//! clipped) and out of the water, so no park reaches past the shore.
//!
//! Coordinates are meters east and south of a point in Manhattan, rounded to
//! the meter, and each shape is simplified to within a few meters. That keeps
//! the file small enough to load with the page. Rerun it when the MTA
//! publishes new shapes; the live feed names shapes by these ids.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use geo::{Area, BooleanOps, Buffer, Coord, LineString, MultiPolygon, Polygon, Rect};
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
/// A turn sharper than this at one point (the cosine of the angle between
/// the way in and the way out, so 0.5 is 60 degrees) is not track: after
/// simplifying, real track turns at most 45 degrees at a point. The MTA's
/// N, R and W shapes detour out to a nearby station's position and back at
/// Canal St, which drew as a squared-off loop.
const SPIKE_COS: f64 = 0.5;
const PARK_SIMPLIFY_METERS: f64 = 4.0;
/// The water is drawn as soft shading, so it needs no street precision;
/// this much keeps the file small.
const WATER_SIMPLIFY_METERS: f64 = 20.0;
/// Parks reach this far out over the real water, so where the simplified
/// water's edge falls short of the shore, the green still meets it.
const PARK_SHORE_REACH_METERS: f64 = 25.0;
/// The box the water is drawn in, in degrees west, south, east and north,
/// a few kilometers past the system on every side. The TIGERweb query above
/// asks for the same box.
const WATER_BOUNDS: [f64; 4] = [-74.35, 40.45, -73.6, 40.97];
/// Ponds and islands smaller than this (about 12 acres, a little under
/// Liberty Island) are left out: they do not read at map zoom.
const MIN_WATER_SQUARE_METERS: f64 = 50_000.0;
/// Park pieces smaller than this (about 2.5 acres) are left out: playgrounds,
/// gardens and triangles would only speckle the map.
const MIN_PARK_SQUARE_METERS: f64 = 10_000.0;
/// NYC Parks property kinds that are not a park to look at: highway verges,
/// medians, cemeteries, depots, empty lots.
const NOT_PARKS: [&str; 9] = [
    "Parkway",
    "Strip",
    "Mall",
    "Triangle/Plaza",
    "Cemetery",
    "Buildings/Institutions",
    "Operations",
    "Lot",
    "Undeveloped",
];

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
struct TransferRow {
    from_stop_id: String,
    to_stop_id: String,
    min_transfer_time: Option<u32>,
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
    /// Flat `[x0, y0, x1, y1, ...]` outlines of the parks and of the ponds
    /// in them; none overlap, so the page fills them even-odd.
    parks: Vec<Vec<i64>>,
    /// `[from station, to station, seconds]`: the MTA's free transfers
    /// between different stations of one complex, walked in about that long.
    transfers: Vec<(String, String, u32)>,
    /// Outlines of the water and of the islands in it, filled even-odd like
    /// the parks, as steps: `[x0, y0, x1 - x0, y1 - y0, ...]`, which gzip
    /// packs to about half the size of plain points.
    water: Vec<Vec<i64>>,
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

#[expect(
    clippy::too_many_lines,
    reason = "one pass from the GTFS tables to the map; split, it would hand a dozen lookups around"
)]
fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_target(false).init();
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let (Some(dir), Some(boroughs), Some(water)) = (args.next(), args.next(), args.next()) else {
        bail!(
            "usage: build-subway-map <gtfs folder> <boroughs.geojson> <water.geojson> [parks.geojson ...]"
        );
    };
    let land = polygons_in(&[boroughs])?;
    let water = water_shape(&water)?;
    let drawn_water = without_small(
        &simplified(&water, WATER_SIMPLIFY_METERS),
        MIN_WATER_SQUARE_METERS,
    );
    let parks = park_shape(&args.collect::<Vec<_>>(), &land, &water, &drawn_water)?;

    let stops: Vec<StopRow> = read(&dir, "stops.txt")?;
    let trips: Vec<TripRow> = read(&dir, "trips.txt")?;
    let stop_times: Vec<StopTimeRow> = read(&dir, "stop_times.txt")?;
    let shape_points: Vec<ShapePointRow> = read(&dir, "shapes.txt")?;
    let transfer_rows: Vec<TransferRow> = read(&dir, "transfers.txt")?;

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
        let line = without_spikes(simplify(
            &points.iter().map(|(_, p)| *p).collect::<Vec<_>>(),
            SIMPLIFY_METERS,
        ));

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

    // Changes between stations the map shows; a station's transfer to
    // itself is a change of platform there, which every station allows.
    let mut transfers: Vec<(String, String, u32)> = transfer_rows
        .into_iter()
        .filter(|t| {
            t.from_stop_id != t.to_stop_id
                && used_stations.contains_key(&t.from_stop_id)
                && used_stations.contains_key(&t.to_stop_id)
        })
        .map(|t| {
            (
                t.from_stop_id,
                t.to_stop_id,
                t.min_transfer_time.unwrap_or(180),
            )
        })
        .collect();
    transfers.sort();
    write_map(&SubwayMap {
        transfers,
        stations: used_stations
            .into_iter()
            .map(|(id, (name, p))| (id, name, meters(p.x), meters(p.y)))
            .collect(),
        shapes,
        parks: flat_rings(&parks, PARK_SIMPLIFY_METERS),
        // Already simplified; this only rounds.
        water: flat_rings(&drawn_water, 0.0)
            .into_iter()
            .map(|ring| steps(&ring))
            .collect(),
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

/// All the water in these hydrography features, merged, cut to
/// `WATER_BOUNDS`, and without small ponds and islands.
fn water_shape(path: &Path) -> anyhow::Result<MultiPolygon> {
    let [west, south, east, north] = WATER_BOUNDS;
    let (corner, opposite) = (project(north, west), project(south, east));
    let bounds = Rect::new(
        Coord {
            x: corner.x,
            y: corner.y,
        },
        Coord {
            x: opposite.x,
            y: opposite.y,
        },
    )
    .to_polygon();
    let pieces = polygons_in(&[path.to_path_buf()])?;
    let water = without_small(
        &geo::unary_union(&pieces).intersection(&bounds),
        MIN_WATER_SQUARE_METERS,
    );
    info!(pieces = pieces.len(), shapes = water.0.len(), "water");
    Ok(water)
}

/// Every sizeable park in these GeoJSON files, merged, cut to the land,
/// reaching out over the real water near it, and cut out of the water as
/// drawn: so no green lies on the drawn water and none stops short of it.
/// Holes in the sources are dropped: they are small and the fill reads as
/// one. The ponds cut out show as water.
fn park_shape(
    paths: &[PathBuf],
    land: &[Polygon],
    water: &MultiPolygon,
    drawn_water: &MultiPolygon,
) -> anyhow::Result<MultiPolygon> {
    let mut outlines = Vec::new();
    for path in paths {
        for feature in features(path)? {
            let kind = feature["properties"]["typecategory"].as_str();
            if kind.is_some_and(|k| NOT_PARKS.contains(&k)) {
                continue;
            }
            outlines.extend(
                polygons_of(&feature["geometry"])
                    .into_iter()
                    .map(|p| Polygon::new(p.exterior().clone(), Vec::new())),
            );
        }
    }
    let on_land = geo::unary_union(&outlines).intersection(&geo::unary_union(land));
    let near_shore = on_land.buffer(PARK_SHORE_REACH_METERS).intersection(water);
    let parks = without_small(
        &on_land.union(&near_shore).difference(drawn_water),
        MIN_PARK_SQUARE_METERS,
    );
    info!(shapes = parks.0.len(), "parks");
    Ok(parks)
}

/// The shape without the pieces, and the holes, smaller than `min_area`
/// square meters.
fn without_small(shape: &MultiPolygon, min_area: f64) -> MultiPolygon {
    shape
        .iter()
        .filter(|p| p.unsigned_area() >= min_area)
        .map(|p| {
            let holes = p
                .interiors()
                .iter()
                .filter(|ring| signed_area(&points_of(ring)).abs() >= min_area)
                .cloned()
                .collect();
            Polygon::new(p.exterior().clone(), holes)
        })
        .collect()
}

/// The shape with each outline and hole simplified to within `tolerance`.
fn simplified(shape: &MultiPolygon, tolerance: f64) -> MultiPolygon {
    let ring = |line: &LineString| -> LineString {
        simplify(&points_of(line), tolerance)
            .into_iter()
            .map(|p| Coord { x: p.x, y: p.y })
            .collect()
    };
    shape
        .iter()
        .map(|p| Polygon::new(ring(p.exterior()), p.interiors().iter().map(ring).collect()))
        .collect()
}

/// A flat ring as its first point and then each step to the next.
fn steps(ring: &[i64]) -> Vec<i64> {
    ring.iter()
        .enumerate()
        .map(|(i, v)| if i < 2 { *v } else { v - ring[i - 2] })
        .collect()
}

/// Every outline and hole of the shape, simplified and rounded.
fn flat_rings(shape: &MultiPolygon, tolerance: f64) -> Vec<Vec<i64>> {
    shape
        .iter()
        .flat_map(|p| std::iter::once(p.exterior()).chain(p.interiors()))
        .filter_map(|ring| flat_ring(&points_of(ring), tolerance))
        .collect()
}

fn points_of(ring: &LineString) -> Vec<Point> {
    ring.coords().map(|c| Point { x: c.x, y: c.y }).collect()
}

/// Every polygon in these GeoJSON files, projected.
fn polygons_in(paths: &[PathBuf]) -> anyhow::Result<Vec<Polygon>> {
    let mut polygons = Vec::new();
    for path in paths {
        for feature in features(path)? {
            polygons.extend(polygons_of(&feature["geometry"]));
        }
    }
    Ok(polygons)
}

fn features(path: &Path) -> anyhow::Result<Vec<serde_json::Value>> {
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut geojson: serde_json::Value = serde_json::from_str(&text)?;
    let serde_json::Value::Array(features) = geojson["features"].take() else {
        bail!("{} has no features", path.display());
    };
    Ok(features)
}

/// The projected polygons of a Polygon or MultiPolygon, holes and all.
fn polygons_of(geometry: &serde_json::Value) -> Vec<Polygon> {
    let polygons: Vec<&serde_json::Value> = match geometry["type"].as_str() {
        Some("Polygon") => vec![&geometry["coordinates"]],
        Some("MultiPolygon") => geometry["coordinates"]
            .as_array()
            .map(|all| all.iter().collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    polygons
        .into_iter()
        .filter_map(|polygon| {
            // The first ring of each polygon is its outline; the rest are holes.
            let mut rings = polygon.as_array()?.iter().map(|ring| {
                ring.as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|p| {
                        let at = project(p.get(1)?.as_f64()?, p.get(0)?.as_f64()?);
                        Some(Coord { x: at.x, y: at.y })
                    })
                    .collect::<LineString>()
            });
            let outline = rings.next()?;
            Some(Polygon::new(outline, rings.collect()))
        })
        .collect()
}

/// Square meters inside a ring (the shoelace formula), negative when it runs
/// the other way round.
fn signed_area(points: &[Point]) -> f64 {
    let twice: f64 = points
        .iter()
        .zip(points.iter().cycle().skip(1))
        .map(|(a, b)| a.x * b.y - b.x * a.y)
        .sum();
    twice / 2.0
}

/// A ring simplified and rounded to `[x0, y0, x1, y1, ...]`, or nothing when
/// too few points are left to enclose anything.
fn flat_ring(points: &[Point], tolerance: f64) -> Option<Vec<i64>> {
    let ring = simplify(points, tolerance);
    (ring.len() >= 4).then(|| {
        ring.iter()
            .flat_map(|p| [meters(p.x), meters(p.y)])
            .collect()
    })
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

/// Drops the points where the line doubles back on itself (see `SPIKE_COS`),
/// and repeated points, until none is left. A spike can hide another behind
/// it, so it goes round again after each pass that dropped one.
fn without_spikes(mut line: Vec<Point>) -> Vec<Point> {
    loop {
        let before = line.len();
        let mut i = 1;
        while i + 1 < line.len() {
            let [before, at, after] = [line[i - 1], line[i], line[i + 1]];
            let (in_x, in_y) = (at.x - before.x, at.y - before.y);
            let (out_x, out_y) = (after.x - at.x, after.y - at.y);
            let length = in_x.hypot(in_y) * out_x.hypot(out_y);
            if length == 0.0 || (in_x * out_x + in_y * out_y) / length < SPIKE_COS {
                line.remove(i);
            } else {
                i += 1;
            }
        }
        if line.len() == before {
            return line;
        }
    }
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

#[cfg(test)]
mod tests {
    use geo::polygon;

    use super::*;

    fn line(points: &[(f64, f64)]) -> Vec<Point> {
        points.iter().map(|&(x, y)| Point { x, y }).collect()
    }

    fn xs(points: &[Point]) -> Vec<(f64, f64)> {
        points.iter().map(|p| (p.x, p.y)).collect()
    }

    #[test]
    fn drops_a_spike_out_to_a_station_and_back() {
        // Up a street, out 100 m to a station and back, then on up.
        let spiked = line(&[
            (0.0, 0.0),
            (0.0, 100.0),
            (100.0, 100.0),
            (0.0, 100.0),
            (0.0, 200.0),
        ]);
        assert_eq!(
            xs(&without_spikes(spiked)),
            [(0.0, 0.0), (0.0, 100.0), (0.0, 200.0)]
        );
    }

    #[test]
    fn drops_a_detour_that_turns_too_sharply_to_be_track() {
        // Up a street, then a right angle off it and back up.
        let detour = line(&[(0.0, 0.0), (0.0, 100.0), (60.0, 160.0), (0.0, 260.0)]);
        assert!(without_spikes(detour).len() < 4);
    }

    #[test]
    fn keeps_a_tight_real_curve() {
        // A loop drawn in 45 degree turns is track.
        let loop_ = line(&[
            (0.0, 0.0),
            (10.0, 0.0),
            (17.0, 7.0),
            (17.0, 17.0),
            (10.0, 24.0),
            (0.0, 24.0),
        ]);
        assert_eq!(without_spikes(loop_.clone()).len(), loop_.len());
    }

    #[test]
    fn drops_small_pieces_and_small_holes() {
        let lake = polygon![
            exterior: [(x: 0.0, y: 0.0), (x: 1000.0, y: 0.0), (x: 1000.0, y: 1000.0), (x: 0.0, y: 1000.0)],
            interiors: [
                [(x: 100.0, y: 100.0), (x: 110.0, y: 100.0), (x: 110.0, y: 110.0)],
                [(x: 200.0, y: 200.0), (x: 600.0, y: 200.0), (x: 600.0, y: 600.0), (x: 200.0, y: 600.0)],
            ],
        ];
        let pond = polygon![(x: 2000.0, y: 0.0), (x: 2010.0, y: 0.0), (x: 2010.0, y: 10.0)];
        let kept = without_small(&MultiPolygon::new(vec![lake, pond]), 10_000.0);
        assert_eq!(kept.0.len(), 1);
        assert_eq!(kept.0[0].interiors().len(), 1);
    }

    #[test]
    fn writes_a_ring_as_its_first_point_then_steps() {
        assert_eq!(steps(&[10, 20, 15, 25, 5, 5]), [10, 20, 5, 5, -10, -20]);
    }
}
