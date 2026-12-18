// The live map page: loads the track once, polls train positions, and draws
// the hand-drawn lines once per view, with trains and people gliding over
// them every frame.

import { paperTile } from './draw';
import { loadMap, type Shape, type SubwayMap } from './geometry';
import { LineLayers, lookOf } from './layers';
import { Crowd } from './people';
import { readTheme, type Theme } from './theme';
import { CAR_WIDTH_LINES, Fleet, RIDER_SIZE } from './trains';
import { fetchTrains, type LiveTrain } from './trains-api';
import { View } from './view';

const POLL_MS = 15000;
const SETTLE_MS = 180; // redraw the lines this long after the view stops moving
const MIN_SCALE = 0.02; // pixels per meter
const MAX_SCALE = 6;
// The marker line is drawn this many meters wide (a real track pair is
// about 10), never thinner than a pen.
const LINE_METERS = 12;
const MIN_LINE_PIXELS = 2.5;
// Walkers show once a line is this many pixels wide, where one reads as a
// person.
const PEOPLE_LINE_PIXELS = 6;

function lineWidthAt(scale: number): number {
  return Math.max(MIN_LINE_PIXELS, scale * LINE_METERS);
}

function element<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`#${id} is missing`);
  return found;
}

const canvas = element('map', HTMLCanvasElement);
const statusEl = element('status', HTMLElement);
const context = canvas.getContext('2d');
if (!context) throw new Error('no 2d canvas');
const ctx = context;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const view = new View(0, 0, 1, 0, 0);
const fleet = new Fleet();
let map: SubwayMap | null = null;
let layers: LineLayers | null = null;
let crowd: Crowd | null = null;
let trackShapes: Shape[] = [];
let trains: LiveTrain[] = [];
let clockSkew = 0; // server seconds minus this device's
let theme: Theme = readTheme();
let ratio = 1;
let lastTime = 0;
let lastInput = 0;
let viewMovedAt = 0;
let viewMoved = true;

// ---- Theme and size ------------------------------------------------------

function applyTheme(): void {
  theme = readTheme();
  // The paper is the canvas's CSS background, so the browser composites it
  // instead of the page repainting it every frame.
  canvas.style.backgroundImage = `url(${paperTile(theme.paper, theme.grain)})`;
  viewMoved = true;
  viewMovedAt = 0;
  requestFrame();
}

function resize(): void {
  ratio = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  view.width = rect.width;
  view.height = rect.height;
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  layers?.resize(rect.width, rect.height, ratio);
  viewMoved = true;
  viewMovedAt = 0;
  requestFrame();
}

function moved(): void {
  viewMoved = true;
  viewMovedAt = performance.now();
  lastInput = viewMovedAt;
  requestFrame();
}

function zoomAt(factor: number, sx: number, sy: number): void {
  const wx = view.worldX(sx);
  const wy = view.worldY(sy);
  view.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor));
  view.cx = wx - (sx - view.width / 2) / view.scale;
  view.cy = wy - (sy - view.height / 2) / view.scale;
  moved();
}

function panBy(dx: number, dy: number): void {
  view.cx -= dx / view.scale;
  view.cy -= dy / view.scale;
  moved();
}

// Northbound shapes stand for each line's track; a route with none draws
// its southbound ones.
function drawnShapes(subway: SubwayMap): Shape[] {
  const all = [...subway.shapes.values()];
  const hasNorth = new Set(all.filter((s) => s.direction === 'N').map((s) => s.route));
  return all.filter((s) => s.direction === 'N' || !hasNorth.has(s.route));
}

function peopleVisible(): boolean {
  return !reducedMotion.matches && lineWidthAt(view.scale) >= PEOPLE_LINE_PIXELS;
}

// ---- Trains --------------------------------------------------------------

async function poll(): Promise<void> {
  try {
    const body = await fetchTrains();
    clockSkew = body.generatedAt - Date.now() / 1000;
    trains = body.trains;
    setStatus(trains.length === 1 ? '1 train running now' : `${trains.length} trains running now`);
  } catch {
    setStatus(
      trains.length
        ? 'Could not refresh trains. Trying again soon.'
        : 'Could not load trains. Trying again soon.',
      true,
    );
  }
  requestFrame();
}

function setStatus(text: string, problem = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-problem', problem);
}

// ---- Frame loop ----------------------------------------------------------

let frameRequested = false;

function requestFrame(): void {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(frame);
}

