// The trains: where each one is drawn this frame, the riders in its cars,
// and which ones stand at a station with their doors open.

import { addBlob, addCar, bendAt, laneOffset, lineOf, riderSpots, seedOf } from './draw';
import type { Car } from './ropes';
import { pointAt, placeTrain, type Placed, type Shape, type SubwayMap } from './geometry';
import type { Boarding, CarDoor, Crowd } from './people';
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
const CAR_GAP_METERS = 2.5;
// Cars are drawn this many line widths wide: about twice the line, as in
// the drawing the map follows. A train sits on its line and replaces that
// stretch of it.
export const CAR_WIDTH_LINES = 1.9;
// Opposing trains on one line move apart this soon before they meet, in
// meters between their ends, and ease there at this rate per second.
const PASS_LEAD_METERS = 120;
const PASS_EASE = 3;
// At a stop, riders step off one at a time this often (seconds), then the
// doors stay open for boarding at least this long, and the train leaves
// once nobody is still getting on, or after the longest hold.
const ALIGHT_EVERY_SECONDS = 0.35;
const BOARD_SECONDS = 2.5;
const MAX_HOLD_SECONDS = 25;

/** What a train standing at a station is doing. */
interface Dwell {
  station: string;
  shapeId: string;
  /** Where it stands, meters along its shape. */
  d: number;
  phase: 'alighting' | 'boarding' | 'done';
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
  /**
   * How far it has moved off its line's middle to pass an opposing train,
   * as a share (0 to 1) of half a car's width each side.
   */
  pass: number;
}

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
}

export class Fleet {
  /**
   * `groupOf` names the drawn line a route runs on (N, Q, R and W share
   * one), so trains on it keep apart and pass each other.
   */
  constructor(private readonly groupOf: (route: string) => string = lineOf) {}

  placed: PlacedTrain[] = [];
  /** Station id to the cars of trains standing there with doors open. */
  doors = new Map<string, CarDoor[]>();
  private readonly dwells = new Map<string, Dwell>();
  /** Where each car was drawn last frame, in screen pixels, for labels. */
  hits: { train: LiveTrain; shape: Shape; x: number; y: number; r: number }[] = [];
  private lineMeters = 9;
  private readonly shown = new Map<
    string,
    { shapeId: string; d: number; speed: number; swing: number; pass: number }
  >();
  private readonly riders = new Map<string, number[]>();

  /**
   * Places every train for `now` (seconds since the epoch): glided toward its
   * estimate, and pushed back from the train ahead on the same shape so two
   * never sit on each other.
   */
  update(
    map: SubwayMap,
    trains: LiveTrain[],
    now: number,
    dt: number,
    ease: number,
    lineMeters: number,
  ): void {
    const all: PlacedTrain[] = [];
    for (const train of trains) {
      const placed = placeTrain(map, train, now);
      if (!placed) continue;
      const last = this.shown.get(train.tripId);
      let d = placed.d;
      let speed = 0;
      let swing = 0;
      const pass = last?.pass ?? 0;
      if (last?.shapeId === placed.shape.id && Math.abs(last.d - d) < 2500) {
        d = last.d + (d - last.d) * ease;
        const step = dt > 0 ? (d - last.d) / dt : 0;
        speed = last.speed + (step - last.speed) * Math.min(1, dt * SWING_EASE);
        swing = last.swing + (speed * speed - last.swing) * Math.min(1, dt * SWING_EASE);
      }
      const [cars, carMeters] = trainSize(train.route);
      const length = cars * (carMeters + CAR_GAP_METERS);
      all.push({ train, placed, d, cars, carMeters, length, stopped: false, speed, swing, pass });
    }
    spaceOut(all, this.groupOf);
    passApart(all, Math.min(1, dt * PASS_EASE), this.groupOf);
    this.shown.clear();
    this.doors = new Map();
    for (const p of all) {
      this.shown.set(p.train.tripId, {
        shapeId: p.placed.shape.id,
        d: p.d,
        speed: p.speed,
        swing: p.swing,
        pass: p.pass,
      });
      p.stopped = p.placed.stoppedAt !== null && Math.abs(p.d - p.placed.d) < 5;
    }
    this.lineMeters = lineMeters;
    // A train still letting people off or on stays at its platform, even
    // when the MTA's times say it has left; it catches up after.
    for (const p of all) {
      const dwell = this.dwells.get(p.train.tripId);
      if (!dwell || dwell.phase === 'done' || dwell.shapeId !== p.placed.shape.id) continue;
      p.d = dwell.d;
      p.placed = { ...p.placed, stoppedAt: dwell.station };
      p.stopped = true;
      const last = this.shown.get(p.train.tripId);
      if (last) last.d = dwell.d;
    }
    for (const id of this.dwells.keys()) if (!this.shown.has(id)) this.dwells.delete(id);
    for (const id of this.riders.keys()) if (!this.shown.has(id)) this.riders.delete(id);
    this.placed = all;
  }

