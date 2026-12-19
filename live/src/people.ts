// The people: made up (the MTA publishes no live rider counts), each one a
// single dot for their whole trip. Someone comes onto a platform, waits for
// a train of their trip that is due soon, gets on, rides in one seat, gets
// off at their stop, changes trains or leaves, and shrinks away.
//
// The rules hold by construction:
// - People wait on the platform their train pulls in beside (platforms.ts)
//   and never walk through a track: the only way past one is the middle
//   door of their own train's car. To a platform across the tracks they
//   walk over a footbridge, which appears by the middle of the station
//   while anyone needs it; further off, by the stairs: they shrink away
//   and grow in on the other side.
// - A person is one record from coming in to going: riders are people in
//   a seat, not a count, so the same dot gets off that got on.
// - People keep room from each other, and grow in and shrink out, so no
//   dot pops or lands on another.

import { arrivalSeed, arrivalsBetween, seededRandom } from './crowd-clock';
import {
  BOARD_PATH,
  LANE_METERS,
  carry,
  type Pose,
  aisleBeside,
  beside,
  besideDoor,
  doorOf,
  doorWidth,
  firstFreeSeat,
  randomFreeSeat,
  stepOut,
} from './car-doors';
import type { Pencil } from './pencil';
import { addBlob } from './draw';
import type { Direction, Shape, SubwayMap } from './geometry';
import { drawBridges, type Bridge } from './footbridges';
import { KID_SIZE, drawParty, spacingOf, type Member } from './parties';
import { seedRiders } from './seeded-riders';
import { platformCrowd, ridersPerSeatedCar, trainLoad } from './crowd-size';
import { Platforms, type CarDoor } from './platforms';
import type { Ridership } from './ridership';
import { Router, type Leg, type Trip } from './trips';
import type { View } from './view';

export type { CarDoor } from './platforms';
export type { Bridge } from './footbridges';

const MAX_PEOPLE = 1200;
// People are given a train due within this long, and give up after this.
const DUE_SOON_SECONDS = 240;
const MAX_WAIT_SECONDS = 300;
// A station seen for the first time has those who came this long before.
const CROWD_PAST_SECONDS = 300;
// Walking pace in meters a second, sped up so it reads at a glance.
const PACE = 6.4;
// Waiting people shuffle about this far from their spot, this slowly.
const SHUFFLE_METERS = 1.5;
const SHUFFLE_PACE = 0.8;
// People leave by walking about this far away from the tracks, spread over
// this angle (radians), then shrink out.
const LEAVE_METERS = 30;
const LEAVE_SPREAD = 2.2;
// Room each person keeps around themself, in meters: a little more than a
// dot, so two people never draw as one.
const ROOM_METERS = 2.8;
const ROOM_PUSH_PER_SECOND = 6;
// How fast a dot grows in or shrinks out, in its size per second.
const GROW_PER_SECOND = 3;
// Footbridges: the longest one drawn, half the deck's width, and how long
// one takes to fade in or out.
const BRIDGE_MAX_METERS = 90;
const BRIDGE_FADE_SECONDS = 0.8;
const ARRIVED_METERS = 0.01;
// The farthest a waiting person walks for a door.
const DOOR_REACH_METERS = 200;
// Riders a train coming into view already has, at most, per car.

/** A train on its way to a station, as the trains see it. */
export interface Coming {
  tripId: string;
  route: string;
  direction: Direction;
  shape: Shape;
  /** Where on the shape the station is, and seconds until it is there. */
  d: number;
  eta: number;
}

/** What the people need to know of the trains. */
export interface Trains {
  coming(station: string): Coming[];
  /** Station id to the cars of trains standing there with doors open. */
  doors: Map<string, CarDoor[]>;
  seatAt(tripId: string, car: number, seat: number): [number, number] | null;
  /** Where a train's car is now, standing or moving. */
  carAt(tripId: string, car: number): Pose | null;
}

/** Who rides a train coming into view: where they got on, stops ahead. */
export interface RiderStart {
  route: string;
  direction: Direction;
  boarded: string;
  ahead: string[];
  /** In plain view: it shows up empty, and fills only through its doors. */
  watched: boolean;
}

/** One person's trip, whatever part they are on. */
export interface Life {
  id: number;
  seed: number;
  /** The leg they are on; their whole trip once it is known. */
  ride: Leg;
  trip: Trip | null;
  leg: number;
  /** Their place in the group they travel with, if any. */
  member: Member | null;
}

/** A person in a seat. */
export interface Rider {
  life: Life;
  car: number;
  seat: number;
  /** A stop they could not get off at, and stay on past. */
  stayed: string | null;
}

