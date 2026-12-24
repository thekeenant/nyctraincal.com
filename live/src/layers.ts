// The water, parks, lines, stations and shoreline, drawn once per view onto an offscreen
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
import { pointAt, type Box, type Ring, type Shape, type SubwayMap } from './geometry';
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
// Water is a wash as light, under the parks, so the rivers read as water
// without pulling the eye from the lines; in dark mode lighter still, so
// the dark blue lines that cross it stay clear.
const WATER_ALPHA_LIGHT = 0.5;
const WATER_ALPHA_DARK = 0.36;
// Its edge is rubbed soft across up to this many pixels, less zoomed out so
// a river a few pixels wide is not rubbed away.
const WATER_EDGE_PIXELS = 8;
const WATER_EDGE_PER_SCALE = 40;
// Toward the box it is cut to, the water fades out over this many meters,
// so the sketch ends soft instead of on a ruled line.
const WATER_FADE_METERS = 2500;
// The rough drawing of the whole map is this many pixels across.
const OVERVIEW_PIXELS = 1600;

interface Drawing {
  view: View;
  canvas: HTMLCanvasElement;
  stations: StationSpot[];
  /** Whether the lines are in it; zoomed in, the ropes draw them. */
  withLines: boolean;
  /** Its canvas's pixels per pixel of the view. */
  ratio: number;
}

interface Job {
  drawing: Drawing;
  steps: Generator<undefined, void>;
}

export class LineLayers {
  /** The drawing on screen, once there is one. */
  shown: Drawing | null = null;
  private building: Job | null = null;
  /**
   * The water and parks of the whole map, small and rough, made once: shown
   * where a drawing has not reached yet, so no part of the map is ever bare.
   */
  overview: Drawing | null = null;
  /** Whether to keep an overview; a map that never moves needs none. */
  keepsOverview = false;
  private overviewJob: Job | null = null;
  private overviewFor: Theme | null = null;
  private canvases: HTMLCanvasElement[] = [];
  private pencil = new Pencil();
  private ratio = 1;
  /** The box the water is cut to, whose sides are no shore. */
  private readonly waterCut: Box;

  constructor(
    private readonly map: SubwayMap,
    private readonly lineWidthAt: (scale: number) => number,
  ) {
    const boxes = map.water.map((r) => r.box);
    this.waterCut = {
      minX: Math.min(...boxes.map((b) => b.minX)),
      minY: Math.min(...boxes.map((b) => b.minY)),
      maxX: Math.max(...boxes.map((b) => b.maxX)),
      maxY: Math.max(...boxes.map((b) => b.maxY)),
    };
  }

  /** Whether a route is drawn faded: someone picked other lines. */
  faded: (route: string) => boolean = () => false;

  /** Whether the water, parks and shoreline are drawn; a real map under the lines has its own. */
  paper = true;

  /** Whether a drawing for a view is being made. */
  get redrawing(): boolean {
    return this.building !== null;
  }

  get busy(): boolean {
    return this.building !== null || this.overviewJob !== null;
  }

