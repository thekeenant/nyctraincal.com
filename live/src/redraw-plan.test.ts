import { describe, expect, it } from 'vitest';

import { MARGIN } from './layers';
import { bare, RedrawPlan } from './redraw-plan';
import { View } from './view';

const DT = 1 / 60;
// Frames a redraw takes on a slow machine.
const REDRAW_FRAMES = 12;

const at = (cx: number, scale = 1): View => new View(cx, 0, scale, 1000, 600);
const drawnFor = (v: View): View =>
  new View(v.cx, v.cy, v.scale, v.width * (1 + 2 * MARGIN), v.height * (1 + 2 * MARGIN));

// Moves the view for two seconds, redrawing as the plan says; how many frames
// had part of the screen bare.
function bareFrames(move: (t: number) => View): number {
  const plan = new RedrawPlan();
  let drawn = drawnFor(move(0));
  let next: { view: View; left: number } | null = null;
  let count = 0;
  for (let t = 0; t < 2; t += DT) {
    const view = move(t);
    plan.track(view, DT);
    if (next) {
      if (--next.left <= 0) {
        drawn = next.view;
        next = null;
      }
    } else {
      const to = plan.ahead(view, drawn, true);
      if (to) next = { view: drawnFor(to), left: REDRAW_FRAMES };
    }
    if (bare(view, drawn).length) count++;
  }
  return count;
}

describe('RedrawPlan', () => {
  it('has the map drawn before a drag brings its edge in', () => {
    expect(bareFrames((t) => at(400 * t))).toBe(0);
    expect(bareFrames((t) => at(-400 * t))).toBe(0);
  });

  it('leaves the drawing alone while the view is still', () => {
    const plan = new RedrawPlan();
    for (let i = 0; i < 30; i++) plan.track(at(0), DT);
    expect(plan.ahead(at(0), drawnFor(at(0)), true)).toBeNull();
  });

  it('starts a drawing that still covers the view it starts from', () => {
    const plan = new RedrawPlan();
    let view = at(0);
    // Much faster than any drawing can keep up with.
    for (let i = 0; i < 30; i++) plan.track((view = at(i * 200)), DT);
    const next = plan.ahead(view, drawnFor(at(0)), true);
    expect(next).not.toBeNull();
    if (next) expect(bare(view, drawnFor(next))).toEqual([]);
  });
});

describe('bare', () => {
  it('is the strips a drawing does not reach, never overlapping', () => {
    const drawn = new View(0, 0, 1, 1000, 600);
    expect(bare(at(0), drawn)).toEqual([]);
    expect(bare(at(100), drawn)).toEqual([[900, 0, 100, 600]]);
    expect(bare(at(5000), drawn)).toEqual([[0, 0, 1000, 600]]);
    const area = bare(at(0, 0.5), drawn).reduce((sum, [, , w, h]) => sum + w * h, 0);
    expect(area).toBeCloseTo(1000 * 600 - 500 * 300);
  });
});
