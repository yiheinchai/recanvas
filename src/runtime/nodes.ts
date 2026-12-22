// Libraries that want to see past what others have changed keep the browser's own accessors and methods
// (`Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode').get`), usually while they load, and call them on the
// nodes they are given. In canvas mode those are drawn nodes, which the browser's accessors do not know: they answer for themselves.

import { domOnly } from './config';

/** Set by the engine: is this a drawn node? */
export const drawn: { is: ((n: unknown) => boolean) | null } = { is: null };

const undo: (() => void)[] = [];
if (!domOnly && typeof Node === 'function' && typeof Element === 'function') {
  type Any = Record<string, unknown>;
  for (const P of [EventTarget.prototype, Node.prototype, Element.prototype, HTMLElement.prototype]) for (const k of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, k);
    if (!d?.configurable || k === 'constructor' || k === 'addEventListener' || k === 'removeEventListener' || (!d.get && typeof d.value !== 'function')) continue;
    const n: PropertyDescriptor = { ...d };
    if (d.get) {
      const get = d.get, set = d.set;
      n.get = function (this: Any) { return drawn.is?.(this) ? this[k] ?? null : get.call(this); };
      if (set) n.set = function (this: Any, v: unknown) { if (drawn.is?.(this)) this[k] = v; else set.call(this, v); };
    } else {
      const f = d.value as (...a: unknown[]) => unknown;
      n.value = function (this: Any, ...a: unknown[]) { return drawn.is?.(this) ? (this[k] as (...x: unknown[]) => unknown)(...a) : f.apply(this, a); };
    }
    Object.defineProperty(P, k, n);
    undo.push(() => { const now = Object.getOwnPropertyDescriptor(P, k); if (now && (now.get ?? now.value) === (n.get ?? n.value)) Object.defineProperty(P, k, d); });
  }
}
/** The page uses the DOM: put the browser's own back. */
export function restoreAccessors() { for (const f of undo.splice(0)) f(); }
