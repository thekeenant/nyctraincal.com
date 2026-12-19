// Track geometry from subway-map.json, and where a live train sits on it.
// Coordinates are meters east (x) and south (y) of a point in Manhattan.

import type { LiveTrain } from './trains-api';

export type Direction = 'N' | 'S';

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Shape {
  id: string;
  route: string;
  direction: Direction;
  trips: number;
  xs: Float64Array;
  ys: Float64Array;
  /** Meters along the shape at each point. */
  along: Float64Array;
  length: number;
  /** Station ids in order, with how far along the shape each one is. */
  stops: [string, number][];
  box: Box;
}

export interface Station {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface Ring {
  xs: number[];
  ys: number[];
  box: Box;
}

export interface SubwayMap {
  stations: Map<string, Station>;
  shapes: Map<string, Shape>;
  byRouteDirection: Map<string, Shape[]>;
  byStation: Map<string, Shape[]>;
  parks: Ring[];
  /** For each station, the others of its complex and the seconds to walk. */
  transfers: Map<string, [string, number][]>;
  /** The rivers, bays and lakes, with their islands as holes. */
  water: Ring[];
}

/** subway-map.json as build-subway-map writes it. */
export interface RawMap {
  stations: [string, string, number, number][];
  shapes: Record<
    string,
    {
      route: string;
      direction: Direction;
      trips: number;
      points: number[];
      stops: [string, number][];
    }
  >;
  parks?: number[][];
  transfers?: [string, string, number][];
  /** Each ring as its first point, then the step to each next one. */
  water?: number[][];
}

export interface Point {
  x: number;
  y: number;
  /** The unit vector of travel. */
  dx: number;
  dy: number;
}

export interface Placed {
  shape: Shape;
  /** Meters along the shape. */
  d: number;
  /** The station the train stands at, if it is standing at one. */
  stoppedAt: string | null;
}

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

// Northbound shapes stand for each line's track; a route with none draws
// its southbound ones.
export function drawnShapes(subway: SubwayMap): Shape[] {
  const all = [...subway.shapes.values()];
  const hasNorth = new Set(all.filter((s) => s.direction === 'N').map((s) => s.route));
  return all.filter((s) => s.direction === 'N' || !hasNorth.has(s.route));
}

export async function loadMap(): Promise<SubwayMap> {
  const response = await fetch('/subway-map.json');
  if (!response.ok) throw new Error(`map ${response.status}`);
  return buildMap((await response.json()) as RawMap);
}

// Corners of the track are rounded into smooth curves, cutting at most this
// far back from each corner on each pass, so straight runs stay straight.
const CORNER_CUTS_METERS = [24, 12, 6];

/**
 * Rounds a track's corners into curves: corner cutting (Chaikin's
 * algorithm, which converges to a quadratic B-spline, a chain of Bézier
 * curves), with each cut no longer than a corner needs.
 */
export function smoothCorners(flat: number[]): number[] {
  let points = flat;
  for (const most of CORNER_CUTS_METERS) {
    const n = points.length / 2;
    if (n < 3) return points;
    const out: number[] = [points[0] ?? 0, points[1] ?? 0];
    for (let i = 0; i < n - 1; i++) {
      const ax = points[2 * i] ?? 0;
      const ay = points[2 * i + 1] ?? 0;
      const bx = points[2 * i + 2] ?? 0;
      const by = points[2 * i + 3] ?? 0;
      const length = Math.hypot(bx - ax, by - ay);
      if (!length) continue;
      const cut = Math.min(0.25, most / length);
      if (i > 0) out.push(ax + (bx - ax) * cut, ay + (by - ay) * cut);
      if (i < n - 2) out.push(bx - (bx - ax) * cut, by - (by - ay) * cut);
    }
    out.push(points[2 * n - 2] ?? 0, points[2 * n - 1] ?? 0);
    points = out;
  }
  return points;
}

function pathLength(flat: number[]): number {
  let total = 0;
  for (let i = 2; i < flat.length; i += 2) {
    total += Math.hypot(
      (flat[i] ?? 0) - (flat[i - 2] ?? 0),
      (flat[i + 1] ?? 0) - (flat[i - 1] ?? 0),
    );
  }
  return total;
}

export function buildMap(raw: RawMap): SubwayMap {
  const stations = new Map<string, Station>();
  for (const [id, name, x, y] of raw.stations) stations.set(id, { id, name, x, y });

  const shapes = new Map<string, Shape>();
  const byRouteDirection = new Map<string, Shape[]>();
  const byStation = new Map<string, Shape[]>();
  for (const [id, s] of Object.entries(raw.shapes)) {
    const points = smoothCorners(s.points);
    const count = points.length / 2;
    const xs = new Float64Array(count);
    const ys = new Float64Array(count);
    const along = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      xs[i] = points[2 * i] ?? 0;
      ys[i] = points[2 * i + 1] ?? 0;
      if (i > 0) {
        along[i] =
          (along[i - 1] ?? 0) +
          Math.hypot((xs[i] ?? 0) - (xs[i - 1] ?? 0), (ys[i] ?? 0) - (ys[i - 1] ?? 0));
      }
    }
    // Smoothing shortens a shape a little; its stops keep their share of it.
    const stretch = (along[count - 1] ?? 0) / (pathLength(s.points) || 1);
    const shape: Shape = {
      id,
      route: s.route,
      direction: s.direction,
      trips: s.trips,
      xs,
      ys,
      along,
      length: along[count - 1] ?? 0,
      stops: s.stops.map(([station, d]): [string, number] => [station, d * stretch]),
      box: boxOf(xs, ys),
    };
    shapes.set(id, shape);
    push(byRouteDirection, s.route + s.direction, shape);
    for (const [station] of s.stops) push(byStation, station, shape);
  }
  for (const list of byRouteDirection.values()) list.sort((a, b) => b.trips - a.trips);
  for (const list of byStation.values()) list.sort((a, b) => b.trips - a.trips);

