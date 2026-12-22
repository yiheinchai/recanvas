// Times the same page rendered to the DOM and to canvas.
//
//   npm run perf                                   the pages of this repository (built and served first: npm run build:pages)
//   npm run perf -- --only list --runs 9           some scenarios, more runs
//   npm run perf -- --cpu 4                        with the main thread slowed down (workers are not: this favours canvas)
//   npm run perf -- --browser webkit
//   npm run perf -- --scenarios ./my-app.perf.mjs  your own pages
//
// A scenarios file exports a list of `{ name, url, ready, act?, during?, frames? }`:
//   url      with RENDERER where `dom` or `canvas` goes. The page needs the `testHooks` and `urlParam` options.
//   ready    a selector: the page has loaded once it is on screen. Without `act`, that time is the result.
//   act      `async ({ page, find }) => …`, one user action. The result is the time from its last input event to the frame
//            that shows its effect. `find(selector)` gives the middle of an element in either renderer.
//   before   as `act`, but not timed.
//   during   for something that goes on: milliseconds to watch the frames for. `drive` runs meanwhile.
//
// What the numbers mean: `ms` is a median over fresh pages. "Main thread" is the time the page's main thread was busy
// (Chromium only). In canvas mode a frame counts once its worker has drawn it.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '..');
const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? d : process.argv[i + 1]; };
const RUNS = +arg('runs', 7), CPU = +arg('cpu', 1), BROWSER = arg('browser', 'chromium'), ONLY = arg('only', '');
const size = { width: 1100, height: 800 };

// ---- this repository's pages ----
const EX = 'http://localhost:4180', T = 'http://localhost:4181';
const click = selector => async ({ page, find }) => { const p = await find(selector); await page.mouse.click(p.x, p.y); };
const bench = { url: `${T}/perf/?renderer=RENDERER`, ready: 'h1' };
const button = n => `nav button:nth-of-type(${n})`;
const list = { url: `${EX}/long-list/?renderer=RENDERER&rows=2000`, ready: 'article' };
const scroll = async ({ page }, ms) => { await page.mouse.move(550, 500); for (const end = Date.now() + ms; Date.now() < end;) { await page.mouse.wheel(0, 120); await page.waitForTimeout(16); } };
const OWN = [
  { name: 'load: a landing page', url: `${EX}/plain-css/?renderer=RENDERER`, ready: 'h1' },
  { name: 'load: a list of 2,000 rows', ...list },
  { name: 'create a table of 7,000 cells', ...bench, act: click(button(1)) },
  { name: 'update 6,000 cells', ...bench, before: click(button(1)), act: click(button(2)) },
  { name: 'switch theme with 7,000 cells', ...bench, before: click(button(1)), act: click(button(3)) },
  { name: 'open a dialog over 7,000 cells', ...bench, before: click(button(1)), act: click(button(4)) },
  { name: 'remove 7,000 cells', ...bench, before: click(button(1)), act: click(button(1)) },
  { name: 'filter a list of 2,000 rows', ...list, before: click('input'), act: ({ page }) => page.keyboard.press('v') },
  { name: 'mark 2,000 rows', ...list, act: click('header button') },
  { name: 'scroll a list of 2,000 rows', ...list, during: 2500, drive: scroll },
  { name: 'scroll a windowed log', url: `${EX}/long-list/?renderer=RENDERER&view=log`, ready: '.line', during: 2500, drive: scroll },
  { name: 'React moves 300 boxes (left, top)', ...bench, before: click(button(5)), during: 2500 },
  { name: 'React moves 300 boxes (transform)', ...bench, before: click(button(6)), during: 2500 },
  { name: 'CSS animates 300 boxes', ...bench, before: click(button(7)), during: 2500 },
];

// ---- in the page ----
const helpers = () => {
  const w = window;
  const next = () => new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }));
  /** The frame with everything done so far is on screen. */
  const shown = async () => {
    await next();
    const r = w.__recanvas;
    if (r) { for (let i = 0; i < 600 && (r.engine.needLayout || r.engine.needStyle || r.engine.frameQueued); i++) await next(); await r.drawn(); } else await next();
    return performance.now();
  };
  const doc = () => w.__recanvas?.doc ?? document;
  w.__perf = {
    shown,
    find(sel) { const e = doc().querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height }; },
    async loaded(sel) { while (!doc().querySelector(sel)?.getBoundingClientRect().height) await next(); return shown(); },
    arm() { w.__at = 0; w.__done = null; const on = e => { w.__at = e.timeStamp; w.__done = shown(); }; for (const t of ['click', 'keydown']) window.addEventListener(t, on, { capture: true, once: true }); },
    async took() { while (!w.__done) await next(); return (await w.__done) - w.__at; },
    watch(ms) {
      return new Promise(done => {
        const at = [], from = performance.now(), f0 = w.__recanvas?.engine.frameCount;
        const tick = t => { at.push(t); if (performance.now() - from < ms) requestAnimationFrame(tick); else { const gaps = at.slice(1).map((x, i) => x - at[i]); done({ gaps, ms: performance.now() - from, drawn: f0 === undefined ? null : w.__recanvas.engine.frameCount - f0 }); } };
        requestAnimationFrame(tick);
      });
    },
  };
};

