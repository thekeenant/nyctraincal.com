import { describe, expect, it } from 'vitest';

import { buildMap } from './geometry';
import { frontAt } from './train-motion';

const map = buildMap({
  stations: [],
  shapes: {
    'L..S01R': { route: 'L', direction: 'S', trips: 1, points: [0, 0, 2000, 0], stops: [] },
  },
});
const shape = map.shapes.get('L..S01R');

describe('frontAt', () => {
  it('centers a stopped train on its platform', () => {
    if (!shape) throw new Error('no shape');
    expect(frontAt(shape, 1000, 160)).toBe(1080);
  });

  it('keeps a train at either end of its line wholly on its track', () => {
    if (!shape) throw new Error('no shape');
    // At the first stop the train's back is at the start, not before it.
    expect(frontAt(shape, 0, 160)).toBe(160);
    // At the last stop its front is at the end, not past it.
    expect(frontAt(shape, 2000, 160)).toBe(2000);
  });
});
