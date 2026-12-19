// The backdrop shows one small area of the map, so it builds only the
// track and parks in and around that area, with all the water, and follows
// only the trains heading for a stop on that track: a small part of the
// network and of the trains, which keeps loading and each frame short.

import type { Box, RawMap, SubwayMap } from '../geometry';
import type { LiveTrain } from '../trains-api';

type RawShape = RawMap['shapes'][string];

/** A box of `halfWidth` by `halfHeight` meters each way around a point. */
export function boxAround(x: number, y: number, halfWidth: number, halfHeight: number): Box {
  return { minX: x - halfWidth, minY: y - halfHeight, maxX: x + halfWidth, maxY: y + halfHeight };
}

function inside(box: Box, x: number, y: number): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

/**
 * The stretch of a shape inside the box, from the point before it enters to
 * the point after it last leaves, with its stops measured from the new
 * start; null when no point of it is inside. Lines past the box are never
 * on screen, and every meter of line kept is simulated every frame.
 */
export function trimShape(shape: RawShape, box: Box): RawShape | null {
  const { points } = shape;
  const count = points.length / 2;
  let first = -1;
  let last = -1;
  for (let i = 0; i < count; i++) {
    if (!inside(box, points[2 * i] ?? 0, points[2 * i + 1] ?? 0)) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0) return null;
  first = Math.max(0, first - 1);
  last = Math.min(count - 1, last + 1);
  let start = 0;
  let length = 0;
  for (let i = 1; i <= last; i++) {
    const step = Math.hypot(
      (points[2 * i] ?? 0) - (points[2 * i - 2] ?? 0),
      (points[2 * i + 1] ?? 0) - (points[2 * i - 1] ?? 0),
    );
    if (i <= first) start += step;
    else length += step;
  }
  return {
    ...shape,
    points: points.slice(2 * first, 2 * last + 2),
    stops: shape.stops
      .filter(([, d]) => d >= start && d <= start + length)
      .map(([id, d]): [string, number] => [id, d - start]),
  };
}

// Trimmed shapes of one route and direction that start and end within
// SAME_LINE_METERS of each other and make the same stops share a key.
const SAME_LINE_METERS = 50;
function sameLineKey(shape: RawShape): string {
  const { points } = shape;
  const end = points.length - 2;
  const grid = [points[0], points[1], points[end], points[end + 1]].map((v) =>
    Math.round((v ?? 0) / SAME_LINE_METERS),
  );
  return [shape.route, shape.direction, ...grid, ...shape.stops.map(([id]) => id)].join('|');
}

// Whether a ring's bounding box overlaps the box: a park can cover the
// whole area without a corner in it.
function overlaps(box: Box, flat: number[]): boolean {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const x = flat[i] ?? 0;
    const y = flat[i + 1] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return minX <= box.maxX && maxX >= box.minX && minY <= box.maxY && maxY >= box.minY;
}

/**
 * The map as far as it reaches `box`: each shape's stretch inside it, and
 * the parks that overlap it, and all the water. Stations stay, since shapes name
 * their stops by id.
 */
export function cropMap(raw: RawMap, box: Box): RawMap {
  // A route's variants (a branch, a short turn) are one line near the
  // middle: the busiest of each stands for the rest, and a train on another
  // is placed on it by its route and next stop.
  const busiest = new Map<string, [string, RawShape]>();
  for (const [id, shape] of Object.entries(raw.shapes)) {
    const trimmed = trimShape(shape, box);
    if (!trimmed) continue;
    const key = sameLineKey(trimmed);
    const kept = busiest.get(key);
    if (!kept || kept[1].trips < trimmed.trips) busiest.set(key, [id, trimmed]);
  }
  const shapes: RawMap['shapes'] = {};
  for (const [id, shape] of busiest.values()) shapes[id] = shape;
  return {
    stations: raw.stations,
    shapes,
    // Whole: its rings are stored as steps, so a box check would need them
    // decoded, and the layers skip the rings out of view anyway.
    water: raw.water ?? [],
    parks: (raw.parks ?? []).filter((ring) => overlaps(box, ring)),
  };
}

/**
 * The trains heading for a stop on the kept track, the only ones that can
 * be placed on it; the rest of the network's trains are never looked at.
 */
export function trainsNear(trains: LiveTrain[], map: SubwayMap): LiveTrain[] {
  return trains.filter((train) => map.byStation.has(train.nextStop));
}
