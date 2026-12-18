// The hand-drawn look: marker lines that wobble, cars full of riders, dots
// for people. Everything here draws to a canvas in screen pixels; the caller
// passes a view that turns world meters into pixels.

import { pointAt } from './live-geometry.js';

// Each line family sits in its own lane so lines that share track (A and D
// on Central Park West, N and B in Brooklyn) show side by side instead of
// on top of each other. Lanes are line widths from the shape's center.
const LANES = {
  A: -2, C: -2, E: -2, B: -1, D: -1, F: -1, M: -1, G: 0, J: 2, Z: 2, L: 2,
  N: 1, Q: 1, R: 1, W: 1, 1: -1, 2: -1, 3: -1, 4: 0, 5: 0, 6: 0, 7: 0, S: 1, SI: 0,
};
const CARS = 4;

// Route ids in the feeds to the bullet whose color they use (`7X` is the
// express 7; FS, GS and H are the three shuttles).
export function lineOf(route) {
  if (route === 'FS' || route === 'GS' || route === 'H') return 'S';
  if (route === 'SI') return 'SI';
  return route.replace(/X$/, '');
}

export function laneOf(route) {
  return LANES[lineOf(route)] || 0;
}

// Smooth value noise in -1..1, the same for the same inputs, so a wobble
// stays put between frames until the seed changes.
function hash(x, y, seed) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 982451653);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function noise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

// A whole number from a string, for per-train choices that never change.
export function seedOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

// A tile of paper grain, made once per theme.
export function paperPattern(ctx, paper, grain) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 180;
  const t = tile.getContext('2d');
  t.fillStyle = paper;
  t.fillRect(0, 0, 180, 180);
  t.fillStyle = grain;
  for (let i = 0; i < 1400; i++) {
    const x = hash(i, 1, 7) * 180, y = hash(i, 2, 7) * 180;
    t.globalAlpha = 0.15 + hash(i, 3, 7) * 0.35;
    t.fillRect(x, y, 1 + hash(i, 4, 7) * 1.5, 1);
  }
  return ctx.createPattern(tile, 'repeat');
}

// The shape's points in screen pixels, pushed sideways into its lane,
// broken into short steps and shaken a little.
function wobblyPath(view, shape, offset, amp, seed) {
  const { xs, ys } = shape;
  const sx = [], sy = [];
  for (let i = 0; i < xs.length; i++) {
    const x = view.x(xs[i]), y = view.y(ys[i]);
    const n = sx.length;
    if (n && Math.abs(x - sx[n - 1]) + Math.abs(y - sy[n - 1]) < 2 && i < xs.length - 1) continue;
    sx.push(x); sy.push(y);
  }
  const out = [];
  for (let i = 0; i < sx.length; i++) {
    // The normal is the average of the two segments meeting here.
    const a = Math.max(0, i - 1), b = Math.min(sx.length - 1, i + 1);
    let nx = -(sy[b] - sy[a]), ny = sx[b] - sx[a];
    const len = Math.hypot(nx, ny) || 1;
    nx /= len; ny /= len;
    const x = sx[i] + nx * offset, y = sy[i] + ny * offset;
    if (out.length) {
      const [px, py] = out[out.length - 1];
      const steps = Math.floor(Math.hypot(x - px, y - py) / 9);
      for (let s = 1; s < steps; s++) out.push([px + (x - px) * s / steps, py + (y - py) * s / steps]);
    }
    out.push([x, y]);
  }
  for (const p of out) {
    const wx = view.worldX(p[0]) * view.scale / 30, wy = view.worldY(p[1]) * view.scale / 30;
    p[0] += noise(wx, wy, seed) * amp;
    p[1] += noise(wx, wy, seed + 11) * amp;
  }
  return out;
}

