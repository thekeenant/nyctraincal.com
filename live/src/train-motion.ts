// How a train moves on its track: where it runs across its line, how its
// line swings out on curves, how it drives toward where the MTA has it,
// how it keeps behind the train ahead, and where its coupled cars fall.

import { bendAt, trackOffset } from './draw';
import { pointAt, type Placed, type Shape } from './geometry';
import type { LiveTrain } from './trains-api';

export const CAR_GAP_METERS = 1;

// Cars are drawn this many line widths wide: about twice the line, as in
// the drawing the map follows. A train sits on its line and replaces that
// stretch of it.
export const CAR_WIDTH_LINES = 1.7;

// How far a train's momentum swings its line out on a curve: meters of
// swing per (meter a second)² of speed times curvature (one over the
// curve's radius in meters), at most SWING_MAX_METERS.
const SWING_PER_FORCE = 9;
const SWING_MAX_METERS = 4;
// How fast the swing follows a change in speed, per second: the line eases
// out and back instead of jumping.
export const SWING_EASE = 1.5;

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
  /** At the end of its run or no longer listed: fading out, from 1 to 0. */
  leaving?: boolean;
}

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
export const MAX_SPEED = 25;
const ACCEL = 2.5;
export const BRAKE = 2;
const HARD_BRAKE = 6;
const FOLLOW_RATE = 0.3;
export const EST_EASE = 0.7;
export const SNAP_METERS = 5000;
// A train far behind its estimate hurries to catch up: its top speed and
// how hard it speeds up and brakes grow with the gap (per meter of gap),
// up to CATCH_MAX_SPEED, about a fast express's top speed, so it never
// visibly flashes ahead, then ease back to normal as it closes in.
const CATCH_SPEED_PER_METER = 0.15;
const CATCH_MAX_SPEED = 40;
const CATCH_ACCEL_PER_METER = 0.02;

// A train placed afresh fades in over this many seconds.
export const APPEAR_SECONDS = 0.6;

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

/**
 * Where the front of a train `length` long stands when it stops at the
 * station `station` meters along `shape`: half the train past the
 * station, so the train is centered on the platform, but never so the
 * train runs off either end of its track.
 */
export function frontAt(shape: Shape, station: number, length: number): number {
  const first = Math.min(length, shape.length);
  return Math.max(first, Math.min(shape.length, station + length / 2));
}
