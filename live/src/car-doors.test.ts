import { describe, expect, it } from 'vitest';
import { carry } from './car-doors';

describe('carry', () => {
  it('keeps a point in the same place in a car that moves and turns', () => {
    // 2 m ahead of the middle and 1 m to its left, in a car facing east
    // that moves to (10, 0) and turns to face south (+y).
    const [x, y] = carry([2, 1], { x: 0, y: 0, hx: 1, hy: 0 }, { x: 10, y: 0, hx: 0, hy: 1 });
    expect(x).toBeCloseTo(9);
    expect(y).toBeCloseTo(2);
  });
});