  /**
   * Runs each stop in order: riders step off one by one, then the doors
   * open for the people waiting, then the train may leave. With no walkers
   * on screen (`crowd` null) a stop holds nothing up.
   */
  dwell(crowd: Crowd | null, dt: number): void {
    this.doors = new Map();
    for (const p of this.placed) {
      const id = p.train.tripId;
      let dwell = this.dwells.get(id);
      const station = p.stopped ? p.placed.stoppedAt : null;
      if (station !== null && dwell?.station !== station) {
        const counts = this.ridersOf(p);
        const aboard = counts.reduce((a, b) => a + b, 0);
        dwell = {
          station,
          shapeId: p.placed.shape.id,
          d: p.d,
          phase: crowd ? 'alighting' : 'done',
          toAlight: Math.min(aboard, 1 + (seedOf(id + station) % 4)),
          phaseTime: 0,
          held: 0,
        };
        this.dwells.set(id, dwell);
      }
      if (!dwell || dwell.phase === 'done' || station === null) continue;
      if (!crowd) {
        dwell.phase = 'done';
        continue;
      }
      dwell.phaseTime += dt;
      dwell.held += dt;
      const doors = this.carDoors(p, this.lineMeters);
      if (dwell.phase === 'alighting') {
        if (dwell.toAlight > 0 && dwell.phaseTime >= ALIGHT_EVERY_SECONDS && !crowd.full) {
          this.alightOne(p, doors, crowd);
          dwell.toAlight--;
          dwell.phaseTime = 0;
        }
        if (dwell.toAlight === 0 || crowd.full) {
          dwell.phase = 'boarding';
          dwell.phaseTime = 0;
        }
      } else {
        const list = this.doors.get(station);
        if (list) list.push(...doors);
        else this.doors.set(station, doors);
        const settled = dwell.phaseTime >= BOARD_SECONDS && !crowd.boarding(id);
        if (settled) dwell.phase = 'done';
      }
      if (dwell.held >= MAX_HOLD_SECONDS) dwell.phase = 'done';
    }
  }

  // One rider steps out of a car that has someone in it.
  private alightOne(p: PlacedTrain, doors: CarDoor[], crowd: Crowd): void {
    const counts = this.ridersOf(p);
    const full = counts.flatMap((count, car) => (count > 0 ? [car] : []));
    const car = full[Math.floor(Math.random() * full.length)];
    if (car === undefined) return;
    const door = doors[car];
    const count = counts[car] ?? 0;
    if (!door) return;
    counts[car] = count - 1;
    crowd.stepOff(door, count - 1);
  }

  /** Walkers who reached a seat ride on in that car. */
  board(boarded: Boarding[]): void {
    for (const { tripId, car } of boarded) {
      const counts = this.riders.get(tripId);
      if (counts) counts[car] = Math.min(SEATS, (counts[car] ?? 0) + 1);
    }
  }

