// Made-up trips for the walkers: from a place to a place, for a reason,
// routed over the real lines with any changes of train. Places mixed with
// reasons and every station as a start make many thousands of trips.

import { lineOf } from './draw';
import type { Direction, SubwayMap } from './geometry';
import { PLACES, reasonFor, type Place } from './places';

/** One train ridden: its route and way, and where it is boarded and left. */
export interface Leg {
  route: string;
  direction: Direction;
  board: string;
  alight: string;
}

export interface Trip {
  /** Where it starts and where it goes, as people say them. */
  from: string;
  to: string;
  reason: string;
  legs: Leg[];
}

// Costs in rough minutes: a stop's ride is its meters over this pace plus
// the stop itself, and changing trains costs this much.
const RIDE_METERS_PER_MINUTE = 600;
const STOP_MINUTES = 0.5;
const CHANGE_MINUTES = 5;
// Stations with the same name this close are one complex: a change of
// train between them is a walk through the station.
const COMPLEX_METERS = 400;
const MAX_LEGS = 3;
const TREES_KEPT = 40;

interface Node {
  station: string;
  route: string;
  direction: Direction;
  /** Edges: the next node and what it costs. */
  next: [number, number][];
}

export class Router {
  private readonly nodes: Node[] = [];
  private readonly atStation = new Map<string, number[]>();
  private readonly placeStations: [Place, string][] = [];
  private readonly trees = new Map<string, { cost: Float64Array; back: Int32Array }>();

  constructor(private readonly map: SubwayMap) {
    const index = new Map<string, number>();
    const nodeOf = (station: string, route: string, direction: Direction): number => {
      const key = `${station}|${route}|${direction}`;
      let i = index.get(key);
      if (i === undefined) {
        i = this.nodes.length;
        this.nodes.push({ station, route, direction, next: [] });
        index.set(key, i);
        const list = this.atStation.get(station);
        if (list) list.push(i);
        else this.atStation.set(station, [i]);
      }
      return i;
    };
    const ridden = new Set<string>();
    for (const shape of map.shapes.values()) {
      for (let k = 0; k + 1 < shape.stops.length; k++) {
        const [a, da] = shape.stops[k] ?? ['', 0];
        const [b, db] = shape.stops[k + 1] ?? ['', 0];
        const from = nodeOf(a, shape.route, shape.direction);
        const to = nodeOf(b, shape.route, shape.direction);
        if (ridden.has(`${String(from)}>${String(to)}`)) continue;
        ridden.add(`${String(from)}>${String(to)}`);
        this.nodes[from]?.next.push([to, STOP_MINUTES + (db - da) / RIDE_METERS_PER_MINUTE]);
      }
    }
    // Changing trains: at one station, or within a complex.
    for (const [station, list] of this.atStation) {
      const near = [station, ...this.complexOf(station)];
      for (const a of list) {
        for (const other of near) {
          for (const b of this.atStation.get(other) ?? []) {
            if (a !== b) this.nodes[a]?.next.push([b, CHANGE_MINUTES]);
          }
        }
      }
    }
    for (const place of PLACES) {
      const station = [...map.stations.values()].find(
        (s) =>
          s.name === place.stop &&
          (map.byStation.get(s.id) ?? []).some((shape) => lineOf(shape.route) === place.line),
      );
      if (station) this.placeStations.push([place, station.id]);
    }
  }

  /** The places that resolved to a stop, with that stop. */
  get places(): readonly [Place, string][] {
    return this.placeStations;
  }

  /** Other stations of the same complex: same name, a short walk away. */
  complexOf(station: string): string[] {
    const s = this.map.stations.get(station);
    if (!s) return [];
    return [...this.map.stations.values()]
      .filter(
        (o) =>
          o.id !== station &&
          o.name === s.name &&
          Math.hypot(o.x - s.x, o.y - s.y) < COMPLEX_METERS,
      )
      .map((o) => o.id);
  }

  /** The quickest way between two stations, train by train, if any. */
  route(from: string, to: string): Leg[] | null {
    const { cost, back } = this.treeFrom(from);
    let end = -1;
    for (const i of this.atStation.get(to) ?? []) {
      if ((cost[i] ?? Infinity) < (cost[end] ?? Infinity)) end = i;
    }
    if (end < 0) return null;
    const path: Node[] = [];
    for (let i = end; i >= 0; i = back[i] ?? -1) {
      const node = this.nodes[i];
      if (node) path.unshift(node);
    }
    // Runs of one route and way are legs; a change of node at one station
    // (or within a complex) is a change of train.
    const legs: Leg[] = [];
    for (let k = 0; k + 1 < path.length; k++) {
      const a = path[k];
      const b = path[k + 1];
      if (!a || b?.route !== a.route || a.direction !== b.direction || a.station === b.station) {
        continue;
      }
      const last = legs.at(-1);
      if (last?.route === a.route && last.direction === a.direction && last.alight === a.station) {
        last.alight = b.station;
      } else {
        legs.push({ route: a.route, direction: a.direction, board: a.station, alight: b.station });
      }
    }
    return legs.length ? legs : null;
  }

