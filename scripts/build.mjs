// (`--readable` leaves the production engine unminified, for profiling.)
// Builds dist/: ES modules (the engine in a chunk of its own, loaded on demand), and type declarations.

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

/** `inline-worker:<file>`: the file bundled and minified, as a string. */
const inlineWorker = {
  name: 'inline-worker',
  setup(b) {
    b.onResolve({ filter: /^inline-worker:/ }, a => ({ path: path.resolve(a.resolveDir, a.path.slice('inline-worker:'.length)), namespace: 'inline-worker' }));
    b.onLoad({ filter: /.*/, namespace: 'inline-worker' }, async a => {
      const r = await build({ entryPoints: [a.path], bundle: true, minify: true, write: false, format: 'iife', target: 'es2022' });
      return { contents: r.outputFiles[0].text, loader: 'text', watchFiles: [a.path] };
    });
  },
};
/** react-reconciler is CommonJS: the `react` it requires is the app's, imported as a module. */
const reactForCjs = {
  name: 'react-for-cjs',
  setup(b) {
    b.onResolve({ filter: /^react$/ }, a => (a.kind === 'require-call' ? { path: 'react', namespace: 'react-cjs' } : { path: 'react', external: true }));
    b.onLoad({ filter: /.*/, namespace: 'react-cjs' }, () => ({ contents: `export * from 'react'; export { default } from 'react';`, loader: 'js' }));
  },
};

/** The entry points share one copy of the page's settings and listeners (runtime.js), and load the engine on demand. */
const shared = {
  name: 'shared',
  setup(b) {
    b.onResolve({ filter: /(^|\/)runtime\/\w+$/ }, a => (a.importer.endsWith('runtime.ts') ? undefined : { path: './runtime.js', external: true }));
    b.onResolve({ filter: /\/engine-entry$/ }, () => ({ path: './engine.js', external: true }));
    b.onResolve({ filter: /^\.\/client$/ }, () => ({ path: './client.js', external: true }));
  },
};

const NOTICE = '/*! recanvas, MIT. Includes react-reconciler and scheduler, (c) Meta Platforms, Inc. and affiliates, MIT: see THIRD_PARTY_NOTICES.md */';
const common = { bundle: true, format: 'esm', target: 'es2022', legalComments: 'none', charset: 'utf8', logLevel: 'warning', absWorkingDir: root };
const out = (input, output, more) => build({ ...common, entryPoints: [input], outfile: path.join(dist, output), external: ['react-dom', 'react-dom/client'], ...more });
await Promise.all([
  out('src/runtime.ts', 'runtime.js', { plugins: [reactForCjs, shared] }),
  out('src/client.ts', 'client.js', { plugins: [reactForCjs, shared] }),
  out('src/index.ts', 'index.js', { plugins: [reactForCjs, shared] }),
  // the engine holds React's reconciler, whose development build is large and slow: production pages do not get it
  ...['development', 'production'].map(mode => out('src/engine-entry.ts', mode === 'production' ? 'engine.production.js' : 'engine.js',
    { plugins: [inlineWorker, reactForCjs, shared], define: { 'process.env.NODE_ENV': JSON.stringify(mode) }, minify: mode === 'production' && !process.argv.includes('--readable'), banner: { js: NOTICE } })),
  // the worker as a file of its own, for pages that cannot start one from a blob (see the `worker` option)
  build({ entryPoints: ['src/engine/raster/raster.worker.ts'], bundle: true, minify: true, format: 'iife', target: 'es2022', legalComments: 'none', absWorkingDir: root, outfile: path.join(dist, 'worker.js') }),
  ...['vite', 'playwright'].filter(f => existsSync(path.join(root, `src/${f}.ts`))).map(f => build({ ...common, platform: 'node', packages: 'external', entryPoints: [`src/${f}.ts`], outfile: path.join(dist, `${f}.js`), loader: { '.js': 'text' } })),
]);
const client = path.join(dist, 'client.js');
writeFileSync(client, readFileSync(client, 'utf8').replace('import("./engine.js")', '(process.env.NODE_ENV === "production" ? import("./engine.production.js") : import("./engine.js"))'));
// esbuild marks bundled files with comments that hold their paths
for (const f of readdirSync(dist)) {
  const p = path.join(dist, f), s = readFileSync(p, 'utf8');
  writeFileSync(p, s.replace(/^[ \t]*\/\/ (?:[\w-]+:)?(?:\.\.\/|\/|src\/|node_modules\/)[^\n]*\n/gm, ''));
}
if (!process.argv.includes('--no-types')) execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });

// declarations of what the entry points export; the rest is internal
for (const f of ['engine', 'engine-entry.d.ts', 'runtime.d.ts', 'runtime/listeners.d.ts', 'runtime/nodes.d.ts', 'inline-worker.d.ts']) rmSync(path.join(dist, f), { recursive: true, force: true });

const kb = n => `${(n / 1024).toFixed(1)} KB`;
for (const f of readdirSync(dist).filter(f => f.endsWith('.js'))) {
  const src = readFileSync(path.join(dist, f));
  const min = await build({ stdin: { contents: src.toString(), resolveDir: dist, loader: 'js' }, minify: true, write: false, format: 'esm', define: { 'process.env.NODE_ENV': '"production"' } });
  const m = min.outputFiles[0].contents;
  console.log(`${f.padEnd(16)} ${kb(src.length).padStart(10)}  minified for production ${kb(m.length).padStart(9)}  gzip ${kb(gzipSync(m).length).padStart(9)}  brotli ${kb(brotliCompressSync(m).length).padStart(9)}`);
}
