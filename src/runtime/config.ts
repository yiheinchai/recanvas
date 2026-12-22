// Which renderer a page uses, and the settings of the canvas renderer.

import * as React from 'react';

export type Renderer = 'canvas' | 'dom';

export interface RecanvasOptions {
  /** `'auto'` (default) and `'canvas'` draw to canvas where the browser can and use the DOM otherwise; `'dom'` always uses
   * react-dom. A function is called once, when the first root is created. */
  renderer?: Renderer | 'auto' | (() => Renderer | 'auto' | null | undefined);
  /** Name of a URL parameter that picks the renderer (`?renderer=dom`). Off by default. */
  urlParam?: string;
  /** A localStorage key that remembers the renderer picked with `urlParam`, or set by the app. Off by default. */
  storageKey?: string;
  /** Draw in a worker (default true). A URL starts the worker from that file, for pages whose Content Security Policy does not
   * allow `blob:` workers. Where no worker can run, the page is drawn on the main thread. */
  worker?: boolean | string | URL;
  /** How long the first paint waits for web fonts, in ms (default 300). Later fonts redraw the text they are used in. */
  fontTimeout?: number;
  /** Keep a hidden copy of the page's semantics in the DOM for screen readers and other assistive technology
   * (default true). See "Accessibility" in the README. */
  accessibility?: boolean;
  /** Expose `window.__recanvas`, which the Playwright helpers and the performance harness use. Off by default. */
  testHooks?: boolean;
  /** The app's own `react-dom/client`. DOM mode then uses it at once instead of loading it on demand, so it starts exactly
   * as an app without recanvas does; canvas mode has it in the bundle as well. */
  reactDom?: Pick<typeof import('react-dom/client'), 'createRoot' | 'hydrateRoot'>;
  /** Told when the page falls back to the DOM although canvas was asked for. By default, a console warning. */
  onFallback?: (reason: string) => void;
}

export const options: RecanvasOptions = {};

/** The page's own script already settled on the DOM (see the Vite plugin), before any module ran: then nothing of the
 * browser's is touched, not even until the first root is created. */
export const domOnly = typeof globalThis === 'object' && (globalThis as { __recanvasDom?: boolean }).__recanvasDom === true;
let decided: Renderer | null = null;

/** Set options for the whole page. Call it before the first `createRoot`. */
export function configure(o: RecanvasOptions) {
  if (decided) { console.warn('recanvas: configure() was called after the first root was created and has no effect.'); return; }
  Object.assign(options, o);
}

let missing: string | null | undefined;
/** What the browser (or React) lacks for the canvas renderer, or null. */
export function missingFeature(): string | null {
  if (missing !== undefined) return missing;
  return (missing = check());
}
function check(): string | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'no document';
  if (!/^19\./.test(React.version)) return `React ${React.version} (19 is needed)`;
  if (typeof OffscreenCanvas === 'undefined') return 'OffscreenCanvas';
  if (typeof MutationObserver === 'undefined' || typeof Path2D === 'undefined' || typeof DOMMatrix === 'undefined') return 'canvas APIs';
  if (typeof Element.prototype.attachShadow !== 'function') return 'shadow DOM';
  try {
    const x = new OffscreenCanvas(1, 1).getContext('2d');
    if (!x) return 'a 2D context for OffscreenCanvas';
    if (!('letterSpacing' in x) || !('roundRect' in x)) return 'canvas text and drawing APIs';
    if (!(x.measureText('x').fontBoundingBoxAscent > 0)) return 'font metrics in canvas';
  } catch { return 'OffscreenCanvas'; }
  return null;
}
/** (Lines and boxes are only laid out from left to right.) */
function rightToLeft() { return [document.documentElement, document.body].some(e => e && getComputedStyle(e).direction === 'rtl'); }
/** Can this browser run the canvas renderer? */
export function supportsCanvas(): boolean { return missingFeature() === null; }

const known = (v: unknown): Renderer | 'auto' | null => (v === 'canvas' || v === 'dom' || v === 'auto' ? v : null);

/** The page's renderer. The first call settles it. */
export function chooseRenderer(): Renderer {
  if (decided) return decided;
  let want: Renderer | 'auto' | null = null;
  try {
    if (options.urlParam) {
      want = known(new URLSearchParams(location.search).get(options.urlParam));
      if (want && options.storageKey) localStorage.setItem(options.storageKey, want);
    }
    if (!want && options.storageKey) want = known(localStorage.getItem(options.storageKey));
  } catch { /* storage may be blocked */ }
  if (!want) want = known(typeof options.renderer === 'function' ? options.renderer() : options.renderer) ?? 'auto';
  if (want === 'dom' || domOnly) return (decided = 'dom');
  const lacks = missingFeature() ?? (rightToLeft() ? 'support for right-to-left pages' : null);
  if (lacks) fellBack(`missing ${lacks}`);
  return (decided = lacks ? 'dom' : 'canvas');
}
/** Canvas was chosen but turned out not to be possible. */
export function fellBack(reason: string) {
  decided = 'dom';
  if (options.onFallback) options.onFallback(reason);
  else console.warn(`recanvas: rendering to the DOM instead (${reason}).`);
}
/** The renderer in use, or null before the first root was created. */
export function currentRenderer(): Renderer | null { return decided; }
