// Track geometry from subway-map.json, and where a live train sits on it.
// Coordinates are meters east (x) and south (y) of a point in Manhattan.

// The MTA reports no GPS for subway trains. A moving train is placed between
// its last and next stop by how long it has until it arrives, against a
// travel time guessed from the distance at this speed (meters a second,
// stops included).
const TYPICAL_SPEED = 9;
const MIN_TRAVEL_SECONDS = 45;
const MAX_TRAVEL_SECONDS = 420;
// Predictions this far past their arrival time belong to a train that is
// held or out of service; it is drawn standing at that stop.
const STALE_SECONDS = 600;

export async function loadMap() {
  const response = await fetch('/subway-map.json');
  if (!response.ok) throw new Error('map ' + response.status);
  const raw = await response.json();

  const stations = new Map();
  for (const [id, name, x, y] of raw.stations) stations.set(id, { id, name, x, y });

  const shapes = new Map();
  const byRouteDirection = new Map();
  const byStation = new Map();
  for (const [id, s] of Object.entries(raw.shapes)) {
    const count = s.points.length / 2;
    const xs = new Float64Array(count);
    const ys = new Float64Array(count);
    const along = new Float64Array(count);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      xs[i] = s.points[2 * i];
      ys[i] = s.points[2 * i + 1];
      if (i > 0) along[i] = along[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
      minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]);
      minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]);
    }
    const shape = {
      id, route: s.route, direction: s.direction, trips: s.trips,
      xs, ys, along, length: along[count - 1] || 0,
      stops: s.stops, box: { minX, minY, maxX, maxY },
    };
    shapes.set(id, shape);
    push(byRouteDirection, s.route + s.direction, shape);
    for (const [station] of s.stops) push(byStation, station, shape);
  }
  for (const list of byRouteDirection.values()) list.sort((a, b) => b.trips - a.trips);
  for (const list of byStation.values()) list.sort((a, b) => b.trips - a.trips);

  return { stations, shapes, byRouteDirection, byStation };
}

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

// The point `d` meters along a shape, and the unit vector of travel there.
export function pointAt(shape, d) {
  const { xs, ys, along } = shape;
  const last = along.length - 1;
  if (last < 1) return { x: xs[0], y: ys[0], dx: 1, dy: 0 };
  const clamped = Math.max(0, Math.min(shape.length, d));
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (along[mid] <= clamped) lo = mid; else hi = mid;
  }
  const span = along[hi] - along[lo] || 1;
  const t = (clamped - along[lo]) / span;
  const dx = (xs[hi] - xs[lo]) / span;
  const dy = (ys[hi] - ys[lo]) / span;
  return { x: xs[lo] + (xs[hi] - xs[lo]) * t, y: ys[lo] + (ys[hi] - ys[lo]) * t, dx, dy };
}

// The shape a train runs on and how far along it is, or null when its next
// stop is on no known track. Prefers the shape the trip names, then the
// busiest shape of its route and direction, then any shape through the stop
// (trains rerouted onto another line's track).
export function placeTrain(map, train, now) {
  const found = findShape(map, train);
  if (!found) return null;
  const { shape, index } = found;
  const nextD = shape.stops[index][1];
  const station = train.nextStop;
  const stale = train.arrival == null || now - train.arrival > STALE_SECONDS;
  if (index === 0 || train.motion === 'stopped' || stale) {
    return { shape, d: nextD, stoppedAt: station };
  }
  const prevD = shape.stops[index - 1][1];
  const span = nextD - prevD;
  const travel = Math.max(MIN_TRAVEL_SECONDS, Math.min(MAX_TRAVEL_SECONDS, span / TYPICAL_SPEED));
  const remaining = train.arrival - now;
  const progress = Math.max(0, Math.min(1, 1 - remaining / travel));
  return { shape, d: prevD + span * progress, stoppedAt: progress >= 1 ? station : null };
}

function findShape(map, train) {
  const stopIndex = (shape) => shape.stops.findIndex(([id]) => id === train.nextStop);
  const named = train.shape && map.shapes.get(train.shape);
  if (named) {
    const index = stopIndex(named);
    if (index >= 0) return { shape: named, index };
  }
  const candidates = [
    ...(map.byRouteDirection.get(train.route + train.direction) || []),
    ...(map.byStation.get(train.nextStop) || []).filter((s) => s.direction === train.direction),
  ];
  let fallback = null;
  for (const shape of candidates) {
    const index = stopIndex(shape);
    if (index > 0) return { shape, index };
    if (index === 0 && !fallback) fallback = { shape, index };
  }
  return fallback;
}