/** What the trains need of the riders. */
export interface Riders {
  seats(tripId: string, cars: number, start: () => RiderStart): number[];
  kids(tripId: string, cars: number): number[];
  dueOff(tripId: string, station: string, ahead: string[]): Rider[];
  stepOff(door: CarDoor, rider: Rider, station: string): boolean;
  rideOn(rider: Rider): void;
  dropOff(tripId: string, station: string, ahead: string[]): void;
  forget(alive: Set<string>): void;
  boarding(tripId: string): boolean;
  /** Anyone in a car of the train, going in or out its door. */
  inDoors(tripId: string): boolean;
  carBusy(tripId: string, car: number): boolean;
  /** Where the next person through a car's door goes side by side. */
  laneOf(tripId: string, car: number): number;
  readonly full: boolean;
}

export interface StationSpot {
  id: string;
  x: number;
  y: number;
}

export interface Walk {
  x: number;
  y: number;
  /** Where they are going next, then after that. */
  path: [number, number][];
  /** Drawn size, 0 to 1: they grow in and shrink out. */
  size: number;
}

type Walker = { life: Life; walk: Walk } & (
  | {
      state: 'arriving' | 'waiting';
      station: string;
      tripId: string | null;
      /** Their train is in but they found no free seat they can reach. */
      stuck?: boolean;
      home: [number, number];
      rest: number;
      waited: number;
    }
  // To a car's middle door, then through it to a seat.
  | {
      state: 'boarding';
      station: string;
      tripId: string;
      car: number;
      seat: number;
      /** Where their car was last frame, once they are through its door. */
      pose?: Pose;
    }
  // From a seat out through the middle door to the platform.
  | { state: 'exiting'; station: string; tripId: string; car: number; pose?: Pose }
  // Over a footbridge to a platform across the tracks: to its near end,
  // over, then to their spot.
  | {
      state: 'crossing';
      station: string;
      to: [number, number];
      tripId: string | null;
      bridge: Bridge;
      /** At the bridge or on it: counted among its users. */
      onBridge: boolean;
    }
  // Down the stairs here and up them on another platform.
  | { state: 'stairs'; station: string; to: [number, number]; tripId: string | null; up: boolean }
  | { state: 'leaving'; gone: boolean }
);

/** Where a person is now, for following them. */
export type Whereabouts =
  | { kind: 'walking'; x: number; y: number; state: Walker['state']; station: string | null }
  | { kind: 'riding'; tripId: string; car: number; seat: number };

export class Crowd implements Riders {
  readonly platforms: Platforms;
  readonly router: Router;
  private walkers: Walker[] = [];
  // Footbridges up now, by their two ends.
  private readonly bridges = new Map<string, Bridge>();
  private readonly aboard = new Map<string, Rider[]>();
  private readonly seen = new Set<string>();
  // The clock at the last step, in seconds since the epoch.
  private clock: number | null = null;
  private nextId = 1;
  /** Real average ridership by station and hour, once it has loaded. */
  ridership: Ridership | null = null;

  constructor(
    private readonly map: SubwayMap,
    shapes: Iterable<Shape>,
    lineMeters: number,
    carMeters: number,
  ) {
    this.platforms = new Platforms(shapes, lineMeters, carMeters);
    this.router = new Router(map);
  }

  get full(): boolean {
    return this.walkers.length >= MAX_PEOPLE;
  }

  /** Where everyone walking is, and what they are doing. */
  get positions(): { id: number; x: number; y: number; state: Walker['state'] }[] {
    return this.walkers.map(({ life, walk, state }) => ({
      id: life.id,
      x: walk.x,
      y: walk.y,
      state,
    }));
  }

  // ---- Riders: what the trains ask ----------------------------------------

  /**
   * Which seats of each car have someone in them, as drawn; a train new to
   * the map gets riders. A seat someone is walking to is empty until they
   * sit down (board() keeps it for them).
   */
  seats(tripId: string, cars: number, start: () => RiderStart): number[] {
    let riders = this.aboard.get(tripId);
    if (!riders) {
      const from = start();
      // Some trains packed, some nearly empty: by their stops and their own
      // spread, the same as the train card says.
      const load =
        this.ridership && this.clock !== null
          ? trainLoad(this.ridership, tripId, from.ahead, new Date(this.clock * 1000))
          : 1;
      riders = seedRiders(
        tripId,
        cars,
        from,
        ridersPerSeatedCar(this.ridership, this.clock, load),
        (ride, seed, member) => this.newLife(ride, null, seed, member),
      );
      this.aboard.set(tripId, riders);
    }
    const seats = Array.from({ length: cars }, () => 0);
    for (const r of riders) seats[r.car] = (seats[r.car] ?? 0) | (1 << r.seat);
    return seats;
  }

