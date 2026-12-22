// Listeners on window, document and the page's own elements.
//
// In canvas mode what the user points at is part of the drawn page, so the browser's events all have the same target.
// The engine finds the element that was drawn there and dispatches the event itself. Listeners that apps and libraries
// put on window, document or <html> for these events have to run as part of that dispatch, with the drawn element as the
// target, so they are kept in a registry instead of being given to the browser.
//
// Libraries often add such listeners while they load, before it is known which renderer the page uses. Until then
// every listener is given to the browser as usual and noted; when canvas mode starts, the noted ones move over.

import { domOnly } from './config';
import { drawn } from './nodes';

/** Events the engine dispatches itself. */
export const VIRTUAL_TYPES = new Set([
  'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'gotpointercapture', 'lostpointercapture',
  'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'touchstart', 'touchmove', 'touchend', 'touchcancel',
  'keydown', 'keyup', 'keypress', 'input', 'beforeinput', 'change', 'submit', 'reset', 'invalid', 'select', 'selectstart',
  'focusin', 'focusout', 'wheel', 'paste', 'copy', 'cut', 'compositionstart', 'compositionupdate', 'compositionend',
  'dragstart', 'drag', 'dragend', 'dragenter', 'dragover', 'dragleave', 'drop', 'toggle', 'beforetoggle', 'cancel',
  'animationstart', 'animationend', 'animationiteration', 'animationcancel', 'transitionrun', 'transitionstart', 'transitionend', 'transitioncancel',
]);
/** Events that also exist on window or document themselves; capturing listeners see those of drawn elements too. */
export const DUAL_TYPES = new Set(['focus', 'blur', 'scroll', 'load', 'error', 'close']);

export interface RegListener { type: string; fn: EventListenerOrEventListenerObject; capture: boolean; once: boolean; passive: boolean }
export const registry = new Map<EventTarget, RegListener[]>();

type Add = typeof EventTarget.prototype.addEventListener;
type Remove = typeof EventTarget.prototype.removeEventListener;

const has = typeof window !== 'undefined' && typeof EventTarget === 'function';
let add: Add, remove: Remove;
let mode: 'undecided' | 'canvas' | 'dom' = 'undecided';
/** Element listeners go to the element's drawn counterpart as well (see engine/twins). */
export const twinHook: { of: ((el: EventTarget) => EventTarget | null) | null } = { of: null };

const isRoot = (t: EventTarget) => t === window || t === document || t === document.documentElement;
const captureOf = (o: boolean | EventListenerOptions | undefined) => (typeof o === 'boolean' ? o : !!o?.capture);

function note(t: EventTarget, type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) {
  const capture = captureOf(opts), list = registry.get(t) ?? [];
  if (list.some(l => l.type === type && l.fn === fn && l.capture === capture)) return;
  list.push({ type, fn, capture, once: typeof opts === 'object' && !!opts?.once, passive: typeof opts === 'object' && !!opts?.passive });
  registry.set(t, list);
  const signal = typeof opts === 'object' ? opts?.signal : undefined;
  signal?.addEventListener('abort', () => forget(t, type, fn, capture));
}
function forget(t: EventTarget, type: string, fn: EventListenerOrEventListenerObject, capture: boolean) {
  const list = registry.get(t);
  const i = list ? list.findIndex(l => l.type === type && l.fn === fn && l.capture === capture) : -1;
  if (i >= 0) list!.splice(i, 1);
}
const held = (type: string, capture: boolean) => VIRTUAL_TYPES.has(type) || (capture && DUAL_TYPES.has(type));

function patchedAdd(this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
  const t = this ?? window;
  if (drawn.is?.(t)) { t.addEventListener(type, fn, opts); return; }
  if (fn && mode !== 'dom') {
    if (isRoot(t)) {
      if (held(type, captureOf(opts))) {
        note(t, type, fn, opts);
        if (mode === 'canvas' && VIRTUAL_TYPES.has(type)) return;
      }
    } else if (t === document.body && mode === 'undecided') note(t, type, fn, opts);
    else if (mode === 'canvas') twinHook.of?.(t)?.addEventListener(type, fn, opts);
  }
  add.call(t, type, fn, opts);
}
function patchedRemove(this: EventTarget, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
  const t = this ?? window;
  if (drawn.is?.(t)) { t.removeEventListener(type, fn, opts); return; }
  if (fn && mode !== 'dom') {
    if (isRoot(t) || t === document.body) forget(t, type, fn, captureOf(opts));
    if (mode === 'canvas') twinHook.of?.(t)?.removeEventListener(type, fn, opts);
  }
  remove.call(t, type, fn, opts);
}

if (has && !domOnly) {
  const P = EventTarget.prototype;
  add = P.addEventListener; remove = P.removeEventListener;
  P.addEventListener = patchedAdd as Add;
  P.removeEventListener = patchedRemove as Remove;
}

/** Canvas mode starts: listeners noted so far are taken from the browser. */
export function holdListeners() {
  if (mode !== 'undecided') return;
  mode = 'canvas';
  for (const [t, list] of registry) {
    if (!isRoot(t)) continue;
    for (const l of list) if (VIRTUAL_TYPES.has(l.type)) remove.call(t, l.type, l.fn, { capture: l.capture });
  }
}
/** The page is rendered to the DOM: listeners are the browser's business again. */
export function releaseListeners() {
  if (mode !== 'undecided') return;
  mode = 'dom';
  registry.clear();
  if (EventTarget.prototype.addEventListener === patchedAdd) EventTarget.prototype.addEventListener = add;
  if (EventTarget.prototype.removeEventListener === patchedRemove) EventTarget.prototype.removeEventListener = remove;
}

/** The engine's own listeners. */
export function nativeAdd(t: EventTarget, type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) { add.call(t, type, fn, opts); }
