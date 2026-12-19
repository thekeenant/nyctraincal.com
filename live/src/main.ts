// The live map page: loads the track once, polls train positions, and draws
// the hand-drawn lines once per view, with trains and people gliding over
// them every frame.

import {
  LINE_METERS,
  ROPE_LINE_PIXELS,
  laneOffset,
  lineOf,
  lineWidthAt,
  paperTile,
  trackOffset,
} from './draw';
import { drawnShapes, loadMap, type Shape, type SubwayMap } from './geometry';
import { LineLayers, MARGIN, lookOf } from './layers';
import { Ink } from './ink';
import { Pencil } from './pencil';
import { setUpThemeToggle } from './theme-toggle';
import { setUpLiveCard } from './live-card';
import { setUpIntroVideo } from './intro-video';
import { uncoveredMiddle } from './clear-middle';
import { Crowd } from './people';
import { DetailPanel } from './detail-panel';
import { LinePicks } from './line-picks';
import { stationText, stopEntries, trainText, type PickText } from './picks';
import { drawTripFlags, drawTripRoute, tripBounds, tripEnds } from './trip-route';
import type { Life } from './people';
import { placeHash, readPlace } from './place-link';
import { StopPanel } from './stop-panel';
import { StopSearch } from './stop-search';
import { readTheme, type Theme } from './theme';
import { Ropes } from './ropes';
import { CAR_WIDTH_LINES, Fleet, RIDER_SIZE } from './trains';
import { fetchTrains, type LiveTrain } from './trains-api';
import { View } from './view';

const POLL_MS = 15000;
const FLIGHT_MS = 700; // showing a whole trip
const FIT_PAD_PIXELS = 48; // room around a whole trip, for its flags
const SETTLE_MS = 180; // redraw the lines this long after the view stops moving
// While zooming, the lines are redrawn once their drawing is this many times
// too big or too small.
const STRETCH_LIMIT = 1.25;
const MIN_SCALE = 0.02; // pixels per meter
const MAX_SCALE = 6;
// Walkers show once a line is this many pixels wide, where one reads as a
// person.
const PEOPLE_LINE_PIXELS = 6;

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
if (debug) Object.assign(window, { liveFleet: fleet, liveView: view });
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
const pencil = new Pencil();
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
  savePlace();
  viewMoved = true;
  viewMovedAt = performance.now();
  lastInput = viewMovedAt;
  requestFrame();
}

