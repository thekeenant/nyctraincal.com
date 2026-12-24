// The lines where nothing moves them, as paths in meters made once and drawn
// again every frame. A train bends and cuts only the stretch around it, so
// most of what is on screen is the same line it was the frame before.

import { NODE_METERS, type Strand } from './ropes';

/** Nodes in a piece: at rest or not as a whole. */
export const PIECE_NODES = 32;
// Nodes past a piece's ends that must be at rest too, as a train cuts its
// line a few meters past the nodes it holds.
const CLEAR_NODES = 2;
// Zoomed out, a line's points are about this many pixels apart.
const FAR_POINT_PIXELS = 4;

export class StillPaths {
  private readonly made = new WeakMap<Strand, Map<number, Path2D>>();
  private readonly far = new WeakMap<Strand, Map<number, Path2D>>();

  /**
   * The pieces of a strand that hold nodes `lo` to `hi`: the first and last
   * node of each, and its path if nothing on it is moving. Those `hidden`
   * says are not to be drawn are left out.
   */
  *pieces(
    strand: Strand,
    lo: number,
    hi: number,
    hidden: (from: number, to: number) => boolean,
  ): Generator<[number, number, Path2D | null]> {
    const last = strand.x.length - 1;
    const from = Math.floor(Math.max(0, lo) / PIECE_NODES) * PIECE_NODES;
    for (let a = from; a < Math.min(last, hi); a += PIECE_NODES) {
      const b = Math.min(last, a + PIECE_NODES);
      if (hidden(a, b)) continue;
      const still = atRest(strand, a - CLEAR_NODES, b + CLEAR_NODES);
      yield [a, b, still ? kept(this.made, strand, a, () => pathOf(strand, a, b, 1)) : null];
    }
  }

  /**
   * The pieces of a strand that may be in the box, in meters, all at rest
   * and with only as many points as show at `scale`.
   */
  *farPieces(
    strand: Strand,
    scale: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    hidden: (from: number, to: number) => boolean,
  ): Generator<Path2D> {
    const step = strideAt(scale);
    const nodes = PIECE_NODES * step;
    const last = strand.x.length - 1;
    for (let a = 0; a < last; a += nodes) {
      const b = Math.min(last, a + nodes);
      // No point of a piece is further from the nearer end than half its length.
      const reach = ((b - a) * NODE_METERS) / 2;
      const ax = strand.x[a] ?? 0;
      const ay = strand.y[a] ?? 0;
      const bx = strand.x[b] ?? 0;
      const by = strand.y[b] ?? 0;
      if (Math.max(ax, bx) + reach < minX || Math.min(ax, bx) - reach > maxX) continue;
      if (Math.max(ay, by) + reach < minY || Math.min(ay, by) - reach > maxY) continue;
      if (hidden(a, b)) continue;
      yield kept(this.far, strand, a * 256 + step, () => pathOf(strand, a, b, step));
    }
  }
}

/** Nodes from one point to the next at a zoom, doubling as it goes out. */
export function strideAt(scale: number): number {
  const nodes = FAR_POINT_PIXELS / (NODE_METERS * scale);
  return 2 ** Math.max(0, Math.floor(Math.log2(nodes)));
}

/** Whether nodes `from` to `to` are where they were drawn and stay there. */
export function atRest(strand: Strand, from: number, to: number): boolean {
  const m = strand.motion;
  if (!m) return true;
  const end = Math.min(to, m.hi);
  for (let i = Math.max(0, from, m.lo); i <= end; i++) {
    if (m.held[i]) return false;
    if (Math.abs(m.ox[i] ?? 0) + Math.abs(m.oy[i] ?? 0) > 0.02) return false;
  }
  return true;
}

function kept(
  paths: WeakMap<Strand, Map<number, Path2D>>,
  strand: Strand,
  key: number,
  make: () => Path2D,
): Path2D {
  let own = paths.get(strand);
  if (!own) paths.set(strand, (own = new Map<number, Path2D>()));
  let path = own.get(key);
  if (!path) own.set(key, (path = make()));
  return path;
}

function pathOf(strand: Strand, from: number, to: number, step: number): Path2D {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (i: number): void => {
    xs.push(strand.x[i] ?? 0);
    ys.push(strand.y[i] ?? 0);
  };
  for (let i = from; i < to; i += step) add(i);
  add(to);
  const path = new Path2D();
  addSmooth(path, xs, ys);
  return path;
}

/**
 * A smooth curve through points: quadratic pieces between midpoints, with
 * the ends on the first and last points.
 */
export function addSmooth(path: Path2D, xs: number[], ys: number[]): void {
  const n = xs.length;
  path.moveTo(xs[0] ?? 0, ys[0] ?? 0);
  if (n === 2) {
    path.lineTo(xs[1] ?? 0, ys[1] ?? 0);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const mx = ((xs[i] ?? 0) + (xs[i + 1] ?? 0)) / 2;
    const my = ((ys[i] ?? 0) + (ys[i + 1] ?? 0)) / 2;
    path.quadraticCurveTo(
      xs[i] ?? 0,
      ys[i] ?? 0,
      i === n - 2 ? (xs[n - 1] ?? 0) : mx,
      i === n - 2 ? (ys[n - 1] ?? 0) : my,
    );
  }
}
