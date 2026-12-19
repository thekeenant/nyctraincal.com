import { describe, expect, it } from 'vitest';

import { Hitboxes } from './hitboxes';

// A car 20 m long and 10 m wide at the origin, running along x.
const boxes = new Hitboxes([{ cx: 0, cy: 0, ux: 1, uy: 0, halfLength: 10, halfWidth: 5 }]);

describe('Hitboxes', () => {
  it('splits a line crossing a car into the parts either side', () => {
    const parts = boxes.outside(0, -20, 0, 20);
    expect(parts).toHaveLength(2);
    const [a, b] = parts;
    expect(a?.[1]).toBeCloseTo(15 / 40);
    expect(b?.[0]).toBeCloseTo(25 / 40);
  });

  it('keeps a line that misses every car whole', () => {
    expect(boxes.outside(-30, 8, 30, 8)).toEqual([[0, 1]]);
  });

  it('drops a line wholly under a car', () => {
    expect(boxes.outside(-5, 0, 5, 0)).toEqual([]);
  });

  it('ends a line running into the end of a car at its edge', () => {
    const parts = boxes.outside(-30, 0, 0, 0);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.[1]).toBeCloseTo(20 / 30);
  });

  it('knows points under a car', () => {
    expect(boxes.contains(9, 4)).toBe(true);
    expect(boxes.contains(11, 0)).toBe(false);
  });
});
