// The live map page: loads the track once, polls train positions, and draws
// the hand-drawn lines once per view, with trains and people gliding over
// them every frame.

import { paperTile } from './draw';
import { loadMap, type Shape, type SubwayMap } from './geometry';
import { LineLayers, lookOf } from './layers';
import { Ink } from './ink';
import { Crowd } from './people';
import { stationText, stopOptions, trainText, type PickText, type StopOption } from './picks';
import { readTheme, type Theme } from './theme';
import { Ropes } from './ropes';
import { CAR_WIDTH_LINES, Fleet, RIDER_SIZE } from './trains';
import { fetchTrains, type LiveTrain } from './trains-api';
import { View } from './view';

const POLL_MS = 15000;
const SETTLE_MS = 180; // redraw the lines this long after the view stops moving
const MIN_SCALE = 0.02; // pixels per meter
const MAX_SCALE = 6;
// The marker line is drawn this many meters wide (a real track pair is
// about 10), never thinner than a pen. Cars are a little wider, and much
// longer (15 to 23 m), so they read as cars, not squares.
const LINE_METERS = 6;
const MIN_LINE_PIXELS = 2.5;
// Walkers show once a line is this many pixels wide, where one reads as a
// person.
const PEOPLE_LINE_PIXELS = 6;
// From this line width in pixels the lines are ropes, drawn every frame,
// that trains carry and drag; below it they are drawn once per view.
const ROPE_LINE_PIXELS = 4;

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
// With ?debug, the fleet and each frame's cars are on the window, for
// checking motion frame by frame.
const debug = new URLSearchParams(location.search).has('debug');
if (debug) Object.assign(window, { liveFleet: fleet });
let map: SubwayMap | null = null;
let layers: LineLayers | null = null;
let crowd: Crowd | null = null;
let trackShapes: Shape[] = [];
let ropes: Ropes | null = null;
// Routes drawn as one line (same color, same lane), fixed at the first
// theme so a theme change keeps them together.
const groups = new Map<string, string>();
function groupOf(route: string): string {
  let group = groups.get(route);
  if (group === undefined) {
    group = lookOf(theme, route).marker;
    groups.set(route, group);
  }
  return group;
}
const ink = new Ink();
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
  ink.resize(canvas.width, canvas.height);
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
      layers.start(view, theme, trackShapes, lineWidthAt(view.scale) < ROPE_LINE_PIXELS);
      viewMoved = false;
    }
    layers.work();
  }

  ctx.clearRect(0, 0, view.width, view.height);
  const shown = layers?.shown;
  if (map && shown) {
    const now = Date.now() / 1000 + clockSkew;
    fleet.update(map, trains, now, dt, LINE_METERS);
    const walking = peopleVisible() ? crowd : null;
    // Hidden walkers stay where they are, to be there again on zooming in.
    fleet.dwell(walking, dt);
    if (walking) fleet.board(walking.step(dt, now, shown.stations, trains, fleet.doors));

    const layerView = shown.view;
    const k = view.scale / layerView.scale;
    // Snapped to whole device pixels when not scaling, so the cached lines
    // stay as sharp as they were drawn.
    const snap = (value: number): number => (k === 1 ? Math.round(value * ratio) / ratio : value);
    // The ropes draw the lines at this zoom, and while a drawing without
    // lines is still showing; the cached drawing is used only when it has
    // the lines and the view is zoomed out, so nothing snaps on a zoom.
    const roped =
      ropes !== null && (lineWidthAt(view.scale) >= ROPE_LINE_PIXELS || !shown.withLines);
    if (!roped || !shown.withLines) {
      ctx.drawImage(
        shown.canvas,
        snap(view.x(layerView.worldX(0))),
        snap(view.y(layerView.worldY(0))),
        layerView.width * k,
        layerView.height * k,
      );
    }
    if (ropes && roped) {
      const cars = fleet.cars(view, LINE_METERS, groupOf);
      if (debug) Object.assign(window, { liveCars: cars });
      ropes.pull(cars);
      ropes.step(dt);
      const width = lineWidthAt(view.scale);
      ink.draw(ctx, view, ropes, theme, width, ratio, cars, groupOf);
    }
    const layerWidth = lineWidthAt(layerView.scale);
    const stroke = {
      layerView,
      layerWidth,
      lineMeters: LINE_METERS,
      roped: Boolean(ropes && roped),
    };
    fleet.draw(ctx, view, stroke, (route) => lookOf(theme, route), theme.ink, theme.ink);
    // Walkers are the same size as the riders in the cars.
    const radius = view.scale * LINE_METERS * CAR_WIDTH_LINES * RIDER_SIZE;
    walking?.draw(ctx, view, radius, theme.ink);
  }
  showLabel();
  // With reduced motion, draw only while something is changing.
  const busy = interacting || viewMoved || Boolean(layers?.busy);
  if (!reducedMotion.matches || busy) requestFrame();
}