function clampScale(scale: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

function zoomAt(factor: number, sx: number, sy: number): void {
  const wx = view.worldX(sx);
  const wy = view.worldY(sy);
  view.scale = clampScale(view.scale * factor);
  view.cx = wx - (sx - view.width / 2) / view.scale;
  view.cy = wy - (sy - view.height / 2) / view.scale;
  moved();
}

// A zoom in progress, eased over ZOOM_MS around a point on screen, and a
// glide after a fling, in pixels a second. Both stop at a touch.
let zoomAnimation: { from: number; to: number; x: number; y: number; start: number } | null = null;
let glide: { x: number; y: number } | null = null;
// A smooth move of the whole camera, to show a trip from end to end.
let flight: {
  from: [number, number, number];
  to: [number, number, number];
  start: number;
} | null = null;
const ZOOM_MS = 260;
const GLIDE_SLOWING = 4;

/** Zooms by `factor` around a point on screen, eased in and out. */
function animateZoom(factor: number, sx: number, sy: number): void {
  if (reducedMotion.matches) {
    zoomAt(factor, sx, sy);
    return;
  }
  const from = view.scale;
  const to = clampScale((zoomAnimation?.to ?? from) * factor);
  zoomAnimation = { from, to, x: sx, y: sy, start: performance.now() };
  requestFrame();
}

function stopMotion(): void {
  zoomAnimation = null;
  glide = null;
  flight = null;
}

// Flies the camera to show the box [x0, y0, x1, y1] (map meters) whole in
// the part of the map no card covers.
function flyTo([x0, y0, x1, y1]: [number, number, number, number]): void {
  const [sx, sy] = uncoveredMiddle(canvas);
  // The uncovered area is about twice the distance from its middle to the
  // nearer edge each way.
  const w = Math.max(80, 2 * Math.min(sx, view.width - sx) - 2 * FIT_PAD_PIXELS);
  const h = Math.max(80, 2 * Math.min(sy, view.height - sy) - 2 * FIT_PAD_PIXELS);
  const scale = clampScale(Math.min(w / Math.max(1, x1 - x0), h / Math.max(1, y1 - y0)));
  const cx = (x0 + x1) / 2 - (sx - view.width / 2) / scale;
  const cy = (y0 + y1) / 2 - (sy - view.height / 2) / scale;
  const to: [number, number, number] = [cx, cy, scale];
  if (reducedMotion.matches) {
    [view.cx, view.cy, view.scale] = to;
    moved();
    return;
  }
  flight = { from: [view.cx, view.cy, view.scale], to, start: performance.now() };
  requestFrame();
}

// Moves any zoom, glide or flight on by one frame.
function stepMotion(time: number, dt: number): void {
  if (flight) {
    const t = Math.min(1, (time - flight.start) / FLIGHT_MS);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const [fx, fy, fs] = flight.from;
    const [tx, ty, ts] = flight.to;
    view.scale = fs * (ts / fs) ** e;
    view.cx = fx + (tx - fx) * e;
    view.cy = fy + (ty - fy) * e;
    moved();
    if (t >= 1) flight = null;
  }
  if (zoomAnimation) {
    const t = Math.min(1, (time - zoomAnimation.start) / ZOOM_MS);
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const scale = zoomAnimation.from * (zoomAnimation.to / zoomAnimation.from) ** eased;
    zoomAt(scale / view.scale, zoomAnimation.x, zoomAnimation.y);
    if (t >= 1) zoomAnimation = null;
  }
  if (glide) {
    panBy(glide.x * dt, glide.y * dt);
    const keep = Math.exp(-dt * GLIDE_SLOWING);
    glide = { x: glide.x * keep, y: glide.y * keep };
    if (Math.hypot(glide.x, glide.y) < 20) glide = null;
  }
}

function panBy(dx: number, dy: number): void {
  view.cx -= dx / view.scale;
  view.cy -= dy / view.scale;
  moved();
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
    updatePanel();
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

  stepMotion(time, dt);
  if (zoomAnimation || glide || flight) requestFrame();
  if (layers) {
    const settled = time - viewMovedAt > SETTLE_MS && !pointers.size;
    // While a pinch or zoom goes on, the lines are redrawn whenever the
    // shown drawing is stretched too far from its own zoom, so they never
    // go blurry or the wrong width while the fingers move.
    const drawnScale = layers.shown?.view.scale ?? view.scale;
    const stretched = Math.abs(Math.log(view.scale / drawnScale)) > Math.log(STRETCH_LIMIT);
    if (viewMoved && (settled || (stretched && !layers.busy))) {
      layers.start(view, theme, trackShapes, lineWidthAt(view.scale) < ROPE_LINE_PIXELS);
      viewMoved = false;
    }
    layers.work();
  }

  ctx.clearRect(0, 0, view.width, view.height);
  const shown = layers?.shown;
  if (map && shown) {
    const now = Date.now() / 1000 + clockSkew;
    const walking = peopleVisible() ? crowd : null;
    fleet.walking = walking !== null;
    // People are simulated on screen and a little around it.
    const margin = 400;
    const [x0, y0, x1, y1] = [
      view.worldX(0) - margin,
      view.worldY(0) - margin,
      view.worldX(view.width) + margin,
      view.worldY(view.height) + margin,
    ];
    fleet.near = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    // A train's whole length past the edge still counts as in view.
    const [v0, w0, v1, w1] = [
      view.worldX(0) - 200,
      view.worldY(0) - 200,
      view.worldX(view.width) + 200,
      view.worldY(view.height) + 200,
    ];
    fleet.inView = (x, y) => x >= v0 && x <= v1 && y >= w0 && y <= w1;
    fleet.update(map, trains, now, dt, LINE_METERS);
    // Hidden walkers stay where they are, to be there again on zooming in.
    fleet.dwell(dt);
    walking?.step(dt, shown.stations, fleet, Date.now() / 1000 + clockSkew);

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
    // A followed person's trip lies under the lines and the trains.
    const follow = followNow();
    const life = follow?.life;
    if (life?.trip) {
      drawTripRoute(
        ctx,
        view,
        map,
        life.trip.legs,
        life.leg,
        LINE_METERS,
        (route) => lookOf(theme, route).marker,
        theme.ink,
      );
    }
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
      ink.draw(ctx, view, ropes, theme, width, ratio, cars, groupOf, picks.faded);
    }
    const layerWidth = lineWidthAt(layerView.scale);
    const stroke = {
      layerView,
      layerWidth,
      lineMeters: LINE_METERS,
      roped: Boolean(ropes && roped),
    };
    // Walkers are the same size as the riders in the cars.
    const radius = view.scale * LINE_METERS * CAR_WIDTH_LINES * RIDER_SIZE;
    pencil.frame(ratio);
    fleet.draw(
      ctx,
      view,
      stroke,
      (route) => lookOf(theme, route),
      pencil,
      theme.ink,
      picks.faded,
      trainShown,
    );
    walking?.draw(ctx, view, pencil, radius, theme.ink);
    // The flags at either end of a followed trip stand over everything.
    const ends = life?.trip ? tripEnds(map, life.trip.legs) : null;
    if (ends) drawTripFlags(ctx, view, ends, pencil, theme.ink, theme.flags);
    const hoverRing =
      hoveredPerson !== null && hoveredPerson !== followed ? personPoint(hoveredPerson) : null;
    if (hoverRing) {
      ctx.strokeStyle = theme.ink;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(view.x(hoverRing[0]), view.y(hoverRing[1]), radius * 2.2 + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (follow?.at) {
      // A ring around the person followed.
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(view.x(follow.at[0]), view.y(follow.at[1]), radius * 2.6 + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    // The camera keeps the person or train followed in the middle of the
    // map no card covers, not under a card.
    const target = follow?.at ?? (trainShown ? fleet.middleOf(trainShown, LINE_METERS) : null);
    if (followCamera && target) {
      const [sx, sy] = uncoveredMiddle(canvas);
      const ease = Math.min(1, dt * 3);
      view.cx += (target[0] - (sx - view.width / 2) / view.scale - view.cx) * ease;
      view.cy += (target[1] - (sy - view.height / 2) / view.scale - view.cy) * ease;
      // The line layer is drawn with room around the screen, so following
      // only redraws it as the camera nears the edge of that room: a
      // redraw every moment made following a train stutter.
      const drawn = layers?.shown?.view;
      if (
        !viewMoved &&
        drawn &&
        (Math.abs(view.cx - drawn.cx) * view.scale > view.width * MARGIN * 0.5 ||
          Math.abs(view.cy - drawn.cy) * view.scale > view.height * MARGIN * 0.5)
      ) {
        viewMoved = true;
        viewMovedAt = time - SETTLE_MS;
      }
      savePlace();
    }
    if (trainShown) {
      const hit = fleet.placed.find((t) => t.train.tripId === trainShown);
      if (hit) {
        const now = Date.now() / 1000 + clockSkew;
        const stops = hit.train.upcoming
          .filter(([, at]) => at >= now - 30)
          .slice(0, 5)
          .map(([id, at]): [string, number] => [
            map?.stations.get(id)?.name ?? id,
            Math.max(0, at - now),
          ]);
        detail.train(
          trainText(map, hit.train, hit.placed.shape),
          hit.train.route,
          picks.picked(hit.train.route),
          stops,
          followCamera,
        );
      } else {
        trainShown = null;
        detail.close();
      }
    }
  }
  showLabel();
  // With reduced motion, draw only while something is changing.
  const busy = interacting || viewMoved || Boolean(layers?.busy);
  if (!reducedMotion.matches || busy) requestFrame();
}

// ---- Input ---------------------------------------------------------------

const pointers = new Map<number, { x: number; y: number }>();
// The last two-finger midpoint and spread, so a pinch keeps the map under
// the fingers and pans with them.
let pinch: { x: number; y: number; distance: number } | null = null;
// Where a press started and whether it has moved enough to be a drag, not
// a tap.
let pressAt: { x: number; y: number } | null = null;
let dragged = false;
const TAP_SLOP = 6;
// A one-finger pan's speed in pixels a millisecond, smoothed, for the glide
// after letting go.
let panVelocity = { x: 0, y: 0, at: 0 };
// The last tap, for a double tap; and whether two fingers went down
// together without moving, for a two-finger tap.
let lastTap = { x: 0, y: 0, at: 0 };
let twoFingerTap: { at: number } | null = null;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;
const TWO_FINGER_TAP_MS = 250;

function pinchOf(): { x: number; y: number; distance: number } | null {
  const [a, b] = [...pointers.values()];
  if (!a || !b) return null;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
  canvas.classList.add('is-dragging');
  stopMotion();
  pressAt = pointers.size === 1 ? { x: event.offsetX, y: event.offsetY } : null;
  dragged = pointers.size > 1;
  panVelocity = { x: 0, y: 0, at: event.timeStamp };
  pinch = pinchOf();
  twoFingerTap = pointers.size === 2 ? { at: event.timeStamp } : null;
});

canvas.addEventListener('pointermove', (event) => {
  const last = pointers.get(event.pointerId);
  if (!last) {
    if (event.pointerType === 'mouse') hoverAt(event.offsetX, event.offsetY);
    return;
  }
  const now = { x: event.offsetX, y: event.offsetY };
  if (pressAt && Math.hypot(now.x - pressAt.x, now.y - pressAt.y) > TAP_SLOP) dragged = true;
  if (Math.hypot(now.x - last.x, now.y - last.y) > TAP_SLOP) twoFingerTap = null;
  pointers.set(event.pointerId, now);
  if (!dragged) return;
  followCamera = false;
  if (pointers.size === 1) {
    panBy(now.x - last.x, now.y - last.y);
    const ms = Math.max(1, event.timeStamp - panVelocity.at);
    const keep = Math.exp(-ms / 60);
    panVelocity = {
      x: panVelocity.x * keep + ((now.x - last.x) / ms) * (1 - keep),
      y: panVelocity.y * keep + ((now.y - last.y) / ms) * (1 - keep),
      at: event.timeStamp,
    };
  } else if (pointers.size === 2) {
    const next = pinchOf();
    if (next && pinch && pinch.distance > 0) {
      // The map point under the fingers' old midpoint stays under the new
      // one: zooming by the change in spread and panning with the fingers.
      const wx = view.worldX(pinch.x);
      const wy = view.worldY(pinch.y);
      view.scale = clampScale(view.scale * (next.distance / pinch.distance));
      view.cx = wx - (next.x - view.width / 2) / view.scale;
      view.cy = wy - (next.y - view.height / 2) / view.scale;
      moved();
    }
    pinch = next;
  }
});

for (const type of ['pointerup', 'pointercancel'] as const) {
  canvas.addEventListener(type, (event) => {
    const wasTwo = pointers.size === 2;
    const mid = pinchOf();
    pointers.delete(event.pointerId);
    pinch = pinchOf();
    if (type === 'pointerup') {
      if (wasTwo && twoFingerTap && mid && event.timeStamp - twoFingerTap.at < TWO_FINGER_TAP_MS) {
        // A two-finger tap zooms out, around the fingers.
        animateZoom(1 / 2, mid.x, mid.y);
        twoFingerTap = null;
      } else if (pressAt && !dragged) {
        const x = event.offsetX;
        const y = event.offsetY;
        const double =
          event.timeStamp - lastTap.at < DOUBLE_TAP_MS &&
          Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_TAP_SLOP;
        if (double) {
          animateZoom(2, x, y);
          lastTap = { x: 0, y: 0, at: 0 };
        } else {
          tapAt(x, y);
          lastTap = { x, y, at: event.timeStamp };
        }
        requestFrame();
      } else if (!pointers.size && dragged && event.timeStamp - panVelocity.at < 80) {
        // Let go while moving: the map glides on and slows to a stop.
        glide = { x: panVelocity.x * 1000, y: panVelocity.y * 1000 };
      }
    }
    pressAt = null;
    if (!pointers.size) canvas.classList.remove('is-dragging');
    moved();
  });
}

canvas.addEventListener('pointerleave', () => {
  hovered = null;
  hoveredPerson = null;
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
  else if (event.key === '+' || event.key === '=') {
    animateZoom(1.4, view.width / 2, view.height / 2);
  } else if (event.key === '-') animateZoom(1 / 1.4, view.width / 2, view.height / 2);
  else return;
  event.preventDefault();
});

element('zoom-in', HTMLButtonElement).addEventListener('click', () => {
  animateZoom(1.5, view.width / 2, view.height / 2);
});
element('zoom-out', HTMLButtonElement).addEventListener('click', () => {
  animateZoom(1 / 1.5, view.width / 2, view.height / 2);
});

// ---- Labels and search ---------------------------------------------------

type Target = { kind: 'train'; tripId: string } | { kind: 'station'; id: string };

const labelEl = element('label', HTMLElement);
const labelTitle = element('label-title', HTMLElement);
const labelDetail = element('label-detail', HTMLElement);
let hovered: Target | null = null;
let pinned: Target | null = null;
// How close, in pixels, a pointer must be to a station to name it.
const STATION_REACH = 12;
// The zoom a found stop is shown at, in pixels per meter: cars and walkers
// both show.
const STOP_SCALE = 2.5;
// How close, in pixels, a tap must be to a line to pick it.
const LINE_TAP_PIXELS = 14;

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
  // People first, as a tap picks them first.
  const person = personAt(x, y);
  const next = person === null ? targetAt(x, y) : null;
  const same = JSON.stringify(next) === JSON.stringify(hovered) && person === hoveredPerson;
  if (same) return;
  hovered = next;
  hoveredPerson = person;
  canvas.style.cursor = next || person !== null ? 'pointer' : '';
  requestFrame();
}

// Where someone is on the map: on foot, or in their seat.
function personPoint(id: number): [number, number] | null {
  const where = crowd?.where(id);
  if (where?.kind === 'walking') return [where.x, where.y];
  if (where?.kind === 'riding') return fleet.seatAt(where.tripId, where.car, where.seat);
  return null;
}

let labelShown = '';

// Places the label over what is pinned or pointed at, following a train as
// it moves.
function showLabel(): void {
  const target = pinned ?? hovered;
  let at: { x: number; y: number; text: PickText } | null = null;
  if (target && map) {
    if (target.kind === 'train') {
      // A train whose card is open is named there.
      const hit = fleet.hits.find((h) => h.train.tripId === target.tripId);
      if (hit && target.tripId !== trainShown) {
        at = { x: hit.x, y: hit.y - hit.r / 2, text: trainText(map, hit.train, hit.shape) };
      }
    } else if (target.id !== panel.stop) {
      // The open stop's panel names it already.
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

/** Opens a stop's panel and names it on the map, without moving there. */
function openStop(id: string): void {
  closeDetail();
  pinned = { kind: 'station', id };
  panel.open(id);
  search.show(id);
  updatePanel();
  savePlace();
  requestFrame();
}

/** Centers the map on a stop, zoomed in, and opens it. */
function goToStop(id: string): void {
  const station = map?.stations.get(id);
  if (!station) return;
  view.cx = station.x;
  view.cy = station.y;
  view.scale = STOP_SCALE;
  openStop(id);
  moved();
}

const search = new StopSearch(
  element('stop-search', HTMLInputElement),
  element('stop-results', HTMLUListElement),
  element('stop-clear', HTMLButtonElement),
  goToStop,
);

const panel = new StopPanel(
  element('stop-panel', HTMLElement),
  element('stop-name', HTMLElement),
  element('stop-arrivals', HTMLElement),
  element('stop-close', HTMLButtonElement),
  () => {
    if (pinned?.kind === 'station') pinned = null;
    savePlace();
    requestFrame();
  },
);

function updatePanel(): void {
  if (map) panel.update(map, trains, Date.now() / 1000 + clockSkew, picks.picked);
}
setInterval(() => {
  if (!document.hidden) updatePanel();
}, 1000);

const picks = new LinePicks(
  element('lines-open', HTMLButtonElement),
  element('line-chips', HTMLElement),
  element('lines-sheet', HTMLElement),
  element('lines-grid', HTMLElement),
  element('lines-clear', HTMLButtonElement),
  () => {
    // The cached lines are redrawn with the new picks.
    viewMoved = true;
    viewMovedAt = 0;
    updatePanel();
    requestFrame();
  },
);

// ---- Following a person, showing a train ------------------------------------

let followed: number | null = null;
// The person under the mouse, ringed so it is plain they can be clicked.
let hoveredPerson: number | null = null;
// Their trip, kept after they leave so the card can say they arrived.
let followedLife: Life | null = null;
let followCamera = false;
let trainShown: string | null = null;

const detail = new DetailPanel(
  element('detail-panel', HTMLElement),
  element('detail-title', HTMLElement),
  element('detail-body', HTMLElement),
  element('detail-close', HTMLButtonElement),
  () => {
    followed = null;
    followedLife = null;
    trainShown = null;
    pinned = null;
    requestFrame();
  },
  picks.toggle,
  () => {
    // A toggle: the map keeps them in the middle, or lets them go.
    followCamera = !followCamera;
    // Close enough to see people, if zoomed out since.
    if (followCamera && !peopleVisible()) view.scale = Math.max(view.scale, STOP_SCALE);
    moved();
  },
  () => {
    // The whole trip in view, start flag to end flag; following stops.
    const legs = followNow()?.life.trip?.legs;
    const box = map && legs ? tripBounds(map, legs) : null;
    if (!box) return;
    followCamera = false;
    flyTo(box);
  },
);

function closeDetail(): void {
  followed = null;
  followedLife = null;
  trainShown = null;
  detail.close();
}

/** The person followed: their trip and where they are, updating the card. */
function followNow(): { life: Life; at: [number, number] | null } | null {
  if (followed === null || !crowd || !map) return null;
  const where = crowd.where(followed);
  followedLife = crowd.lifeOf(followed) ?? followedLife;
  const life = followedLife;
  if (!life) return null;
  let at: [number, number] | null = null;
  let dueIn: number | null = null;
  if (where?.kind === 'walking') {
    at = [where.x, where.y];
    const waitingFor = crowd.waitingFor(followed);
    const station = where.station;
    if (waitingFor && station) {
      dueIn = fleet.coming(station).find((c) => c.tripId === waitingFor)?.eta ?? null;
    }
  } else if (where?.kind === 'riding') {
    at = personPoint(followed);
    const train = fleet.placed.find((t) => t.train.tripId === where.tripId)?.train;
    const off = train?.upcoming.find(([id]) => id === life.ride.alight)?.[1];
    if (off !== undefined) dueIn = Math.max(0, off - (Date.now() / 1000 + clockSkew));
  }
  detail.person(map, { life, where, dueIn, following: followCamera });
  return { life, at };
}

/** A tap: on a person to follow them, a station to open it, a train to show it. */
function tapAt(x: number, y: number): void {
  const person = personAt(x, y);
  if (person !== null) {
    panel.close();
    pinned = null;
    trainShown = null;
    followed = person;
    followedLife = null;
    followCamera = true;
    savePlace();
    return;
  }
  const target = targetAt(x, y);
  if (target?.kind === 'station') {
    openStop(target.id);
  } else if (target?.kind === 'train') {
    panel.close();
    followed = null;
    followedLife = null;
    pinned = target;
    trainShown = target.tripId;
    followCamera = true;
    savePlace();
  } else {
    pinned = null;
    if (trainShown) closeDetail();
    // A tap on a line adds every line of its color to your lines, or takes
    // them all off.
    const line = lineAt(x, y);
    if (line) picks.toggleColor(line, (l) => lookOf(theme, l).marker);
  }
}

// The line under a point, if any: the nearest drawn line within a finger's
// reach of it, where the lines are drawn at this zoom.
function lineAt(x: number, y: number): string | null {
  const width = lineWidthAt(view.scale);
  const reach = Math.max(LINE_TAP_PIXELS, width);
  const meters = width / view.scale;
  const wx = view.worldX(x);
  const wy = view.worldY(y);
  const r = reach / view.scale;
  let best: string | null = null;
  let bestD = reach;
  for (const shape of trackShapes) {
    const off = laneOffset(shape, meters);
    const { xs, ys } = shape;
    for (let i = 1; i < xs.length; i++) {
      const ax = xs[i - 1] ?? 0;
      const ay = ys[i - 1] ?? 0;
      const bx = xs[i] ?? 0;
      const by = ys[i] ?? 0;
      if (Math.max(ax, bx) < wx - r - Math.abs(off) || Math.min(ax, bx) > wx + r + Math.abs(off))
        continue;
      if (Math.max(ay, by) < wy - r - Math.abs(off) || Math.min(ay, by) > wy + r + Math.abs(off))
        continue;
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / length;
      const ny = (bx - ax) / length;
      const px = ax + nx * off;
      const py = ay + ny * off;
      const t = Math.max(
        0,
        Math.min(1, ((wx - px) * (bx - ax) + (wy - py) * (by - ay)) / length ** 2),
      );
      const d = Math.hypot(wx - (px + (bx - ax) * t), wy - (py + (by - ay) * t)) * view.scale;
      if (d < bestD) {
        bestD = d;
        best = lineOf(shape.route);
      }
    }
  }
  return best;
}

// The person under a point: someone walking, or a rider in a car.
function personAt(x: number, y: number): number | null {
  if (!crowd || !peopleVisible()) return null;
  const reach = Math.max(10, view.scale * LINE_METERS) / view.scale;
  const walker = crowd.nearest(view.worldX(x), view.worldY(y), reach);
  if (walker !== null) return walker;
  let best: number | null = null;
  let bestD = 10;
  for (const hit of fleet.hits) {
    if (Math.hypot(hit.x - x, hit.y - y) > hit.r) continue;
    for (const r of crowd.ridersOf(hit.train.tripId)) {
      const at = fleet.seatAt(hit.train.tripId, r.car, r.seat);
      if (!at) continue;
      const d = Math.hypot(view.x(at[0]) - x, view.y(at[1]) - y);
      if (d < bestD) {
        bestD = d;
        best = r.life.id;
      }
    }
  }
  return best;
}

// The view and open stop go into the link a moment after they settle, so a
// refresh or a shared link opens the same place.
let placeTimer = 0;
function savePlace(): void {
  clearTimeout(placeTimer);
  placeTimer = window.setTimeout(() => {
    const hash = placeHash({
      view: { x: view.cx, y: view.cy, scale: view.scale },
      stop: panel.stop,
    });
    history.replaceState(null, '', hash || location.pathname);
  }, 400);
}

// ---- Start ---------------------------------------------------------------

async function start(): Promise<void> {
  setUpThemeToggle();
  setUpLiveCard();
  setUpIntroVideo();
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
    if (debug) Object.assign(window, { liveMap: map });
  } catch {
    setStatus('Could not load the map. Reload to try again.', true);
    return;
  }
  trackShapes = drawnShapes(map);
  ropes = new Ropes(trackShapes, LINE_METERS, groupOf);
  crowd = new Crowd(map, trackShapes, LINE_METERS, LINE_METERS * CAR_WIDTH_LINES);
  fleet.people = crowd;
  if (debug) Object.assign(window, { liveCrowd: crowd, liveTrackOffset: trackOffset });
  layers = new LineLayers(map, lineWidthAt);
  layers.faded = picks.faded;
  const rect = canvas.getBoundingClientRect();
  layers.resize(rect.width, rect.height, ratio);
  const timesSquare = map.stations.get('127');
  if (timesSquare) {
    view.cx = timesSquare.x + 250;
    view.cy = timesSquare.y + 300;
  }
  view.scale = view.width < 600 ? 1.6 : 2.2;
  search.setStops(stopEntries(map));
  picks.setRoutes([...map.shapes.values()].map((s) => s.route));
  const place = readPlace(location.hash);
  if (place.view) {
    view.cx = place.view.x;
    view.cy = place.view.y;
    view.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, place.view.scale));
  }
  if (place.stop && map.stations.has(place.stop)) {
    if (place.view) openStop(place.stop);
    else goToStop(place.stop);
  }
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
