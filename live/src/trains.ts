// The trains: where each one is drawn this frame, the riders in its cars,
// and which ones stand at a station with their doors open.

import { addBlob, addCar, bendAt, laneOffset, riderSpots, seedOf, trainOffset } from './draw';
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
// Cars are drawn this many line widths wide: wider than the line, as in a
// drawing, and a train is one solid body over it, so no line shows through.
export const CAR_WIDTH_LINES = 1.3;
// Riders a car can show; riderSpots has this many seats.
const SEATS = 8;
// How far a train's momentum swings its line out on a curve: meters of
// swing per (meter a second)² of speed times curvature (one over the
// curve's radius in meters), at most SWING_MAX_METERS.
const SWING_PER_FORCE = 9;
const SWING_MAX_METERS = 7;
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
  placed: PlacedTrain[] = [];
  /** Station id to the cars of the train standing there. */
  doors = new Map<string, CarDoor[]>();
  private readonly shown = new Map<
    string,
    { shapeId: string; d: number; speed: number; swing: number }
  >();
  private readonly stoodAt = new Map<string, string | null>();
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
      if (last?.shapeId === placed.shape.id && Math.abs(last.d - d) < 2500) {
        d = last.d + (d - last.d) * ease;
        const step = dt > 0 ? (d - last.d) / dt : 0;
        speed = last.speed + (step - last.speed) * Math.min(1, dt * SWING_EASE);
        swing = last.swing + (speed * speed - last.swing) * Math.min(1, dt * SWING_EASE);
      }
      const [cars, carMeters] = trainSize(train.route);
      const length = cars * (carMeters + CAR_GAP_METERS);
      all.push({ train, placed, d, cars, carMeters, length, stopped: false, speed, swing });
    }
    const byShape = new Map<string, PlacedTrain[]>();
    for (const p of all) {
      const list = byShape.get(p.placed.shape.id);
      if (list) list.push(p);
      else byShape.set(p.placed.shape.id, [p]);
    }
    for (const list of byShape.values()) {
      list.sort((a, b) => b.d - a.d);
      for (let i = 1; i < list.length; i++) {
        const ahead = list[i - 1];
        const p = list[i];
        if (ahead && p) p.d = Math.min(p.d, ahead.d - ahead.length - 20);
      }
    }
    this.shown.clear();
    this.doors = new Map();
    for (const p of all) {
      this.shown.set(p.train.tripId, {
        shapeId: p.placed.shape.id,
        d: p.d,
        speed: p.speed,
        swing: p.swing,
      });
      p.stopped = p.placed.stoppedAt !== null && Math.abs(p.d - p.placed.d) < 5;
      if (p.stopped && p.placed.stoppedAt !== null) {
        this.doors.set(p.placed.stoppedAt, this.carDoors(p, lineMeters));
      }
    }
    for (const id of this.riders.keys()) if (!this.shown.has(id)) this.riders.delete(id);
    this.placed = all;
  }

  /**
   * When a train has just stopped, a few of its riders step off and walk
   * away; when it was already standing there, nothing changes.
   */
  letOff(crowd: Crowd | null): void {
    for (const p of this.placed) {
      const station = p.stopped ? p.placed.stoppedAt : null;
      const before = this.stoodAt.get(p.train.tripId);
      this.stoodAt.set(p.train.tripId, station);
      if (!crowd || station === null || before === station) continue;
      const doors = this.doors.get(station);
      const counts = this.ridersOf(p);
      if (!doors) continue;
      let leaving = 1 + (seedOf(p.train.tripId + station) % 4);
      for (let tries = 0; leaving > 0 && tries < 12 && !crowd.full; tries++) {
        const car = Math.floor(Math.random() * counts.length);
        const door = doors[car];
        const count = counts[car] ?? 0;
        if (!door || count === 0) continue;
        counts[car] = count - 1;
        crowd.stepOff(door, count - 1);
        leaving--;
      }
    }
    for (const id of this.stoodAt.keys()) if (!this.shown.has(id)) this.stoodAt.delete(id);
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
    const byColor = new Map<string, [number, number, number, number, number][]>();
    // Each train's spine, front to back, to fill the gaps between its cars.
    const bodies = new Map<string, [number, number][][]>();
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
      const offset = trainOffset(shape, layerWidth) / layerView.scale;
      const look = lookOf(train.route);
      const color = look.car;
      const swingAt = swingOf(p);
      // The train is the line where it is: its stretch of line is redrawn
      // swung out by its momentum, and the train rides on that.
      this.carryLine(ctx, view, stroke, p, swingAt, look.marker);
      let list = byColor.get(color);
      if (!list) byColor.set(color, (list = []));
      let spines = bodies.get(color);
      if (!spines) bodies.set(color, (spines = []));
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
      // The spine runs from the front of the first car to the back of the
      // last, through the gaps, so the train is one body.
      const spine: [number, number][] = [];
      const inset = whole ? 0 : CAR_GAP_METERS / 2 + carMeters * 0.3;
      const steps = whole ? 6 : count * 2;
      for (let i = 0; i <= steps; i++)
        spine.push(onStroke(d - inset - ((length - 2 * inset) * i) / steps));
      spines.push(spine);
      for (let c = 0; c < pieces; c++) {
        const center = d - (c + 0.5) * pitch;
        const [x, y] = onStroke(center);
        if (x < -60 || y < -60 || x > view.width + 60 || y > view.height + 60) continue;
        // Each car is a rigid box laid along the stroke between its ends.
        const [fx, fy] = onStroke(center + pitch / 2);
        const [bx, by] = onStroke(center - pitch / 2);
        const angle = Math.atan2(fy - by, fx - bx);
        list.push([x, y, pieceLength, angle, seed + c * 31]);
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
      // The body first: a thick stroke along each spine, a little narrower
      // than the cars so their rounded outlines still read.
      ctx.strokeStyle = color;
      ctx.lineWidth = carWidth * 0.86;
      ctx.beginPath();
      for (const spine of bodies.get(color) ?? []) {
        spine.forEach(([x, y], i) => {
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        });
      }
      ctx.stroke();
      // Then the cars, with a faint ink seam between them.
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

  // Erases the train's stretch of line from the drawing on screen and draws
  // it again swung out by the train's momentum. The swing fades to nothing
  // at both ends, so the redrawn stretch meets the rest of the line.
  private carryLine(
    ctx: CanvasRenderingContext2D,
    view: View,
    stroke: Stroke,
    p: PlacedTrain,
    swingAt: (along: number) => number,
    marker: string,
  ): void {
    const { layerView, layerWidth } = stroke;
    const k = view.scale / layerView.scale;
    const { shape } = p.placed;
    const reach = swingReach(p);
    const middle = p.d - p.length / 2;
    const from = middle + reach * 2.2;
    const to = middle - reach * 2.2;
    let most = 0;
    const steps = 28;
    const original: [number, number][] = [];
    const swung: [number, number][] = [];
    const lane = laneOffset(shape, layerWidth) / layerView.scale;
    for (let i = 0; i <= steps; i++) {
      const along = from + ((to - from) * i) / steps;
      const q = pointAt(shape, along);
      const swing = swingAt(along);
      most = Math.max(most, Math.abs(swing));
      for (const [list, out] of [
        [original, lane],
        [swung, lane + swing],
      ] as const) {
        const wx = q.x - q.dy * out;
        const wy = q.y + q.dx * out;
        const [dx, dy] = bendAt(wx, wy, layerView.scale);
        list.push([view.x(wx) + dx * k, view.y(wy) + dy * k]);
      }
    }
    // Too small to see: leave the line as drawn.
    if (most * view.scale < 0.6) return;
    const width = layerWidth * k;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = width * 1.25;
    tracePath(ctx, original);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = marker;
    ctx.lineWidth = width;
    tracePath(ctx, swung);
    ctx.stroke();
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
    const offset = trainOffset(placed.shape, lineMeters);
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

function tracePath(ctx: CanvasRenderingContext2D, points: [number, number][]): void {
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
}

// How far along the line a train's swing spreads either side of its middle.
function swingReach(p: PlacedTrain): number {
  return Math.max(60, p.length * 0.7);
}

/**
 * The sideways swing of a train's line at each point along its shape, in
 * meters to the left of travel: outward on curves, by speed squared times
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
