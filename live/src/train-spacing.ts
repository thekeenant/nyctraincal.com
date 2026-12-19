// Keeps trains from ever running into each other, by construction: a
// train's body only grows at its front, so if no front ever moves into
// another train's body, no two bodies can come to overlap. Every move a
// train makes is checked here, whatever its route, track or speed; a train
// placed afresh is put only where its whole body is clear.

import { pointAt, type Shape } from './geometry';

// Bodies are kept as points this far apart along their track, and a moving
// front is checked this often, in meters.
const BODY_STEP_METERS = 4;
const SWEEP_STEP_METERS = 2;
// The grid's cells, in meters.
const CELL_METERS = 40;
// Cars are coupled by straight distance, so on a curve a train's drawn tail
// reaches a little further back along its track than its length: its body
// is kept this much longer, and a car longer still.
const TAIL_SLACK = 1.06;
// A front counts as closing in on a train when a meter on brings it this
// much nearer.
const CLOSING_METERS = 0.01;
// Two tracks this near parallel (the cosine of the angle between them) run
// alongside.
const PARALLEL_COS = 0.9;
// A front stops this far short of another train.
const GAP_METERS = 3;

/** What the spacing needs to know of a train. */
export interface Mover {
  shape: Shape;
  /** Meters along the shape of its front. */
  d: number;
  length: number;
  /** Meters right of the shape's line where it runs: its own track. */
  side: number;
  /** The line it runs on, whose trains share tracks. */
  line: string;
  /** How far it swings further right on curves at a point, if it does. */
  swing?: (along: number) => number;
  /**
   * Which train it is and everything but `d` its body's shape depends on:
   * a train with the same key and front as when last laid down keeps its
   * body, so standing trains cost nothing to place again.
   */
  memo?: { id: string; key: string };
}

/** Train bodies kept from frame to frame, by train. */
export type BodyMemo = Map<string, { key: string; d: number; body: Body }>;

export interface Body {
  line: string;
  xs: number[];
  ys: number[];
  cells: number[];
  // Its bounds, grown by the reach.
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Every train's body, on its own track, in a grid. */
export class Spacing {
  private readonly bodies = new Map<Mover, Body>();
  private readonly grid = new Map<number, Set<Mover>>();

  /**
   * `reach`: how near a train may come to another of its line across its
   * way, enough for two cars' corners meeting at an angle. `overlap`: how
   * far to the side of one on a near-parallel track it must stay, a little
   * under a car's width.
   */
  constructor(
    private readonly reach: number,
    private readonly overlap: number,
    private readonly memo: BodyMemo = new Map(),
  ) {}

  /** Puts a train's body where it is now. */
  place(m: Mover): void {
    this.remove(m);
    const body = this.bodyOf(m);
    for (const key of body.cells) {
      let set = this.grid.get(key);
      if (!set) this.grid.set(key, (set = new Set()));
      set.add(m);
    }
    this.bodies.set(m, body);
  }