  const parks = (raw.parks ?? []).map(ringOf);
  const transfers = new Map<string, [string, number][]>();
  for (const [from, to, seconds] of raw.transfers ?? []) push(transfers, from, [to, seconds]);
  const water = (raw.water ?? []).map((steps) => ringOf(pointsOf(steps)));
  return { stations, shapes, byRouteDirection, byStation, parks, water, transfers };
}

// A ring stored as steps, back to points.
function pointsOf(steps: number[]): number[] {
  const flat = steps.slice();
  for (let i = 2; i < flat.length; i++) flat[i] = (flat[i] ?? 0) + (flat[i - 2] ?? 0);
  return flat;
}

function ringOf(flat: number[]): Ring {
  const xs = flat.filter((_, i) => i % 2 === 0);
  const ys = flat.filter((_, i) => i % 2 === 1);
  return { xs, ys, box: boxOf(xs, ys) };
}

function boxOf(xs: ArrayLike<number>, ys: ArrayLike<number>): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] ?? 0;
    const y = ys[i] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The point `d` meters along a shape, and the unit vector of travel there. */
export function pointAt(shape: Shape, d: number): Point {
  const { xs, ys, along } = shape;
  const last = along.length - 1;
  if (last < 1) return { x: xs[0] ?? 0, y: ys[0] ?? 0, dx: 1, dy: 0 };
  const clamped = Math.max(0, Math.min(shape.length, d));
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((along[mid] ?? 0) <= clamped) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo] ?? 0;
  const y0 = ys[lo] ?? 0;
  const a0 = along[lo] ?? 0;
  const span = (along[hi] ?? 0) - a0 || 1;
  const t = (clamped - a0) / span;
  const dx = ((xs[hi] ?? 0) - x0) / span;
  const dy = ((ys[hi] ?? 0) - y0) / span;
  // Near a joint on a gentle bend, the way of travel turns smoothly into
  // the joint's, so anything drawn off to the side (tracks, lanes, cars)
  // bends with no jump. Elsewhere it is the piece's own, so a long piece
  // stays straight; a sharp corner stays a plain corner.
  const into = clamped - a0;
  const blend = Math.min(JOINT_BLEND_METERS, span / 2);
  let wx = dx;
  let wy = dy;
  if (into < blend) {
    const [jx, jy] = jointWay(shape, lo, dx, dy);
    const k = 1 - into / blend;
    wx += (jx - dx) * k;
    wy += (jy - dy) * k;
  } else if (span - into < blend) {
    const [jx, jy] = jointWay(shape, hi, dx, dy);
    const k = 1 - (span - into) / blend;
    wx += (jx - dx) * k;
    wy += (jy - dy) * k;
  }
  const norm = Math.hypot(wx, wy) || 1;
  return { x: x0 + dx * span * t, y: y0 + dy * span * t, dx: wx / norm, dy: wy / norm };
}

