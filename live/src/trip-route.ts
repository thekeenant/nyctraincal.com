// A followed person's trip drawn on the map: each train ridden as a soft
// band along its track from where they board to where they get off, with
// a small dot where they get on and off each one.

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
    // A small dot where they get on and off each train.
    ctx.globalAlpha = k < current ? 0.25 : 0.55;
    ctx.fillStyle = color;
    for (const d of [from, to]) {
      const q = pointAt(shape, d);
      ctx.beginPath();
      ctx.arc(view.x(q.x - q.dy * off), view.y(q.y + q.dx * off), width * 0.22, 0, Math.PI * 2);
      ctx.fill();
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