// One family of lines, opaque, into `ctx`: chunks of varying width with
// round ends give the bumpy edge of a marker, then a few darker streaks.
export function strokeShape(ctx, view, shape, color, streak, width, seed) {
  const offset = laneOf(shape.route) * width * 1.02 * (shape.direction === 'S' ? -1 : 1);
  const path = wobblyPath(view, shape, offset, width * 0.16, seed);
  if (path.length < 2) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  for (let i = 0; i < path.length - 1; i += 4) {
    const [x, y] = path[i];
    ctx.lineWidth = width * (1 + 0.1 * noise(x / 14, y / 14, seed + 3));
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let j = i + 1; j <= Math.min(i + 4, path.length - 1); j++) ctx.lineTo(path[j][0], path[j][1]);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.18;
  ctx.strokeStyle = streak;
  ctx.lineWidth = width * 0.35;
  ctx.beginPath();
  path.forEach(([x, y], i) => {
    const s = noise(x / 40, y / 40, seed + 5) * width * 0.25;
    if (i) ctx.lineTo(x + s, y + s); else ctx.moveTo(x + s, y + s);
  });
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// A station: a darker blot on its line.
export function stationDot(ctx, x, y, color, width, seed) {
  ctx.fillStyle = color;
  blob(ctx, x, y, width * 0.34, width * 0.34, 0, seed);
  ctx.fill();
}

// A rough ellipse-ish blob; also the riders and walkers.
function blob(ctx, x, y, rx, ry, angle, seed) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const t = (i / 9) * Math.PI * 2;
    const r = 1 + 0.14 * noise(i * 0.9, seed % 97, seed);
    const px = Math.cos(t) * rx * r, py = Math.sin(t) * ry * r;
    const X = x + px * cos - py * sin, Y = y + px * sin + py * cos;
    if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
  }
  ctx.closePath();
}

// A car: a rounded box (a superellipse) with a slightly uneven outline.
function carPath(ctx, cx, cy, length, width, angle, seed) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const steps = 28;
  ctx.beginPath();
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    const wobble = 1 + 0.05 * noise(i * 0.7, seed % 89, seed);
    const px = Math.sign(c) * Math.pow(Math.abs(c), 0.4) * (length / 2) * wobble;
    const py = Math.sign(s) * Math.pow(Math.abs(s), 0.4) * (width / 2) * wobble;
    const X = cx + px * cos - py * sin, Y = cy + px * sin + py * cos;
    if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
  }
  ctx.closePath();
}

// A train: CARS cars trailing back from its position along the shape, each
// with a few riders. `riders(car)` says how many are aboard.
export function drawTrain(ctx, view, placed, look) {
  const { shape, d, seed } = placed;
  const { width, color, ink, riders, boil } = look;
  const lane = laneOf(shape.route) * width * 1.02;
  const side = (shape.direction === 'S' ? -1 : 1);
  const offset = (lane + width * 0.42) * side;
  const carLength = Math.max(width * 2.5, 7);
  const carWidth = Math.max(width * 1.55, 4);
  const pitch = (carLength + width * 0.3) / view.scale;
  for (let car = 0; car < CARS; car++) {
    const p = pointAt(shape, d - (car + 0.5) * pitch);
    const nx = -p.dy, ny = p.dx;
    const x = view.x(p.x) + nx * offset, y = view.y(p.y) + ny * offset;
    if (x < -40 || y < -40 || x > view.width + 40 || y > view.height + 40) continue;
    const angle = Math.atan2(p.dy, p.dx);
    ctx.fillStyle = color;
    carPath(ctx, x, y, carLength, carWidth, angle, seed + car * 31 + boil);
    ctx.fill();
    if (width < 5) continue;
    ctx.fillStyle = ink;
    const count = riders(car);
    for (let k = 0; k < count; k++) {
      const col = (k >> 1) - 1.5, row = (k & 1) - 0.5;
      const jx = noise(k, car, seed) * 0.18, jy = noise(k + 9, car, seed) * 0.2;
      const lx = (col / 4.4 + jx) * carLength, ly = (row * 0.5 + jy) * carWidth;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      blob(ctx, x + lx * cos - ly * sin, y + lx * sin + ly * cos, width * 0.15, width * 0.14, k, seed + k);
      ctx.fill();
    }
  }
}

// A person: a dot that bobs a little as it walks.
export function drawPerson(ctx, x, y, width, ink, seed, phase) {
  ctx.fillStyle = ink;
  blob(ctx, x, y + Math.sin(phase) * width * 0.04, width * 0.16, width * 0.15, phase * 0.2, seed);
  ctx.fill();
}
