import { describe, expect, it } from 'vitest';

import type { Direction, Shape } from './geometry';
import { buildMap } from './geometry';
import { lineCovers } from './line-covers';
import { Ropes } from './ropes';

function shape(points: number[], route = 'N', direction: Direction = 'N'): Shape {
  const map = buildMap({
    stations: [],
    shapes: { s: { route, direction, trips: 1, points, stops: [] } },
  });
  const [only] = map.shapes.values();
  if (!only) throw new Error('no shape');
  return only;
}

// How many pieces of each strand are left to draw.
function left(shapes: Shape[]): number[] {
  const ropes = new Ropes(shapes, 6, () => 'yellow');
  return [...lineCovers(ropes.strands).values()].map((own) => own.filter((c) => !c).length);
}

const STRAIGHT = [0, 0, 0, -2048];

describe('lineCovers', () => {
  it('draws a track two routes share once, each of its two sides', () => {
    expect(left([shape(STRAIGHT), shape(STRAIGHT)])).toEqual([8, 8, 0, 0]);
  });

  it('draws a branch from where it leaves the shared track', () => {
    const branch = shape([0, 0, 0, -1024, 900, -1700]);
    const [, , a = 0, b = 0] = left([shape(STRAIGHT), branch]);
    for (const n of [a, b]) {
      expect(n).toBeGreaterThan(3);
      expect(n).toBeLessThan(7);
    }
  });

  it('keeps lines that only cross', () => {
    const across = shape([-1024, -1000, 1024, -1000]);
    expect(left([shape(STRAIGHT), across])).toEqual([8, 8, 8, 8]);
  });
});
