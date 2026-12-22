import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('headless'));

test('Radix dialog', async ({ page }) => {
  await page.getByRole('button', { name: 'Dialog' }).click();
  const d = page.getByRole('dialog', { name: 'Edit profile' });
  await expect(d).toBeVisible();
  await expect(d.getByRole('textbox')).toBeFocused();
  await d.getByRole('textbox').fill('Alex');
  await page.keyboard.press('Tab');
  await expect(d.getByRole('button', { name: 'Save' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(d.getByRole('textbox')).toBeFocused();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toHaveCount(0);
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: dialog saved');
  await expect(page.getByRole('button', { name: 'Dialog' })).toBeFocused();
});

test('Radix menu by mouse and keyboard', async ({ page }) => {
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('menuitem', { name: /New window/ }).click();
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: new window');
  await page.mouse.move(5, 780, { steps: 3 });
  await page.getByRole('button', { name: 'Menu' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: /New tab/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: /New window/ })).toBeFocused(); // (the menu moves the focus a moment after the key)
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: closed');
});

test('Radix popover and tooltip are placed next to their button', async ({ page }) => {
  const b = page.getByRole('button', { name: 'Popover' });
  await b.click();
  const p = page.getByRole('dialog');
  await expect(p).toBeVisible();
  const bb = (await b.boundingBox())!;
  await expect.poll(async () => Math.abs((await p.boundingBox())!.y - (bb.y + bb.height + 6))).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(p).toHaveCount(0);
  await page.getByRole('button', { name: 'Tooltip' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText(/A short hint/);
  await page.mouse.move(5, 780, { steps: 5 });
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('Radix select', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Size' }).click();
  await page.getByRole('option', { name: 'large' }).click();
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: size large');
  await expect(page.getByRole('combobox', { name: 'Size' })).toContainText('large');
});

test('Radix switch, checkbox, slider, tabs and accordion', async ({ page }) => {
  await page.getByRole('switch').click();
  await expect(page.getByRole('switch')).toHaveAttribute('data-state', 'checked');
  await page.getByRole('checkbox', { name: 'Accept' }).click();
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: accept true');
  const s = page.getByRole('slider', { name: 'Volume' });
  await s.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('volume')).toHaveText('41');
  const h = (await s.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 40, h.y + h.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(Number(await page.getByTestId('volume').textContent())).toBeGreaterThan(50);
  await page.getByRole('tab', { name: 'Tab two' }).click();
  await expect(page.getByRole('tabpanel')).toHaveText('Contents of tab two.');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tabpanel')).toHaveText('Contents of tab three.');
  await page.getByRole('button', { name: 'Returns' }).click();
  await expect(page.getByText('Returns are free this month.')).toBeVisible();
  await page.getByRole('button', { name: 'Returns' }).click();
  await expect(page.getByText('Returns are free this month.')).toHaveCount(0);
});

test('Headless UI combobox and listbox', async ({ page }) => {
  const fruit = page.getByRole('combobox', { name: 'Fruit' });
  await expect(fruit).toHaveValue('Cherry');
  await fruit.click();
  await fruit.fill('ap');
  await expect(page.getByRole('option')).toHaveCount(2);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Last action/)).toHaveText(/Last action: fruit A/);
  await page.getByRole('button', { name: 'Calm' }).click();
  await page.getByRole('option', { name: 'Sleepy' }).click();
  await expect(page.getByText(/^Last action/)).toHaveText('Last action: mood Sleepy');
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByText('There is nothing more.')).toBeVisible();
});
