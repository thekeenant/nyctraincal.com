import { describe, expect, it } from 'vitest';

import { startsOpen } from './live-card';

describe('startsOpen', () => {
  it('starts folded on a phone and open elsewhere with nothing saved', () => {
    expect(startsOpen(null, true)).toBe(false);
    expect(startsOpen(null, false)).toBe(true);
  });

  it('keeps the saved choice on any screen', () => {
    expect(startsOpen('open', true)).toBe(true);
    expect(startsOpen('closed', false)).toBe(false);
  });

  it('ignores a value it did not save', () => {
    expect(startsOpen('maybe', true)).toBe(false);
  });
});