  /** Which seats of each car have a kid in them, drawn smaller. */
  kids(tripId: string, cars: number): number[] {
    const kids = Array.from({ length: cars }, () => 0);
    for (const r of this.aboard.get(tripId) ?? []) {
      if (r.life.member?.kid) kids[r.car] = (kids[r.car] ?? 0) | (1 << r.seat);
    }
    return kids;
  }

  /**
   * Riders of a train standing at `station` who get off there: it is their
   * stop, or their stop is behind them (they stayed on past it).
   */
  dueOff(tripId: string, station: string, ahead: string[]): Rider[] {
    return (this.aboard.get(tripId) ?? []).filter(
      (r) =>
        r.stayed !== station &&
        (r.life.ride.alight === station || !ahead.includes(r.life.ride.alight)),
    );
  }

  /**
   * A rider steps out through their car's middle door onto the platform on
   * the right of the train's travel. False if that ground is not clear.
   */
  stepOff(door: CarDoor, rider: Rider, station: string): boolean {
    const edge = this.platforms.edgeOf(door);
    if (this.platforms.blocked(edge[0], edge[1])) return false;
    const seat = door.seats[rider.seat] ?? [door.x, door.y];
    const lane = this.laneOf(door.tripId, door.car);
    this.unseat(door.tripId, rider);
    this.walkers.push({
      life: rider.life,
      // Down the aisle to the middle of the car, out its door, and a step
      // clear of the door, so nobody waiting there is walked into.
      walk: {
        x: seat[0],
        y: seat[1],
        path: [
          aisleBeside(door, seat),
          beside(door, [door.x, door.y], lane),
          beside(door, doorOf(door), lane),
          beside(door, edge, lane),
          beside(door, stepOut(door, edge), lane),
        ],
        size: 1,
      },
      state: 'exiting',
      station,
      tripId: door.tripId,
      car: door.car,
    });
    return true;
  }

  rideOn(rider: Rider): void {
    rider.stayed = rider.life.ride.alight;
  }

  /** Riders due off where nobody is shown get off unseen, and are done. */
  dropOff(tripId: string, station: string, ahead: string[]): void {
    for (const r of this.dueOff(tripId, station, ahead)) this.unseat(tripId, r);
  }

  /** Trains gone from the map take their riders with them. */
  forget(alive: Set<string>): void {
    for (const id of this.aboard.keys()) if (!alive.has(id)) this.aboard.delete(id);
  }

  /**
   * Whether a car's door is full for someone going `way`: people go
   * through it a few side by side (how many varies by door), and those
   * getting on wait for anyone still getting off.
   */
  carBusy(tripId: string, car: number, way: 'in' | 'out' = 'out', self?: Walker): boolean {
    const [inside, out] = this.throughDoor(tripId, car, self);
    if (way === 'in' ? out > 0 : inside > 0) return true;
    return (way === 'in' ? inside : out) >= doorWidth(tripId, car);
  }

  laneOf(tripId: string, car: number): number {
    const [inside, out] = this.throughDoor(tripId, car);
    const width = doorWidth(tripId, car);
    if (width === 1) return 0;
    const k = (inside + out) % width;
    return (k - (width - 1) / 2) * LANE_METERS;
  }

  // How many are going in through a car's door, and how many out, now.
  private throughDoor(tripId: string, car: number, self?: Walker): [number, number] {
    let inside = 0;
    let out = 0;
    for (const o of this.walkers) {
      if (o === self || !('car' in o) || o.tripId !== tripId || o.car !== car) continue;
      if (o.state === 'boarding' && o.walk.path.length < BOARD_PATH - 1) inside++;
      if (o.state === 'exiting' && o.walk.path.length > 1) out++;
    }
    return [inside, out];
  }

  /** Whether anyone is in a car of the train, going in or out its door. */
  inDoors(tripId: string): boolean {
    return this.walkers.some((w) => 'car' in w && w.tripId === tripId && insideCar(w));
  }

  boarding(tripId: string): boolean {
    return this.walkers.some(
      (w) =>
        (w.state === 'boarding' || w.state === 'waiting' || w.state === 'arriving') &&
        w.tripId === tripId &&
        (w.state === 'boarding' || !w.stuck),
    );
  }

  // ---- People: one at a time ----------------------------------------------

  /** Where someone is now, or null once they are gone. */
  where(id: number): Whereabouts | null {
    const w = this.walkers.find((p) => p.life.id === id);
    if (w) {
      const station = 'station' in w ? w.station : null;
      return { kind: 'walking', x: w.walk.x, y: w.walk.y, state: w.state, station };
    }
    for (const [tripId, riders] of this.aboard) {
      const r = riders.find((p) => p.life.id === id);
      if (r) return { kind: 'riding', tripId, car: r.car, seat: r.seat };
    }
    return null;
  }

