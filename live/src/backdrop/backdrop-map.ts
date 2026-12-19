// The live map as a quiet backdrop on the calendar page: the same lines,
// ropes and trains as /live, fixed on one busy spot, with no people, cards
// or gestures. It draws only while `running` and keeps no state the page
// could lose.

import { LINE_METERS, ROPE_LINE_PIXELS, lineWidthAt } from '../draw';
import { buildMap, drawnShapes, type RawMap, type Shape, type SubwayMap } from '../geometry';
import { Ink } from '../ink';
import { LineLayers, lookOf } from '../layers';
import { Pencil } from '../pencil';
import { Ropes } from '../ropes';
import { readTheme, type Theme } from '../theme';
import { Fleet } from '../trains';
import { fetchTrains, type LiveTrain } from '../trains-api';
import { View } from '../view';
import { boxAround, cropMap, trainsNear } from './crop';

const POLL_MS = 15000;
// Times Sq-42 St (the 1, 2 and 3), where the 7, the shuttle and the N, Q, R
// and W meet them, with 42 St-Port Authority's A, C and E just west.
const CENTER_STATION = '127';
// Meters each way from there that track is kept for. The widest band shows
// about 1,200 m each way across and 400 m up and down; the rest is room for
// trains to come in already moving.
const MAP_HALF_WIDTH = 3000;
const MAP_HALF_HEIGHT = 2200;
// Frames are drawn at most this often: plenty for trains gliding by, and
// half the work of the screen's own rate.
const FRAME_MS = 1000 / 30;
// Pixels per meter: close enough that each car reads as a car, far enough
// that several lines and their trains are in the band. Wide screens see more.
const PHONE_SCALE = 0.9;
const WIDE_SCALE = 1.1;
const WIDE_PIXELS = 700;
// A train's whole length past the edge still counts as in view.
const VIEW_MARGIN = 200;
// For reduced motion: this many frames of this many seconds each, then the
// picture holds until the next poll.
const STILL_FRAMES = 8;
const STILL_STEP_SECONDS = 0.5;
// Canvas pixels per CSS pixel. The band is faded behind text, where a soft
// picture reads the same as a sharp one, at a quarter of the pixels a
// phone's screen would ask for.
const MAX_RATIO = 1;

/** The map around the backdrop's spot, built from that part of the track only. */
export async function loadBackdropMap(): Promise<SubwayMap> {
  const response = await fetch('/subway-map.json');
  if (!response.ok) throw new Error(`map ${response.status}`);
  const raw = (await response.json()) as RawMap;
  const center = raw.stations.find(([id]) => id === CENTER_STATION);
  if (!center) throw new Error(`no station ${CENTER_STATION}`);
  return buildMap(cropMap(raw, boxAround(center[2], center[3], MAP_HALF_WIDTH, MAP_HALF_HEIGHT)));
}

