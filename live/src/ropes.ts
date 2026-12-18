// The lines as ropes: each track is a string of nodes a few meters apart
// that trains push and pull. A train carries its own line where it is and
// drags lines it crosses; springs bring every node back to where the line
// was drawn, with a little overshoot, so the lines move smoothly, like
// elastic.

import { bendAt, laneOffset, lineOf } from './draw';
import type { Shape } from './geometry';

/** Meters between nodes. */
export const NODE_METERS = 8;
const CELL_METERS = 50;
// Spring back to the drawn line, damping, and pull from the neighbors
// (per second squared), tuned so a bent line settles in about two seconds
// with one soft overshoot.
const SPRING = 5;
const DAMPING = 2.6;
const TENSION = 28;
// How hard a passing car drags a line it crosses toward its own speed (per
// second, where it touches), and how far a line may be pushed, in meters.
const DRAG = 7;
const MAX_OFFSET_METERS = 9;
const STEP_SECONDS = 1 / 60;

export interface Strand {
  /** Lines drawn the same, such as N, Q, R and W: a train carries all of them. */
  line: string;
  route: string;
  /** Node positions as drawn, in meters: track, lane and bends. */
  x: Float32Array;
  y: Float32Array;
  /** Which node each station sits at. */
  stops: [string, number][];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Motion, made when something first moves the strand. */
  motion: Motion | null;
}

interface Motion {
  ox: Float32Array;
  oy: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  fx: Float32Array;
  fy: Float32Array;
  /** How hard cars hold each node to their speed this frame. */
  fd: Float32Array;
  /** Nodes a train holds this frame, and where it holds them. */
  held: Uint8Array;
  tx: Float32Array;
  ty: Float32Array;
}

/** A car pulling on the ropes: where it is and how it moves, in meters. */
export interface Car {
  line: string;
  /** Its train, and the way the train heads, for drawing its outline. */
  train: string;
  hx: number;
  hy: number;
  /** Its middle on the drawn line, without its push. */
  x: number;
  y: number;
  /** Where it holds its own line, as an offset from the drawn line. */
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  /** Half its length and half its width. */
  half: number;
  side: number;
}

export class Ropes {
  readonly strands: Strand[] = [];
  private readonly grid = new Map<number, number[]>();
  private readonly moving = new Set<number>();
  private readonly holding: number[] = [];

  constructor(
    shapes: Iterable<Shape>,
    lineMeters: number,
    private readonly groupOf: (route: string) => string = lineOf,
  ) {
    for (const shape of shapes) this.add(shape, lineMeters);
  }

  /** The node's offset from the drawn line, in meters. */
  offset(strand: Strand, i: number): [number, number] {
    const m = strand.motion;
    return m ? [m.ox[i] ?? 0, m.oy[i] ?? 0] : [0, 0];
  }

  /** Whether a train holds this node this frame (it is not drawn). */
  held(strand: Strand, i: number): boolean {
    return (strand.motion?.held[i] ?? 0) === 1;
  }

  /**
   * Cars hold their own line where they are and drag lines they cross.
   * Call once a frame before `step`.
   */
  pull(cars: Car[]): void {
    for (const packed of this.holding) {
      const m = this.strands[packed >> 20]?.motion;
      if (m) m.held[packed & 0xfffff] = 0;
    }
    this.holding.length = 0;
    for (const car of cars) {
      const reach = car.half + car.side * 2;
      this.near(car.x, car.y, reach, (s, i, strand, distance) => {
        if (strand.line === car.line) {
          if (distance > car.half) return;
          const m = this.wake(s);
          m.held[i] = 1;
          m.tx[i] = car.ox;
          m.ty[i] = car.oy;
          this.holding.push((s << 20) | i);
          return;
        }
        const w = DRAG * (1 - distance / reach);
        const m = this.wake(s);
        m.fx[i] = (m.fx[i] ?? 0) + car.vx * w;
        m.fy[i] = (m.fy[i] ?? 0) + car.vy * w;
        m.fd[i] = (m.fd[i] ?? 0) + w;
      });
    }
  }

  /** Moves every strand that is moving on by `dt` seconds. */
  step(dt: number): void {
    const steps = Math.min(8, Math.max(1, Math.ceil(dt / STEP_SECONDS)));
    const h = dt / steps;
    for (const s of this.moving) {
      const strand = this.strands[s];
      const m = strand?.motion;
      if (!strand || !m) continue;
      for (let k = 0; k < steps; k++) settle(m, h);
      m.fx.fill(0);
      m.fy.fill(0);
      m.fd.fill(0);
      if (still(m)) {
        strand.motion = null;
        this.moving.delete(s);
      }
    }
  }

  /** Strands with any node in the box, in meters. */
  *within(minX: number, minY: number, maxX: number, maxY: number): Generator<Strand> {
    for (const s of this.strands) {
      if (s.maxX >= minX && s.minX <= maxX && s.maxY >= minY && s.minY <= maxY) yield s;
    }
  }

  private wake(s: number): Motion {
    const strand = this.strands[s];
    if (!strand) throw new Error(`no strand ${s}`);
    if (!strand.motion) {
      const n = strand.x.length;
      const f = (): Float32Array => new Float32Array(n);
      strand.motion = {
        ox: f(),
        oy: f(),
        vx: f(),
        vy: f(),
        fx: f(),
        fy: f(),
        fd: f(),
        held: new Uint8Array(n),
        tx: f(),
        ty: f(),
      };
    }
    this.moving.add(s);
    return strand.motion;
  }

