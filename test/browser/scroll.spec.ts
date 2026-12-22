// What scrolls into view, a part at a time, looks as it does in the DOM.
import type { Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { test, expect, FEATURES } from './fixtures';

const shot = async (page: Page) => PNG.sync.read(await page.screenshot());
const cut = (p: PNG, x: number, y: number, width: number, height: number) => { const o = new PNG({ width, height }); PNG.bitblt(p, o, x, y, width, height, 0, 0); return o; };

for (const name of ['Backdrop filter', 'Backdrop filter in a filtered group', 'Faded parts of filtered cards', 'Canvas elements, and ones a library makes', 'Overflow: hidden with radius']) {
  test(name, async ({ browser, browserName }) => {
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
    // (Safari's own backdrop filter goes missing while the element is partly below the window)
    for (const y of [at.y + at.h / 2 - 900, at.y + at.h - 860, at.y + at.h / 2].map(y => Math.max(0, Math.round(y))).slice(browserName === 'webkit' && name === 'Backdrop filter' ? 1 : 0)) {
      const [a, b] = await Promise.all(pages.map(async p => { await p.evaluate(y => scrollTo(0, y), y); await p.waitForTimeout(400); return shot(p); }));
      const top = Math.max(0, Math.round(at.y) - y), h = Math.min(900, Math.round(at.y + at.h) - y) - top, w = Math.min(1000 - Math.round(at.x), Math.round(at.w));
      const [ca, cb] = [a, b].map(s => cut(s, Math.round(at.x), top, w, h));
      const share = 100 * pixelmatch(ca.data, cb.data, undefined as never, w, h, { threshold: 0.1 }) / (w * h);
      expect(share, `scrolled to ${y}`).toBeLessThan(0.6 * (Number(process.env.RECANVAS_PIXEL_SLACK) || 1));
    }
  });
}
