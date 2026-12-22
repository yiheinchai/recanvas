// The worker's answers come late (a busy device): what is shown must still end up right.
import type { Browser, Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, EXAMPLES, FEATURES } from './fixtures';

/** Have every answer of the worker arrive `ms` later. */
const late = (page: Page, ms: number) => page.addInitScript(ms => {
  const own = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!;
  Object.defineProperty(Worker.prototype, 'onmessage', {
    configurable: true, get: own.get,
    set(this: Worker, f: ((e: MessageEvent) => void) | null) { own.set!.call(this, f && ((e: MessageEvent) => { if (e.data?.t === 'ack') setTimeout(() => f.call(this, e), ms); else f.call(this, e); })); },
  });
}, ms);
const shot = async (page: Page) => PNG.sync.read(await page.screenshot());

/** A short page with an entrance animation that becomes a long one `wait` ms after the animation started. */
async function grow(page: Page, wait: number) {
  await page.evaluate(async wait => {
    const main = document.querySelector('main')!, all = [...main.children] as HTMLElement[];
    for (const e of all.slice(2)) e.style.display = 'none';
    const st = document.createElement('style');
    st.textContent = '@keyframes come{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}.come{animation:come .3s both}body{height:auto!important;min-height:0}.screen{display:none}@keyframes page{from{opacity:0}to{opacity:1}}.page{animation:page .3s both}';
    document.head.append(st);
    await new Promise(r => setTimeout(r, 700));
    // (an animation of the whole page, and of something in it: both end together, and the page is short again)
    main.classList.add('page');
    all[1].classList.add('come');
    await new Promise(r => setTimeout(r, wait));
    for (const e of all.slice(2)) e.style.display = '';
  }, wait);
}

for (const wait of [250, 310, 360, 420, 500, 650]) {
  test(`a page that grows ${wait} ms after an animation started`, async ({ browser }) => {
    const shots: PNG[] = [];
    for (const r of ['dom', 'canvas']) {
      const page = await browser.newPage({ viewport: { width: 820, height: 1700 } });
      await page.context().route('https://fonts.example/**', x => x.fulfill({ status: 404, body: '' }));
      if (r === 'canvas') await late(page, 300);
      await page.goto(`${FEATURES}/device/?renderer=${r}`);
      await expect.poll(() => page.evaluate(() => !!document.querySelector('nav'))).toBe(true);
      await grow(page, wait);
      await page.waitForTimeout(2000);
      shots.push(await shot(page));
      await page.close();
    }
    const [a, b] = shots;
    expect(100 * pixelmatch(a.data, b.data, undefined as never, a.width, a.height, { threshold: 0.1 }) / (a.width * a.height)).toBeLessThan(0.5);
  });
}

const text = (p: PNG, y0: number, y1: number) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = 40; x < 400; x++) if (p.data[4 * (y * p.width + x)] < 120) n++; return n; };
interface W { __workers?: Worker[]; __spoil?: number; __recanvas?: { engine: { comp: { rc: unknown } } } }
/** (A page of its own: the errors are meant to be there.) */
const open = async (browser: Browser) => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.context().route('https://fonts.example/**', x => x.fulfill({ status: 404, body: '' }));
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (this: Worker, m: unknown, t?: Transferable[]) => void, w = window as W;
    w.__workers = [];
    Worker.prototype.postMessage = function (this: Worker, m: { t?: string; jobs?: { size?: number[]; ops?: unknown[] }[] }, t?: Transferable[]) {
      if (!w.__workers!.includes(this)) w.__workers!.push(this);
      const j = m.t === 'frame' && w.__spoil ? m.jobs?.find(j => j.ops?.length) : null;
      if (j) { w.__spoil!--; j.size = [-1, -1]; }
      post.call(this, m, t);
    } as Worker['postMessage'];
  });
  await page.goto(`${FEATURES}/device/?renderer=canvas`);
  await expect.poll(() => page.evaluate(() => !!document.querySelector('nav'))).toBe(true);
  await page.waitForTimeout(800);
  return page;
};
const change = (page: Page, t: string) => page.evaluate(t => { for (const e of document.querySelectorAll('main p')) e.textContent = t; }, t);

test('something the worker could not draw is asked for again', async ({ browser }) => {
  const page = await open(browser);
  await page.evaluate(() => { (window as W).__spoil = 1; });
  await change(page, '');
  await page.evaluate(() => { (window as W).__spoil = 1; });
  await change(page, 'MMMMMMMMMM');
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => !!(window as W).__recanvas!.engine.comp.rc)).toBe(true);
  expect(text(await shot(page), 100, 700)).toBeGreaterThan(500);
  await page.close();
});
test('a worker that keeps failing: the page draws', async ({ browser }) => {
  const page = await open(browser);
  await page.evaluate(() => { (window as W).__spoil = 1000; });
  await change(page, 'MMMMMMMMMM');
  await expect.poll(() => page.evaluate(() => !!(window as W).__recanvas!.engine.comp.rc)).toBe(false);
  await page.waitForTimeout(300);
  expect(text(await shot(page), 100, 700)).toBeGreaterThan(500);
  await page.close();
});
test('a worker that is gone: the page draws', async ({ browser }) => {
  const page = await open(browser);
  await page.evaluate(() => { for (const w of (window as W).__workers!) w.terminate(); });
  await change(page, 'MMMMMMMMMM');
  await expect.poll(() => page.evaluate(() => !!(window as W).__recanvas!.engine.comp.rc), { timeout: 12_000 }).toBe(false);
  await page.waitForTimeout(300);
  expect(text(await shot(page), 100, 700)).toBeGreaterThan(500);
  await page.close();
});
test('pictures of one size do not change places', async ({ browser }) => {
  // (Safari mixed them up now and then, when several were sent to the worker at once)
  const shots = await Promise.all(Array.from({ length: 12 }, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
    await page.goto(`${EXAMPLES}/router/?renderer=canvas`);
    await expect.poll(() => page.evaluate(() => { const l = [...((window as { __recanvas?: { doc: Document } }).__recanvas?.doc.querySelectorAll('img') ?? [])]; return l.length > 2 && l.every(i => i.complete && i.naturalWidth > 0); }), { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1000);
    const png = PNG.sync.read(await page.screenshot());
    await page.close();
    const at = 4 * (240 * png.width + 60);
    return [...png.data.subarray(at, at + 3)];
  }));
  // (the sky of the first one is light)
  for (const [r, g, b] of shots) expect(r + g + b).toBeGreaterThan(450);
});