function frame(time: number): void {
  frameRequested = false;
  const interacting = pointers.size > 0 || time - lastInput < 250;
  const dt = Math.min(0.5, (time - lastTime) / 1000);
  lastTime = time;

  if (layers) {
    const settled = time - viewMovedAt > SETTLE_MS && !pointers.size;
    if (viewMoved && settled) {
      layers.start(view, theme, trackShapes);
      viewMoved = false;
    }
    layers.work();
  }

  ctx.clearRect(0, 0, view.width, view.height);
  const shown = layers?.shown;
  if (map && shown) {
    const now = Date.now() / 1000 + clockSkew;
    const ease = reducedMotion.matches ? 1 : Math.min(1, dt * 2.5);
    fleet.update(map, trains, now, dt, ease, LINE_METERS);
    const walking = peopleVisible() ? crowd : null;
    if (!walking) crowd?.clear();
    fleet.letOff(walking);
    if (walking) fleet.board(walking.step(dt, now, shown.stations, trains, fleet.doors));

    const layerView = shown.view;
    const k = view.scale / layerView.scale;
    // Snapped to whole device pixels when not scaling, so the cached lines
    // stay as sharp as they were drawn.
    const snap = (value: number): number => (k === 1 ? Math.round(value * ratio) / ratio : value);
    ctx.drawImage(
      shown.canvas,
      snap(view.x(layerView.worldX(0))),
      snap(view.y(layerView.worldY(0))),
      layerView.width * k,
      layerView.height * k,
    );
    const layerWidth = lineWidthAt(layerView.scale);
    const stroke = { layerView, layerWidth, lineMeters: LINE_METERS };
    fleet.draw(ctx, view, stroke, (route) => lookOf(theme, route), theme.ink, theme.ink);
    // Walkers are the same size as the riders in the cars.
    const radius = layerWidth * k * CAR_WIDTH_LINES * RIDER_SIZE;
    walking?.draw(ctx, view, layerView.scale, radius, theme.ink);
  }
  // With reduced motion, draw only while something is changing.
  const busy = interacting || viewMoved || Boolean(layers?.busy);
  if (!reducedMotion.matches || busy) requestFrame();
}

// ---- Input ---------------------------------------------------------------

const pointers = new Map<number, { x: number; y: number }>();
let pinchDistance = 0;

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
  canvas.classList.add('is-dragging');
});

canvas.addEventListener('pointermove', (event) => {
  const last = pointers.get(event.pointerId);
  if (!last) return;
  const now = { x: event.offsetX, y: event.offsetY };
  if (pointers.size === 1) {
    panBy(now.x - last.x, now.y - last.y);
  } else if (pointers.size === 2) {
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const distance = Math.hypot(now.x - other.x, now.y - other.y);
      if (pinchDistance) {
        zoomAt(distance / pinchDistance, (now.x + other.x) / 2, (now.y + other.y) / 2);
      }
      pinchDistance = distance;
    }
  }
  pointers.set(event.pointerId, now);
});

for (const type of ['pointerup', 'pointercancel'] as const) {
  canvas.addEventListener(type, (event) => {
    pointers.delete(event.pointerId);
    pinchDistance = 0;
    if (!pointers.size) canvas.classList.remove('is-dragging');
    moved();
  });
}

canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    zoomAt(Math.exp(-event.deltaY * 0.0015), event.offsetX, event.offsetY);
  },
  { passive: false },
);

const KEY_STEP = 80;
const KEY_PANS: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [KEY_STEP, 0],
  ArrowRight: [-KEY_STEP, 0],
  ArrowUp: [0, KEY_STEP],
  ArrowDown: [0, -KEY_STEP],
};

canvas.addEventListener('keydown', (event) => {
  const pan = KEY_PANS[event.key];
  if (pan) panBy(...pan);
  else if (event.key === '+' || event.key === '=') zoomAt(1.4, view.width / 2, view.height / 2);
  else if (event.key === '-') zoomAt(1 / 1.4, view.width / 2, view.height / 2);
  else return;
  event.preventDefault();
});

element('zoom-in', HTMLButtonElement).addEventListener('click', () => {
  zoomAt(1.5, view.width / 2, view.height / 2);
});
element('zoom-out', HTMLButtonElement).addEventListener('click', () => {
  zoomAt(1 / 1.5, view.width / 2, view.height / 2);
});

// ---- Start ---------------------------------------------------------------

async function start(): Promise<void> {
  applyTheme();
  new ResizeObserver(resize).observe(canvas);
  new MutationObserver(applyTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  reducedMotion.addEventListener('change', requestFrame);
  resize();

  try {
    map = await loadMap();
  } catch {
    setStatus('Could not load the map. Reload to try again.', true);
    return;
  }
  trackShapes = drawnShapes(map);
  crowd = new Crowd(map.shapes.values(), LINE_METERS);
  layers = new LineLayers(map, lineWidthAt);
  const rect = canvas.getBoundingClientRect();
  layers.resize(rect.width, rect.height, ratio);
  const timesSquare = map.stations.get('127');
  if (timesSquare) {
    view.cx = timesSquare.x + 250;
    view.cy = timesSquare.y + 300;
  }
  view.scale = view.width < 600 ? 1.6 : 2.2;
  moved();
  await poll();
  setInterval(() => {
    if (!document.hidden) void poll();
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void poll();
  });
}

void start();
