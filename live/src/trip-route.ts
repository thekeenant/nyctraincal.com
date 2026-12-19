// A followed person's trip drawn on the map: each train ridden as a band
// in its line's color along its track from where they board to where they
// get off, a dashed walk between trains, and hand-drawn flags where the
// trip starts (green) and ends (red).

import { trackOffset } from './draw';
import { pointAt, type Shape, type SubwayMap } from './geometry';
import type { Pencil } from './pencil';
import type { Leg } from './trips';
import type { View } from './view';

const STEP_METERS = 20;
// How strong a leg's band is: still to ride, and already ridden.
const AHEAD_ALPHA = 0.5;
const DONE_ALPHA = 0.18;
// A flag's height on screen in pixels, whatever the zoom, so the ends of a
// trip stay easy to find zoomed all the way out.
const FLAG_PIXELS = 30;

/** Draws `legs`, those before `current` fainter: already ridden. */
export function drawTripRoute(
  ctx: CanvasRenderingContext2D,
  view: View,
  map: SubwayMap,
  legs: Leg[],
  current: number,
  lineMeters: number,
  colorOf: (route: string) => string,
  ink: string,
): void {
  const width = Math.max(6, view.scale * lineMeters * 3);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let last: [number, number] | null = null;
  for (const [k, leg] of legs.entries()) {
    const found = shapeFor(map, leg);
    if (!found) continue;
    const [shape, from, to] = found;
    const off = trackOffset(shape, lineMeters);
    const at = (d: number): [number, number] => {
      const q = pointAt(shape, d);
      return [view.x(q.x - q.dy * off), view.y(q.y + q.dx * off)];
    };
    // The walk from the last train to this one, dashed.
    const start = at(from);
    if (last) {
      ctx.globalAlpha = k <= current ? 0.7 : 0.35;
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(2, width * 0.18);
      ctx.setLineDash([ctx.lineWidth * 1.5, ctx.lineWidth * 2]);
      ctx.beginPath();
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(start[0], start[1]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = k < current ? DONE_ALPHA : AHEAD_ALPHA;
    ctx.strokeStyle = colorOf(leg.route);
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let d = from; ; d = Math.min(to, d + STEP_METERS)) {
      const [x, y] = at(d);
      if (d === from) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      if (d >= to) break;
    }
    ctx.stroke();
    last = at(to);
  }
  ctx.restore();
}

/** Where the trip starts and ends, in map meters, if it can be drawn. */
export function tripEnds(map: SubwayMap, legs: Leg[]): [[number, number], [number, number]] | null {
  const first = legs[0];
  const final = legs.at(-1);
  const a = first && map.stations.get(first.board);
  const b = final && map.stations.get(final.alight);
  return a && b
    ? [
        [a.x, a.y],
        [b.x, b.y],
      ]
    : null;
}

/** The box around every stretch of the trip, in map meters. */
export function tripBounds(map: SubwayMap, legs: Leg[]): [number, number, number, number] | null {
  let box: [number, number, number, number] | null = null;
  for (const leg of legs) {
    const found = shapeFor(map, leg);
    if (!found) continue;
    const [shape, from, to] = found;
    for (let d = from; ; d = Math.min(to, d + STEP_METERS * 10)) {
      const { x, y } = pointAt(shape, d);
      box = box
        ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
        : [x, y, x, y];
      if (d >= to) break;
    }
  }
  return box;
}

/** A green flag where the trip starts and a red one where it ends. */
export function drawTripFlags(
  ctx: CanvasRenderingContext2D,
  view: View,
  ends: [[number, number], [number, number]],
  pencil: Pencil,
  ink: string,
  colors: [string, string],
): void {
  for (const [k, [wx, wy]] of ends.entries()) {
    drawFlag(ctx, view.x(wx), view.y(wy), pencil, ink, colors[k] ?? ink, k + 1);
  }
}

// A flag on a pole planted at (x, y): a slightly crooked pole in ink and a
// shaded pennant, the way someone would sketch one.
function drawFlag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pencil: Pencil,
  ink: string,
  color: string,
  seed: number,
): void {
  const h = FLAG_PIXELS;
  const lean = (seed % 2 ? 1 : -1) * h * 0.04;
  const topX = x + lean;
  const topY = y - h;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(topX, topY + h * 0.02);
  ctx.lineTo(topX + h * 0.62, topY + h * 0.2);
  ctx.quadraticCurveTo(topX + h * 0.3, topY + h * 0.3, topX + h * 0.02, topY + h * 0.44);
  ctx.closePath();
  pencil.shade(ctx, color, [topX, topY, 0, seed * 7919], false);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + lean * 0.2 + 1, y - h * 0.5, topX, topY);
  ctx.lineWidth = 2.4;
  ctx.stroke();
  // The spot it is planted in.
  ctx.beginPath();
  ctx.ellipse(x, y, 4, 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink;
  ctx.fill();
  ctx.restore();
}

// A shape of the leg's route and way that stops at both ends, in order.
function shapeFor(map: SubwayMap, leg: Leg): [Shape, number, number] | null {
  for (const shape of map.byStation.get(leg.board) ?? []) {
    if (shape.route !== leg.route || shape.direction !== leg.direction) continue;
    const from = shape.stops.find(([id]) => id === leg.board)?.[1];
    const to = shape.stops.find(([id]) => id === leg.alight)?.[1];
    if (from !== undefined && to !== undefined && to > from) return [shape, from, to];
  }
  return null;
}
