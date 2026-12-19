// The trains: where each one is drawn this frame, the riders in its cars,
// and which ones stand at a station with their doors open. How each one
// moves on its track is in train-motion.ts.

import { RISE_PIXELS, drawWings } from './wings';
import { addBlob, addCar, bendAt, lineOf, riderSpots, seedOf } from './draw';
import { trackKey, type Car } from './ropes';
import { pointAt, placeTrain, type Shape, type SubwayMap } from './geometry';
import { SEATS_PER_CAR } from './car-doors';
import { FADED_ALPHA } from './line-picks';
import { KID_SIZE } from './parties';
import type { CarDoor, Coming, Riders, RiderStart } from './people';
import { softenEdges, type Pencil, type PencilPin } from './pencil';
import { drawBadges, type Badge } from './route-badge';
import {
  APPEAR_SECONDS,
  BRAKE,
  CAR_GAP_METERS,
  CAR_WIDTH_LINES,
  EST_EASE,
  SNAP_METERS,
  carChain,
  drive,
  followLimits,
  frontAt,
  sideOf,
  swingOf,
  type PlacedTrain,
} from './train-motion';
import { Spacing, type BodyMemo, type Mover } from './train-spacing';
import type { LiveTrain } from './trains-api';
import type { View } from './view';

// Real train sizes: [cars, meters per car]. Numbered lines run 51 foot cars,
// lettered lines 60 or 75 foot ones; shuttles are short.
const NUMBERED_TRAIN: [number, number] = [10, 15.5];
const LETTERED_TRAIN: [number, number] = [10, 18.4];
const TRAIN_SIZES: Record<string, [number, number]> = {
  7: [11, 15.5],
  '7X': [11, 15.5],
  GS: [4, 15.5],
  FS: [2, 18.4],
  H: [4, 18.4],
  G: [5, 18.4],
  L: [8, 18.4],
  J: [8, 18.4],
  Z: [8, 18.4],
  M: [8, 18.4],
  SI: [4, 23],
};
// At a stop, riders step off one at a time this often (seconds), then the
// doors stay open for boarding at least this long, and the train leaves
// once nobody is still getting on, or after the longest hold.
const ALIGHT_EVERY_SECONDS = 0.35;
const BOARD_SECONDS = 2.5;
const MAX_HOLD_SECONDS = 25;
// A train at its first stop shows only once it leaves within this long.
const START_SOON_SECONDS = 90;
// A stop holds a train only while its estimate is this close to the
// platform.
const HOLD_REACH_METERS = 400;
// A train starts coming in to its next stop this far out: it brakes to a
// stop at the platform from there.
const APPROACH_METERS = 300;
// Riders are put on trains coming into view, and people waiting are told
// of trains, this many stops ahead.
const STOPS_AHEAD = 8;
// A train's pace between stops, for when the MTA gives no time.
const TYPICAL_METERS_PER_SECOND = 12;

/** What a train standing at a station is doing. */
interface Dwell {
  station: string;
  shapeId: string;
  /** Where it stands, meters along its shape. */
  d: number;
  // Coming in to the platform, letting riders off, letting people on.
  phase: 'arriving' | 'alighting' | 'boarding' | 'done';
  /** Seconds in this phase, and since it arrived. */
  phaseTime: number;
  held: number;
}
// Riders a car can show; riderSpots has this many seats.

function trainSize(route: string): [number, number] {
  return TRAIN_SIZES[route] ?? (/^\d/.test(route) ? NUMBERED_TRAIN : LETTERED_TRAIN);
}

// A rider in a car: where, their seed, and the car's pencil pin.
// A rider in a car: where, their shading seed, their car's pin, and their
// size (a kid is smaller).
type Rider = [number, number, number, PencilPin, number];

/** Colors for one line: its marker stroke and its cars. */
export interface TrainLook {
  marker: string;
  car: string;
}

/** How the lines are drawn right now, which the trains must match. */
export interface Stroke {
  /** The view the cached lines were drawn for. */
  layerView: View;
  /** Their line width there, in pixels. */
  layerWidth: number;
  /** The line width in meters, for walkers and doors. */
  lineMeters: number;
  /**
   * Whether the lines are the ropes, drawn this frame at `lineMeters`: cars
   * then sit on those, not on the cached drawing.
   */
  roped: boolean;
}

// Whether a train's run ends at `station`: its shape's last stop. (The
// stops the server lists for a trip are cut short, so their last is not.)
function isLastStop(p: PlacedTrain, station: string): boolean {
  return p.placed.shape.stops.at(-1)?.[0] === station;
}

// A train that stays where it was this frame.
function rest(last: { est: number; estSpeed: number; owed: number }): {
  est: number;
  estSpeed: number;
  fresh: false;
  dt: number;
  resting: true;
} {
  return { est: last.est, estSpeed: last.estSpeed, fresh: false, dt: last.owed, resting: true };
}

// How long a finished train takes to fly off, or fade with reduced motion.
const LEAVE_SECONDS = 1.6;

