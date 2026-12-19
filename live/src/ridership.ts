// How busy each station really is, from the MTA's hourly entry counts
// averaged over five years (web/ridership.json, written by the
// build-ridership binary, whose doc comment has the source and method).
// Everything here is a pure lookup; the crowd decides what to draw from it.
//
// How people.ts turns these into dots (its constants own the numbers):
// - A station's crowd target is round(40 * sqrt(busyness)). On a December
//   weekday each of Times Sq's stops holds about 20 at 8am, Church Av (F, G)
//   about 8 at 1pm, Broad Channel none at 3am; the whole map about 5,300 at
//   8am and 700 at 3am, before the cap on people drawn at once.
// - Arrivals a second are sqrt(busyness), so a crowd refills as fast as it
//   boards at busy stops.
// - Riders seeded per car are 1 up to round(1 + 7 * systemFactor), every
//   one of a car's 8 seats at the busiest hour, so cars
//   run near empty overnight and fullest in the rush hours. (Real cars
//   average roughly 27 riders at 8am and 2 at 3am; see ridersPerCar.)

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
  /** Stops that are one station complex; their counts add up to its count. */
  shared: string[][];
  /** Stops whose count is an estimated share (Staten Island Railway). */
  estimated: string[];
  /** Estimated riders in an average car: weekday, Saturday, Sunday by hour. */
  ridersPerCar: number[][];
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

/** What a station card says: the average for one hour, its whole complex. */
export interface StationHour {
  /** Average people coming in during that hour, all its connected stops. */
  entries: number;
  day: DayType;
  /** 0 to 23, New York time. */
  hour: number;
  /** Whether the count covers other stops it connects to, as one station. */
  shared: boolean;
}

/** Five years of average entries per hour at every map station. */
export class Ridership {
  private readonly peak: number;
  private readonly systemPeak: number;
  private readonly system: number[][];
  private readonly months: number[][];
  private readonly ridersPerCarByHour: number[][];
  /** Entries per hour by station, day type and hour, decoded once. */
  private readonly stations: Map<string, Float64Array>;
  /** Each stop that is one station with others, to all of them. */
  private readonly sharedWith = new Map<string, string[]>();
  private readonly estimated: Set<string>;
  // The New York hours either side of the last moment asked about: a whole
  // frame asks about the same moment for every station.
  private lastMs = Number.NaN;
  private typicalAt = Number.NaN;
  private typical = 0;
  private lastBefore: NewYorkTime | null = null;
  private lastAfter: NewYorkTime | null = null;

  constructor(raw: RawRidership) {
    this.peak = raw.peak;
    this.system = raw.system;
    this.months = raw.months;
    this.ridersPerCarByHour = raw.ridersPerCar;
    this.systemPeak = Math.max(...raw.system.flat());
    this.stations = new Map();
    for (const [id, levels] of Object.entries(raw.stations)) {
      const entries = new Float64Array(levels.length);
      for (let i = 0; i < levels.length; i++) {
        entries[i] = (1 + raw.peak) ** (LEVELS.indexOf(levels.charAt(i)) / TOP_LEVEL) - 1;
      }
      this.stations.set(id, entries);
    }
    for (const group of raw.shared) for (const id of group) this.sharedWith.set(id, group);
    this.estimated = new Set(raw.estimated);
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
   * `entriesPerHour` over the busiest station-hour in the data (47-50 Sts
   * in the weekday evening rush): 0 for empty, 1 for that peak.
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

  /**
   * The average station's `busyness` around `date`, so a station can be
   * told apart from a typical one at the same hour. Kept for the minute:
   * a frame asks about many trains at once.
   */
  typicalBusyness(date: Date): number {
    const minute = Math.floor(date.getTime() / 60000);
    if (minute !== this.typicalAt) {
      let sum = 0;
      for (const id of this.stations.keys()) sum += this.busyness(id, date) ?? 0;
      this.typical = this.stations.size ? sum / this.stations.size : 0;
      this.typicalAt = minute;
    }
    return this.typical;
  }

  /**
   * Riders in an average subway car around `date`: an estimate, the
   * system's entries in the hour riding about 25 minutes each, over the
   * cars the schedule runs then.
   */
  ridersPerCar(date: Date): number {
    return this.blend(
      date,
      (t) => this.ridersPerCarByHour[DAY_TYPES.indexOf(t.day)]?.[t.hour] ?? 0,
    );
  }

  /**
   * The five-year average for the New York hour `date` falls in, without
   * blending or the month, so a card can say it plainly. Stops that are one
   * station with others get the whole station's count. Undefined for a stop
   * the data lacks or whose count is only an estimated share.
   */
  stationHour(station: string, date: Date): StationHour | undefined {
    if (!this.stations.has(station) || this.estimated.has(station)) return undefined;
    const { day, hour } = newYorkTime(date);
    const i = DAY_TYPES.indexOf(day) * HOURS + hour;
    const group = this.sharedWith.get(station) ?? [station];
    let entries = 0;
    for (const id of group) entries += this.stations.get(id)?.[i] ?? 0;
    return { entries, day, hour, shared: group.length > 1 };
  }

  /** The value at the hours either side of `date`, weighted by the minutes. */
  private blend(date: Date, at: (t: NewYorkTime) => number): number {
    const ms = date.getTime();
    if (ms !== this.lastMs || !this.lastBefore || !this.lastAfter) {
      this.lastMs = ms;
      this.lastBefore = newYorkTime(new Date(ms - HALF_HOUR_MS));
      this.lastAfter = newYorkTime(new Date(ms + HALF_HOUR_MS));
    }
    const w = this.lastBefore.minute / 60;
    return (1 - w) * this.inMonth(this.lastBefore, at) + w * this.inMonth(this.lastAfter, at);
  }

  private inMonth(t: NewYorkTime, at: (t: NewYorkTime) => number): number {
    return at(t) * (this.months[DAY_TYPES.indexOf(t.day)]?.[t.month - 1] ?? 1);
  }
}

/** Checks the file's shape, so a bad build fails loudly at load. */
export function parseRidership(raw: RawRidership): Ridership {
  const grid = (rows: number[][], width: number): boolean =>
    rows.length === DAY_TYPES.length && rows.every((row) => row.length === width);
  if (
    !(raw.peak > 0) ||
    !grid(raw.system, HOURS) ||
    !grid(raw.months, 12) ||
    !grid(raw.ridersPerCar, HOURS)
  ) {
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
