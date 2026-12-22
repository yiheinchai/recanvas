// When the canvas cannot be used, the same page renders to the DOM.
import type { Page } from '@playwright/test';
import { test, expect, EXAMPLES } from './fixtures';

const inDom = (page: Page) => page.evaluate(() => !(window as { __recanvas?: unknown }).__recanvas && !!document.querySelector('#root h1'));
async function warnings(page: Page, prepare: (p: Page) => Promise<unknown>, query = '?renderer=canvas') {
  const said: string[] = [];
  page.on('console', m => { if (m.type() === 'warning' && m.text().includes('recanvas')) said.push(m.text()); });
  await prepare(page);
  await page.goto(`${EXAMPLES}/plain-css/${query}`);
  return said;
}

for (const [what, code] of Object.entries({
  'no OffscreenCanvas': () => { delete (window as unknown as Record<string, unknown>).OffscreenCanvas; },
  'no letter spacing in canvas': () => { delete (OffscreenCanvasRenderingContext2D.prototype as unknown as Record<string, unknown>).letterSpacing; },
  'a right-to-left page': () => { new MutationObserver(() => { if (document.documentElement) document.documentElement.dir = 'rtl'; }).observe(document, { childList: true }); },
})) test(`falls back to the DOM: ${what}`, async ({ browser }) => {
  const page = await browser.newPage();
  const said = await warnings(page, p => p.addInitScript(code));
  await expect.poll(() => inDom(page)).toBe(true);
  expect(said).toHaveLength(1);
  await page.close();
});
test('falls back to the DOM when the engine cannot be loaded', async ({ browser }) => {
  const page = await browser.newPage();
  const said = await warnings(page, p => p.route(/engine\.production[^/]*\.js/, r => r.abort()));
  await expect.poll(() => inDom(page)).toBe(true);
  expect(said).toHaveLength(1);
  await page.close();
});
test('draws without a worker', async ({ browser }) => {
  const page = await browser.newPage();
  await warnings(page, p => p.addInitScript(() => { delete (window as unknown as Record<string, unknown>).Worker; }));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __recanvas?: { doc: Document } }).__recanvas?.doc.querySelector('h1')?.textContent)).toBeTruthy();
  await expect.poll(async () => (await page.screenshot()).byteLength).toBeGreaterThan(20_000);
  await page.close();
});
test('canvas is what a page gets when nothing is chosen', async ({ browser }) => {
  const page = await browser.newPage();
  expect(await warnings(page, async () => {}, '')).toEqual([]);
  await expect.poll(() => page.evaluate(() => !!(window as { __recanvas?: unknown }).__recanvas)).toBe(true);
  await page.close();
});
