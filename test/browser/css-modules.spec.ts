import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('css-modules'));

test('a segmented control slides and the chart follows', async ({ page }) => {
  const circle = page.getByTestId('point-0').locator('circle');
  const y = await circle.getAttribute('cy');
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByRole('button', { name: 'Previous' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => circle.getAttribute('cy')).not.toBe(y);
});

test('SVG shapes get mouse events', async ({ page }) => {
  await page.getByTestId('point-3').locator('rect').hover();
  await expect(page.getByTestId('point-3').locator('circle')).toHaveAttribute('r', '6');
  await expect(page.locator('svg').getByText('240')).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(page.getByTestId('point-3').locator('circle')).toHaveAttribute('r', '3.5');
});

test('custom properties switch to a dark theme', async ({ page }) => {
  const bg = () => page.locator('body').evaluate(e => getComputedStyle(e).backgroundColor);
  const light = await bg();
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect.poll(bg).not.toBe(light);
});

test('a height transition runs to its end', async ({ page }) => {
  const notes = page.getByTestId('notes'), h = async () => (await notes.boundingBox())?.height ?? 0;
  expect(await h()).toBeLessThan(2);
  await page.getByRole('button', { name: /Notes/ }).click();
  await expect.poll(h).toBeGreaterThan(20);
});

test('a button that is busy comes back', async ({ page }) => {
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Refreshing' })).toBeDisabled();
  await expect(page.getByRole('status', { name: 'Loading' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled({ timeout: 4000 });
});