  /** Someone's trip, worked out now if it was not yet. */
  lifeOf(id: number): Life | null {
    const life =
      this.walkers.find((p) => p.life.id === id)?.life ??
      [...this.aboard.values()].flat().find((r) => r.life.id === id)?.life;
    if (!life) return null;
    this.knowTrip(life);
    return life;
  }

  /** The train someone walking is waiting for, if any. */
  waitingFor(id: number): string | null {
    const w = this.walkers.find((p) => p.life.id === id);
    return w && 'tripId' in w ? w.tripId : null;
  }

  /** The person walking nearest a point, within `reach` meters. */
  nearest(x: number, y: number, reach: number): number | null {
    let best: number | null = null;
    let bestD = reach;
    for (const { life, walk } of this.walkers) {
      const d = Math.hypot(walk.x - x, walk.y - y);
      if (d < bestD) {
        bestD = d;
        best = life.id;
      }
    }
    return best;
  }

  /** The riders of a train: who sits where. */
  ridersOf(tripId: string): readonly Rider[] {
    return this.aboard.get(tripId) ?? [];
  }

  clear(): void {
    this.walkers = [];
  }

  /**
   * Moves everyone `dt` seconds on. `stations` are on screen; `trains` say
   * which trains are coming where, and which stand with doors open.
   */
  step(dt: number, stations: StationSpot[], trains: Trains, now: number): void {
    // Bridges fade in while anyone needs one, and away after the last.
    for (const [key, b] of this.bridges) {
      b.shown = Math.max(0, Math.min(1, b.shown + (b.users > 0 ? dt : -dt) / BRIDGE_FADE_SECONDS));
      // Kept while anyone is on the way to it, so they all share it.
      const awaited = this.walkers.some((w) => w.state === 'crossing' && w.bridge === b);
      if (b.users <= 0 && b.shown <= 0 && !awaited) this.bridges.delete(key);
    }
    this.spawn(now, stations, trains);
    this.walkers = this.walkers.filter((w) => this.move(w, dt, trains));
    this.makeRoom(dt);
  }

  draw(
    ctx: CanvasRenderingContext2D,
    view: View,
    pencil: Pencil,
    radius: number,
    color: string,
  ): void {
    drawBridges(ctx, view, this.bridges.values(), color);
    // Each walker shaded on their own, the shading pinned to them so it
    // walks with them. Shaded over the map as riders are shaded over their
    // car: clearing under the dot or rubbing its edge left a pale ring of
    // bare paper around it on a line, gone once they sat down.
    for (const { walk, life } of this.walkers) {
      const x = view.x(walk.x);
      const y = view.y(walk.y);
      if (x < -10 || y < -10 || x > view.width + 10 || y > view.height + 10) continue;
      if (walk.size <= 0) continue;
      // Eased, so a dot swells in and settles rather than growing evenly.
      const r = radius * easeOut(walk.size) * (life.member?.kid ? KID_SIZE : 1);
      ctx.beginPath();
      addBlob(ctx, x, y, r, r * 0.95, life.seed);
      pencil.shade(ctx, color, [x, y, 0, life.seed], false);
    }
  }

  // ---- Inside ------------------------------------------------------------

  private newLife(ride: Leg, trip: Trip | null, seed: number, member: Member | null): Life {
    return { id: this.nextId++, seed, ride, trip, leg: 0, member };
  }

  // Someone already riding has the rest of their trip planned from where
  // they get off.
  private knowTrip(life: Life): void {
    if (life.trip) return;
    // A group shares a seed, so they all plan the same trip on.
    const seed = life.member?.party.seed ?? life.seed;
    life.trip = this.router.planFrom(life.ride.board, life.ride, seededRandom(seed));
    life.leg = 0;
    life.ride = life.trip.legs[0] ?? life.ride;
  }

  private unseat(tripId: string, rider: Rider): void {
    const riders = this.aboard.get(tripId);
    if (!riders) return;
    const i = riders.indexOf(rider);
    if (i >= 0) riders.splice(i, 1);
  }

  // People come onto platforms at the moments the clock gives each station,
  // the same for everyone; a station seen for the first time already has
  // those who came in the last few minutes.
  private spawn(now: number, stations: StationSpot[], trains: Trains): void {
    const since = this.clock ?? now;
    this.clock = now;
    const waiting = new Map<string, number>();
    for (const w of this.walkers) {
      if (w.state === 'arriving' || w.state === 'waiting') {
        waiting.set(w.station, (waiting.get(w.station) ?? 0) + 1);
      }
    }
    for (const s of stations) {
      const coming = trains.coming(s.id).filter((c) => c.eta < DUE_SOON_SECONDS);
      if (!coming.length) continue;
      const { target, rate } = platformCrowd(this.ridership, s.id, now);
      let have = waiting.get(s.id) ?? 0;
      if (have >= target) continue;
      const fresh = !this.seen.has(s.id);
      this.seen.add(s.id);
      // Newest first, for a fresh crowd, so it is those who came last.
      const slots = fresh
        ? arrivalsBetween(s.id, now - CROWD_PAST_SECONDS, now, rate).reverse()
        : arrivalsBetween(s.id, since, now, rate);
      for (const slot of slots) {
        if (have >= target || this.full) break;
        have += this.arrive(s.id, coming, fresh, slot);
      }
    }
  }

