// When to redraw the cached drawing of the map, and for which view: ahead of
// where the view is going, so the map is there before its edge comes in.

import { MARGIN } from './layers';
import { View } from './view';

// How far ahead a redraw looks, about as long as one takes.
const AHEAD_SECONDS = 0.35;
// How quickly the speed the view moves at is taken up.
const SPEED_SECONDS = 0.06;
// The drawing is redrawn once it is shown this many times too big or small.
const STRETCH_LIMIT = 1.25;
// Without lines in it, only soft water and parks, it may be stretched this
// far as the view zooms in, so a pinch is not held up by redraws.
const SOFT_STRETCH_LIMIT = 2.5;
// The most of its margin a drawing is moved ahead by, so it still covers the
// view it was started for.
const MOST_LEAD = 0.85;

export class RedrawPlan {
  private last: { cx: number; cy: number; scale: number } | null = null;
  // Meters a second, and the zoom's rate as its logarithm a second.
  private vx = 0;
  private vy = 0;
  private zoom = 0;

  /** Follows the view; call once a frame, `dt` seconds after the last. */
  track(view: View, dt: number): void {
    const { cx, cy, scale } = view;
    if (this.last && dt > 0) {
      const take = 1 - Math.exp(-dt / SPEED_SECONDS);
      this.vx += ((cx - this.last.cx) / dt - this.vx) * take;
      this.vy += ((cy - this.last.cy) / dt - this.vy) * take;
      this.zoom += (Math.log(scale / this.last.scale) / dt - this.zoom) * take;
    }
    this.last = { cx, cy, scale };
  }

  /**
   * The view to draw next while `view` is moving, or null while the drawing
   * on show, `drawn`, still covers where it will soon be.
   */
  ahead(view: View, drawn: View, withLines: boolean): View | null {
    const zoom = Math.min(0, this.zoom * AHEAD_SECONDS);
    // Zooming out, drawn a little smaller, so more of the map is on it.
    const scale = view.scale * Math.max(1 / STRETCH_LIMIT, Math.exp(zoom));
    const dx = this.vx * AHEAD_SECONDS;
    const dy = this.vy * AHEAD_SECONDS;
    const soon = new View(view.cx + dx, view.cy + dy, scale, view.width, view.height);
    const stretch = view.scale / drawn.scale;
    const inLimit = withLines ? STRETCH_LIMIT : SOFT_STRETCH_LIMIT;
    if (stretch <= inLimit && stretch >= 1 / STRETCH_LIMIT && !bare(soon, drawn).length) {
      return null;
    }
    const lead = (d: number, size: number): number => {
      const most = (MOST_LEAD * MARGIN * size) / view.scale;
      return Math.max(-most, Math.min(most, d));
    };
    return new View(
      view.cx + lead(dx, view.width),
      view.cy + lead(dy, view.height),
      scale,
      view.width,
      view.height,
    );
  }
}

/** The parts of `view` that `drawn` does not reach, as x, y, width, height on screen. */
export function bare(view: View, drawn: View): [number, number, number, number][] {
  const { width: w, height: h } = view;
  const within = (v: number, most: number): number => Math.max(0, Math.min(most, v));
  const left = within(view.x(drawn.worldX(0)), w);
  const right = within(view.x(drawn.worldX(drawn.width)), w);
  const top = within(view.y(drawn.worldY(0)), h);
  const bottom = within(view.y(drawn.worldY(drawn.height)), h);
  if (right <= left || bottom <= top) return [[0, 0, w, h]];
  const strips: [number, number, number, number][] = [
    [0, 0, w, top],
    [0, bottom, w, h - bottom],
    [0, top, left, bottom - top],
    [right, top, w - right, bottom - top],
  ];
  return strips.filter(([, , sw, sh]) => sw > 0.01 && sh > 0.01);
}
