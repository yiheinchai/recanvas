// The same tests against react-dom and against recanvas, in Chromium and WebKit. `npm run test:browser` builds what they need.
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import type { Fixtures } from './test/browser/fixtures';

// (see test/fonts.conf)
const env = process.platform === 'linux' ? { ...process.env as Record<string, string>, FONTCONFIG_FILE: path.join(import.meta.dirname, 'test/fonts.conf') } : undefined;
const browsers = { chromium: { ...devices['Desktop Chrome'], launchOptions: { env } }, webkit: devices['Desktop Safari'] };

export default defineConfig<Fixtures>({
  testDir: 'test/browser',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { viewport: { width: 1100, height: 800 }, trace: 'retain-on-failure' },
  projects: Object.entries(browsers).flatMap(([name, device]) => (['dom', 'canvas'] as const).map(renderer => ({
    name: `${name}-${renderer}`, use: { ...device, viewport: { width: 1100, height: 800 }, deviceScaleFactor: 1, renderer },
    // (pixel tests open both renderers themselves)
    testIgnore: renderer === 'dom' ? ['**/pixels.spec.ts', '**/accessibility.spec.ts', '**/fallback.spec.ts', '**/{device,late,scroll,embeds}.spec.ts'] : [],
  }))),
  // (react-versions.mjs serves the one page it needs)
  webServer: process.env.RECANVAS_FEATURES_URL ? undefined : [
    { command: 'npx vite preview -c examples/vite.config.ts --port 4180 --strictPort', url: 'http://localhost:4180/plain-css/', reuseExistingServer: true },
    { command: 'npx vite preview -c test/vite.config.ts --port 4181 --strictPort', url: 'http://localhost:4181/features/', reuseExistingServer: true },
  ],
});
