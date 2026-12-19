import { describe, expect, it } from 'vitest';

import { laneOffset } from './draw';
import { buildMap, pointAt } from './geometry';
import { drive, sideOf, swingOf, type PlacedTrain } from './trains';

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
      upcoming: [],
    },
    placed: { shape, d, stoppedAt: null },
    d,
    cars: 8,
    carMeters: 18.4,
    length: 167,
    stopped: false,
    speed: Math.sqrt(swing),
    swing,
    appear: 1,
  };
}

describe('drive', () => {
  // A train `behind` meters behind an estimate moving at 10 m/s, driven at
  // 60 frames a second on an open track.
  function chase(behind: number, seconds: number) {
    const p = train(100, 0);
    p.speed = 10;
    const dt = 1 / 60;
    let est = behind;
    let maxStep = 0;
    let maxDv = 0;
    let maxAhead = 0;
    let caughtAt = Infinity;
    for (let t = 0; t < seconds; t += dt) {
      est += 10 * dt;
      const [d, v] = [p.d, p.speed];
      drive(p, est, 10, Infinity, dt);
      expect(p.d).toBeGreaterThanOrEqual(d);
      maxStep = Math.max(maxStep, p.d - d);
      maxDv = Math.max(maxDv, Math.abs(p.speed - v));
      maxAhead = Math.max(maxAhead, p.d - est);
      if (Math.abs(est - p.d) < 20 && caughtAt === Infinity) caughtAt = t;
    }
    return { p, est, maxStep, maxDv, maxAhead, caughtAt };
  }

  it('hurries to catch up from far behind, never jumping', () => {
    const run = chase(3000, 200);
    // Caught up within a few minutes, at most 40 m/s, about a fast
    // express: under 0.7 m a frame, so it never flashes ahead.
    expect(run.caughtAt).toBeLessThan(150);
    expect(run.maxStep).toBeLessThan(40 / 60 + 0.01);
    // Speed changes smoothly frame to frame, and it does not shoot past.
    expect(run.maxDv).toBeLessThan(1.5);
    expect(run.maxAhead).toBeLessThan(30);
    // Back to the estimate's pace once caught up.
    expect(Math.abs(run.p.speed - 10)).toBeLessThan(1);
  });

  it('drives at a normal pace when close', () => {
    const run = chase(100, 30);
    expect(run.maxStep).toBeLessThan(25 / 60 + 0.01);
  });
});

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

  it("never swings toward the line's other track, on its left", () => {
    // The same curve run the other way turns right: outward is to the
    // left, where trains the other way pass, so it does not swing.
    const back: number[] = [];
    for (let i = points.length - 2; i >= 0; i -= 2) back.push(points[i] ?? 0, points[i + 1] ?? 0);
    const reversed = buildMap({
      stations: [],
      shapes: { 'A..S01R': { route: 'A', direction: 'S', trips: 1, points: back, stops: [] } },
    }).shapes.get('A..S01R');
    if (!reversed) throw new Error('no shape');
    const t = { ...train(100, 0), placed: { shape: reversed, d: 0, stoppedAt: null } };
    for (let along = 0; along < reversed.length; along += 10) {
      t.d = along + 167 / 2;
      expect(swingOf(t)(along)).toBeGreaterThanOrEqual(0);
    }
    const forward = train(100, middle + 167 / 2);
    for (let along = 0; along < 1500; along += 10) {
      expect(swingOf(forward)(along)).toBeGreaterThanOrEqual(0);
    }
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
