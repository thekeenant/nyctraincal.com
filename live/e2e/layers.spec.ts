// The map layer chooser on a phone: the paper loads no map library, Streets
// brings in MapLibre and its credit, and the choice is kept between visits.

import { expect, test } from '@playwright/test';

import { expectButtonsTappable, openMap, shoot } from './phone-page';

test('the layer chooser switches to streets and back', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await openMap(page, 'closed');
  const maplibre = (): string[] => requests.filter((url) => /maplibre|openfreemap/.test(url));
  expect(maplibre(), 'the paper loads no map library or tiles').toEqual([]);

  const open = page.locator('#layers-open');
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  await open.tap();
  const menu = page.locator('#layers-menu');
  await expect(menu).toBeVisible();
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  const options = menu.locator('[data-layer]');
  await expect(options).toHaveCount(3);
  for (const option of await options.all()) {
    const box = await option.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(48);
    expect(box?.width).toBeGreaterThanOrEqual(48);
    // On screen, not cut off at the edge.
    expect(box?.x).toBeGreaterThanOrEqual(0);
  }
  await expect(menu.locator('[data-layer="paper"]')).toHaveAttribute('aria-pressed', 'true');
  await expectButtonsTappable(page);
  await shoot(page, info, 'layers-open');

  await menu.locator('[data-layer="streets"]').tap();
  await expect(menu).toBeHidden();
  const credit = page.locator('#map-credit');
  await expect(credit).toContainText('OpenStreetMap');
  await expect(page.locator('#base-map canvas')).toBeVisible({ timeout: 30_000 });
  expect(maplibre().length).toBeGreaterThan(0);
  // The map shows; the tiles have a few seconds to come in.
  await page.waitForTimeout(3000);
  await expectButtonsTappable(page);
  await shoot(page, info, 'streets');

  // Kept between visits.
  await page.reload();
  await expect(page.locator('#status')).toContainText('running', { timeout: 30_000 });
  await expect(credit).toBeVisible();
  await open.tap();
  await expect(menu.locator('[data-layer="streets"]')).toHaveAttribute('aria-pressed', 'true');
  await menu.locator('[data-layer="paper"]').tap();
  await expect(credit).toBeHidden();
  await expect(page.locator('#base-map')).toBeHidden();
});
