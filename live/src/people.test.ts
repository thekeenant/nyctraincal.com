import { describe, expect, it } from 'vitest';

import { laneOffset, trackOffset } from './draw';
import { buildMap } from './geometry';
import { Crowd, type CarDoor, type Coming, type Trains } from './people';
import { trackPath } from './ropes';

// One east-west line along y = 0 with three stations; trains run east.
const map = buildMap({
  stations: [
    ['S', 'Start', 500, 0],
    ['M', 'Middle', 1500, 0],
    ['T', 'End', 2500, 0],
  ],
  shapes: {
    '4..N01R': {
      route: '4',
      direction: 'N',
      trips: 1,
      points: [0, 0, 3000, 0],
      stops: [
        ['S', 500],
        ['M', 1500],
        ['T', 2500],
      ],
    },
  },
});
const shapes = [...map.shapes.values()];
const LINE_METERS = 6;
const CAR_METERS = LINE_METERS * 1.7;
const first = shapes[0];
if (!first) throw new Error('no shape');
const shape = first;
// The train's own track, as drawn, bends and all.
const track = trackPath(
  shape,
  LINE_METERS,
  trackOffset(shape, LINE_METERS) - laneOffset(shape, LINE_METERS),
  1,
);
const trackY = (x: number): number => track.py[track.px.findIndex((px) => px >= x)] ?? 0;

function door(x: number, used = 0): CarDoor {
  const y = trackY(x);
  return {
    tripId: 't',
    car: 0,
    x,
    y,
    hx: 1,
    hy: 0,
    half: CAR_METERS / 2,
    seats: [
      [x - 3, y - 2],
      [x - 3, y + 2],
      [x + 3, y - 2],
      [x + 3, y + 2],
    ],
    used,
  };
}

// A train `t` due at S in 30 seconds, doors open at `open` if given.
function trains(open?: string, used = 0): Trains {
  const coming: Coming = {
    tripId: 't',
    route: '4',
    direction: 'N',
    shape,
    d: 500,
    eta: 30,
  };
  const cars = open ? [door(open === 'S' ? 500 : 1500, used)] : [];
  return {
    coming: (station) => (station === 'S' ? [coming] : []),
    doors: new Map(open ? [[open, cars]] : []),
    seatAt: () => null,
    carAt: (_, car) => cars.find((c) => c.car === car) ?? null,
  };
}

const stations = [{ id: 'S', x: 500, y: 0 }];

function crowd(): Crowd {
  return new Crowd(map, shapes, LINE_METERS, CAR_METERS);
}

// The clock the crowd runs on, a tenth of a second a step.
let clock = 1_797_600_000;
const tick = (): number => (clock += 0.1);

