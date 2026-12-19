// Riders already aboard a train when it comes into view, the same for
// everyone watching: each from the trip, car and seat, some of them in
// groups that sit together.

import { seedFromText, seededRandom, shareOfText } from './crowd-clock';
import { SEATS_PER_CAR } from './car-doors';
import { drawParty, type Member } from './parties';
import type { Life, Rider, RiderStart } from './people';
import type { Leg } from './trips';

// Up to this many riders in a car of a train new to the map, until the
// ridership data says how busy the hour is.
export const MAX_SEEDED_PER_CAR = 4;

// Riders already on a train coming into view: each got on a few stops
// back and gets off a few stops on; their trip past that is worked out
// when it is needed. Each car has about `perCar` of them, from none to
// twice that, never more than its seats.
export function seedRiders(
  tripId: string,
  cars: number,
  start: RiderStart,
  perCar: number,
  newLife: (ride: Leg, seed: number, member: Member | null) => Life,
): Rider[] {
  const riders: Rider[] = [];
  if (start.ahead.length === 0 || start.watched) return riders;
  for (let car = 0; car < cars; car++) {
    const count = Math.min(
      SEATS_PER_CAR,
      Math.floor(shareOfText(`${tripId}:${String(car)}`) * 2 * perCar + 0.5),
    );
    // The rest of a group whose first sat in the seat before, with the
    // ride they share.
    let group: { members: Member[]; ride: Leg } | null = null;
    // Which seats they take, in order: spread over the car, not the same
    // end of every car.
    const order = seatOrder(seededRandom(seedFromText(`${tripId}:${String(car)}:seats`)));
    for (let k = 0; k < count; k++) {
      const seat = order[k] ?? k;
      // The same riders for everyone: each from the trip, car and seat.
      const random = seededRandom(seedFromText(`${tripId}:${String(car)}:${String(k)}`));
      const next = group?.members.shift();
      if (group && next) {
        riders.push({
          life: newLife(group.ride, Math.floor(random() * 1e9), next),
          car,
          seat,
          stayed: null,
        });
        continue;
      }
      const stop = Math.min(start.ahead.length - 1, Math.floor(random() * 6));
      const ride: Leg = {
        route: start.route,
        direction: start.direction,
        board: start.boarded,
        alight: start.ahead[stop] ?? '',
      };
      const seed = Math.floor(random() * 1e9);
      const members = drawParty(random);
      const first = members?.shift() ?? null;
      // A group is as many as there are seats left for them in the car.
      if (first && members) {
        first.party.size = Math.min(first.party.size, count - k);
        members.length = first.party.size - 1;
        if (members.length) group = { members, ride };
      }
      const member = first && first.party.size > 1 ? first : null;
      riders.push({ life: newLife(ride, seed, member), car, seat, stayed: null });
    }
  }
  return riders;
}

/**
 * A car's seats in the order riders already aboard take them: the seat
 * columns shuffled, and each column's two seats either way round, so one
 * to three riders sit anywhere in the car and a group sits side by side.
 * Seat k is in column k >> 1 (see riderSpots).
 */
export function seatOrder(random: () => number): number[] {
  const columns = Array.from({ length: SEATS_PER_CAR / 2 }, (_, c) => c);
  for (let i = columns.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [columns[i], columns[j]] = [columns[j] ?? 0, columns[i] ?? 0];
  }
  return columns.flatMap((c) => (random() < 0.5 ? [2 * c, 2 * c + 1] : [2 * c + 1, 2 * c]));
}
