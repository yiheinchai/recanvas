// What scrolls into view, a part at a time, looks as it does in the DOM.
import type { Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, FEATURES } from './fixtures';

const shot = async (page: Page) => PNG.sync.read(await page.screenshot());
const cut = (p: PNG, x: number, y: number, width: number, height: number) => { const o = new PNG({ width, height }); PNG.bitblt(p, o, x, y, width, height, 0, 0); return o; };

for (const name of ['Backdrop filter', 'Backdrop filter in a filtered group', 'Faded parts of filtered cards', 'Canvas elements, and ones a library makes', 'Overflow: hidden with radius', 'Blurred blobs in clipped boxes']) {
  test(name, async ({ browser, browserName }) => {
    test.skip(browserName === 'webkit' && name === 'Backdrop filter', 'headless WebKit itself leaves the backdrop filter out at some scroll positions');
    const pages: Page[] = [];
    for (const r of ['dom', 'canvas']) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
      await page.goto(`${FEATURES}/features/?renderer=${r}`);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(2000);
      await page.evaluate(() => { document.body.style.paddingBottom = '900px'; });
      await page.waitForTimeout(500);
      pages.push(page);
    }
    const at = await pages[0].evaluate(n => { const r = document.querySelector(`[data-case="${n}"]`)!.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, name);
    // the top half of it at the bottom of the window, then all of it, then its lower half at the top
    for (const y of [at.y + at.h / 2 - 900, at.y + at.h - 860, at.y + at.h / 2].map(y => Math.max(0, Math.round(y)))) {
      const [a, b] = await Promise.all(pages.map(async p => { await p.evaluate(y => scrollTo(0, y), y); await p.waitForTimeout(400); return shot(p); }));
      const top = Math.max(0, Math.round(at.y) - y), h = Math.min(900, Math.round(at.y + at.h) - y) - top, w = Math.min(1000 - Math.round(at.x), Math.round(at.w));
      const [ca, cb] = [a, b].map(s => cut(s, Math.round(at.x), top, w, h));
      const share = 100 * pixelmatch(ca.data, cb.data, undefined as never, w, h, { threshold: 0.1 }) / (w * h);
      expect(share, `scrolled to ${y}`).toBeLessThan(0.6 * (Number(process.env.RECANVAS_PIXEL_SLACK) || 1));
    }
  });
}
test('what is blurred is redrawn as far as it spreads', async ({ browser }) => {
  const shots: PNG[] = [];
  for (const r of ['dom', 'canvas']) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    await page.goto(`${FEATURES}/features/?renderer=${r}`);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(2000);
    const box = await page.evaluate(() => { const c = document.querySelector('[data-case="Blurred blobs in clipped boxes"]')!; document.body.style.paddingBottom = '900px'; scrollTo(0, c.getBoundingClientRect().y + scrollY - 100); const q = c.getBoundingClientRect(); return { x: q.x, y: q.y, width: q.width, height: q.height }; });
    await page.waitForTimeout(500);
    for (const f of [
      () => { document.querySelector<HTMLElement>('.bb i:nth-child(1)')!.style.left = '60px'; },
      () => { document.querySelector<HTMLElement>('.bb b')!.style.background = '#c3f'; },
      () => { document.querySelector<HTMLElement>('.bb i:nth-child(2)')!.style.filter = 'blur(4px)'; },
      () => { document.querySelector<HTMLElement>('.bb b')!.style.top = '20px'; },
    ]) { await page.evaluate(f); await page.waitForTimeout(250); }
    shots.push(cut(await shot(page), Math.round(box.x), Math.round(box.y), Math.min(1000 - Math.round(box.x), Math.round(box.width)), Math.min(900 - Math.round(box.y), Math.round(box.height))));
    await page.close();
  }
  expect(100 * pixelmatch(shots[0].data, shots[1].data, undefined as never, shots[0].width, shots[0].height, { threshold: 0.1 }) / (shots[0].width * shots[0].height)).toBeLessThan(0.3);
});
