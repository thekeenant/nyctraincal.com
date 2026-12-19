// The hand-drawn look: marker lines that bend, cars full of riders, dots
// for people. Shapes are added to paths in screen pixels so the caller can
// fill many at once.

import type { Box, Ring, Shape } from './geometry';
import type { View } from './view';

// The marker line is drawn this many meters wide (a real track pair is
// about 10), never thinner than a pen. Cars are a little wider, and much
// longer (15 to 23 m), so they read as cars, not squares.
export const LINE_METERS = 6;
const MIN_LINE_PIXELS = 2.5;
// From this line width in pixels the lines are ropes, drawn every frame,
// that trains carry and drag; below it they are drawn once per view.
export const ROPE_LINE_PIXELS = 4;

/** How wide a line is drawn, in pixels, at a zoom in pixels per meter. */
export function lineWidthAt(scale: number): number {
  return Math.max(MIN_LINE_PIXELS, scale * LINE_METERS);
}

// Each line family sits in its own lane so lines that share track (A and D
// on Central Park West, N and B in Brooklyn) show side by side instead of
// on top of each other. Lanes are line widths from the shape's center.
const LANES: Record<string, number> = {
  A: -2,
  C: -2,
  E: -2,
  B: -1,
  D: -1,
  F: -1,
  M: -1,
  G: 0,
  J: 2,
  Z: 2,
  L: 2,
  N: 1,
  Q: 1,
  R: 1,
  W: 1,
  1: -1,
  2: -1,
  3: -1,
  4: 0,
  5: 0,
  6: 0,
  7: 0,
  S: 1,
  SI: 0,
};
// The bends are fixed to the ground in meters, so they keep their shape as
// the map zooms: long ones this far apart and up to this far off, and
// smaller ones on top.
const BEND_METERS = 160;
const BEND_DEPTH_METERS = 4;
const WIGGLE_METERS = 45;
const WIGGLE_DEPTH_METERS = 1.2;

/**
 * Route ids in the feeds to the bullet whose color they use (`7X` is the
 * express 7; FS, GS and H are the three shuttles).
 */
export function lineOf(route: string): string {
  if (route === 'FS' || route === 'GS' || route === 'H') return 'S';
  if (route === 'SI') return 'SI';
  return route.replace(/X$/, '');
}

/**
 * How far a shape's line is drawn off its track, in the units of `width`.
 * Southbound shapes run the other way, so their sign flips to stay in lane.
 */
// Each line is two tracks, one per direction, this many line widths either
// side of its middle, so trains going opposite ways pass side by side as in
// the drawing the map follows. Lines that share a street run this many line
// widths apart, room for both their tracks.
export const TRACK_HALF_LINES = 1;
// Wide enough for a platform strip between neighbors' tracks, where crowds
// wait.
const LANE_LINES = 6;
// Over a real street map the lanes close up, so every line runs on its own
// street; lines that share one then draw over each other, as their tracks do.
let open = true;

/** Whether the lanes are open, as they are on the paper. */
export function lanesOpen(): boolean {
  return open;
}

/** Opens the lanes for the paper or closes them over a real map. */
export function setLanesOpen(value: boolean): void {
  open = value;
}

export function laneOffset(shape: Pick<Shape, 'route' | 'direction'>, width: number): number {
  if (!open) return 0;
  const lane = LANES[lineOf(shape.route)] ?? 0;
  return lane * width * LANE_LINES * (shape.direction === 'S' ? -1 : 1);
}

/**
 * Where a train's own track runs, in the units of `width` right of its
 * travel: its line's lane, then its direction's side, on the right.
 */
export function trackOffset(shape: Pick<Shape, 'route' | 'direction'>, width: number): number {
  return laneOffset(shape, width) + width * TRACK_HALF_LINES;
}

export function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 982451653);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smooth value noise in -1..1, the same for the same inputs. */
export function noise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

/** A whole number from a string, for per-train choices that never change. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * How far the drawing bends at a world point, in pixels at `scale`. It
 * depends only on the place, so a train and the line under it bend together.
 * `pass` picks another set of bends, for a second stroke.
 */
export function bendAt(wx: number, wy: number, scale: number, pass = 0): [number, number] {
  const bx = wx / BEND_METERS;
  const by = wy / BEND_METERS;
  const sx = wx / WIGGLE_METERS;
  const sy = wy / WIGGLE_METERS;
  return [
    (noise(bx, by, 500 + pass) * BEND_DEPTH_METERS +
      noise(sx, sy, 700 + pass) * WIGGLE_DEPTH_METERS) *
      scale,
    (noise(bx, by, 900 + pass) * BEND_DEPTH_METERS +
      noise(sx, sy, 1100 + pass) * WIGGLE_DEPTH_METERS) *
      scale,
  ];
}