  private near(
    x: number,
    y: number,
    reach: number,
    visit: (s: number, i: number, strand: Strand, distance: number) => void,
  ): void {
    const c0 = Math.floor((x - reach) / CELL_METERS);
    const c1 = Math.floor((x + reach) / CELL_METERS);
    const r0 = Math.floor((y - reach) / CELL_METERS);
    const r1 = Math.floor((y + reach) / CELL_METERS);
    for (let c = c0; c <= c1; c++) {
      for (let r = r0; r <= r1; r++) {
        for (const packed of this.grid.get(cellKey(c, r)) ?? []) {
          const s = packed >> 20;
          const i = packed & 0xfffff;
          const strand = this.strands[s];
          if (!strand) continue;
          const distance = Math.hypot((strand.x[i] ?? 0) - x, (strand.y[i] ?? 0) - y);
          if (distance < reach) visit(s, i, strand, distance);
        }
      }
    }
  }

  // Resamples a shape every NODE_METERS, in its lane and bends.
  private add(shape: Shape, lineMeters: number): void {
    const { xs, ys } = shape;
    const lane = laneOffset(shape, lineMeters);
    const px: number[] = [];
    const py: number[] = [];
    const along: number[] = [];
    let total = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      const ax = xs[i] ?? 0;
      const ay = ys[i] ?? 0;
      const bx = xs[i + 1] ?? 0;
      const by = ys[i + 1] ?? 0;
      const length = Math.hypot(bx - ax, by - ay);
      if (!length) continue;
      const dx = (bx - ax) / length;
      const dy = (by - ay) / length;
      let t = px.length ? NODE_METERS - (total - (along[along.length - 1] ?? 0)) : 0;
      for (; t < length; t += NODE_METERS) {
        const wx = ax + dx * t - dy * lane;
        const wy = ay + dy * t + dx * lane;
        const [bendX, bendY] = bendAt(wx, wy, 1);
        px.push(wx + bendX);
        py.push(wy + bendY);
        along.push(total + t);
      }
      total += length;
    }
    if (px.length < 2) return;
    const s = this.strands.length;
    const strand: Strand = {
      line: this.groupOf(shape.route),
      route: shape.route,
      x: Float32Array.from(px),
      y: Float32Array.from(py),
      stops: shape.stops.map(([id, d]): [string, number] => [
        id,
        Math.min(px.length - 1, Math.round(d / NODE_METERS)),
      ]),
      minX: Math.min(...px),
      minY: Math.min(...py),
      maxX: Math.max(...px),
      maxY: Math.max(...py),
      motion: null,
    };
    this.strands.push(strand);
    px.forEach((x, i) => {
      const key = cellKey(Math.floor(x / CELL_METERS), Math.floor((py[i] ?? 0) / CELL_METERS));
      const list = this.grid.get(key);
      if (list) list.push((s << 20) | i);
      else this.grid.set(key, [(s << 20) | i]);
    });
  }
}

function cellKey(c: number, r: number): number {
  return (c + 4096) * 8192 + (r + 4096);
}

// One small step of the springs: held nodes go where their train holds
// them; the rest spring back, follow their neighbors and feel the drag.
function settle(m: Motion, h: number): void {
  const { ox, oy, vx, vy, fx, fy, fd, held, tx, ty } = m;
  const n = ox.length;
  for (let i = 0; i < n; i++) {
    if (held[i]) {
      vx[i] = ((tx[i] ?? 0) - (ox[i] ?? 0)) / h;
      vy[i] = ((ty[i] ?? 0) - (oy[i] ?? 0)) / h;
      continue;
    }
    const x = ox[i] ?? 0;
    const y = oy[i] ?? 0;
    const lx = ox[i > 0 ? i - 1 : i] ?? 0;
    const rx = ox[i < n - 1 ? i + 1 : i] ?? 0;
    const ly = oy[i > 0 ? i - 1 : i] ?? 0;
    const ry = oy[i < n - 1 ? i + 1 : i] ?? 0;
    // A car's drag pulls the node toward the car's speed: fx - fd * v.
    const drag = fd[i] ?? 0;
    const ax =
      -SPRING * x - (DAMPING + drag) * (vx[i] ?? 0) + TENSION * (lx + rx - 2 * x) + (fx[i] ?? 0);
    const ay =
      -SPRING * y - (DAMPING + drag) * (vy[i] ?? 0) + TENSION * (ly + ry - 2 * y) + (fy[i] ?? 0);
    vx[i] = (vx[i] ?? 0) + ax * h;
    vy[i] = (vy[i] ?? 0) + ay * h;
  }
  for (let i = 0; i < n; i++) {
    let x = (ox[i] ?? 0) + (vx[i] ?? 0) * h;
    let y = (oy[i] ?? 0) + (vy[i] ?? 0) * h;
    const length = Math.hypot(x, y);
    if (length > MAX_OFFSET_METERS) {
      x *= MAX_OFFSET_METERS / length;
      y *= MAX_OFFSET_METERS / length;
      vx[i] = 0;
      vy[i] = 0;
    }
    ox[i] = x;
    oy[i] = y;
  }
}

function still(m: Motion): boolean {
  for (let i = 0; i < m.ox.length; i++) {
    if (m.held[i]) return false;
    if (Math.abs(m.ox[i] ?? 0) + Math.abs(m.oy[i] ?? 0) > 0.02) return false;
    if (Math.abs(m.vx[i] ?? 0) + Math.abs(m.vy[i] ?? 0) > 0.02) return false;
  }
  return true;
}
