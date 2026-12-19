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

function mover(shape: typeof east, d: number): Mover {
  if (!shape) throw new Error('no shape');
  return { shape, d, length: 160, side: 6 };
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
      const spacing = new Spacing(REACH);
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

  it('holds a train at a crossing until the one across it has gone', () => {
    const spacing = new Spacing(REACH);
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
    const spacing = new Spacing(REACH);
    const north1 = mover(east, 1000);
    // The other way, on its own track on the other side of the line.
    const south = { ...mover(east, 1000), side: -6 };
    spacing.place(north1);
    spacing.place(south);
    run(spacing, north1, 25, 10);
    expect(north1.d).toBeGreaterThan(1200);
  });

  it('finds a placed train clear only where its whole body is', () => {
    const spacing = new Spacing(REACH);
    spacing.place(mover(east, 1000));
    const fresh = mover(east, 0);
    expect(spacing.clearAt(fresh, 950)).toBe(false);
    expect(spacing.clearAt(fresh, 1100)).toBe(false);
    expect(spacing.clearAt(fresh, 800)).toBe(true);
  });
});
