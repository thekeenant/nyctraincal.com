import { describe, expect, it } from 'vitest';

import { laneOffset, trackOffset } from './draw';
import { buildMap } from './geometry';
import { Crowd, type CarDoor } from './people';
import { trackPath } from './ropes';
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
const shapes = [...map.shapes.values()];
const LINE_METERS = 6;
const CAR_METERS = LINE_METERS * 1.7;
const shape = shapes[0];
if (!shape) throw new Error('no shape');
// The shape runs east, so its own track is south of its lane (y down), as
// drawn, bends and all.
const track = trackPath(
  shape,
  LINE_METERS,
  trackOffset(shape, LINE_METERS) - laneOffset(shape, LINE_METERS),
  1,
);
const at500 = track.px.findIndex((x) => x >= 500);
const TRACK_Y = track.py[at500] ?? 0;

function door(used = 0): CarDoor {
  return {
    tripId: 't',
    car: 0,
    x: 500,
    y: TRACK_Y,
    hx: 1,
    hy: 0,
    half: CAR_METERS / 2,
    seats: [
      [497, TRACK_Y - 2],
      [497, TRACK_Y + 2],
      [503, TRACK_Y - 2],
      [503, TRACK_Y + 2],
    ],
    used,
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

const stations = [{ id: 'S', x: 500, y: 0 }];

function crowd(): Crowd {
  return new Crowd(shapes, LINE_METERS, CAR_METERS);
}

describe('Crowd', () => {
  it('walls off both tracks and the gap between them', () => {
    const c = crowd();
    expect(c.blocked(500, TRACK_Y)).toBe(true);
    expect(c.blocked(500, TRACK_Y - LINE_METERS)).toBe(true);
    expect(c.blocked(500, TRACK_Y - LINE_METERS * 2)).toBe(true);
    expect(c.blocked(500, 200)).toBe(false);
  });

  it('keeps a crowd of 5 to 30 on the platform, never on a wall', () => {
    const c = crowd();
    for (let i = 0; i < 600; i++) {
      c.step(0.1, 0, stations, [dueTrain], new Map());
      for (const p of c.positions) expect(c.blocked(p.x, p.y)).toBe(false);
    }
    const waiting = c.positions.filter((p) => p.state === 'waiting').length;
    expect(waiting).toBeGreaterThanOrEqual(5);
    expect(waiting).toBeLessThanOrEqual(30);
  });

  it('keeps every two waiting people apart', () => {
    const c = crowd();
    for (let i = 0; i < 300; i++) c.step(0.1, 0, stations, [dueTrain], new Map());
    const people = c.positions.filter((p) => p.state === 'waiting');
    for (let i = 0; i < people.length; i++) {
      for (let j = i + 1; j < people.length; j++) {
        const a = people[i];
        const b = people[j];
        if (!a || !b) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(2);
      }
    }
  });

  it('boards walkers into free seats only, each in a seat of its own', () => {
    const c = crowd();
    const taken = new Set<number>([0]);
    for (let i = 0; i < 2000 && taken.size < 4; i++) {
      // The car is drawn fresh each frame with the seats taken so far.
      const used = [...taken].reduce((a, s) => a | (1 << s), 0);
      const stopped = new Map([['S', [door(used)]]]);
      for (const b of c.step(0.1, 0, stations, [dueTrain], stopped)) {
        expect(taken.has(b.seat)).toBe(false);
        taken.add(b.seat);
      }
      // Off the platform only past the car's middle door, into the car.
      for (const p of c.positions) {
        if (p.state === 'boarding' && c.blocked(p.x, p.y)) {
          expect(Math.abs(p.x - 500)).toBeLessThan(CAR_METERS);
        }
      }
    }
    expect(taken.size).toBe(4);
  });

  it('lets a rider step off through the middle door onto the platform', () => {
    const c = crowd();
    expect(c.stepOff(door(1), 0)).toBe(true);
    const [start] = c.positions;
    expect(start).toMatchObject({ x: 497, y: TRACK_Y - 2 });
    for (let i = 0; i < 40; i++) c.step(0.1, 0, [], [], new Map());
    const [rider] = c.positions;
    expect(rider).toBeDefined();
    expect(rider && c.blocked(rider.x, rider.y)).toBe(false);
  });
});
