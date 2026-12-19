// The live map behind the top of the calendar page: it fades in once the
// trains are drawn, never covers the line picker or any other control,
// draws only while on screen, and holds still for reduced motion.
// Screenshots go to e2e/screenshots/, at the phone size and a desktop size.

import { expect, test, type Page, type TestInfo } from '@playwright/test';

import { shoot } from './phone-page';

/** Waits for the backdrop's first frame with trains in it. */
async function openHome(page: Page, path = '/'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('#live-backdrop')).toHaveClass(/is-shown/, { timeout: 30_000 });
}

/** A checksum of the backdrop's pixels, to tell whether it drew between two looks. */
async function picture(page: Page): Promise<number> {
  return page.locator('#live-backdrop canvas').evaluate((c) => {
    const canvas = c as HTMLCanvasElement;
    const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (const [i, v] of (pixels ?? []).entries()) sum = (sum + v * (i % 9973)) % 2147483647;
    return sum;
  });
}

/** Every link and button on screen is the thing a tap at its middle reaches. */
async function expectControlsOnTop(page: Page): Promise<void> {
  const covered = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main a, main button, header a, header button')]
      .filter((el) => el.getClientRects().length > 0)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
        if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return false;
        const hit = document.elementFromPoint(x, y);
        return !hit || !el.contains(hit);
      })
      .map((el) => el.getAttribute('aria-label') ?? el.textContent.trim()),
  );
  expect(covered, 'controls covered by something else').toEqual([]);
}

async function checkHome(page: Page, info: TestInfo, size: string): Promise<void> {
  await openHome(page);
  const band = await page.locator('#live-backdrop').boundingBox();
  const viewport = page.viewportSize();
  // About the top half of the screen, the full width.
  expect(band?.width).toBe(viewport?.width);
  expect(band?.height ?? 0).toBeGreaterThanOrEqual((viewport?.height ?? 0) * 0.4);
  // The picker is still on the first screen, in front of the band.
  const first = page.locator('.lines .bullet').first();
  await expect(first).toBeInViewport();
  expect((await first.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await expectControlsOnTop(page);
  // The map is on, not a still: the trains move.
  // A moment with every train in view at a platform draws the same, so
  // this waits for a change rather than one fixed moment.
  const before = await picture(page);
  await expect.poll(() => picture(page), { timeout: 15_000 }).not.toBe(before);
  await shoot(page, info, `home-${size}`);
}

test('the backdrop shows live trains behind the picker on a phone', async ({ page }, info) => {
  await checkHome(page, info, 'phone');
  // Picking a line works as before, with the band behind it.
  await page.locator('.lines .bullet[data-line="7"]').tap();
  await expect(page).toHaveURL(/\/trains\/7$/);
  await expect(page.locator('#line-view')).toBeVisible();
  // Picking scrolls the line into view; check once it has stopped.
  await page.waitForTimeout(1000);
  await expectControlsOnTop(page);
  await shoot(page, info, 'home-line-phone');
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  test('the backdrop shows live trains behind the title', async ({ page }, info) => {
    await checkHome(page, info, 'desktop');
    // The other theme redraws the map in its colors.
    await page.locator('#theme-toggle').click();
    await page.waitForTimeout(1000);
    await shoot(page, info, 'home-desktop-toggled');
  });
});

test('the backdrop stops drawing once scrolled away', async ({ page }) => {
  // A short screen, so the page scrolls far enough to leave the band.
  await page.setViewportSize({ width: 390, height: 600 });
  await openHome(page);
  await page.locator('footer').scrollIntoViewIfNeeded();
  await expect(page.locator('#live-backdrop')).not.toBeInViewport();
  await page.waitForTimeout(500);
  const away = await picture(page);
  await page.waitForTimeout(1500);
  expect(await picture(page)).toBe(away);
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await expect.poll(() => picture(page), { timeout: 15_000 }).not.toBe(away);
});

test('the backdrop holds still for reduced motion', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openHome(page);
  await page.waitForTimeout(1000);
  const still = await picture(page);
  await page.waitForTimeout(1500);
  expect(await picture(page)).toBe(still);
  await shoot(page, info, 'home-still-phone');
});
