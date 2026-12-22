import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('modals'));

test('a modal traps the focus and gives it back', async ({ page }) => {
  await page.getByRole('button', { name: 'Actions for Budget.xlsx' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const input = page.getByRole('textbox', { name: 'New name' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Budget.xlsx');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await input.fill('Plan.xlsx');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('listitem').first()).toContainText('Plan.xlsx');
  await expect(page.getByText('Renamed.')).toBeVisible();
});

test('Escape and a click outside close it', async ({ page }) => {
  for (const how of ['Escape', 'click']) {
    await page.getByRole('button', { name: 'Actions for Holiday.jpg' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    if (how === 'Escape') await page.keyboard.press('Escape'); else await page.mouse.click(20, 20);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('events bubble through portals along the React tree', async ({ page }) => {
  await page.getByRole('button', { name: 'Actions for Letter.docx' }).click();
  await expect(page.getByTestId('clicks')).toHaveText('1');
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByTestId('clicks')).toHaveText('2');
  await expect(page.getByRole('listitem')).toHaveCount(4);
});

test('a menu sits under its button and closes when pressing elsewhere', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Actions for Holiday.jpg' });
  await button.click();
  const b = (await button.boundingBox())!, m = (await page.getByRole('menu').boundingBox())!;
  expect(Math.abs(m.x + m.width - (b.x + b.width))).toBeLessThan(1.5);
  expect(Math.abs(m.y - (b.y + b.height + 4))).toBeLessThan(1.5);
  await page.mouse.click(30, 700);
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('the dialog element: modal, returns a value, closes on Escape', async ({ page }) => {
  await page.getByRole('button', { name: 'Native dialog' }).click();
  const d = page.getByRole('dialog', { name: 'Empty the bin?' });
  await expect(d).toBeVisible();
  // (what is behind it cannot be clicked)
  await page.mouse.click(60, 130);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await d.getByRole('button', { name: 'Yes' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('The dialog returned “yes”.');
  await page.getByRole('button', { name: 'Native dialog' }).click();
  await page.keyboard.press('Escape');
  await expect(d).toBeHidden();
});

test('a popover closes on a click elsewhere and on Escape', async ({ page }) => {
  const p = page.getByText('A popover closes when you click elsewhere.');
  await page.getByRole('button', { name: 'Native popover' }).click();
  await expect(p).toBeVisible();
  await page.mouse.click(700, 700);
  await expect(p).toBeHidden();
  await page.getByRole('button', { name: 'Native popover' }).click();
  await page.keyboard.press('Escape');
  await expect(p).toBeHidden();
});

test('a toast comes and goes', async ({ page }) => {
  await page.getByRole('button', { name: 'Show a toast' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(page.getByText('Saved.')).toHaveCount(0, { timeout: 6000 });
});
