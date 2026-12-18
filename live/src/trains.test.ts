import { describe, expect, it } from 'vitest';

import { buildMap, pointAt } from './geometry';
import { passApart, sideOf, swingOf, type PlacedTrain } from './trains';

// A track that runs east, then curves north through a quarter circle of
// radius 200 m around (-200, -200), sampled every 5 degrees.
const points: number[] = [-600, 0, -200, 0];
for (let deg = 0; deg <= 90; deg += 5) {
  const a = (deg * Math.PI) / 180;
  points.push(-200 + 200 * Math.sin(a), -200 + 200 * Math.cos(a));
}
points.push(0, -800);
const map = buildMap({
  stations: [],
  shapes: { 'A..N01R': { route: 'A', direction: 'N', trips: 1, points, stops: [] } },
});
const shape = map.shapes.get('A..N01R');

function train(swing: number, d: number, direction: 'N' | 'S' = 'N'): PlacedTrain {
  if (!shape) throw new Error('no shape');
  return {
    train: {
      tripId: `t${direction}`,
      route: 'A',
      direction,
      shape: null,
      nextStop: 'x',
      arrival: null,
      motion: 'moving',
    },
    placed: { shape, d, stoppedAt: null },
    d,
    cars: 8,
    carMeters: 18.4,
    length: 167,
    stopped: false,
    speed: Math.sqrt(swing),
    swing,
    pass: 0,
  };
}

describe('swingOf', () => {
  // The curve's middle is about 400 + 157 = 557 m along.
  const middle = 557;

  it('swings the line away from the center of the curve', () => {
    if (!shape) throw new Error('no shape');
    const t = train(100, middle + 167 / 2);
    const swing = swingOf(t)(middle);
    const q = pointAt(shape, middle);
    // Offsets run along (-dy, dx), the same as the lanes.
    const x = q.x - q.dy * swing;
    const y = q.y + q.dx * swing;
    expect(Math.abs(swing)).toBeGreaterThan(1);
    expect(Math.hypot(x + 200, y + 200)).toBeGreaterThan(200 + 1);
  });

  it('leaves the line alone for a standing train', () => {
    const t = train(0, middle + 167 / 2);
    expect(swingOf(t)(middle)).toBe(0);
  });

  it('fades to nothing far from the train', () => {
    const t = train(100, middle + 167 / 2);
    expect(Math.abs(swingOf(t)(middle + 1500))).toBeLessThan(0.01);
  });
});

describe('passApart', () => {
  it('moves opposing trains on one line to opposite sides as they meet', () => {
    const north = train(0, 300, 'N');
    const south = train(0, 300, 'S');
    for (let i = 0; i < 60; i++) passApart([north, south], 0.2);
    expect(north.pass).toBeGreaterThan(0.95);
    expect(south.pass).toBeGreaterThan(0.95);
    // Same shape here, so opposite sides show as opposite signs of offset
    // once each is measured along its own direction of travel.
    const lane = sideOf({ ...north, pass: 0 }, 9);
    expect(sideOf(north, 9) - lane).toBeGreaterThan(0);
  });

  it('leaves trains far apart on the middle of the line', () => {
    const north = train(0, 100, 'N');
    const south = train(0, 1400, 'S');
    for (let i = 0; i < 60; i++) passApart([north, south], 0.2);
    expect(north.pass).toBeLessThan(0.01);
  });

  it('never moves trains going the same way', () => {
    const a = train(0, 300, 'N');
    const b = train(0, 300, 'N');
    for (let i = 0; i < 60; i++) passApart([a, b], 0.2);
    expect(a.pass).toBe(0);
  });
});

describe('sideOf', () => {
  it('passes on the right of travel', () => {
    // The test track runs up the screen (y down), so right is +x.
    const north = { ...train(0, 900, 'N'), pass: 1 };
    const q = pointAt(north.placed.shape, 900);
    const out = sideOf(north, 9) - sideOf({ ...north, pass: 0 }, 9);
    expect(q.dy).toBeLessThan(0);
    expect(-q.dy * out).toBeGreaterThan(0);
  });
});
