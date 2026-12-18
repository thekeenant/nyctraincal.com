import { describe, expect, it } from 'vitest';

import { buildMap, placeTrain, pointAt, type RawMap } from './geometry';
import type { LiveTrain } from './trains-api';

// A straight northbound track 1000 m long with stops at 0, 400 and 1000 m.
const RAW: RawMap = {
  stations: [
    ['A', 'Alpha', 0, 0],
    ['B', 'Beta', 0, -400],
    ['C', 'Gamma', 0, -1000],
  ],
  shapes: {
    '1..N01R': {
      route: '1',
      direction: 'N',
      trips: 10,
      points: [0, 0, 0, -1000],
      stops: [
        ['A', 0],
        ['B', 400],
        ['C', 1000],
      ],
    },
  },
};

function train(overrides: Partial<LiveTrain>): LiveTrain {
  return {
    tripId: 't1',
    route: '1',
    direction: 'N',
    shape: null,
    nextStop: 'C',
    arrival: 1000,
    motion: 'moving',
    upcoming: [],
    ...overrides,
  };
}

describe('pointAt', () => {
  const map = buildMap(RAW);
  const shape = map.shapes.get('1..N01R');

  it('walks along the shape and points the way of travel', () => {
    expect(shape && pointAt(shape, 250)).toEqual({ x: 0, y: -250, dx: 0, dy: -1 });
  });

  it('clamps past either end', () => {
    expect(shape && pointAt(shape, 5000).y).toBe(-1000);
    expect(shape && pointAt(shape, -5).y).toBe(0);
  });
});

describe('placeTrain', () => {
  const map = buildMap(RAW);

  it('puts a moving train between its last and next stop by time left', () => {
    // 600 m at 9 m/s is about 67 s of travel; with 0 s left it has arrived.
    const placed = placeTrain(map, train({ arrival: 1000 }), 1000);
    expect(placed?.d).toBe(1000);
    expect(placed?.stoppedAt).toBe('C');
  });

  it('starts a train that is a full trip away at its last stop', () => {
    expect(placeTrain(map, train({ arrival: 2000 }), 1000)?.d).toBe(400);
  });

  it('stands a stopped train at its next stop', () => {
    const placed = placeTrain(map, train({ motion: 'stopped', nextStop: 'B' }), 1000);
    expect(placed).toMatchObject({ d: 400, stoppedAt: 'B' });
  });

  it('stands a train with a long-stale prediction at its stop', () => {
    const placed = placeTrain(map, train({ arrival: 1000 }), 1000 + 3600);
    expect(placed).toMatchObject({ d: 1000, stoppedAt: 'C' });
  });

  it('skips a train whose next stop is on no known track', () => {
    expect(placeTrain(map, train({ nextStop: 'Z' }), 1000)).toBeNull();
  });
});
