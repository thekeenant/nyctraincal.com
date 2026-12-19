// How many made-up people the map shows: on each platform and in each car
// of a train new to the map, from real ridership at the shared clock's
// time once it has loaded, and from fixed made-up counts until then.

import { SEATS_PER_CAR } from './car-doors';
import { shareOfText } from './crowd-clock';
import type { Ridership } from './ridership';
import { MAX_SEEDED_PER_CAR } from './seeded-riders';

// Without ridership, each platform keeps between these many people waiting,
// and a station short of its crowd gets another this often a second.
const MIN_CROWD = 5;
const MAX_CROWD = 30;
const ARRIVALS_PER_STATION_SECOND = 0.5;
// With it, a platform keeps MOST_CROWD * sqrt(busyness) and gains
// MOST_ARRIVALS * sqrt(busyness) a second: the square root keeps ordinary
// stops visible next to Midtown, a hundred times busier.
const MOST_CROWD = 40;
const MOST_ARRIVALS = 1;

export interface PlatformCrowd {
  /** How many people the platform keeps waiting. */
  target: number;
  /** How often one more comes, per second. */
  rate: number;
}

/** The crowd `station` keeps at `now` (seconds since the epoch). */
export function platformCrowd(
  ridership: Ridership | null,
  station: string,
  now: number,
): PlatformCrowd {
  const busyness = ridership?.busyness(station, new Date(now * 1000));
  if (busyness === undefined) {
    return {
      target: Math.round(MIN_CROWD + (MAX_CROWD - MIN_CROWD) * shareOfText(`${station}crowd`)),
      rate: ARRIVALS_PER_STATION_SECOND,
    };
  }
  const share = Math.sqrt(busyness);
  return { target: Math.round(MOST_CROWD * share), rate: MOST_ARRIVALS * share };
}

// A train's own spread: how much fuller or emptier than its stations
// alone say, the same for everyone. Most trains land within about half to
// twice their stations' figure, and a few well outside it.
const SPREAD = 0.6;
// How far its stations alone can make a train fuller or emptier than the
// hour's average.
const STATIONS_LOW = 0.3;
const STATIONS_HIGH = 2.5;
// How many of its next stops say how busy a train is.
const STOPS_COUNTED = 5;

/**
 * How full a train is next to the average train at the same hour: 1 for
 * average. From how busy its next stops are against a typical station
 * (the square root, so Midtown, a hundred times busier than a quiet stop,
 * makes a train a few times fuller), times a spread of its own from its
 * trip, so some run packed, some half full and some nearly empty.
 */
export function trainLoad(
  ridership: Ridership,
  tripId: string,
  ahead: string[],
  date: Date,
): number {
  const typical = ridership.typicalBusyness(date);
  const busy = ahead
    .slice(0, STOPS_COUNTED)
    .map((id) => ridership.busyness(id, date))
    .filter((b) => b !== undefined);
  const mean = busy.length ? busy.reduce((a, b) => a + b, 0) / busy.length : typical;
  const stations =
    typical > 0 ? Math.min(STATIONS_HIGH, Math.max(STATIONS_LOW, Math.sqrt(mean / typical))) : 1;
  // A normal draw from two shares of the trip (Box-Muller), made a factor
  // whose average is 1.
  const u = Math.max(1e-6, shareOfText(`${tripId}load`));
  const v = shareOfText(`${tripId}load2`);
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return stations * Math.exp(SPREAD * z - (SPREAD * SPREAD) / 2);
}

/**
 * About how many riders sit in each car of a train new to the map at
 * `now`, `load` times as full as the average train: from nearly none
 * overnight to every seat in the rush, and fewer or more by the train.
 */
export function ridersPerSeatedCar(
  ridership: Ridership | null,
  now: number | null,
  load: number,
): number {
  if (!ridership || now === null) return MAX_SEEDED_PER_CAR / 2;
  const busy = ridership.systemFactor(new Date(now * 1000));
  return Math.min(SEATS_PER_CAR, SEATS_PER_CAR * busy * load);
}
