// The trains due at a stop, by line and the way they go, from each train's
// upcoming stops in the MTA's feed.

import { lineOf } from './draw';
import type { SubwayMap } from './geometry';
import type { LiveTrain } from './trains-api';

/** Trains of one line going one way, the next few, soonest first. */
export interface ArrivalGroup {
  route: string;
  direction: 'N' | 'S';
  /** Where they are headed: the last stop of their usual run. */
  to: string;
  /** Seconds from now until each arrives. */
  inSeconds: number[];
}

// Only trains due within this long, and this many per group.
const HORIZON_SECONDS = 60 * 60;
const PER_GROUP = 3;
// A train this many seconds past due may still be at the platform.
const JUST_GONE_SECONDS = 30;
// How many stops ahead the server lists (`UPCOMING_STOPS` in core).
const UPCOMING_STOPS = 14;

/** The trains due at `stationId`, grouped, in line order. */
export function arrivalsAt(
  map: SubwayMap,
  trains: LiveTrain[],
  stationId: string,
  now: number,
): ArrivalGroup[] {
  const groups = new Map<string, ArrivalGroup>();
  const seen = new Set<string>();
  for (const train of trains) {
    if (seen.has(train.tripId)) continue;
    seen.add(train.tripId);
    const due = train.upcoming.find(([station]) => station === stationId)?.[1];
    if (due === undefined) continue;
    const inSeconds = due - now;
    if (inSeconds < -JUST_GONE_SECONDS || inSeconds > HORIZON_SECONDS) continue;
    const route = lineOf(train.route);
    // Trains ending their run here board no one: left out. A full list may
    // just stop listing here, so only a shorter one means the run ends.
    const last = train.upcoming[train.upcoming.length - 1]?.[0];
    if (last === stationId && train.upcoming.length < UPCOMING_STOPS) continue;
    const key = route + train.direction;
    let group = groups.get(key);
    if (!group) {
      group = { route, direction: train.direction, to: headedTo(map, train), inSeconds: [] };
      groups.set(key, group);
    }
    group.inSeconds.push(Math.max(0, inSeconds));
  }
  for (const group of groups.values()) {
    group.inSeconds.sort((a, b) => a - b);
    group.inSeconds = group.inSeconds.slice(0, PER_GROUP);
  }
  return [...groups.values()].sort(
    (a, b) => byRoute(a.route, b.route) || a.direction.localeCompare(b.direction),
  );
}

/** "Now", "1 min", "12 min". */
export function minutesText(seconds: number): string {
  if (seconds < 45) return 'Now';
  return `${String(Math.round(seconds / 60))} min`;
}

// The last stop of the train's own shape, or its line's usual one that way.
function headedTo(map: SubwayMap, train: LiveTrain): string {
  const shape =
    (train.shape ? map.shapes.get(train.shape) : undefined) ??
    map.byRouteDirection.get(train.route + train.direction)?.[0];
  const last = shape?.stops[shape.stops.length - 1]?.[0];
  const name = last ? map.stations.get(last)?.name : undefined;
  return name ?? (train.direction === 'N' ? 'Northbound' : 'Southbound');
}

// Numbers first, then letters, then the shuttles and others.
export function byRoute(a: string, b: string): number {
  const rank = (r: string): number => (/^\d/.test(r) ? 0 : r.length === 1 ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b, 'en', { numeric: true });
}
