import { describe, expect, it } from 'vitest';

import real from '../../web/ridership.json';
import { mostPerCar, platformCrowd } from './crowd-size';
import { parseRidership } from './ridership';

// Seconds since the epoch at `hour`:30 New York time on Friday 18 December 2026.
const at = (hour: number) => Date.UTC(2026, 11, 18, hour + 5, 30) / 1000;

describe('crowd size', () => {
  const ridership = parseRidership(real);

  it('uses made-up counts until ridership loads', () => {
    const crowd = platformCrowd(null, '127', at(8));
    expect(crowd.target).toBeGreaterThanOrEqual(5);
    expect(crowd.target).toBeLessThanOrEqual(30);
    expect(crowd.rate).toBe(0.5);
    expect(mostPerCar(null, at(8))).toBe(4);
    expect(mostPerCar(ridership, null)).toBe(4);
  });

  it('fills Times Sq in the rush and empties a quiet stop at night', () => {
    expect(platformCrowd(ridership, '127', at(8)).target).toBeGreaterThan(15);
    expect(platformCrowd(ridership, '127', at(3)).target).toBeLessThan(5);
    expect(platformCrowd(ridership, 'H04', at(3))).toEqual({
      target: 0,
      rate: expect.any(Number) as number,
    });
    expect(mostPerCar(ridership, at(8))).toBe(8);
    expect(mostPerCar(ridership, at(3))).toBe(1);
  });
});
