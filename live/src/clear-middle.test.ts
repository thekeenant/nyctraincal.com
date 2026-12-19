import { describe, expect, it } from 'vitest';

import { clearMiddle } from './clear-middle';

const phone = { left: 0, top: 0, right: 390, bottom: 776 };
const desktop = { left: 0, top: 0, right: 1280, bottom: 732 };

describe('clearMiddle', () => {
  it('is the middle of the map with no cards', () => {
    expect(clearMiddle(phone, [])).toEqual([195, 388]);
  });

  it('moves above a card along the bottom of a phone', () => {
    const strip = { left: 16, top: 576, right: 374, bottom: 696 };
    expect(clearMiddle(phone, [strip])).toEqual([195, 288]);
  });

  it('sits between an open card on top and a strip at the bottom', () => {
    const card = { left: 16, top: 16, right: 374, bottom: 296 };
    const strip = { left: 16, top: 576, right: 374, bottom: 696 };
    expect(clearMiddle(phone, [card, strip])).toEqual([195, 436]);
  });

  it('keeps the middle when side cards leave it open', () => {
    const card = { left: 16, top: 16, right: 336, bottom: 300 };
    const panel = { left: 924, top: 16, right: 1264, bottom: 500 };
    expect(clearMiddle(desktop, [card, panel])).toEqual([640, 366]);
  });

  it('moves aside from a side card over the middle', () => {
    const area = { left: 0, top: 0, right: 700, bottom: 600 };
    const panel = { left: 340, top: 16, right: 684, bottom: 500 };
    expect(clearMiddle(area, [panel])).toEqual([170, 300]);
  });

  it('ignores hidden cards, which measure zero', () => {
    const hidden = { left: 0, top: 0, right: 0, bottom: 0 };
    expect(clearMiddle(phone, [hidden])).toEqual([195, 388]);
  });

  it('falls back to the middle when cards leave no room', () => {
    const top = { left: 0, top: 0, right: 390, bottom: 400 };
    const bottom = { left: 0, top: 390, right: 390, bottom: 776 };
    expect(clearMiddle(phone, [top, bottom])).toEqual([195, 388]);
  });
});