  // A train's body where it is: kept from last frame if it has not moved.
  private bodyOf(m: Mover): Body {
    const { memo } = m;
    const kept = memo ? this.memo.get(memo.id) : undefined;
    if (memo && kept?.key === memo.key && kept.d === m.d) return kept.body;
    const { xs, ys } = trace(m);
    const cells = new Set<number>();
    const pad = this.reach + GAP_METERS;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] ?? 0;
      const y = ys[i] ?? 0;
      for (const cx of [cellOf(x - pad), cellOf(x + pad)]) {
        for (const cy of [cellOf(y - pad), cellOf(y + pad)]) cells.add(cellKey(cx, cy));
      }
    }
    const body: Body = {
      line: m.line,
      xs,
      ys,
      cells: [...cells],
      minX: Math.min(...xs) - this.reach,
      minY: Math.min(...ys) - this.reach,
      maxX: Math.max(...xs) + this.reach,
      maxY: Math.max(...ys) + this.reach,
    };
    if (memo) this.memo.set(memo.id, { key: memo.key, d: m.d, body });
    return body;
  }

  /** Takes a train off: it left the map. */
  remove(m: Mover): void {
    const body = this.bodies.get(m);
    if (!body) return;
    for (const key of body.cells) this.grid.get(key)?.delete(m);
    this.bodies.delete(m);
  }

  /**
   * How far `m`'s front may go, from `from` toward `to`, without coming
   * within reach of another train: `to` if the way is clear, else the last
   * clear spot short of the first that is not, and never less than `from`.
   */
  room(m: Mover, from: number, to: number, step = SWEEP_STEP_METERS): number {
    if (to <= from) return from;
    const steps = Math.ceil((to - from) / step);
    for (let k = 1; k <= steps; k++) {
      const along = Math.min(to, from + k * step);
      // Short of the end of the track there is nothing to run into.
      if (along > m.shape.length) return Math.min(to, m.shape.length);
      if (this.blocked(m, along)) {
        return Math.max(from, along - step - GAP_METERS);
      }
    }
    return to;
  }

  /** Whether `m`'s whole body, with its front at `d`, is clear of others. */
  clearAt(m: Mover, d: number): boolean {
    const back = Math.max(0, d - m.length * TAIL_SLACK - BODY_STEP_METERS);
    for (let along = d + GAP_METERS; along >= back; along -= BODY_STEP_METERS) {
      if (this.overlaps(m, along)) return false;
    }
    return true;
  }

  // Whether `m`'s front, coming to `along`, runs into another train: it
  // comes near enough to touch it and closer than a meter before, so it is
  // stopped before any part of it can overlap another.
  private blocked(m: Mover, along: number): boolean {
    const [x, y] = trackPoint(m, along);
    const [px, py] = trackPoint(m, along - 1);
    for (const body of this.bodiesNear(m, x, y)) {
      const near = nearestOn(body, x, y);
      if (!this.touches(m, body, near, x, y, px, py)) continue;
      if (near.distance < distanceTo(body, px, py) - CLOSING_METERS) return true;
    }
    return false;
  }

  // Whether the point of `m`'s track at `along` would touch another body.
  private overlaps(m: Mover, along: number): boolean {
    const [x, y] = trackPoint(m, along);
    const [px, py] = trackPoint(m, along - 1);
    for (const body of this.bodiesNear(m, x, y)) {
      if (this.touches(m, body, nearestOn(body, x, y), x, y, px, py)) return true;
    }
    return false;
  }

  // Whether a train at (x, y), running from (px, py), touches a body: on a
  // near-parallel track, when it is less than a car's width to the side,
  // however far ahead; across, within reach of its corners. Two lines whose
  // tracks cross at an angle run at different levels, as in the city: a
  // train passes over or under another line's train there, the upper one
  // covering it, and is never held up by it.
  private touches(
    m: Mover,
    body: Body,
    near: Nearest,
    x: number,
    y: number,
    px: number,
    py: number,
  ): boolean {
    if (near.distance >= this.reach) return false;
    const hx = x - px;
    const hy = y - py;
    const heading = Math.hypot(hx, hy) || 1;
    const parallel = Math.abs((hx * near.ux + hy * near.uy) / heading) > PARALLEL_COS;
    if (parallel) {
      const aside = Math.abs((x - near.x) * -near.uy + (y - near.y) * near.ux);
      return aside < this.overlap;
    }
    return body.line === m.line;
  }

  // The other bodies whose bounds a point is within.
  private *bodiesNear(m: Mover, x: number, y: number): Generator<Body> {
    const near = this.grid.get(cellKey(cellOf(x), cellOf(y)));
    if (!near) return;
    for (const other of near) {
      if (other === m) continue;
      const body = this.bodies.get(other);
      if (!body) continue;
      if (x < body.minX || x > body.maxX || y < body.minY || y > body.maxY) continue;
      yield body;
    }
  }
}

// The points down the middle of a train's body, front to back.
function trace(m: Mover): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const back = Math.max(0, m.d - m.length * TAIL_SLACK - BODY_STEP_METERS);
  for (let along = m.d; ; along -= BODY_STEP_METERS) {
    const at = Math.max(back, along);
    const [x, y] = trackPoint(m, at);
    xs.push(x);
    ys.push(y);
    if (at <= back) break;
  }
  return { xs, ys };
}

function trackPoint(m: Mover, along: number): [number, number] {
  const q = pointAt(m.shape, along);
  const off = m.side + (m.swing?.(along) ?? 0);
  return [q.x - q.dy * off, q.y + q.dx * off];
}

// The nearest point of a body's middle line to a point, how far it is, and
// the way the body runs there.
interface Nearest {
  x: number;
  y: number;
  distance: number;
  ux: number;
  uy: number;
}

function nearestOn(body: Body, x: number, y: number): Nearest {
  const { xs, ys } = body;
  let best = { x: xs[0] ?? 0, y: ys[0] ?? 0, distance: Infinity, ux: 1, uy: 0 };
  for (let i = 1; i < xs.length; i++) {
    const ax = xs[i - 1] ?? 0;
    const ay = ys[i - 1] ?? 0;
    const dx = (xs[i] ?? 0) - ax;
    const dy = (ys[i] ?? 0) - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
    const nx = ax + dx * t;
    const ny = ay + dy * t;
    const distance = Math.hypot(x - nx, y - ny);
    if (distance < best.distance) {
      const length = Math.sqrt(length2) || 1;
      best = { x: nx, y: ny, distance, ux: dx / length, uy: dy / length };
    }
  }
  if (xs.length === 1) best.distance = Math.hypot(x - best.x, y - best.y);
  return best;
}

// The nearest a point comes to a body's middle line.
function distanceTo(body: Body, x: number, y: number): number {
  const { xs, ys } = body;
  if (xs.length === 1) return Math.hypot(x - (xs[0] ?? 0), y - (ys[0] ?? 0));
  let best = Infinity;
  for (let i = 1; i < xs.length; i++) {
    best = Math.min(
      best,
      segmentDistance(x, y, xs[i - 1] ?? 0, ys[i - 1] ?? 0, xs[i] ?? 0, ys[i] ?? 0),
    );
  }
  return best;
}

function segmentDistance(
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
  return Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
}

function cellOf(v: number): number {
  return Math.floor(v / CELL_METERS);
}

function cellKey(cx: number, cy: number): number {
  return cx * 100003 + cy;
}
