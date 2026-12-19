// The trains: where each one is drawn this frame, the riders in its cars,
// and which ones stand at a station with their doors open.

import { addBlob, addCar, bendAt, lineOf, riderSpots, seedOf, trackOffset } from './draw';
import { trackKey, type Car } from './ropes';
import { pointAt, placeTrain, type Placed, type Shape, type SubwayMap } from './geometry';
import { FADED_ALPHA } from './line-picks';
import type { CarDoor, Coming, Riders, RiderStart } from './people';
import { softenEdges, type Pencil, type PencilPin } from './pencil';
import { drawBadges, type Badge } from './route-badge';
import { Spacing, type Mover } from './train-spacing';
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
const CAR_GAP_METERS = 1;
// Cars are drawn this many line widths wide: about twice the line, as in
// the drawing the map follows. A train sits on its line and replaces that
// stretch of it.
export const CAR_WIDTH_LINES = 1.7;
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
  /** Riders still to step off. */
  toAlight: number;
  /** Seconds in this phase, and since it arrived. */
  phaseTime: number;
  held: number;
}
// Riders a car can show; riderSpots has this many seats.
const SEATS = 8;
// How far a train's momentum swings its line out on a curve: meters of
// swing per (meter a second)² of speed times curvature (one over the
// curve's radius in meters), at most SWING_MAX_METERS.
const SWING_PER_FORCE = 9;
const SWING_MAX_METERS = 4;
// How fast the swing follows a change in speed, per second: the line eases
// out and back instead of jumping.
const SWING_EASE = 1.5;

function trainSize(route: string): [number, number] {
  return TRAIN_SIZES[route] ?? (/^\d/.test(route) ? NUMBERED_TRAIN : LETTERED_TRAIN);
}

export interface PlacedTrain {
  train: LiveTrain;
  placed: Placed;
  /** Meters along the shape of the train's front, after gliding. */
  d: number;
  cars: number;
  carMeters: number;
  length: number;
  /** At its station and done gliding there. */
  stopped: boolean;
  /** Meters a second along the shape, smoothed. */
  speed: number;
  /** How hard the train swings its line out on curves, eased. */
  swing: number;
  /** From 0 to 1 as a train placed afresh fades in. */
  appear: number;
}

