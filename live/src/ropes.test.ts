import { describe, expect, it } from 'vitest';

import { buildMap } from './geometry';
import { Ropes, type Car } from './ropes';

// An A line running north along x = 0 and an L line running east along
// y = -500, crossing it.
const map = buildMap({
  stations: [],
  shapes: {
    a: { route: 'A', direction: 'N', trips: 1, points: [0, 0, 0, -1000], stops: [] },
    l: { route: 'L', direction: 'N', trips: 1, points: [-500, -500, 500, -500], stops: [] },
  },
});

function ropes(): Ropes {
  return new Ropes(map.shapes.values(), 6);
}

// The L tracks' largest offset, in meters, and its direction.
function bow(r: Ropes): [number, number] {
  let best: [number, number] = [0, 0];
  for (const l of r.strands.filter((s) => s.line === 'L')) {
    for (let i = 0; i < l.x.length; i++) {
      const o = r.offset(l, i);
      if (Math.hypot(...o) > Math.hypot(...best)) best = o;
    }
  }
  return best;
}

// Where the L's tracks run across x = 0, in y: lanes and bends move them.
function lY(r: Ropes): number {
  const l = r.strands.find((s) => s.line === 'L');
  if (!l) throw new Error('no L');
  let best = 0;
  let bestX = Infinity;
  for (let i = 0; i < l.x.length; i++) {
    if (Math.abs(l.x[i] ?? 0) < bestX) {
      bestX = Math.abs(l.x[i] ?? 0);
      best = l.y[i] ?? 0;
    }
  }
  return best;
}

// An A train car going north at 9 m/s over the crossing.
function car(y: number): Car {
  return {
    line: 'A',
    track: 'A|N',
    train: 't',
    hx: 0,
    hy: -1,
    cx: 0,
    cy: y,
    length: 20,
    width: 11,
    x: 0,
    y,
    ox: 0,
    oy: 0,
    vx: 0,
    vy: -9,
    half: 10,
    side: 6,
  };
}

describe('Ropes', () => {
  it('lets a crossing train drag the other line the way it moves', () => {
    const r = ropes();
    // 9 m/s for 6 seconds, as a real train, over the crossing.
    let most = 0;
    const y = lY(r);
    for (let t = 0; t < 180; t++) {
      r.pull([car(y + 30 - t * 0.3)]);
      r.step(1 / 30);
      most = Math.min(most, bow(r)[1]);
    }
    expect(most).toBeLessThan(-1.5);
  });

  it('springs every line back once the train has gone', () => {
    const r = ropes();
    const y = lY(r);
    for (let t = 0; t < 30; t++) {
      r.pull([car(y + 40 - t * 3)]);
      r.step(1 / 30);
    }
    for (let t = 0; t < 300; t++) {
      r.pull([]);
      r.step(1 / 30);
    }
    expect(Math.hypot(...bow(r))).toBeLessThan(0.05);
  });

  it('holds its own line where the train is, and hides it there', () => {
    const r = ropes();
    const a = r.strands.find((s) => s.line === 'A');
    if (!a) throw new Error('no A');
    const i = Math.round(200 / 8);
    const at = { x: a.x[i] ?? 0, y: a.y[i] ?? 0 };
    r.pull([{ ...car(0), ...at, ox: 3, oy: 0 }]);
    r.step(1 / 30);
    expect(r.held(a, i)).toBe(true);
    expect(r.offset(a, i)[0]).toBeCloseTo(3);
  });

  it('stays calm with long frames', () => {
    const r = ropes();
    for (let t = 0; t < 40; t++) {
      r.pull([car(-460 - t * 10)]);
      r.step(0.5);
    }
    const [ox, oy] = bow(r);
    expect(Number.isFinite(ox) && Number.isFinite(oy)).toBe(true);
    expect(Math.hypot(ox, oy)).toBeLessThanOrEqual(9.001);
  });
});
