// Drop-in for `react-dom/client`.
//
// `createRoot` returns at once, as react-dom's does; the renderer it needs (the canvas engine, or react-dom) is loaded
// on demand, so a page only downloads the one it uses. Calls made meanwhile are kept in order.

import type { ReactNode } from 'react';
import type { Root, RootOptions, HydrationOptions, Container } from 'react-dom/client';
import { version as reactVersion } from 'react';
import { chooseRenderer, fellBack, options as settings } from './runtime/config';
import { holdListeners, releaseListeners } from './runtime/listeners';
import { restoreAccessors } from './runtime/nodes';
import type { Engine as EngineModule } from './engine-entry';

export type { Root, RootOptions, HydrationOptions, Container };
export { configure, supportsCanvas, currentRenderer, type RecanvasOptions, type Renderer } from './runtime/config';
export const version: string = reactVersion;

let engine: Promise<EngineModule> | null = null;
let domClient: Promise<typeof import('react-dom/client')> | null = null;
/** Start loading a renderer. */
const loadEngine = () => (engine ??= import('./engine-entry').then(m => m.load()));
const loadDom = () => (domClient ??= import('react-dom/client').then(m => {
  const c = 'createRoot' in m ? m : (m as { default: typeof import('react-dom/client') }).default;
  if (c.createRoot === createRoot) throw new Error("recanvas: 'react-dom/client' is aliased to recanvas inside recanvas too, so there is no DOM renderer. Leave imports from recanvas itself out of the alias.");
  return c;
}));

/** Load the renderer this page will use ahead of `createRoot` (optional). */
export function preload(): void {
  if (chooseRenderer() === 'canvas') void loadEngine(); else if (!settings.reactDom) void loadDom();
}

function deferred(make: () => Promise<Root>): Root {
  let root: Root | null = null;
  let queue: ((r: Root) => void)[] | null = [];
  const run = (f: (r: Root) => void) => { if (root) f(root); else queue?.push(f); };
  make().then(r => { root = r; const q = queue ?? []; queue = null; for (const f of q) f(r); }, (e: unknown) => { queue = null; reportError(e); });
  return { render: (children: ReactNode) => run(r => r.render(children)), unmount: () => run(r => r.unmount()) };
}

const release = () => { releaseListeners(); restoreAccessors(); };
const dom = (container: Container, make: (m: typeof import('react-dom/client')) => Root) => {
  void container;
  release();
  return loadDom().then(make);
};

/** As react-dom's `createRoot`. */
export function createRoot(container: Element | DocumentFragment, options?: RootOptions): Root {
  if (!container || (container.nodeType !== 1 && container.nodeType !== 9 && container.nodeType !== 11)) throw new Error('createRoot(...): Target container is not a DOM element.');
  const viaDom = () => dom(container, m => m.createRoot(container, options));
  if (chooseRenderer() === 'dom') {
    if (!settings.reactDom) return deferred(viaDom);
    release();
    return settings.reactDom.createRoot(container, options);
  }
  return deferred(async () => {
    let m: EngineModule;
    try { m = await loadEngine(); } catch (e) { fellBack(`the canvas renderer did not start: ${(e as Error)?.message ?? e}`); return viaDom(); }
    const no = m.refuses(container);
    if (no) { if (!m.running) { fellBack(no); return viaDom(); } console.warn(`recanvas: a root is rendered to the DOM (${no}).`); return loadDom().then(d => d.createRoot(container, options)); }
    holdListeners();
    return m.createRoot(container as Element, options);
  });
}

/** As react-dom's `hydrateRoot`. In canvas mode there is nothing to hydrate: the server's HTML stays on screen until the
 * first canvas frame replaces it. */
export function hydrateRoot(container: Element | Document, children: ReactNode, options?: HydrationOptions): Root {
  if (chooseRenderer() === 'canvas' && container.nodeType === 1) {
    const root = createRoot(container as Element, options as RootOptions);
    root.render(children);
    return root;
  }
  if (settings.reactDom) { release(); return settings.reactDom.hydrateRoot(container, children, options); }
  return deferred(() => dom(container as Element, m => m.hydrateRoot(container, children, options)));
}

export default { createRoot, hydrateRoot, version };
