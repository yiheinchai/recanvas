import { test as base, expect } from '@playwright/test';
import { canvasPage } from 'recanvas/playwright';

export type Renderer = 'dom' | 'canvas';
export interface Fixtures {
  renderer: Renderer;
  /** Open an example (or another page) with the project's renderer. */
  open: (name: string, query?: string) => Promise<void>;
  /** Fails the test when the page logs an error. */
  quiet: void;
}
export const EXAMPLES = 'http://localhost:4180', FEATURES = process.env.RECANVAS_FEATURES_URL ?? 'http://localhost:4181';

export const test = base.extend<Fixtures>({
  renderer: ['dom', { option: true }],
  page: async ({ page, renderer, browserName }, use) => { await use(renderer === 'canvas' ? await canvasPage(page, browserName) : page); },
  open: async ({ page, renderer }, use) => {
    await use(async (name, query = '') => {
      const [path, hash = ''] = name.split('#');
      await page.goto(`${EXAMPLES}/${path}/?renderer=${renderer}${query}${hash && `#${hash}`}`);
      await expect(page.locator('h1').first()).toBeVisible();
      if (renderer === 'canvas') expect(await page.evaluate(() => !!(window as { __recanvas?: unknown }).__recanvas)).toBe(true);
    });
  },
  quiet: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e.stack ?? e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await use();
    expect(errors).toEqual([]);
  }, { auto: true }],
});
export { expect };
