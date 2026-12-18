import { describe, expect, it } from 'vitest';

import { buildMap } from './geometry';
import { Crowd, type CarDoor } from './people';
import type { LiveTrain } from './trains-api';

// One east-west track along y = 0, with a station at its middle.
const map = buildMap({
  stations: [['S', 'Station', 500, 0]],
  shapes: {
    '4..N01R': {
      route: '4',
      direction: 'N',
      trips: 1,
      points: [0, 0, 1000, 0],
      stops: [['S', 500]],
    },
  },
});
const LINE_METERS = 12;

function door(): CarDoor {
  return {
    tripId: 't',
    car: 0,
    x: 500,
    y: 0,
    nx: 0,
    ny: 1,
    seats: [
      [498, 1],
      [502, -1],
    ],
    taken: 0,
  };
}

// A train due at the station soon, so walkers head there.
const dueTrain: LiveTrain = {
  tripId: 't',
  route: '4',
  direction: 'N',
  shape: null,
  nextStop: 'S',
  arrival: 100,
  motion: 'moving',
};

describe('Crowd', () => {
  it('treats the line and a margin around it as blocked', () => {
    const crowd = new Crowd(map.shapes.values(), LINE_METERS);
    expect(crowd.blocked(500, 0)).toBe(true);
    expect(crowd.blocked(500, 8)).toBe(true);
    expect(crowd.blocked(500, 40)).toBe(false);
  });

  it('never lets a walker onto the line with no train stopped', () => {
    const crowd = new Crowd(map.shapes.values(), LINE_METERS);
    const stations = [{ id: 'S', x: 500, y: 0 }];
    const trains = [dueTrain];
    let seen = 0;
    for (let i = 0; i < 600; i++) {
      crowd.step(0.1, 0, stations, trains, new Map());
      for (const p of crowd.positions) {
        seen++;
        expect(crowd.blocked(p.x, p.y)).toBe(false);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('seats a boarding walker in the stopped car and reports it', () => {
    const crowd = new Crowd(map.shapes.values(), LINE_METERS);
    const stations = [{ id: 'S', x: 500, y: 0 }];
    const stopped = new Map([['S', [door()]]]);
    let boarded = 0;
    // A train stands at the platform the whole time: walkers come, board.
    for (let i = 0; i < 3000 && !boarded; i++) {
      boarded += crowd.step(0.1, 0, stations, [dueTrain], stopped).length;
    }
    expect(boarded).toBeGreaterThan(0);
  });

  it('lets a rider step off the train and walk clear of the line', () => {
    const crowd = new Crowd(map.shapes.values(), LINE_METERS);
    crowd.stepOff(door(), 0);
    expect(crowd.positions).toHaveLength(1);
    for (let i = 0; i < 20; i++) crowd.step(0.1, 0, [], [], new Map());
    const [rider] = crowd.positions;
    expect(rider && crowd.blocked(rider.x, rider.y)).toBe(false);
  });
});
