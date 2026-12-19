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

/**
 * Up to this many riders in a car of a train new to the map at `now`: by
 * how busy the whole system is then, from 1 overnight to every seat in the
 * rush.
 */
export function mostPerCar(ridership: Ridership | null, now: number | null): number {
  if (!ridership || now === null) return MAX_SEEDED_PER_CAR;
  const busy = ridership.systemFactor(new Date(now * 1000));
  return Math.round(1 + (SEATS_PER_CAR - 1) * busy);
}
