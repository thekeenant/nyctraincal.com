import { describe, expect, it } from 'vitest';

import type { Strand } from './ropes';
import { atRest, strideAt } from './still-paths';

const NODES = 100;

// A straight strand; `moved` sets one node's offset, `held` has a train on it.
function strand(change?: { moved?: number; held?: number }): Strand {
  const f = (): Float32Array => new Float32Array(NODES);
  const motion = {
    ox: f(),
    oy: f(),
    vx: f(),
    vy: f(),
    fx: f(),
    fy: f(),
    fd: f(),
    held: new Uint8Array(NODES),
    tx: f(),
    ty: f(),
    lo: 0,
    hi: NODES - 1,
  };
  if (change?.moved !== undefined) motion.ox[change.moved] = 1;
  if (change?.held !== undefined) motion.held[change.held] = 1;
  return {
    line: 'A',
    route: 'A',
    track: 'A|N',
    x: f(),
    y: f(),
    stops: [],
    minX: 0,
    minY: 0,
    maxX: 0,
    maxY: 0,
    motion: change ? motion : null,
  };
}

describe('atRest', () => {
  it('holds for a line no train has touched', () => {
    expect(atRest(strand(), 0, 32)).toBe(true);
  });

  it('fails only for the stretch that is bent', () => {
    const bent = strand({ moved: 40 });
    expect(atRest(bent, 32, 64)).toBe(false);
    expect(atRest(bent, 0, 32)).toBe(true);
    expect(atRest(bent, 64, 99)).toBe(true);
  });

  it('fails under a train even where the line is straight', () => {
    expect(atRest(strand({ held: 40 }), 32, 64)).toBe(false);
  });
});

describe('strideAt', () => {
  it('keeps every node zoomed in and a bounded number zoomed out', () => {
    expect(strideAt(2)).toBe(1);
    // The same points on screen at any zoom: 2 to 4 pixels apart.
    for (const scale of [0.02, 0.05, 0.1, 0.2]) {
      const pixels = strideAt(scale) * 8 * scale;
      expect(pixels).toBeGreaterThan(2);
      expect(pixels).toBeLessThanOrEqual(4);
    }
  });
});
