// The walkers: made-up people (the MTA publishes no live rider counts) who
// walk to stations, wait beside the line, board trains that have stopped and
// step off them. The line is a wall to them: the only way onto it is into a
// stopped train's cars, and riders stepping off walk straight off it.

import { addBlob, bendAt, laneOffset } from './draw';
import type { Shape } from './geometry';
import type { LiveTrain } from './trains-api';
import type { View } from './view';

const MAX_PEOPLE = 140;
// People arrive a few at a time and wait for their train, so a crowd builds
// up at a station before a train comes, instead of walkers popping up.
const MAX_WAIT_SECONDS = 120;
const MAX_WAITING_PER_STATION = 10;
const ARRIVALS_PER_STATION_SECOND = 0.06;
// Walkers head mostly for stations with a train due within this long.
const DUE_SOON_SECONDS = 180;
// Walking pace in meters a second, sped up so it reads at a glance.
const PACE = 6.4;
const GRID_METERS = 100;

/**
 * One car of a stopped train: its middle in meters, the unit vector out of
 * its door, where its seats are and how many are taken.
 */
export interface CarDoor {
  tripId: string;
  car: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
  seats: [number, number][];
  taken: number;
}

/** A walker who got into a car this step. */
export interface Boarding {
  tripId: string;
  car: number;
}

export interface StationSpot {
  id: string;
  x: number;
  y: number;
}

type Person =
  | { state: 'arriving' | 'waiting'; station: string; waited: number; walk: Walk }
  | { state: 'boarding'; station: string; waited: number; walk: Walk; door: CarDoor }
  | { state: 'leaving'; onTrain: boolean; walk: Walk };

interface Walk {
  x: number;
  y: number;
  tx: number;
  ty: number;
  seed: number;
}

// One segment of drawn line, with how close a walker may come to its center.
type Segment = [ax: number, ay: number, bx: number, by: number, clear: number];

export class Crowd {
  private people: Person[] = [];
  private readonly grid = new Map<string, Segment[]>();

  /**
   * `shapes` are the drawn track; `lineMeters` how wide a line is drawn. The
   * no-walking zone is each line's stroke plus a little margin.
   */
  constructor(shapes: Iterable<Shape>, lineMeters: number) {
    for (const shape of shapes) {
      const lane = Math.abs(laneOffset(shape, lineMeters));
      const clear = lane + lineMeters * 0.85 + 3;
      const { xs, ys } = shape;
      for (let i = 0; i < xs.length - 1; i++) {
        const seg: Segment = [xs[i] ?? 0, ys[i] ?? 0, xs[i + 1] ?? 0, ys[i + 1] ?? 0, clear];
        const reach = clear + 2;
        const c0 = cell(Math.min(seg[0], seg[2]) - reach);
        const c1 = cell(Math.max(seg[0], seg[2]) + reach);
        const r0 = cell(Math.min(seg[1], seg[3]) - reach);
        const r1 = cell(Math.max(seg[1], seg[3]) + reach);
        for (let c = c0; c <= c1; c++) {
          for (let r = r0; r <= r1; r++) {
            const key = `${c},${r}`;
            const list = this.grid.get(key);
            if (list) list.push(seg);
            else this.grid.set(key, [seg]);
          }
        }
      }
    }
  }

