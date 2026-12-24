// Shades the cars, the people in them and the people walking as if in
// colored pencil: each shape is filled with its color as a pattern that has
// the paper's tooth rubbed out of it in short slanted strokes, so fills come
// out streaky and edges break up soft instead of ending on a hard line.
// Filling with a pattern costs no more than a flat fill: no extra sheet.

import { hash } from './draw';

const TOOTH_TILE = 128;
// How much color is rubbed off right at an edge.
const EDGE_RUB = 0.55;

/**
 * Where a shape's shading is pinned, in the view's pixels: its middle, the
 * way it faces in radians, and a seed that picks its own part of the tooth.
 * The shading moves and turns with the shape.
 */
export type PencilPin = [number, number, number, number];

export class Pencil {
  private readonly patterns = new Map<string, CanvasPattern | null>();
  private tooth: HTMLCanvasElement | null = null;
  private ratio = 1;

  /** The device pixels per view pixel this frame, so the tooth stays fine. */
  frame(ratio: number): void {
    this.ratio = ratio;
  }

  /**
   * Shades the current path in `color`. What lies under it is cleared
   * first, so a line or a trip's band never shows through; the paper is
   * the canvas's background, so it shows through the tooth as it should.
   * Shading over something meant to show through, like riders in a car,
   * passes `clear` false. A path of outlines with holes in them (water
   * around islands) passes `rule` even-odd.
   */
  shade(
    ctx: CanvasRenderingContext2D,
    color: string,
    pin: PencilPin,
    clear = true,
    rule: CanvasFillRule = 'nonzero',
  ): void {
    const pattern = this.patternOf(ctx, color);
    if (clear) {
      const mode = ctx.globalCompositeOperation;
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.fill(rule);
      ctx.globalCompositeOperation = mode;
    }
    if (pattern) {
      const [x, y, angle, seed] = pin;
      const shift = (seed % 97) * 1.3;
      // Moved to the pin, turned with it, a tile pixel to a screen pixel,
      // then shifted to the seed's part of the tooth: worked out here, as
      // this runs for every car and person each frame.
      const cos = Math.cos(angle) / this.ratio;
      const sin = Math.sin(angle) / this.ratio;
      const down = shift * 0.7;
      const left = x + cos * shift - sin * down;
      const top = y + sin * shift + cos * down;
      pattern.setTransform(new DOMMatrix([cos, sin, -sin, cos, left, top]));
    }
    ctx.fillStyle = pattern ?? color;
    ctx.fill(rule);
  }

  private patternOf(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | null {
    const known = this.patterns.get(color);
    if (known !== undefined) return known;
    const tooth = (this.tooth ??= toothTile());
    const tile = document.createElement('canvas');
    tile.width = tile.height = TOOTH_TILE;
    const t = tile.getContext('2d');
    let pattern: CanvasPattern | null = null;
    if (t && tooth) {
      t.fillStyle = color;
      t.fillRect(0, 0, TOOTH_TILE, TOOTH_TILE);
      t.globalCompositeOperation = 'destination-out';
      t.drawImage(tooth, 0, 0);
      pattern = ctx.createPattern(tile, 'repeat');
    }
    this.patterns.set(color, pattern);
    return pattern;
  }
}

/**
 * Rubs color off along the edge of the current path, within `width` pixels
 * across it, so a shaded shape fades out at its edge instead of ending on a
 * hard line. Nothing is added outside the shape.
 */
export function softenEdges(ctx: CanvasRenderingContext2D, width: number): void {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.strokeStyle = '#000';
  ctx.lineJoin = 'round';
  // Two passes: a wide light one and a narrow heavier one, so the rub
  // grows toward the edge rather than stopping on a line.
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha * EDGE_RUB * 0.45;
  ctx.lineWidth = width * 2;
  ctx.stroke();
  ctx.globalAlpha = alpha * EDGE_RUB * 0.55;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

// The paper's tooth: short strokes, all leaning one way like a hand shading,
// and a few specks, each to take out some of the color under it.
function toothTile(): HTMLCanvasElement | null {
  const tile = document.createElement('canvas');
  tile.width = TOOTH_TILE;
  tile.height = TOOTH_TILE;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.strokeStyle = '#000';
  t.fillStyle = '#000';
  t.lineCap = 'round';
  const lean = -0.6;
  for (let i = 0; i < 900; i++) {
    const x = hash(i, 1, 13) * TOOTH_TILE;
    const y = hash(i, 2, 13) * TOOTH_TILE;
    const length = 3 + hash(i, 3, 13) * 9;
    const angle = lean + (hash(i, 4, 13) - 0.5) * 0.3;
    t.globalAlpha = 0.12 + hash(i, 5, 13) * 0.4;
    t.lineWidth = 0.7 + hash(i, 6, 13) * 0.8;
    // Drawn at each wrap of the tile too, so the pattern has no seams.
    for (const wx of [-TOOTH_TILE, 0, TOOTH_TILE]) {
      for (const wy of [-TOOTH_TILE, 0, TOOTH_TILE]) {
        t.beginPath();
        t.moveTo(x + wx, y + wy);
        t.lineTo(x + wx + Math.cos(angle) * length, y + wy + Math.sin(angle) * length);
        t.stroke();
      }
    }
  }
  for (let i = 0; i < 700; i++) {
    t.globalAlpha = 0.1 + hash(i, 7, 13) * 0.35;
    const size = 0.8 + hash(i, 8, 13) * 1.2;
    t.fillRect(hash(i, 9, 13) * TOOTH_TILE, hash(i, 10, 13) * TOOTH_TILE, size, size);
  }
  return tile;
}
