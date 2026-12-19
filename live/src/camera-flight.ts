// A smooth move of the whole camera to a place and zoom, such as out to a
// followed person's whole trip, and the place and zoom that fit a box.

const FLIGHT_MS = 700;
// Room around a fitted box, in pixels, for anything drawn at its edges.
const FIT_PAD_PIXELS = 48;

/** Where the camera looks (map meters) and how far in (pixels a meter). */
export type Camera = [cx: number, cy: number, scale: number];

/**
 * The camera that shows the box [x0, y0, x1, y1] (map meters) whole around
 * the screen point `middle`, on a screen `width` by `height`.
 */
export function fitBox(
  [x0, y0, x1, y1]: [number, number, number, number],
  width: number,
  height: number,
  [sx, sy]: [number, number],
  clampScale: (scale: number) => number,
): Camera {
  // The room around `middle` is twice its distance to the nearer edge.
  const w = Math.max(80, 2 * Math.min(sx, width - sx) - 2 * FIT_PAD_PIXELS);
  const h = Math.max(80, 2 * Math.min(sy, height - sy) - 2 * FIT_PAD_PIXELS);
  const scale = clampScale(Math.min(w / Math.max(1, x1 - x0), h / Math.max(1, y1 - y0)));
  return [
    (x0 + x1) / 2 - (sx - width / 2) / scale,
    (y0 + y1) / 2 - (sy - height / 2) / scale,
    scale,
  ];
}

/** A flight from one camera to another, eased in and out. */
export class Flight {
  constructor(
    private readonly from: Camera,
    private readonly to: Camera,
    private readonly start: number,
  ) {}

  /** The camera at `time` (ms), and whether the flight is over. */
  at(time: number): [Camera, boolean] {
    const t = Math.min(1, Math.max(0, (time - this.start) / FLIGHT_MS));
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const [fx, fy, fs] = this.from;
    const [tx, ty, ts] = this.to;
    // Zoom moves evenly in ratio, so it does not rush at the far end.
    return [[fx + (tx - fx) * e, fy + (ty - fy) * e, fs * (ts / fs) ** e], t >= 1];
  }
}
