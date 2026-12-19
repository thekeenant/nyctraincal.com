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

describe('buildMap', () => {
  it('reads park outlines as rings with their bounds', () => {
    const map = buildMap({ ...RAW, parks: [[0, 0, 100, 0, 100, -50, 0, -50]] });
    expect(map.parks).toEqual([
      {
        xs: [0, 100, 100, 0],
        ys: [0, 0, -50, -50],
        box: { minX: 0, minY: -50, maxX: 100, maxY: 0 },
      },
    ]);
  });

  it('has no parks when the file has none', () => {
    expect(buildMap(RAW).parks).toEqual([]);
  });

  it('reads water outlines and their islands, stored as steps, as rings', () => {
    const map = buildMap({
      ...RAW,
      water: [
        [0, 0, 300, 0, 0, 300, -300, 0],
        [100, 100, 100, 0, 0, 100],
      ],
    });
    expect(map.water[0]?.xs).toEqual([0, 300, 300, 0]);
    expect(map.water[0]?.ys).toEqual([0, 0, 300, 300]);
    expect(map.water.map((r) => r.box)).toEqual([
      { minX: 0, minY: 0, maxX: 300, maxY: 300 },
      { minX: 100, minY: 100, maxX: 200, maxY: 200 },
    ]);
    expect(buildMap(RAW).water).toEqual([]);
  });
});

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

describe('pointAt sideways', () => {
  // Up 400 m, a hairpin, back down 400 m beside it, then a gentle bend.
  const bent = buildMap({
    stations: [],
    shapes: {
      'H..N': {
        route: 'H',
        direction: 'N',
        trips: 1,
        points: [0, 0, 0, -400, 20, -400, 20, 0, 40, 300],
        stops: [],
      },
    },
  }).shapes.get('H..N');

  it('keeps a long piece straight beside a sharp corner', () => {
    if (!bent) throw new Error('no shape');
    for (const d of [100, 200, 300]) expect(pointAt(bent, d)).toMatchObject({ dx: 0, dy: -1 });
  });

  it('turns smoothly through a gentle bend', () => {
    if (!bent) throw new Error('no shape');
    const corner = bent.along[3] ?? 0;
    let last = pointAt(bent, corner - 20);
    for (let d = corner - 20; d <= corner + 20; d += 1) {
      const q = pointAt(bent, d);
      expect(Math.hypot(q.dx - last.dx, q.dy - last.dy)).toBeLessThan(0.1);
      last = q;
    }
  });
});