// A rider in a car: where, their seed, and the car's pencil pin.
type Rider = [number, number, number, PencilPin];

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
    }
  >();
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
  private comingAt = new Map<string, Coming[]>();
  // Trips that came to the end of their run: gone from the map for good,
  // even while the MTA still lists them there.
  private readonly finished = new Set<string>();

  /**
   * Places every train for `now` (seconds since the epoch): glided toward its
   * estimate, and pushed back from the train ahead on the same shape so two
   * never sit on each other.
   */
  update(map: SubwayMap, trains: LiveTrain[], now: number, dt: number, lineMeters: number): void {
    if (trains.length) this.age += dt;
    const all: PlacedTrain[] = [];
    const moving = new Map<string, { est: number; estSpeed: number; fresh: boolean }>();
    // The MTA's feeds sometimes list a trip twice, at different stops; one
    // train is drawn once, from its first listing.
    const listed = new Set<string>();
    for (const train of trains) {
      if (listed.has(train.tripId)) continue;
      listed.add(train.tripId);
      if (this.finished.has(train.tripId)) continue;
      const placed = placeTrain(map, train, now);
      if (!placed) continue;
      // Trips still waiting at their first stop to start later are not out
      // yet: the MTA lists them well ahead.
      const waiting = train.arrival !== null && train.arrival - now > START_SOON_SECONDS;
      if (placed.d < 1 && waiting) continue;
      const last = this.shown.get(train.tripId);
      // The same train as last frame, near where it was: it moves on from
      // there. Anything else (new, rerouted, or the estimate far off after a
      // sleeping tab) starts where the estimate is.
      const same = last?.shapeId === placed.shape.id && Math.abs(last.d - placed.d) < SNAP_METERS;
      const [cars, carMeters] = trainSize(train.route);
      const length = cars * (carMeters + CAR_GAP_METERS);
      const est = placed.d;
      // How fast the estimate itself is moving, smoothed: the MTA's times
      // move it in steps.
      const estSpeed =
        same && dt > 0
          ? last.estSpeed +
            (Math.max(0, (est - last.est) / dt) - last.estSpeed) * Math.min(1, dt * EST_EASE)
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
      moving.set(train.tripId, { est, estSpeed, fresh: !same });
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
        const next = nextStopOf(shape, p.d, dwell?.station);
        if (next && next[1] - p.d < APPROACH_METERS) {
          dwell = {
            station: next[0],
            shapeId: shape.id,
            d: next[1],
            phase: 'arriving',
            toAlight: 0,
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
        this.people?.dropOff(id, dwell.station, stationsFrom(shape, dwell.d));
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
    const spacing = new Spacing(carWidth * SPACING_REACH, carWidth * SPACING_OVERLAP);
    const movers = new Map<PlacedTrain, Mover>();
    for (const p of all) {
      const mover = {
        shape: p.placed.shape,
        d: p.d,
        length: p.length,
        side: sideOf(p, lineMeters),
        line: lineOf(p.train.route),
        swing: swingOf(p),
      };
      movers.set(p, mover);
      if (!moving.get(p.train.tripId)?.fresh) spacing.place(mover);
    }
    for (const p of all) {
      const m = moving.get(p.train.tripId);
      const mover = movers.get(p);
      if (!m || !mover) continue;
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
      drive(p, m.est, m.estSpeed, Math.min(limit, room), dt);
      // ...and never moves into it, even if something came into its way
      // this frame.
      const allowed = spacing.room(mover, from, p.d);
      if (allowed < p.d) {
        p.d = allowed;
        p.speed = dt > 0 ? (allowed - from) / dt : 0;
      }
      mover.d = p.d;
      spacing.place(mover);
      // A train at the end of its run leaves the map, so one behind it can
      // come in; nothing ever moves backward.
      if (p.d >= p.placed.shape.length - 1 && m.est >= p.placed.shape.length - 1) {
        p.d = -1;
        this.finished.add(p.train.tripId);
      }
    }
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
    this.people?.forget(new Set(this.shown.keys()));
    this.placed = all;
    this.comingAt = this.walking ? comingTo(all, this.dwells, now) : new Map<string, Coming[]>();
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
      if (!dwell || dwell.phase === 'done' || dwell.shapeId !== p.placed.shape.id) continue;
      const ahead = stationsFrom(p.placed.shape, dwell.d);
      if (dwell.phase === 'arriving') {
        if (!p.stopped) continue;
        dwell.phase = 'alighting';
        dwell.toAlight = people.dueOff(id, dwell.station, ahead).length;
        dwell.phaseTime = ALIGHT_EVERY_SECONDS;
      }
      dwell.phaseTime += dt;
      dwell.held += dt;
      const doors = this.carDoors(p, this.lineMeters);
      if (dwell.phase === 'alighting') {
        if (dwell.toAlight > 0 && dwell.phaseTime >= ALIGHT_EVERY_SECONDS && !people.full) {
          // One at a time through each car's door.
          const due = people.dueOff(id, dwell.station, ahead);
          const rider = due.find((r) => !people.carBusy(id, r.car));
          const door = rider && doors[rider.car];
          if (rider && door) {
            // With no clear platform beside the car, they ride on a stop.
            if (!people.stepOff(door, rider, dwell.station)) people.rideOn(rider);
            dwell.toAlight--;
            dwell.phaseTime = 0;
          }
        }
        if (dwell.toAlight <= 0 || people.full) {
          dwell.phase = 'boarding';
          dwell.phaseTime = 0;
        }
      } else {
        const list = this.doors.get(dwell.station);
        if (list) list.push(...doors);
        else this.doors.set(dwell.station, doors);
        const settled = dwell.phaseTime >= BOARD_SECONDS && !people.boarding(id);
        if (settled) dwell.phase = 'done';
      }
      if (dwell.held >= MAX_HOLD_SECONDS) dwell.phase = 'done';
    }
  }

  /** The trains coming to a station soon, soonest first. */
  coming(station: string): Coming[] {
    return this.comingAt.get(station) ?? [];
  }

  /** Where a seat of a car of a train is now, in meters, if it is placed. */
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
      const taken = this.ridersOf(p);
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
        if (x < -60 || y < -60 || x > view.width + 60 || y > view.height + 60) continue;
        list.push([x, y, pieceLength, angle, seed + c * 31]);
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
        this.hits.push({ train, shape, x, y, r: Math.max(pieceLength, carWidth) / 2 + 4 });
        if (!whole && carWidth >= 7) {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          // Each rider in their own seat, the same spot a walker sat down in.
          const spots = riderSpots(SEATS, pieceLength, carWidth, seed + c);
          const seats = taken[c] ?? 0;
          const pin: PencilPin = [x, y, angle, seed + c * 31];
          spots.forEach(([lx, ly], r) => {
            if (!(seats & (1 << r))) return;
            // Riders fade in with their train, never popping in after it.
            let list = riderLists.get(alpha);
            if (!list) riderLists.set(alpha, (list = []));
            list.push([x + lx * cos - ly * sin, y + lx * sin + ly * cos, seed + c * 7 + r, pin]);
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
          const [x, y, seed] = list[i] ?? [0, 0, 0];
          addBlob(ctx, x, y, carWidth * RIDER_SIZE, carWidth * RIDER_SIZE * 0.95, seed);
        }
        pencil.shade(ctx, ink, pin, false);
      }
    }
    drawBadges(ctx, pencil, badges);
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
    const { cars, carMeters, train } = p;
    const taken = this.ridersOf(p);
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
      const spots = riderSpots(SEATS, carMeters, width, seedOf(train.tripId) + c);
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
        used: taken[c] ?? 0,
      });
    }
    return doors;
  }
}