// ---- Input ---------------------------------------------------------------

const pointers = new Map<number, { x: number; y: number }>();
let pinchDistance = 0;
// Where a press started and whether it has moved enough to be a drag, not
// a tap.
let pressAt: { x: number; y: number } | null = null;
let dragged = false;
const TAP_SLOP = 6;

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
  canvas.classList.add('is-dragging');
  pressAt = pointers.size === 1 ? { x: event.offsetX, y: event.offsetY } : null;
  dragged = pointers.size > 1;
});

canvas.addEventListener('pointermove', (event) => {
  const last = pointers.get(event.pointerId);
  if (!last) {
    if (event.pointerType === 'mouse') hoverAt(event.offsetX, event.offsetY);
    return;
  }
  if (pressAt && Math.hypot(event.offsetX - pressAt.x, event.offsetY - pressAt.y) > TAP_SLOP) {
    dragged = true;
  }
  if (!dragged) return;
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
    if (type === 'pointerup' && pressAt && !dragged) {
      pinned = targetAt(event.offsetX, event.offsetY);
      requestFrame();
    }
    pressAt = null;
    if (!pointers.size) canvas.classList.remove('is-dragging');
    moved();
  });
}

canvas.addEventListener('pointerleave', () => {
  hovered = null;
  requestFrame();
});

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

// ---- Labels and search ---------------------------------------------------

type Target = { kind: 'train'; tripId: string } | { kind: 'station'; id: string };

const labelEl = element('label', HTMLElement);
const labelTitle = element('label-title', HTMLElement);
const labelDetail = element('label-detail', HTMLElement);
const searchForm = element('stop-form', HTMLFormElement);
const searchInput = element('stop-search', HTMLInputElement);
const stopList = element('stop-list', HTMLDataListElement);
let hovered: Target | null = null;
let pinned: Target | null = null;
let stops: StopOption[] = [];
// How close, in pixels, a pointer must be to a station to name it.
const STATION_REACH = 12;
// The zoom a found stop is shown at, in pixels per meter: cars and walkers
// both show.
const STOP_SCALE = 2.5;

/** The train car or station under a point on the map, if any. */
function targetAt(x: number, y: number): Target | null {
  let best: Target | null = null;
  let bestDistance = Infinity;
  for (const hit of fleet.hits) {
    const distance = Math.hypot(hit.x - x, hit.y - y);
    if (distance < hit.r && distance < bestDistance) {
      best = { kind: 'train', tripId: hit.train.tripId };
      bestDistance = distance;
    }
  }
  if (best || !map) return best;
  const reach = Math.max(STATION_REACH, lineWidthAt(view.scale) * 0.8);
  for (const [id, station] of map.stations) {
    const distance = Math.hypot(view.x(station.x) - x, view.y(station.y) - y);
    if (distance < reach && distance < bestDistance) {
      best = { kind: 'station', id };
      bestDistance = distance;
    }
  }
  return best;
}