  // Someone comes onto a platform at `station` for a trip whose first train
  // is one of those coming soon, and waits where it pulls in, with anyone
  // they travel with beside them. All about them follows from the station
  // and the moment they came. Returns how many came.
  private arrive(station: string, coming: Coming[], fresh: boolean, slot: number): number {
    const random = seededRandom(arrivalSeed(station, slot));
    const seed = Math.floor(random() * 1e9);
    const trip = this.router.plan(station, random, (leg) => coming.some((c) => fits(c, leg)));
    const first = trip?.legs[0];
    if (!trip || !first) return 0;
    const choices = coming.filter((c) => fits(c, first));
    const train = choices[Math.floor(random() * Math.min(2, choices.length))];
    if (!train) return 0;
    const spot = this.platforms.spotFor(train.shape, train.d, random);
    if (!spot) return 0;
    // Later arrivals walk in along the platform.
    const from = fresh ? spot : this.platforms.alongFrom(spot, 30 + random() * 40, random);
    if (!from) return 0;
    const rest = random() * 3;
    let came = 0;
    for (const member of drawParty(random) ?? [null]) {
      // The rest of a group a step apart along the platform, in a line.
      const k = member?.index ?? 0;
      const home = k ? this.platforms.alongFrom(spot, spacingOf(k), random) : spot;
      const start = k && !fresh ? this.platforms.alongFrom(from, spacingOf(k), random) : home;
      if (!home || !start) continue;
      this.walkers.push({
        life: this.newLife(first, trip, k ? Math.floor(random() * 1e9) : seed, member),
        walk: { x: start[0], y: start[1], path: [home], size: 0 },
        state: fresh ? 'waiting' : 'arriving',
        station,
        tripId: train.tripId,
        home,
        rest,
        waited: 0,
      });
      came++;
    }
    return came;
  }

