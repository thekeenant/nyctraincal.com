// How busy each station really is, from the MTA's hourly entry counts
// averaged over five years (web/ridership.json, written by the
// build-ridership binary, whose doc comment has the source and method).
// Everything here is a pure lookup; the crowd decides what to draw from it.
//
// Turning these into dots (a suggestion; people.ts owns the numbers):
// - A station's crowd target: round(MAX_CROWD * sqrt(busyness)). The square
//   root keeps ordinary stops visible next to Midtown, which is a hundred
//   times busier than a Rockaway stop. With MAX_CROWD 40, on a December
//   weekday each of Times Sq's four stops holds about 20 dots at 8am, Church
//   Av (F, G) about 8 at 1pm, Broad Channel none at 3am; the whole map about
//   5,300 at 8am and 700 at 3am (today's 5 to 30 a stop is about 8,700).
// - Arrivals a second: ARRIVALS_MAX * sqrt(busyness), with ARRIVALS_MAX
//   about 1, so a crowd refills as fast as it boards at busy stops.
// - Riders seeded per car: 1 up to round(1 + 9 * systemFactor), so cars run
//   near empty overnight and fullest in the rush hours. (Real cars average
//   roughly 27 riders at 8am and 2 at 3am.)

/** web/ridership.json as build-ridership writes it. */
export interface RawRidership {
  source: string;
  /** First and last year averaged. */
  years: number[];
  /** Entries in the busiest station-hour, which level 63 stands for. */
  peak: number;
  /** Entries an hour on the whole map: weekday, Saturday, Sunday by hour. */
  system: number[][];
  /** Each month's average day over the year's, per day type, January first. */
  months: number[][];
  /** GTFS stop id to 72 level characters: weekday, Saturday, Sunday hours. */
  stations: Record<string, string>;
}

export type DayType = 'weekday' | 'saturday' | 'sunday';

const DAY_TYPES: readonly DayType[] = ['weekday', 'saturday', 'sunday'];
const LEVELS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
// A station's whole week, in the characters above.
const LEVEL_STRING = /^[0-9A-Za-z_-]{72}$/;
const TOP_LEVEL = LEVELS.length - 1;
const HOURS = 24;

/** The parts of a New York wall-clock time the counts are kept by. */
export interface NewYorkTime {
  day: DayType;
  /** 0 to 23. */
  hour: number;
  /** 0 to 59. */
  minute: number;
  /** 1 to 12. */
  month: number;
}

// One formatter, made once: creating them is slow and this runs per frame.
const NEW_YORK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  month: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

/** The New York day type, hour, minute and month of `date`, with DST. */
export function newYorkTime(date: Date): NewYorkTime {
  const part: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const p of NEW_YORK.formatToParts(date)) part[p.type] = p.value;
  const weekday = part.weekday;
  return {
    day: weekday === 'Sat' ? 'saturday' : weekday === 'Sun' ? 'sunday' : 'weekday',
    hour: Number(part.hour) % HOURS,
    minute: Number(part.minute),
    month: Number(part.month),
  };
}

const HALF_HOUR_MS = 30 * 60 * 1000;

/** Five years of average entries per hour at every map station. */
export class Ridership {
  private readonly peak: number;
  private readonly systemPeak: number;
  private readonly system: number[][];
  private readonly months: number[][];
  /** Entries per hour by station, day type and hour, decoded once. */
  private readonly stations: Map<string, Float64Array>;

  constructor(raw: RawRidership) {
    this.peak = raw.peak;
    this.system = raw.system;
    this.months = raw.months;
    this.systemPeak = Math.max(...raw.system.flat());
    this.stations = new Map();
    for (const [id, levels] of Object.entries(raw.stations)) {
      const entries = new Float64Array(levels.length);
      for (let i = 0; i < levels.length; i++) {
        entries[i] = (1 + raw.peak) ** (LEVELS.indexOf(levels.charAt(i)) / TOP_LEVEL) - 1;
      }
      this.stations.set(id, entries);
    }
  }

  /**
   * Average people entering `station` in the hour around `date`, New York
   * time, adjusted for the month. Each count is taken as the middle of its
   * hour and the minutes between blend the two nearest, so crowds change
   * smoothly rather than at the top of the hour. Undefined for a stop id
   * the data does not have.
   */
  entriesPerHour(station: string, date: Date): number | undefined {
    const entries = this.stations.get(station);
    if (!entries) return undefined;
    return this.blend(date, (t) => entries[DAY_TYPES.indexOf(t.day) * HOURS + t.hour] ?? 0);
  }

  /**
   * `entriesPerHour` over the busiest station-hour in the data (a Times Sq
   * stop in the weekday evening rush): 0 for empty, 1 for that peak.
   */
  busyness(station: string, date: Date): number | undefined {
    const entries = this.entriesPerHour(station, date);
    return entries === undefined ? undefined : Math.min(1, entries / this.peak);
  }

  /**
   * How busy the whole system is around `date`, over its busiest average
   * hour: about 1 in the weekday rush hours, near 0 at 3am. For filling
   * trains by time of day.
   */
  systemFactor(date: Date): number {
    const entries = this.blend(date, (t) => this.system[DAY_TYPES.indexOf(t.day)]?.[t.hour] ?? 0);
    return Math.min(1, entries / this.systemPeak);
  }

  /** The value at the hours either side of `date`, weighted by the minutes. */
  private blend(date: Date, at: (t: NewYorkTime) => number): number {
    const before = newYorkTime(new Date(date.getTime() - HALF_HOUR_MS));
    const after = newYorkTime(new Date(date.getTime() + HALF_HOUR_MS));
    const w = before.minute / 60;
    return (1 - w) * this.inMonth(before, at) + w * this.inMonth(after, at);
  }

  private inMonth(t: NewYorkTime, at: (t: NewYorkTime) => number): number {
    return at(t) * (this.months[DAY_TYPES.indexOf(t.day)]?.[t.month - 1] ?? 1);
  }
}

/** Checks the file's shape, so a bad build fails loudly at load. */
export function parseRidership(raw: RawRidership): Ridership {
  const grid = (rows: number[][], width: number): boolean =>
    rows.length === DAY_TYPES.length && rows.every((row) => row.length === width);
  if (!(raw.peak > 0) || !grid(raw.system, HOURS) || !grid(raw.months, 12)) {
    throw new Error('ridership.json has the wrong shape');
  }
  for (const [id, levels] of Object.entries(raw.stations)) {
    if (!LEVEL_STRING.test(levels)) {
      throw new Error(`ridership.json has bad levels for ${id}`);
    }
  }
  return new Ridership(raw);
}

let loading: Promise<Ridership> | undefined;

/** Fetches web/ridership.json the first time it is asked for, once. */
export function loadRidership(): Promise<Ridership> {
  loading ??= fetch('/ridership.json').then(async (response) => {
    if (!response.ok) throw new Error(`ridership ${String(response.status)}`);
    return parseRidership((await response.json()) as RawRidership);
  });
  return loading;
}