/** A tile of paper grain as an image URL, made once per theme. */
export function paperTile(paper: string, grain: string): string {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 180;
  const t = tile.getContext('2d');
  if (!t) return '';
  t.fillStyle = paper;
  t.fillRect(0, 0, 180, 180);
  t.fillStyle = grain;
  for (let i = 0; i < 1400; i++) {
    t.globalAlpha = 0.15 + hash(i, 3, 7) * 0.35;
    t.fillRect(hash(i, 1, 7) * 180, hash(i, 2, 7) * 180, 1 + hash(i, 4, 7) * 1.5, 1);
  }
  return tile.toDataURL();
}

// The shape's points in the view's pixels, pushed into its lane, broken into
// short steps and bent.
// (`width` is the drawn line's width in pixels; lanes are line widths.)
function wobblyPath(view: View, shape: Shape, width: number, pass: number): number[] {
  const { xs, ys } = shape;
  const offset = laneOffset(shape, width);
  const sx: number[] = [];
  const sy: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const x = view.x(xs[i] ?? 0);
    const y = view.y(ys[i] ?? 0);
    const n = sx.length;
    const close = n > 0 && Math.abs(x - (sx[n - 1] ?? 0)) + Math.abs(y - (sy[n - 1] ?? 0)) < 3;
    if (close && i < xs.length - 1) continue;
    sx.push(x);
    sy.push(y);
  }
  // Flat x, y pairs.
  const out: number[] = [];
  for (let i = 0; i < sx.length; i++) {
    // The normal is the average of the two segments meeting here.
    const a = Math.max(0, i - 1);
    const b = Math.min(sx.length - 1, i + 1);
    let nx = -((sy[b] ?? 0) - (sy[a] ?? 0));
    let ny = (sx[b] ?? 0) - (sx[a] ?? 0);
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    const x = (sx[i] ?? 0) + nx * offset;
    const y = (sy[i] ?? 0) + ny * offset;
    if (out.length) {
      const px = out[out.length - 2] ?? 0;
      const py = out[out.length - 1] ?? 0;
      const steps = Math.floor(Math.hypot(x - px, y - py) / 18);
      for (let s = 1; s < steps; s++) {
        out.push(px + ((x - px) * s) / steps, py + ((y - py) * s) / steps);
      }
    }
    out.push(x, y);
  }
  for (let i = 0; i < out.length; i += 2) {
    const x = out[i] ?? 0;
    const y = out[i + 1] ?? 0;
    const [dx, dy] = bendAt(view.worldX(x), view.worldY(y), view.scale, pass);
    out[i] = x + dx;
    out[i + 1] = y + dy;
  }
  return out;
}

/**
 * Adds one shape's bent center line to the current path. A whole color is
 * one path and one stroke, which is what keeps redrawing fast.
 */
export function addShapePath(
  ctx: CanvasRenderingContext2D | Path2D,
  view: View,
  shape: Shape,
  width: number,
  pass = 0,
): void {
  const path = wobblyPath(view, shape, width, pass);
  for (let i = 0; i < path.length; i += 2) {
    const x = path[i] ?? 0;
    const y = path[i + 1] ?? 0;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
}

/**
 * Strokes shapes like a marker: a solid line plus a second, thinner pass
 * along slightly different bends, so the edge comes out uneven.
 */
export function strokeMarker(
  ctx: CanvasRenderingContext2D,
  paths: Path2D[],
  color: string,
  width: number,
): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  paths.forEach((path, pass) => {
    ctx.lineWidth = (pass ? 0.9 : 1) * width;
    ctx.stroke(path);
  });
}

/** The marker's paths for shapes: one per pass, each along its own bends. */
export function markerPaths(view: View, shapes: Shape[], width: number): Path2D[] {
  return markerBends(width).map((bend) => {
    const path = new Path2D();
    for (const shape of shapes) addShapePath(path, view, shape, width, bend);
    return path;
  });
}

/** The bend seed of each marker pass; thin lines get one pass. */
export function markerBends(width: number): number[] {
  return width < 5 ? [0] : [0, 7];
}

/**
 * The shoreline: thin, shaky pencil lines around the rings in view, in one
 * stroke, leaving out any side that runs along `cut`, the box the water is
 * cut to, which is no shore.
 */
export function strokeOutline(
  ctx: CanvasRenderingContext2D,
  view: View,
  rings: Ring[],
  color: string,
  width: number,
  cut: Box | null = null,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const ring of rings) {
    if (view.sees(ring.box, 20)) addRingPath(ctx, view, ring, 40, cut);
  }
  ctx.stroke();
}

/**
 * Adds a ring to the current path, bent like the rest of the drawing;
 * `pass` picks its set of bends. Sides along `cut` are left out, and the
 * ring is then left open.
 */
