// The live map on a phone (390 by 844, light and dark): the cards fold out
// of the way, a followed person is never under a card, and every button
// can be tapped. Screenshots of each state go to e2e/screenshots/.

import { expect, test } from '@playwright/test';

import {
  expectButtonsTappable,
  expectPersonClear,
  followSomeone,
  openMap,
  shoot,
  showATrain,
} from './phone-page';

test('the TikTok video shows on a first visit only', async ({ page }, info) => {
  await openMap(page, null, '', true);
  const intro = page.locator('#live-intro');
  await expect(intro).toBeVisible();
  await expect(page.locator('#live-intro-frame')).toHaveAttribute('src', /tiktok\.com\/player/);
  const close = page.locator('#live-intro-close');
  const box = await close.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(48);
  // The close button is on screen, not below the fold.
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);
  await shoot(page, info, 'intro');
  await close.tap();
  await expect(intro).toBeHidden();
  await page.reload();
  await expect(page.locator('#status')).toContainText('running', { timeout: 30_000 });
  await expect(intro).toBeHidden();
});

test('the Live trains card starts folded and opens', async ({ page }, info) => {
  await openMap(page, null);
  const toggle = page.locator('#card-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#stop-search')).toBeHidden();
  expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await expectButtonsTappable(page);
  await shoot(page, info, 'card-folded');

  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#stop-search')).toBeVisible();
  await expectButtonsTappable(page);
  await shoot(page, info, 'card-open');

  // The choice is kept between visits.
  await page.reload();
  await expect(page.locator('#card-toggle')).toHaveAttribute('aria-expanded', 'true');
});

test('a followed person stays clear of the cards', async ({ page }, info) => {
  await openMap(page, 'closed');
  const id = await followSomeone(page);
  await expectPersonClear(page, id);
  await expectButtonsTappable(page);
  await shoot(page, info, 'follow');
});

test('a followed person stays clear with the Live trains card open', async ({ page }, info) => {
  await openMap(page, 'open');
  const id = await followSomeone(page);
  await expectPersonClear(page, id);
  await expectButtonsTappable(page);
  await shoot(page, info, 'follow-card-open');
});

test('the person card is a strip that opens to the whole trip', async ({ page }, info) => {
  await openMap(page, 'closed');
  const id = await followSomeone(page);
  const more = page.locator('#detail-more');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveAttribute('aria-label', 'Show trip');
  await expect(page.locator('.live-detail-status')).toBeVisible();
  await expect(page.locator('.live-detail-legs')).toBeHidden();
  await expectPersonClear(page, id);
  await expectButtonsTappable(page);
  await shoot(page, info, 'person-folded');

  await more.tap();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.live-detail-legs')).toBeVisible();
  await expectPersonClear(page, id);
  await expectButtonsTappable(page);
  await shoot(page, info, 'person-open');

  await more.tap();
  await expect(page.locator('.live-detail-legs')).toBeHidden();
});

test('the train card folds its next stops', async ({ page }, info) => {
  await openMap(page, 'closed');
  await showATrain(page);
  const more = page.locator('#detail-more');
  await expect(more).toHaveAttribute('aria-label', 'Show next stops');
  // Folded, the follow and add-line buttons both wait behind the chevron.
  for (const action of await page.locator('.live-detail-action').all()) {
    await expect(action).toBeHidden();
  }
  await expectButtonsTappable(page);
  await shoot(page, info, 'train-folded');

  await more.tap();
  await expect(page.getByRole('button', { name: /^Follow|^Following/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /your lines$/ })).toBeVisible();
  await expectButtonsTappable(page);
  await shoot(page, info, 'train-open');
});

test('a stop under the open card can still be closed', async ({ page }, info) => {
  // About 500 px wide and short, the open card used to cover the close button.
  await page.setViewportSize({ width: 500, height: 600 });
  await openMap(page, 'open', '#stop=127');
  await expect(page.locator('#stop-panel')).toBeVisible();
  await expectButtonsTappable(page);
  await shoot(page, info, 'stop-500');
  await page.locator('#stop-close').tap();
  await expect(page.locator('#stop-panel')).toBeHidden();
});
