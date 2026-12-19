// The footbridges people cross the tracks on, to a platform on the far
// side: each appears by the middle of the station while anyone needs it.

import type { View } from './view';

// Half a footbridge's width.
const BRIDGE_HALF_METERS = 2.2;

/** A footbridge over the tracks, faded in while anyone is crossing. */
export interface Bridge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** People heading for it or on it. */
  users: number;
  /** 0 to 1 as it fades in and out. */
  shown: number;
}

// A footbridge: a pale deck over the tracks between two inked rails,
// with a few planks, faded by how far it has appeared.
export function drawBridges(
  ctx: CanvasRenderingContext2D,
  view: View,
  bridges: Iterable<Bridge>,
  color: string,
): void {
  const half = BRIDGE_HALF_METERS * view.scale;
  for (const b of bridges) {
    if (b.shown <= 0) continue;
    const ax = view.x(b.ax);
    const ay = view.y(b.ay);
    const bx = view.x(b.bx);
    const by = view.y(b.by);
    const length = Math.hypot(bx - ax, by - ay) || 1;
    // Sideways, and a little past each end onto the platforms.
    const nx = (-(by - ay) / length) * half;
    const ny = ((bx - ax) / length) * half;
    const ex = ((bx - ax) / length) * half;
    const ey = ((by - ay) / length) * half;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.16 * b.shown;
    ctx.lineWidth = half * 2;
    ctx.beginPath();
    ctx.moveTo(ax - ex, ay - ey);
    ctx.lineTo(bx + ex, by + ey);
    ctx.stroke();
    ctx.lineWidth = Math.max(1, half * 0.18);
    ctx.beginPath();
    for (const side of [1, -1]) {
      ctx.moveTo(ax - ex + nx * side, ay - ey + ny * side);
      ctx.lineTo(bx + ex + nx * side, by + ey + ny * side);
    }
    const planks = Math.max(2, Math.floor(length / Math.max(4, half * 1.4)));
    for (let k = 1; k < planks; k++) {
      const t = k / planks;
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      ctx.moveTo(px + nx * 0.8, py + ny * 0.8);
      ctx.lineTo(px - nx * 0.8, py - ny * 0.8);
    }
    ctx.globalAlpha = 0.35 * b.shown;
    ctx.stroke();
    ctx.restore();
  }
}
