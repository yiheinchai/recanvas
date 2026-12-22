import { test, expect } from './fixtures';

test('filtering 2,000 rows', async ({ page, open }) => {
  await open('long-list');
  await expect(page.getByTestId('count')).toHaveText('2000');
  await page.getByRole('textbox', { name: 'Filter' }).fill('lantern');
  await expect(page.getByTestId('count')).not.toHaveText('2000');
  const n = Number(await page.getByTestId('count').textContent());
  await expect(page.locator('article')).toHaveCount(n);
});

test('a row far down can be scrolled to and clicked', async ({ page, open }) => {
  await open('long-list');
  const row = page.getByTestId('row-1500');
  await row.click();
  await expect(row).toHaveClass(/read/);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(20_000);
  await page.getByRole('button', { name: 'Mark unread' }).click();
  await expect(row).not.toHaveClass(/read/);
});

test('a windowed list renders what its box shows', async ({ page, open }) => {
  await open('long-list', '&view=log');
  await expect(page.getByText('Line 0', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Go to 50,000' }).click();
  await expect(page.getByText('Line 50,000')).toBeVisible();
  await page.getByTestId('box').hover();
  await page.mouse.wheel(0, 340);
  await expect.poll(() => page.getByTestId('box').evaluate(e => e.scrollTop)).toBe(50_000 * 34 + 340);
  await expect(page.getByText('Line 50,012')).toBeVisible();
  expect(await page.locator('.line').count()).toBeLessThan(80);
});
