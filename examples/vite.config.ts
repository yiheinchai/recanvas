// All examples in one Vite project: each folder is an app with its own page. The recanvas plugin points their
// `react-dom/client` imports at recanvas; `?renderer=dom` and `?renderer=canvas` pick how a page is rendered.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import recanvas from 'recanvas/vite';

const root = import.meta.dirname;
const pages = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'dist' && d.name !== 'public' && d.name !== 'webpack').map(d => d.name);

export default defineConfig({
  root,
  base: './',
  plugins: [react(), tailwind(), recanvas({ urlParam: 'renderer', testHooks: true })],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: Object.fromEntries(pages.map(p => [p, path.join(root, p, 'index.html')])) } },
});
