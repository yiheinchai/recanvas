import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('tailwind'));

test('a hidden checkbox drives a switch through its label', async ({ page }) => {
  await expect(page.getByTestId('Grow')).toContainText('£6/month');
  await page.locator('label').click();
  await expect(page.getByTestId('Grow')).toContainText('£60/year');
  await expect(page.getByRole('checkbox')).toBeChecked();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('Grow')).toContainText('£6/month');
});

test('dark mode by a class on the document', async ({ page }) => {
  const colour = () => page.getByRole('heading', { level: 1 }).evaluate(e => getComputedStyle(e).color);
  const light = await colour();
  await page.getByRole('button', { name: 'Dark' }).click();
  await expect(page.getByRole('button', { name: 'Light' })).toBeVisible();
  expect(await colour()).not.toBe(light);
});

test('choosing a plan updates the page', async ({ page }) => {
  await page.getByRole('button', { name: 'Choose Forest' }).click();
  await expect(page.getByText('You chose Forest.')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Chosen' })).toBeVisible();
});

test('the bar sticks to the top', async ({ page }) => {
  await page.evaluate(() => scrollTo(0, 600));
  await expect.poll(async () => Math.round((await page.getByRole('navigation').boundingBox())!.y)).toBe(0);
  await page.getByRole('button', { name: 'Dark' }).click();
  await expect(page.getByRole('button', { name: 'Light' })).toBeVisible();
});

test('a wide table scrolls sideways in its box on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const box = page.locator('table').locator('..');
  await box.evaluate(e => { e.scrollLeft = 120; });
  expect(await box.evaluate(e => e.scrollLeft)).toBe(120);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