/** A rider's radius, in car widths; walkers are drawn the same size. */
export const RIDER_SIZE = 0.11;

// How far along the line a train's swing spreads either side of its middle.
function swingReach(p: PlacedTrain): number {
  return Math.max(60, p.length * 0.7);
}

/**
 * The sideways swing of a train's line at each point along its shape, in
 * meters to the right of travel: outward on curves, by speed squared times
 * curvature, fading away from the train's middle. Never to the left, toward
 * the line's other track.
 */
export function swingOf(p: PlacedTrain): (along: number) => number {
  const { shape } = p.placed;
  const middle = p.d - p.length / 2;
  const reach = swingReach(p);
  return (along) => {
    if (p.swing < 0.5) return 0;
    const t = (along - middle) / reach;
    const fade = Math.exp(-t * t);
    const raw = -curvature(shape, along) * p.swing * SWING_PER_FORCE * fade;
    // Only ever to the right, away from the line's other track, which runs
    // on the left: two trains passing each other never swing together.
    // On a curve the other way, the train on the outer track swings out.
    return Math.max(0, Math.min(SWING_MAX_METERS, raw));
  };
}

// Signed curvature at a point (positive turning left), over 40 meters.
function curvature(shape: Shape, along: number): number {
  const a = pointAt(shape, along - 20);
  const b = pointAt(shape, along + 20);
  const turn = Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy);
  return turn / 40;
}

/**
 * Where a train runs across its line, in meters right of travel at a line
 * width of `lineMeters`: on its direction's own track, so trains going
 * opposite ways pass side by side.
 */
export function sideOf(p: PlacedTrain, lineMeters: number): number {
  return trackOffset(p.placed.shape, lineMeters);
}

// Trains going the same way on one drawn line, even on different routes,
// keep this many meters apart.
const FOLLOW_METERS = 20;
// How a train drives: its top speed, how fast it speeds up and brakes (and
// brakes hard when it must), in m/s and m/s², how much of the gap to its
// estimate it closes each second, and how fast its sense of the estimate's
// pace follows the estimate. Further off than SNAP_METERS, it starts over
// at the estimate.
const MAX_SPEED = 25;
const ACCEL = 2.5;
const BRAKE = 2;
const HARD_BRAKE = 6;
const FOLLOW_RATE = 0.3;
const EST_EASE = 0.7;
const SNAP_METERS = 5000;
// A train far behind its estimate zooms to catch up: its top speed and
// how hard it speeds up and brakes grow with the gap (per meter of gap),
// up to CATCH_MAX_SPEED, then ease back to normal as it closes in.
const CATCH_SPEED_PER_METER = 0.15;
const CATCH_MAX_SPEED = 160;
const CATCH_ACCEL_PER_METER = 0.02;
// A front closing in on a train of its line across its way stops this many
// car widths from its middle line, room for two cars' corners meeting at an
// angle; one on a near-parallel track must stay this far to the side. A train looks this far past where it could stop for anything in
// its way, checking every few meters; one placed afresh where another is
// steps back this far at a time until clear.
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
// A train placed afresh fades in over this many seconds.
const APPEAR_SECONDS = 0.6;