// How far before and after a joint the way of travel turns, and the
// sharpest bend (as the cosine of its angle) that is smoothed.
const JOINT_BLEND_METERS = 15;
const SMOOTH_COS = Math.cos(Math.PI / 3);

// The way of travel at joint i: halfway between its two pieces', or, at a
// sharp corner or an end, the piece's own (`ox`, `oy`).
function jointWay({ xs, ys }: Shape, i: number, ox: number, oy: number): [number, number] {
  const n = xs.length;
  if (i <= 0 || i >= n - 1) return [ox, oy];
  const way = (a: number, b: number): [number, number] => {
    const dx = (xs[b] ?? 0) - (xs[a] ?? 0);
    const dy = (ys[b] ?? 0) - (ys[a] ?? 0);
    const l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  const [ax, ay] = way(i - 1, i);
  const [bx, by] = way(i, i + 1);
  if (ax * bx + ay * by < SMOOTH_COS) return [ox, oy];
  const l = Math.hypot(ax + bx, ay + by) || 1;
  return [(ax + bx) / l, (ay + by) / l];
}

interface Found {
  shape: Shape;
  /** The index of the train's next stop in the shape's stops. */
  index: number;
}

// Each poll brings new train objects, so the lookup runs once per poll.
const found = new WeakMap<LiveTrain, Found | null>();

/**
 * The shape a train runs on and how far along it is, or null when its next
 * stop is on no known track. `now` is in seconds since the epoch.
 */
export function placeTrain(map: SubwayMap, train: LiveTrain, now: number): Placed | null {
  let placement = found.get(train);
  if (placement === undefined) {
    placement = findShape(map, train);
    found.set(train, placement);
  }
  return placement && place(placement, train, now);
}

function place({ shape, index }: Found, train: LiveTrain, now: number): Placed {
  const nextD = shape.stops[index]?.[1] ?? 0;
  const station = train.nextStop;
  const stale = train.arrival === null || now - train.arrival > STALE_SECONDS;
  const prev = shape.stops[index - 1];
  if (!prev || train.motion === 'stopped' || stale || train.arrival === null) {
    return { shape, d: nextD, stoppedAt: station };
  }
  const prevD = prev[1];
  const span = nextD - prevD;
  const travel = Math.max(MIN_TRAVEL_SECONDS, Math.min(MAX_TRAVEL_SECONDS, span / TYPICAL_SPEED));
  const remaining = train.arrival - now;
  const progress = Math.max(0, Math.min(1, 1 - remaining / travel));
  return { shape, d: prevD + span * progress, stoppedAt: progress >= 1 ? station : null };
}

// Prefers the shape the trip names, then the busiest shape of its route and
// direction, then any shape through the stop (trains rerouted onto another
// line's track).
function findShape(map: SubwayMap, train: LiveTrain): Found | null {
  const stopIndex = (shape: Shape): number =>
    shape.stops.findIndex(([id]) => id === train.nextStop);
  const named = train.shape === null ? undefined : map.shapes.get(train.shape);
  if (named) {
    const index = stopIndex(named);
    if (index >= 0) return { shape: named, index };
  }
  const candidates = [
    ...(map.byRouteDirection.get(train.route + train.direction) ?? []),
    ...(map.byStation.get(train.nextStop) ?? []).filter((s) => s.direction === train.direction),
  ];
  let fallback: Found | null = null;
  for (const shape of candidates) {
    const index = stopIndex(shape);
    if (index > 0) return { shape, index };
    if (index === 0 && !fallback) fallback = { shape, index };
  }
  return fallback;
}
