import { describe, expect, it } from 'vitest';

import { laneOffset, lineOf, riderSpots } from './draw';

describe('laneOffset', () => {
  // Offsets are to the right of travel: along (-dy, dx), with y down the
  // screen. A north shape here travels up the screen, (0, -1), so right is
  // +x; a south one travels down, so right is -x.
  const xOf = (direction: 'N' | 'S', offset: number): number =>
    direction === 'N' ? offset : -offset;

  it('draws both directions of a line in the same lane', () => {
    const north = xOf('N', laneOffset({ route: 'A', direction: 'N' }, 10));
    const south = xOf('S', laneOffset({ route: 'A', direction: 'S' }, 10));
    expect(north).toBeCloseTo(south);
  });
});

describe('lineOf', () => {
  it('maps expresses and shuttles to their bullet', () => {
    expect(lineOf('7X')).toBe('7');
    expect(lineOf('GS')).toBe('S');
    expect(lineOf('SI')).toBe('SI');
  });
});

describe('riderSpots', () => {
  it('keeps every rider inside the car', () => {
    const length = 18;
    const width = 15;
    const radius = width * 0.11;
    for (const [x, y] of riderSpots(8, length, width, 12345)) {
      expect(Math.abs(x) + radius).toBeLessThan(length / 2);
      expect(Math.abs(y) + radius).toBeLessThan(width / 2);
    }
  });
});
