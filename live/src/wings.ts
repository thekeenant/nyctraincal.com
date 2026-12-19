// A pair of small pencilled wings that carry a finished train away: drawn
// at its middle car, beating as it rises and fades.

import { addBlob } from './draw';

// How high a leaving train rises, in pixels, by the time it is gone.
export const RISE_PIXELS = 40;
// Wing beats over the whole flight.
const BEATS = 3;

/**
 * Draws wings either side of a car at (x, y) facing `angle`, `carWidth`
 * pixels wide, `gone` from 0 as it takes off to 1 as it vanishes.
 */
export function drawWings(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  carWidth: number,
  gone: number,
  ink: string,
  seed: number,
): void {
  const span = Math.max(14, carWidth * 2.4);
  const flap = Math.sin(gone * Math.PI * 2 * BEATS) * 0.45;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(1, side);
    // Up from the car's side, tilted by the beat.
    ctx.translate(0, carWidth / 2);
    ctx.rotate(0.35 + flap);
    ctx.beginPath();
    // Four feathers fanned out from the root, longest at the front, each a
    // soft blob reaching away from the car.
    for (let f = 0; f < 4; f++) {
      const tilt = 0.5 - f * 0.32;
      const reach = span * (1 - f * 0.17);
      ctx.save();
      ctx.rotate(tilt);
      addBlob(ctx, 0, reach / 2, span * 0.13, reach / 2, seed + f * 11 + (side > 0 ? 5 : 0));
      ctx.restore();
    }
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(1, carWidth * 0.08);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}