function hoverAt(x: number, y: number): void {
  const next = targetAt(x, y);
  if (JSON.stringify(next) === JSON.stringify(hovered)) return;
  hovered = next;
  canvas.style.cursor = next ? 'pointer' : '';
  requestFrame();
}

let labelShown = '';

// Places the label over what is pinned or pointed at, following a train as
// it moves.
function showLabel(): void {
  const target = pinned ?? hovered;
  let at: { x: number; y: number; text: PickText } | null = null;
  if (target && map) {
    if (target.kind === 'train') {
      const hit = fleet.hits.find((h) => h.train.tripId === target.tripId);
      if (hit) at = { x: hit.x, y: hit.y - hit.r / 2, text: trainText(map, hit.train, hit.shape) };
    } else {
      const station = map.stations.get(target.id);
      if (station) {
        const text = stationText(map, target.id);
        at = { x: view.x(station.x), y: view.y(station.y), text };
      }
    }
  }
  if (!at || at.x < 0 || at.y < 0 || at.x > view.width || at.y > view.height) {
    labelEl.hidden = true;
    labelShown = '';
    return;
  }
  const key = at.text.title + at.text.detail;
  if (key !== labelShown) {
    labelTitle.textContent = at.text.title;
    labelDetail.textContent = at.text.detail;
    labelShown = key;
  }
  labelEl.hidden = false;
  // Kept on screen: never under the top edge or past the sides.
  const half = labelEl.offsetWidth / 2;
  labelEl.style.left = `${Math.max(half + 8, Math.min(view.width - half - 8, at.x))}px`;
  labelEl.style.top = `${Math.max(labelEl.offsetHeight + 20, at.y)}px`;
}

/** Centers the map on a stop and names it. */
function goToStop(id: string): void {
  const station = map?.stations.get(id);
  if (!station) return;
  view.cx = station.x;
  view.cy = station.y;
  view.scale = STOP_SCALE;
  pinned = { kind: 'station', id };
  history.replaceState(null, '', `#stop=${encodeURIComponent(id)}`);
  moved();
}

function findStop(text: string, exact: boolean): StopOption | undefined {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return undefined;
  const same = stops.find((o) => o.label.toLowerCase() === wanted);
  if (same || exact) return same;
  return (
    stops.find((o) => o.label.toLowerCase().startsWith(wanted)) ??
    stops.find((o) => o.label.toLowerCase().includes(wanted))
  );
}

// Picking a suggestion goes there at once; Enter takes the best match.
searchInput.addEventListener('input', () => {
  const stop = findStop(searchInput.value, true);
  if (stop) goToStop(stop.id);
});
searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const stop = findStop(searchInput.value, false);
  if (stop) {
    searchInput.value = stop.label;
    goToStop(stop.id);
  }
});

function fillStops(subway: SubwayMap): void {
  stops = stopOptions(subway);
  stopList.replaceChildren(
    ...stops.map((o) => {
      const option = document.createElement('option');
      option.value = o.label;
      return option;
    }),
  );
}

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
  ropes = new Ropes(trackShapes, LINE_METERS, groupOf);
  crowd = new Crowd(trackShapes, LINE_METERS, LINE_METERS * CAR_WIDTH_LINES);
  layers = new LineLayers(map, lineWidthAt);
  const rect = canvas.getBoundingClientRect();
  layers.resize(rect.width, rect.height, ratio);
  const timesSquare = map.stations.get('127');
  if (timesSquare) {
    view.cx = timesSquare.x + 250;
    view.cy = timesSquare.y + 300;
  }
  view.scale = view.width < 600 ? 1.6 : 2.2;
  fillStops(map);
  const linked = /^#stop=(.+)$/.exec(location.hash)?.[1];
  if (linked) goToStop(decodeURIComponent(linked));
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
