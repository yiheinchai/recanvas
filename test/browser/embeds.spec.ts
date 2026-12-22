// Frames and films are real elements, placed where the drawn page leaves room for them.
import type { Browser, Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, FEATURES } from './fixtures';

type Hooks = { __recanvas?: { flush(): void; doc: Document } };
const text = (p: Page, sel: string) => p.evaluate(s => ((window as Hooks).__recanvas?.doc ?? document).querySelector(s)?.textContent ?? null, sel);
async function open(browser: Browser, renderer: string) {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  await page.goto(`${FEATURES}/embeds/?renderer=${renderer}`);
  await expect.poll(() => text(page, '#said')).toBe('loaded function');
  await expect.poll(() => text(page, '#failed')).toBe('failed, paused true, muted true');
  await page.waitForTimeout(300);
  return page;
}
async function same(a: Page, b: Page, most = 0.05) {
  const [x, y] = await Promise.all([a, b].map(async p => { await p.evaluate(() => (window as Hooks).__recanvas?.flush()); await p.waitForTimeout(250); return PNG.sync.read(await p.screenshot()); }));
  expect(pixelmatch(x.data, y.data, undefined, x.width, x.height, { threshold: 0.1 }) / (x.width * x.height) * 100).toBeLessThan(most);
}

test('frames and films look as in the DOM, scrolled, in scrollers and under dialogs', async ({ browser }) => {
  const [dom, canvas] = [await open(browser, 'dom'), await open(browser, 'canvas')];
  const both = (f: (p: Page) => Promise<unknown>) => Promise.all([dom, canvas].map(f));
  await same(dom, canvas);
  await both(p => p.evaluate(() => window.scrollTo(0, 130)));
  await same(dom, canvas);
  await both(p => p.evaluate(() => window.scrollTo(0, 500)));
  await same(dom, canvas);
  await both(p => p.evaluate(() => { ((window as Hooks).__recanvas?.doc ?? document).querySelector('.scroller')!.scrollTop = 90; }));
  await same(dom, canvas);
  await both(p => p.evaluate(() => window.scrollTo(0, 0)));
  await both(p => p.mouse.click(190, 30)); // Film
  await same(dom, canvas);
  await both(p => p.close());
});
test('a frame takes the pointer where it shows, and what is above it does elsewhere', async ({ browser }) => {
  const page = await open(browser, 'canvas');
  const heard = page.evaluate(() => new Promise(r => { window.addEventListener('message', e => r(e.data)); }));
  await page.mouse.click(90, 170);
  expect(await heard).toBe('pressed');
  // (the button in the frame, under the header)
  await page.evaluate(() => window.scrollTo(0, 130));
  await page.waitForTimeout(200);
  await page.mouse.click(130, 30);
  await expect.poll(() => text(page, '.dialog p')).toBe('Above the frame');
  await page.waitForTimeout(200);
  const b = await page.evaluate(() => { const r = (window as Hooks).__recanvas!.doc.querySelector('.dialog button')!.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.mouse.click(b[0], b[1]);
  await expect.poll(() => text(page, '#said')).toBe('closed');
  await page.close();
});
