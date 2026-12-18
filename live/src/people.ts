// The walkers: made-up people (the MTA publishes no live rider counts) who
// wait on platform strips beside the tracks, board trains that stop there
// and step off them.
//
// The rules hold by construction:
// - Every track of every line is a wall. Walkers check each step against
//   the walls and turn or stop rather than cross one.
// - The only way through a wall is the middle door of a car standing beside
//   a walker's own platform. The walk to that door is checked clear of
//   every wall before it starts; from the door the walker goes to a free
//   seat, and the car keeps them in that exact seat, so nothing snaps.
// - Riders step off the same way: from their seat to the middle door, out
//   to the platform on a side clear of every other track.
// - Walkers keep room from each other, and grow in and shrink out, so no
//   dot pops or lands on another.

import { addBlob, TRACK_HALF_LINES } from './draw';
import type { Shape } from './geometry';
import { trackPath } from './ropes';
import type { LiveTrain } from './trains-api';
import type { View } from './view';

const MAX_PEOPLE = 1200;
// Each platform keeps a crowd of between these many people waiting, the
// same for a station every visit.
const MIN_CROWD = 5;
const MAX_CROWD = 30;
const MAX_WAIT_SECONDS = 120;
// How often a station short of its crowd gets another walker, per second.
const ARRIVALS_PER_STATION_SECOND = 0.5;
// Walkers head mostly for stations with a train due within this long.
const DUE_SOON_SECONDS = 180;
// Walking pace in meters a second, sped up so it reads at a glance.
const PACE = 6.4;
// Waiting people shuffle about this far from their spot, this slowly.
const SHUFFLE_METERS = 1.5;
const SHUFFLE_PACE = 0.8;
// Walkers leave by walking along their platform this far, then shrink out.
const AWAY_METERS = 160;
// Room each walker keeps around itself, in meters: a little more than a
// dot, so two people never draw as one.
const ROOM_METERS = 2.8;
const ROOM_PUSH_PER_SECOND = 6;
// How fast a dot grows in or shrinks out, in its size per second.
const GROW_PER_SECOND = 3;
// A walker this close to where it is going is there.
const ARRIVED_METERS = 0.01;
// A platform's crowd stands within this length along the track around the
// station, and this deep from the edge of the tracks.
const PLATFORM_METERS = 60;
const PLATFORM_DEPTH_METERS = 5;
// Room between a car's side and the platform edge, in meters.
const EDGE_METERS = 0.6;
// The farthest a waiting walker goes for a door.
const DOOR_REACH_METERS = 45;
const WALL_STEP_METERS = 4;
const CELL_METERS = 50;

/**
 * One car of a stopped train: its middle and heading in meters, half its
 * width, its seats in meters, and which seats are taken (bit k is seat k).
 */
export interface CarDoor {
  tripId: string;
  car: number;
  x: number;
  y: number;
  hx: number;
  hy: number;
  half: number;
  seats: [number, number][];
  used: number;
}

/** A walker who sat down in a car this step, in seat `seat`. */
export interface Boarding {
  tripId: string;
  car: number;
  seat: number;
}

export interface StationSpot {
  id: string;
  x: number;
  y: number;
}

interface Walk {
  x: number;
  y: number;
  /** Where they are going next, then after that. */
  path: [number, number][];
  seed: number;
  /** Drawn size, 0 to 1: they grow in and shrink out. */
  size: number;
}

type Person =
  | {
      state: 'arriving' | 'waiting';
      station: string;
      waited: number;
      walk: Walk;
      home: [number, number];
      rest: number;
    }
  // Going to a car's middle door, then through it to a seat. The first leg
  // is on the platform; the rest is past the wall, into the car.
  | { state: 'boarding'; station: string; walk: Walk; tripId: string; car: number; seat: number }
  // From a seat out through the middle door to the platform.
  | { state: 'exiting'; walk: Walk }
  | { state: 'leaving'; walk: Walk; gone: boolean };

// One stretch of wall: a piece of track and how near a walker may come.
interface Wall {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  clear: number;
}

export class Crowd {
  private readonly seen = new Set<string>();
  private people: Person[] = [];
  private readonly grid = new Map<number, Wall[]>();
  // Half a car's width plus the gap to the platform edge.
  private readonly carClear: number;

