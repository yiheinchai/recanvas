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
test('a page in DOM mode is left as the browser made it', async ({ browser }) => {
  for (const url of [`${EXAMPLES}/plain-css/?renderer=dom`, `${FEATURES}/api/?renderer=dom`]) {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as { changed: string[] };
      w.changed = [];
      for (const [name, P, k] of [['EventTarget', EventTarget.prototype, 'addEventListener'], ['Node', Node.prototype, 'contains']] as const) {
        const own = (P as unknown as Record<string, unknown>)[k];
        Object.defineProperty(P, k, { get: () => own, set: () => { w.changed.push(name); }, configurable: true });
      }
      const define = Object.defineProperty;
      Object.defineProperty = ((o: object, k: PropertyKey, d: PropertyDescriptor) => { if (o === Node.prototype || o === EventTarget.prototype) w.changed.push(String(k)); return define(o, k, d); }) as typeof define;
    });
    await page.goto(url);
    await expect(page.locator('h1').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { changed: string[] }).changed)).toEqual([]);
    await page.close();
  }
});
test('react-dom can stay in the app\'s bundle', async ({ browser }) => {
  const page = await browser.newPage();
  const scripts: string[] = [];
  page.on('request', r => { if (r.resourceType() === 'script') scripts.push(new URL(r.url()).pathname.split('/').pop()!); });
  const html = await (await page.goto(`${FEATURES}/api/?renderer=dom`))!.text();
  await expect(page.locator('h1').first()).toBeVisible();
  expect(scripts.filter(s => !html.includes(s))).toEqual([]);
  expect(html.match(/engine\.production[^/]*\.js/g)).toHaveLength(1); // (in the script that preloads it, not as a tag)
  expect(scripts.filter(s => s.startsWith('engine'))).toEqual([]);
  await page.close();
});
