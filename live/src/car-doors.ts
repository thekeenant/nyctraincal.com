// Where people walk through a car's door: beside it on the platform, out
// through it, along the aisle to a seat, and how many go side by side.

import { seedFromText } from './crowd-clock';
import type { CarDoor, Walk } from './people';

// Steps on a boarder's walk: beside the door, the edge, the door, the
// car's middle, the aisle, the seat.
/** Where a car is and which way it faces: its middle and heading. */
export interface Pose {
  x: number;
  y: number;
  hx: number;
  hy: number;
}

/**
 * Carries a point that is inside a car from where the car was (`from`) to
 * where it is now (`to`): the same place in the car, so someone walking
 * to their seat or to the door moves with the car as it moves and turns.
 */
export function carry([px, py]: [number, number], from: Pose, to: Pose): [number, number] {
  const dx = px - from.x;
  const dy = py - from.y;
  const along = dx * from.hx + dy * from.hy;
  const across = -dx * from.hy + dy * from.hx;
  return [to.x + along * to.hx - across * to.hy, to.y + along * to.hy + across * to.hx];
}

/** Seats in a car: four columns, a seat each side of the aisle. */
export const SEATS_PER_CAR = 8;

export const BOARD_PATH = 6;
// People side by side in a door are this far apart, about a shoulder.
export const LANE_METERS = 0.55;

// How many go through a car's door side by side: mostly two, sometimes one
// or three, the same for everyone watching.
export function doorWidth(tripId: string, car: number): number {
  const h = seedFromText(`${tripId}:${String(car)}:door`) / 2 ** 32;
  return h < 0.2 ? 1 : h < 0.8 ? 2 : 3;
}

// A point moved `lane` meters along the car, for walking side by side.
export function beside(door: CarDoor, p: [number, number], lane: number): [number, number] {
  return [p[0] + door.hx * lane, p[1] + door.hy * lane];
}

// The point of the aisle (the car's middle line) level with a seat.
export function aisleBeside(door: CarDoor, seat: [number, number]): [number, number] {
  const along = (seat[0] - door.x) * door.hx + (seat[1] - door.y) * door.hy;
  return [door.x + door.hx * along, door.y + door.hy * along];
}

// Where a boarder waits: on the platform edge a little to the side of the
// door they came from, out of the way of anyone getting off.
export function besideDoor(door: CarDoor, edge: [number, number], from: Walk): [number, number] {
  const side = (from.x - edge[0]) * door.hx + (from.y - edge[1]) * door.hy >= 0 ? 1 : -1;
  const aside = door.half * 0.7 * side;
  return [edge[0] + door.hx * aside, edge[1] + door.hy * aside];
}

// A step out from the platform edge, away from the car.
export function stepOut(door: CarDoor, edge: [number, number]): [number, number] {
  const out = 2.5;
  return [edge[0] - door.hy * out, edge[1] + door.hx * out];
}

// The middle of a car's right side: its door.
export function doorOf(door: CarDoor): [number, number] {
  const out = door.half - 0.3;
  return [door.x - door.hy * out, door.y + door.hx * out];
}

// A free seat picked by the person's own seed, so cars fill in no order.
export function randomFreeSeat(door: CarDoor, seed: number): number {
  const free: number[] = [];
  for (let k = 0; k < door.seats.length; k++) if (!(door.used & (1 << k))) free.push(k);
  return free[Math.floor((seedFromText(String(seed)) / 2 ** 32) * free.length)] ?? -1;
}

export function firstFreeSeat(door: CarDoor): number {
  for (let k = 0; k < door.seats.length; k++) if (!(door.used & (1 << k))) return k;
  return -1;
}
