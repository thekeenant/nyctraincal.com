import { describe, expect, it } from 'vitest';

import raw from '../../web/subway-map.json';
import { buildMap, type RawMap } from './geometry';
import { PLACES } from './places';
import { Router } from './trips';

const map = buildMap(raw as unknown as RawMap);
const router = new Router(map);
const idOf = (name: string): string =>
  [...map.stations.values()].find((s) => s.name === name)?.id ?? '';

describe('Router', () => {
  it('finds every place at a real stop', () => {
    const found = new Set(router.places.map(([p]) => `${p.name}|${p.stop}`));
    const missing = PLACES.filter((p) => !found.has(`${p.name}|${p.stop}`)).map((p) => p.stop);
    expect(missing).toEqual([]);
  });

  it('routes Downtown Brooklyn to the Met with at most one change', () => {
    const met = router.places.find(([p]) => p.name === 'the Met')?.[1] ?? '';
    const legs = router.route(idOf('Borough Hall'), met);
    expect(legs).not.toBeNull();
    expect(legs?.length).toBeLessThanOrEqual(2);
    expect(legs?.at(-1)?.alight).toBe(met);
    expect(legs?.[0]?.board).toBe(idOf('Borough Hall'));
  });

  it('changes only where the MTA has a transfer', () => {
    const plaza = router.complexOf('718');
    expect(plaza).toContain('R09');
    // Canal St on the 1 and on the A, C and E share a name, not a station.
    const canalOn = (route: string): string =>
      [...map.stations.values()].find(
        (s) =>
          s.name === 'Canal St' &&
          (map.byStation.get(s.id) ?? []).some((shape) => shape.route === route),
      )?.id ?? '';
    expect(canalOn('1')).not.toBe('');
    expect(router.complexOf(canalOn('1'))).not.toContain(canalOn('A'));
  });

  it('chains legs: each starts where the last ended, or in its complex', () => {
    let seed = 1;
    const random = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (const station of [...map.stations.keys()].slice(0, 60)) {
      const trip = router.plan(station, random, () => true);
      if (!trip) continue;
      expect(trip.legs[0]?.board).toBe(station);
      for (let k = 1; k < trip.legs.length; k++) {
        const prev = trip.legs[k - 1]?.alight ?? '';
        const next = trip.legs[k]?.board ?? '';
        expect([prev, ...router.complexOf(prev)]).toContain(next);
      }
    }
  });
});
