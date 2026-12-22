// Working together with react-dom. Apps and libraries import `createPortal`, `flushSync`, `useFormStatus` and the
// resource hints from `react-dom` itself. Portals are plain objects any React renderer understands; the rest go through
// react-dom's internals, which this module connects to the canvas renderer.

import * as ReactDOM from 'react-dom';
import { reconciler, reactDomPriority, resetFormFibre } from './reconciler';
import { CElement } from './dom';

interface Internals {
  p: number;
  d: Record<string, (...a: unknown[]) => unknown>;
}

const attrs = (el: Element, o: Record<string, unknown> | null | undefined, names: Record<string, string>) => {
  for (const k in names) { const v = o?.[k]; if (v != null && v !== false) el.setAttribute(names[k], v === true ? '' : String(v)); }
};
const NAMES = { crossOrigin: 'crossorigin', integrity: 'integrity', nonce: 'nonce', type: 'type', fetchPriority: 'fetchpriority', imageSrcSet: 'imagesrcset', imageSizes: 'imagesizes', referrerPolicy: 'referrerpolicy', media: 'media' };
const seen = new Set<string>();
function hint(tag: 'link' | 'script', key: string, set: Record<string, string>, o?: Record<string, unknown> | null) {
  if (seen.has(key)) return;
  seen.add(key);
  const el = document.createElement(tag);
  for (const k in set) el.setAttribute(k, set[k]);
  attrs(el, o, NAMES);
  document.head.appendChild(el);
}

export function installReactDom() {
  const I = (ReactDOM as unknown as { __DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: Internals }).__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!I?.d) return;
  const d = I.d;
  reactDomPriority.get = () => I.p ?? 0;
  const flush = d.f, reset = d.r;
  d.f = (...a) => { const did = reconciler.flushSyncWork(); return flush?.(...a) || did; };
  d.r = (form, ...a) => (form instanceof CElement ? resetFormFibre(form) : reset?.(form, ...a));
  // (when react-dom/client is loaded too, its own versions of these stay)
  const idle = (k: string, f: (...a: never[]) => void) => { const had = d[k]; if (!had || /^function\s*\w*\(\)\s*\{\s*\}$/.test(String(had))) d[k] = f as (...a: unknown[]) => unknown; };
  idle('D', (href: string) => hint('link', `dns ${href}`, { rel: 'dns-prefetch', href }));
  idle('C', (href: string, crossOrigin: string | null) => hint('link', `pre ${href}`, { rel: 'preconnect', href }, { crossOrigin }));
  idle('L', (href: string, as: string, o: Record<string, unknown>) => hint('link', `load ${as} ${href}`, { rel: 'preload', href, as }, o));
  idle('m', (href: string, o: Record<string, unknown>) => hint('link', `mod ${href}`, { rel: 'modulepreload', href }, o));
  idle('S', (href: string, precedence: string, o: Record<string, unknown>) => hint('link', `css ${href}`, { rel: 'stylesheet', href, 'data-precedence': precedence || 'default' }, o));
  idle('X', (src: string, o: Record<string, unknown>) => hint('script', `js ${src}`, { src, async: '' }, o));
  idle('M', (src: string, o: Record<string, unknown>) => hint('script', `js ${src}`, { src, async: '', type: 'module' }, o));
}
