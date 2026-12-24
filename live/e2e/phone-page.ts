// Shared steps for the phone tests: open the map with ?debug, follow
// someone or show a train with a real tap, and the two checks every test
// makes: no card covers the followed person and every button can be tapped.

import { expect, type Page, type TestInfo } from '@playwright/test';

/** What ?debug puts on the window, as far as these tests use it. */
interface DebugWindow {
  liveView: {
    cx: number;
    cy: number;
    scale: number;
    x(wx: number): number;
    y(wy: number): number;
    worldX(sx: number): number;
    worldY(sy: number): number;
  };
  liveCrowd: {
    positions: { id: number; x: number; y: number }[];
    where(
      id: number,
    ):
      | { kind: 'walking'; x: number; y: number }
      | { kind: 'riding'; tripId: string; car: number; seat: number }
      | null;
    nearest(x: number, y: number, reach: number): number | null;
    ridersOf(tripId: string): readonly unknown[];
  };
  liveFleet: {
    hits: { x: number; y: number; r: number; train: { tripId: string } }[];
    seatAt(tripId: string, car: number, seat: number): [number, number] | null;
  };
}

/** Where the folder of screenshots is, kept out of git. */
const SHOTS = 'e2e/screenshots';

/**
 * Opens the map with the Live trains card's saved choice, if any, past the
 * first-visit video unless `intro` asks for it.
 */
export async function openMap(
  page: Page,
  card: 'open' | 'closed' | null,
  hash = '',
  intro = false,
): Promise<void> {
  await page.addInitScript(
    ([saved, firstVisit]) => {
      if (sessionStorage.getItem('seeded')) return;
      if (saved) localStorage.setItem('live-card', saved);
      if (!firstVisit) localStorage.setItem('live-intro-seen', '1');
      sessionStorage.setItem('seeded', '1');
    },
    [card, intro] as const,
  );
  await page.goto(`/live?debug${hash}`);
  await expect(page.locator('#status')).toContainText('running', { timeout: 30_000 });
  await page.waitForFunction(() => {
    const w = window as unknown as Partial<DebugWindow>;
    return (w.liveCrowd?.positions.length ?? 0) > 0;
  });
}

/** Saves a screenshot named for the state and the theme. */
export async function shoot(page: Page, info: TestInfo, state: string): Promise<void> {
  await page.screenshot({ path: `${SHOTS}/${state}-${info.project.name}.png` });
}

/**
 * Brings someone walking to the middle of the map and taps them, as a
 * person would; returns who the map picked for that tap.
 */
export async function followSomeone(page: Page): Promise<number> {
  const box = await page.locator('#map').boundingBox();
  if (!box) throw new Error('no map');
  const target = await page.evaluate(() => {
    const { liveView: view, liveCrowd: crowd } = window as unknown as DebugWindow;
    const first = crowd.positions[0];
    if (!first) throw new Error('nobody walking');
    // In the middle of the map, or of what an open card leaves of it.
    const map = document.getElementById('map')?.getBoundingClientRect();
    const card = document.querySelector('.live-card')?.getBoundingClientRect();
    const below = map && card ? (card.bottom - map.top + map.height) / 2 : 0;
    const down = Math.max(0, below - (map?.height ?? 0) / 2);
    view.cx = first.x;
    view.cy = first.y - down / view.scale;
    // The same reach the map uses for a tap on a walker.
    const reach = Math.max(10, view.scale * 6) / view.scale;
    const sx = view.x(first.x);
    const sy = view.y(first.y);
    return { sx, sy, id: crowd.nearest(first.x, first.y, reach) };
  });
  if (target.id === null) throw new Error('nobody near the tap');
  await page.touchscreen.tap(box.x + target.sx, box.y + target.sy);
  await expect(page.locator('#detail-panel')).toBeVisible();
  return target.id;
}

/** Zooms out past the walkers, then taps a train on open map. */
export async function showATrain(page: Page): Promise<void> {
  const box = await page.locator('#map').boundingBox();
  if (!box) throw new Error('no map');
  await page.evaluate(() => {
    (window as unknown as DebugWindow).liveView.scale = 0.8;
  });
  const at = await page.waitForFunction(() => {
    const { liveFleet: fleet } = window as unknown as DebugWindow;
    const covered = (x: number, y: number): boolean =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '.live-card, .live-stop, .live-zoom, .live-status',
        ),
      ]
        .filter((el) => !el.hidden)
        .some((el) => {
          const r = el.getBoundingClientRect();
          return x > r.left - 20 && x < r.right + 20 && y > r.top - 20 && y < r.bottom + 20;
        });
    const map = document.getElementById('map')?.getBoundingClientRect();
    if (!map) return null;
    const hit = fleet.hits.find(
      (h) =>
        h.y > 60 && h.y < map.height - 60 && h.x > 30 && !covered(map.left + h.x, map.top + h.y),
    );
    return hit ? { x: hit.x, y: hit.y } : null;
  });
  const point = (await at.jsonValue()) as { x: number; y: number };
  await page.touchscreen.tap(box.x + point.x, box.y + point.y);
  await expect(page.locator('#detail-panel')).toBeVisible();
}

/** Where someone is on screen, in page pixels; null once they have left. */
async function personOnScreen(page: Page, id: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate((who) => {
    const { liveView: view, liveCrowd: crowd, liveFleet: fleet } = window as unknown as DebugWindow;
    const where = crowd.where(who);
    let at: [number, number] | null = null;
    if (where?.kind === 'walking') at = [where.x, where.y];
    else if (where?.kind === 'riding') at = fleet.seatAt(where.tripId, where.car, where.seat);
    const map = document.getElementById('map')?.getBoundingClientRect();
    if (!at || !map) return null;
    return { x: map.left + view.x(at[0]), y: map.top + view.y(at[1]) };
  }, id);
}

/**
 * Waits for the camera to settle on the person, then fails if they are off
 * the map or a card covers their dot.
 */
export async function expectPersonClear(page: Page, id: number): Promise<void> {
  // The camera eases in; settled is when the dot holds still on screen.
  await expect
    .poll(
      async () => {
        const a = await personOnScreen(page, id);
        await page.waitForTimeout(300);
        const b = await personOnScreen(page, id);
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
      },
      { timeout: 10_000 },
    )
    .toBeLessThan(3);
  const dot = await personOnScreen(page, id);
  if (!dot) return; // they arrived and left the map; nothing to cover
  const covers = await page.evaluate((p) => {
    const map = document.getElementById('map')?.getBoundingClientRect();
    if (!map || p.x < map.left || p.x > map.right || p.y < map.top || p.y > map.bottom) {
      return ['off the map'];
    }
    // The dot and its ring are about 8 px across at this zoom.
    const pad = 8;
    return [...document.querySelectorAll<HTMLElement>('.live-card, .live-stop')]
      .filter((el) => !el.hidden)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          p.x > r.left - pad && p.x < r.right + pad && p.y > r.top - pad && p.y < r.bottom + pad
        );
      })
      .map((el) => el.id || el.className);
  }, dot);
  expect(covers, `the followed person at ${dot.x}, ${dot.y} is covered`).toEqual([]);
}

/** Fails if any button on screen is not the top thing at its center. */
export async function expectButtonsTappable(page: Page): Promise<void> {
  const blocked = await page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter((b) => b.getClientRects().length > 0)
      .filter((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !b.contains(hit);
      })
      .map((b) => b.id || (b.getAttribute('aria-label') ?? b.textContent.trim())),
  );
  expect(blocked, 'buttons covered by something else').toEqual([]);
}
