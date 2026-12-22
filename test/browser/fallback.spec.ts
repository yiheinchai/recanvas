// When the canvas cannot be used, the same page renders to the DOM.
import type { Page } from '@playwright/test';
import { test, expect, EXAMPLES, FEATURES } from './fixtures';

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
test('draws in a worker from a file, where the page may not start one from a blob', async ({ browser }) => {
  const page = await browser.newPage();
  await page.route(/device\/(\?.*)?$/, async r => { const a = await r.fetch(); await r.fulfill({ response: a, headers: { ...a.headers(), 'content-security-policy': "worker-src 'self'" } }); });
  await page.route(/^[^?]*\/worker\.js$/, r => r.fulfill({ path: 'dist/worker.js', contentType: 'text/javascript' }));
  await page.route('https://fonts.example/**', r => r.abort());
  for (const [query, inWorker] of [['', false], ['&worker=/worker.js', true]] as const) {
    await page.goto(`${FEATURES}/device/?renderer=canvas${query}`);
    await expect.poll(() => page.evaluate(() => { const c = (window as { __recanvas?: { doc: Document; engine: { comp: { rc: unknown } } } }).__recanvas; return c?.doc.querySelector('main') ? !!c.engine.comp.rc : null; })).toBe(inWorker);
  }
  await page.close();
});
test('canvas is what a page gets when nothing is chosen', async ({ browser }) => {
  const page = await browser.newPage();
  expect(await warnings(page, async () => {}, '')).toEqual([]);
  await expect.poll(() => page.evaluate(() => !!(window as { __recanvas?: unknown }).__recanvas)).toBe(true);
  await page.close();
});
