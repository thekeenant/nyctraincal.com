import { describe, expect, it } from 'vitest';

import { buildMap } from './geometry';
import { routesAt, stationText, stopEntries, trainText } from './picks';

const map = buildMap({
  stations: [
    ['101', '86 St', 0, 0],
    ['102', '86 St', 0, 900],
    ['103', 'Times Sq', 0, 1800],
  ],
  shapes: {
    a: {
      route: 'Q',
      direction: 'N',
      trips: 1,
      points: [0, 1800, 0, 0],
      stops: [
        ['103', 0],
        ['101', 1800],
      ],
    },
    b: {
      route: '1',
      direction: 'N',
      trips: 1,
      points: [0, 1800, 0, 900],
      stops: [
        ['103', 0],
        ['102', 900],
      ],
    },
  },
});

describe('picks', () => {
  it('lists routes numbers first', () => {
    expect(routesAt(map, '103')).toEqual(['1', 'Q']);
  });

  it('names a station and its trains', () => {
    expect(stationText(map, '103')).toEqual({ title: 'Times Sq', detail: 'Trains: 1 Q' });
  });

  it('names a train by where it is going and its next stop', () => {
    const text = trainText(
      map,
      {
        tripId: 't',
        route: 'Q',
        direction: 'N',
        shape: 'a',
        nextStop: '103',
        arrival: null,
        motion: 'moving',
        upcoming: [],
      },
      map.shapes.get('a'),
    );
    expect(text).toEqual({ title: 'Q train to 86 St', detail: 'Next stop: Times Sq' });
  });

  it('keeps stops with the same name apart by their routes', () => {
    const entries = stopEntries(map).map((o) => [o.name, o.routes.join(' ')]);
    expect(entries).toEqual([
      ['86 St', '1'],
      ['86 St', 'Q'],
      ['Times Sq', '1 Q'],
    ]);
  });
});