  // The quickest ways from one station to every other, kept for the few
  // stations asked about most lately: a crowd at one station plans from
  // one search.
  private treeFrom(from: string): { cost: Float64Array; back: Int32Array } {
    const kept = this.trees.get(from);
    if (kept) {
      this.trees.delete(from);
      this.trees.set(from, kept);
      return kept;
    }
    const n = this.nodes.length;
    const cost = new Float64Array(n).fill(Infinity);
    const back = new Int32Array(n).fill(-1);
    const heap: [number, number][] = [];
    for (const i of this.atStation.get(from) ?? []) {
      cost[i] = 0;
      push(heap, [0, i]);
    }
    for (;;) {
      const top = pop(heap);
      if (!top) break;
      const [c, i] = top;
      if (c > (cost[i] ?? Infinity)) continue;
      for (const [j, w] of this.nodes[i]?.next ?? []) {
        const next = c + w;
        if (next < (cost[j] ?? Infinity)) {
          cost[j] = next;
          back[j] = i;
          push(heap, [next, j]);
        }
      }
    }
    const tree = { cost, back };
    this.trees.set(from, tree);
    if (this.trees.size > TREES_KEPT) {
      const [oldest] = this.trees.keys();
      if (oldest !== undefined) this.trees.delete(oldest);
    }
    return tree;
  }

  /**
   * A trip starting at `station` to a place picked by `random`, whose first
   * train `accept` takes (one coming soon, say). Null if none is found in a
   * few tries.
   */
  plan(station: string, random: () => number, accept: (first: Leg) => boolean): Trip | null {
    const from = this.nameAround(station, random);
    for (let tries = 0; tries < 8; tries++) {
      const [place, to] = this.destination(random);
      if (!to || to === station) continue;
      const legs = this.route(station, to);
      const first = legs?.[0];
      // They wait where they are: the first train leaves from this station.
      if (!legs || first?.board !== station || legs.length > MAX_LEGS || !accept(first)) {
        continue;
      }
      return { from, to: place.name, reason: reasonFor(place, random()), legs };
    }
    return null;
  }

  /**
   * The rest of a trip for someone already riding a train: they got on at
   * `boarded` and get off at `alight`, then go on to a place (or are there).
   */
  planFrom(boarded: string, ride: Leg, random: () => number): Trip {
    const from = this.nameAround(boarded, random);
    const there = this.placeStations.filter(([, s]) => s === ride.alight);
    const done = there[Math.floor(random() * there.length)];
    if (done && random() < 0.7) {
      return { from, to: done[0].name, reason: reasonFor(done[0], random()), legs: [ride] };
    }
    for (let tries = 0; tries < 4; tries++) {
      const [place, to] = this.destination(random);
      if (!to || to === ride.alight) continue;
      const rest = this.route(ride.alight, to);
      if (!rest || rest.length >= MAX_LEGS) continue;
      // Staying on the same train is one leg, not a change.
      const [next, ...after] = rest;
      const legs =
        next?.route === ride.route && next.direction === ride.direction
          ? [{ ...ride, alight: next.alight }, ...after]
          : [ride, ...rest];
      return { from, to: place.name, reason: reasonFor(place, random()), legs };
    }
    const name = this.map.stations.get(ride.alight)?.name ?? 'a stop';
    return { from, to: `near ${name}`, reason: `Going to ${name}`, legs: [ride] };
  }

  // Mostly a named place; sometimes any station, to see a friend there.
  private destination(random: () => number): [Place, string] {
    const named = this.placeStations[Math.floor(random() * this.placeStations.length)];
    if (named && random() < 0.75) return named;
    const all = [...this.map.stations.values()];
    const s = all[Math.floor(random() * all.length)];
    const name = s?.name ?? 'a stop';
    return [{ name: `a friend near ${name}`, kind: 'friend', stop: name, line: '' }, s?.id ?? ''];
  }

  // A place at the station, or the station's own name.
  private nameAround(station: string, random: () => number): string {
    const here = this.placeStations.filter(([p, s]) => s === station && p.kind === 'home');
    const pick = here[Math.floor(random() * here.length)];
    if (pick) return pick[0].name;
    return `near ${this.map.stations.get(station)?.name ?? 'a stop'}`;
  }
}

// A small binary heap of [cost, node], cheapest on top.
function push(heap: [number, number][], item: [number, number]): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const p = heap[parent];
    const c = heap[i];
    if (!p || !c || p[0] <= c[0]) break;
    heap[parent] = c;
    heap[i] = p;
    i = parent;
  }
}

function pop(heap: [number, number][]): [number, number] | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (!heap.length || !last) return top;
  heap[0] = last;
  let i = 0;
  for (;;) {
    const l = 2 * i + 1;
    const r = l + 1;
    let m = i;
    if ((heap[l]?.[0] ?? Infinity) < (heap[m]?.[0] ?? Infinity)) m = l;
    if ((heap[r]?.[0] ?? Infinity) < (heap[m]?.[0] ?? Infinity)) m = r;
    if (m === i) break;
    const a = heap[i];
    const b = heap[m];
    if (!a || !b) break;
    heap[i] = b;
    heap[m] = a;
    i = m;
  }
  return top;
}
