// Draws the ropes every frame, zoomed in: every color multiplied straight
// onto the map so crossings darken like ink, in a color with the paper's
// grain taken out of it so the edges come out rough, like marker on paper.
// Lines stop short of trains' hitboxes, each piece ending in a round marker
// tip: the train is the line where it is.

import { hash, ROPE_LINE_PIXELS } from './draw';
import { lookOf } from './layers';
import { Hitboxes, type Box } from './hitboxes';
import { lineCovers } from './line-covers';
import { FADED_ALPHA } from './line-picks';
import { addSmooth, PIECE_NODES, StillPaths } from './still-paths';
import type { Car, Ropes, Strand } from './ropes';
import type { Theme } from './theme';
import type { View } from './view';

// Nodes this far outside the screen, in pixels, are still drawn, so lines
// run off the edge.
const MARGIN = 40;
const GRAIN_TILE = 160;
// Paper between a line's tip and a train, in meters.
const TIP_GAP_METERS = 1;

interface Group {
  strands: [Strand, number, number][];
  marker: string;
  station: string;
  faded: boolean;
}

export class Ink {
  private readonly markers = new Map<string, CanvasPattern | null>();
  private readonly still = new StillPaths();
  private readonly covers = new WeakMap<Ropes, ReturnType<typeof lineCovers>>();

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
    const minX = view.worldX(-MARGIN);
    const maxX = view.worldX(view.width + MARGIN);
    const minY = view.worldY(-MARGIN);
    const maxY = view.worldY(view.height + MARGIN);
    // Zoomed out, until the drawing with the lines in it is done, the lines
    // are drawn at rest and with only the detail that shows: the view holds
    // most of the city, and nothing on a line this thin can be seen to move.
    const far = width < ROPE_LINE_PIXELS;
    let covers = this.covers.get(ropes);
    if (!covers) this.covers.set(ropes, (covers = lineCovers(ropes.strands)));
    const byColor = new Map<string, Group>();
    const visible: Iterable<[Strand, [number, number]]> = far
      ? [...ropes.within(minX, minY, maxX, maxY)].map((s) => [s, [0, s.x.length - 1]])
      : ropes.stretches(minX, minY, maxX, maxY);
    for (const [strand, [lo, hi]] of visible) {
      // Lines someone did not pick are drawn apart, faded.
      const dim = faded(strand.route);
      const key = `${groupOf(strand.route)}|${dim ? 'faded' : ''}`;
      const group = byColor.get(key);
      const stretch: [Strand, number, number] = [strand, lo, hi];
      if (group) group.strands.push(stretch);
      else {
        const { marker, station } = lookOf(theme, strand.route);
        byColor.set(key, { strands: [stretch], marker, station, faded: dim });
      }
    }
    // Everything here is in meters, the view's own scale and place set on
    // the canvas, so a line at rest is the same path every frame.
    const meters = width / view.scale;
    const boxesOf = boxesByTrack(cars, meters / 2 + TIP_GAP_METERS);
    const none = new Hitboxes([]);
    const zoom = view.scale * ratio;
    const left = view.x(0) * ratio;
    const top = view.y(0) * ratio;
    // The grain is fixed to the map, so it moves with it and never flickers,
    // and is as fine at any zoom: a pixel of it is a pixel of the screen.
    const grain = new DOMMatrix([1 / zoom, 0, 0, 1 / zoom, 0, 0]);
    ctx.save();
    ctx.setTransform(zoom, 0, 0, zoom, left, top);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = meters;
    ctx.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
    const alpha = theme.dark ? 0.88 : 0.95;
    for (const { strands, marker, station, faded: dim } of byColor.values()) {
      ctx.globalAlpha = alpha * (dim ? FADED_ALPHA : 1);
      const path = new Path2D();
      const stops = new Path2D();
      const dots: number[] = [];
      for (const [strand, lo, hi] of strands) {
        // Where another strand drawn the same way covers this one.
        const own = covers.get(strand) ?? [];
        const hidden = (from: number, to: number): boolean => {
          for (let piece = from / PIECE_NODES; piece * PIECE_NODES < to; piece++) {
            const cover = own[piece];
            if (!cover || faded(cover.route) !== dim) return false;
          }
          return true;
        };
        if (far) {
          for (const piece of this.still.farPieces(
            strand,
            view.scale,
            minX,
            minY,
            maxX,
            maxY,
            hidden,
          )) {
            path.addPath(piece);
          }
          continue;
        }
        const boxes = boxesOf.get(strand.track) ?? none;
        for (const [from, to, still] of this.still.pieces(strand, lo - 1, hi + 1, hidden)) {
          if (still) path.addPath(still);
          else tracePath(path, ropes, strand, from, to, boxes);
        }
        addStops(stops, ropes, strand, lo - 1, hi + 1, boxes, meters * 0.45, dots);
      }
      ctx.strokeStyle = this.inked(ctx, marker, grain);
      ctx.stroke(path);
      ctx.fillStyle = this.inked(ctx, station, grain);
      ctx.fill(stops);
    }
    ctx.restore();
  }

  // A color as a marker lays it down, its grain set in place for this frame.
  private inked(
    ctx: CanvasRenderingContext2D,
    color: string,
    grain: DOMMatrix,
  ): CanvasPattern | string {
    let pattern = this.markers.get(color);
    if (pattern === undefined) {
      pattern = markerPattern(ctx, color);
      this.markers.set(color, pattern);
    }
    pattern?.setTransform(grain);
    return pattern ?? color;
  }
}

