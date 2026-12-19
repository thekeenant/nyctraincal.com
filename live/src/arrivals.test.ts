import { describe, expect, it } from 'vitest';

import { arrivalsAt, minutesText } from './arrivals';
import { buildMap } from './geometry';
import type { LiveTrain } from './trains-api';

// A line north from Alpha to Gamma by way of Beta.
const map = buildMap({
  stations: [
    ['A', 'Alpha', 0, 0],
    ['B', 'Beta', 0, -400],
    ['C', 'Gamma', 0, -1000],
  ],
  shapes: {
    '1..N01R': {
      route: '1',
      direction: 'N',
      trips: 10,
      points: [0, 0, 0, -1000],
      stops: [
        ['A', 0],
        ['B', 400],
        ['C', 1000],
      ],
    },
  },
});

function train(tripId: string, upcoming: [string, number][], route = '1'): LiveTrain {
  return {
    tripId,
    route,
    direction: 'N',
    shape: '1..N01R',
    nextStop: upcoming[0]?.[0] ?? 'C',
    arrival: upcoming[0]?.[1] ?? null,
    motion: 'moving',
    upcoming,
  };
}

describe('arrivalsAt', () => {
  it('lists each line and way with its next trains, soonest first', () => {
    const trains = [
      train('t2', [
        ['B', 1600],
        ['C', 1700],
      ]),
      train('t1', [
        ['B', 1100],
        ['C', 1200],
      ]),
      train('t3', [
        ['A', 1000],
        ['B', 1900],
        ['C', 2000],
      ]),
      train('t4', [
        ['B', 1300],
        ['C', 1400],
      ]),
    ];
    const groups = arrivalsAt(map, trains, 'B', 1000);
    expect(groups).toEqual([
      { route: '1', direction: 'N', to: 'Gamma', inSeconds: [100, 300, 600] },
    ]);
  });

  it('leaves out trains long gone, far off, or ending their run there', () => {
    const trains = [
      train('gone', [
        ['B', 900],
        ['C', 1000],
      ]),
      train('far', [
        ['B', 9000],
        ['C', 9100],
      ]),
      train('ends', [
        ['A', 1000],
        ['B', 1100],
      ]),
    ];
    expect(arrivalsAt(map, trains, 'B', 1000)).toEqual([]);
  });

  it('puts a variant like the 6 express with its line', () => {
    const groups = arrivalsAt(
      map,
      [
        train(
          'x',
          [
            ['B', 1060],
            ['C', 1100],
          ],
          '6X',
        ),
      ],
      'B',
      1000,
    );
    expect(groups[0]?.route).toBe('6');
  });
});

describe('minutesText', () => {
  it('says now for a train about to come, then whole minutes', () => {
    expect(minutesText(20)).toBe('Now');
    expect(minutesText(61)).toBe('1 min');
    expect(minutesText(720)).toBe('12 min');
  });
});