  /**
   * `shapes` are the drawn track, `lineMeters` a line's width and
   * `carMeters` a car's width. Each line's two tracks are walls as wide as
   * its cars, and so is the gap between them.
   */
  constructor(shapes: Iterable<Shape>, lineMeters: number, carMeters: number) {
    this.carClear = carMeters / 2 + EDGE_METERS;
    const half = TRACK_HALF_LINES * lineMeters;
    for (const shape of shapes) {
      // Its two tracks, and its middle, which covers the gap between them.
      for (const [track, clear] of [
        [-half, this.carClear],
        [half, this.carClear],
        [0, half],
      ] as const) {
        const { px, py } = trackPath(shape, lineMeters, track, WALL_STEP_METERS);
        for (let i = 0; i < px.length - 1; i++) {
          this.addWall({
            ax: px[i] ?? 0,
            ay: py[i] ?? 0,
            bx: px[i + 1] ?? 0,
            by: py[i + 1] ?? 0,
            clear,
          });
        }
      }
    }
  }

  /** Whether a point is on a wall: on or beside a track, or between two. */
  blocked(x: number, y: number): boolean {
    for (const w of this.grid.get(cellKey(cell(x), cell(y))) ?? []) {
      if (distanceTo(w, x, y) < w.clear) return true;
    }
    return false;
  }

