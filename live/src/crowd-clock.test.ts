import { describe, expect, it } from 'vitest';

import { arrivalSeed, arrivalsBetween, seededRandom } from './crowd-clock';

describe('crowd clock', () => {
  it('gives everyone the same arrivals for the same station and time', () => {
    const a = arrivalsBetween('127', 1_797_600_000, 1_797_600_600, 0.5);
    const b = arrivalsBetween('127', 1_797_600_000, 1_797_600_600, 0.5);
    expect(a).toEqual(b);
    // About half the seconds have someone, and another station differs.
    expect(a.length).toBeGreaterThan(240);
    expect(a.length).toBeLessThan(360);
    expect(arrivalsBetween('R17', 1_797_600_000, 1_797_600_600, 0.5)).not.toEqual(a);
  });

  it('splits a span into parts with the same arrivals as the whole', () => {
    const whole = arrivalsBetween('A02', 1000, 1300, 0.5);
    const parts = [
      ...arrivalsBetween('A02', 1000, 1100.4, 0.5),
      ...arrivalsBetween('A02', 1100.4, 1300, 0.5),
    ];
    expect(parts).toEqual(whole);
  });

  it('draws the same numbers from the same seed', () => {
    const a = seededRandom(arrivalSeed('127', 5));
    const b = seededRandom(arrivalSeed('127', 5));
    const xs = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(xs);
    for (const x of xs) expect(x).toBeGreaterThanOrEqual(0);
    for (const x of xs) expect(x).toBeLessThan(1);
  });
});