/**
 * Moves a train on by its own speed, never by jumping: it heads for the
 * estimate at the estimate's pace plus a share of the gap, speeds up and
 * brakes gently, never backs up, and stops short of `limit`. Far behind,
 * it zooms: faster, with harder speeding up and braking, until caught up.
 */
export function drive(
  p: PlacedTrain,
  est: number,
  estSpeed: number,
  limit: number,
  dt: number,
): void {
  if (dt <= 0) return;
  const d = p.d;
  const gap = Math.max(0, est - d);
  const top = Math.max(MAX_SPEED, Math.min(CATCH_MAX_SPEED, gap * CATCH_SPEED_PER_METER));
  // Braking from a zoom is as hard as it needs to be to ease out smoothly.
  const accel = ACCEL + gap * CATCH_ACCEL_PER_METER;
  const brake = HARD_BRAKE + Math.max(0, p.speed - MAX_SPEED) * FOLLOW_RATE;
  let want = Math.max(0, Math.min(top, estSpeed + FOLLOW_RATE * (est - d)));
  // Slow enough to stop by the limit.
  want = Math.min(want, Math.sqrt(2 * Math.max(BRAKE, brake / 2) * Math.max(0, limit - d)));
  const v =
    want > p.speed ? Math.min(want, p.speed + accel * dt) : Math.max(want, p.speed - brake * dt);
  let next = d + v * dt;
  if (next > limit) next = Math.max(d, limit);
  p.d = next;
  p.speed = (next - d) / dt;
  // The line's swing on curves is that of a train at normal speed.
  const swingSpeed = Math.min(p.speed, MAX_SPEED);
  p.swing += (swingSpeed * swingSpeed - p.swing) * Math.min(1, dt * SWING_EASE);
  p.appear = Math.min(1, p.appear + dt / APPEAR_SECONDS);
}

/**
 * Pushes back any train that runs into the one ahead of it on the same
 * drawn line and direction, whatever its route, so no two sit on each other.
 */
export function followLimits(all: PlacedTrain[], lineMeters = 6): Map<PlacedTrain, number> {
  // Where each train's head is drawn, on its own track: trains whose drawn
  // bodies would touch are kept apart, whatever their routes' shapes say.
  // Trains on tracks that cross, or that run side by side, are left alone.
  const heads = all.map((p) => {
    const q = pointAt(p.placed.shape, p.d);
    const off = sideOf(p, lineMeters);
    return { x: q.x - q.dy * off, y: q.y + q.dx * off, dx: q.dx, dy: q.dy };
  });
  const touching = lineMeters * CAR_WIDTH_LINES + 1;
  const limits = new Map<PlacedTrain, number>();
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      const ha = heads[i];
      const hb = heads[j];
      if (!a || !b || !ha || !hb) continue;
      const reach = Math.max(a.length, b.length) + FOLLOW_METERS;
      if (Math.abs(ha.x - hb.x) > reach || Math.abs(ha.y - hb.y) > reach) continue;
      if (ha.dx * hb.dx + ha.dy * hb.dy < 0.9) continue;
      const ax = hb.x - ha.x;
      const ay = hb.y - ha.y;
      if (Math.abs(ax * -ha.dy + ay * ha.dx) > touching) continue;
      // The one further along leads; a tie goes by trip, the same way
      // every frame.
      const ahead = ax * ha.dx + ay * ha.dy;
      const bLeads = ahead > 0 || (ahead === 0 && b.train.tripId < a.train.tripId);
      const [lead, follow] = bLeads ? [b, a] : [a, b];
      // The follower's head may come up to the leader's tail and a gap.
      const most = follow.d + Math.abs(ahead) - (lead.length + FOLLOW_METERS);
      limits.set(follow, Math.min(limits.get(follow) ?? Infinity, most));
    }
  }
  return limits;
}

/** A car of a train, where it is drawn, in meters. */
export interface CarLink {
  /** Its middle, on its line moved by the train's side and swing. */
  x: number;
  y: number;
  /** The way it faces. */
  hx: number;
  hy: number;
  /** How far the train is moved off its line here, as an offset. */
  px: number;
  py: number;
  /** The part of that from its swing on curves, which carries the line. */
  sx: number;
  sy: number;
}