  draw(
    ctx: CanvasRenderingContext2D,
    view: View,
    stroke: Stroke,
    lookOf: (route: string) => TrainLook,
    seam: string,
    ink: string,
  ): void {
    const { layerView, layerWidth } = stroke;
    const k = view.scale / layerView.scale;
    const width = layerWidth * k;
    const carWidth = Math.max(3, width * CAR_WIDTH_LINES);
    const riders: [number, number, number][] = [];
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
      const offset = sideOf(p, layerWidth / layerView.scale);
      const look = lookOf(train.route);
      const color = look.car;
      const swingAt = swingOf(p);
      let list = byColor.get(color);
      if (!list) byColor.set(color, (list = []));
      const seed = seedOf(train.tripId);
      // Zoomed out, a train is one pill as long as the real train.
      const whole = carMeters * view.scale < 4;
      const pieces = whole ? 1 : count;
      const pitch = whole ? length : carMeters + CAR_GAP_METERS;
      const pieceLength = whole ? Math.max(5, length * view.scale) : carMeters * view.scale;
      const counts = this.ridersOf(p);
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
      for (let c = 0; c < pieces; c++) {
        const center = d - (c + 0.5) * pitch;
        const [x, y] = onStroke(center);
        if (x < -60 || y < -60 || x > view.width + 60 || y > view.height + 60) continue;
        // Each car is a rigid box laid along the stroke between its ends.
        const [fx, fy] = onStroke(center + pitch / 2);
        const [bx, by] = onStroke(center - pitch / 2);
        const angle = Math.atan2(fy - by, fx - bx);
        list.push([x, y, pieceLength, angle, seed + c * 31]);
        this.hits.push({ train, shape, x, y, r: Math.max(pieceLength, carWidth) / 2 + 4 });
        if (!whole && carWidth >= 7) {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const spots = riderSpots(counts[c] ?? 0, pieceLength, carWidth, seed + c);
          spots.forEach(([lx, ly], r) => {
            riders.push([x + lx * cos - ly * sin, y + lx * sin + ly * cos, seed + c * 7 + r]);
          });
        }
      }
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [color, list] of byColor) {
      // Just the cars, each with a faint ink outline.
      ctx.fillStyle = color;
      ctx.strokeStyle = seam;
      ctx.lineWidth = Math.max(0.75, carWidth * 0.05);
      ctx.beginPath();
      for (const [x, y, len, angle, seed] of list) addCar(ctx, x, y, len, carWidth, angle, seed);
      ctx.fill();
      ctx.globalAlpha = 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (riders.length) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      for (const [x, y, seed] of riders) {
        addBlob(ctx, x, y, carWidth * RIDER_SIZE, carWidth * RIDER_SIZE * 0.95, seed);
      }
      ctx.fill();
    }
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
      const { placed, d, cars: count, carMeters, train } = p;
      const head = pointAt(placed.shape, d);
      if (head.x < minX || head.x > maxX || head.y < minY || head.y > maxY) continue;
      const lane = laneOffset(placed.shape, lineMeters);
      const side = sideOf(p, lineMeters);
      const swingAt = swingOf(p);
      const pitch = carMeters + CAR_GAP_METERS;
      for (let c = 0; c < count; c++) {
        const q = pointAt(placed.shape, d - (c + 0.5) * pitch);
        const nx = -q.dy;
        const ny = q.dx;
        const wx = q.x + nx * lane;
        const wy = q.y + ny * lane;
        const [bx, by] = bendAt(wx, wy, 1);
        const push = side - lane + swingAt(d - (c + 0.5) * pitch);
        out.push({
          line: groupOf(train.route),
          train: train.tripId,
          hx: q.dx,
          hy: q.dy,
          x: wx + bx,
          y: wy + by,
          ox: nx * push,
          oy: ny * push,
          vx: q.dx * p.speed,
          vy: q.dy * p.speed,
          half: pitch / 2 + 1,
          side: (lineMeters * CAR_WIDTH_LINES) / 2,
        });
      }
    }
    return out;
  }

  // Riders in each car, made up once per train and then kept up to date as
  // walkers board and step off.
  private ridersOf({ train, cars }: PlacedTrain): number[] {
    let counts = this.riders.get(train.tripId);
    if (!counts) {
      counts = Array.from({ length: cars }, (_, c) => 1 + (seedOf(`${train.tripId}:${c}`) % 6));
      this.riders.set(train.tripId, counts);
    }
    return counts;
  }

  // The cars of a stopped train, for walkers: middles and seats in meters on
  // the train's side of the line, and the way out to that side.
  private carDoors(p: PlacedTrain, lineMeters: number): CarDoor[] {
    const { placed, d, cars, carMeters, train } = p;
    const offset = sideOf(p, lineMeters);
    const counts = this.ridersOf(p);
    const doors: CarDoor[] = [];
    for (let c = 0; c < cars; c++) {
      const q = pointAt(placed.shape, d - (c + 0.5) * (carMeters + CAR_GAP_METERS));
      const nx = -q.dy;
      const ny = q.dx;
      const x = q.x + nx * offset;
      const y = q.y + ny * offset;
      const spots = riderSpots(
        SEATS,
        carMeters,
        lineMeters * CAR_WIDTH_LINES,
        seedOf(train.tripId) + c,
      );
      const seats = spots.map(([lx, ly]): [number, number] => [
        x + q.dx * lx + nx * ly,
        y + q.dy * lx + ny * ly,
      ]);
      doors.push({ tripId: train.tripId, car: c, x, y, nx, ny, seats, taken: counts[c] ?? 0 });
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
 * curvature, fading away from the train's middle.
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
    return Math.max(-SWING_MAX_METERS, Math.min(SWING_MAX_METERS, raw));
  };
}

