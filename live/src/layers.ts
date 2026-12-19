// The parks, lines, stations and shoreline, drawn once per view onto an offscreen
// canvas a little bigger than the screen. Drawing runs a few milliseconds a
// frame; until it is done the last drawing slides and scales with the view.

import { FADED_ALPHA } from './line-picks';
import {
  addBlob,
  addRingPath,
  bendAt,
  laneOffset,
  lineOf,
  markerPaths,
  seedOf,
  strokeMarker,
  strokeOutline,
} from './draw';
import { pointAt, type Shape, type SubwayMap } from './geometry';
import type { StationSpot } from './people';
import { Pencil, softenEdges } from './pencil';
import type { Look, Theme } from './theme';
import { View } from './view';

export const MARGIN = 0.15; // extra drawing around the view, for panning
const BUDGET_MS = 7;
// Parks are shaded lightly, a wash under the lines, with their edges rubbed
// soft across this many pixels.
const PARK_ALPHA_LIGHT = 0.5;
const PARK_ALPHA_DARK = 0.42;
const PARK_EDGE_PIXELS = 6;

interface Drawing {
  view: View;
  canvas: HTMLCanvasElement;
  stations: StationSpot[];
  /** Whether the lines are in it; zoomed in, the ropes draw them. */
  withLines: boolean;
}

interface Job {
  drawing: Drawing;
  steps: Generator<undefined, void>;
}

export class LineLayers {
  /** The drawing on screen, once there is one. */
  shown: Drawing | null = null;
  private building: Job | null = null;
  private canvases: HTMLCanvasElement[] = [];
  private scratch = document.createElement('canvas');
  private pencil = new Pencil();
  private ratio = 1;

  constructor(
    private readonly map: SubwayMap,
    private readonly lineWidthAt: (scale: number) => number,
  ) {}

  /** Whether a route is drawn faded: someone picked other lines. */
  faded: (route: string) => boolean = () => false;

  get busy(): boolean {
    return this.building !== null;
  }

  /** New canvases for a screen of this size; the next build starts fresh. */
  resize(width: number, height: number, ratio: number): void {
    this.ratio = ratio;
    const w = Math.round(width * (1 + 2 * MARGIN) * ratio);
    const h = Math.round(height * (1 + 2 * MARGIN) * ratio);
    this.canvases = [0, 1].map(() => sized(document.createElement('canvas'), w, h));
    sized(this.scratch, w, h);
    this.shown = null;
    this.building = null;
  }

  /** Starts drawing for `view`, dropping any drawing in progress. */
  start(view: View, theme: Theme, shapes: Shape[], withLines: boolean): void {
    const m = 1 + 2 * MARGIN;
    const canvas = this.canvases.find((c) => c !== this.shown?.canvas);
    if (!canvas) return;
    const drawing: Drawing = {
      view: new View(view.cx, view.cy, view.scale, view.width * m, view.height * m),
      canvas,
      stations: [],
      withLines,
    };
    this.building = { drawing, steps: this.draw(drawing, theme, shapes, withLines) };
  }

  /** Runs the drawing for a few milliseconds; the first one to the end. */
  work(): void {
    const job = this.building;
    if (!job) return;
    const start = performance.now();
    while (!this.shown || performance.now() - start < BUDGET_MS) {
      if (job.steps.next().done) {
        this.shown = job.drawing;
        this.building = null;
        return;
      }
    }
  }

  // Draws lines and stations for one view, yielding after each color so the
  // work spreads over animation frames.
  // Zoomed in, the ropes draw the lines every frame: this draws only the
  // shoreline and finds the stations.
  private *draw(
    drawing: Drawing,
    theme: Theme,
    shapes: Shape[],
    withLines: boolean,
  ): Generator<undefined, void> {
    const { view: v, canvas, stations } = drawing;
    const out = canvas.getContext('2d');
    const sc = this.scratch.getContext('2d');
    if (!out || !sc) return;
    out.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    sc.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    out.clearRect(0, 0, v.width, v.height);
    const width = this.lineWidthAt(v.scale);
    // The parks, one path so where outlines overlap they shade as one.
    out.beginPath();
    for (const ring of this.map.parks) {
      if (v.sees(ring.box, 20)) addRingPath(out, v, ring, 60);
    }
    this.pencil.frame(this.ratio);
    out.globalAlpha = theme.dark ? PARK_ALPHA_DARK : PARK_ALPHA_LIGHT;
    // Pinned to the map, which parks never move on.
    this.pencil.shade(out, theme.park, [v.x(0), v.y(0), 0, 0], false);
    out.globalAlpha = 1;
    softenEdges(out, PARK_EDGE_PIXELS);
    yield;
    // The shoreline, barely there, so the lines have a place to sit.
    out.globalAlpha = theme.dark ? 0.22 : 0.18;
    const outline = Math.max(1, Math.min(2.5, v.scale * 3));
    for (const ring of this.map.land) {
      if (v.sees(ring.box, 20)) strokeOutline(out, v, ring, theme.ink, outline);
    }
    out.globalAlpha = 1;
    yield;
    const visible = shapes.filter((s) => v.sees(s.box, 40));
    // One color at a time onto scratch, so a line never darkens itself, then
    // onto the drawing: in light mode crossings darken like real ink.
    // Lines someone did not pick are drawn apart, faded.
    const byColor = new Map<string, Shape[]>();
    for (const s of visible) {
      const key = `${lookOf(theme, s.route).marker}|${this.faded(s.route) ? 'faded' : ''}`;
      const list = byColor.get(key);
      if (list) list.push(s);
      else byColor.set(key, [s]);
    }
    for (const [key, list] of withLines ? byColor : []) {
      const [marker = '', dim] = key.split('|');
      sc.clearRect(0, 0, v.width, v.height);
      strokeMarker(sc, markerPaths(v, list, width), marker, width);
      yield;
      out.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
      out.globalAlpha = (theme.dark ? 0.88 : 0.95) * (dim ? FADED_ALPHA : 1);
      out.drawImage(this.scratch, 0, 0, v.width, v.height);
      out.globalCompositeOperation = 'source-over';
      out.globalAlpha = 1;
    }
    if (width < 4) return;
    const seen = new Set<string>();
    for (const s of visible) {
      const offset = laneOffset(s, width);
      out.fillStyle = lookOf(theme, s.route).station;
      out.beginPath();
      for (const [id, d] of s.stops) {
        const key = lineOf(s.route) + id;
        if (seen.has(key)) continue;
        seen.add(key);
        const p = pointAt(s, d);
        const wx = p.x - (p.dy * offset) / v.scale;
        const wy = p.y + (p.dx * offset) / v.scale;
        const x = v.x(wx);
        const y = v.y(wy);
        if (x < -20 || y < -20 || x > v.width + 20 || y > v.height + 20) continue;
        const [dx, dy] = bendAt(wx, wy, v.scale);
        if (withLines) addBlob(out, x + dx, y + dy, width * 0.34, width * 0.34, seedOf(key));
        stations.push({ id, x: p.x, y: p.y });
      }
      out.fill();
    }
  }
}

export function lookOf(theme: Theme, route: string): Look {
  const look = theme.byLine.get(lineOf(route)) ?? theme.byLine.get('S');
  if (!look) throw new Error(`no look for ${route}`);
  return look;
}

function sized(canvas: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  canvas.width = w;
  canvas.height = h;
  return canvas;
}
