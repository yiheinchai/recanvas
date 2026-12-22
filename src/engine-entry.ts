// The canvas engine as `createRoot` uses it. Loaded on demand (see client.ts).

import type { ReactNode } from 'react';
import type { Root, RootOptions } from 'react-dom/client';
import { options } from './runtime/config';
import { Engine as DrawEngine } from './engine/engine';
import { Input } from './engine/events';
import { Mirror } from './engine/mirror';
import { installShims } from './engine/shims';
import { createCanvasRoot, reconciler } from './engine/reconciler';
import { installReactDom } from './engine/reactdom';
import { installTestApi } from './engine/testapi';
import { RasterClient } from './engine/raster/client';
import { addContainer, contentAround, linkPage, removeContainer, syncTwins } from './engine/twins';

export interface Engine {
  /** Why this container cannot be drawn, or null. */
  refuses(container: Element | DocumentFragment | Document): string | null;
  readonly running: boolean;
  createRoot(container: Element, options?: RootOptions): Root;
}

let eng: DrawEngine | null = null;
let raster: RasterClient | null = null;

function start(): DrawEngine {
  if (eng) return eng;
  linkPage();
  eng = new DrawEngine(raster);
  installShims(eng);
  installReactDom();
  const input = new Input(eng);
  if (options.accessibility !== false) input.mirror = new Mirror(eng, input);
  if (options.testHooks) installTestApi(eng, input, reconciler);
  return eng;
}

/** Get ready to draw: the worker is started before anything waits for it. */
export async function load(): Promise<Engine> {
  if (options.worker !== false) raster = await RasterClient.create(options.worker).catch(() => null);
  return {
    refuses(container) {
      if (container.nodeType === 9) return 'the root container is the document';
      if (container.nodeType !== 1) return 'the root container is not an element';
      if (container === document.documentElement || container === document.body) return container === document.body && !eng ? null : 'the root container is <html>';
      if (!container.isConnected) return 'the root container is not in the page';
      syncTwins();
      return contentAround(container as Element);
    },
    get running() { return !!eng; },
    createRoot(container, o) {
      const e = start();
      const root = createCanvasRoot(addContainer(container), o);
      e.addRoot(container);
      return {
        render(children: ReactNode) { root.render(children); e.start(); },
        unmount() { root.unmount(); reconciler.flushSyncWork(); e.removeRoot(container); removeContainer(container); },
      };
    },
  };
}
