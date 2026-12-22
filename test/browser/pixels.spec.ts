// The same page rendered by react-dom and by recanvas, compared pixel by pixel. `RECANVAS_PIXELS=1` prints the numbers.
import type { Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, EXAMPLES, FEATURES } from './fixtures';

interface Shot { png: PNG; boxes: { name: string; x: number; y: number; width: number; height: number }[] }
const THRESHOLD = 0.1;
/** Other fonts and other builds of the browsers move a few edges: how much more than the limits below to allow. */
const SLACK = Number(process.env.RECANVAS_PIXEL_SLACK) || 1;

async function shoot(page: Page, url: string, renderer: string, size: { width: number; height: number }, prepare?: (p: Page) => Promise<void>): Promise<Shot> {
  await page.setViewportSize(size);
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}renderer=${renderer}`);
  await expect.poll(() => page.evaluate(r => {
    const c = (window as { __recanvas?: { doc: Document } }).__recanvas;
    return (r === 'canvas' ? !!c?.doc.querySelector('h1, [data-case]') : !c && !!document.querySelector('h1, [data-case]'));
  }, renderer)).toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => 0));
  await prepare?.(page);
  // (images decode, transitions end)
  await page.waitForTimeout(700);
  await page.evaluate(() => (window as { __recanvas?: { flush(): void } }).__recanvas?.flush());
  const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case]'), e => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('data-case')!, x: r.x, y: r.y, width: r.width, height: r.height }; }));
  // two pictures that are the same: nothing is moving any more
  let last = await page.screenshot({ animations: 'allow' });
  for (let i = 0; i < 20; i++) { await page.waitForTimeout(150); const next = await page.screenshot({ animations: 'allow' }); if (next.equals(last)) break; last = next; }
  return { png: PNG.sync.read(last), boxes };
}
function differing(a: PNG, b: PNG): number { return pixelmatch(a.data, b.data, undefined as never, a.width, a.height, { threshold: THRESHOLD }); }
function part(p: PNG, x: number, y: number, width: number, height: number): PNG { const o = new PNG({ width, height }); PNG.bitblt(p, o, Math.round(x), Math.round(y), width, height, 0, 0); return o; }

// ---- the examples: at most this share of the pixels may differ (percent) ----
const EXAMPLE_LIMIT: Record<string, { chromium: number; webkit: number }> = {
  'plain-css': { chromium: 0.15, webkit: 0.15 }, 'css-modules': { chromium: 0.15, webkit: 0.15 }, tailwind: { chromium: 0.1, webkit: 0.1 }, router: { chromium: 0.1, webkit: 0.1 },
  forms: { chromium: 0.1, webkit: 0.4 }, modals: { chromium: 0.1, webkit: 0.1 }, 'long-list': { chromium: 0.1, webkit: 0.1 }, headless: { chromium: 0.1, webkit: 0.1 },
};
const SIZES = { desktop: { width: 1100, height: 800 }, phone: { width: 390, height: 780 } };
for (const [name, limit] of Object.entries(EXAMPLE_LIMIT)) for (const [size, wh] of Object.entries(SIZES)) for (const at of ['top', 'end'] as const) {
  test(`example ${name}, ${size}, ${at} of the page`, async ({ browser, browserName }) => {
    const down = at === 'end' ? async (p: Page) => { await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); } : undefined;
    const shots: PNG[] = [];
    for (const renderer of ['dom', 'canvas']) {
      const page = await browser.newPage();
      shots.push((await shoot(page, `${EXAMPLES}/${name}/`, renderer, wh, down)).png);
      await page.close();
    }
    const share = 100 * differing(shots[0], shots[1]) / (wh.width * wh.height);
    if (process.env.RECANVAS_PIXELS) console.log(`PIXELS\t${browserName}\t${name}\t${size}\t${at}\t${share.toFixed(3)}%`);
    const most = SLACK * limit[browserName as 'chromium'];
    if (share > most) for (const [i, k] of (['dom', 'canvas'] as const).entries()) await test.info().attach(k, { body: PNG.sync.write(shots[i]), contentType: 'image/png' });
    expect(share).toBeLessThanOrEqual(most);
  });
}

// ---- one box per CSS feature ----
/** Features that are not drawn as the browser draws them (the README lists them). */
const DIFFERENT: Record<'both' | 'chromium' | 'webkit', string[]> = {
  both: ['Grid: subgrid', 'Right-to-left layout', 'Right-to-left text', 'Multiple columns', 'First letter and first line', '3D transforms and perspective', 'Date and file fields', 'Underline styles and offset',
    'Vertical writing', 'Slider, progress, meter', 'Border styles', 'Weights, styles, decoration', 'Outline and focus ring', 'Unstyled fields and buttons', 'Shadow, stroke, gradient text'],
  chromium: [],
  webkit: ['Placeholder, password, number', 'Details and summary', 'Tick boxes and radio buttons', 'Horizontal rule and iframe border', 'Table: collapsed borders, spans', 'Background images: size, position, repeat', 'Filters', 'Table: separate borders, caption'],
};
test('CSS features', async ({ browser, browserName }) => {
  test.setTimeout(90_000);
  const size = { width: 1100, height: 2300 }, shots: Shot[] = [];
  for (const renderer of ['dom', 'canvas']) {
    const page = await browser.newPage();
    shots.push(await shoot(page, `${FEATURES}/features/`, renderer, size));
    await page.close();
  }
  const worse: string[] = [], known = new Set([...DIFFERENT.both, ...DIFFERENT[browserName as 'chromium']]);
  for (const b of shots[0].boxes) {
    const [x, y] = shots.map(s => part(s.png, b.x, b.y, b.width, b.height)), n = differing(x, y);
    if (process.env.RECANVAS_PIXELS) console.log(`FEATURE\t${browserName}\t${b.name}\t${n}`);
    if (n > 30 * SLACK && !known.has(b.name)) { worse.push(`${b.name}: ${n} px`); await test.info().attach(`${b.name} dom`, { body: PNG.sync.write(x), contentType: 'image/png' }); await test.info().attach(`${b.name} canvas`, { body: PNG.sync.write(y), contentType: 'image/png' }); }
  }
  expect(worse).toEqual([]);
});
