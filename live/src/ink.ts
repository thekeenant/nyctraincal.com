// Draws the ropes every frame, zoomed in: each color onto its own sheet so a
// line never darkens itself, then together so crossings darken like ink,
// with the paper's grain taken out of them so the edges come out rough, like
// marker on paper. Under a train its line is not drawn: the train is the line.

import { hash } from './draw';
import { lookOf } from './layers';
import type { Car, Ropes, Strand } from './ropes';
import type { Theme } from './theme';
import type { View } from './view';

// Nodes this far outside the screen, in pixels, are still drawn, so lines
// run off the edge.
const MARGIN = 40;
const GRAIN_TILE = 160;

export class Ink {
  private readonly sheet = document.createElement('canvas');
  private readonly lines = document.createElement('canvas');
  private grain: CanvasPattern | null = null;

  resize(width: number, height: number): void {
    for (const c of [this.sheet, this.lines]) {
      c.width = width;
      c.height = height;
    }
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
    carWidth: number,
  ): void {
    const sheet = this.sheet.getContext('2d');
    const lines = this.lines.getContext('2d');
    if (!sheet || !lines) return;
    const minX = view.worldX(-MARGIN);
    const maxX = view.worldX(view.width + MARGIN);
    const minY = view.worldY(-MARGIN);
    const maxY = view.worldY(view.height + MARGIN);
    const byColor = new Map<string, { strands: Strand[]; marker: string; station: string }>();
    for (const strand of ropes.within(minX, minY, maxX, maxY)) {
      const key = groupOf(strand.route);
      const group = byColor.get(key);
      if (group) group.strands.push(strand);
      else {
        const look = lookOf(theme, strand.route);
        byColor.set(key, { strands: [strand], marker: look.marker, station: look.station });
      }
    }
    const outlines = trainOutlines(view, cars);
    lines.setTransform(1, 0, 0, 1, 0, 0);
    lines.clearRect(0, 0, this.lines.width, this.lines.height);
    for (const { strands, marker: color, station } of byColor.values()) {
      sheet.setTransform(1, 0, 0, 1, 0, 0);
      sheet.clearRect(0, 0, this.sheet.width, this.sheet.height);
      sheet.setTransform(ratio, 0, 0, ratio, 0, 0);
      const path = new Path2D();
      const stops = new Path2D();
      for (const strand of strands) {
        tracePaths(path, stops, view, ropes, strand, width, minX, minY, maxX, maxY);
      }
      sheet.lineCap = 'round';
      sheet.lineJoin = 'round';
      sheet.strokeStyle = color;
      // A faint wider stroke under the line softens its edge.
      sheet.globalAlpha = 0.3;
      sheet.lineWidth = width + 1.5;
      sheet.stroke(path);
      sheet.globalAlpha = 1;
      sheet.lineWidth = width;
      sheet.stroke(path);
      sheet.fillStyle = station;
      sheet.fill(stops);
      lines.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
      lines.globalAlpha = theme.dark ? 0.88 : 0.95;
      lines.drawImage(this.sheet, 0, 0);
    }
    lines.globalAlpha = 1;
    // Under a train every line is gone, its own and any it crosses, cut at
    // the train's outline every frame: the train is the line there.
    lines.setTransform(ratio, 0, 0, ratio, 0, 0);
    lines.globalCompositeOperation = 'destination-out';
    lines.lineCap = 'butt';
    lines.lineJoin = 'round';
    lines.lineWidth = carWidth;
    lines.stroke(outlines);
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

// Adds a strand's visible runs to `path` as smooth curves through its nodes,
// and its stations to `stops`.
function tracePaths(
  path: Path2D,
  stops: Path2D,
  view: View,
  ropes: Ropes,
  strand: Strand,
  width: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): void {
  const n = strand.x.length;
  const xs: number[] = [];
  const ys: number[] = [];
  const flush = (): void => {
    if (xs.length >= 2) addSmooth(path, xs, ys);
    xs.length = 0;
    ys.length = 0;
  };
  for (let i = 0; i < n; i++) {
    const bx = strand.x[i] ?? 0;
    const by = strand.y[i] ?? 0;
    const inside = bx >= minX && bx <= maxX && by >= minY && by <= maxY;
    if (!inside) {
      // One node past the edge keeps the line running off screen.
      if (xs.length) {
        const [ox, oy] = ropes.offset(strand, i);
        xs.push(view.x(bx + ox));
        ys.push(view.y(by + oy));
      }
      flush();
      continue;
    }
    const [ox, oy] = ropes.offset(strand, i);
    if (!xs.length && i > 0) {
      const [px, py] = ropes.offset(strand, i - 1);
      xs.push(view.x((strand.x[i - 1] ?? 0) + px));
      ys.push(view.y((strand.y[i - 1] ?? 0) + py));
    }
    xs.push(view.x(bx + ox));
    ys.push(view.y(by + oy));
  }
  flush();
  const r = width * 0.45;
  for (const [, i] of strand.stops) {
    const bx = strand.x[i] ?? 0;
    const by = strand.y[i] ?? 0;
    if (bx < minX || bx > maxX || by < minY || by > maxY) continue;
    const [ox, oy] = ropes.offset(strand, i);
    const x = view.x(bx + ox);
    const y = view.y(by + oy);
    stops.moveTo(x + r, y);
    stops.arc(x, y, r, 0, Math.PI * 2);
  }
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

// Each train's outline as a path down the middle of its cars, front to back;
// stroked as wide as a car it covers the train exactly.
function trainOutlines(view: View, cars: Car[]): Path2D {
  const byTrain = new Map<string, Car[]>();
  for (const car of cars) {
    const list = byTrain.get(car.train);
    if (list) list.push(car);
    else byTrain.set(car.train, [car]);
  }
  const path = new Path2D();
  for (const list of byTrain.values()) {
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last) continue;
    const at = (car: Car, ahead: number): [number, number] => [
      view.x(car.x + car.ox + car.hx * ahead),
      view.y(car.y + car.oy + car.hy * ahead),
    ];
    path.moveTo(...at(first, first.half));
    for (const car of list) path.lineTo(...at(car, 0));
    path.lineTo(...at(last, -last.half));
  }
  return path;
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
