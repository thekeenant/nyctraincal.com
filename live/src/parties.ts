// People who travel together: friends or a family, 2 to 4 of them, who
// come onto the platform together, wait side by side, get on the same car,
// ride, get off and change trains together. A family may have kids with
// them, drawn as smaller dots.
//
// Who is in a party follows from the same seeded draws as everything else
// about a person, so everyone watching sees the same groups.

/** How often someone comes with others, and how often those are family. */
const PARTY_CHANCE = 0.22;
const FAMILY_CHANCE = 0.4;
/** A kid's dot, as a share of a grown-up's. */
export const KID_SIZE = 0.72;
/** How far apart, in meters, people in a party wait: close, not touching. */
const PARTY_SPACING_METERS = 0.9;

export type PartyKind = 'friends' | 'family';

/** A group traveling together; their lives all point at it. */
export interface Party {
  kind: PartyKind;
  size: number;
  /** Seeds the whole group's trip, so they all plan the same one. */
  seed: number;
  /** Where they meet to wait for the train of a leg, chosen by the first there. */
  meet: { leg: number; at: [number, number]; count: number } | null;
  /** The car the first of them to board got on, for the rest to follow. */
  car: { tripId: string; car: number } | null;
}

/** One person's place in a party: which of them, and whether a kid. */
export interface Member {
  party: Party;
  index: number;
  kid: boolean;
}

/**
 * Who comes with someone, from their seeded `random`: nobody (null) most of
 * the time, else the whole party in order, the first of them leading.
 */
export function drawParty(random: () => number): Member[] | null {
  if (random() >= PARTY_CHANCE) return null;
  // Mostly twos, fewer threes and fours.
  const roll = random();
  const size = roll < 0.6 ? 2 : roll < 0.88 ? 3 : 4;
  const kind: PartyKind = random() < FAMILY_CHANCE ? 'family' : 'friends';
  const party: Party = { kind, size, seed: Math.floor(random() * 1e9), meet: null, car: null };
  // A family has at least one grown-up first; the rest may be kids.
  return Array.from({ length: size }, (_, index) => ({
    party,
    index,
    kid: kind === 'family' && index > 0 && random() < 0.6,
  }));
}

/** How far along the platform from the leader member `index` waits. */
export function spacingOf(index: number): number {
  return index * PARTY_SPACING_METERS;
}

/** A line for a person's card: who they are with, or null if alone. */
export function partyLine(member: Member | null): string | null {
  if (!member) return null;
  const others = member.party.size - 1;
  if (member.party.kind === 'family') return member.kid ? 'With their family' : 'With family';
  return others === 1 ? 'With a friend' : `With ${String(others)} friends`;
}