// Signed curvature at a point (positive turning left), over 40 meters.
function curvature(shape: Shape, along: number): number {
  const a = pointAt(shape, along - 20);
  const b = pointAt(shape, along + 20);
  const turn = Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy);
  return turn / 40;
}

/** Half a car's width plus a clear gap, as a share of a line width. */
const PASS_SIDE_LINES = CAR_WIDTH_LINES / 2 + 0.3;

/**
 * Where a train runs across its line, in meters right of travel at a line
 * width of `lineMeters`: on the line's middle, or moved to its own right to
 * pass, as on an American road. The two directions travel opposite ways, so
 * the same sign puts them on opposite sides.
 */
export function sideOf(p: PlacedTrain, lineMeters: number): number {
  return laneOffset(p.placed.shape, lineMeters) + p.pass * PASS_SIDE_LINES * lineMeters;
}

/**
 * Eases each train toward its side of the line when a train going the other
 * way on the same line is about to pass it, and back to the middle after.
 */
export function passApart(
  all: PlacedTrain[],
  ease: number,
  groupOf: (route: string) => string = lineOf,
): void {
  const byLine = new Map<string, PlacedTrain[]>();
  for (const p of all) {
    const key = groupOf(p.train.route);
    const list = byLine.get(key);
    if (list) list.push(p);
    else byLine.set(key, [p]);
  }
  for (const list of byLine.values()) {
    const middles = list.map((p) => pointAt(p.placed.shape, p.d - p.length / 2));
    list.forEach((p, i) => {
      let target = 0;
      const m = middles[i];
      list.forEach((q, j) => {
        const n = middles[j];
        if (q.train.direction === p.train.direction || !m || !n) return;
        const gap = Math.hypot(m.x - n.x, m.y - n.y) - (p.length + q.length) / 2;
        const t = Math.max(0, Math.min(1, 1 - gap / PASS_LEAD_METERS));
        target = Math.max(target, t * t * (3 - 2 * t));
      });
      p.pass += (target - p.pass) * ease;
    });
  }
}

// Trains going the same way on one drawn line, even on different routes,
// keep this many meters apart.
const FOLLOW_METERS = 20;

/**
 * Pushes back any train that runs into the one ahead of it on the same
 * drawn line and direction, whatever its route, so no two sit on each other.
 */
export function spaceOut(all: PlacedTrain[], groupOf: (route: string) => string = lineOf): void {
  const byLine = new Map<string, PlacedTrain[]>();
  for (const p of all) {
    const key = `${groupOf(p.train.route)} ${p.train.direction}`;
    const list = byLine.get(key);
    if (list) list.push(p);
    else byLine.set(key, [p]);
  }
  for (const list of byLine.values()) {
    if (list.length < 2) continue;
    for (let round = 0; round < 2; round++) {
      for (const p of list) {
        const head = pointAt(p.placed.shape, p.d);
        for (const q of list) {
          if (q === p) continue;
          // q's head, measured along p's heading from p's head.
          const qh = pointAt(q.placed.shape, q.d);
          const ax = qh.x - head.x;
          const ay = qh.y - head.y;
          const along = ax * head.dx + ay * head.dy;
          const across = Math.abs(ax * -head.dy + ay * head.dx);
          if (across > 15 || along >= 0) continue;
          // q is behind p: its head must stay behind p's tail.
          const need = p.length + FOLLOW_METERS;
          if (-along < need) q.d -= need + along;
        }
      }
    }
  }
}
