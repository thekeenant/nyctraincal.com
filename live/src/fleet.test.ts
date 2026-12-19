import { describe, expect, it } from 'vitest';

import { buildMap } from './geometry';
import { Fleet } from './trains';
import type { LiveTrain } from './trains-api';

// One straight line north with three stations 5 km apart.
const map = buildMap({
  stations: [
    ['A', 'A', 0, 0],
    ['B', 'B', 0, -5000],
    ['C', 'C', 0, -10000],
  ],
  shapes: {
    'A..N01R': {
      route: 'A',
      direction: 'N',
      trips: 1,
      points: [0, 0, 0, -10000],
      stops: [
        ['A', 0],
        ['B', 5000],
        ['C', 10000],
      ],
    },
  },
});

function dueAtB(start: number): LiveTrain {
  return {
    tripId: 'far',
    route: 'A',
    direction: 'N',
    shape: 'A..N01R',
    nextStop: 'B',
    arrival: start + 300,
    motion: 'moving',
    upcoming: [['B', start + 300]],
  };
}

// Runs one train due at B in five minutes for a minute and a half, with
// the view somewhere else or on it; where its front was each frame.
function run(watched: boolean): number[] {
  const fleet = new Fleet();
  fleet.watched = () => watched;
  const start = 1_000_000;
  const train: LiveTrain = {
    tripId: 'far',
    route: 'A',
    direction: 'N',
    shape: 'A..N01R',
    nextStop: 'B',
    arrival: start + 300,
    motion: 'moving',
    upcoming: [['B', start + 300]],
  };
  const fronts: number[] = [];
  const dt = 1 / 60;
  for (let t = 0; t < 90; t += dt) {
    fleet.update(map, [train], start + t, dt, 6);
    fronts.push(fleet.placed[0]?.d ?? NaN);
  }
  return fronts;
}

describe('Fleet far from the view', () => {
  it('moves a train out of sight less often, to where it would have been', () => {
    const seen = run(true);
    const far = run(false);
    // Held still some frames...
    const still = far.filter((d, i) => i > 0 && d === far[i - 1]).length;
    expect(still).toBeGreaterThan(far.length / 2);
    // ...never backward, and always within a few meters of the train moved
    // every frame: no more than the few frames it waits.
    for (let i = 1; i < far.length; i++) {
      expect(far[i]).toBeGreaterThanOrEqual(far[i - 1] ?? 0);
      expect(Math.abs((far[i] ?? 0) - (seen[i] ?? 0))).toBeLessThan(3);
    }
    expect(far.at(-1) ?? 0).toBeGreaterThan(100);
  });

  it('fades a train out where it stands once the MTA stops listing it', () => {
    const fleet = new Fleet();
    const start = 1_000_000;
    const train = dueAtB(start);
    const dt = 1 / 60;
    let t = 0;
    for (; t < 20; t += dt) fleet.update(map, [train], start + t, dt, 6);
    const at = fleet.placed[0]?.d ?? NaN;
    // Gone from the feed: it stays, fading, and never moves or blinks out.
    let last = 1;
    let frames = 0;
    for (; fleet.placed.length && frames < 600; frames++, t += dt) {
      fleet.update(map, [], start + t, dt, 6);
      const p = fleet.placed[0];
      if (!p) break;
      expect(p.d).toBe(at);
      expect(p.appear).toBeLessThan(last);
      last = p.appear;
    }
    expect(fleet.placed).toHaveLength(0);
    // Over most of a second, not in one frame.
    expect(frames).toBeGreaterThan(20);
  });
});
