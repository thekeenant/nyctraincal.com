// The plain lines the station and train cards show from the ridership
// data: how many people come into a station in this hour on this kind of
// day, and about how full a car is.

import type { DayType, StationHour } from './ridership';

const DAYS: Record<DayType, string> = {
  weekday: 'weekdays',
  saturday: 'Saturdays',
  sunday: 'Sundays',
};

/** A count rounded to two figures, so it does not read as exact: 9,489 is 9,500. */
export function roughly(n: number): number {
  if (n < 1) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return Math.round(n / step) * step;
}

/** 0 is midnight, 12 noon, 8 is 8am and 18 is 6pm. */
export function hourText(hour: number): string {
  if (hour === 0) return 'midnight';
  if (hour === 12) return 'noon';
  return hour < 12 ? `${String(hour)}am` : `${String(hour - 12)}pm`;
}

/** "About 9,500 people come in here around 8am on weekdays", and so on. */
export function stationLine(at: StationHour): string {
  const n = roughly(at.entries);
  const when = `around ${hourText(at.hour)} on ${DAYS[at.day]}`;
  if (n === 0) return `Hardly anyone comes in here ${when}.`;
  const who = n === 1 ? 'About 1 person comes' : `About ${n.toLocaleString('en-US')} people come`;
  // A station that is one with others is counted as one; say so.
  const with_ = at.shared ? ', counting the stations it connects to' : '';
  return `${who} in here ${when}${with_}.`;
}

/** "About 27 riders a car on this train (an estimate from MTA ridership)". */
export function ridersPerCarLine(riders: number): string {
  const n = Math.round(riders);
  const count = n < 1 ? 'Under 1 rider' : n === 1 ? 'About 1 rider' : `About ${String(n)} riders`;
  return `${count} a car on this train (an estimate from MTA ridership)`;
}
