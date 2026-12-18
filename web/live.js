// The live map page: loads the track once, polls train positions, and
// draws paper, lines, trains and people every frame.

import { loadMap, placeTrain, pointAt } from './live-geometry.js';
import {
  drawPerson, drawTrain, laneOf, lineOf, paperPattern, seedOf, stationDot, strokeShape,
} from './live-draw.js';

const POLL_MS = 15000;
const BOIL_MS = 160; // how often the drawing "boils", like hand-drawn animation
const MIN_SCALE = 0.02; // pixels per meter
const MAX_SCALE = 3;
const MAX_PEOPLE = 260;
const LINES = ['A', 'C', 'E', 'B', 'D', 'F', 'M', 'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W',
  '1', '2', '3', '4', '5', '6', '7', 'S', 'SI'];

const canvas = document.getElementById('map');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const lines = document.createElement('canvas');
const linesCtx = lines.getContext('2d');
const scratch = document.createElement('canvas');
const scratchCtx = scratch.getContext('2d');

const view = {
  cx: 0, cy: 0, scale: 0.4, width: 0, height: 0,
  x(wx) { return (wx - this.cx) * this.scale + this.width / 2; },
  y(wy) { return (wy - this.cy) * this.scale + this.height / 2; },
  worldX(sx) { return (sx - this.width / 2) / this.scale + this.cx; },
  worldY(sy) { return (sy - this.height / 2) / this.scale + this.cy; },
};

let map = null;
let trains = [];
let clockSkew = 0; // server seconds minus this device's
let theme = null;
let paper = null;
let linesDirty = true;
let boil = 0;
let lastBoil = 0;
let lastFrame = performance.now();
let visibleStations = [];
const shown = new Map(); // trip id to { shapeId, d } as last drawn, for smooth motion
const stoppedAt = new Map(); // trip id to the station it stood at last frame
let people = [];

// ---- Theme ---------------------------------------------------------------

function readTheme() {
  const root = getComputedStyle(document.documentElement);
  const token = (name) => root.getPropertyValue(name).trim();
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  const paperColor = token('--paper');
  const ink = token('--ink');
  const byLine = {};
  for (const line of LINES) {
    probe.dataset.line = line;
    const color = getComputedStyle(probe).getPropertyValue('--line').trim();
    byLine[line] = {
      marker: mix(mix(color, paperColor, 0.22), ink, 0.12),
      streak: mix(color, ink, 0.45),
      station: mix(color, ink, 0.5),
      car: mix(mix(color, paperColor, 0.15), ink, 0.18),
    };
  }
  probe.remove();
  const dark = document.documentElement.classList.contains('is-dark') ||
    document.documentElement.dataset.theme === 'dark' ||
    (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  theme = { paper: paperColor, grain: token('--paper-grain'), ink, byLine, dark };
  paper = paperPattern(ctx, theme.paper, theme.grain);
  linesDirty = true;
}

// Mixes two colors, each a hex token or an earlier mix.
function mix(a, b, t) {
  const pa = channels(a), pb = channels(b);
  const c = pa.map((v, i) => Math.round(v + (pb[i] - v) * t));
  return 'rgb(' + c.join(' ') + ')';
}

function channels(color) {
  const rgb = color.match(/^rgb\((\d+) (\d+) (\d+)\)$/);
  if (rgb) return rgb.slice(1).map(Number);
  return parseHex(color);
}

function parseHex(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

// ---- Size and view -------------------------------------------------------

function resize() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  view.width = rect.width;
  view.height = rect.height;
  for (const c of [canvas, lines, scratch]) {
    c.width = Math.round(rect.width * ratio);
    c.height = Math.round(rect.height * ratio);
  }
  for (const c of [ctx, linesCtx, scratchCtx]) c.setTransform(ratio, 0, 0, ratio, 0, 0);
  linesDirty = true;
}

function zoomAt(factor, sx, sy) {
  const wx = view.worldX(sx), wy = view.worldY(sy);
  view.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor));
  view.cx = wx - (sx - view.width / 2) / view.scale;
  view.cy = wy - (sy - view.height / 2) / view.scale;
  linesDirty = true;
}

function panBy(dx, dy) {
  view.cx -= dx / view.scale;
  view.cy -= dy / view.scale;
  linesDirty = true;
}

// Line width in pixels: about 40 meters of marker, never thinner than a pen.
function lineWidth() {
  return Math.max(2.5, Math.min(18, view.scale * 40));
}

// ---- Lines and stations (redrawn when the view moves or the drawing boils)

function onScreen(box, margin) {
  return box.maxX >= view.worldX(-margin) && box.minX <= view.worldX(view.width + margin) &&
    box.maxY >= view.worldY(-margin) && box.minY <= view.worldY(view.height + margin);
}

