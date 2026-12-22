// Vite plugin: `import { createRoot } from 'react-dom/client'` in the app gets recanvas's instead, so the app's source
// does not change.

import type { Plugin } from 'vite';
import type { RecanvasOptions } from './runtime/config';

export interface RecanvasPluginOptions extends Pick<RecanvasOptions, 'urlParam' | 'storageKey' | 'fontTimeout' | 'accessibility' | 'testHooks'> {
  /** As in `configure`: `'auto'` (default), `'canvas'` or `'dom'`. */
  renderer?: 'auto' | 'canvas' | 'dom';
  /** As in `configure`; a string is the URL of the worker script. */
  worker?: boolean | string;
  /** Have the built page fetch the renderer it is going to use along with its own script (default true). */
  preload?: boolean;
}

const ID = 'virtual:recanvas/react-dom-client';
const ENGINE = /[\\/]engine\.production\.js$|[\\/]recanvas[\\/]dist[\\/]engine\.js$/;

export default function recanvas(options: RecanvasPluginOptions = {}): Plugin {
  const { preload = true, ...settings } = options;
  let building = false;
  let base = '/';
  return {
    name: 'recanvas',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { include: ['react-dom', 'react-dom/client', 'recanvas/client'] } }),
    configResolved(c) { building = c.command === 'build'; base = c.base; },
    resolveId(source, importer) {
      if (source === ID) return `\0${ID}`;
      // (recanvas itself imports the real one, for rendering to the DOM)
      if (source !== 'react-dom/client' || !importer || importer.includes(ID) || /[\\/]recanvas[\\/]dist[\\/]|[\\/]\.vite[\\/]/.test(importer)) return null;
      return `\0${ID}`;
    },
    load(id) {
      if (id !== `\0${ID}`) return null;
      return `import { configure } from 'recanvas/client';
configure(${JSON.stringify(settings)});
export * from 'recanvas/client';
export { default } from 'recanvas/client';`;
    },
    generateBundle(_o, bundle) {
      for (const f of Object.values(bundle)) {
        // (most of the engine runs for the first frame: compiling it whole is faster than function by function)
        if (f.type === 'chunk' && f.moduleIds.some(m => ENGINE.test(m)) && !f.isEntry) f.code = `//# allFunctionsCalledOnLoad\n${f.code}`;
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!building || !preload || !ctx.bundle || (settings.renderer === 'dom' && !settings.urlParam && !settings.storageKey)) return;
        const engine = Object.values(ctx.bundle).find(f => f.type === 'chunk' && !f.isEntry && f.moduleIds.some(m => ENGINE.test(m)));
        if (!engine) return;
        // (a relative base is relative to the page)
        const href = `${base === './' || base === '' ? '../'.repeat(ctx.path.replace(/^\//, '').split('/').length - 1) || './' : base}${engine.fileName}`;
        if (!settings.urlParam && !settings.storageKey) return [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href }, injectTo: 'head' }];
        // which one is known only when the page runs
        const { urlParam: u, storageKey: k, renderer = 'auto' } = settings;
        const code = `try{var r=${u ? `new URLSearchParams(location.search).get(${JSON.stringify(u)})` : 'null'}${k ? `||localStorage.getItem(${JSON.stringify(k)})` : ''}||${JSON.stringify(renderer)};if(r!=='dom'){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=${JSON.stringify(href)};document.head.appendChild(l)}}catch(e){}`;
        return [{ tag: 'script', children: code, injectTo: 'head' }];
      },
    },
  };
}
