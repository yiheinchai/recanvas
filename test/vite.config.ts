// The page of single features the pixel tests compare (see test/browser).
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import recanvas from 'recanvas/vite';

const root = import.meta.dirname;
export default defineConfig({
  root,
  base: './',
  plugins: [react(), recanvas({ urlParam: 'renderer', testHooks: true })],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: { features: path.join(root, 'features/index.html') } } },
});