// Northbound shapes stand for each line's track; a route with none draws
// its southbound ones.
function drawnShapes() {
  const hasNorth = new Set();
  for (const s of map.shapes.values()) if (s.direction === 'N') hasNorth.add(s.route);
  return [...map.shapes.values()].filter((s) => s.direction === 'N' || !hasNorth.has(s.route));
}

let trackShapes = [];

function renderLines() {
  const width = lineWidth();
  const seed = theme && !reducedMotion.matches ? 101 + boil : 101;
  linesCtx.clearRect(0, 0, view.width, view.height);
  const visible = trackShapes.filter((s) => onScreen(s.box, 40));
  // One color at a time onto scratch, so a line never darkens itself, then
  // onto the line layer: in light mode crossings darken like real ink.
  const byColor = new Map();
  for (const s of visible) {
    const key = theme.byLine[lineOf(s.route)] ? lineOf(s.route) : 'S';
    const color = theme.byLine[key].marker;
    if (!byColor.has(color)) byColor.set(color, { look: theme.byLine[key], shapes: [] });
    byColor.get(color).shapes.push(s);
  }
  for (const { look, shapes } of byColor.values()) {
    scratchCtx.clearRect(0, 0, view.width, view.height);
    for (const s of shapes) strokeShape(scratchCtx, view, s, look.marker, look.streak, width, seed + seedOf(s.id) % 50);
    linesCtx.globalCompositeOperation = theme.dark ? 'source-over' : 'multiply';
    linesCtx.globalAlpha = theme.dark ? 0.88 : 0.95;
    linesCtx.drawImage(scratch, 0, 0, view.width, view.height);
  }
  linesCtx.globalCompositeOperation = 'source-over';
  linesCtx.globalAlpha = 1;

  visibleStations = [];
  if (width < 4) return;
  const seen = new Set();
  for (const s of visible) {
    const look = theme.byLine[lineOf(s.route)] || theme.byLine.S;
    const offset = laneOf(s.route) * width * 1.02 * (s.direction === 'S' ? -1 : 1);
    for (const [id, d] of s.stops) {
      const key = lineOf(s.route) + id;
      if (seen.has(key)) continue;
      seen.add(key);
      const p = pointAt(s, d);
      const x = view.x(p.x) - p.dy * offset, y = view.y(p.y) + p.dx * offset;
      if (x < -20 || y < -20 || x > view.width + 20 || y > view.height + 20) continue;
      stationDot(linesCtx, x, y, look.station, width, seedOf(key));
      visibleStations.push({ id, x: p.x, y: p.y });
    }
  }
}

// ---- Trains --------------------------------------------------------------

async function poll() {
  try {
    const response = await fetch('/api/trains.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('trains ' + response.status);
    const body = await response.json();
    clockSkew = body.generatedAt - Date.now() / 1000;
    trains = body.trains;
    setStatus(trains.length === 1 ? '1 train running now' : trains.length + ' trains running now');
  } catch (error) {
    setStatus(trains.length ? 'Could not refresh trains. Trying again soon.' : 'Could not load trains. Trying again soon.', true);
  }
  if (reducedMotion.matches) requestFrame();
}

function setStatus(text, problem) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-problem', Boolean(problem));
}

function riders(trip, station) {
  return (car) => 1 + seedOf(trip + car + station) % 7;
}

function drawTrains(now, dt) {
  const width = lineWidth();
  const ease = reducedMotion.matches ? 1 : Math.min(1, dt * 2.5);
  for (const train of trains) {
    const placed = placeTrain(map, train, now);
    if (!placed) continue;
    // Glide toward the new estimate instead of jumping when a poll lands.
    const last = shown.get(train.tripId);
    let d = placed.d;
    if (last && last.shapeId === placed.shape.id && Math.abs(last.d - d) < 2500) {
      d = last.d + (d - last.d) * ease;
    }
    shown.set(train.tripId, { shapeId: placed.shape.id, d });
    if (!onScreen(placed.shape.box, 60)) continue;
    const look = theme.byLine[lineOf(train.route)] || theme.byLine.S;
    drawTrain(ctx, view, { shape: placed.shape, d, seed: seedOf(train.tripId) }, {
      width, color: look.car, ink: theme.ink, boil: reducedMotion.matches ? 0 : boil % 3,
      riders: riders(train.tripId, train.nextStop),
    });
    noticeStop(train, placed, d);
  }
}

// When a train comes to a stop, a few riders step off and walk away.
function noticeStop(train, placed, d) {
  const station = placed.stoppedAt;
  const before = stoppedAt.get(train.tripId);
  stoppedAt.set(train.tripId, station);
  if (!station || before === station || lineWidth() < 6 || reducedMotion.matches) return;
  const p = pointAt(placed.shape, d);
  const count = 1 + seedOf(train.tripId + station) % 4;
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2, dist = 60 + Math.random() * 120;
    addPerson(p.x, p.y, p.x + Math.cos(angle) * dist, p.y + Math.sin(angle) * dist);
  }
}

