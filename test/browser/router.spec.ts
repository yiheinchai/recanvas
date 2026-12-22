import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('router'));

test('links navigate without loading the page again', async ({ page }) => {
  await page.evaluate(() => { (window as { mark?: number }).mark = 1; });
  await page.getByRole('link', { name: /Shapes/ }).click();
  await expect(page.getByRole('heading', { name: 'Shapes' })).toBeVisible();
  await expect(page).toHaveURL(/#\/albums\/shapes$/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Albums' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Shapes' })).toBeVisible();
  expect(await page.evaluate(() => (window as { mark?: number }).mark)).toBe(1);
});

test('a page loaded on demand', async ({ page }) => {
  await page.getByRole('link', { name: 'About' }).click();
  await expect(page.getByText('This page is loaded on demand.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'About' })).toHaveAttribute('aria-current', 'page');
  await expect.poll(async () => (await page.getByRole('img', { name: 'Hills' }).boundingBox())?.width).toBe(320);
});

test('search keeps its text in the address', async ({ page }) => {
  await page.getByRole('searchbox').fill('dark');
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page).toHaveURL(/q=dark/);
  await page.getByRole('searchbox').fill('zebra');
  await expect(page.getByRole('status')).toHaveText('No album matches “zebra”.');
});

test('a viewer with keys, and image sizes', async ({ page }) => {
  await page.getByRole('link', { name: /Gradients/ }).click();
  await page.getByRole('img', { name: 'Noon' }).click();
  await expect(page.getByRole('dialog', { name: 'Noon' })).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText(/\d+ × \d+/);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Dusk' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a link opens in a new tab with a modifier', async ({ page, context, renderer }) => {
  test.skip(renderer === 'canvas' && context.browser()!.browserType().name() === 'webkit', 'WebKit does not open tabs for clicks made by a page');
  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'About' }).click({ modifiers: ['ControlOrMeta'] });
  const p = await opened;
  await expect(p).toHaveURL(/#\/about$/);
  await expect(page).not.toHaveURL(/about/);
});
