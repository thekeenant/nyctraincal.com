import { describe, expect, it } from 'vitest';

import { showsIntro } from './intro-video';

describe('intro video', () => {
  it('shows only until it has been closed once', () => {
    expect(showsIntro(null)).toBe(true);
    expect(showsIntro('1')).toBe(false);
  });
});