  /** Whether a point is on or next to a drawn line. */
  blocked(x: number, y: number): boolean {
    const list = this.grid.get(`${cell(x)},${cell(y)}`);
    if (!list) return false;
    for (const [ax, ay, bx, by, clear] of list) {
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < clear) return true;
    }
    return false;
  }

  clear(): void {
    this.people = [];
  }

  /** The rider in seat `seat` steps out of a stopped train's car. */
  stepOff(door: CarDoor, seat: number): void {
    {
      const [sx, sy] = door.seats[seat] ?? [door.x, door.y];
      const out = 40 + Math.random() * 50;
      const along = (Math.random() - 0.5) * 40;
      this.add({
        state: 'leaving',
        onTrain: true,
        walk: {
          x: sx,
          y: sy,
          tx: door.x + door.nx * out - door.ny * along,
          ty: door.y + door.ny * out + door.nx * along,
          seed: randomSeed(),
        },
      });
    }
  }

  /**
   * Moves everyone `dt` seconds on. `stations` are on screen, `trains` say
   * which stations have a train due, and `stopped` maps a station to the
   * doors of the train standing there. Returns who got into a car, so the
   * car can carry them on as riders.
   */
  step(
    dt: number,
    now: number,
    stations: StationSpot[],
    trains: LiveTrain[],
    stopped: Map<string, CarDoor[]>,
  ): Boarding[] {
    this.spawn(dt, now, stations, trains);
    const boarded: Boarding[] = [];
    this.people = this.people.filter((p) => this.move(p, dt, stopped, boarded));
    return boarded;
  }

  /** Where everyone is, in meters, and what they are doing. */
  get positions(): { x: number; y: number; state: Person['state'] }[] {
    return this.people.map(({ walk, state }) => ({ x: walk.x, y: walk.y, state }));
  }

  /** Whether anyone is still walking into a car of this train. */
  boarding(tripId: string): boolean {
    return this.people.some((p) => p.state === 'boarding' && p.door.tripId === tripId);
  }

  /** Whether there is no room for another walker. */
  get full(): boolean {
    return this.people.length >= MAX_PEOPLE;
  }

  /** `layerScale` is the scale the lines on screen were drawn at. */
  draw(
    ctx: CanvasRenderingContext2D,
    view: View,
    layerScale: number,
    radius: number,
    color: string,
  ): void {
    if (!this.people.length) return;
    const k = view.scale / layerScale;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { walk } of this.people) {
      const x = view.x(walk.x);
      const y = view.y(walk.y);
      if (x < -10 || y < -10 || x > view.width + 10 || y > view.height + 10) continue;
      // Bent like the lines and cars around them, so a walker meets the
      // seat it walks to and stays clear of the line it stops at.
      const [dx, dy] = bendAt(walk.x, walk.y, layerScale);
      addBlob(ctx, x + dx * k, y + dy * k, radius, radius * 0.95, walk.seed);
    }
    ctx.fill();
  }

  private add(person: Person): void {
    if (this.people.length < MAX_PEOPLE) this.people.push(person);
  }

  private spawn(dt: number, now: number, stations: StationSpot[], trains: LiveTrain[]): void {
    if (!stations.length) return;
    const dueSoon = new Set(
      trains
        .filter((t) => t.arrival !== null && t.arrival - now < DUE_SOON_SECONDS)
        .map((t) => t.nextStop),
    );
    const waiting = new Map<string, number>();
    for (const p of this.people) {
      if (p.state !== 'leaving') waiting.set(p.station, (waiting.get(p.station) ?? 0) + 1);
    }
    const perSecond = Math.min(1.5, stations.length * ARRIVALS_PER_STATION_SECOND);
    const count = Math.floor(perSecond * dt + Math.random());
    for (let i = 0; i < count; i++) {
      const s = stations[Math.floor(Math.random() * stations.length)];
      if (!s) continue;
      if (!dueSoon.has(s.id) && Math.random() < 0.95) continue;
      if ((waiting.get(s.id) ?? 0) >= MAX_WAITING_PER_STATION) continue;
      const start = this.clearSpot(s.x, s.y, 60, 120);
      const spot = this.crowdSpot(s.id, s.x, s.y);
      if (!start || !spot) continue;
      waiting.set(s.id, (waiting.get(s.id) ?? 0) + 1);
      this.add({
        state: 'arriving',
        station: s.id,
        waited: 0,
        walk: { x: start[0], y: start[1], tx: spot[0], ty: spot[1], seed: randomSeed() },
      });
    }
  }

  // A place in the station's crowd: each station's people gather on one
  // side of it, close together, like a platform.
  private crowdSpot(id: string, x: number, y: number): [number, number] | null {
    const side = hashText(id) * Math.PI * 2;
    for (let tries = 0; tries < 10; tries++) {
      const angle = side + (Math.random() - 0.5) * 1.2;
      const dist = 12 + Math.random() * 14;
      const px = x + Math.cos(angle) * dist;
      const py = y + Math.sin(angle) * dist;
      if (!this.blocked(px, py)) return [px, py];
    }
    return this.clearSpot(x, y, 15, 35);
  }

  // A random point `min` to `max` meters from (x, y) that is off the lines.
  private clearSpot(x: number, y: number, min: number, max: number): [number, number] | null {
    for (let tries = 0; tries < 8; tries++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = min + Math.random() * (max - min);
      const px = x + Math.cos(angle) * dist;
      const py = y + Math.sin(angle) * dist;
      if (!this.blocked(px, py)) return [px, py];
    }
    return null;
  }

  // Moves one person; false when they are gone (boarded or walked off).
  private move(
    p: Person,
    dt: number,
    stopped: Map<string, CarDoor[]>,
    boarded: Boarding[],
  ): boolean {
    const { walk } = p;
    if (p.state === 'waiting') {
      const doors = stopped.get(p.station);
      if (!doors) {
        p.waited += dt;
        return p.waited < MAX_WAIT_SECONDS;
      }
      // Into the nearest car of the train standing at the platform.
      const door = nearest(doors, walk.x, walk.y);
      if (!door) return true;
      // To the next free seat, where the car will draw them from now on.
      const [sx, sy] = door.seats[Math.min(door.taken, door.seats.length - 1)] ?? [door.x, door.y];
      door.taken++;
      walk.tx = sx;
      walk.ty = sy;
      Object.assign(p, { state: 'boarding', door });
    }
    if (
      p.state === 'boarding' &&
      !stopped.get(p.station)?.some((d) => d.tripId === p.door.tripId)
    ) {
      // The doors closed first: back to waiting, if they are off the line.
      Object.assign(p, { state: 'waiting' });
      return !this.blocked(walk.x, walk.y);
    }
    const dx = walk.tx - walk.x;
    const dy = walk.ty - walk.y;
    const left = Math.hypot(dx, dy);
    if (left < 1) {
      if (p.state === 'arriving') {
        p.state = 'waiting';
        return true;
      }
      if (p.state === 'boarding') boarded.push({ tripId: p.door.tripId, car: p.door.car });
      return false;
    }
    const stride = Math.min(left, PACE * dt);
    const nx = walk.x + (dx / left) * stride;
    const ny = walk.y + (dy / left) * stride;
    // Boarding riders cross onto the line into the cars; riders stepping
    // off may until they are clear of it. Everyone else stops at it.
    const free =
      p.state === 'boarding' ||
      (p.state === 'leaving' && p.onTrain && this.blocked(walk.x, walk.y));
    if (!free && this.blocked(nx, ny)) {
      if (p.state === 'arriving') {
        p.state = 'waiting';
        return true;
      }
      return false;
    }
    if (p.state === 'leaving' && p.onTrain && !this.blocked(nx, ny)) p.onTrain = false;
    walk.x = nx;
    walk.y = ny;
    return true;
  }
}

function cell(meters: number): number {
  return Math.floor(meters / GRID_METERS);
}

function randomSeed(): number {
  return Math.floor(Math.random() * 1e9);
}

function nearest(doors: CarDoor[], x: number, y: number): CarDoor | undefined {
  let best: CarDoor | undefined;
  let bestD = Infinity;
  for (const door of doors) {
    const d = Math.hypot(door.x - x, door.y - y);
    if (d < bestD) {
      best = door;
      bestD = d;
    }
  }
  return best;
}

// A number in 0..1 from a station id, the same every time.
function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}
