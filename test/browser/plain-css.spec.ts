import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('plain-css'));

test('buttons change state', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Empty basket' })).toBeDisabled();
  await page.getByRole('button', { name: 'Add to basket' }).click();
  await page.getByRole('button', { name: 'Add to basket' }).click();
  await expect(page.getByRole('button', { name: 'Basket, 2 items' })).toHaveText('Basket 2');
  await page.getByRole('button', { name: 'Empty basket' }).click();
  await expect(page.getByRole('button', { name: 'Basket, 0 items' })).toBeVisible();
});

test('in-page links scroll and set the address', async ({ page }) => {
  await page.getByRole('link', { name: 'Questions' }).click();
  await expect(page).toHaveURL(/#faq$/);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(200);
  await expect(page.getByRole('heading', { name: 'Questions' })).toBeInViewport();
  await page.goBack();
  await expect(page).not.toHaveURL(/#faq$/);
});

test('an accordion opens by mouse and keyboard', async ({ page }) => {
  await expect(page.getByText('Yes, through 70 degrees')).toBeVisible();
  await page.getByRole('button', { name: 'What is in the box?' }).click();
  await expect(page.getByText('The fan, a cable')).toBeVisible();
  await expect(page.getByText('Yes, through 70 degrees')).toBeHidden();
  await page.getByRole('button', { name: 'Can I take it on a plane?' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Yes. The battery')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByText('Yes. The battery')).toBeHidden();
});

test('hover styles apply', async ({ page }) => {
  const b = page.getByRole('button', { name: 'Add to basket' });
  const colour = () => b.evaluate(e => getComputedStyle(e).backgroundColor);
  const before = await colour();
  await b.hover();
  await expect.poll(colour).not.toBe(before);
  await page.mouse.move(5, 700);
  await expect.poll(colour).toBe(before);
});

test('the layout follows the width of the window', async ({ page }) => {
  const wide = await page.getByRole('article').nth(1).boundingBox();
  await page.setViewportSize({ width: 420, height: 800 });
  await expect.poll(async () => (await page.getByRole('article').nth(1).boundingBox())!.x).toBeLessThan(wide!.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
});

test('the wheel scrolls the page', async ({ page }) => {
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
});
