import { describe, expect, it } from 'vitest';

import { buildMap, pointAt } from './geometry';
import { Spacing, type Mover } from './train-spacing';

// Two tracks: one running east along y = 0, one running north along x = 0,
// crossing at the origin.
const map = buildMap({
  stations: [],
  shapes: {
    'A..N01R': { route: 'A', direction: 'N', trips: 1, points: [-2000, 0, 2000, 0], stops: [] },
    'B..N01R': { route: 'B', direction: 'N', trips: 1, points: [0, -2000, 0, 2000], stops: [] },
  },
});
const east = map.shapes.get('A..N01R');
const north = map.shapes.get('B..N01R');
const REACH = 8;
const OVERLAP = 7;

function mover(shape: typeof east, d: number): Mover {
  if (!shape) throw new Error('no shape');
  return { shape, d, length: 160, side: 6, line: 'A' };
}

// The closest any point of one body comes to any point of the other.
function closest(a: Mover, b: Mover): number {
  let best = Infinity;
  for (let i = a.d; i >= a.d - a.length; i -= 2) {
    for (let j = b.d; j >= b.d - b.length; j -= 2) {
      const p = pointAt(a.shape, i);
      const q = pointAt(b.shape, j);
      const px = p.x - p.dy * a.side;
      const py = p.y + p.dx * a.side;
      const qx = q.x - q.dy * b.side;
      const qy = q.y + q.dx * b.side;
      best = Math.min(best, Math.hypot(px - qx, py - qy));
    }
  }
  return best;
}

// Runs `m` at `speed` for `seconds`, every move limited by the spacing.
function run(spacing: Spacing, m: Mover, speed: number, seconds: number): void {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    m.d = spacing.room(m, m.d, m.d + speed * dt);
    spacing.place(m);
  }
}

describe('Spacing', () => {
  it('stops a train behind one standing on its track, at any speed', () => {
    for (const speed of [5, 25, 160]) {
      const spacing = new Spacing(REACH, OVERLAP);
      const lead = mover(east, 1500);
      const follow = mover(east, 200);
      spacing.place(lead);
      spacing.place(follow);
      run(spacing, follow, speed, 60 + 2000 / speed);
      expect(follow.d).toBeLessThan(lead.d - lead.length);
      expect(follow.d).toBeGreaterThan(lead.d - lead.length - 30);
      expect(closest(follow, lead)).toBeGreaterThanOrEqual(REACH - 0.01);
    }
  });

  it('lets a train of another line pass over a crossing', () => {
    const spacing = new Spacing(REACH, OVERLAP);
    spacing.place({ ...mover(east, 2080), line: 'B' });
    const coming = mover(north, 1700);
    spacing.place(coming);
    run(spacing, coming, 25, 30);
    expect(coming.d).toBeGreaterThan(2400);
  });

  it('holds a train at a crossing until the one across it has gone', () => {
    const spacing = new Spacing(REACH, OVERLAP);
    // Standing right across the crossing.
    const across = mover(east, 2080);
    const coming = mover(north, 1700);
    spacing.place(across);
    spacing.place(coming);
    run(spacing, coming, 25, 30);
    expect(coming.d).toBeLessThan(2000);
    expect(closest(coming, across)).toBeGreaterThanOrEqual(REACH - 0.01);
    // Once it has moved on, the way is clear.
    across.d = 2600;
    spacing.place(across);
    run(spacing, coming, 25, 30);
    expect(coming.d).toBeGreaterThan(2400);
  });

  it('lets trains on tracks side by side pass', () => {
    const spacing = new Spacing(REACH, OVERLAP);
    const north1 = mover(east, 1000);
    // The other way, on its own track on the other side of the line.
    const south = { ...mover(east, 1000), side: -6 };
    spacing.place(north1);
    spacing.place(south);
    run(spacing, north1, 25, 10);
    expect(north1.d).toBeGreaterThan(1200);
  });

  it('lets a train run on beside one on a track close alongside', () => {
    const spacing = new Spacing(REACH, OVERLAP);
    // Same way, 7.5 m apart: within reach, but never closing in.
    const beside = { ...mover(east, 1000), side: 6 + 7.5 };
    const runner = mover(east, 950);
    spacing.place(beside);
    spacing.place(runner);
    run(spacing, runner, 25, 10);
    expect(runner.d).toBeGreaterThan(1150);
  });

  it('lets two trains pass the other way on tracks drifting together', () => {
    // Two tracks 9 m apart at one end and 7.5 m at the other: each front
    // keeps getting closer to the other train, but only beside it, and
    // never nearer than a car's width.
    const map2 = buildMap({
      stations: [],
      shapes: {
        'A..N01R': { route: 'A', direction: 'N', trips: 1, points: [0, 0, 2000, 0], stops: [] },
        'C..S01R': { route: 'C', direction: 'S', trips: 1, points: [2000, 7.5, 0, 9], stops: [] },
      },
    });
    const up = map2.shapes.get('A..N01R');
    const down = map2.shapes.get('C..S01R');
    if (!up || !down) throw new Error('no shape');
    const spacing = new Spacing(REACH + 2, OVERLAP);
    const a: Mover = { shape: up, d: 800, length: 160, side: 0, line: 'A' };
    const b: Mover = { shape: down, d: 1350, length: 160, side: 0, line: 'A' };
    spacing.place(a);
    spacing.place(b);
    for (let t = 0; t < 600; t++) {
      a.d = spacing.room(a, a.d, a.d + 0.5);
      spacing.place(a);
      b.d = spacing.room(b, b.d, b.d + 0.5);
      spacing.place(b);
    }
    expect(a.d).toBeGreaterThan(1050);
    expect(b.d).toBeGreaterThan(1600);
  });

  it('finds a placed train clear only where its whole body is', () => {
    const spacing = new Spacing(REACH, OVERLAP);
    spacing.place(mover(east, 1000));
    const fresh = mover(east, 0);
    expect(spacing.clearAt(fresh, 950)).toBe(false);
    expect(spacing.clearAt(fresh, 1100)).toBe(false);
    expect(spacing.clearAt(fresh, 800)).toBe(true);
  });
});
