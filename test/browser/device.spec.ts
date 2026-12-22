// What an app added to a tablet's home screen meets: the page is shorter than the screen, bars keep clear of the status
// bar and the home indicator, and fonts may only be had through the page. (Headless browsers have none of these, so the
// tests bring them about; they do not replace a try on a device.)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Browser, Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, FEATURES } from './fixtures';

const font = readFileSync(createRequire(import.meta.url).resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'));
const css = `@font-face { font-family: Sample; font-weight: 100 900; font-display: block; src: url(https://fonts.example/sample.woff2) format('woff2'); unicode-range: U+0000-00FF, U+2000-206F; }`;
const size = { width: 744, height: 1133 };

interface Hooks { __recanvas?: { flush(): void; engine: { comp: { rc: unknown } } } }
async function open(browser: Browser, renderer: string, prepare?: (p: Page) => Promise<unknown>, query = '') {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2 });
  await page.context().route('https://fonts.example/**', r => (r.request().url().endsWith('.woff2')
    ? r.fulfill({ body: font, contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' } })
    // (a service worker's cache may only have the answer the <link> got, which scripts cannot read)
    : r.fulfill({ body: css, contentType: 'text/css', headers: r.request().url().includes('cors') ? { 'access-control-allow-origin': '*' } : {} })));
  await prepare?.(page);
  await page.goto(`${FEATURES}/device/?renderer=${renderer}${query}`);
  await expect.poll(() => page.evaluate(() => !!document.querySelector('nav'))).toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => 0));
  await page.waitForTimeout(600);
  return page;
}
async function shot(page: Page) {
  await page.evaluate(() => (window as Hooks).__recanvas?.flush());
  await page.waitForTimeout(200);
  return PNG.sync.read(await page.screenshot());
}
/** (Digits of one width can have shapes of their own, which canvas cannot ask for: that leaves a few pixels.) */
async function expectSame(dom: Page, canvas: Page, limit = 0.1) {
  const a = await shot(dom), b = await shot(canvas);
  const share = 100 * pixelmatch(a.data, b.data, undefined as never, a.width, a.height, { threshold: 0.1 }) / (a.width * a.height);
  if (process.env.RECANVAS_PIXELS) console.log(`PIXELS\t${test.info().project.name}\t${test.info().title}\t${share.toFixed(3)}%`);
  expect(share).toBeLessThan(limit * (Number(process.env.RECANVAS_PIXEL_SLACK) || 1));
}
const inWorker = (page: Page) => page.evaluate(() => !!(window as Hooks).__recanvas!.engine.comp.rc);
const box = (page: Page, sel: string) => page.evaluate(s => { const r = document.querySelector(s)!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }, sel);

