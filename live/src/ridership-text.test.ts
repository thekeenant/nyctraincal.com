import { describe, expect, it } from 'vitest';

import { hourText, ridersPerCarLine, roughly, stationLine } from './ridership-text';

describe('ridership text', () => {
  it('rounds counts to two figures', () => {
    expect(roughly(9489)).toBe(9500);
    expect(roughly(935)).toBe(940);
    expect(roughly(14.2)).toBe(14);
    expect(roughly(6.4)).toBe(6);
    expect(roughly(0.4)).toBe(0);
  });

  it('names the hours the way people say them', () => {
    expect([0, 3, 8, 12, 13, 18, 23].map(hourText)).toEqual([
      'midnight',
      '3am',
      '8am',
      'noon',
      '1pm',
      '6pm',
      '11pm',
    ]);
  });

  it('says how many come into a station, and when', () => {
    expect(stationLine({ entries: 2518, day: 'weekday', hour: 8, shared: false })).toBe(
      'About 2,500 people come in here around 8am on weekdays.',
    );
    expect(stationLine({ entries: 9489, day: 'weekday', hour: 18, shared: true })).toBe(
      'About 9,500 people come in here around 6pm on weekdays, counting the stations it connects to.',
    );
    expect(stationLine({ entries: 1.2, day: 'sunday', hour: 3, shared: false })).toBe(
      'About 1 person comes in here around 3am on Sundays.',
    );
    expect(stationLine({ entries: 0.2, day: 'saturday', hour: 4, shared: false })).toBe(
      'Hardly anyone comes in here around 4am on Saturdays.',
    );
  });

  it('says about how full a car is', () => {
    expect(ridersPerCarLine(26.6)).toBe(
      'About 27 riders a car on this train (an estimate from MTA ridership)',
    );
    expect(ridersPerCarLine(0.3)).toBe(
      'Under 1 rider a car on this train (an estimate from MTA ridership)',
    );
  });
});