const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN; };
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

async function once(browser, s, renderer) {
  const page = await browser.newPage({ viewport: size });
  try {
    await page.addInitScript(helpers);
    const cdp = BROWSER === 'chromium' ? await page.context().newCDPSession(page) : null;
    if (cdp) { await cdp.send('Performance.enable'); if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU }); }
    const busy = async () => (cdp ? (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value * 1000 : NaN);
    const find = sel => page.evaluate(q => window.__perf.find(q), sel);
    await page.goto(s.url.replace('RENDERER', renderer), { waitUntil: 'commit' });
    const loaded = await page.evaluate(q => window.__perf.loaded(q), s.ready);
    if (!s.act && !s.during) return { ms: loaded, main: await busy() };
    await page.waitForTimeout(600);
    if (s.before) { await s.before({ page, find }); await page.evaluate(() => window.__perf.shown()); await page.waitForTimeout(700); }
    if (s.during) {
      const b0 = await busy();
      const [f] = await Promise.all([page.evaluate(ms => window.__perf.watch(ms), s.during), s.drive?.({ page, find }, s.during)]);
      return { fps: f.gaps.length / (f.ms / 1000), p95: quantile(f.gaps, 0.95), late: 100 * f.gaps.filter(g => g > 25).length / f.gaps.length, main: ((await busy()) - b0) / (f.ms / 1000), drawn: f.drawn == null ? null : f.drawn / (f.ms / 1000) };
    }
    const b0 = await busy();
    await page.evaluate(() => window.__perf.arm());
    await s.act({ page, find });
    const ms = await page.evaluate(() => window.__perf.took());
    return { ms, main: (await busy()) - b0 };
  } finally { await page.close(); }
}

const own = !arg('scenarios');
const servers = [];
if (own) for (const [url, config] of [[EX, 'examples/vite.config.ts'], [T, 'test/vite.config.ts']]) {
  if (await fetch(url).then(() => true, () => false)) continue;
  servers.push(spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '-c', config, '--port', new URL(url).port, '--strictPort', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' }));
  for (let i = 0; i < 100 && !(await fetch(url).then(() => true, () => false)); i++) await new Promise(r => setTimeout(r, 100));
}
const scenarios = (own ? OWN : (await import(path.resolve(arg('scenarios')))).default).filter(s => s.name.includes(ONLY));
const browser = await { chromium, webkit }[BROWSER].launch();
const results = [];
const n1 = v => (v == null || Number.isNaN(v) ? '–' : v >= 100 ? v.toFixed(0) : v.toFixed(1));
try {
  // (the first page of a browser is slower than the rest)
  await once(browser, scenarios[0], 'dom'); await once(browser, scenarios[0], 'canvas');
  for (const s of scenarios) {
    const got = { dom: [], canvas: [] };
    for (let i = 0; i < RUNS; i++) for (const r of i % 2 ? ['canvas', 'dom'] : ['dom', 'canvas']) got[r].push(await once(browser, s, r));
    const mid = Object.fromEntries(Object.entries(got).map(([r, a]) => [r, Object.fromEntries(Object.keys(a[0]).map(k => [k, median(a.map(x => x[k]).filter(x => x != null))]))]));
    results.push({ name: s.name, ...mid, runs: got });
    const cell = (k, unit) => `${n1(mid.dom[k])} | ${n1(mid.canvas[k])}${unit}`;
    console.log(`${s.name.padEnd(36)} dom | canvas   ${s.during ? `${cell('fps', ' fps')}   late ${cell('late', ' %')}` : cell('ms', ' ms')}   main thread ${cell('main', s.during ? ' ms per s' : ' ms')}`);
  }
} finally { await browser.close(); for (const s of servers) s.kill(); }
const dir = path.join(root, 'perf/results'); mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, `${BROWSER}${CPU > 1 ? `-cpu${CPU}` : ''}.json`), JSON.stringify({ browser: BROWSER, cpu: CPU, runs: RUNS, cores: os.cpus().length, results }, null, 1));