// Trains far out of sight move once in this many frames.

const FAR_EVERY = 4;

export class Fleet {
  placed: PlacedTrain[] = [];
  /** Station id to the cars of trains standing there with doors open. */
  doors = new Map<string, CarDoor[]>();
  private readonly dwells = new Map<string, Dwell>();
  /** Where each car was drawn last frame, in screen pixels, for labels. */
  hits: { train: LiveTrain; shape: Shape; x: number; y: number; r: number }[] = [];
  private lineMeters = 9;
  private readonly shown = new Map<
    string,
    {
      shapeId: string;
      d: number;
      speed: number;
      swing: number;
      appear: number;
      est: number;
      estSpeed: number;
      /** Seconds it has not moved for, far from the view, to make up. */
      owed: number;
    }
  >();
  /**
   * Where trains move every frame. Trains well outside it, out of sight,
   * move every few frames by the time they missed, so a zoomed-in view
   * runs only the trains it can see at full rate.
   */
  watched: (x: number, y: number) => boolean = () => true;
  // Frames run, to share the far trains' turns among frames.
  private frames = 0;
  /** The people riding and waiting, when there are any. */
  people: Riders | null = null;
  /** Whether people are shown: only then do trains stop at platforms. */
  walking = false;
  /**
   * Where people are simulated: trains outside it run without stopping
   * for them, and their riders get off unseen.
   */
  near: (x: number, y: number) => boolean = () => true;
  /** Whether a point is on screen; trains found there come in empty. */
  inView: (x: number, y: number) => boolean = () => false;
  // Seconds since the first trains came, when the first view fills in.
  private age = 0;
  // Each train's body as last laid down, kept while it stands still.
  private readonly bodies: BodyMemo = new Map();
  // Each train's cars this frame, worked out once: a train placed anew
  // each frame is a new key.
  private carsAt = new WeakMap<PlacedTrain, { lineMeters: number; doors: CarDoor[] }>();
  private comingAt = new Map<string, Coming[]>();
  // Trips that came to the end of their run: gone from the map for good,
  // even while the MTA still lists them there.
  private readonly finished = new Set<string>();
  // Trips at the end of their run or no longer listed, fading out.
  private readonly leaving = new Set<string>();
  /** With reduced motion: finished trains only fade, without flying off. */
  calm = false;

