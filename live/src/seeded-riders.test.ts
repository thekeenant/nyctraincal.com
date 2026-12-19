import { describe, expect, it } from 'vitest';
import { seededRandom } from './crowd-clock';
import { seatOrder } from './seeded-riders';

describe('seatOrder', () => {
  it('uses every seat once', () => {
    for (let seed = 1; seed < 30; seed++) {
      expect([...seatOrder(seededRandom(seed))].sort((a, b) => a - b)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7,
      ]);
    }
  });

  it('puts the first rider anywhere in the car, not always the same end', () => {
    const firsts = new Set<number>();
    for (let seed = 1; seed < 200; seed++) firsts.add(seatOrder(seededRandom(seed))[0] ?? -1);
    expect(firsts.size).toBe(8);
  });

  it('seats a pair side by side, in one column', () => {
    for (let seed = 1; seed < 30; seed++) {
      const [a = 0, b = 0] = seatOrder(seededRandom(seed));
      expect(a >> 1).toBe(b >> 1);
    }
  });
});