describe('Crowd', () => {
  it('walls off both tracks and the gap between them', () => {
    const { platforms } = crowd();
    const y = trackY(500);
    expect(platforms.blocked(500, y)).toBe(true);
    expect(platforms.blocked(500, y - LINE_METERS)).toBe(true);
    expect(platforms.blocked(500, y - LINE_METERS * 2)).toBe(true);
    expect(platforms.blocked(500, 200)).toBe(false);
  });

  it('keeps 5 to 30 waiting on the platform their train pulls in beside', () => {
    const c = crowd();
    for (let i = 0; i < 600; i++) {
      c.step(0.1, stations, trains(), tick());
      for (const p of c.positions) expect(c.platforms.blocked(p.x, p.y)).toBe(false);
    }
    const waiting = c.positions.filter((p) => p.state === 'waiting');
    expect(waiting.length).toBeGreaterThanOrEqual(5);
    expect(waiting.length).toBeLessThanOrEqual(30);
    // Right of an eastbound train's travel is +y: past its track.
    for (const p of waiting) expect(p.y).toBeGreaterThan(trackY(p.x));
    // Each is waiting for that train.
    for (const p of waiting) expect(c.waitingFor(p.id)).toBe('t');
  });

  it('keeps every two waiting people apart', () => {
    const c = crowd();
    for (let i = 0; i < 300; i++) c.step(0.1, stations, trains(), tick());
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

  it('carries someone walking to their seat along with a car that moves off', () => {
    const c = crowd();
    for (let i = 0; i < 100; i++) c.step(0.1, stations, trains(), tick());
    // Until someone is through the door, inside the car.
    let inside: number | null = null;
    for (let i = 0; i < 2000 && inside === null; i++) {
      c.step(0.1, stations, trains('S'), tick());
      inside =
        c.positions.find((p) => p.state === 'boarding' && c.platforms.blocked(p.x, p.y))?.id ??
        null;
    }
    expect(inside).not.toBeNull();
    // The train pulls out, 1 m a step: they go with it, never more than the
    // car's move and a stride in a step, and stay inside the car.
    let shift = 0;
    let last = c.positions.find((p) => p.id === inside);
    for (let i = 0; i < 100 && c.where(inside ?? -1)?.kind === 'walking'; i++) {
      shift += 1;
      const moving: Trains = {
        coming: () => [],
        doors: new Map(),
        seatAt: () => null,
        carAt: () => door(500 + shift),
      };
      c.step(0.1, stations, moving, tick());
      const now = c.positions.find((p) => p.id === inside);
      if (!now || !last) break;
      expect(Math.hypot(now.x - last.x, now.y - last.y)).toBeLessThan(1 + 6.4 * 0.1 + 0.01);
      expect(Math.abs(now.x - (500 + shift))).toBeLessThan(CAR_METERS);
      last = now;
    }
    expect(c.where(inside ?? -1)?.kind).toBe('riding');
  });

  it('boards the same people into seats of their own, one dot each', () => {
    const c = crowd();
    for (let i = 0; i < 100; i++) c.step(0.1, stations, trains(), tick());
    const waitingIds = new Set(c.positions.filter((p) => p.state === 'waiting').map((p) => p.id));
    for (let i = 0; i < 2000 && c.ridersOf('t').length < 4; i++) {
      const used = c.ridersOf('t').reduce((a, r) => a | (1 << r.seat), 0);
      c.step(0.1, stations, trains('S', used), tick());
      // A seat is drawn taken only once its person sits in it: no dot shows
      // in the car before someone walks in.
      const drawn = c.seats('t', 1, () => ({
        route: 'A',
        direction: 'S',
        boarded: '',
        ahead: [],
        watched: true,
      }))[0];
      expect((drawn ?? 0).toString(2).replaceAll('0', '').length).toBe(c.ridersOf('t').length);
      // Off the platform only past the car's middle door, into the car.
      for (const p of c.positions) {
        if (p.state === 'boarding' && c.platforms.blocked(p.x, p.y)) {
          expect(Math.abs(p.x - 500)).toBeLessThan(CAR_METERS);
        }
      }
    }
    const riders = c.ridersOf('t');
    expect(riders).toHaveLength(4);
    expect(new Set(riders.map((r) => r.seat)).size).toBe(4);
    // Every rider is someone who was waiting, and is no longer walking.
    for (const r of riders) {
      expect(waitingIds.has(r.life.id)).toBe(true);
      expect(c.where(r.life.id)).toEqual({ kind: 'riding', tripId: 't', car: 0, seat: r.seat });
    }
  });

  it('lets a rider off at their stop as the same person, onto the platform', () => {
    const c = crowd();
    for (let i = 0; i < 100; i++) c.step(0.1, stations, trains(), tick());
    for (let i = 0; i < 2000 && c.ridersOf('t').length < 1; i++) {
      c.step(0.1, stations, trains('S'), tick());
    }
    const [rider] = c.ridersOf('t');
    if (!rider) throw new Error('nobody boarded');
    const id = rider.life.id;
    const stop = rider.life.ride.alight;
    expect(c.dueOff('t', stop, [stop])).toContain(rider);
    expect(c.stepOff(door(1500, 1 << rider.seat), rider, stop)).toBe(true);
    expect(c.ridersOf('t')).not.toContain(rider);
    for (let i = 0; i < 40; i++) c.step(0.1, [], trains(), tick());
    const off = c.where(id);
    expect(off?.kind).toBe('walking');
    if (off?.kind === 'walking') expect(c.platforms.blocked(off.x, off.y)).toBe(false);
  });
});
