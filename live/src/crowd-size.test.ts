import { describe, expect, it } from 'vitest';

import real from '../../web/ridership.json';
import { platformCrowd, ridersPerSeatedCar, trainLoad } from './crowd-size';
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
    expect(ridersPerSeatedCar(null, at(8), 1)).toBe(2);
    expect(ridersPerSeatedCar(ridership, null, 1)).toBe(2);
  });

  it('fills Times Sq in the rush and empties a quiet stop at night', () => {
    expect(platformCrowd(ridership, '127', at(8)).target).toBeGreaterThan(15);
    expect(platformCrowd(ridership, '127', at(3)).target).toBeLessThan(5);
    expect(platformCrowd(ridership, 'H04', at(3))).toEqual({
      target: 0,
      rate: expect.any(Number) as number,
    });
    // An average train fills its seats in the rush, and has hardly anyone
    // at 3am; a packed one never has more people than seats.
    expect(ridersPerSeatedCar(ridership, at(8), 1)).toBeGreaterThan(6);
    expect(ridersPerSeatedCar(ridership, at(3), 1)).toBeLessThan(1);
    expect(ridersPerSeatedCar(ridership, at(8), 3)).toBe(8);
  });

  it('runs some trains packed, some half full and some nearly empty', () => {
    const date = new Date(at(13) * 1000);
    const ahead = ['127', '128', '129', '130', '131'];
    const loads = Array.from({ length: 400 }, (_, i) =>
      trainLoad(ridership, `trip${String(i)}`, ahead, date),
    );
    // The same for everyone: from the trip alone.
    expect(trainLoad(ridership, 'trip7', ahead, date)).toBe(loads[7]);
    const share = (test: (load: number) => boolean) => loads.filter(test).length / loads.length;
    const middle = [...loads].sort((a, b) => a - b)[200] ?? 0;
    expect(share((l) => l < middle / 2)).toBeGreaterThan(0.1);
    expect(share((l) => l > middle * 2)).toBeGreaterThan(0.1);
    expect(share((l) => l > middle / 1.5 && l < middle * 1.5)).toBeGreaterThan(0.3);
  });

  it('fills trains through busy stations more than through quiet ones', () => {
    const date = new Date(at(17) * 1000);
    const mean = (ahead: string[]) => {
      let sum = 0;
      for (let i = 0; i < 400; i++) sum += trainLoad(ridership, `t${String(i)}`, ahead, date);
      return sum / 400;
    };
    // Times Sq and Grand Central against the Rockaway Park shuttle.
    expect(mean(['127', '631'])).toBeGreaterThan(2 * mean(['H04', 'H12', 'H13']));
  });
});