test('a font service: the page hands the fonts to the worker', async ({ browser }) => {
  const dom = await open(browser, 'dom'), canvas = await open(browser, 'canvas');
  expect(await inWorker(canvas)).toBe(true);
  await expectSame(dom, canvas);
  for (const p of [dom, canvas]) await p.evaluate(() => scrollTo(0, 700));
  await expectSame(dom, canvas);
  await dom.close(); await canvas.close();
});
test('a font that arrives after its text was drawn in another', async ({ browser }) => {
  const slow = (p: Page) => p.context().route('https://fonts.example/*.woff2', async r => { await new Promise(f => setTimeout(f, 900)); await r.fulfill({ body: font, contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' } }); });
  // (font-display: swap: the text shows in the fallback font until then)
  const swap = (p: Page) => p.context().route('https://fonts.example/css*', r => r.fulfill({ body: css.replace('block', 'swap'), contentType: 'text/css', headers: { 'access-control-allow-origin': '*' } }));
  const both = async (p: Page) => { await slow(p); await swap(p); };
  const dom = await open(browser, 'dom', both), canvas = await open(browser, 'canvas', both);
  for (const p of [dom, canvas]) await p.waitForTimeout(1500);
  expect(await inWorker(canvas)).toBe(true);
  await expectSame(dom, canvas);
  await dom.close(); await canvas.close();
});
test('a font that is ready in the worker only after the text that needs it', async ({ browser }) => {
  const late = (p: Page) => p.addInitScript(() => {
    const post = Worker.prototype.postMessage as (this: Worker, m: unknown, t?: Transferable[]) => void;
    Worker.prototype.postMessage = function (this: Worker, m: { t: string; faces?: string[] }, t: Transferable[] = []) {
      if (m.t === 'face') { setTimeout(() => post.call(this, m, t), 400); return; }
      if (m.faces) delete m.faces;
      post.call(this, m, t);
    } as Worker['postMessage'];
  });
  const dom = await open(browser, 'dom'), canvas = await open(browser, 'canvas', late);
  await canvas.waitForTimeout(1500);
  expect(await inWorker(canvas)).toBe(true);
  await expectSame(dom, canvas);
  await dom.close(); await canvas.close();
});
test('a font no worker can have: the page draws the text itself', async ({ browser }) => {
  const q = `&own=${encodeURIComponent('https://fonts.example/sample.woff2')}`;
  // (the style sheet has no such font this time)
  const none = (p: Page) => p.context().route('https://fonts.example/css*', r => r.fulfill({ body: '', contentType: 'text/css' }));
  const dom = await open(browser, 'dom', none, q), canvas = await open(browser, 'canvas', none, q);
  expect(await inWorker(canvas)).toBe(false);
  await expectSame(dom, canvas);
  for (const p of [dom, canvas]) await p.evaluate(() => scrollTo(0, 700));
  await expectSame(dom, canvas);
  await dom.close(); await canvas.close();
});
test('the font is not there: both use the same system font', async ({ browser }) => {
  const none = (p: Page) => p.context().route('https://fonts.example/**', r => r.fulfill({ status: 404, body: '' }));
  const dom = await open(browser, 'dom', none), canvas = await open(browser, 'canvas', none);
  expect(await inWorker(canvas)).toBe(true);
  await expectSame(dom, canvas);
  await dom.close(); await canvas.close();
});
test('the page is shorter than the screen: what is fixed to the bottom reaches the bottom', async ({ browser }) => {
  // (as iPadOS has it in an installed app: the page's height leaves out the status bar, that of fixed boxes does not)
  const short = (p: Page) => p.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
    Object.defineProperty(Element.prototype, 'clientHeight', { ...own, get(this: Element) { return own.get!.call(this) - (this === document.documentElement ? 32 : 0); } });
  });
  const page = await open(browser, 'canvas', short);
  expect((await box(page, 'nav')).bottom).toBe(size.height);
  expect(await page.evaluate(() => document.querySelector('#root')!.getBoundingClientRect().height)).toBe(size.height - 32);
  expect(await page.evaluate(() => document.querySelector('.screen')!.getBoundingClientRect().height)).toBe(size.height);
  const p = await shot(page), at = (x: number, y: number) => [...p.data.subarray(4 * (y * p.width + x), 4 * (y * p.width + x) + 3)];
  expect(at(8, p.height - 2)).toEqual([0x7e, 0x2b, 0x4c]);
  await page.close();
});
test('the last margin of the page counts towards its height', async ({ browser }) => {
  const heights: number[] = [];
  for (const r of ['dom', 'canvas']) {
    const page = await open(browser, r);
    await page.evaluate(() => { document.body.style.height = 'auto'; document.body.style.minHeight = '100vh'; (document.querySelector('#root') as HTMLElement).style.height = 'auto'; const m = document.querySelector('main')!; m.style.minHeight = '0'; m.style.paddingBottom = '0'; (m.lastElementChild as HTMLElement).style.marginBottom = '90px'; });
    await page.waitForTimeout(300);
    heights.push(await page.evaluate(() => document.documentElement.scrollHeight));
    await page.close();
  }
  expect(heights[1]).toBe(heights[0]);
});
test('safe area insets, also when they change', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium can be given insets');
  const set = async (p: Page, top: number, bottom: number, left = 0) => {
    const c = await p.context().newCDPSession(p);
    await c.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top, topMax: top, bottom, bottomMax: bottom, left, leftMax: left, right: 0, rightMax: 0 } } as never);
  };
  const pages = [await open(browser, 'dom', p => set(p, 32, 20)), await open(browser, 'canvas', p => set(p, 32, 20))];
  for (const p of pages) { expect((await box(p, 'header')).bottom).toBe(80); expect((await box(p, 'nav')).top).toBe(size.height - 72); }
  await expectSame(pages[0], pages[1]);
  // turned on its side: no resize event has to come for it
  for (const p of pages) await set(p, 0, 12, 44);
  await expect.poll(() => box(pages[1], 'header')).toEqual({ top: 0, bottom: 48 });
  await expectSame(pages[0], pages[1]);
  for (const p of pages) await p.close();
});
