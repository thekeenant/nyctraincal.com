import { describe, expect, it } from 'vitest';
import { seededRandom } from './crowd-clock';
import { drawParty, partyLine } from './parties';

describe('drawParty', () => {
  it('is the same for the same seed, for everyone watching', () => {
    for (let seed = 1; seed < 50; seed++) {
      const a = drawParty(seededRandom(seed));
      const b = drawParty(seededRandom(seed));
      expect(a?.map((m) => [m.index, m.kid, m.party.kind, m.party.size])).toEqual(
        b?.map((m) => [m.index, m.kid, m.party.kind, m.party.size]),
      );
    }
  });

  it('makes groups of 2 to 4 sometimes, led by a grown-up', () => {
    let groups = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const party = drawParty(seededRandom(seed));
      if (!party) continue;
      groups++;
      expect(party.length).toBeGreaterThanOrEqual(2);
      expect(party.length).toBeLessThanOrEqual(4);
      expect(party[0]?.kid).toBe(false);
      for (const m of party) expect(m.party).toBe(party[0]?.party);
    }
    // About one in five.
    expect(groups / 2000).toBeGreaterThan(0.15);
    expect(groups / 2000).toBeLessThan(0.3);
  });
});

describe('partyLine', () => {
  const party = (kind: 'friends' | 'family', size: number) => ({
    kind,
    size,
    seed: 1,
    meet: null,
    car: null,
  });

  it('says who they are with', () => {
    expect(partyLine(null)).toBeNull();
    expect(partyLine({ party: party('friends', 2), index: 0, kid: false })).toBe('With a friend');
    expect(partyLine({ party: party('friends', 3), index: 1, kid: false })).toBe('With 2 friends');
    expect(partyLine({ party: party('family', 3), index: 0, kid: false })).toBe('With family');
    expect(partyLine({ party: party('family', 3), index: 2, kid: true })).toBe('With their family');
  });
});