  /**
   * Places every train for `now` (seconds since the epoch): glided toward its
   * estimate, and pushed back from the train ahead on the same shape so two
   * never sit on each other.
   */
  update(map: SubwayMap, trains: LiveTrain[], now: number, dt: number, lineMeters: number): void {
    if (trains.length) this.age += dt;
    this.frames++;
    const all: PlacedTrain[] = [];
    const moving = new Map<
      string,
      { est: number; estSpeed: number; fresh: boolean; dt: number; resting: boolean }
    >();
    const before = new Map(this.placed.map((p) => [p.train.tripId, p]));
    // The MTA's feeds sometimes list a trip twice, at different stops; one
    // train is drawn once, from its first listing.
    const listed = new Set<string>();
    for (const train of trains) {
      if (listed.has(train.tripId)) continue;
      listed.add(train.tripId);
      if (this.finished.has(train.tripId)) continue;
      const last = this.shown.get(train.tripId);
      const owed = (last?.owed ?? 0) + dt;
      // Far out of sight, a train sits out all but one frame in a few, then
      // makes up the time: everything else holds as it was, every move
      // still checked against every train.
      const prev = before.get(train.tripId);
      // A train at the end of its run stands there fading out.
      if (prev && last && this.leaving.has(train.tripId)) {
        all.push(prev);
        moving.set(train.tripId, rest(last));
        continue;
      }
      if (prev && last && !this.myTurn(train.tripId)) {
        const head = pointAt(prev.placed.shape, prev.d);
        if (!this.watched(head.x, head.y)) {
          all.push(prev);
          moving.set(train.tripId, {
            est: last.est,
            estSpeed: last.estSpeed,
            fresh: false,
            dt: owed,
            resting: true,
          });
          continue;
        }
      }
      const placed = placeTrain(map, train, now);
      if (!placed) continue;
      // Trips still waiting at their first stop to start later are not out
      // yet: the MTA lists them well ahead.
      const waiting = train.arrival !== null && train.arrival - now > START_SOON_SECONDS;
      if (placed.d < 1 && waiting) continue;
      const [cars, carMeters] = trainSize(train.route);
      const length = cars * (carMeters + CAR_GAP_METERS);
      // The MTA places a train by its stations; it is drawn by its front,
      // which stands past the middle of a platform by half the train, so
      // the whole train is beside the platform, and never off either end
      // of its track.
      placed.d = frontAt(placed.shape, placed.d, length);
      // The same train as last frame, near where it was: it moves on from
      // there. Anything else (new, rerouted, or the estimate far off after a
      // sleeping tab) starts where the estimate is.
      const same = last?.shapeId === placed.shape.id && Math.abs(last.d - placed.d) < SNAP_METERS;
      const est = placed.d;
      // How fast the estimate itself is moving, smoothed: the MTA's times
      // move it in steps.
      const estSpeed =
        same && owed > 0
          ? last.estSpeed +
            (Math.max(0, (est - last.est) / owed) - last.estSpeed) * Math.min(1, owed * EST_EASE)
          : 0;
      all.push({
        train,
        placed,
        d: same ? last.d : est,
        cars,
        carMeters,
        length,
        stopped: false,
        speed: same ? last.speed : 0,
        swing: same ? last.swing : 0,
        appear: same ? last.appear : 0,
      });
      moving.set(train.tripId, { est, estSpeed, fresh: !same, dt: owed, resting: false });
    }
    // A train the MTA stops listing, as it does once a trip is done, fades
    // out where it stands instead of going in a blink.
    for (const [id, prev] of before) {
      const last = this.shown.get(id);
      if (listed.has(id) || !last) continue;
      this.leaving.add(id);
      all.push(prev);
      moving.set(id, rest(last));
    }
    // How far each train may go this frame: not into the train ahead on its
    // track, whatever the line, nor past a platform where people are still
    // getting on and off.
    const limits = followLimits(all, lineMeters);
    // Each train stops at each station on its way, where it is drawn: it
    // brakes to the platform, and is held there while people get off and
    // on. With nobody shown it runs on, and riders due off just go.
    for (const p of all) {
      const id = p.train.tripId;
      const { shape } = p.placed;
      let dwell = this.dwells.get(id);
      if (dwell && dwell.shapeId !== shape.id) dwell = undefined;
      if (!dwell || dwell.phase === 'done') {
        const next = nextStopOf(shape, p.length, p.d, dwell?.station);
        if (next && next[1] - p.d < APPROACH_METERS) {
          dwell = {
            station: next[0],
            shapeId: shape.id,
            d: next[1],
            phase: 'arriving',
            phaseTime: 0,
            held: 0,
          };
          this.dwells.set(id, dwell);
        }
      }
      if (!dwell || dwell.phase === 'done') continue;
      // If the MTA has it well past the platform, the stop is over.
      const late = p.placed.d - dwell.d > HOLD_REACH_METERS;
      const head = pointAt(shape, p.d);
      const shown = this.walking && this.near(head.x, head.y);
      if (late || (!shown && p.d >= dwell.d - 0.5)) {
        this.people?.dropOff(id, dwell.station, stationsFrom(shape, p.length, dwell.d));
        dwell.phase = 'done';
        continue;
      }
      if (!shown) continue;
      limits.set(p, Math.min(limits.get(p) ?? Infinity, dwell.d));
      p.placed = { ...p.placed, stoppedAt: dwell.station };
    }
    // No train's front ever moves into another train, checked on every
    // move: trains already out are laid down first, then each moves in turn
    // against where the others are.
    const carWidth = lineMeters * CAR_WIDTH_LINES;
    const spacing = new Spacing(carWidth * SPACING_REACH, carWidth * SPACING_OVERLAP, this.bodies);
    const movers = new Map<PlacedTrain, Mover>();
    for (const p of all) {
      const mover = {
        shape: p.placed.shape,
        d: p.d,
        length: p.length,
        side: sideOf(p, lineMeters),
        line: lineOf(p.train.route),
        swing: swingOf(p),
        memo: { id: p.train.tripId, key: bodyKey(p, lineMeters) },
      };
      movers.set(p, mover);
      if (!moving.get(p.train.tripId)?.fresh) spacing.place(mover);
    }
    for (const p of all) {
      const m = moving.get(p.train.tripId);
      const mover = movers.get(p);
      // A train sitting this frame out stays where it was laid down.
      if (!m || !mover || m.resting) continue;
      // No train runs off the end of its track.
      const limit = Math.min(limits.get(p) ?? Infinity, p.placed.shape.length);
      if (m.fresh) {
        // A train coming into view is put where it may be at once, back from
        // there until its whole body is clear; with no room, it waits off
        // the map.
        let d = Math.min(p.d, limit);
        while (d >= 0 && !spacing.clearAt(mover, d)) d -= FRESH_STEP_METERS;
        p.d = d;
        p.appear = Math.min(1, p.appear + dt / APPEAR_SECONDS);
        mover.d = d;
        if (d >= 0) spacing.place(mover);
        continue;
      }
      // Brakes in time for whatever is in its way...
      const from = p.d;
      const stopping = (p.speed * p.speed) / (2 * BRAKE) + SPACING_LOOK_METERS;
      const room = spacing.room(mover, from, from + stopping, SPACING_LOOK_STEP_METERS);
      drive(p, m.est, m.estSpeed, Math.min(limit, room), m.dt);
      // ...and never moves into it, even if something came into its way
      // this frame.
      const allowed = spacing.room(mover, from, p.d);
      if (allowed < p.d) {
        p.d = allowed;
        p.speed = m.dt > 0 ? (allowed - from) / m.dt : 0;
      }
      mover.d = p.d;
      spacing.place(mover);
      // A train at the end of its run leaves the map, so one behind it can
      // come in; nothing ever moves backward.
      if (p.d >= p.placed.shape.length - 1 && m.est >= p.placed.shape.length - 1) {
        this.leaving.add(p.train.tripId);
      }
    }
    // A train done at its last stop, everyone off, leaves too, wherever its
    // track runs on past the platform: standing there until the MTA drops
    // the trip, it held up every train behind it.
    for (const p of all) {
      const id = p.train.tripId;
      if (this.leaving.has(id) || p.d < 0) continue;
      const dwell = this.dwells.get(id);
      if (dwell?.phase !== 'done' || dwell.shapeId !== p.placed.shape.id) continue;
      if (Math.abs(p.d - dwell.d) >= 1 || p.speed >= 0.5) continue;
      if (isLastStop(p, dwell.station)) this.leaving.add(id);
    }
    // Trains leaving fade out, still in the way of any behind them, then go
    // for good.
    for (const p of all) {
      const id = p.train.tripId;
      if (!this.leaving.has(id)) continue;
      p.leaving = true;
      p.appear = Math.max(0, p.appear - dt / LEAVE_SECONDS);
      if (p.appear > 0) continue;
      p.d = -1;
      this.leaving.delete(id);
      this.finished.add(id);
    }
    for (const id of this.leaving) if (!before.has(id) && !listed.has(id)) this.leaving.delete(id);
    for (const id of this.finished) if (!listed.has(id)) this.finished.delete(id);
    for (const p of all) {
      const mover = movers.get(p);
      if (mover && p.d < 0) spacing.remove(mover);
    }
    // A train pushed back past the start of its line waits off the map.
    for (let i = all.length - 1; i >= 0; i--) if ((all[i]?.d ?? 0) < 0) all.splice(i, 1);
    this.shown.clear();
    this.doors = new Map();
    for (const p of all) {
      const m = moving.get(p.train.tripId);
      this.shown.set(p.train.tripId, {
        shapeId: p.placed.shape.id,
        d: p.d,
        speed: p.speed,
        swing: p.swing,
        appear: p.appear,
        est: m?.est ?? p.d,
        estSpeed: m?.estSpeed ?? 0,
        owed: m?.resting ? m.dt : 0,
      });
      const dwell = this.dwells.get(p.train.tripId);
      p.stopped =
        dwell !== undefined &&
        dwell.phase !== 'done' &&
        dwell.shapeId === p.placed.shape.id &&
        Math.abs(p.d - dwell.d) < 1 &&
        p.speed < 0.5;
    }
    this.lineMeters = lineMeters;
    for (const id of this.dwells.keys()) if (!this.shown.has(id)) this.dwells.delete(id);
    for (const id of this.bodies.keys()) if (!this.shown.has(id)) this.bodies.delete(id);
    this.people?.forget(new Set(this.shown.keys()));
    this.placed = all;
    this.comingAt = this.walking ? comingTo(all, this.dwells, now) : new Map<string, Coming[]>();
  }

