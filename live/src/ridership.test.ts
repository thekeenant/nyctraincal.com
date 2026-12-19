import { describe, expect, it } from 'vitest';

import realMap from '../../web/subway-map.json';
import real from '../../web/ridership.json';
import { newYorkTime, parseRidership, type RawRidership } from './ridership';

// One station, empty all week but for weekday 8am, which is the peak.
function sample(): RawRidership {
  const levels = Array.from({ length: 72 }, (_, i) => (i === 8 ? '_' : '0')).join('');
  const flat = (width: number, value: number) =>
    Array.from({ length: 3 }, () => Array.from({ length: width }, () => value));
  const system = flat(24, 50);
  system[0] = system[0]?.map((v, h) => (h === 8 ? 500 : v)) ?? [];
  const months = flat(12, 1);
  months[0] = months[0]?.map((v, m) => (m === 11 ? 0.9 : v)) ?? [];
  return {
    source: 'test',
    years: [2021, 2025],
    peak: 1000,
    system,
    months,
    stations: { X: levels, Y: levels, Z: levels },
    shared: [['X', 'Y']],
    estimated: ['Z'],
    ridersPerCar: flat(24, 2),
  };
}

describe('newYorkTime', () => {
  it('reads the New York day type, hour and month in winter and summer', () => {
    // 13:00 UTC on Friday 18 December 2026 is 8am EST.
    expect(newYorkTime(new Date('2026-12-18T13:00:00Z'))).toEqual({
      day: 'weekday',
      hour: 8,
      minute: 0,
      month: 12,
    });
    // 12:00 UTC on Saturday 4 July 2026 is 8am EDT.
    expect(newYorkTime(new Date('2026-07-04T12:15:00Z'))).toEqual({
      day: 'saturday',
      hour: 8,
      minute: 15,
      month: 7,
    });
  });

  it('gives 1am twice on the night the clocks go back', () => {
    expect(newYorkTime(new Date('2026-11-01T05:30:00Z')).hour).toBe(1);
    expect(newYorkTime(new Date('2026-11-01T06:30:00Z')).hour).toBe(1);
    expect(newYorkTime(new Date('2026-11-01T06:30:00Z')).day).toBe('sunday');
  });
});

describe('Ridership', () => {
  const ridership = parseRidership(sample());

  it('gives the hour count at half past, with the month factor', () => {
    // 8:30am EST on a Friday in December, which runs at 0.9 of the year.
    expect(ridership.entriesPerHour('X', new Date('2026-12-18T13:30:00Z'))).toBeCloseTo(900);
    // 8:30am EDT on a Friday in June.
    expect(ridership.entriesPerHour('X', new Date('2026-06-05T12:30:00Z'))).toBeCloseTo(1000);
  });

  it('blends the two nearest hours between their middles', () => {
    // 8:00am is halfway from 7:30 (nobody) to 8:30 (900).
    expect(ridership.entriesPerHour('X', new Date('2026-12-18T13:00:00Z'))).toBeCloseTo(450);
  });

  it('is empty on a weekend morning and unknown for a stop it lacks', () => {
    expect(ridership.entriesPerHour('X', new Date('2026-12-19T13:30:00Z'))).toBe(0);
    expect(ridership.entriesPerHour('nope', new Date('2026-12-18T13:30:00Z'))).toBeUndefined();
    expect(ridership.busyness('nope', new Date('2026-12-18T13:30:00Z'))).toBeUndefined();
  });

  it('scales busyness and the system factor to their peaks', () => {
    expect(ridership.busyness('X', new Date('2026-06-05T12:30:00Z'))).toBeCloseTo(1);
    expect(ridership.busyness('X', new Date('2026-12-18T13:30:00Z'))).toBeCloseTo(0.9);
    expect(ridership.systemFactor(new Date('2026-06-05T12:30:00Z'))).toBeCloseTo(1);
    // 3:30am, a tenth of the rush.
    expect(ridership.systemFactor(new Date('2026-06-05T07:30:00Z'))).toBeCloseTo(0.1);
  });

  it('gives a card the hour as it is, for the whole station', () => {
    // 8:59am on a December Friday is still the 8am hour, with no month factor.
    expect(ridership.stationHour('X', new Date('2026-12-18T13:59:00Z'))).toEqual({
      entries: 2000,
      day: 'weekday',
      hour: 8,
      shared: true,
    });
    expect(ridership.stationHour('Z', new Date('2026-12-18T13:59:00Z'))).toBeUndefined();
  });

  it('estimates riders per car with the month factor', () => {
    expect(ridership.ridersPerCar(new Date('2026-06-05T12:30:00Z'))).toBeCloseTo(2);
    expect(ridership.ridersPerCar(new Date('2026-12-18T13:30:00Z'))).toBeCloseTo(1.8);
  });

  it('rejects a file of the wrong shape', () => {
    const short = { ...sample(), stations: { X: '000' } };
    expect(() => parseRidership(short)).toThrow(/bad levels for X/);
    const noMonths = { ...sample(), months: [] };
    expect(() => parseRidership(noMonths)).toThrow(/wrong shape/);
  });
});

describe('web/ridership.json', () => {
  const ridership = parseRidership(real);
  // Friday 18 December 2026 in New York.
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 18, hour + 5, 30));

  it('has every station on the map', () => {
    const missing = realMap.stations
      .map(([id]) => String(id))
      .filter((id) => ridership.entriesPerHour(id, at(8)) === undefined);
    expect(missing).toEqual([]);
  });

  it('is busy in Midtown at rush hour and near empty overnight', () => {
    const timesSq = ridership.busyness('127', at(8)) ?? 0;
    expect(timesSq).toBeGreaterThan(0.15);
    expect(ridership.busyness('127', at(3))).toBeLessThan(0.01);
    expect(ridership.busyness('H04', at(3))).toBeLessThan(0.001);
    expect(ridership.systemFactor(at(8))).toBeGreaterThan(0.8);
    expect(ridership.systemFactor(at(3))).toBeLessThan(0.05);
  });
});
