// Trains' hitboxes: unseen boxes around each car. Lines that meet one stop
// short of it, each piece ending in a round marker tip just outside, so a
// line goes under a train with a soft end on each side instead of a cut.

/** A box in meters: its middle, the way its length runs, half its size. */
export interface Box {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  halfLength: number;
  halfWidth: number;
}

const CELL_METERS = 40;
const WHOLE: [number, number][] = [[0, 1]];

export class Hitboxes {
  private readonly grid = new Map<number, Box[]>();

  constructor(boxes: Iterable<Box>) {
    for (const box of boxes) {
      const reach = box.halfLength + box.halfWidth;
      const c0 = Math.floor((box.cx - reach) / CELL_METERS);
      const c1 = Math.floor((box.cx + reach) / CELL_METERS);
      const r0 = Math.floor((box.cy - reach) / CELL_METERS);
      const r1 = Math.floor((box.cy + reach) / CELL_METERS);
      for (let c = c0; c <= c1; c++) {
        for (let r = r0; r <= r1; r++) {
          const key = cellKey(c, r);
          const list = this.grid.get(key);
          if (list) list.push(box);
          else this.grid.set(key, [box]);
        }
      }
    }
  }

  /** Whether a point is inside any box. */
  contains(x: number, y: number): boolean {
    for (const box of this.grid.get(cellKey(cellOf(x), cellOf(y))) ?? []) {
      const dx = x - box.cx;
      const dy = y - box.cy;
      const u = dx * box.ux + dy * box.uy;
      const v = -dx * box.uy + dy * box.ux;
      if (Math.abs(u) <= box.halfLength && Math.abs(v) <= box.halfWidth) return true;
    }
    return false;
  }

  /**
   * The parts of the segment from a to b outside every box, as [from, to]
   * fractions of the way along it, in order.
   */
  outside(ax: number, ay: number, bx: number, by: number): [number, number][] {
    const c0 = cellOf(Math.min(ax, bx));
    const c1 = cellOf(Math.max(ax, bx));
    const r0 = cellOf(Math.min(ay, by));
    const r1 = cellOf(Math.max(ay, by));
    let near: Set<Box> | null = null;
    for (let c = c0; c <= c1; c++) {
      for (let r = r0; r <= r1; r++) {
        const list = this.grid.get(cellKey(c, r));
        if (!list) continue;
        near ??= new Set();
        for (const box of list) near.add(box);
      }
    }
    // Most of a line is nowhere near a train.
    if (!near) return WHOLE;
    let parts: [number, number][] = [[0, 1]];
    for (const box of near) {
      const hit = inside(box, ax, ay, bx, by);
      if (!hit) continue;
      const [h0, h1] = hit;
      parts = parts.flatMap(([p0, p1]): [number, number][] => {
        if (h1 <= p0 || h0 >= p1) return [[p0, p1]];
        const kept: [number, number][] = [];
        if (h0 > p0) kept.push([p0, h0]);
        if (h1 < p1) kept.push([h1, p1]);
        return kept;
      });
      if (!parts.length) break;
    }
    return parts;
  }
}

// The fractions of a to b inside the box, if any: clipped against the
// box's two pairs of sides in its own frame.
function inside(box: Box, ax: number, ay: number, bx: number, by: number): [number, number] | null {
  const local = (x: number, y: number): [number, number] => {
    const dx = x - box.cx;
    const dy = y - box.cy;
    return [dx * box.ux + dy * box.uy, -dx * box.uy + dy * box.ux];
  };
  const [u0, v0] = local(ax, ay);
  const [u1, v1] = local(bx, by);
  let t0 = 0;
  let t1 = 1;
  for (const [p, q, half] of [
    [u0, u1 - u0, box.halfLength],
    [v0, v1 - v0, box.halfWidth],
  ] as const) {
    if (Math.abs(q) < 1e-9) {
      if (Math.abs(p) > half) return null;
      continue;
    }
    let a = (-half - p) / q;
    let b = (half - p) / q;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

function cellOf(v: number): number {
  return Math.floor(v / CELL_METERS);
}

function cellKey(c: number, r: number): number {
  return (c + 8192) * 16384 + (r + 8192);
}