  // Whether a train far out of sight moves this frame: each takes one
  // frame in FAR_EVERY, spread by its trip.
  private myTurn(tripId: string): boolean {
    return seedOf(tripId) % FAR_EVERY === this.frames % FAR_EVERY;
  }

  // Lets people on through a standing train's doors at a station.
  private openDoors(
    station: string,
    p: PlacedTrain,
    doors = this.carDoors(p, this.lineMeters),
  ): void {
    const list = this.doors.get(station);
    if (list) list.push(...doors);
    else this.doors.set(station, doors);
  }

  /**
   * Runs each stop in order: riders due off step off one by one, then the
   * doors open for the people waiting, then the train may leave.
   */
  dwell(dt: number): void {
    this.doors = new Map();
    const people = this.people;
    if (!people || !this.walking) return;
    for (const p of this.placed) {
      const id = p.train.tripId;
      const dwell = this.dwells.get(id);
      if (dwell?.shapeId !== p.placed.shape.id) continue;
      if (dwell.phase === 'done') {
        // Free to go, but while it still stands at the platform its doors
        // stay open: nobody watches a train wait there with them shut.
        // Only where people are shown: anywhere else nobody would board.
        if (Math.abs(p.d - dwell.d) < 1 && p.speed < 0.5) {
          const head = pointAt(p.placed.shape, p.d);
          if (this.near(head.x, head.y)) this.openDoors(dwell.station, p);
        }
        continue;
      }
      const ahead = stationsFrom(p.placed.shape, p.length, dwell.d);
      if (dwell.phase === 'arriving') {
        if (!p.stopped) continue;
        dwell.phase = 'alighting';
        dwell.phaseTime = ALIGHT_EVERY_SECONDS;
      }
      dwell.phaseTime += dt;
      dwell.held += dt;
      const doors = this.carDoors(p, this.lineMeters);
      if (dwell.phase === 'alighting') {
        const due = people.dueOff(id, dwell.station, ahead);
        if (due.length && dwell.phaseTime >= ALIGHT_EVERY_SECONDS && !people.full) {
          // A few side by side through each car's door, as many as it takes.
          for (const rider of due) {
            const door = doors[rider.car];
            if (!door || people.carBusy(id, rider.car)) continue;
            // With no clear platform beside the car, they ride on a stop.
            if (!people.stepOff(door, rider, dwell.station)) people.rideOn(rider);
            dwell.phaseTime = 0;
          }
        }
        // Once all are off, or the stop has run long, the doors open for
        // those waiting: anyone still aboard rides on a stop.
        const long = dwell.held >= MAX_HOLD_SECONDS / 2;
        if (!due.length || people.full || long) {
          if (long) for (const rider of due) people.rideOn(rider);
          dwell.phase = 'boarding';
          dwell.phaseTime = 0;
        }
      } else {
        this.openDoors(dwell.station, p, doors);
        const settled = dwell.phaseTime >= BOARD_SECONDS && !people.boarding(id);
        if (settled) dwell.phase = 'done';
      }
      // Those waiting always get their few seconds to board before it goes.
      // Never with anyone still in its doors, so nobody is left behind.
      if (
        dwell.phase === 'boarding' &&
        dwell.held >= MAX_HOLD_SECONDS &&
        dwell.phaseTime >= BOARD_SECONDS &&
        !people.inDoors(id)
      ) {
        dwell.phase = 'done';
      }
    }
  }

