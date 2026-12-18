// /api/trains.json, as the server's `LiveTrains` serializes it.

import type { Direction } from './geometry';

export interface LiveTrain {
  tripId: string;
  route: string;
  direction: Direction;
  /** The static GTFS shape the trip names, when it names a numbered one. */
  shape: string | null;
  /** The station id (no N or S suffix) the train stops at next. */
  nextStop: string;
  /** When it reaches `nextStop`, in seconds since the epoch. */
  arrival: number | null;
  motion: 'stopped' | 'moving';
  /**
   * The stops ahead with their predicted arrival times, `nextStop` first:
   * station id and seconds since the epoch.
   */
  upcoming: [string, number][];
}

export interface LiveTrains {
  /** The server's clock when it read the feeds, in seconds since the epoch. */
  generatedAt: number;
  trains: LiveTrain[];
}

export async function fetchTrains(): Promise<LiveTrains> {
  const response = await fetch('/api/trains.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`trains ${response.status}`);
  return (await response.json()) as LiveTrains;
}
