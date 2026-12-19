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
}

interface Body {
  xs: number[];
  ys: number[];
  cells: number[];
  // Its bounds, grown by the reach.
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Every train's body, on its own track, in a grid. Two trains touch where a
 * point of one comes within `reach` meters of the other's middle line: a
 * little under a car's width, so trains on tracks side by side, which are
 * drawn apart, never hold each other up.
 */
export class Spacing {
  private readonly bodies = new Map<Mover, Body>();
  private readonly grid = new Map<number, Set<Mover>>();

  constructor(private readonly reach: number) {}

  /** Puts a train's body where it is now. */
  place(m: Mover): void {
    this.remove(m);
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
    const cells = new Set<number>();
    const pad = this.reach + GAP_METERS;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] ?? 0;
      const y = ys[i] ?? 0;
      for (const cx of [cellOf(x - pad), cellOf(x + pad)]) {
        for (const cy of [cellOf(y - pad), cellOf(y + pad)]) cells.add(cellKey(cx, cy));
      }
    }
    for (const key of cells) {
      let set = this.grid.get(key);
      if (!set) this.grid.set(key, (set = new Set()));
      set.add(m);
    }
    this.bodies.set(m, {
      xs,
      ys,
      cells: [...cells],
      minX: Math.min(...xs) - this.reach,
      minY: Math.min(...ys) - this.reach,
      maxX: Math.max(...xs) + this.reach,
      maxY: Math.max(...ys) + this.reach,
    });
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

  /** Whether `m`'s whole body, with its front at `d`, is clear. */
  clearAt(m: Mover, d: number): boolean {
    const back = Math.max(0, d - m.length);
    for (let along = d; along >= back; along -= BODY_STEP_METERS) {
      if (this.blocked(m, along)) return false;
    }
    return true;
  }

  // Whether the point of `m`'s track at `along` is within reach of another
  // train's body.
  private blocked(m: Mover, along: number): boolean {
    const [x, y] = trackPoint(m, along);
    const near = this.grid.get(cellKey(cellOf(x), cellOf(y)));
    if (!near) return false;
    const reach = this.reach;
    for (const other of near) {
      if (other === m) continue;
      const body = this.bodies.get(other);
      if (!body) continue;
      if (x < body.minX || x > body.maxX || y < body.minY || y > body.maxY) continue;
      const { xs, ys } = body;
      if (xs.length === 1 && Math.hypot(x - (xs[0] ?? 0), y - (ys[0] ?? 0)) < reach) return true;
      for (let i = 1; i < xs.length; i++) {
        if (segmentDistance(x, y, xs[i - 1] ?? 0, ys[i - 1] ?? 0, xs[i] ?? 0, ys[i] ?? 0) < reach) {
          return true;
        }
      }
    }
    return false;
  }
}

function trackPoint(m: Mover, along: number): [number, number] {
  const q = pointAt(m.shape, along);
  return [q.x - q.dy * m.side, q.y + q.dx * m.side];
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