  /** The trains coming to a station soon, soonest first. */
  coming(station: string): Coming[] {
    return this.comingAt.get(station) ?? [];
  }

  /** Where a seat of a car of a train is now, in meters, if it is placed. */
  carAt(tripId: string, car: number): CarDoor | null {
    const p = this.placed.find((t) => t.train.tripId === tripId);
    return p ? (this.carDoors(p, this.lineMeters)[car] ?? null) : null;
  }

  seatAt(tripId: string, car: number, seat: number): [number, number] | null {
    const p = this.placed.find((t) => t.train.tripId === tripId);
    if (!p) return null;
    return this.carDoors(p, this.lineMeters)[car]?.seats[seat] ?? null;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    view: View,
    stroke: Stroke,
    lookOf: (route: string) => TrainLook,
    pencil: Pencil,
    ink: string,
    faded: (route: string) => boolean = () => false,
    highlight: string | null = null,
  ): void {
    const { layerView, layerWidth, roped } = stroke;
    // The cars of the train picked out, for a soft halo around them.
    const halo: [number, number, number, number, number][] = [];
    // Each train's route bullet, on its front car, once cars are big enough
    // to carry one.
    const badges: Badge[] = [];
    const k = view.scale / layerView.scale;
    const width = roped ? view.scale * stroke.lineMeters : layerWidth * k;
    // Meters per line width of the lines the cars sit on.
    const meters = roped ? stroke.lineMeters : layerWidth / layerView.scale;
    const carWidth = Math.max(3, width * CAR_WIDTH_LINES);
    // Riders by how opaque their train is drawn, then by car, each with the
    // car's pin, so their shading moves with it.
    const riderLists = new Map<number, Rider[]>();
    this.hits = [];
    const byColor = new Map<string, [number, number, number, number, number][]>();
    // Leaving trains' middle cars, for their wings.
    const flying: [number, number, number, number, number, number][] = [];
    for (const p of this.placed) {
      const { train, placed, d, cars: count, carMeters, length } = p;
      const { shape } = placed;
      const head = pointAt(shape, d);
      const reach = length * view.scale + 60;
      const hx = view.x(head.x);
      const hy = view.y(head.y);
      if (hx < -reach || hy < -reach || hx > view.width + reach || hy > view.height + reach) {
        continue;
      }
      // Lane offsets are pixels of the drawn line; in meters they stay put
      // under the train as the map zooms.
      const offset = sideOf(p, meters);
      const look = lookOf(train.route);
      // Trains of lines someone did not pick are drawn apart, faded.
      const dim = faded(train.route);
      // Faded lines and trains fading in, in steps of a tenth.
      const alpha = Math.round((dim ? FADED_ALPHA : 1) * p.appear * 10) / 10;
      if (alpha <= 0) continue;
      const color = `${look.car}|${String(alpha)}`;
      const swingAt = swingOf(p);
      let list = byColor.get(color);
      if (!list) byColor.set(color, (list = []));
      const seed = seedOf(train.tripId);
      // Zoomed out, a train is one pill as long as the real train.
      const whole = carMeters * view.scale < 4;
      const pieces = whole ? 1 : count;
      const pitch = whole ? length : carMeters + CAR_GAP_METERS;
      const pieceLength = whole ? Math.max(5, length * view.scale) : carMeters * view.scale;
      // A finished train flies up and away on wings, or with reduced motion
      // just fades where it is.
      const gone = p.leaving ? 1 - p.appear : 0;
      const rise = this.calm ? 0 : gone * gone * RISE_PIXELS;
      const taken = this.ridersOf(p);
      const kids = this.people?.kids(train.tripId, p.cars) ?? [];
      // A point on the drawn stroke: the track, its lane and its bends,
      // exactly as the line layer drew it.
      const onStroke = (along: number): [number, number] => {
        const q = pointAt(shape, along);
        const out = offset + swingAt(along);
        const wx = q.x - q.dy * out;
        const wy = q.y + q.dx * out;
        const [dx, dy] = bendAt(wx, wy, layerView.scale);
        return [view.x(wx) + dx * k, view.y(wy) + dy * k];
      };
      // Cars are coupled: each a fixed distance behind the one ahead, so
      // curves and swings never pull them apart. Zoomed out, one pill.
      const chain = whole ? [] : carChain(p, meters);
      for (let c = 0; c < pieces; c++) {
        let x: number;
        let y: number;
        let angle: number;
        const link = chain[c];
        if (link) {
          x = view.x(link.x);
          y = view.y(link.y);
          angle = Math.atan2(link.hy, link.hx);
        } else {
          const center = d - (c + 0.5) * pitch;
          [x, y] = onStroke(center);
          const [fx, fy] = onStroke(center + pitch / 2);
          const [bx, by] = onStroke(center - pitch / 2);
          angle = Math.atan2(fy - by, fx - bx);
        }
        y -= rise;
        if (x < -60 || y < -60 || x > view.width + 60 || y > view.height + 60) continue;
        list.push([x, y, pieceLength, angle, seed + c * 31]);
        if (p.leaving && !this.calm && c === Math.floor(pieces / 2)) {
          flying.push([x, y, angle, gone, seed, alpha]);
        }
        if (train.tripId === highlight) halo.push([x, y, pieceLength, angle, seed + c * 31]);
        if (c === 0 && !whole && carWidth >= BADGE_MIN_PIXELS) {
          // In the middle of the car, which riders leave clear for the doors.
          badges.push({
            x,
            y,
            radius: carWidth * 0.27,
            route: train.route,
            color: look.marker,
            alpha,
            seed,
          });
        }
        // A train flying off cannot be tapped: its card would close at once.
        if (!p.leaving) {
          this.hits.push({ train, shape, x, y, r: Math.max(pieceLength, carWidth) / 2 + 4 });
        }
        if (!whole && carWidth >= 7) {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          // Each rider in their own seat, the same spot a walker sat down in.
          const spots = riderSpots(SEATS_PER_CAR, pieceLength, carWidth, seed + c);
          const seats = taken[c] ?? 0;
          const small = kids[c] ?? 0;
          const pin: PencilPin = [x, y, angle, seed + c * 31];
          spots.forEach(([lx, ly], r) => {
            if (!(seats & (1 << r))) return;
            // Riders fade in with their train, never popping in after it.
            let list = riderLists.get(alpha);
            if (!list) riderLists.set(alpha, (list = []));
            const size = small & (1 << r) ? KID_SIZE : 1;
            list.push([
              x + lx * cos - ly * sin,
              y + lx * sin + ly * cos,
              seed + c * 7 + r,
              pin,
              size,
            ]);
          });
        }
      }
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (halo.length) {
      // Drawn first and wide: each car then clears what is under it, so only
      // the ring around the train stays.
      ctx.globalAlpha = HALO_ALPHA;
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.min(carWidth * 0.9, HALO_MAX_PIXELS * 2);
      ctx.beginPath();
      for (const [x, y, len, angle, seed] of halo) addCar(ctx, x, y, len, carWidth, angle, seed);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (const [key, list] of byColor) {
      // Just the cars, shaded in their color with no outline, their edges
      // rubbed lighter so they fade out the way a pencil's do.
      // Each car's shading is pinned to the car, so it moves and turns
      // with it rather than the car sliding over a fixed texture.
      const [color = '', alpha = '1'] = key.split('|');
      ctx.globalAlpha = Number(alpha);
      for (const [x, y, len, angle, seed] of list) {
        ctx.beginPath();
        addCar(ctx, x, y, len, carWidth, angle, seed);
        pencil.shade(ctx, color, [x, y, angle, seed]);
        softenEdges(ctx, Math.min(carWidth * 0.18, EDGE_MAX_PIXELS));
      }
      ctx.globalAlpha = 1;
    }
    for (const [alpha, list] of riderLists) {
      ctx.globalAlpha = alpha;
      // One path per car, shaded with the car's pin, over the car's color,
      // which shows through the tooth.
      let i = 0;
      while (i < list.length) {
        const pin = list[i]?.[3];
        if (!pin) break;
        ctx.beginPath();
        for (; i < list.length && list[i]?.[3] === pin; i++) {
          const [x, y, seed, , size] = list[i] ?? [0, 0, 0, pin, 1];
          const r = carWidth * RIDER_SIZE * size;
          addBlob(ctx, x, y, r, r * 0.95, seed);
        }
        pencil.shade(ctx, ink, pin, false);
      }
    }
    drawBadges(ctx, pencil, badges);
    for (const [x, y, angle, gone, seed, alpha] of flying) {
      ctx.globalAlpha = alpha;
      drawWings(ctx, x, y, angle, carWidth, gone, ink, seed);
    }
    ctx.globalAlpha = 1;
    ctx.globalAlpha = 1;
  }

  /** Where a train's middle is, in meters, on its own track. */
  middleOf(tripId: string, lineMeters: number): [number, number] | null {
    const p = this.placed.find((t) => t.train.tripId === tripId);
    if (!p) return null;
    const q = pointAt(p.placed.shape, p.d - p.length / 2);
    const side = sideOf(p, lineMeters);
    return [q.x - q.dy * side, q.y + q.dx * side];
  }

  /**
   * Each car of the trains near the view, for the ropes: where it sits on
   * its drawn line, where it holds that line, and how it moves.
   */
  cars(view: View, lineMeters: number, groupOf: (route: string) => string): Car[] {
    const out: Car[] = [];
    const margin = 200;
    const minX = view.worldX(0) - margin;
    const maxX = view.worldX(view.width) + margin;
    const minY = view.worldY(0) - margin;
    const maxY = view.worldY(view.height) + margin;
    for (const p of this.placed) {
      // A train flying off no longer cuts its line, which closes up under it.
      if (p.leaving) continue;
      const { placed, d, carMeters, train } = p;
      const head = pointAt(placed.shape, d);
      if (head.x < minX || head.x > maxX || head.y < minY || head.y > maxY) continue;
      for (const link of carChain(p, lineMeters)) {
        out.push({
          line: groupOf(train.route),
          track: trackKey(groupOf(train.route), placed.shape.direction),
          train: train.tripId,
          hx: link.hx,
          hy: link.hy,
          cx: link.x,
          cy: link.y,
          length: carMeters,
          width: lineMeters * CAR_WIDTH_LINES,
          x: link.x - link.px,
          y: link.y - link.py,
          // A train passing on its side leaves its line where it is; only
          // its swing on a curve carries the line.
          ox: link.sx,
          oy: link.sy,
          vx: link.hx * p.speed,
          vy: link.hy * p.speed,
          half: (carMeters + CAR_GAP_METERS) / 2 + 1,
          side: (lineMeters * CAR_WIDTH_LINES) / 2,
        });
      }
    }
    return out;
  }

  // The taken seats in each car (bit k is seat k), made up once per train
  // and then kept up to date as walkers board and step off.
  // Which seats are taken in each car: riders are people, each in a seat.
  private ridersOf(p: PlacedTrain): number[] {
    if (!this.people) return [];
    return this.people.seats(p.train.tripId, p.cars, () => {
      const head = pointAt(p.placed.shape, p.d);
      return { ...riderStart(p), watched: this.age > 2 && this.inView(head.x, head.y) };
    });
  }

  // The cars of a stopped train, for walkers: middles and seats in meters on
  // the train's side of the line, and the way out to that side.
  private carDoors(p: PlacedTrain, lineMeters: number): CarDoor[] {
    const taken = this.ridersOf(p);
    // Where the cars are holds for the frame; who sits in them may not.
    let cars = this.carsAt.get(p);
    if (cars?.lineMeters !== lineMeters) {
      cars = { lineMeters, doors: this.placeCars(p, lineMeters) };
      this.carsAt.set(p, cars);
    }
    return cars.doors.map((door) => ({ ...door, used: taken[door.car] ?? 0 }));
  }

  // Each car's middle, heading and seats, for a train where it is now.
  private placeCars(p: PlacedTrain, lineMeters: number): CarDoor[] {
    const { cars, carMeters, train } = p;
    const doors: CarDoor[] = [];
    const chain = carChain(p, lineMeters);
    for (let c = 0; c < cars; c++) {
      const link = chain[c];
      if (!link) continue;
      const q = { dx: link.hx, dy: link.hy };
      const nx = -q.dy;
      const ny = q.dx;
      const { x, y } = link;
      const width = lineMeters * CAR_WIDTH_LINES;
      const spots = riderSpots(SEATS_PER_CAR, carMeters, width, seedOf(train.tripId) + c);
      const seats = spots.map(([lx, ly]): [number, number] => [
        x + q.dx * lx + nx * ly,
        y + q.dy * lx + ny * ly,
      ]);
      doors.push({
        tripId: train.tripId,
        car: c,
        x,
        y,
        hx: q.dx,
        hy: q.dy,
        half: width / 2,
        seats,
        used: 0,
      });
    }
    return doors;
  }
}

/** A rider's radius, in car widths; walkers are drawn the same size. */
export const RIDER_SIZE = 0.11;

// A front closing in on a train of its line across its way stops this many
// car widths from its middle line, room for two cars' corners meeting at an
// angle; one on a near-parallel track must stay this far to the side. A
// train looks this far past where it could stop for anything in its way,
// checking every few meters; one placed afresh where another is steps back
// this far at a time until clear.
const SPACING_REACH = 1.3;
const SPACING_OVERLAP = 0.95;
const SPACING_LOOK_METERS = 30;
const SPACING_LOOK_STEP_METERS = 4;
const FRESH_STEP_METERS = 10;
// Cars this many pixels wide or more carry their route's bullet.
const BADGE_MIN_PIXELS = 12;
// A car's edge fades over at most this many pixels, a pencil's width.
const EDGE_MAX_PIXELS = 3;
// How strong the halo around a picked train is.
const HALO_ALPHA = 0.16;
// How wide the halo reaches past a car, at most, in pixels.
const HALO_MAX_PIXELS = 7;

// The first stop at or ahead of `d` (bar `skip`, the one just made).
function nextStopOf(
  shape: Shape,
  length: number,
  d: number,
  skip?: string,
): [string, number] | undefined {
  return stopsFor(shape, length).find(([id, sd]) => sd >= d - 1 && id !== skip);
}

// The stations from the stop at `d` on, in order.
function stationsFrom(shape: Shape, length: number, d: number): string[] {
  return stopsFor(shape, length)
    .filter(([, sd]) => sd >= d - 1)
    .map(([id]) => id);
}

// A shape's stops, each where a train this long stands its front there.
const frontStops = new WeakMap<Shape, Map<number, [string, number][]>>();
function stopsFor(shape: Shape, length: number): [string, number][] {
  let byLength = frontStops.get(shape);
  if (!byLength) frontStops.set(shape, (byLength = new Map<number, [string, number][]>()));
  let stops = byLength.get(length);
  if (!stops) {
    stops = shape.stops.map(([id, sd]): [string, number] => [id, frontAt(shape, sd, length)]);
    byLength.set(length, stops);
  }
  return stops;
}

// Who a train coming into view already carries: where they got on (a stop
// or a few behind) and the stops still ahead.
function riderStart(p: PlacedTrain): RiderStart {
  const stops = stopsFor(p.placed.shape, p.length);
  const next = Math.max(
    0,
    stops.findIndex(([, sd]) => sd >= p.d - 1),
  );
  const back = Math.max(0, next - 1 - (seedOf(p.train.tripId) % 4));
  return {
    route: p.train.route,
    direction: p.placed.shape.direction,
    boarded: stops[back]?.[0] ?? stops[0]?.[0] ?? '',
    ahead: stops.slice(next, next + STOPS_AHEAD).map(([id]) => id),
    watched: false,
  };
}

// For each station, the trains on their way to it within a few stops, and
// when they get there: from the MTA's times, or the distance at a typical
// pace; a train standing there with its doors to open is due now.
function comingTo(
  all: PlacedTrain[],
  dwells: Map<string, Dwell>,
  now: number,
): Map<string, Coming[]> {
  const out = new Map<string, Coming[]>();
  for (const p of all) {
    const { shape } = p.placed;
    const dwell = dwells.get(p.train.tripId);
    const times = new Map(p.train.upcoming);
    const stops = stopsFor(shape, p.length);
    const next = stops.findIndex(([, sd]) => sd >= p.d - 1);
    if (next < 0) continue;
    for (const [station, sd] of stops.slice(next, next + STOPS_AHEAD)) {
      // Due now only once it stands at the platform: pulling in, it is
      // still on its way, however late the MTA says it is.
      const here =
        dwell?.station === station &&
        dwell.phase !== 'arriving' &&
        Math.abs(p.d - dwell.d) < 1 &&
        p.speed < 0.5;
      const at = times.get(station);
      // Never sooner than the drawn train can get there: a late train the
      // MTA says is due now is still on its way.
      const drive = Math.max(0, (sd - p.d) / TYPICAL_METERS_PER_SECOND);
      const eta = here ? 0 : Math.max(drive, at !== undefined ? at - now : 0);
      const item: Coming = {
        tripId: p.train.tripId,
        route: p.train.route,
        direction: shape.direction,
        shape,
        d: sd,
        eta,
      };
      const list = out.get(station);
      if (list) list.push(item);
      else out.set(station, [item]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.eta - b.eta);
  return out;
}

export { CAR_WIDTH_LINES, type PlacedTrain } from './train-motion';
export { drive, sideOf, swingOf } from './train-motion';

// Everything but where its front is that a train's body depends on: its
// track, length, side and swing, the swing only once it shows.
function bodyKey(p: PlacedTrain, lineMeters: number): string {
  const swing = p.swing < 0.5 ? 0 : p.swing;
  return `${p.placed.shape.id}|${String(p.length)}|${String(lineMeters)}|${String(p.d - p.length / 2)}|${String(swing)}`;
}