export function addRingPath(
  ctx: CanvasRenderingContext2D,
  view: View,
  ring: Ring,
  pass: number,
  cut: Box | null = null,
): void {
  const { xs, ys } = ring;
  let px: number | null = null;
  let py = 0;
  let last = 0;
  for (let i = 0; i <= xs.length; i++) {
    const j = i % xs.length;
    const x = view.x(xs[j] ?? 0);
    const y = view.y(ys[j] ?? 0);
    if (px !== null && i < xs.length && Math.abs(x - px) + Math.abs(y - py) < 3) continue;
    if (px !== null && cut && alongCut(cut, xs, ys, last, j)) {
      const [dx, dy] = bendAt(xs[j] ?? 0, ys[j] ?? 0, view.scale, pass);
      ctx.moveTo(x + dx, y + dy);
      px = x;
      py = y;
      last = j;
      continue;
    }
    const fromX = px ?? x;
    // Off the drawing a side needs no bends: a straight line costs one
    // point where a bent one costs one every 14 pixels, and water's long
    // edges run far past the screen zoomed in.
    const steps =
      px === null || offView(view, px, py, x, y)
        ? 1
        : Math.max(1, Math.floor(Math.hypot(x - px, y - py) / 14));
    for (let s = 1; s <= steps; s++) {
      const sx = px === null ? x : fromX + ((x - fromX) * s) / steps;
      const sy = px === null ? y : py + ((y - py) * s) / steps;
      const [dx, dy] = bendAt(view.worldX(sx), view.worldY(sy), view.scale, pass);
      if (px === null) ctx.moveTo(sx + dx, sy + dy);
      else ctx.lineTo(sx + dx, sy + dy);
    }
    px = x;
    py = y;
    last = j;
  }
  if (!cut) ctx.closePath();
}

// Whether the side from point a to point b runs along one side of the box.
function alongCut(cut: Box, xs: number[], ys: number[], a: number, b: number): boolean {
  const [ax, ay, bx, by] = [xs[a], ys[a], xs[b], ys[b]];
  return (
    (ax === bx && (ax === cut.minX || ax === cut.maxX)) ||
    (ay === by && (ay === cut.minY || ay === cut.maxY))
  );
}

// Whether a segment lies wholly past one side of the view, with room for
// the bends.
function offView(view: View, ax: number, ay: number, bx: number, by: number): boolean {
  const m = 100;
  return (
    (ax < -m && bx < -m) ||
    (ay < -m && by < -m) ||
    (ax > view.width + m && bx > view.width + m) ||
    (ay > view.height + m && by > view.height + m)
  );
}

/** A rough blob, added to the current path: stations, riders, walkers. */
export function addBlob(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  seed: number,
): void {
  for (let i = 0; i < 7; i++) {
    const t = (i / 7) * Math.PI * 2;
    const r = 1 + 0.16 * noise(i * 0.9, seed % 97, seed);
    const bx = x + Math.cos(t) * rx * r;
    const by = y + Math.sin(t) * ry * r;
    if (i) ctx.lineTo(bx, by);
    else ctx.moveTo(bx, by);
  }
  ctx.closePath();
}

/**
 * A car, added to the current path: a rounded box (a superellipse) with an
 * uneven outline.
 */
export function addCar(
  ctx: CanvasRenderingContext2D | Path2D,
  cx: number,
  cy: number,
  length: number,
  width: number,
  angle: number,
  seed: number,
): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const steps = 16;
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const wobble = 1 + 0.06 * noise(i * 0.7, seed % 89, seed);
    const px = Math.sign(c) * Math.pow(Math.abs(c), 0.4) * (length / 2) * wobble;
    const py = Math.sign(s) * Math.pow(Math.abs(s), 0.4) * (width / 2) * wobble;
    const X = cx + px * cos - py * sin;
    const Y = cy + px * sin + py * cos;
    if (i) ctx.lineTo(X, Y);
    else ctx.moveTo(X, Y);
  }
  ctx.closePath();
}

// A rider's radius in car widths (trains.ts draws them this size), and the
// least gap kept between two riders, so a full car reads as people packed
// shoulder to shoulder, never as one dot on another.
const SEAT_RADIUS = 0.11;
const SEAT_GAP = 0.04;
// Rows sit this far either side of the car's middle line, in car widths:
// the aisle between them is clear for someone walking down it.
const ROW_OFFSET = 0.27;

/**
 * Where `count` riders (up to 8) sit in a car of `length` by `width`, from
 * its middle: two rows of seats, none in the middle of the car, where the
 * doors are. Each seat wobbles a little, never so far that two touch.
 */
export function riderSpots(
  count: number,
  length: number,
  width: number,
  seed: number,
): [number, number][] {
  const pitch = length / 5.4;
  const room = Math.max(0, (pitch - width * (2 * SEAT_RADIUS + SEAT_GAP)) / 2);
  const rowRoom = Math.max(0, (ROW_OFFSET - SEAT_RADIUS - SEAT_GAP) * width * 0.3);
  const spots: [number, number][] = [];
  for (let k = 0; k < count; k++) {
    // Columns at -2, -1, 1 and 2 pitches: the middle stays open.
    const c = k >> 1;
    const col = c < 2 ? c - 2 : c - 1;
    const row = k & 1 ? 1 : -1;
    const jx = noise(k, 1, seed) * room;
    const jy = noise(k + 9, 1, seed) * rowRoom;
    spots.push([col * pitch + jx, row * ROW_OFFSET * width + jy]);
  }
  return spots;
}
