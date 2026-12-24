// Which pieces of line lie on another line drawn the same. Routes that share
// a track (the 1, 2 and 3), and each route's variants, are each a strand of
// their own; where they run together only one needs drawing.

import { NODE_METERS, type Strand } from './ropes';
import { PIECE_NODES } from './still-paths';

// Strands this close are the same line: a small part of its width.
const SAME_METERS = 0.6;
const CELL_METERS = 2 * NODE_METERS;
// Every so many nodes of a piece are looked up; lines that share a track
// at both ends of so short a stretch share it between.
const CHECK_NODES = 4;

/** For each strand, by piece: the strand that already covers it, if any. */
export function lineCovers(strands: readonly Strand[]): Map<Strand, (Strand | null)[]> {
  const covers = new Map<Strand, (Strand | null)[]>();
  // The nodes of the pieces that are drawn, by the track and the place.
  const drawn = new Map<string, Map<number, [Strand, number][]>>();
  for (const strand of strands) {
    const key = `${strand.line}|${strand.track}`;
    let grid = drawn.get(key);
    if (!grid) drawn.set(key, (grid = new Map<number, [Strand, number][]>()));
    const last = strand.x.length - 1;
    const own: (Strand | null)[] = [];
    for (let a = 0; a < last; a += PIECE_NODES) {
      own.push(coverOf(grid, strand, a, Math.min(last, a + PIECE_NODES)));
    }
    own.forEach((cover, piece) => {
      if (cover) return;
      const a = piece * PIECE_NODES;
      for (let i = a; i <= Math.min(last, a + PIECE_NODES); i++) {
        const cell = cellOf(strand.x[i] ?? 0, strand.y[i] ?? 0);
        const list = grid.get(cell);
        if (list) list.push([strand, i]);
        else grid.set(cell, [[strand, i]]);
      }
    });
    covers.set(strand, own);
  }
  return covers;
}

// A strand drawn along every node looked up from `a` to `b`.
function coverOf(
  grid: Map<number, [Strand, number][]>,
  strand: Strand,
  a: number,
  b: number,
): Strand | null {
  let left: Set<Strand> | null = null;
  for (let i = a; ; i = Math.min(b, i + CHECK_NODES)) {
    const here = strandsAt(grid, strand.x[i] ?? 0, strand.y[i] ?? 0);
    const both: Set<Strand> = left ? new Set([...left].filter((s) => here.has(s))) : here;
    if (!both.size) return null;
    left = both;
    if (i === b) break;
  }
  const [cover] = left;
  return cover ?? null;
}

function strandsAt(grid: Map<number, [Strand, number][]>, x: number, y: number): Set<Strand> {
  const found = new Set<Strand>();
  for (const dx of [-NODE_METERS, NODE_METERS]) {
    for (const dy of [-NODE_METERS, NODE_METERS]) {
      for (const [s, i] of grid.get(cellOf(x + dx, y + dy)) ?? []) {
        if (!found.has(s) && (touches(s, i - 1, x, y) || touches(s, i, x, y))) found.add(s);
      }
    }
  }
  return found;
}

// Whether a point is on a strand between nodes `i` and `i + 1`.
function touches(s: Strand, i: number, x: number, y: number): boolean {
  if (i < 0 || i + 1 >= s.x.length) return false;
  const ax = s.x[i] ?? 0;
  const ay = s.y[i] ?? 0;
  const ux = (s.x[i + 1] ?? 0) - ax;
  const uy = (s.y[i + 1] ?? 0) - ay;
  const t = ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy || 1);
  const k = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + ux * k - x, ay + uy * k - y) < SAME_METERS;
}

function cellOf(x: number, y: number): number {
  return (Math.floor(x / CELL_METERS) + 32768) * 65536 + Math.floor(y / CELL_METERS) + 32768;
}
