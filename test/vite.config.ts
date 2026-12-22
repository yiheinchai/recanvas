// The page of single features the pixel tests compare, and the one that uses react-dom's API (see test/browser).
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import recanvas from 'recanvas/vite';

const root = import.meta.dirname;
/** A folder with another version of React in its node_modules (see react-versions.mjs), and where to put what is built with it. */
const { RECANVAS_REACT: other, RECANVAS_OUT: outDir = 'dist' } = process.env;
const reactFrom = (dir?: string): Plugin | null => (dir ? { name: 'react-from', enforce: 'pre', resolveId: id => (/^react(-dom)?($|\/)/.test(id) ? createRequire(path.join(dir, 'index.js')).resolve(id) : null) } : null);

export default defineConfig({
  root,
  base: './',
  plugins: [react(), recanvas({ urlParam: 'renderer', testHooks: true, bundleReactDom: true }), reactFrom(other)],
  build: { outDir, emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: { features: path.join(root, 'features/index.html'), api: path.join(root, 'api/index.html'), device: path.join(root, 'device/index.html'), embeds: path.join(root, 'embeds/index.html'), perf: path.join(root, 'perf/index.html') } } },
});
