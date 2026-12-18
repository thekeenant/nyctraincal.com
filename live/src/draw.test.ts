import { describe, expect, it } from 'vitest';

import { laneOffset, lineOf, riderSpots, trainOffset } from './draw';

describe('trainOffset', () => {
  // Offsets are to the left of travel: along (-dy, dx). A north shape here
  // travels up the screen, (0, -1), so left is +x; a south one travels down,
  // so left is -x.
  const xOf = (direction: 'N' | 'S', offset: number): number =>
    direction === 'N' ? offset : -offset;

  it('draws both directions of a line in the same lane', () => {
    const north = xOf('N', laneOffset({ route: 'A', direction: 'N' }, 10));
    const south = xOf('S', laneOffset({ route: 'A', direction: 'S' }, 10));
    expect(north).toBeCloseTo(south);
  });

  it('puts the two directions on opposite sides of the line, so they pass', () => {
    const line = xOf('N', laneOffset({ route: 'A', direction: 'N' }, 10));
    const north = xOf('N', trainOffset({ route: 'A', direction: 'N' }, 10)) - line;
    const south = xOf('S', trainOffset({ route: 'A', direction: 'S' }, 10)) - line;
    expect(Math.sign(north)).toBe(-Math.sign(south));
    expect(north).not.toBe(0);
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
