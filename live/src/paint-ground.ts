// Puts the cached drawing on the map, and fills in where it does not reach.

import type { LineLayers } from './layers';
import { bare } from './redraw-plan';
import { View } from './view';

/**
 * Draws the water, parks and, if the ropes do not draw them (`roped`), the
 * lines. Where the drawing on show has not reached yet, the rough overview
 * of the whole map fills in, and `fillLines` draws the lines there.
 */
export function paintGround(
  ctx: CanvasRenderingContext2D,
  view: View,
  layers: LineLayers,
  ratio: number,
  roped: boolean,
  fillLines: () => void,
): void {
  const { shown, overview } = layers;
  if (!shown) return;
  const { view: drawn, canvas } = shown;
  // A drawing with lines in it would show them twice under the ropes, so
  // until the one without is ready the overview stands in for it.
  const usable = !roped || !shown.withLines;
  const strips = usable ? bare(view, drawn) : bare(view, NOWHERE);
  if (strips.length) {
    ctx.save();
    ctx.beginPath();
    for (const [x, y, w, h] of strips) ctx.rect(x, y, w, h);
    ctx.clip();
    if (overview && layers.paper) {
      const { view: v } = overview;
      const k = view.scale / v.scale;
      ctx.drawImage(
        overview.canvas,
        view.x(v.worldX(0)),
        view.y(v.worldY(0)),
        v.width * k,
        v.height * k,
      );
    }
    if (!roped) fillLines();
    ctx.restore();
  }
  if (!usable) return;
  const k = view.scale / drawn.scale;
  // Snapped to whole device pixels when not scaling, so the cached lines
  // stay as sharp as they were drawn.
  const snap = (value: number): number => (k === 1 ? Math.round(value * ratio) / ratio : value);
  ctx.drawImage(
    canvas,
    snap(view.x(drawn.worldX(0))),
    snap(view.y(drawn.worldY(0))),
    drawn.width * k,
    drawn.height * k,
  );
}

const NOWHERE = new View(0, 0, 1, 0, 0);