/**
 * The train's cars coupled like real ones: the first just behind the head,
 * each next one a car length plus the gap behind the one ahead, measured
 * straight, along the drawn line. Curves, swings and passing never pull
 * cars apart or push them together.
 */
export function carChain(p: PlacedTrain, lineMeters: number): CarLink[] {
  const { placed, d, cars, carMeters } = p;
  const shape = placed.shape;
  // Its own track: the ropes' line there, which the swing moves.
  const side = sideOf(p, lineMeters);
  const lane = side;
  const swingAt = swingOf(p);
  const pitch = carMeters + CAR_GAP_METERS;
  const at = (along: number): Omit<CarLink, 'hx' | 'hy'> => {
    const q = pointAt(shape, along);
    const nx = -q.dy;
    const ny = q.dx;
    const swing = swingAt(along);
    const push = side - lane + swing;
    const wx = q.x + nx * lane;
    const wy = q.y + ny * lane;
    const [bx, by] = bendAt(wx, wy, 1);
    return {
      x: wx + bx + nx * push,
      y: wy + by + ny * push,
      px: nx * push,
      py: ny * push,
      sx: nx * swing,
      sy: ny * swing,
    };
  };
  const links: (CarLink & { along: number })[] = [];
  let along = d - pitch / 2;
  let point = at(along);
  for (let c = 0; c < cars; c++) {
    if (c > 0) {
      // Walk back until the straight distance reaches the pitch, then find
      // the exact spot between the last two steps, so a car never flicks
      // between whole meters from frame to frame.
      const from = point;
      const reach = (back: number): number => {
        const q = at(along - back);
        return Math.hypot(q.x - from.x, q.y - from.y);
      };
      let lo = 0;
      let hi = pitch;
      while (reach(hi) < pitch && hi < pitch * 3) {
        lo = hi;
        hi += pitch / 2;
      }
      for (let k = 0; k < 12; k++) {
        const mid = (lo + hi) / 2;
        if (reach(mid) < pitch) lo = mid;
        else hi = mid;
      }
      along -= (lo + hi) / 2;
      // Cars behind the start of the track are still in the yard: drawn
      // there, they would pile up on its first point.
      if (along < pitch / 2) break;
      point = at(along);
    }
    links.push({ ...point, hx: 0, hy: 0, along });
  }
  // Each car points from its front coupling to its back one, halfway to
  // the cars either side, so every car lines up with its neighbors.
  const ends = links.map((link) => at(link.along));
  const first = at(d);
  const last = at((links[links.length - 1]?.along ?? d) - pitch / 2);
  links.forEach((link, i) => {
    const prev = i > 0 ? ends[i - 1] : undefined;
    const next = ends[i + 1];
    const fx = prev ? (prev.x + link.x) / 2 : first.x;
    const fy = prev ? (prev.y + link.y) / 2 : first.y;
    const bx = next ? (next.x + link.x) / 2 : last.x;
    const by = next ? (next.y + link.y) / 2 : last.y;
    const length = Math.hypot(fx - bx, fy - by);
    // Couplings on one spot (the very end of a track): the track's way.
    const way = pointAt(shape, link.along);
    link.hx = length > 0.5 ? (fx - bx) / length : way.dx;
    link.hy = length > 0.5 ? (fy - by) / length : way.dy;
  });
  return links;
}

// How many seats are taken, from their bits.
// The first stop at or ahead of `d` (bar `skip`, the one just made).
function nextStopOf(shape: Shape, d: number, skip?: string): [string, number] | undefined {
  return shape.stops.find(([id, sd]) => sd >= d - 1 && id !== skip);
}

// The stations from the stop at `d` on, in order.
function stationsFrom(shape: Shape, d: number): string[] {
  return shape.stops.filter(([, sd]) => sd >= d - 1).map(([id]) => id);
}

// Who a train coming into view already carries: where they got on (a stop
// or a few behind) and the stops still ahead.
function riderStart(p: PlacedTrain): RiderStart {
  const { stops } = p.placed.shape;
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
    const next = shape.stops.findIndex(([, sd]) => sd >= p.d - 1);
    if (next < 0) continue;
    for (const [station, sd] of shape.stops.slice(next, next + STOPS_AHEAD)) {
      const here = dwell?.station === station && dwell.phase !== 'done';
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
