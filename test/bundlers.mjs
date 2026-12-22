// Builds the API page with bundlers other than Vite, by pointing `react-dom/client` at `recanvas/client`, and checks that
// it draws, in the worker, in Chromium and WebKit: `npm run test:bundlers`.
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { build } from 'esbuild';
import webpack from 'webpack';

const root = path.resolve(import.meta.dirname, '..');
const main = path.join(root, 'test/api/main.tsx');
// (recanvas itself has to get the real one, for rendering to the DOM)
const inRecanvas = f => /[\\/](recanvas[\\/])?dist[\\/]client\.js$/.test(f);

const bundlers = {
  webpack: dir => new Promise((done, fail) => webpack({
    mode: 'production', entry: main, context: root, performance: { hints: false },
    output: { path: dir, filename: 'main.js', publicPath: '/' },
    resolve: { extensions: ['.tsx', '.ts', '.js'] },
    module: { rules: [{ test: /\.tsx?$/, use: path.join(root, 'test/esbuild-loader.cjs') }, { test: /\.css$/, type: 'css/auto', sideEffects: true }] },
    experiments: { css: true },
    plugins: [new webpack.NormalModuleReplacementPlugin(/^react-dom\/client$/, r => { if (!inRecanvas(r.contextInfo.issuer)) r.request = 'recanvas/client'; })],
  }, (e, stats) => (e || stats.hasErrors() ? fail(e ?? new Error(stats.toString('errors-only'))) : done()))),
  esbuild: dir => build({
    entryPoints: [main], bundle: true, splitting: true, format: 'esm', outdir: dir, minify: true, jsx: 'automatic', absWorkingDir: root, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
    plugins: [{ name: 'recanvas', setup(b) { b.onResolve({ filter: /^react-dom\/client$/ }, a => (inRecanvas(a.importer) ? undefined : b.resolve('recanvas/client', { kind: a.kind, resolveDir: root }))); } }],
  }),
};

let failed = false;
for (const [name, bundle] of Object.entries(bundlers)) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recanvas-bundle-'));
  await bundle(dir);
  writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/main.css"><div id="one"></div><div id="two"></div><script type="module" src="/main.js"></script></html>`);
  const server = http.createServer((q, r) => {
    const f = path.join(dir, q.url === '/' ? 'index.html' : path.basename(q.url));
    if (!existsSync(f)) { r.writeHead(404).end(); return; }
    r.writeHead(200, { 'content-type': { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(f)] ?? 'text/plain' }).end(readFileSync(f));
  }).listen(0);
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(), page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (/error|warning/.test(m.type())) errors.push(m.text()); });
    await page.goto(`http://localhost:${server.address().port}/`);
    // (without the test hooks, the page is found through its accessibility copy)
    let ok = false;
    try {
      await page.getByRole('heading', { name: 'First root' }).waitFor({ state: 'attached', timeout: 10_000 });
      await page.getByRole('button', { name: 'Add ten' }).evaluate(b => b.click());
      await page.waitForFunction(() => document.querySelector('[data-testid=count]')?.textContent === '10');
      ok = await page.evaluate(() => !!document.querySelector('recanvas-view')?.shadowRoot.querySelector('canvas')) && page.workers().length === 1 && !errors.length;
    } catch (e) { errors.push(String(e)); }
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${name} in ${type.name()}: ${page.workers().length} worker${errors.length ? `\n${errors.join('\n')}` : ''}`);
    failed ||= !ok;
    await browser.close();
  }
  server.close(); rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
