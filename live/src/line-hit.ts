// Which subway line a tap or pointer is on, for picking lines on the map.

import { laneOffset, lineOf } from './draw';
import type { Shape } from './geometry';
import type { View } from './view';

// A finger's reach around a thin line, in pixels.
const LINE_TAP_PIXELS = 14;

/**
 * The nearest line drawn within a finger's reach of screen point (x, y),
 * where the lines are drawn `width` pixels wide at this zoom.
 */
export function lineAt(
  view: View,
  shapes: Shape[],
  width: number,
  x: number,
  y: number,
): string | null {
  const reach = Math.max(LINE_TAP_PIXELS, width);
  const meters = width / view.scale;
  const wx = view.worldX(x);
  const wy = view.worldY(y);
  const r = reach / view.scale;
  let best: string | null = null;
  let bestD = reach;
  for (const shape of shapes) {
    const off = laneOffset(shape, meters);
    const { xs, ys } = shape;
    for (let i = 1; i < xs.length; i++) {
      const ax = xs[i - 1] ?? 0;
      const ay = ys[i - 1] ?? 0;
      const bx = xs[i] ?? 0;
      const by = ys[i] ?? 0;
      if (Math.max(ax, bx) < wx - r - Math.abs(off) || Math.min(ax, bx) > wx + r + Math.abs(off))
        continue;
      if (Math.max(ay, by) < wy - r - Math.abs(off) || Math.min(ay, by) > wy + r + Math.abs(off))
        continue;
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / length;
      const ny = (bx - ax) / length;
      const px = ax + nx * off;
      const py = ay + ny * off;
      const t = Math.max(
        0,
        Math.min(1, ((wx - px) * (bx - ax) + (wy - py) * (by - ay)) / length ** 2),
      );
      const d = Math.hypot(wx - (px + (bx - ax) * t), wy - (py + (by - ay) * t)) * view.scale;
      if (d < bestD) {
        bestD = d;
        best = lineOf(shape.route);
      }
    }
  }
  return best;
}
