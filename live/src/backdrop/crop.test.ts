import { describe, expect, it } from 'vitest';

import { buildMap, type RawMap } from '../geometry';
import type { LiveTrain } from '../trains-api';
import { boxAround, cropMap, trainsNear, trimShape } from './crop';

const raw: RawMap = {
  stations: [
    ['A1', 'Near', 0, 0],
    ['B1', 'Far', 5000, 5000],
  ],
  shapes: {
    // West to east through the box, a point every 100 m, stops at -1000,
    // 0 and 1000 m from its middle.
    through: {
      route: 'A',
      direction: 'N',
      trips: 1,
      points: Array.from({ length: 31 }, (_, i) => [i * 100 - 1500, 0]).flat(),
      stops: [
        ['W', 500],
        ['A1', 1500],
        ['E', 2500],
      ],
    },
    away: { route: 'C', direction: 'N', trips: 1, points: [4000, 4000, 4100, 4100], stops: [] },
  },
  // A park around the whole box, with no corner inside it.
  parks: [
    [-500, -500, 500, -500, 500, 500, -500, 500],
    [3000, 3000, 3100, 3000, 3100, 3100],
  ],
  water: [[3000, 3000, 3100, 3000, 3100, 3100]],
  transfers: [['A1', 'B1', 60]],
};

describe('trimShape', () => {
  it('keeps the stretch in the box plus one point each side, stops measured from it', () => {
    const shape = raw.shapes.through;
    if (!shape) throw new Error('no shape');
    const trimmed = trimShape(shape, boxAround(0, 0, 250, 100));
    // Points at -200 to 200 are inside; -300 and 300 come along.
    expect(trimmed?.points).toEqual([-300, 0, -200, 0, -100, 0, 0, 0, 100, 0, 200, 0, 300, 0]);
    expect(trimmed?.stops).toEqual([['A1', 300]]);
  });

  it('drops a shape with no point in the box', () => {
    const shape = raw.shapes.away;
    if (!shape) throw new Error('no shape');
    expect(trimShape(shape, boxAround(0, 0, 250, 100))).toBeNull();
  });
});

describe('cropMap', () => {
  it('keeps the shapes and parks that reach the box, and all the water', () => {
    const cropped = cropMap(raw, boxAround(0, 0, 1200, 100));
    expect(Object.keys(cropped.shapes)).toEqual(['through']);
    expect(cropped.shapes.through?.stops).toEqual([
      ['W', 300],
      ['A1', 1300],
      ['E', 2300],
    ]);
    expect(cropped.parks).toHaveLength(1);
    expect(cropped.water).toHaveLength(1);
    expect(cropped.stations).toHaveLength(2);
  });

  it('keeps the busiest of a route variants that are one line in the box', () => {
    const through = raw.shapes.through;
    if (!through) throw new Error('no shape');
    const variants: RawMap = {
      ...raw,
      shapes: {
        // A longer branch: the same line in the box, its stops further along.
        quiet: {
          ...through,
          trips: 1,
          points: [-5000, 0, ...through.points],
          stops: through.stops.map(([id, d]): [string, number] => [id, d + 3500]),
        },
        busy: { ...through, trips: 9 },
        express: { ...through, trips: 1, stops: [] },
      },
    };
    const cropped = cropMap(variants, boxAround(0, 0, 1200, 100));
    expect(Object.keys(cropped.shapes).sort()).toEqual(['busy', 'express']);
  });
});

describe('trainsNear', () => {
  const train = (tripId: string, nextStop: string): LiveTrain => ({
    tripId,
    route: 'A',
    direction: 'N',
    shape: null,
    nextStop,
    arrival: null,
    motion: 'moving',
    upcoming: [],
  });

  it('keeps trains heading for a stop on the kept track', () => {
    const map = buildMap(cropMap(raw, boxAround(0, 0, 250, 100)));
    const near = trainsNear([train('t1', 'A1'), train('t2', 'W'), train('t3', 'B1')], map);
    expect(near.map((t) => t.tripId)).toEqual(['t1']);
  });
});
