// Where walkers may stand and walk: every track of every line is a wall,
// and each train's platform runs along the outside of its track, on the
// right of its travel, so people wait on the side their train pulls in on.

import { bendAt, trackOffset, TRACK_HALF_LINES } from './draw';
import { pointAt, type Shape } from './geometry';
import { trackPath } from './ropes';

// Room between a car's side and the platform edge, in meters.
const EDGE_METERS = 0.6;
// A platform runs this far back from where a train's head stops, as long
// as a train; its crowd stands along it, this deep from the tracks' edge.
const PLATFORM_METERS = 165;
const PLATFORM_DEPTH_METERS = 9;
// How far either way of a stop a footbridge's landing is looked for.
const LANDING_SEARCH_METERS = 250;
const WALL_STEP_METERS = 4;
const CELL_METERS = 50;

/** One car of a stopped train: middle, heading, half width, seats. */
export interface CarDoor {
  tripId: string;
  car: number;
  x: number;
  y: number;
  hx: number;
  hy: number;
  half: number;
  seats: [number, number][];
  /** Which seats are taken: bit k is seat k. */
  used: number;
}

// One stretch of wall: a piece of track and how near a walker may come.
interface Wall {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  clear: number;
}

export class Platforms {
  private readonly grid = new Map<number, Wall[]>();
  // Half a car's width plus the gap to the platform edge.
  private readonly carClear: number;

  /**
   * `shapes` are the drawn track, `lineMeters` a line's width and
   * `carMeters` a car's width. Each line's two tracks are walls as wide as
   * its cars, and so is the gap between them.
   */
  constructor(
    shapes: Iterable<Shape>,
    private readonly lineMeters: number,
    carMeters: number,
  ) {
    this.carClear = carMeters / 2 + EDGE_METERS;
    const half = TRACK_HALF_LINES * lineMeters;
    for (const shape of shapes) {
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

  /**
   * A place to wait for a train of `shape` standing `d` meters along it:
   * on the platform outside its track, on the right of its travel, along
   * where its cars will stand, and in a straight walk of the edge there. Null where that side has no clear ground.
   */
  spotFor(shape: Shape, d: number, random: () => number): [number, number] | null {
    for (let tries = 0; tries < 8; tries++) {
      const along = d - random() * PLATFORM_METERS;
      // The edge where a car's door will be, right there.
      const edge = this.trackSide(shape, along, this.carClear + 0.4);
      if (!edge) continue;
      const ground = this.firstClear(shape, along);
      if (ground === null) continue;
      const spot = this.trackSide(
        shape,
        along,
        ground + 0.8 + random() ** 1.6 * PLATFORM_DEPTH_METERS,
      );
      if (spot && this.clearPath(spot[0], spot[1], edge[0], edge[1])) return spot;
    }
    return null;
  }

  /**
   * Where a footbridge from `from` lands on the platform beside `shape`'s
   * track near `d`: straight across, at the point of the track nearest
   * `from`, or within a few meters of it if that is not clear ground.
   */
  landing(shape: Shape, d: number, from: [number, number]): [number, number] | null {
    let best = d;
    let bestDistance = Infinity;
    for (let along = d - LANDING_SEARCH_METERS; along <= d + LANDING_SEARCH_METERS; along += 2) {
      const q = pointAt(shape, along);
      const distance = Math.hypot(q.x - from[0], q.y - from[1]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = along;
      }
    }
    for (const shift of [0, 4, -4, 8, -8, 12, -12, 16, -16, 20, -20]) {
      const along = best + shift;
      const ground = this.firstClear(shape, along);
      const spot = ground === null ? null : this.trackSide(shape, along, ground + 0.8);
      if (spot) return spot;
    }
    return null;
  }

  /** The platform edge beside a car's middle door, on its right: off its track. */
  edgeOf(door: CarDoor): [number, number] {
    const out = this.carClear + 0.4;
    return [door.x - door.hy * out, door.y + door.hx * out];
  }

  /** A point `distance` along the platform from `spot`, walkable from it. */
  alongFrom(
    spot: [number, number],
    distance: number,
    random: () => number,
  ): [number, number] | null {
    const wall = this.nearestWall(spot[0], spot[1]);
    if (!wall) return null;
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const ux = (wall.bx - wall.ax) / length;
    const uy = (wall.by - wall.ay) / length;
    for (const sign of random() < 0.5 ? [1, -1] : [-1, 1]) {
      const x = spot[0] + ux * sign * distance;
      const y = spot[1] + uy * sign * distance;
      if (this.clearPath(spot[0], spot[1], x, y)) return [x, y];
    }
    return null;
  }

  /** The way straight out from the nearest track, as an angle, if one is near. */
  awayFrom(x: number, y: number): number | null {
    const wall = this.nearestWall(x, y);
    if (!wall) return null;
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) || 1;
    const nx = -(wall.by - wall.ay) / length;
    const ny = (wall.bx - wall.ax) / length;
    const side = Math.sign((x - wall.ax) * nx + (y - wall.ay) * ny) || 1;
    return Math.atan2(ny * side, nx * side);
  }

  /** The nearest clear point a little out from the wall at (x, y), if any. */
  slideOff(x: number, y: number): [number, number] | null {
    const angle = this.awayFrom(x, y);
    if (angle === null) return null;
    for (let out = 0.2; out <= 2; out += 0.2) {
      const px = x + Math.cos(angle) * out;
      const py = y + Math.sin(angle) * out;
      if (!this.blocked(px, py)) return [px, py];
    }
    return null;
  }

  // A point `out` meters right of a shape's travel from its lane, `along`
  // meters along it, bent as the lines are; null if it is on a wall.
  private trackSide(shape: Shape, along: number, out: number): [number, number] | null {
    const q = pointAt(shape, along);
    const off = trackOffset(shape, this.lineMeters) + out;
    const wx = q.x - q.dy * off;
    const wy = q.y + q.dx * off;
    const [bx, by] = bendAt(wx, wy, 1);
    const x = wx + bx;
    const y = wy + by;
    return this.blocked(x, y) ? null : [x, y];
  }

  // How far right of a shape's track the platform's clear ground starts.
  private firstClear(shape: Shape, along: number): number | null {
    for (let out = this.carClear; out < 40; out += 0.5) {
      if (this.trackSide(shape, along, out)) return out;
    }
    return null;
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

function cell(meters: number): number {
  return Math.floor(meters / CELL_METERS);
}

function cellKey(c: number, r: number): number {
  return (c + 65536) * 131072 + (r + 65536);
}
