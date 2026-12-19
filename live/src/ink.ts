// Draws the ropes every frame, zoomed in: every color multiplied onto one
// sheet so crossings darken like ink,
// with the paper's grain taken out of them so the edges come out rough, like
// marker on paper. Lines stop short of trains' hitboxes, each piece ending in
// a round marker tip: the train is the line where it is.

import { hash } from './draw';
import { lookOf } from './layers';
import { Hitboxes, type Box } from './hitboxes';
import { FADED_ALPHA } from './line-picks';
import type { Car, Ropes, Strand } from './ropes';
import type { Theme } from './theme';
import type { View } from './view';

// Nodes this far outside the screen, in pixels, are still drawn, so lines
// run off the edge.
const MARGIN = 40;
const GRAIN_TILE = 160;
// Paper between a line's tip and a train, in meters.
const TIP_GAP_METERS = 1;

export class Ink {
  private readonly lines = document.createElement('canvas');
  private grain: CanvasPattern | null = null;

  resize(width: number, height: number): void {
    this.lines.width = width;
    this.lines.height = height;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    view: View,
    ropes: Ropes,
    theme: Theme,
    width: number,
    ratio: number,
    cars: Car[],
    groupOf: (route: string) => string,
    faded: (route: string) => boolean,
  ): void {
    const lines = this.lines.getContext('2d');
    if (!lines) return;
    const minX = view.worldX(-MARGIN);
    const maxX = view.worldX(view.width + MARGIN);
    const minY = view.worldY(-MARGIN);
    const maxY = view.worldY(view.height + MARGIN);
    const byColor = new Map<
      string,
      { strands: [Strand, number, number][]; marker: string; station: string; faded: boolean }
    >();
    for (const [strand, [lo, hi]] of ropes.stretches(minX, minY, maxX, maxY)) {
      // Lines someone did not pick are drawn apart, faded.
      const dim = faded(strand.route);
      const key = `${groupOf(strand.route)}|${dim ? 'faded' : ''}`;
      const group = byColor.get(key);
      const stretch: [Strand, number, number] = [strand, lo, hi];
      if (group) group.strands.push(stretch);
      else {
        const look = lookOf(theme, strand.route);
        byColor.set(key, {
          strands: [stretch],
          marker: look.marker,
          station: look.station,
          faded: dim,
        });
      }
    }
    // Each car's hitbox, grown by the tip's radius and a gap, so the round
    // end of a line stopping there sits just clear of the car.
    const grow = width / view.scale / 2 + TIP_GAP_METERS;
    // A train cuts only its own track's line: the line beside it, for the
    // other direction or another route, runs on untouched.
    const byTrack = new Map<string, Box[]>();
    for (const car of cars) {
      const box: Box = {
        cx: car.cx,
        cy: car.cy,
        ux: car.hx,
        uy: car.hy,
        halfLength: car.length / 2 + grow,
        halfWidth: car.width / 2 + grow,
      };
      const list = byTrack.get(car.track);
      if (list) list.push(box);
      else byTrack.set(car.track, [box]);
    }
    const boxesOf = new Map([...byTrack].map(([track, list]) => [track, new Hitboxes(list)]));
    const none = new Hitboxes([]);
    lines.setTransform(1, 0, 0, 1, 0, 0);
    lines.clearRect(0, 0, this.lines.width, this.lines.height);
    // Every color is stroked straight onto one sheet, multiplied so crossings
    // darken like marker over marker: one full-screen pass for all of them,
    // not one per color.
    lines.setTransform(ratio, 0, 0, ratio, 0, 0);
    lines.lineCap = 'round';
    lines.lineJoin = 'round';
    lines.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
    const alpha = theme.dark ? 0.88 : 0.95;
    for (const { strands, marker: color, station, faded: dim } of byColor.values()) {
      lines.globalAlpha = alpha * (dim ? FADED_ALPHA : 1);
      const path = new Path2D();
      const stops = new Path2D();
      const dots: number[] = [];
      for (const [strand, lo, hi] of strands) {
        tracePaths(
          path,
          stops,
          view,
          ropes,
          strand,
          lo,
          hi,
          boxesOf.get(strand.track) ?? none,
          width,
          minX,
          minY,
          maxX,
          maxY,
          dots,
        );
      }
      lines.strokeStyle = color;
      lines.lineWidth = width;
      lines.stroke(path);
      lines.fillStyle = station;
      lines.fill(stops);
    }
    lines.globalAlpha = 1;
    lines.setTransform(1, 0, 0, 1, 0, 0);
    // The grain is fixed to the map, so it moves with it and never flickers.
    lines.globalCompositeOperation = 'destination-out';
    const grain = (this.grain ??= grainPattern(lines));
    if (grain) {
      const ox = ((view.x(0) * ratio) % GRAIN_TILE) - GRAIN_TILE;
      const oy = ((view.y(0) * ratio) % GRAIN_TILE) - GRAIN_TILE;
      grain.setTransform(new DOMMatrix([1, 0, 0, 1, ox, oy]));
      lines.fillStyle = grain;
      lines.fillRect(0, 0, this.lines.width, this.lines.height);
    }
    lines.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.lines, 0, 0);
    ctx.restore();
  }
}