  // Moves one person; false once they are gone (into a seat, or away).
  private move(w: Walker, dt: number, trains: Trains): boolean {
    const { walk } = w;
    // Inside a car they move with it, so it can never leave them behind.
    if ((w.state === 'boarding' || w.state === 'exiting') && insideCar(w)) {
      const pose = trains.carAt(w.tripId, w.car);
      if (pose) {
        if (w.pose) {
          const from = w.pose;
          [walk.x, walk.y] = carry([walk.x, walk.y], from, pose);
          walk.path = walk.path.map((p) => carry(p, from, pose));
        }
        w.pose = { x: pose.x, y: pose.y, hx: pose.hx, hy: pose.hy };
      }
    }
    if ((w.state === 'leaving' && w.gone) || (w.state === 'stairs' && !w.up)) {
      walk.size -= dt * GROW_PER_SECOND;
      if (walk.size > 0) return true;
      if (w.state === 'leaving') return false;
      // At the foot of the stairs: up onto the other platform.
      walk.x = w.to[0];
      walk.y = w.to[1];
      walk.path = [];
      w.up = true;
      return true;
    }
    walk.size = Math.min(1, walk.size + dt * GROW_PER_SECOND);
    if (w.state === 'stairs') {
      if (walk.size >= 1) this.becomeWaiting(w, w.station, w.tripId, w.to);
      return true;
    }
    // At the near end of the bridge, they wait for it to be there.
    // It appears when they get there, not before.
    if (w.state === 'crossing' && walk.path.length === 2) {
      if (!w.onBridge) {
        w.onBridge = true;
        w.bridge.users++;
      }
      if (w.bridge.shown < 1) return true;
    }
    if (w.state === 'waiting') {
      if (this.wait(w, dt, trains)) return true;
    }
    if (w.state === 'boarding' && walk.path.length >= BOARD_PATH - 1) {
      // Still on the platform: if their train has gone, wait for the next.
      // Beside the door, they wait while someone else is inside the car.
      const door = trains.doors
        .get(w.station)
        ?.find((d) => d.tripId === w.tripId && d.car === w.car);
      if (!door) {
        this.becomeWaiting(w, w.station, null, [walk.x, walk.y]);
        walk.path = [];
        return true;
      }
      if (walk.path.length === BOARD_PATH - 1) {
        if (this.carBusy(w.tripId, w.car, 'in', w)) return true;
        // Through the door side by side with whoever goes in with them.
        const lane = this.laneOf(w.tripId, w.car);
        walk.path = walk.path.map((p, k) => (k < 3 ? beside(door, p, lane) : p));
      }
    }
    let budget = (w.state === 'waiting' ? SHUFFLE_PACE : PACE) * dt;
    for (;;) {
      const target = walk.path[0];
      if (!target) return this.reached(w, trains);
      const dx = target[0] - walk.x;
      const dy = target[1] - walk.y;
      const left = Math.hypot(dx, dy);
      const stride = Math.min(left, budget);
      const nx = left > 0 ? walk.x + (dx / left) * stride : walk.x;
      const ny = left > 0 ? walk.y + (dy / left) * stride : walk.y;
      // Through a door is the only way past a wall: everyone else checks.
      const throughDoor =
        w.state === 'exiting' ||
        (w.state === 'boarding' && walk.path.length < BOARD_PATH - 1) ||
        // Over the tracks only on the bridge itself.
        (w.state === 'crossing' && walk.path.length === 2);
      if (!throughDoor && this.platforms.blocked(nx, ny)) {
        const slid = w.state === 'leaving' ? this.platforms.slideOff(nx, ny) : null;
        if (slid) {
          walk.x = slid[0];
          walk.y = slid[1];
          return true;
        }
        if (w.state === 'leaving') w.gone = true;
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

  // A waiting person: onto their train when its doors open; told of the
  // next one if theirs went; off home if none comes. True if they are now
  // doing something else this frame.
  private wait(w: Walker & { state: 'arriving' | 'waiting' }, dt: number, trains: Trains): boolean {
    const coming = trains.coming(w.station);
    // Any train at the platform that serves their next leg will do, not
    // only the one they were waiting for.
    const here = new Set(
      coming.filter((c) => c.eta === 0 && fits(c, w.life.ride)).map((c) => c.tripId),
    );
    if (w.tripId !== null) here.add(w.tripId);
    const doors = (trains.doors.get(w.station) ?? []).filter((d) => here.has(d.tripId));
    if (doors.length) {
      if (this.board(w, doors)) return true;
      w.stuck = true;
    } else {
      w.stuck = false;
    }
    if (w.tripId !== null && !coming.some((c) => c.tripId === w.tripId)) w.tripId = null;
    if (w.tripId === null) {
      const next = coming.find((c) => c.eta < DUE_SOON_SECONDS && fits(c, w.life.ride));
      if (next) w.tripId = next.tripId;
    }
    w.waited += dt;
    if (w.waited >= MAX_WAIT_SECONDS && w.tripId === null) {
      this.leave(w);
      return true;
    }
    // Shuffling about their spot now and then.
    w.rest -= dt;
    if (w.rest <= 0 && !w.walk.path.length) {
      w.rest = 2 + Math.random() * 5;
      const angle = Math.random() * Math.PI * 2;
      const r = Math.random() * SHUFFLE_METERS;
      const tx = w.home[0] + Math.cos(angle) * r;
      const ty = w.home[1] + Math.sin(angle) * r;
      if (this.platforms.clearPath(w.walk.x, w.walk.y, tx, ty)) w.walk.path = [[tx, ty]];
    }
    return false;
  }

  // At the end of their path: what each person does next. False once they
  // are in a seat (a rider now) or gone.
  private reached(w: Walker, trains: Trains): boolean {
    switch (w.state) {
      case 'arriving':
        Object.assign(w, { state: 'waiting' });
        return true;
      case 'boarding': {
        let riders = this.aboard.get(w.tripId);
        if (!riders) this.aboard.set(w.tripId, (riders = []));
        riders.push({ life: w.life, car: w.car, seat: w.seat, stayed: null });
        return false;
      }
      case 'exiting':
        this.next(w, trains);
        return true;
      case 'leaving':
        w.gone = true;
        return true;
      case 'waiting':
      case 'stairs':
        return true;
      case 'crossing':
        if (w.onBridge) w.bridge.users--;
        this.becomeWaiting(w, w.station, w.tripId, w.to);
        return true;
    }
  }

  // Off a train: on to the next train of their trip, or out.
  private next(w: Walker & { state: 'exiting' }, trains: Trains): void {
    const { life } = w;
    this.knowTrip(life);
    const trip = life.trip;
    const leg = trip?.legs[life.leg + 1];
    if (!trip || !leg) {
      this.leave(w);
      return;
    }
    const came = trip.legs[life.leg];
    life.leg += 1;
    life.ride = leg;
    // Their next train, if one is due, else any of its route that stops here.
    const train = trains.coming(leg.board).find((c) => c.eta < DUE_SOON_SECONDS && fits(c, leg));
    const shape =
      train?.shape ??
      (this.map.byStation.get(leg.board) ?? []).find(
        (s) => s.route === leg.route && s.direction === leg.direction,
      );
    const d = train?.d ?? shape?.stops.find(([id]) => id === leg.board)?.[1];
    const spot = this.meetingSpot(
      life,
      shape && d !== undefined ? this.platforms.spotFor(shape, d, Math.random) : null,
    );
    if (!spot) {
      this.leave(w);
      return;
    }
    const tripId = train?.tripId ?? null;
    if (leg.board === w.station && this.platforms.clearPath(w.walk.x, w.walk.y, spot[0], spot[1])) {
      this.becomeWaiting(w, leg.board, tripId, spot);
      Object.assign(w, { state: 'arriving' });
      w.walk.path = [spot];
    } else {
      const bridge =
        came && shape && d !== undefined ? this.bridgeFor(w, came, shape, d, spot) : null;
      if (bridge) {
        Object.assign(w, {
          state: 'crossing',
          station: leg.board,
          to: spot,
          tripId,
          bridge,
          onBridge: false,
        });
        w.walk.path = [[bridge.ax, bridge.ay], [bridge.bx, bridge.by], spot];
      } else {
        Object.assign(w, { state: 'stairs', station: leg.board, to: spot, tripId, up: false });
        w.walk.path = [];
      }
    }
  }

  // The footbridge from the platform they got off on to the one of their
  // next train, by the middle of the station: the same bridge for everyone
  // making that change. Null if it would be long, or either end cannot be
  // walked to.
  private bridgeFor(
    w: Walker,
    came: Leg,
    shape: Shape,
    d: number,
    spot: [number, number],
  ): Bridge | null {
    const from = (this.map.byStation.get(came.alight) ?? []).find(
      (s) => s.route === came.route && s.direction === came.direction,
    );
    const fromD = from?.stops.find(([id]) => id === came.alight)?.[1];
    if (!from || fromD === undefined) return null;
    // From near the middle of their platform, straight across.
    const a = nearMiddle(this.platforms, from, fromD);
    const b = a && this.platforms.landing(shape, d, a);
    if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) > BRIDGE_MAX_METERS) return null;
    if (!this.platforms.clearPath(w.walk.x, w.walk.y, a[0], a[1])) return null;
    if (!this.platforms.clearPath(b[0], b[1], spot[0], spot[1])) return null;
    const key = [a, b]
      .map(([x, y]) => `${String(Math.round(x))},${String(Math.round(y))}`)
      .join('|');
    let bridge = this.bridges.get(key);
    if (!bridge) {
      bridge = { ax: a[0], ay: a[1], bx: b[0], by: b[1], users: 0, shown: 0 };
      this.bridges.set(key, bridge);
    }
    return bridge;
  }

  // Where someone waits for their next train: the spot they found, or if
  // they travel with others, beside whoever of them got there first.
  private meetingSpot(life: Life, found: [number, number] | null): [number, number] | null {
    const party = life.member?.party;
    if (!party || !found) return found;
    if (party.meet?.leg !== life.leg) {
      party.meet = { leg: life.leg, at: found, count: 1 };
      return found;
    }
    const k = party.meet.count++;
    return this.platforms.alongFrom(party.meet.at, spacingOf(k), Math.random) ?? party.meet.at;
  }

  private becomeWaiting(
    w: Walker,
    station: string,
    tripId: string | null,
    home: [number, number],
  ): void {
    Object.assign(w, { state: 'waiting', station, tripId, home, rest: 1, waited: 0 });
  }

  // A waiting person heads for the middle door of the nearest car of their
  // train with a free seat, walking to it on their own platform.
  private board(w: Walker & { state: 'arriving' | 'waiting' }, doors: CarDoor[]): boolean {
    const { walk } = w;
    let best: { door: CarDoor; edge: [number, number]; d: number } | null = null;
    // Seats taken, and promised to anyone still on their way in.
    for (const door of doors) {
      for (const r of this.aboard.get(door.tripId) ?? []) {
        if (r.car === door.car) door.used |= 1 << r.seat;
      }
      for (const o of this.walkers) {
        if (o.state === 'boarding' && o.tripId === door.tripId && o.car === door.car) {
          door.used |= 1 << o.seat;
        }
      }
    }
    // A group gets on the car the first of them took, if there is room.
    const together = w.life.member?.party.car;
    for (const door of doors) {
      if (firstFreeSeat(door) < 0) continue;
      const edge = this.platforms.edgeOf(door);
      const joins = together?.tripId === door.tripId && together.car === door.car;
      const d = joins ? 0 : Math.hypot(edge[0] - walk.x, edge[1] - walk.y);
      if (d > DOOR_REACH_METERS || (best && d >= best.d)) continue;
      if (!this.platforms.clearPath(walk.x, walk.y, edge[0], edge[1])) continue;
      best = { door, edge, d };
    }
    if (!best) return false;
    const { door, edge } = best;
    const seat = randomFreeSeat(door, w.life.seed);
    door.used |= 1 << seat;
    const party = w.life.member?.party;
    if (party) party.car = { tripId: door.tripId, car: door.car };
    // Beside the door, to the door, into the middle of the car, down the
    // aisle and into the seat: the aisle and door are clear of every seat.
    const to = door.seats[seat] ?? [door.x, door.y];
    walk.path = [
      besideDoor(door, edge, walk),
      edge,
      doorOf(door),
      [door.x, door.y],
      aisleBeside(door, to),
      to,
    ];
    Object.assign(w, { state: 'boarding', tripId: door.tripId, car: door.car, seat });
    return true;
  }

  // Away from the tracks, each their own way, a short walk, then shrinking
  // out: people leaving a station scatter rather than file off in a line.
  private leave(w: Walker): void {
    Object.assign(w, { state: 'leaving', gone: false });
    const { walk } = w;
    const away = this.platforms.awayFrom(walk.x, walk.y);
    const angle = (away ?? Math.random() * Math.PI * 2) + (Math.random() - 0.5) * LEAVE_SPREAD;
    const distance = LEAVE_METERS * (0.5 + Math.random());
    walk.path = [[walk.x + Math.cos(angle) * distance, walk.y + Math.sin(angle) * distance]];
  }

  // People on a platform ease apart from anyone too close, never into a
  // wall; those going through a door are left to it.
  private makeRoom(dt: number): void {
    const push = Math.min(1, dt * ROOM_PUSH_PER_SECOND);
    const onPlatform = this.walkers.filter(
      (w) =>
        w.state === 'arriving' ||
        w.state === 'waiting' ||
        (w.state === 'leaving' && !w.gone) ||
        (w.state === 'stairs' && w.up) ||
        (w.state === 'boarding' && w.walk.path.length >= BOARD_PATH - 1),
    );
    const cells = new Map<number, Walker[]>();
    const key = (c: number, r: number): number => (c + 65536) * 131072 + (r + 65536);
    for (const w of onPlatform) {
      const k = key(Math.floor(w.walk.x / ROOM_METERS), Math.floor(w.walk.y / ROOM_METERS));
      const list = cells.get(k);
      if (list) list.push(w);
      else cells.set(k, [w]);
    }
    const tryMove = (w: Walk, x: number, y: number): boolean => {
      if (this.platforms.blocked(x, y)) return false;
      w.x = x;
      w.y = y;
      return true;
    };
    for (const pa of onPlatform) {
      const a = pa.walk;
      const c = Math.floor(a.x / ROOM_METERS);
      const r = Math.floor(a.y / ROOM_METERS);
      for (let dc = -1; dc <= 1; dc++) {
        for (let dr = -1; dr <= 1; dr++) {
          for (const pb of cells.get(key(c + dc, r + dr)) ?? []) {
            if (pb.life.id <= pa.life.id) continue;
            const b = pb.walk;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.hypot(dx, dy);
            if (distance >= ROOM_METERS) continue;
            const ux = distance > 0.01 ? dx / distance : Math.cos(pa.life.seed);
            const uy = distance > 0.01 ? dy / distance : Math.sin(pa.life.seed);
            const move = ((ROOM_METERS - distance) / 2) * push;
            const aMoved = tryMove(a, a.x - ux * move, a.y - uy * move);
            const bMove = aMoved ? move : move * 2;
            tryMove(b, b.x + ux * bMove, b.y + uy * bMove);
          }
        }
      }
    }
  }
}

// Whether someone boarding or getting off is inside their car: through
// the door, between it and their seat.
function insideCar(w: Walker): boolean {
  if (w.state === 'boarding') return w.walk.path.length < BOARD_PATH - 1;
  return w.state === 'exiting' && w.walk.path.length > 2;
}

// A train fits a leg if it runs that route, that way.
function fits(c: Coming, leg: Leg): boolean {
  return c.route === leg.route && c.direction === leg.direction;
}

// The open platform nearest the middle of a station, where a footbridge
// lands: the same spot every time, a little along if the middle is taken
// by another track.
function nearMiddle(platforms: Platforms, shape: Shape, d: number): [number, number] | null {
  for (const r of [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4]) {
    const spot = platforms.spotFor(shape, d, () => r);
    if (spot) return spot;
  }
  return null;
}

function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t);
}
