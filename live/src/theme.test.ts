import { describe, expect, it } from 'vitest';

import { mix } from './theme';

describe('mix', () => {
  it('mixes hex colors', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('rgb(128 128 128)');
  });

  it('mixes short hex and an earlier mix', () => {
    expect(mix(mix('#f00', '#00f', 0.5), '#000', 1)).toBe('rgb(0 0 0)');
  });
});
