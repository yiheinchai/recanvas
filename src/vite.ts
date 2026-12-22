// Vite plugin: `import { createRoot } from 'react-dom/client'` in the app gets recanvas's instead, so the app's source
// does not change.

import type { Plugin } from 'vite';
import type { RecanvasOptions } from './runtime/config';

export interface RecanvasPluginOptions extends Pick<RecanvasOptions, 'urlParam' | 'storageKey' | 'fontTimeout' | 'accessibility' | 'testHooks'> {
  /** As in `configure`: `'auto'` (default), `'canvas'` or `'dom'`. */
  renderer?: 'auto' | 'canvas' | 'dom';
  /** As in `configure`; a string is the URL of the worker script. */
  worker?: boolean | string;
  /** Put react-dom into the app's own bundle, as it is without recanvas, instead of a chunk loaded on demand (default
   * false). DOM mode then starts exactly as it would without recanvas; canvas mode downloads react-dom too. */
  bundleReactDom?: boolean;
  /** Have the built page fetch the renderer it is going to use along with its own script (default true). */
  preload?: boolean;
}

const ID = 'virtual:recanvas/react-dom-client';
const ENGINE = /[\\/]engine\.production\.js$|[\\/]recanvas[\\/]dist[\\/]engine\.js$/;

export default function recanvas(options: RecanvasPluginOptions = {}): Plugin {
  const { preload = true, bundleReactDom = false, ...settings } = options;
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
      const s = JSON.stringify(settings);
      return `${bundleReactDom ? `import { createRoot, hydrateRoot } from 'react-dom/client';\n` : ''}import { configure } from 'recanvas/client';
configure(${bundleReactDom ? `{ ...${s}, reactDom: { createRoot, hydrateRoot } }` : s});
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
        const { urlParam: u, storageKey: k, renderer = 'auto' } = settings;
        const engine = building && preload && ctx.bundle ? Object.values(ctx.bundle).find(f => f.type === 'chunk' && !f.isEntry && f.moduleIds.some(m => ENGINE.test(m))) : null;
        // (a relative base is relative to the page)
        const href = engine ? `${base === './' || base === '' ? '../'.repeat(ctx.path.replace(/^\//, '').split('/').length - 1) || './' : base}${engine.fileName}` : null;
        if (!u && !k && renderer !== 'dom') return href ? [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href }, injectTo: 'head' }] : undefined;
        // which one is known only when the page runs. In DOM mode the runtime is told to leave the browser's own objects alone.
        const load = href ? `else{var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=${JSON.stringify(href)};document.head.appendChild(l)}` : '';
        const pick = (e: string) => `(${e}).find(function(v){return v==='dom'||v==='canvas'||v==='auto'})`;
        const code = `try{var r=${pick(`[${[u ? `new URLSearchParams(location.search).get(${JSON.stringify(u)})` : '', k ? `localStorage.getItem(${JSON.stringify(k)})` : '', JSON.stringify(renderer)].filter(Boolean).join(',')}]`)};if(r==='dom')window.__recanvasDom=true;${load}}catch(e){}`;
        return [{ tag: 'script', children: `(function(){${code}})()`, injectTo: 'head' }];
      },
    },
  };
}
