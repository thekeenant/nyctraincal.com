import { describe, expect, it } from 'vitest';
import { Flight, fitBox } from './camera-flight';

const keep = (s: number): number => s;

describe('fitBox', () => {
  it('fits the box whole around the given middle', () => {
    const [cx, cy, scale] = fitBox([0, 0, 1000, 500], 1200, 800, [600, 400], keep);
    // 1200 - 96 px across 1000 m; 800 - 96 px down 500 m: width limits.
    expect(scale).toBeCloseTo(1.104);
    expect([cx, cy]).toEqual([500, 250]);
  });

  it('centers the box on a middle off the screen center', () => {
    const [cx, , scale] = fitBox([0, 0, 100, 100], 1200, 800, [400, 400], keep);
    // The box's center, 50 m, sits under screen x 400.
    expect((50 - cx) * scale + 600).toBeCloseTo(400);
  });
});

describe('Flight', () => {
  it('starts where it was, ends where it goes, and says when done', () => {
    const flight = new Flight([0, 0, 1], [100, 50, 4], 1000);
    expect(flight.at(1000)).toEqual([[0, 0, 1], false]);
    const [[x, , s]] = flight.at(1350);
    expect(x).toBeCloseTo(50);
    expect(s).toBeCloseTo(2);
    expect(flight.at(1700)).toEqual([[100, 50, 4], true]);
  });
});