// Adds a strand's visible pieces to `path` as smooth curves through its
// nodes, each piece stopping at the hitboxes it meets, and its stations
// (those not under a train) to `stops`.
function tracePaths(
  path: Path2D,
  stops: Path2D,
  view: View,
  ropes: Ropes,
  strand: Strand,
  lo: number,
  hi: number,
  boxes: Hitboxes,
  width: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  dots: number[],
): void {
  const n = strand.x.length;
  const xs: number[] = [];
  const ys: number[] = [];
  const end = (): void => {
    if (xs.length >= 2) addSmooth(path, xs, ys);
    xs.length = 0;
    ys.length = 0;
  };
  const add = (x: number, y: number): void => {
    xs.push(view.x(x));
    ys.push(view.y(y));
  };
  const node = (i: number): [number, number] => {
    const [ox, oy] = ropes.offset(strand, i);
    return [(strand.x[i] ?? 0) + ox, (strand.y[i] ?? 0) + oy];
  };
  const seen = (x: number, y: number): boolean => x >= minX && x <= maxX && y >= minY && y <= maxY;
  // Nodes move at most a few meters off their place, so a node whose place
  // is well off screen is skipped without working out where it moved.
  const near = (i: number): boolean => {
    const x = strand.x[i] ?? 0;
    const y = strand.y[i] ?? 0;
    return x >= minX - 20 && x <= maxX + 20 && y >= minY - 20 && y <= maxY + 20;
  };
  const first = Math.max(0, lo - 1);
  const last = Math.min(n - 1, hi + 1);
  let [ax, ay] = near(first) ? node(first) : [0, 0];
  for (let i = first; i < last; i++) {
    if (!near(i) && !near(i + 1)) {
      end();
      continue;
    }
    if (!near(i)) [ax, ay] = node(i);
    const [bx, by] = node(i + 1);
    if (!seen(ax, ay) && !seen(bx, by)) {
      end();
    } else {
      const parts = boxes.outside(ax, ay, bx, by);
      if (!parts.length) end();
      for (const [t0, t1] of parts) {
        if (t0 > 0 || !xs.length) {
          end();
          add(ax + (bx - ax) * t0, ay + (by - ay) * t0);
        }
        add(ax + (bx - ax) * t1, ay + (by - ay) * t1);
        if (t1 < 1) end();
      }
    }
    ax = bx;
    ay = by;
  }
  end();
  const r = width * 0.45;
  for (const [, i] of strand.stops) {
    if (i < first || i > last) continue;
    const [x, y] = node(i);
    if (!seen(x, y) || boxes.contains(x, y)) continue;
    const sx = view.x(x);
    const sy = view.y(y);
    // Routes sharing a track (the 4, 5 and 6, and each route's variants)
    // each list the station: one dot is drawn where they land together.
    if (overlapsDot(dots, sx, sy, r * 1.6)) continue;
    dots.push(sx, sy);
    stops.moveTo(sx + r, sy);
    stops.arc(sx, sy, r, 0, Math.PI * 2);
  }
}

function overlapsDot(dots: number[], x: number, y: number, reach: number): boolean {
  for (let k = 0; k < dots.length; k += 2) {
    if (Math.abs((dots[k] ?? 0) - x) < reach && Math.abs((dots[k + 1] ?? 0) - y) < reach)
      return true;
  }
  return false;
}

// A smooth curve through points: quadratic pieces between midpoints, with
// the ends on the first and last points.
function addSmooth(path: Path2D, xs: number[], ys: number[]): void {
  const n = xs.length;
  path.moveTo(xs[0] ?? 0, ys[0] ?? 0);
  if (n === 2) {
    path.lineTo(xs[1] ?? 0, ys[1] ?? 0);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const mx = ((xs[i] ?? 0) + (xs[i + 1] ?? 0)) / 2;
    const my = ((ys[i] ?? 0) + (ys[i + 1] ?? 0)) / 2;
    path.quadraticCurveTo(
      xs[i] ?? 0,
      ys[i] ?? 0,
      i === n - 2 ? (xs[n - 1] ?? 0) : mx,
      i === n - 2 ? (ys[n - 1] ?? 0) : my,
    );
  }
}

// Specks of paper showing through the ink.
function grainPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = GRAIN_TILE;
  tile.height = GRAIN_TILE;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.fillStyle = '#000';
  for (let i = 0; i < 2600; i++) {
    t.globalAlpha = 0.08 + hash(i, 5, 11) * 0.3;
    const size = 1 + hash(i, 6, 11) * 1.6;
    t.fillRect(hash(i, 1, 11) * GRAIN_TILE, hash(i, 2, 11) * GRAIN_TILE, size, size);
  }
  return ctx.createPattern(tile, 'repeat');
}