export class BackdropMap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly view = new View(0, 0, 1, 0, 0);
  private readonly fleet = new Fleet();
  private readonly ink = new Ink();
  private readonly pencil = new Pencil();
  private readonly layers: LineLayers;
  private readonly shapes: Shape[];
  private readonly ropes: Ropes;
  // Routes drawn as one line, fixed at the first theme like on /live.
  private readonly groups = new Map<string, string>();
  private theme: Theme = readTheme();
  private trains: LiveTrain[] = [];
  private clockSkew = 0; // server seconds minus this device's
  private ratio = 1;
  private lastTime = 0;
  private frameRequested = false;
  private viewChanged = true;
  private pollTimer = 0;
  private running = false;
  private settledFrames = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly map: SubwayMap,
    /** Draw one still frame only, for reduced motion. */
    private readonly still: () => boolean,
    /** Called once, when the first frame with trains (or the still frame) is drawn. */
    private readonly onShown: () => void,
  ) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no 2d canvas');
    this.ctx = context;
    this.shapes = drawnShapes(map);
    this.ropes = new Ropes(this.shapes, LINE_METERS, this.groupOf);
    this.layers = new LineLayers(map, lineWidthAt);
    const center = map.stations.get(CENTER_STATION);
    if (center) {
      this.view.cx = center.x;
      this.view.cy = center.y;
    }
    this.resize();
  }

  private readonly groupOf = (route: string): string => {
    let group = this.groups.get(route);
    if (group === undefined) {
      group = lookOf(this.theme, route).marker;
      this.groups.set(route, group);
    }
    return group;
  };

  /** Starts polling trains and drawing; safe to call when already running. */
  start(): void {
    if (this.running) return;
    this.running = true;
    void this.poll();
    this.pollTimer = window.setInterval(() => void this.poll(), POLL_MS);
    this.requestFrame();
  }

  /** Stops polling and drawing, while hidden or scrolled away. */
  stop(): void {
    this.running = false;
    clearInterval(this.pollTimer);
  }

  resize(): void {
    this.ratio = Math.min(window.devicePixelRatio || 1, MAX_RATIO);
    const rect = this.canvas.getBoundingClientRect();
    this.view.width = rect.width;
    this.view.height = rect.height;
    this.view.scale = rect.width < WIDE_PIXELS ? PHONE_SCALE : WIDE_SCALE;
    this.canvas.width = Math.round(rect.width * this.ratio);
    this.canvas.height = Math.round(rect.height * this.ratio);
    this.ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.layers.resize(rect.width, rect.height, this.ratio);
    this.ink.resize(this.canvas.width, this.canvas.height);
    this.viewChanged = true;
    this.settledFrames = 0;
    this.requestFrame();
  }

  /** The page's theme changed: redraw in its colors. */
  retheme(): void {
    this.theme = readTheme();
    this.viewChanged = true;
    this.settledFrames = 0;
    this.requestFrame();
  }

  private async poll(): Promise<void> {
    try {
      const body = await fetchTrains();
      this.clockSkew = body.generatedAt - Date.now() / 1000;
      this.trains = trainsNear(body.trains, this.map);
      this.settledFrames = 0;
      this.requestFrame();
    } catch (error) {
      // A backdrop has nowhere to say so; the lines stay, the trains come
      // back at the next poll.
      console.warn('backdrop trains', error);
    }
  }

  private requestFrame(): void {
    if (this.frameRequested || !this.running) return;
    this.frameRequested = true;
    requestAnimationFrame((time) => {
      this.frame(time);
    });
  }

  private frame(time: number): void {
    this.frameRequested = false;
    if (!this.running) return;
    if (this.lastTime && time - this.lastTime < FRAME_MS - 2) {
      this.requestFrame();
      return;
    }
    const dt = this.lastTime ? Math.min(0.5, (time - this.lastTime) / 1000) : 0;
    this.lastTime = time;
    const { view, layers, fleet, ctx } = this;
    const roped = lineWidthAt(view.scale) >= ROPE_LINE_PIXELS;
    if (this.viewChanged) {
      layers.start(view, this.theme, this.shapes, !roped);
      this.viewChanged = false;
    }
    layers.work();
    const shown = layers.shown;
    ctx.clearRect(0, 0, view.width, view.height);
    if (shown) {
      const [x0, y0, x1, y1] = [
        view.worldX(-VIEW_MARGIN),
        view.worldY(-VIEW_MARGIN),
        view.worldX(view.width + VIEW_MARGIN),
        view.worldY(view.height + VIEW_MARGIN),
      ];
      fleet.inView = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      // A still frame takes a few big steps so trains settle where they
      // are now, then stops.
      const step = this.still() ? STILL_STEP_SECONDS : dt;
      fleet.update(this.map, this.trains, Date.now() / 1000 + this.clockSkew, step, LINE_METERS);
      const layerView = shown.view;
      if (!roped || !shown.withLines) {
        const k = view.scale / layerView.scale;
        ctx.drawImage(
          shown.canvas,
          view.x(layerView.worldX(0)),
          view.y(layerView.worldY(0)),
          layerView.width * k,
          layerView.height * k,
        );
      }
      if (roped) {
        const cars = fleet.cars(view, LINE_METERS, this.groupOf);
        this.ropes.pull(cars);
        this.ropes.step(step);
        const width = lineWidthAt(view.scale);
        this.ink.draw(
          ctx,
          view,
          this.ropes,
          this.theme,
          width,
          this.ratio,
          cars,
          this.groupOf,
          () => false,
        );
      }
      this.pencil.frame(this.ratio);
      fleet.draw(
        ctx,
        view,
        { layerView, layerWidth: lineWidthAt(layerView.scale), lineMeters: LINE_METERS, roped },
        (route) => lookOf(this.theme, route),
        this.pencil,
        this.theme.ink,
      );
    }
    if (shown && !layers.busy && fleet.placed.length) this.settledFrames++;
    // A still frame stops, and first shows, once the lines and the settled
    // trains are on it; a moving one shows with its first trains.
    const settled = this.settledFrames >= STILL_FRAMES;
    if (this.still() ? settled : this.settledFrames > 0) this.shown();
    if (!this.still() || !settled) this.requestFrame();
  }

  private shownOnce = false;
  private shown(): void {
    if (this.shownOnce) return;
    this.shownOnce = true;
    this.onShown();
  }
}