// ---- People (made up: the MTA publishes no live rider counts) ------------

function addPerson(x, y, tx, ty) {
  if (people.length >= MAX_PEOPLE) return;
  people.push({ x, y, tx, ty, speed: 5 + Math.random() * 5, seed: (Math.random() * 1e9) | 0, phase: Math.random() * 6 });
}

function updatePeople(dt) {
  const width = lineWidth();
  if (width < 6 || reducedMotion.matches) { people = []; return; }
  // Others walk in toward a station from the streets around it.
  const arrivalsPerSecond = Math.min(16, visibleStations.length * 0.8);
  if (visibleStations.length && Math.random() < arrivalsPerSecond * dt) {
    const s = visibleStations[(Math.random() * visibleStations.length) | 0];
    const angle = Math.random() * Math.PI * 2, dist = 70 + Math.random() * 140;
    addPerson(s.x + Math.cos(angle) * dist, s.y + Math.sin(angle) * dist, s.x, s.y);
  }
  people = people.filter((p) => {
    const dx = p.tx - p.x, dy = p.ty - p.y, left = Math.hypot(dx, dy);
    if (left < 3) return false;
    const step = Math.min(left, p.speed * dt);
    p.x += (dx / left) * step;
    p.y += (dy / left) * step;
    p.phase += dt * 9;
    return true;
  });
  for (const p of people) drawPerson(ctx, view.x(p.x), view.y(p.y), width, theme.ink, p.seed, p.phase);
}

// ---- Frame loop ----------------------------------------------------------

let frameRequested = false;

function requestFrame() {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(frame);
}

function frame(time) {
  frameRequested = false;
  const dt = Math.min(0.1, (time - lastFrame) / 1000);
  lastFrame = time;
  if (!reducedMotion.matches && time - lastBoil > BOIL_MS) {
    boil++;
    lastBoil = time;
    linesDirty = true;
  }
  if (linesDirty && map && theme) {
    renderLines();
    linesDirty = false;
  }
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, view.width, view.height);
  if (map) {
    ctx.drawImage(lines, 0, 0, view.width, view.height);
    drawTrains(Date.now() / 1000 + clockSkew, dt);
    updatePeople(dt);
  }
  if (!reducedMotion.matches) requestFrame();
}

// ---- Input ---------------------------------------------------------------

const pointers = new Map();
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
    const [a, b] = [...pointers.values()];
    const other = a === last ? b : a;
    const distance = Math.hypot(now.x - other.x, now.y - other.y);
    if (pinchDistance) zoomAt(distance / pinchDistance, (now.x + other.x) / 2, (now.y + other.y) / 2);
    pinchDistance = distance;
  }
  pointers.set(event.pointerId, now);
  requestFrame();
});

for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, (event) => {
    pointers.delete(event.pointerId);
    pinchDistance = 0;
    if (!pointers.size) canvas.classList.remove('is-dragging');
  });
}

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  zoomAt(Math.exp(-event.deltaY * 0.0015), event.offsetX, event.offsetY);
  requestFrame();
}, { passive: false });

canvas.addEventListener('keydown', (event) => {
  const step = 80;
  const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
  if (moves[event.key]) panBy(...moves[event.key]);
  else if (event.key === '+' || event.key === '=') zoomAt(1.4, view.width / 2, view.height / 2);
  else if (event.key === '-') zoomAt(1 / 1.4, view.width / 2, view.height / 2);
  else return;
  event.preventDefault();
  requestFrame();
});

document.getElementById('zoom-in').addEventListener('click', () => {
  zoomAt(1.5, view.width / 2, view.height / 2);
  requestFrame();
});
document.getElementById('zoom-out').addEventListener('click', () => {
  zoomAt(1 / 1.5, view.width / 2, view.height / 2);
  requestFrame();
});

// ---- Start ---------------------------------------------------------------

async function start() {
  readTheme();
  new ResizeObserver(() => { resize(); requestFrame(); }).observe(canvas);
  new MutationObserver(() => { readTheme(); requestFrame(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readTheme(); requestFrame(); });
  reducedMotion.addEventListener('change', requestFrame);
  resize();
  requestFrame();

  try {
    map = await loadMap();
  } catch (error) {
    setStatus('Could not load the map. Reload to try again.', true);
    return;
  }
  trackShapes = drawnShapes();
  const timesSquare = map.stations.get('127');
  if (timesSquare) { view.cx = timesSquare.x + 300; view.cy = timesSquare.y + 600; }
  view.scale = Math.max(0.12, Math.min(0.6, view.width / 2600));
  linesDirty = true;
  await poll();
  setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  requestFrame();
}

start();