// Each car's hitbox by the track it runs on, grown by the tip's radius and a
// gap, so the round end of a line stopping there sits just clear of the car.
// A train cuts only its own track's line: the line beside it, for the other
// direction or another route, runs on untouched.
function boxesByTrack(cars: Car[], grow: number): Map<string, Hitboxes> {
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
  return new Map([...byTrack].map(([track, list]) => [track, new Hitboxes(list)]));
}

// Adds a strand's nodes from `from` to `to` to `path` as smooth curves where
// they are now, each piece stopping at the hitboxes it meets.
function tracePath(
  path: Path2D,
  ropes: Ropes,
  strand: Strand,
  from: number,
  to: number,
  boxes: Hitboxes,
): void {
  const xs: number[] = [];
  const ys: number[] = [];
  const end = (): void => {
    if (xs.length >= 2) addSmooth(path, xs, ys);
    xs.length = 0;
    ys.length = 0;
  };
  let [ax, ay] = nodeAt(ropes, strand, from);
  for (let i = from; i < to; i++) {
    const [bx, by] = nodeAt(ropes, strand, i + 1);
    const parts = boxes.outside(ax, ay, bx, by);
    if (!parts.length) end();
    for (const [t0, t1] of parts) {
      if (t0 > 0 || !xs.length) {
        end();
        xs.push(ax + (bx - ax) * t0);
        ys.push(ay + (by - ay) * t0);
      }
      xs.push(ax + (bx - ax) * t1);
      ys.push(ay + (by - ay) * t1);
      if (t1 < 1) end();
    }
    ax = bx;
    ay = by;
  }
  end();
}

// Adds a strand's stations from node `from` to `to` that no train covers.
function addStops(
  stops: Path2D,
  ropes: Ropes,
  strand: Strand,
  from: number,
  to: number,
  boxes: Hitboxes,
  r: number,
  dots: number[],
): void {
  for (const [, i] of strand.stops) {
    if (i < from || i > to) continue;
    const [x, y] = nodeAt(ropes, strand, i);
    if (boxes.contains(x, y)) continue;
    // Routes sharing a track (the 4, 5 and 6, and each route's variants)
    // each list the station: one dot is drawn where they land together.
    if (overlapsDot(dots, x, y, r * 1.6)) continue;
    dots.push(x, y);
    stops.moveTo(x + r, y);
    stops.arc(x, y, r, 0, Math.PI * 2);
  }
}

function nodeAt(ropes: Ropes, strand: Strand, i: number): [number, number] {
  const [ox, oy] = ropes.offset(strand, i);
  return [(strand.x[i] ?? 0) + ox, (strand.y[i] ?? 0) + oy];
}

function overlapsDot(dots: number[], x: number, y: number, reach: number): boolean {
  for (let k = 0; k < dots.length; k += 2) {
    if (Math.abs((dots[k] ?? 0) - x) < reach && Math.abs((dots[k + 1] ?? 0) - y) < reach)
      return true;
  }
  return false;
}

// A color with specks of paper showing through it.
function markerPattern(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = GRAIN_TILE;
  tile.height = GRAIN_TILE;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.fillStyle = color;
  t.fillRect(0, 0, GRAIN_TILE, GRAIN_TILE);
  t.globalCompositeOperation = 'destination-out';
  t.fillStyle = '#000';
  for (let i = 0; i < 2600; i++) {
    t.globalAlpha = 0.08 + hash(i, 5, 11) * 0.3;
    const size = 1 + hash(i, 6, 11) * 1.6;
    t.fillRect(hash(i, 1, 11) * GRAIN_TILE, hash(i, 2, 11) * GRAIN_TILE, size, size);
  }
  return ctx.createPattern(tile, 'repeat');
}
