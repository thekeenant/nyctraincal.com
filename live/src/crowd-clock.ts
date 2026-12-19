// Made-up people that are the same for everyone looking: who comes onto a
// platform, and when, follows from the clock and the station alone, and
// everything about each person from their own seed. Two people watching
// the same station at the same time see the same crowd.

// Arrivals are decided one whole second at a time.
const SLOT_SECONDS = 1;

/** A random-number source from a seed: the same numbers for the same seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole-number seed from text, the same every time. */
export function seedFromText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A number in 0..1 from text, the same every time. */
export function shareOfText(text: string): number {
  return seedFromText(text) / 4294967295;
}

/**
 * The seconds, as whole slots since the epoch, in which someone comes onto
 * the platform at `station`, after `from` and up to `to` (seconds since the
 * epoch), at `rate` people a second on average.
 */
export function arrivalsBetween(station: string, from: number, to: number, rate: number): number[] {
  const out: number[] = [];
  const first = Math.floor(from / SLOT_SECONDS) + 1;
  const last = Math.floor(to / SLOT_SECONDS);
  for (let slot = first; slot <= last; slot++) {
    if (seededRandom(seedFromText(`${station}@${String(slot)}`))() < rate * SLOT_SECONDS) {
      out.push(slot);
    }
  }
  return out;
}

/** The seed of whoever comes onto `station`'s platform in `slot`. */
export function arrivalSeed(station: string, slot: number): number {
  return seedFromText(`${station}#${String(slot)}`);
}
