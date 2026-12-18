import { describe, expect, it } from 'vitest';

import { placeHash, readPlace } from './place-link';

describe('place links', () => {
  it('round-trips the view and the open stop', () => {
    const hash = placeHash({ view: { x: 1234.56, y: -987.04, scale: 2.5 }, stop: 'R17' });
    expect(hash).toBe('#map=1234.6,-987.0,2.500&stop=R17');
    expect(readPlace(hash)).toEqual({ view: { x: 1234.6, y: -987, scale: 2.5 }, stop: 'R17' });
  });

  it('reads older links with only a stop', () => {
    expect(readPlace('#stop=127')).toEqual({ view: null, stop: '127' });
  });

  it('ignores a broken view', () => {
    expect(readPlace('#map=1,2').view).toBeNull();
    expect(readPlace('#map=a,b,c').view).toBeNull();
    expect(readPlace('#map=1,2,0').view).toBeNull();
    expect(readPlace('').stop).toBeNull();
  });
});
