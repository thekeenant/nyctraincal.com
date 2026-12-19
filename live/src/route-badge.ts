// The route's bullet on a train's front car, drawn by hand: a slightly
// uneven circle in the line's color, shaded in pencil, with the letter or
// number written on it a little off straight. It stays upright as the
// train turns, like a sign held level.

import { addBlob, hash, lineOf } from './draw';
import type { Pencil } from './pencil';

// A hand's lettering where the system has one, else a plain bold face.
const FONT = '"Chalkboard SE", "Comic Sans MS", "Segoe Print", "Bradley Hand", sans-serif';

/** A bullet to draw: where, how big, which route, its color, and a seed. */
export interface Badge {
  x: number;
  y: number;
  radius: number;
  route: string;
  color: string;
  alpha: number;
  seed: number;
}

export function drawBadges(ctx: CanvasRenderingContext2D, pencil: Pencil, badges: Badge[]): void {
  for (const b of badges) {
    ctx.globalAlpha = b.alpha;
    ctx.beginPath();
    addBlob(ctx, b.x, b.y, b.radius, b.radius * 0.96, b.seed);
    pencil.shade(ctx, b.color, [b.x, b.y, 0, b.seed]);
    const text = lineOf(b.route) === 'SI' ? 'SIR' : lineOf(b.route);
    const size = b.radius * (text.length > 1 ? 1.05 : 1.45);
    ctx.save();
    ctx.translate(b.x, b.y + size * 0.05);
    // A hand never writes quite level.
    ctx.rotate((hash(b.seed, 3, 17) - 0.5) * 0.25);
    ctx.font = `700 ${String(size)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = light(b.color) ? '#1a1a1a' : '#fbfaf6';
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

// Whether a color is light enough to take dark lettering, as the yellow
// N, Q, R and W bullets do.
function light(color: string): boolean {
  const rgb = /rgb\((\d+) (\d+) (\d+)\)/.exec(color);
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  let r = 0;
  let g = 0;
  let b = 0;
  if (rgb) [r, g, b] = rgb.slice(1).map(Number) as [number, number, number];
  else if (hex?.[1])
    [r, g, b] = [0, 2, 4].map((i) => parseInt(hex[1]?.slice(i, i + 2) ?? '0', 16)) as [
      number,
      number,
      number,
    ];
  return 0.299 * r + 0.587 * g + 0.114 * b > 165;
}