  /** New canvases for a screen of this size; the next build starts fresh. */
  resize(width: number, height: number, ratio: number): void {
    this.ratio = ratio;
    const w = Math.round(width * (1 + 2 * MARGIN) * ratio);
    const h = Math.round(height * (1 + 2 * MARGIN) * ratio);
    this.canvases = [0, 1].map(() => sized(document.createElement('canvas'), w, h));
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
      ratio: this.ratio,
    };
    this.building = { drawing, steps: this.draw(drawing, theme, shapes, withLines) };
    if (this.keepsOverview && this.paper && this.overviewFor !== theme) this.startOverview(theme);
  }

  private startOverview(theme: Theme): void {
    this.overviewFor = theme;
    const { minX, minY, maxX, maxY } = this.waterCut;
    const scale = OVERVIEW_PIXELS / Math.max(maxX - minX, maxY - minY);
    const width = Math.ceil((maxX - minX) * scale);
    const height = Math.ceil((maxY - minY) * scale);
    const drawing: Drawing = {
      view: new View((minX + maxX) / 2, (minY + maxY) / 2, scale, width, height),
      canvas: sized(document.createElement('canvas'), width, height),
      stations: [],
      withLines: false,
      ratio: 1,
    };
    this.overview = null;
    this.overviewJob = { drawing, steps: this.draw(drawing, theme, [], false) };
  }

  /** Runs the drawing for a few milliseconds; the first one to the end. */
  work(): void {
    const start = performance.now();
    const job = this.building;
    if (!job) {
      const { overviewJob } = this;
      while (overviewJob && performance.now() - start < BUDGET_MS) {
        if (!overviewJob.steps.next().done) continue;
        this.overview = overviewJob.drawing;
        this.overviewJob = null;
        return;
      }
      return;
    }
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
    const { view: v, canvas, stations, ratio } = drawing;
    const out = canvas.getContext('2d');
    if (!out) return;
    out.setTransform(ratio, 0, 0, ratio, 0, 0);
    out.clearRect(0, 0, v.width, v.height);
    const width = this.lineWidthAt(v.scale);
    // A real map under the lines has its own water and parks.
    const { water, parks }: { water: Ring[]; parks: Ring[] } = this.paper
      ? this.map
      : { water: [], parks: [] };
    // The water, then the parks: each one path of outlines and holes
    // (islands, ponds) filled even-odd, pinned to the map, which neither
    // moves on. The builder cuts the parks out of the water, so they never
    // overlap.
    yield* this.shadeRings(
      out,
      v,
      water,
      theme.water,
      theme.dark ? WATER_ALPHA_DARK : WATER_ALPHA_LIGHT,
      Math.min(WATER_EDGE_PIXELS, v.scale * WATER_EDGE_PER_SCALE),
      80,
      ratio,
    );
    if (this.paper) this.fadeWaterCut(out, v);
    yield;
    yield* this.shadeRings(
      out,
      v,
      parks,
      theme.park,
      theme.dark ? PARK_ALPHA_DARK : PARK_ALPHA_LIGHT,
      PARK_EDGE_PIXELS,
      60,
      ratio,
    );
    yield;
    // The shoreline, barely there, so the lines have a place to sit: the
    // water's own edge, so line and shading always agree.
    out.globalAlpha = theme.dark ? 0.22 : 0.18;
    const outline = Math.max(1, Math.min(2.5, v.scale * 3));
    // Not on the overview, which is shown stretched: there it would be a band.
    if (drawing !== this.overviewJob?.drawing) {
      strokeOutline(out, v, water, theme.ink, outline, this.waterCut);
    }
    out.globalAlpha = 1;
    yield;
    const visible = shapes.filter((s) => v.sees(s.box, 40));
    // One color at a time, each a single stroke, so a line never darkens
    // itself: in light mode crossings of two colors darken like real ink.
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
      out.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
      out.globalAlpha = (theme.dark ? 0.88 : 0.95) * (dim ? FADED_ALPHA : 1);
      strokeMarker(out, markerPaths(v, list, width), marker, width);
      out.globalCompositeOperation = 'source-over';
      out.globalAlpha = 1;
      yield;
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

  // Shades the visible rings in pencil, rubbed soft at their edges; a
  // step each, as water full of islands is a lot of outline.
  private *shadeRings(
    out: CanvasRenderingContext2D,
    v: View,
    rings: Ring[],
    color: string,
    alpha: number,
    edge: number,
    pass: number,
    ratio: number,
  ): Generator<undefined, void> {
    // Set each time: the overview, at a ratio of its own, takes turns with
    // the drawings.
    this.pencil.frame(ratio);
    out.beginPath();
    for (const ring of rings) {
      if (v.sees(ring.box, 20)) addRingPath(out, v, ring, pass);
    }
    out.globalAlpha = alpha;
    this.pencil.shade(out, color, [v.x(0), v.y(0), 0, pass], false, 'evenodd');
    out.globalAlpha = 1;
    // Nothing else draws on this canvas in between, so the path is kept.
    yield;
    softenEdges(out, edge);
  }

  // Rubs the water out toward each side of the box it is cut to, over
  // WATER_FADE_METERS; only sides near enough to be in the drawing.
  private fadeWaterCut(out: CanvasRenderingContext2D, v: View): void {
    const cut = this.waterCut;
    const fade = WATER_FADE_METERS * v.scale;
    // Each side: where it is on screen, which way is inside, and whether it
    // runs up and down (a left or right side) or across.
    const sides: [number, number, boolean][] = [
      [v.x(cut.minX), 1, true],
      [v.x(cut.maxX), -1, true],
      [v.y(cut.minY), 1, false],
      [v.y(cut.maxY), -1, false],
    ];
    out.save();
    out.globalCompositeOperation = 'destination-out';
    for (const [at, inward, upright] of sides) {
      const end = at + inward * fade;
      const size = upright ? v.width : v.height;
      if (Math.max(at, end) < 0 || Math.min(at, end) > size) continue;
      const gradient = upright
        ? out.createLinearGradient(at, 0, end, 0)
        : out.createLinearGradient(0, at, 0, end);
      gradient.addColorStop(0, '#000');
      gradient.addColorStop(1, 'rgb(0 0 0 / 0)');
      out.fillStyle = gradient;
      // Only from the band's inner end outward: the rest keeps its water.
      const from = inward > 0 ? 0 : Math.max(0, end);
      const to = inward > 0 ? Math.min(size, end) : size;
      if (upright) out.fillRect(from, 0, to - from, v.height);
      else out.fillRect(0, from, v.width, to - from);
    }
    out.restore();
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
