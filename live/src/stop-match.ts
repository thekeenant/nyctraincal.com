// Matching what someone types against stop names, the way transit apps
// do: every word typed must start a word of the name (or be a line), small
// typos in longer words are forgiven, and "street" finds "St".

/** A stop as the search lists it. */
export interface StopEntry {
  id: string;
  name: string;
  /** Lines that stop there, in the MTA's usual order. */
  routes: string[];
}

// Spelled-out words and their short forms in the MTA's names.
const SHORT: Record<string, string> = {
  street: 'st',
  avenue: 'av',
  ave: 'av',
  square: 'sq',
  road: 'rd',
  boulevard: 'blvd',
  parkway: 'pkwy',
  place: 'pl',
  center: 'ctr',
  centre: 'ctr',
  heights: 'hts',
  junction: 'jct',
  terminal: 'term',
  plaza: 'plz',
  saint: 'st',
};

/** Lowercase words, short forms, and "42nd" read as "42". */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => SHORT[w] ?? shortOfTypo(w) ?? w.replace(/^(\d+)(st|nd|rd|th)$/, '$1'));
}

// A long word typed one letter off ("sqare", "avenu") reads as its short
// form too, as long as the word is long enough to tell.
function shortOfTypo(word: string): string | undefined {
  if (word.length < 5) return undefined;
  for (const [long, short] of Object.entries(SHORT)) {
    if (long.length >= 5 && editDistance(word, long) === 1) return short;
  }
  return undefined;
}

/**
 * The best `limit` stops for `query`, best first. A stop is in only if
 * every word typed matches: a word of its name exactly or as a start, a
 * line that stops there, or a name word with one letter wrong.
 */
export function searchStops(stops: StopEntry[], query: string, limit = 8): StopEntry[] {
  const typed = words(query);
  if (!typed.length) return [];
  const scored: [StopEntry, number][] = [];
  for (const stop of stops) {
    const name = words(stop.name);
    const lines = new Set(stop.routes.map((r) => r.toLowerCase()));
    let total = 0;
    for (const [i, w] of typed.entries()) {
      // The last word may still be being typed, so a start counts fully.
      const last = i === typed.length - 1;
      let best = 0;
      for (const n of name) {
        if (n === w) best = Math.max(best, 3);
        else if (n.startsWith(w)) best = Math.max(best, last ? 3 : 2);
        else if (w.length >= 4 && nearly(n, w)) best = Math.max(best, 1);
      }
      if (lines.has(w)) best = Math.max(best, 2);
      if (!best) {
        total = 0;
        break;
      }
      total += best;
    }
    if (!total) continue;
    // Names that start with what was typed, and shorter names, first.
    const first = typed[0];
    if (first && name[0]?.startsWith(first)) total += 1;
    scored.push([stop, total - name.length * 0.01]);
  }
  scored.sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name));
  return scored.slice(0, limit).map(([stop]) => stop);
}

// Whether two words are one letter apart (one changed, added, dropped or
// swapped with its neighbor),
// or `typed` is that close to the start of `word`.
function nearly(word: string, typed: string): boolean {
  const target = word.length > typed.length + 1 ? word.slice(0, typed.length) : word;
  return editDistance(target, typed) <= 1;
}

// Edits between two words, a swap of two letters side by side counting as
// one (optimal string alignment distance).
function editDistance(a: string, b: string): number {
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    const prev = rows[i - 1] ?? [];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, (rows[i - 2]?.[j - 2] ?? 0) + 1);
      }
      row[j] = d;
    }
    rows.push(row);
  }
  return rows[a.length]?.[b.length] ?? 0;
}
