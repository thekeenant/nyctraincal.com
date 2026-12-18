import { describe, expect, it } from 'vitest';

import { laneOffset } from './draw';
import { buildMap, pointAt } from './geometry';
import { sideOf, swingOf, type PlacedTrain } from './trains';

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
    was: d,
    fresh: true,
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

describe('sideOf', () => {
  it('runs each train on the track to the right of its travel', () => {
    // The test track runs up the screen (y down) here, so right is +x.
    const north = train(0, 900, 'N');
    const q = pointAt(north.placed.shape, 900);
    expect(q.dy).toBeLessThan(0);
    const track = sideOf(north, 6) - laneOffset(north.placed.shape, 6);
    expect(-q.dy * track).toBeGreaterThan(0);
  });
});
