// What apps and libraries use of react-dom and react-dom/client, in both renderers.
import { test as base, expect, FEATURES } from './fixtures';

const test = base.extend<{ log: () => Promise<string[]> }>({
  log: async ({ page, renderer }, use) => {
    await page.goto(`${FEATURES}/api/?renderer=${renderer}`);
    await expect(page.getByRole('heading', { name: 'First root' })).toBeVisible();
    await use(() => page.evaluate(() => (window as unknown as { log: string[] }).log));
  },
});

test('refs are measured in layout effects', async ({ page, log }) => {
  await log();
  await expect(page.getByTestId('size')).toHaveText('210.5x40');
  await expect(page.getByTestId('version')).toHaveText('same');
});
test('flushSync has rendered when it returns', async ({ page, log }) => {
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  expect(await log()).toEqual(['after flushSync 1', 'document click on button']);
});
test('a portal into the body keeps context and events', async ({ page, log }) => {
  await page.getByRole('button', { name: 'Tip' }).click();
  await expect(page.getByTestId('tip')).toHaveText('Portal in dark');
  await page.getByTestId('tip').click();
  expect(await log()).toContain('tip');
  await page.getByRole('button', { name: 'Tip' }).click();
  await expect(page.getByTestId('tip')).toHaveCount(0);
});
test('transitions and Suspense', async ({ page, log }) => {
  await log();
  await expect(page.getByTestId('later')).toHaveText('loaded');
  await page.getByRole('button', { name: 'Add ten' }).click();
  await expect(page.getByTestId('count')).toHaveText('10');
});
test('form actions, useFormStatus and useActionState', async ({ page, log }) => {
  await log();
  await page.getByLabel('Note').fill('from the form');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Saving' })).toBeVisible();
  await expect(page.getByTestId('saved')).toHaveText('from the form');
  // (React resets the form after its action)
  await expect(page.getByLabel('Note')).toHaveValue('hello');
});
test('several roots render and unmount on their own', async ({ page, log }) => {
  await expect(page.getByRole('heading', { name: 'Second root' })).toBeVisible();
  await page.evaluate(() => (window as unknown as { rerender(): void }).rerender());
  await expect(page.getByRole('heading', { name: 'Rendered again' })).toBeVisible();
  await page.evaluate(() => (window as unknown as { two: { unmount(): void } }).two.unmount());
  await expect(page.getByRole('heading', { name: 'Rendered again' })).toHaveCount(0);
  expect(await log()).toContain('second root unmounted');
  await expect(page.getByRole('heading', { name: 'First root' })).toBeVisible();
});
