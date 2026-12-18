// A followed person's trip drawn on the map: each train ridden as a soft
// band along its track from where they board to where they get off, with
// a ring at each change of train.

import { trackOffset } from './draw';
import { pointAt, type Shape, type SubwayMap } from './geometry';
import type { Leg } from './trips';
import type { View } from './view';

const STEP_METERS = 20;

/** Draws `legs`, those before `current` fainter: already ridden. */
export function drawTripRoute(
  ctx: CanvasRenderingContext2D,
  view: View,
  map: SubwayMap,
  legs: Leg[],
  current: number,
  lineMeters: number,
  color: string,
): void {
  const width = Math.max(4, view.scale * lineMeters * 2.2);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  for (const [k, leg] of legs.entries()) {
    const found = shapeFor(map, leg);
    if (!found) continue;
    const [shape, from, to] = found;
    const off = trackOffset(shape, lineMeters);
    ctx.globalAlpha = k < current ? 0.12 : 0.28;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let d = from; ; d = Math.min(to, d + STEP_METERS)) {
      const q = pointAt(shape, d);
      const x = view.x(q.x - q.dy * off);
      const y = view.y(q.y + q.dx * off);
      if (d === from) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      if (d >= to) break;
    }
    ctx.stroke();
    // A ring where they get on each train after the first.
    if (k > 0) {
      const q = pointAt(shape, from);
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = Math.max(2, width * 0.25);
      ctx.beginPath();
      ctx.arc(view.x(q.x - q.dy * off), view.y(q.y + q.dx * off), width * 0.7, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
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