  /** Whether a straight walk from a to b stays off every wall. */
  clearPath(ax: number, ay: number, bx: number, by: number): boolean {
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay));
    for (let k = 0; k <= steps; k++) {
      const t = steps ? k / steps : 0;
      if (this.blocked(ax + (bx - ax) * t, ay + (by - ay) * t)) return false;
    }
    return true;
  }

  clear(): void {
    this.people = [];
  }

  /**
   * The rider in seat `seat` steps out through the car's middle door, on a
   * side whose platform is clear of every track. False when neither side
   * is, and they stay aboard.
   */
  stepOff(door: CarDoor, seat: number): boolean {
    const [sx, sy] = door.seats[seat] ?? [door.x, door.y];
    const sides = Math.random() < 0.5 ? [1, -1] : [-1, 1];
    for (const side of sides) {
      const [ex, ey] = this.edgeOf(door, side);
      if (this.blocked(ex, ey)) continue;
      const [dx, dy] = doorOf(door, side);
      this.add({
        state: 'exiting',
        walk: {
          x: sx,
          y: sy,
          path: [
            [dx, dy],
            [ex, ey],
          ],
          seed: randomSeed(),
          size: 1,
        },
      });
      return true;
    }
    return false;
  }

  /**
   * Moves everyone `dt` seconds on. `stations` are on screen, `trains` say
   * which stations have a train due, and `stopped` maps a station to the
   * cars of the train standing there. Returns who sat down in a car.
   */
  step(
    dt: number,
    now: number,
    stations: StationSpot[],
    trains: LiveTrain[],
    stopped: Map<string, CarDoor[]>,
  ): Boarding[] {
    this.spawn(dt, now, stations, trains);
    // Seats promised to walkers on their way are taken.
    for (const p of this.people) {
      if (p.state !== 'boarding') continue;
      const door = stopped.get(p.station)?.find((d) => d.tripId === p.tripId && d.car === p.car);
      if (door) door.used |= 1 << p.seat;
    }
    const boarded: Boarding[] = [];
    this.people = this.people.filter((p) => this.move(p, dt, stopped, boarded));
    this.makeRoom(dt);
    return boarded;
  }

  /** Where everyone is, in meters, and what they are doing. */
  get positions(): { x: number; y: number; state: Person['state'] }[] {
    return this.people.map(({ walk, state }) => ({ x: walk.x, y: walk.y, state }));
  }

  /** Whether anyone is still on their way into a car of this train. */
  boarding(tripId: string): boolean {
    return this.people.some((p) => p.state === 'boarding' && p.tripId === tripId);
  }

  /** Whether there is no room for another walker. */
  get full(): boolean {
    return this.people.length >= MAX_PEOPLE;
  }

  draw(ctx: CanvasRenderingContext2D, view: View, radius: number, color: string): void {
    if (!this.people.length) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { walk } of this.people) {
      const x = view.x(walk.x);
      const y = view.y(walk.y);
      if (x < -10 || y < -10 || x > view.width + 10 || y > view.height + 10) continue;
      if (walk.size <= 0) continue;
      // Eased, so a dot swells in and settles rather than growing evenly.
      const r = radius * easeOut(walk.size);
      addBlob(ctx, x, y, r, r * 0.95, walk.seed);
    }
    ctx.fill();
  }

  private addWall(w: Wall): void {
    const reach = w.clear + 1;
    const c0 = cell(Math.min(w.ax, w.bx) - reach);
    const c1 = cell(Math.max(w.ax, w.bx) + reach);
    const r0 = cell(Math.min(w.ay, w.by) - reach);
    const r1 = cell(Math.max(w.ay, w.by) + reach);
    for (let c = c0; c <= c1; c++) {
      for (let r = r0; r <= r1; r++) {
        const key = cellKey(c, r);
        const list = this.grid.get(key);
        if (list) list.push(w);
        else this.grid.set(key, [w]);
      }
    }
  }

  // The nearest wall to a point, if any is near.
  private nearestWall(x: number, y: number): Wall | null {
    let best: Wall | null = null;
    let bestD = Infinity;
    for (const w of this.grid.get(cellKey(cell(x), cell(y))) ?? []) {
      const d = distanceTo(w, x, y);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    return best;
  }

  // The nearest clear point a little out from the wall at (x, y), if any.
  private slideOff(x: number, y: number): [number, number] | null {
    const wall = this.nearestWall(x, y);
    if (!wall) return null;
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const nx = -(wall.by - wall.ay) / length;
    const ny = (wall.bx - wall.ax) / length;
    // Which side of the wall we are on.
    const side = Math.sign((x - wall.ax) * nx + (y - wall.ay) * ny) || 1;
    for (let out = 0.2; out <= 2; out += 0.2) {
      const px = x + nx * side * out;
      const py = y + ny * side * out;
      if (!this.blocked(px, py)) return [px, py];
    }
    return null;
  }

  // The platform edge beside a car's middle door on `side`: just past the
  // car, off its track.
  private edgeOf(door: CarDoor, side: number): [number, number] {
    const out = side * (this.carClear + 0.4);
    return [door.x - door.hy * out, door.y + door.hx * out];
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
      if (p.state === 'arriving' || p.state === 'waiting') {
        waiting.set(p.station, (waiting.get(p.station) ?? 0) + 1);
      }
    }
    for (const s of stations) {
      // Busier when a train is due, so crowds grow toward a train.
      const target = Math.round(
        MIN_CROWD +
          (MAX_CROWD - MIN_CROWD) * hashText(s.id + 'crowd') * (dueSoon.has(s.id) ? 1 : 0.7),
      );
      const have = waiting.get(s.id) ?? 0;
      if (have >= target) continue;
      // A station seen for the first time already has its crowd, growing in.
      const fresh = !this.seen.has(s.id);
      this.seen.add(s.id);
      const count = fresh
        ? target - have
        : Math.random() < ARRIVALS_PER_STATION_SECOND * dt
          ? 1
          : 0;
      for (let i = 0; i < count; i++) {
        const spot = this.crowdSpot(s.id, s.x, s.y);
        if (!spot) continue;
        // Later arrivals walk in along the platform, from a spot they can
        // reach without crossing anything.
        const start = fresh ? spot : this.alongFrom(spot, 30 + Math.random() * 40);
        if (!start) continue;
        this.add({
          state: fresh ? 'waiting' : 'arriving',
          station: s.id,
          waited: fresh ? Math.random() * MAX_WAIT_SECONDS * 0.5 : 0,
          walk: { x: start[0], y: start[1], path: [spot], seed: randomSeed(), size: 0 },
          home: spot,
          rest: Math.random() * 3,
        });
      }
    }
  }

  // A point `distance` along the platform from `spot`, reachable from it in
  // a straight line without crossing a wall.
  private alongFrom(spot: [number, number], distance: number): [number, number] | null {
    const wall = this.nearestWall(spot[0], spot[1]);
    if (!wall) return null;
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const ux = (wall.bx - wall.ax) / length;
    const uy = (wall.by - wall.ay) / length;
    for (const sign of Math.random() < 0.5 ? [1, -1] : [-1, 1]) {
      const x = spot[0] + ux * sign * distance;
      const y = spot[1] + uy * sign * distance;
      if (this.clearPath(spot[0], spot[1], x, y)) return [x, y];
    }
    return null;
  }

  // A place on one of the station's two platforms, one each side of its
  // tracks for each direction: just past their walls, spread along them.
  private crowdSpot(id: string, x: number, y: number): [number, number] | null {
    const wall = this.nearestWall(x, y);
    if (!wall) return null;
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const ux = (wall.bx - wall.ax) / length;
    const uy = (wall.by - wall.ay) / length;
    for (let tries = 0; tries < 16; tries++) {
      const side = hashText(id + String(tries)) < 0.5 ? 1 : -1;
      const along = (Math.random() - 0.5) * PLATFORM_METERS;
      const bx = x + ux * along;
      const by = y + uy * along;
      // Out from the tracks to the first clear ground: the platform edge.
      let edge = -1;
      for (let out = 0; out < 60; out += 0.5) {
        if (!this.blocked(bx - uy * side * out, by + ux * side * out)) {
          edge = out;
          break;
        }
      }
      if (edge < 0) continue;
      const out = side * (edge + 0.8 + Math.random() * PLATFORM_DEPTH_METERS);
      const px = bx - uy * out;
      const py = by + ux * out;
      if (!this.blocked(px, py)) return [px, py];
    }
    return null;
  }

  // Moves one person; false when they are gone.
  private move(
    p: Person,
    dt: number,
    stopped: Map<string, CarDoor[]>,
    boarded: Boarding[],
  ): boolean {
    const { walk } = p;
    if (p.state === 'leaving' && p.gone) {
      walk.size -= dt * GROW_PER_SECOND;
      return walk.size > 0;
    }
    walk.size = Math.min(1, walk.size + dt * GROW_PER_SECOND);
    if (p.state === 'waiting') {
      const doors = stopped.get(p.station);
      if (doors && this.board(p, doors)) return true;
      p.waited += dt;
      if (p.waited >= MAX_WAIT_SECONDS && !doors) {
        // Given up on a train: off along the platform.
        this.leave(p);
        return true;
      }
      // Shuffling about their spot now and then.
      p.rest -= dt;
      if (p.rest <= 0 && !walk.path.length) {
        p.rest = 2 + Math.random() * 5;
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * SHUFFLE_METERS;
        const tx = p.home[0] + Math.cos(angle) * r;
        const ty = p.home[1] + Math.sin(angle) * r;
        if (this.clearPath(walk.x, walk.y, tx, ty)) walk.path = [[tx, ty]];
      }
    }
    if (p.state === 'boarding' && walk.path.length === 3) {
      // Still on the platform: if the train has gone, wait for the next.
      const door = stopped.get(p.station)?.find((d) => d.tripId === p.tripId && d.car === p.car);
      if (!door) {
        Object.assign(p, {
          state: 'waiting',
          waited: 0,
          home: [walk.x, walk.y],
          rest: 1,
        });
        walk.path = [];
        return true;
      }
    }
    // Walk the path, going straight on past each point with whatever of
    // this frame's stride is left, so nobody pauses at a corner.
    let budget = (p.state === 'waiting' ? SHUFFLE_PACE : PACE) * dt;
    for (;;) {
      const target = walk.path[0];
      if (!target) return this.arrive(p, boarded);
      const dx = target[0] - walk.x;
      const dy = target[1] - walk.y;
      const left = Math.hypot(dx, dy);
      const stride = Math.min(left, budget);
      const nx = left > 0 ? walk.x + (dx / left) * stride : walk.x;
      const ny = left > 0 ? walk.y + (dy / left) * stride : walk.y;
      // Through a door is the only way past a wall: everyone else checks.
      const throughDoor = p.state === 'exiting' || (p.state === 'boarding' && walk.path.length < 3);
      if (!throughDoor && this.blocked(nx, ny)) {
        // Leaving along a platform that bends: step out from the wall.
        const slid = p.state === 'leaving' ? this.slideOff(nx, ny) : null;
        if (slid) {
          walk.x = slid[0];
          walk.y = slid[1];
          return true;
        }
        // Otherwise stop there; a leaving walker shrinks out.
        if (p.state === 'leaving') Object.assign(p, { gone: true });
        walk.path = [];
        return true;
      }
      walk.x = nx;
      walk.y = ny;
      if (left - stride > ARRIVED_METERS) return true;
      walk.x = target[0];
      walk.y = target[1];
      walk.path.shift();
      budget -= stride;
      if (budget <= 0 && walk.path.length) return true;
    }
  }

  // At the end of their path: what each walker does next. False when they
  // are gone into a car.
  private arrive(p: Person, boarded: Boarding[]): boolean {
    switch (p.state) {
      case 'arriving':
        p.state = 'waiting';
        return true;
      case 'boarding':
        boarded.push({ tripId: p.tripId, car: p.car, seat: p.seat });
        return false;
      case 'exiting':
        this.leave(p);
        return true;
      case 'leaving':
        p.gone = true;
        return true;
      case 'waiting':
        return true;
    }
  }

  // A waiting walker heads for the middle door of the nearest car with a
  // free seat whose platform edge they can reach without crossing a wall.
  private board(p: Extract<Person, { home: [number, number] }>, doors: CarDoor[]): boolean {
    const { walk } = p;
    let best: { door: CarDoor; side: number; edge: [number, number]; d: number } | null = null;
    for (const door of doors) {
      const free = firstFreeSeat(door);
      if (free < 0) continue;
      const side = Math.sign((walk.x - door.x) * -door.hy + (walk.y - door.y) * door.hx) || 1;
      const edge = this.edgeOf(door, side);
      const d = Math.hypot(edge[0] - walk.x, edge[1] - walk.y);
      if (d > DOOR_REACH_METERS || (best && d >= best.d)) continue;
      if (this.blocked(edge[0], edge[1])) continue;
      if (!this.clearPath(walk.x, walk.y, edge[0], edge[1])) continue;
      best = { door, side, edge, d };
    }
    if (!best) return false;
    const { door, side, edge } = best;
    const seat = firstFreeSeat(door);
    door.used |= 1 << seat;
    walk.path = [edge, doorOf(door, side), door.seats[seat] ?? [door.x, door.y]];
    Object.assign(p, { state: 'boarding', tripId: door.tripId, car: door.car, seat });
    return true;
  }

  // Off along the platform, the way the nearest wall runs, then shrinking
  // out at the end, or wherever a wall stops them.
  private leave(p: Person): void {
    Object.assign(p, { state: 'leaving', gone: false });
    const { walk } = p;
    const wall = this.nearestWall(walk.x, walk.y);
    if (!wall) {
      walk.path = [];
      return;
    }
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const sign = Math.random() < 0.5 ? 1 : -1;
    walk.path = [
      [
        walk.x + ((wall.bx - wall.ax) / length) * sign * AWAY_METERS,
        walk.y + ((wall.by - wall.ay) / length) * sign * AWAY_METERS,
      ],
    ];
  }

  // Walkers on the platform ease apart from anyone too close, never into
  // a wall; those going through a door are left to it.
  private makeRoom(dt: number): void {
    const push = Math.min(1, dt * ROOM_PUSH_PER_SECOND);
    const onPlatform = this.people.filter(
      (p) =>
        p.state === 'arriving' ||
        p.state === 'waiting' ||
        (p.state === 'leaving' && !p.gone) ||
        (p.state === 'boarding' && p.walk.path.length === 3),
    );
    const cells = new Map<number, Walk[]>();
    const key = (c: number, r: number): number => (c + 65536) * 131072 + (r + 65536);
    for (const { walk } of onPlatform) {
      const k = key(Math.floor(walk.x / ROOM_METERS), Math.floor(walk.y / ROOM_METERS));
      const list = cells.get(k);
      if (list) list.push(walk);
      else cells.set(k, [walk]);
    }
    const tryMove = (w: Walk, x: number, y: number): boolean => {
      if (this.blocked(x, y)) return false;
      w.x = x;
      w.y = y;
      return true;
    };
    for (const { walk: a } of onPlatform) {
      const c = Math.floor(a.x / ROOM_METERS);
      const r = Math.floor(a.y / ROOM_METERS);
      for (let dc = -1; dc <= 1; dc++) {
        for (let dr = -1; dr <= 1; dr++) {
          for (const b of cells.get(key(c + dc, r + dr)) ?? []) {
            if (b.seed <= a.seed) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.hypot(dx, dy);
            if (distance >= ROOM_METERS) continue;
            const ux = distance > 0.01 ? dx / distance : Math.cos(a.seed);
            const uy = distance > 0.01 ? dy / distance : Math.sin(a.seed);
            const move = ((ROOM_METERS - distance) / 2) * push;
            const aMoved = tryMove(a, a.x - ux * move, a.y - uy * move);
            tryMove(
              b,
              b.x + ux * (aMoved ? move : move * 2),
              b.y + uy * (aMoved ? move : move * 2),
            );
          }
        }
      }
    }
  }
}

// The middle of a car's side: its door.
function doorOf(door: CarDoor, side: number): [number, number] {
  const out = side * (door.half - 0.3);
  return [door.x - door.hy * out, door.y + door.hx * out];
}

function firstFreeSeat(door: CarDoor): number {
  for (let k = 0; k < door.seats.length; k++) if (!(door.used & (1 << k))) return k;
  return -1;
}

function distanceTo(w: Wall, x: number, y: number): number {
  const dx = w.bx - w.ax;
  const dy = w.by - w.ay;
  const t = Math.max(
    0,
    Math.min(1, ((x - w.ax) * dx + (y - w.ay) * dy) / (dx * dx + dy * dy || 1)),
  );
  return Math.hypot(x - (w.ax + t * dx), y - (w.ay + t * dy));
}

function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

function cell(meters: number): number {
  return Math.floor(meters / CELL_METERS);
}

function cellKey(c: number, r: number): number {
  return (c + 65536) * 131072 + (r + 65536);
}

function randomSeed(): number {
  return Math.floor(Math.random() * 1e9);
}

// A number in 0..1 from a station id, the same every time.
function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}
