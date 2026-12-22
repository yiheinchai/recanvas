// Input: native events on the window → hit testing → virtual dispatch (window/document listeners,
// virtual-node listeners and React props), default actions, focus, hover/active, text editing via a proxy.

import { CElement, CNode, CText, cdoc, ELEMENT_NODE, TEXT_NODE, pointerHooks, eventHooks, editHooks, topLayer, mirrorHooks } from './dom';
import { elementsOf, failing, formDataOf, isDisabled, messageOf, validityOf, willValidate } from './forms';
import type { Mirror } from './mirror';
import { matchState, isTextField } from './css/selector';
import { registry, nativeAdd, VIRTUAL_TYPES, type RegListener } from '../runtime/listeners';
import { originOf, realActive, viewHost, viewRoot } from './host';
import { realOf, twinOf } from './twins';
import type { Engine } from './engine';
import { reconciler, withPriority, eventPriorityOf, startFormAction } from './reconciler';
import { measure } from './layout/text';
import { wrapTextareaLines } from './paint/paint';
import { fontString, metrics, lineHeightPx } from './layout/text';

// ---------------- React prop mapping ----------------

const REACT_PROPS: Record<string, string> = {
  click: 'Click', dblclick: 'DoubleClick', contextmenu: 'ContextMenu', auxclick: 'AuxClick',
  mousedown: 'MouseDown', mouseup: 'MouseUp', mousemove: 'MouseMove', mouseover: 'MouseOver', mouseout: 'MouseOut',
  pointerdown: 'PointerDown', pointerup: 'PointerUp', pointermove: 'PointerMove', pointercancel: 'PointerCancel', pointerover: 'PointerOver', pointerout: 'PointerOut',
  gotpointercapture: 'GotPointerCapture', lostpointercapture: 'LostPointerCapture',
  touchstart: 'TouchStart', touchmove: 'TouchMove', touchend: 'TouchEnd', touchcancel: 'TouchCancel',
  keydown: 'KeyDown', keyup: 'KeyUp', keypress: 'KeyPress',
  focusin: 'Focus', focusout: 'Blur', input: 'Input', change: 'Change', beforeinput: 'BeforeInput', submit: 'Submit', reset: 'Reset',
  wheel: 'Wheel', paste: 'Paste', copy: 'Copy', cut: 'Cut', select: 'Select',
  compositionstart: 'CompositionStart', compositionupdate: 'CompositionUpdate', compositionend: 'CompositionEnd',
  dragstart: 'DragStart', drag: 'Drag', dragend: 'DragEnd', dragenter: 'DragEnter', dragover: 'DragOver', dragleave: 'DragLeave', drop: 'Drop',
  animationstart: 'AnimationStart', animationend: 'AnimationEnd', animationiteration: 'AnimationIteration', transitionend: 'TransitionEnd',
  transitionrun: 'TransitionRun', transitionstart: 'TransitionStart', transitioncancel: 'TransitionCancel',
};
// target-only in React
const REACT_NONBUBBLING: Record<string, string> = { scroll: 'Scroll', load: 'Load', error: 'Error', toggle: 'Toggle', beforetoggle: 'BeforeToggle', scrollend: 'ScrollEnd', close: 'Close', cancel: 'Cancel', invalid: 'Invalid' };

type Fiber = { tag: number; stateNode: unknown; return: Fiber | null };

/** Host components along the React tree (crosses portals like React DOM). */
function reactPath(el: CElement): CElement[] {
  const out: CElement[] = [];
  let f = (el as CElement & { _fiber?: Fiber })._fiber ?? null;
  if (!f) { for (let n: CElement | null = el; n; n = n.parentNode) out.push(n); return out; }
  // (nothing bubbles out of what is not on the page any more)
  for (; f; f = f.return) if (f.tag === 5 && f.stateNode instanceof CElement) out.push(f.stateNode);
  return out;
}

// ---------------- the virtual event object ----------------

export class VEvent {
  type: string;
  /** The element it happened on. (For the page itself, the real <body> or <html>, as code compares it with those.) */
  private _target: CNode | null = null;
  get target(): CNode | null { const t = this._target; return (t === cdoc.body ? document.body : t === cdoc.documentElement ? document.documentElement : t) as CNode | null; }
  set target(t: CNode | null) { this._target = t; }
  currentTarget: unknown = null;
  get srcElement() { return this.target; }
  eventPhase = 0;
  bubbles: boolean;
  cancelable: boolean;
  composed = true;
  defaultPrevented = false;
  isTrusted: boolean;
  timeStamp: number;
  /** Itself: it has the fields and methods of the browser's event, with the drawn element as its target. */
  nativeEvent: VEvent;
  _stopped = false; _stopImmediate = false;
  relatedTarget: CNode | null = null;
  [k: string]: unknown;
  constructor(type: string, native: Event | null, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = (init.bubbles as boolean) ?? true;
    this.cancelable = (init.cancelable as boolean) ?? true;
    this.isTrusted = native?.isTrusted ?? false;
    this.timeStamp = native?.timeStamp ?? performance.now();
    this.nativeEvent = this;
    this._native = native;
    if (native) {
      for (const k of NATIVE_FIELDS) { const v = (native as unknown as Record<string, unknown>)[k]; if (v !== undefined) this[k] = v; }
    }
    for (const k of Object.keys(init)) if (k !== 'bubbles' && k !== 'cancelable') this[k] = init[k];
  }
  get cancelBubble() { return this._stopped; }
  set cancelBubble(v: boolean) { if (v) this.stopPropagation(); }
  get returnValue() { return !this.defaultPrevented; }
  preventDefault() {
    if (!this.cancelable) return;
    this.defaultPrevented = true;
    const n = this._native as Event | null;
    if (n && n.cancelable) n.preventDefault();
  }
  stopPropagation() { this._stopped = true; (this._native as Event | null)?.stopPropagation?.(); }
  stopImmediatePropagation() { this._stopped = true; this._stopImmediate = true; (this._native as Event | null)?.stopImmediatePropagation?.(); }
  isDefaultPrevented() { return this.defaultPrevented; }
  isPropagationStopped() { return this._stopped; }
  persist() { /* React 16 compat */ }
  composedPath() { const p: unknown[] = []; for (let n = this._target; n; n = n.parentNode) p.push(n === cdoc.body ? document.body : n === cdoc.documentElement ? document.documentElement : n); p.push(document, window); return p; }
  getModifierState(k: string) { return (this._native as KeyboardEvent | null)?.getModifierState?.(k) ?? false; }
  getCoalescedEvents() { return (this._native as PointerEvent | null)?.getCoalescedEvents?.() ?? []; }
  getPredictedEvents() { return (this._native as PointerEvent | null)?.getPredictedEvents?.() ?? []; }
  get view() { return window; }
}
const NATIVE_FIELDS = ['clientX', 'clientY', 'pageX', 'pageY', 'screenX', 'screenY', 'x', 'y', 'movementX', 'movementY', 'button', 'buttons', 'detail',
  'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'key', 'code', 'keyCode', 'which', 'charCode', 'repeat', 'location', 'isComposing',
  'pointerId', 'pointerType', 'isPrimary', 'width', 'height', 'pressure', 'tangentialPressure', 'tiltX', 'tiltY', 'twist',
  'deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'wheelDelta', 'wheelDeltaX', 'wheelDeltaY', 'data', 'inputType', 'dataTransfer', 'clipboardData', 'scale', 'rotation',
  'submitter', 'oldState', 'newState', 'source', 'animationName', 'propertyName', 'elapsedTime', 'pseudoElement', 'persisted', 'command'];

// ---------------- dispatcher ----------------

function callListener(l: RegListener | { fn: EventListenerOrEventListenerObject }, thisArg: unknown, ev: VEvent) {
  try {
    if (typeof l.fn === 'function') l.fn.call(thisArg, ev as unknown as Event);
    else l.fn.handleEvent(ev as unknown as Event);
  } catch (err) { setTimeout(() => { throw err; }); }
}

function invokeRegistry(t: EventTarget, ev: VEvent, capture: boolean) {
  const list = registry.get(t);
  if (!list) return;
  ev.currentTarget = t;
  ev.eventPhase = capture ? 1 : 3;
  for (const l of [...list]) {
    if (l.type !== ev.type || l.capture !== capture) continue;
    if (l.once) { const i = list.indexOf(l); if (i >= 0) list.splice(i, 1); }
    callListener(l, t, ev);
    if (ev._stopImmediate) return;
  }
}

/** Listeners held back from the browser, called for a browser event that has nothing to do with the drawn page. */
function invokeNative(e: Event, capture: boolean) {
  const order = [window, document, document.documentElement];
  for (const t of capture ? order : order.reverse()) {
    for (const l of [...registry.get(t) ?? []]) {
      if (l.type !== e.type || l.capture !== capture) continue;
      if (l.once) { const list = registry.get(t)!, i = list.indexOf(l); if (i >= 0) list.splice(i, 1); }
      try { if (typeof l.fn === 'function') l.fn.call(t, e); else l.fn.handleEvent(e); } catch (err) { setTimeout(() => { throw err; }); }
    }
  }
}

/** Events sent on to real elements: the engine's own window listeners leave them alone. */
const replayed = new WeakSet<Event>();
/** A drawn copy of a real element: the element's own listeners get an event like this one. */
function invokeReal(real: Element, ev: VEvent) {
  const n = ev._native as (Event & Record<string, unknown>) | null;
  const C = (n?.constructor ?? Event) as new (t: string, i: object) => Event;
  const init: Record<string, unknown> = { bubbles: false, cancelable: ev.cancelable, composed: false };
  for (const k of NATIVE_FIELDS) if (ev[k] !== undefined) init[k] = ev[k];
  let c: Event;
  try { c = new C(ev.type, init); } catch { c = new Event(ev.type, init); }
  replayed.add(c);
  if (!real.dispatchEvent(c)) ev.preventDefault();
}

function invokeNode(n: CNode, ev: VEvent, phase: 1 | 2 | 3) {
  if (n === cdoc.documentElement && phase !== 2) { invokeRegistry(document.documentElement, ev, phase === 1); if (ev._stopImmediate) return; }
  if (phase !== 1) { const r = realOf(n); if (r && r !== document.body && r !== document.documentElement) invokeReal(r, ev); }
  if (!n.listeners) return;
  ev.currentTarget = n;
  ev.eventPhase = phase;
  for (const l of [...n.listeners]) {
    if (l.type !== ev.type) continue;
    if (phase !== 2 && l.capture !== (phase === 1)) continue;
    if (l.once) n.removeEventListener(l.type, l.fn, { capture: l.capture });
    callListener(l, n, ev);
    if (ev._stopImmediate) return;
  }
}

/** Handlers React does not call on a disabled control. */
const MOUSE_PROP = /^on(Click|DoubleClick|MouseDown|MouseMove|MouseUp|MouseEnter)(Capture)?$/;
const CONTROL = /^(button|input|select|textarea)$/;
function disabledAround(n: CNode): CElement | null {
  for (let e = (n.nodeType === ELEMENT_NODE ? n : n.parentNode) as CElement | null; e; e = e.parentNode) if (CONTROL.test(e.localName)) return isDisabled(e) ? e : null;
  return null;
}

function invokeReact(el: CElement, ev: VEvent, prop: string) {
  const h = el.props?.[prop];
  if (typeof h !== 'function') return;
  if (el.hasAttribute('disabled') && MOUSE_PROP.test(prop) && CONTROL.test(el.localName)) return;
  ev.currentTarget = el;
  try { (h as (e: unknown) => void)(ev); } catch (err) { setTimeout(() => { throw err; }); }
}

/** Full dispatch: window/doc capture → React capture → node capture → target → node bubble → React bubble → doc/window bubble. */
export function dispatch(target: CNode, ev: VEvent, opts: { reactName?: string | null; reactBubbles?: boolean } = {}) {
  ev.target = target;
  const path: CNode[] = [];
  // (<html> may be linked to its document while a selector engine walks the tree: the path stops there)
  for (let n: CNode | null = target; n; n = n === cdoc.documentElement ? null : n.parentNode) path.push(n);
  const connected = path[path.length - 1] === cdoc.documentElement;
  const rname = opts.reactName !== undefined ? opts.reactName : (REACT_PROPS[ev.type] ?? null);
  const nonBubblingReact = REACT_NONBUBBLING[ev.type];
  const el = target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode;
  const rpath = el ? reactPath(el) : [];
  const stopped = () => ev._stopped;
  const run = () => {
    if (connected) { invokeRegistry(window, ev, true); if (stopped()) return; invokeRegistry(document, ev, true); if (stopped()) return; }
    const cname = rname ?? nonBubblingReact;
    if (cname) {
      for (let i = rpath.length - 1; i >= 0; i--) { invokeReact(rpath[i], ev, `on${cname}Capture`); if (stopped()) return; }
    }
    for (let i = path.length - 1; i > 0; i--) { invokeNode(path[i], ev, 1); if (stopped()) return; }
    invokeNode(path[0], ev, 2); if (stopped()) return;
    if (ev.bubbles) for (let i = 1; i < path.length; i++) { invokeNode(path[i], ev, 3); if (stopped()) return; }
    if (rname && (ev.bubbles || opts.reactBubbles)) {
      for (const e of rpath) { invokeReact(e, ev, `on${rname}`); if (stopped()) return; }
    } else if (nonBubblingReact && el) invokeReact(el, ev, `on${nonBubblingReact}`);
    else if (rname && el) invokeReact(el, ev, `on${rname}`);
    if (stopped()) return;
    if (connected && ev.bubbles) { invokeRegistry(document, ev, false); if (stopped()) return; invokeRegistry(window, ev, false); }
  };
  withPriority(eventPriorityOf(ev.type), run);
  ev.currentTarget = null; ev.eventPhase = 0;
  return !ev.defaultPrevented;
}

// ---------------- the input controller ----------------

/** A form control: whether the person changed its value (`_dirty`) and left it (`_touched`), its value when it got focus and the
 * last one React saw. */
type Control = CElement & { _dirty?: boolean; _touched?: boolean; _atFocus?: string; _tracked?: string };

interface TouchTrack { target: CNode; scroller: CElement | null; lastX: number; lastY: number; startX: number; startY: number; mode: 'undecided' | 'inner' | 'native' | 'blocked'; vx: number; vy: number; t: number }

export class Input {
  eng: Engine;
  /** Takes the keystrokes for the focused text field: `area`, or `secret` for passwords. */
  proxy: HTMLTextAreaElement;
  private area: HTMLTextAreaElement;
  private secret: HTMLInputElement;
  mirror: Mirror | null = null;
  proxyFor: CElement | null = null;
  lastPointer: { x: number; y: number; type: string } | null = null;
  downTarget = new Map<number, CNode>();
  capture = new Map<number, CElement>();
  touches = new Map<number, TouchTrack>();
  hoverTarget: CElement | null = null;
  keyboardFocus = false;
  lastClickTime = 0;
  selectOverlay: { el: CElement; x: number; y: number; w: number; itemH: number; hover: number } | null = null;
  suppressNativeBlur = false;
  composing = false;

  constructor(eng: Engine) {
    this.eng = eng;
    const make = <T extends HTMLElement>(p: T): T => {
      p.setAttribute('aria-hidden', 'true');
      p.setAttribute('autocomplete', 'off');
      p.tabIndex = -1;
      p.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;transform-origin:0 0;padding:0;border:0;margin:0;resize:none;overflow:hidden;font-size:16px;line-height:1;color:transparent;background:transparent;caret-color:transparent;pointer-events:none;z-index:-1;white-space:pre;outline:none';
      viewRoot().appendChild(p);
      return p;
    };
    this.proxy = this.area = make(document.createElement('textarea'));
    // (so that the browser, its keyboard and screen readers treat a password as one)
    this.secret = document.createElement('input'); this.secret.type = 'password'; make(this.secret);
    eng.dispatchSimple = (el, type, bubbles) => this.simple(el, type, { bubbles });
    eng.fireEvent = (el, type, init) => { this.simple(el, type, { bubbles: true, ...init }); };
    eng.focusImpl = (el, opts) => this.setFocus(el, opts);
    eng.clickImpl = el => this.synthClick(el);
    eventHooks.dispatch = (t, e) => {
      // a selector engine may have linked <html> to its document while it walks the tree: undo that for the
      // duration, since handlers, React and layout run inside this call
      const html = cdoc.documentElement as CNode & { parentNode: CNode | null };
      const linked = html.parentNode;
      html.parentNode = null;
      try {
        const ev = new VEvent(e.type, e, { bubbles: e.bubbles, cancelable: e.cancelable });
        ev.isTrusted = false;
        if (e.type === 'click' && t.nodeType === ELEMENT_NODE) this.clickWithDefaults(t as CElement, ev, e);
        else if ((e.type === 'input' || e.type === 'change') && t.nodeType === ELEMENT_NODE) this.syntheticInput(t as CElement, ev);
        else dispatch(t, ev);
        this.flush();
        this.afterEvent();
        return !ev.defaultPrevented;
      } finally { html.parentNode = linked; }
    };
    eng.onFocusLost = () => { this.deactivateProxy(); this.mirror?.focusMoved(); };
    pointerHooks.capture = (el, id) => { this.capture.set(id, el); this.simple(el, 'gotpointercapture', { bubbles: true, pointerId: id }); };
    pointerHooks.release = (el, id) => { if (this.capture.get(id) === el) { this.capture.delete(id); this.simple(el, 'lostpointercapture', { bubbles: true, pointerId: id }); } };
    pointerHooks.has = (el, id) => this.capture.get(id) === el;
    editHooks.submit = (form, submitter, asUser) => { if (asUser) this.submit(form, submitter); else this.navigate(form, submitter); };
    editHooks.report = el => this.report(el);
    editHooks.picker = el => this.picker(el);
    editHooks.topLayer = (el, on) => this.topLayerChanged(el, on);
    this.install();
    eng.overlays.push(ctx => { if (!this.selectOverlay) return false; this.paintSelectOverlay(ctx); return true; });
    eng.beforePaint.push(() => {});
  }
  /** Caret blink: a timer only while a text field has focus, repainting just the field. */
  private blinkTimer = 0;
  private blink() {
    if (this.blinkTimer) return;
    this.blinkTimer = setInterval(() => {
      const el = this.proxyFor;
      if (!el) { clearInterval(this.blinkTimer); this.blinkTimer = 0; return; }
      this.eng.caretOn = !this.eng.caretOn;
      this.eng.damageElement(el);
    }, 530) as unknown as number;
  }

  simple(el: CNode, type: string, init: Record<string, unknown> = {}) {
    const ev = new VEvent(type, null, { bubbles: false, cancelable: false, ...init });
    dispatch(el, ev);
    return ev;
  }

  // ---------------- native wiring ----------------
  install() {
    const w = window;
    const on = (type: string, fn: (e: Event) => void, opts: AddEventListenerOptions = { capture: true, passive: false }) => nativeAdd(w, type, ((e: Event) => { if (!replayed.has(e)) fn(e); }) as EventListener, opts);
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) on(t, e => { if (!this.fromMirror(e)) this.onPointer(e as PointerEvent); });
    for (const t of ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'contextmenu', 'auxclick']) on(t, e => { if (!this.fromMirror(e)) this.onMouse(e as MouseEvent); });
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) on(t, e => { if (!this.fromMirror(e)) this.onTouch(e as TouchEvent); });
    on('wheel', e => this.onWheel(e as WheelEvent));
    for (const t of ['keydown', 'keyup', 'keypress']) on(t, e => this.onKey(e as KeyboardEvent));
    on('input', e => this.onProxyInput(e as InputEvent));
    on('beforeinput', e => this.onBeforeInput(e as InputEvent));
    for (const t of ['compositionstart', 'compositionupdate', 'compositionend']) on(t, e => this.onComposition(e as CompositionEvent));
    for (const t of ['paste', 'copy', 'cut']) on(t, e => this.onClipboard(e as ClipboardEvent));
    nativeAdd(document, 'selectionchange', () => this.syncSelectionFromProxy());
    // (a value or caret set by the page, which may be long after the key: the next key is typed into the real field)
    editHooks.selectionChanged = el => { if (el === this.proxyFor) this.syncProxyFromEl(); };
    // WebKit turns a tap into mouse events and a click only over an element that listens for them itself (as iOS
    // Safari does); the handlers above sit on the window, so the surface gets an empty listener of its own
    const listen = () => nativeAdd(this.eng.surface, 'click', () => {}, { passive: true });
    listen();
    this.eng.onNewSurface = listen;
    // events of real elements shown beside or over the drawn page reach window and document listeners unchanged
    for (const type of VIRTUAL_TYPES) for (const capture of [true, false]) nativeAdd(w, type, e => { if (!replayed.has(e) && !this.isOurs(e)) invokeNative(e, capture); }, { capture, passive: false });
    on('focusout', e => { if (originOf(e) === this.proxy && !this.suppressNativeBlur) this.onProxyBlur(); });
    on('scroll', () => { if (this.lastPointer?.type === 'mouse') this.updateHover(this.lastPointer.x, this.lastPointer.y, null); this.positionProxy(); }, { capture: true, passive: true });
    on('blur', e => { if (e.target === window) { /* window lost focus: keep virtual focus */ } }, { capture: false });
  }

  /** Assistive technology pressed something in the accessibility copy: press what it stands for. */
  private fromMirror(e: Event): boolean {
    const el = this.mirror?.target(e);
    if (!el) return false;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type === 'click' && !isDisabled(el)) { if (this.eng.isFocusable(el)) this.setFocus(el, { preventScroll: true }); el.click(); }
    return true;
  }
  /** Assistive technology gave a control a value. */
  setByUser(el: CElement, v: string) {
    if (isDisabled(el) || el.readOnly) return;
    el.value = v;
    this.commitValue(el, 'input'); this.commitValue(el, 'change');
  }

  /** Did it happen on the drawn page (or on nothing in particular), rather than on a real element of someone else's? */
  isOurs(e: Event): boolean {
    const t = originOf(e) as Node | null;
    if (!t || t === window as unknown || t === document || t === document.body || t === document.documentElement) return true;
    const host = viewHost();
    if (e.target === host) return true;
    return !!twinOf(t);
  }

  hit(x: number, y: number): CNode {
    if (this.selectOverlay) return cdoc.body;
    const h = this.eng.hitTest(x, y);
    return h?.el ?? cdoc.body;
  }

  // ---------------- hover / active ----------------
  updateHover(x: number, y: number, native: MouseEvent | PointerEvent | null, target?: CNode) {
    const t = (target ?? this.hit(x, y)) as CElement;
    const el = t.nodeType === ELEMENT_NODE ? t : (t as CNode).parentNode!;
    if (el === this.hoverTarget) return;
    const prev = this.hoverTarget;
    this.hoverTarget = el;
    const chain = new Set<CElement>();
    for (let n: CElement | null = el; n; n = n.parentNode) chain.add(n);
    const old = matchState.hover;
    const left: CElement[] = [], entered: CElement[] = [];
    for (const o of old) if (!chain.has(o)) left.push(o);
    for (const n of chain) if (!old.has(n)) entered.push(n);
    matchState.hover = chain;
    for (const e of [...left, ...entered]) this.eng.invalidateState(e);
    // over/out + enter/leave
    const base = native ? { clientX: native.clientX, clientY: native.clientY } : { clientX: x, clientY: y };
    const isPtr = !native || 'pointerId' in (native as object);
    const types = isPtr ? [['pointerout', 'pointerleave', 'pointerover', 'pointerenter'], ['mouseout', 'mouseleave', 'mouseover', 'mouseenter']] : [['mouseout', 'mouseleave', 'mouseover', 'mouseenter']];
    for (const [out, leave, over, enter] of types) {
      if (prev && prev.isConnected) this.fire(prev, out, native, { relatedTarget: el, ...base });
      for (const l of left) if (l.isConnected || l === prev) this.fireEnterLeave(l, leave, native, el, base);
      this.fire(el, over, native, { relatedTarget: prev, ...base });
      for (let i = entered.length - 1; i >= 0; i--) this.fireEnterLeave(entered[i], enter, native, prev, base);
    }
    // cursor
    const cs = el.computed;
    let cur = cs?.cursor ?? 'auto';
    if (cur === 'auto') cur = isTextField(el) ? 'text' : 'default';
    if (this.eng.surface.style.cursor !== cur) this.eng.surface.style.cursor = cur;
  }
  fireEnterLeave(el: CElement, type: string, native: Event | null, related: CNode | null, base: Record<string, unknown>) {
    const ev = new VEvent(type, native, { bubbles: false, cancelable: false, relatedTarget: related, ...base });
    const name = type === 'mouseenter' ? 'MouseEnter' : type === 'mouseleave' ? 'MouseLeave' : type === 'pointerenter' ? 'PointerEnter' : 'PointerLeave';
    ev.target = el;
    invokeNode(el, ev, 2);
    invokeReact(el, ev, `on${name}`);
  }
  fire(target: CNode, type: string, native: Event | null, init: Record<string, unknown> = {}): VEvent {
    const ev = new VEvent(type, native, init);
    if (native && (type !== native.type)) { ev.cancelable = ['mousedown', 'mouseup', 'click', 'contextmenu', 'dblclick'].includes(type) ? true : ev.cancelable; }
    if (native && type !== native.type) ev._native = null; // derived events don't control the native one
    dispatch(target, ev);
    return ev;
  }
  setActive(el: CElement | null) {
    const chain = new Set<CElement>();
    for (let n = el; n; n = n.parentNode) chain.add(n);
    for (const o of matchState.active) if (!chain.has(o)) this.eng.invalidateState(o);
    for (const n of chain) if (!matchState.active.has(n)) this.eng.invalidateState(n);
    matchState.active = chain;
  }

  flush() {
    try { reconciler.flushSyncWork(); } catch (e) { console.error(e); }
  }

  // ---------------- pointer ----------------
  onPointer(e: PointerEvent) {
    if (!this.isOurs(e)) return;
    const x = e.clientX, y = e.clientY;
    this.lastPointer = { x, y, type: e.pointerType };
    let target: CNode;
    const cap = this.capture.get(e.pointerId);
    if (cap && cap.isConnected) target = cap;
    else target = this.hit(x, y);
    if (e.type === 'pointermove' && e.pointerType === 'mouse') this.updateHover(x, y, e, cap ?? undefined);
    if (e.type === 'pointerdown') {
      if (this.selectOverlay) return;
      this.hideBubble();
      this.closePopovers(target);
      this.downTarget.set(e.pointerId, target);
      if (e.pointerType !== 'mouse') this.dragRange(target, x, true);
      if (e.button === 0 || e.pointerType !== 'mouse') this.setActive(target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode);
      if (e.pointerType === 'mouse') this.updateHover(x, y, e);
    }
    if (e.type === 'pointermove' && this.slider) this.dragRange(target, x, false);
    if (e.type === 'pointerup' || e.type === 'pointercancel') this.endRange();
    const ev = new VEvent(e.type, e, {});
    if (e.type === 'pointerenter' || e.type === 'pointerleave') return;
    dispatch(target, ev);
    if (e.type === 'pointerup' || e.type === 'pointercancel') {
      this.setActive(null);
      const c = this.capture.get(e.pointerId);
      if (c) { this.capture.delete(e.pointerId); this.simple(c, 'lostpointercapture', { bubbles: true, pointerId: e.pointerId }); }
      if (e.pointerType !== 'mouse') {
        // touch: no hover remains in a way that matters for (hover:hover) media
      }
    }
    this.flush();
    this.afterEvent();
  }

  onMouse(e: MouseEvent) {
    if (!this.isOurs(e)) return;
    const x = e.clientX, y = e.clientY;
    if (this.selectOverlay && (e.type === 'mousedown' || e.type === 'click' || e.type === 'mouseup' || e.type === 'mousemove')) { this.handleOverlayMouse(e); return; }
    let target: CNode = this.hit(x, y);
    const cap = this.capture.get(1);
    if (cap && cap.isConnected && (e.type === 'mousemove' || e.type === 'mouseup')) target = cap;
    if (e.type === 'mousemove') {
      this.lastPointer = { x, y, type: this.lastPointer?.type === 'touch' ? 'touch' : 'mouse' };
      this.updateHover(x, y, e);
    }
    if (e.type === 'mousedown') {
      this.updateHover(x, y, e);
      this.downTarget.set(-1 - e.button, target);
      // prevent native focus changes/selection: the renderer owns focus
      if (e.cancelable && !(this.proxyFor && this.isInside(target, this.proxyFor))) e.preventDefault();
    }
    if (e.type === 'click' || e.type === 'auxclick' || e.type === 'dblclick') {
      const d = this.downTarget.get(-1 - e.button);
      if (d) target = commonAncestor(d, target) ?? target;
    }
    if (e.type === 'mousedown') this.dragRange(target, x, true);
    // (a disabled control gets no mouse events)
    if (/^(mousedown|mouseup|click|dblclick)$/.test(e.type) && disabledAround(target)) { if (e.type === 'mousedown') this.closePopovers(target); this.flush(); return; }
    const ev = new VEvent(e.type, e, {});
    this.addOffset(ev, target, x, y);
    if (e.type === 'click' && target.nodeType === ELEMENT_NODE) this.clickWithDefaults(target as CElement, ev, e);
    else {
      dispatch(target, ev);
      if (e.type === 'mousedown') this.keyScroller = this.innerScroller(target);
      if (!ev.defaultPrevented) this.defaultAction(ev, target, e);
    }
    this.flush();
    this.afterEvent();
  }

  addOffset(ev: VEvent, target: CNode, x: number, y: number) {
    const el = target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode;
    if (!el) return;
    const r = this.eng.rectOf(el);
    if (r) { ev.offsetX = x - r.x - (el.box?.bl ?? 0); ev.offsetY = y - r.y - (el.box?.bt ?? 0); }
  }

  isInside(n: CNode, anc: CNode) { return anc.contains(n); }

  defaultAction(ev: VEvent, target: CNode, native: Event) {
    const el = target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode;
    if (!el) return;
    switch (ev.type) {
      case 'auxclick': {
        const a = el.closest('a[href]');
        if (a && (native as MouseEvent).button === 1) this.follow(a, native as MouseEvent);
        break;
      }
      case 'mousedown': {
        if ((native as MouseEvent).button !== 0) return;
        // focus the nearest focusable ancestor, else blur
        let f: CElement | null = el;
        while (f && !this.eng.isFocusable(f)) f = f.parentNode;
        // clicking a label focuses its control via the click; keep focus otherwise
        if (f) { if (f !== this.eng.focusEl) this.setFocus(f, { preventScroll: true }, false); if (isTextField(f)) this.placeCaret(f, (native as MouseEvent).clientX, (native as MouseEvent).clientY); }
        else if (this.eng.focusEl) this.setFocus(null);
        break;
      }
    }
  }

  // ---------------- click & activation ----------------
  clickWithDefaults(target: CElement, ev: VEvent, native: Event | null) {
    // pre-activation for checkbox/radio
    const act = this.activationTarget(target);
    let restore: (() => void) | null = null;
    if (act && act.localName === 'input' && (act.type === 'checkbox' || act.type === 'radio') && !isDisabled(act)) {
      const was = act.checked, some = act.indeterminate;
      const prevRadio = act.type === 'radio' ? this.checkedRadio(act) : null;
      if (act.type === 'checkbox') { act.checked = !was; act.indeterminate = false; } else act.checked = true;
      if (act.type === 'radio' && was) { dispatch(target, ev); return; }
      restore = () => { act.checked = was; act.indeterminate = some; if (prevRadio) prevRadio.checked = true; };
    }
    dispatch(target, ev);
    if (ev.defaultPrevented) { restore?.(); return; }
    if (!act) return;
    if (isDisabled(act)) return;
    this.activate(act, target, native);
  }
  checkedRadio(r: CElement): CElement | null {
    if (!r.name) return null;
    const scope = r.form ?? cdoc.documentElement;
    for (const x of scope.querySelectorAll('input[type="radio"]')) if (x.name === r.name && x.checked) return x;
    return null;
  }
  /** Element whose activation behaviour runs for a click on `t`. */
  activationTarget(t: CElement): CElement | null {
    for (let n: CElement | null = t; n; n = n.parentNode) {
      const ln = n.localName;
      if (ln === 'a' && n.hasAttribute('href')) return n;
      if (ln === 'button' || (ln === 'input' && /^(checkbox|radio|submit|reset|button|image|file|color)$/.test(n.type))) return n;
      if (ln === 'summary' && n.parentNode?.localName === 'details' && n.parentNode.querySelector('summary') === n) return n;
      if (ln === 'label') return n;
      if (ln === 'select' || ln === 'input' || ln === 'textarea') return n;
    }
    return null;
  }
  activate(act: CElement, target: CElement, native: Event | null) {
    const ln = act.localName;
    if (ln === 'input' && (act.type === 'checkbox' || act.type === 'radio')) {
      (act as Control)._touched = true;
      this.simple(act, 'input', { bubbles: true });
      this.simple(act, 'change', { bubbles: true });
      // React onChange for checkboxes
      this.flush();
      const p = act.props;
      if (p && p.checked != null && act.checked !== !!p.checked) act.checked = !!p.checked;
      return;
    }
    if (ln === 'label') {
      const ctrl = this.labelControl(act);
      if (ctrl && !ctrl.contains(target) && ctrl !== target) {
        if (isTextField(ctrl) || ctrl.localName === 'select') { this.setFocus(ctrl); return; }
        this.synthClick(ctrl);
        if (this.eng.isFocusable(ctrl)) this.setFocus(ctrl, { preventScroll: true });
      }
      return;
    }
    if (ln === 'a') { this.follow(act, native as MouseEvent | null); return; }
    if (ln === 'summary') {
      const d = act.parentNode!;
      if (d.hasAttribute('open')) d.removeAttribute('open'); else d.setAttribute('open', '');
      queueMicrotask(() => this.simple(d, 'toggle', { bubbles: false }));
      return;
    }
    if (ln === 'select') { this.openSelect(act); return; }
    if (ln === 'input' && /^(file|color)$/.test(act.type)) { this.picker(act); return; }
    if (ln === 'input' && /^(date|time|month|week|datetime-local)$/.test(act.type)) { if (this.onPickerIcon(act)) this.picker(act); return; }
    if (ln === 'button' || ln === 'input') this.popoverButton(act);
    if ((ln === 'button' && act.type === 'submit') || (ln === 'input' && act.type === 'submit')) {
      const form = act.form;
      if (form) this.submit(form, act);
      return;
    }
    if ((ln === 'button' && act.type === 'reset') || (ln === 'input' && act.type === 'reset')) {
      act.form?.reset();
    }
  }
  labelControl(label: CElement): CElement | null {
    const f = label.getAttribute('for');
    if (f) { const c = cdoc.getElementById(f); return c && /^(input|select|textarea|button)$/.test(c.localName) ? c : null; }
    return label.querySelector('input:not([type=hidden]),select,textarea,button');
  }
  /** Follow a link: within the page, or as the browser does (with its target, download and the keys held). */
  follow(a: CElement, e: MouseEvent | null) {
    const href = a.getAttribute('href') ?? '', url = a.href;
    const plain = !e || !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button === 1);
    const tgt = a.getAttribute('target');
    if (plain && !a.hasAttribute('download') && (!tgt || tgt === '_self') && (href.startsWith('#') || (url.includes('#') && url.split('#')[0] === location.href.split('#')[0]))) {
      const hash = url.slice(url.indexOf('#'));
      let id = hash.slice(1); try { id = decodeURIComponent(id); } catch { /* as written */ }
      if (location.hash !== hash && !(hash === '#' && !location.hash)) location.hash = hash;
      const el = id ? cdoc.getElementById(id) : null;
      if (el) { el.scrollIntoView({ block: 'start', behavior: cdoc.documentElement.computed?.scrollBehavior === 'smooth' ? 'smooth' : 'auto' }); if (this.eng.isFocusable(el)) this.setFocus(el, { preventScroll: true }); }
      else if (!id || id === 'top') window.scrollTo(0, 0);
      return;
    }
    // a real link does it (its click stays inside the shadow root)
    const r = document.createElement('a');
    for (const k of ['href', 'target', 'rel', 'download', 'referrerpolicy', 'hreflang', 'type', 'ping']) { const v = a.getAttribute(k); if (v != null) r.setAttribute(k, v); }
    r.style.display = 'none';
    viewRoot().append(r);
    r.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, composed: false, view: window, button: e?.button ?? 0, ctrlKey: e?.ctrlKey, metaKey: e?.metaKey, shiftKey: e?.shiftKey, altKey: e?.altKey }));
    r.remove();
  }
  submit(form: CElement, submitter: CElement | null) {
    if (form.localName !== 'form') return;
    if (!form.noValidate && !submitter?.hasAttribute('formnovalidate')) {
      for (const c of elementsOf(form).slice()) if (willValidate(c)) { (c as Control)._touched = true; this.eng.invalidateForm(c); }
      const bad = failing(form);
      if (bad.length || elementsOf(form).some(c => willValidate(c) && !validityOf(c).valid)) { this.flush(); if (bad[0]) this.report(bad[0]); return; }
    }
    const ev = this.simple(form, 'submit', { bubbles: true, cancelable: true, submitter });
    const fn = submitter?.props?.formAction ?? form.props?.action;
    if (typeof fn === 'function' && !ev.defaultPrevented) {
      ev.preventDefault();
      const d = new FormData(); formDataOf(form, submitter, d);
      startFormAction(form, fn as (d: FormData) => unknown, d);
    }
    this.flush();
    if (!ev.defaultPrevented) this.navigate(form, submitter);
  }
  /** Send a form as the browser does: with a real form of the same fields. */
  navigate(form: CElement, submitter: CElement | null) {
    const method = (submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase();
    if (method === 'dialog') { const d = form.closest('dialog'); if (d) d.close(submitter ? submitter.getAttribute('value') ?? undefined : undefined); return; }
    const d = new FormData(); formDataOf(form, submitter, d);
    const f = document.createElement('form'); f.style.display = 'none';
    f.action = new URL(submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? '', location.href).href; f.method = method;
    const t = submitter?.getAttribute('formtarget') ?? form.getAttribute('target'), enc = submitter?.getAttribute('formenctype') ?? form.getAttribute('enctype');
    if (t) f.target = t; if (enc) f.enctype = enc;
    d.forEach((v, k) => {
      const i = document.createElement('input'); i.name = k;
      if (typeof v === 'string') { i.type = 'hidden'; i.value = v; } else { i.type = 'file'; const dt = new DataTransfer(); if (v.name) dt.items.add(v); i.files = dt.files; }
      f.append(i);
    });
    // (in the document: a form in a shadow tree is sent too, but its target frame is looked up from there)
    document.documentElement.append(f); HTMLFormElement.prototype.submit.call(f); f.remove();
  }

  // ---------------- what the browser shows itself: validation messages, pickers ----------------
  private bubble: HTMLElement | null = null;
  /** Focus an invalid control and say what is wrong with it. */
  report(el: CElement) {
    if (this.eng.isFocusable(el)) this.setFocus(el, undefined, true);
    this.hideBubble();
    this.eng.ensureLayout();
    const r = this.eng.rectOf(el), text = messageOf(el);
    if (!r || !text) return;
    const b = document.createElement('div');
    b.setAttribute('role', 'alert');
    b.textContent = text;
    b.style.cssText = `position:fixed;z-index:2147483647;left:${Math.max(4, r.x)}px;top:${r.y + r.height + 6}px;max-width:280px;padding:8px 12px;font:13px/1.4 system-ui,sans-serif;white-space:pre-line;color:#1f1f1f;background:#fff;border:1px solid #c7c7c7;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.25);pointer-events:none`;
    viewRoot().append(b);
    this.bubble = b;
    setTimeout(() => { if (this.bubble === b) this.hideBubble(); }, 5000);
  }
  hideBubble() { this.bubble?.remove(); this.bubble = null; }
  private pickerInput: HTMLInputElement | null = null;
  /** The browser's own picker for files, dates and colours, from a real control placed under the drawn one. */
  picker(el: CElement) {
    if (el.localName === 'select') { this.openSelect(el); return; }
    if (el.localName !== 'input' || isDisabled(el) || el.readOnly) return;
    this.pickerInput?.remove();
    const r = this.eng.rectOf(el), i = document.createElement('input');
    this.pickerInput = i;
    for (const [k, v] of el.attrs) if (/^(type|accept|multiple|capture|min|max|step|webkitdirectory)$/.test(k)) i.setAttribute(k, v);
    if (el.type !== 'file') i.value = el.value;
    i.tabIndex = -1; i.setAttribute('aria-hidden', 'true');
    i.style.cssText = `position:fixed;left:${r?.x ?? 0}px;top:${r?.y ?? 0}px;width:${r?.width ?? 1}px;height:${r?.height ?? 1}px;opacity:0;pointer-events:none;border:0;padding:0;margin:0`;
    viewRoot().append(i);
    const take = (type: string) => {
      if (el.type === 'file') el.files = i.files; else if (el.value === i.value && type === 'input') return; else el.value = i.value;
      this.commitValue(el, type);
    };
    nativeAdd(i, 'input', e => { e.stopPropagation(); if (el.type !== 'file') take('input'); });
    nativeAdd(i, 'change', e => { e.stopPropagation(); if (el.type === 'file') take('input'); take('change'); i.remove(); if (this.pickerInput === i) this.pickerInput = null; });
    try { if (i.showPicker) i.showPicker(); else i.click(); } catch { try { i.click(); } catch { /* not allowed now */ } }
  }
  private onPickerIcon(el: CElement): boolean {
    const r = this.eng.rectOf(el);
    return !!r && !!this.lastPointer && this.lastPointer.x > r.x + r.width - 26;
  }
  /** A control's value was changed by the person: tell listeners and React. */
  commitValue(el: CElement, type: string) {
    const c = el as Control;
    c._dirty = true;
    this.eng.invalidateForm(el);
    if (type === 'input') { dispatch(el, new VEvent('input', null, { bubbles: true, cancelable: false })); this.reactChange(el, null); }
    else { c._touched = true; this.eng.invalidateForm(el); dispatch(el, new VEvent('change', null, { bubbles: true, cancelable: false }), { reactName: null }); }
    this.flush();
    this.restoreControlled(el);
    this.afterEvent();
  }
  /** React's onChange. */
  private reactChange(el: CElement, native: Event | null) {
    (el as Control)._tracked = el.value;
    const chg = new VEvent('change', native, { bubbles: true, cancelable: false });
    chg.target = el;
    const path = reactPath(el);
    withPriority(eventPriorityOf('change'), () => {
      for (let i = path.length - 1; i >= 0 && !chg._stopped; i--) invokeReact(path[i], chg, 'onChangeCapture');
      for (const x of path) { if (chg._stopped) break; invokeReact(x, chg, 'onChange'); }
    });
  }
  /** An input or change event made by code. As in react-dom, onChange is called if the value was set behind React's back (through the
   * prototype's setter, as form libraries and tests do). */
  private syntheticInput(el: CElement, ev: VEvent) {
    const c = el as Control, text = isTextField(el);
    if (!text) { dispatch(el, ev); return; }
    dispatch(el, ev, ev.type === 'change' ? { reactName: null } : {});
    if ((c._tracked ?? '') !== el.value) { this.reactChange(el, null); this.flush(); this.restoreControlled(el); }
  }

  // ---------------- dialogs and popovers ----------------
  topLayerChanged(el: CElement, on: boolean) {
    mirrorHooks.mark?.(el, 1);
    this.eng.topLayerChanged(el);
    const o = el as CElement & { _before?: CElement | null };
    if (on) {
      o._before = this.eng.focusEl;
      const auto = el.querySelector('[autofocus]') ?? (el._topLayer === 'modal' ? this.focusables().find(f => el.contains(f)) ?? el : null);
      if (auto && this.eng.isFocusable(auto)) this.setFocus(auto, undefined, true); else if (el._topLayer === 'modal') this.setFocus(null);
    } else if (this.eng.focusEl && el.contains(this.eng.focusEl)) { const b = o._before; if (b?.isConnected) this.setFocus(b, { preventScroll: true }, this.keyboardFocus); else this.setFocus(null); }
  }
  private closePopovers(target: CNode | null) {
    for (const p of topLayer.slice().reverse()) {
      if (p._topLayer !== 'popover' || p.getAttribute('popover') === 'manual') continue;
      if (target && p.contains(target)) break;
      const btn = target && (target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode)?.closest('[popovertarget]');
      if (btn && btn.getAttribute('popovertarget') === p.id) continue; // (it toggles it)
      p.hidePopover();
    }
  }
  private popoverButton(b: CElement) {
    const id = b.getAttribute('popovertarget'), p = id ? cdoc.getElementById(id) : null;
    if (p?.hasAttribute('popover')) { const a = b.getAttribute('popovertargetaction') ?? 'toggle'; if (a === 'show') p.showPopover(); else if (a === 'hide') p.hidePopover(); else p.togglePopover(); }
    const cid = b.getAttribute('commandfor'), c = cid ? cdoc.getElementById(cid) : null, cmd = b.getAttribute('command');
    if (c && cmd) { if (cmd === 'show-modal') c.showModal(); else if (cmd === 'close') c.close(); else if (cmd === 'show-popover') c.showPopover(); else if (cmd === 'hide-popover') c.hidePopover(); else if (cmd === 'toggle-popover') c.togglePopover(); }
  }

  // ---------------- sliders ----------------
  private slider: CElement | null = null;
  private dragRange(target: CNode, x: number, start: boolean) {
    const el = start ? (target.nodeType === ELEMENT_NODE ? target as CElement : null) : this.slider;
    if (!el || el.localName !== 'input' || el.type !== 'range' || isDisabled(el)) return;
    if (start) { this.slider = el; (el as Control)._atFocus = el.value; }
    const r = this.eng.rectOf(el);
    if (!r) return;
    const n = (a: string, d: number) => { const v = parseFloat(el.getAttribute(a) ?? ''); return Number.isFinite(v) ? v : d; };
    const min = n('min', 0), max = Math.max(min, n('max', 100)), any = el.getAttribute('step') === 'any', step = n('step', 1) > 0 ? n('step', 1) : 1;
    const thumb = 16, k = Math.max(0, Math.min(1, (x - r.x - thumb / 2) / Math.max(1, r.width - thumb)));
    let v = min + k * (max - min);
    if (!any) { v = min + Math.round((v - min) / step) * step; if (v > max) v -= step; }
    const str = String(Math.round(v * 1e9) / 1e9);
    if (str !== el.value) { el.value = str; this.commitValue(el, 'input'); }
  }
  private endRange() {
    const el = this.slider; if (!el) return;
    this.slider = null;
    if ((el as Control)._atFocus !== el.value) this.commitValue(el, 'change');
  }

  /** The nearest box around `n` that scrolls. */
  private innerScroller(n: CNode): CElement | null {
    for (let e = (n.nodeType === ELEMENT_NODE ? n : n.parentNode) as CElement | null; e && e !== cdoc.body && e !== cdoc.documentElement; e = e.parentNode) if (e.box?.isScroller && e.box.scrollH > e.box.contentH + e.box.pt + e.box.pb + 1 && /auto|scroll/.test(e.box.style.overflowY)) return e;
    return null;
  }
  private keyScroller: CElement | null = null;

  synthClick(el: CElement) {
    if (isDisabled(el)) return;
    const r = this.eng.rectOf(el);
    const ev = new VEvent('click', null, { bubbles: true, cancelable: true, clientX: r ? r.x + r.width / 2 : 0, clientY: r ? r.y + r.height / 2 : 0, button: 0, buttons: 0, detail: 0, pointerType: '', pointerId: -1 });
    this.clickWithDefaults(el, ev, null);
    this.flush();
    this.afterEvent();
  }

  // ---------------- touch ----------------
  onTouch(e: TouchEvent) {
    if (!this.isOurs(e)) return;
    const changed = Array.from(e.changedTouches);
    let target: CNode | null = null;
    if (e.type === 'touchstart') {
      for (const t of changed) {
        const tg = this.hit(t.clientX, t.clientY);
        target = target ?? tg;
        this.touches.set(t.identifier, { target: tg, scroller: null, lastX: t.clientX, lastY: t.clientY, startX: t.clientX, startY: t.clientY, mode: tg.nodeType === ELEMENT_NODE && (tg as CElement).localName === 'input' && (tg as CElement).type === 'range' ? 'blocked' : 'undecided', vx: 0, vy: 0, t: e.timeStamp });
        this.stopFling();
      }
    } else {
      for (const t of changed) { const tr = this.touches.get(t.identifier); if (tr) { target = tr.target; break; } }
    }
    if (!target) target = cdoc.body;
    const mapTouch = (t: Touch) => ({
      identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY,
      radiusX: t.radiusX, radiusY: t.radiusY, force: t.force, rotationAngle: t.rotationAngle, target: this.touches.get(t.identifier)?.target ?? target,
    });
    const list = (l: TouchList) => { const a = Array.from(l).map(mapTouch); return Object.assign(a, { item: (i: number) => a[i] ?? null }); };
    const ev = new VEvent(e.type, e, { touches: list(e.touches), targetTouches: list(e.targetTouches), changedTouches: list(e.changedTouches) });
    dispatch(target, ev);
    if (e.type === 'touchmove') {
      if (ev.defaultPrevented) { if (e.cancelable) e.preventDefault(); }
      else this.touchScroll(e);
    }
    if (e.type === 'touchend' || e.type === 'touchcancel') {
      for (const t of changed) {
        const tr = this.touches.get(t.identifier);
        if (tr && tr.mode === 'inner' && tr.scroller && e.type === 'touchend') this.fling(tr);
        this.touches.delete(t.identifier);
      }
    }
    this.flush();
    this.afterEvent();
  }

  canScroll(el: CElement, dx: number, dy: number): boolean {
    const b = el.box;
    if (!b || !b.isScroller) return false;
    const s = b.style;
    const maxX = Math.max(0, b.scrollW - (b.w - b.bl - b.br)), maxY = Math.max(0, b.scrollH - (b.h - b.bt - b.bb));
    const okY = (s.overflowY === 'auto' || s.overflowY === 'scroll') && ((dy > 0 && el.scrollY_ < maxY - 0.5) || (dy < 0 && el.scrollY_ > 0.5));
    const okX = (s.overflowX === 'auto' || s.overflowX === 'scroll') && ((dx > 0 && el.scrollX_ < maxX - 0.5) || (dx < 0 && el.scrollX_ > 0.5));
    return okX || okY;
  }
  scrollerFor(target: CNode, dx: number, dy: number): CElement | null {
    for (let n: CElement | null = target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode; n && n !== cdoc.body && n !== cdoc.documentElement; n = n.parentNode) {
      if (this.canScroll(n, dx, dy)) return n;
      const b = n.box;
      if (b && b.isScroller && (b.style.overscrollBehavior === 'contain' || b.style.overscrollBehavior === 'none') && (b.style.overflowY !== 'hidden')) return null;
      if (n.computed?.position === 'fixed') return null;
    }
    return null;
  }
  /** Effective touch-action of the target (it and its ancestors up to the nearest scroll container) for a pan. */
  panAllowed(target: CNode, horizontal: boolean): boolean {
    for (let n: CElement | null = target.nodeType === ELEMENT_NODE ? target as CElement : target.parentNode; n; n = n.parentNode) {
      const ta = n.computed?.touchAction ?? 'auto';
      if (ta === 'none') return false;
      if (ta !== 'auto' && ta !== 'manipulation') {
        const parts = ta.split(/\s+/);
        const ok = horizontal ? parts.some(p => p === 'pan-x' || p === 'pan-left' || p === 'pan-right') : parts.some(p => p === 'pan-y' || p === 'pan-up' || p === 'pan-down');
        if (!ok) return false;
      }
      if (n.box?.isScroller && n.box.inner !== 'replaced') break;
    }
    return true;
  }
  touchScroll(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      const tr = this.touches.get(t.identifier);
      if (!tr) continue;
      const dx = tr.lastX - t.clientX, dy = tr.lastY - t.clientY;
      const dt = Math.max(1, e.timeStamp - tr.t);
      tr.vx = dx / dt; tr.vy = dy / dt; tr.t = e.timeStamp;
      tr.lastX = t.clientX; tr.lastY = t.clientY;
      if (tr.mode === 'undecided') {
        const tdx = tr.startX - t.clientX, tdy = tr.startY - t.clientY;
        const horizontal = Math.abs(tdx) > Math.abs(tdy);
        if (!this.panAllowed(tr.target, horizontal)) tr.mode = 'blocked';
        else {
          const sc = this.scrollerFor(tr.target, horizontal ? tdx : 0, horizontal ? 0 : tdy);
          tr.mode = sc ? 'inner' : 'native';
          tr.scroller = sc;
        }
      }
      // touch-action: the browser must not pan (it would cancel the page's pointer stream)
      if (tr.mode === 'blocked') { if (e.cancelable) e.preventDefault(); continue; }
      if (tr.mode === 'inner' && tr.scroller) {
        if (e.cancelable) e.preventDefault();
        this.eng.setScroll(tr.scroller, tr.scroller.scrollX_ + dx, tr.scroller.scrollY_ + dy, false);
      }
    }
  }
  flingId = 0;
  fling(tr: TouchTrack) {
    const el = tr.scroller!; let vx = tr.vx, vy = tr.vy; let last = performance.now();
    const id = ++this.flingId;
    const step = (now: number) => {
      if (id !== this.flingId) return;
      const dt = now - last; last = now;
      const k = Math.pow(0.995, dt);
      vx *= k; vy *= k;
      if (Math.abs(vx) < 0.02 && Math.abs(vy) < 0.02) return;
      this.eng.setScroll(el, el.scrollX_ + vx * dt, el.scrollY_ + vy * dt, false);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  stopFling() { this.flingId++; }

  // ---------------- wheel ----------------
  onWheel(e: WheelEvent) {
    if (!this.isOurs(e)) return;
    if (this.selectOverlay) { e.preventDefault(); return; }
    const target = this.hit(e.clientX, e.clientY);
    const ev = new VEvent('wheel', e, {});
    dispatch(target, ev);
    this.flush();
    if (ev.defaultPrevented) return;
    let dx = e.deltaX, dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 40; dy *= 40; } else if (e.deltaMode === 2) { dx *= this.eng.vw; dy *= this.eng.vh; }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    const sc = this.scrollerFor(target, dx, dy);
    if (sc) {
      e.preventDefault();
      this.eng.setScroll(sc, sc.scrollX_ + dx, sc.scrollY_ + dy, false);
    }
  }

  // ---------------- keyboard ----------------
  onKey(e: KeyboardEvent) {
    if (!this.isOurs(e)) return;
    if (this.selectOverlay && e.type === 'keydown') { this.handleOverlayKey(e); return; }
    const target: CNode = this.eng.focusEl && this.eng.focusEl.isConnected ? this.eng.focusEl : cdoc.body;
    if (e.type === 'keydown' && (e.key === 'Tab' || e.key.startsWith('Arrow'))) this.keyboardFocus = true;
    const ev = new VEvent(e.type, e, {});
    dispatch(target, ev);
    this.flush();
    if (!ev.defaultPrevented && e.type === 'keydown') this.keyDefault(e, target);
    if (!ev.defaultPrevented && e.type === 'keyup') this.keyUpDefault(e, target);
    if (this.proxyFor) this.syncSelectionFromProxy();
    this.afterEvent();
  }
  keyDefault(e: KeyboardEvent, target: CNode) {
    const el = target.nodeType === ELEMENT_NODE ? target as CElement : null;
    if (e.key === 'Tab') {
      // (past the last field the browser takes the focus on, to other parts of the page or its own controls)
      if (this.moveFocus(e.shiftKey ? -1 : 1)) e.preventDefault(); else this.setFocus(null);
      return;
    }
    if (e.key === 'Escape') {
      const top = topLayer[topLayer.length - 1];
      if (top?._topLayer === 'popover' && top.getAttribute('popover') !== 'manual') { e.preventDefault(); top.hidePopover(); this.flush(); return; }
      if (top?._topLayer === 'modal') { e.preventDefault(); const c = this.simple(top, 'cancel', { bubbles: false, cancelable: true }); if (!c.defaultPrevented) top.close(); this.flush(); return; }
    }
    if (!el) return;
    const ln = el.localName;
    const sc = this.keyScroller;
    if (sc?.isConnected && !isTextField(el) && ln !== 'select' && !(ln === 'input') && (el === cdoc.body || el.contains(sc) || sc.contains(el))) {
      const b = sc.box, page = b ? (b.h - b.bt - b.bb) * 0.875 : 0;
      const d = { ArrowDown: 40, ArrowUp: -40, PageDown: page, PageUp: -page, Home: -1e9, End: 1e9 }[e.key] ?? (e.key === ' ' && ln !== 'button' && ln !== 'summary' ? (e.shiftKey ? -page : page) : 0);
      if (d && this.canScroll(sc, 0, d)) { e.preventDefault(); this.eng.setScroll(sc, sc.scrollX_, sc.scrollY_ + d, false); return; }
    }
    if (e.key === 'Enter') {
      if (ln === 'button' || (ln === 'a' && el.hasAttribute('href')) || ln === 'summary' || (ln === 'input' && /^(submit|reset|button|checkbox|radio)$/.test(el.type) && el.type !== 'checkbox' && el.type !== 'radio')) {
        e.preventDefault(); this.synthClick(el); return;
      }
      if (ln === 'input' && isTextField(el)) {
        e.preventDefault();
        this.commitText(el);
        const form = el.form;
        if (form) {
          const all = elementsOf(form).slice(), sub = all.find(c => /^(button|input)$/.test(c.localName) && /^(submit|image)$/.test(c.type));
          if (sub) this.synthClick(sub);
          // (without a submit button, only when there is one text field)
          else if (all.filter(c => c.localName === 'input' && isTextField(c)).length <= 1) this.submit(form, null);
        }
        return;
      }
      if (el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link') return;
    }
    if (e.key === ' ' && (ln === 'button' || (ln === 'input' && /^(checkbox|radio|submit|reset|button)$/.test(el.type)) || ln === 'summary')) {
      e.preventDefault(); // activation happens on keyup
      return;
    }
    if (ln === 'select' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const opts = el.options; const i = el.selectedIndex;
      const ni = Math.max(0, Math.min(opts.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      if (ni !== i) { el.selectedIndex = ni; this.simple(el, 'input', { bubbles: true }); this.simple(el, 'change', { bubbles: true }); this.flush(); this.restoreControlled(el); }
      return;
    }
    if (ln === 'select' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.openSelect(el); }
    if (ln === 'input' && el.type === 'number' && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !el.readOnly) {
      e.preventDefault();
      const step = parseFloat(el.getAttribute('step') ?? '') || 1, lo = parseFloat(el.getAttribute('min') ?? ''), hi = parseFloat(el.getAttribute('max') ?? '');
      const v0 = parseFloat(el.value), up = e.key === 'ArrowUp';
      let v = Number.isNaN(v0) ? (Number.isNaN(lo) ? (up ? step : -step) : lo) : v0 + (up ? step : -step);
      if (v < lo) v = lo; if (v > hi) v = hi;
      v = +v.toFixed(10);
      if (v !== v0) { el.value = String(v); el.select(); this.commitValue(el, 'input'); this.syncProxyFromEl(); }
      return;
    }
    if (ln === 'input' && el.type === 'radio' && /^Arrow/.test(e.key) && el.name) {
      e.preventDefault();
      const group = (el.form ?? cdoc.documentElement).querySelectorAll('input[type="radio"]').filter(r => r.name === el.name && !isDisabled(r));
      const i = group.indexOf(el), n = group[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : group.length - 1)) % group.length];
      if (n && n !== el) { this.setFocus(n, undefined, true); this.synthClick(n); }
      return;
    }
    if (ln === 'input' && el.type === 'range' && !isDisabled(el)) {
      // keyboard steps of a slider, as in Chrome
      const num = (a: string, d: number) => { const v = parseFloat(el.getAttribute(a) ?? ''); return Number.isFinite(v) ? v : d; };
      const min = num('min', 0), max = Math.max(min, num('max', 100));
      const stepAttr = el.getAttribute('step');
      const step = stepAttr === 'any' ? 1 : (num('step', 1) > 0 ? num('step', 1) : 1);
      const curRaw = parseFloat(el.value);
      const cur = Number.isFinite(curRaw) ? curRaw : (min + max) / 2;
      const big = Math.max(step, (max - min) / 10);
      let next: number | null = null;
      switch (e.key) {
        case 'ArrowRight': case 'ArrowUp': next = cur + step; break;
        case 'ArrowLeft': case 'ArrowDown': next = cur - step; break;
        case 'PageUp': next = cur + big; break;
        case 'PageDown': next = cur - big; break;
        case 'Home': next = min; break;
        case 'End': next = max; break;
      }
      if (next == null) return;
      e.preventDefault();
      next = Math.min(max, Math.max(min, next));
      next = min + Math.round((next - min) / step) * step;
      if (next > max) next -= step;
      const str = String(Math.round(next * 1e9) / 1e9);
      if (str !== el.value) {
        el.value = str;
        this.commitValue(el, 'input'); this.commitValue(el, 'change');
      }
    }
  }
  keyUpDefault(e: KeyboardEvent, target: CNode) {
    const el = target.nodeType === ELEMENT_NODE ? target as CElement : null;
    if (!el) return;
    if (e.key === ' ' && (el.localName === 'button' || (el.localName === 'input' && /^(checkbox|radio|submit|reset|button)$/.test(el.type)) || el.localName === 'summary')) this.synthClick(el);
  }

  focusables(): CElement[] {
    const out: CElement[] = [];
    const walk = (n: CNode) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== ELEMENT_NODE) continue;
        const e = c as CElement;
        if (e.computed?.display === 'none') continue;
        if (this.eng.isFocusable(e) && e.tabIndex >= 0) out.push(e);
        walk(e);
      }
    };
    // (while a modal dialog is open the rest is inert)
    const modal = [...topLayer].reverse().find(t => t._topLayer === 'modal');
    walk(modal ?? cdoc.documentElement);
    // a radio group is one stop: the checked one, or the first
    const seen = new Map<string, CElement>();
    for (const e of out) if (e.localName === 'input' && e.type === 'radio' && e.name && (e.checked || !seen.has(e.name))) seen.set(e.name, e);
    if (seen.size) for (let i = out.length - 1; i >= 0; i--) { const e = out[i]; if (e.localName === 'input' && e.type === 'radio' && e.name && seen.get(e.name) !== e && this.eng.focusEl !== e) out.splice(i, 1); }
    const pos = out.filter(e => e.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
    return [...pos, ...out.filter(e => e.tabIndex === 0)];
  }
  moveFocus(dir: number): boolean {
    const list = this.focusables();
    if (!list.length) return false;
    const cur = this.eng.focusEl;
    let i = cur ? list.indexOf(cur) : -1;
    if (i < 0 && cur) {
      // next in tree order after cur
      i = list.findIndex(x => (cur.compareDocumentPosition(x) & 4) !== 0) - (dir > 0 ? 1 : 0);
    }
    let ni = i + dir;
    if (!cur && dir < 0) ni = list.length - 1;
    if (ni >= list.length || ni < 0) return false;
    this.keyboardFocus = true;
    this.setFocus(list[ni], undefined, true);
    const t = list[ni];
    if (isTextField(t)) { t.setSelectionRange(0, t.value.length); this.syncProxyFromEl(); }
    return true;
  }

  // ---------------- focus ----------------
  setFocus(el: CElement | null, opts?: FocusOptions, keyboard = false) {
    const eng = this.eng;
    if (el && topLayer.length) { const m = [...topLayer].reverse().find(t => t._topLayer === 'modal'); if (m && !m.contains(el) && !topLayer.slice(topLayer.indexOf(m) + 1).some(t => t.contains(el))) return; }
    if (el) { eng.ensureLayout(); if (!eng.isFocusable(el)) return; }
    const old = eng.focusEl;
    if (old === el) { if (el && isTextField(el)) this.activateProxy(el); return; }
    matchState.focusVisible = keyboard || (opts as FocusOptions & { focusVisible?: boolean })?.focusVisible === true;
    eng.focusEl = el;
    matchState.focus = el;
    const touched = new Set<CElement>();
    for (const x of [old, el]) for (let n = x; n; n = n.parentNode) touched.add(n);
    for (const t of touched) eng.invalidateState(t);
    if (old && old.isConnected) {
      this.commitText(old);
      this.simple(old, 'blur', { bubbles: false, relatedTarget: el });
      this.simple(old, 'focusout', { bubbles: true, relatedTarget: el });
    }
    if (el) {
      (el as Control)._atFocus = el.value;
      this.simple(el, 'focus', { bubbles: false, relatedTarget: old });
      this.simple(el, 'focusin', { bubbles: true, relatedTarget: old });
    }
    if (el && isTextField(el)) this.activateProxy(el);
    else this.deactivateProxy();
    if (el && !opts?.preventScroll) {
      const r = eng.rectOf(el);
      if (r && (r.y < 0 || r.y + r.height > eng.vh || r.x < 0 || r.x + r.width > eng.vw)) eng.scrollIntoView(el, { block: 'center', inline: 'nearest' });
    }
    eng.caretOn = true;
    eng.invalidatePaint();
    this.mirror?.focusMoved();
  }

  /** Leaving a text field, or Enter in it: `change` if its value is not what it was. */
  commitText(el: CElement) {
    const c = el as Control;
    if (!isTextField(el)) return;
    if (c._dirty && !c._touched) { c._touched = true; this.eng.invalidateForm(el); }
    if (c._atFocus === undefined || c._atFocus === el.value) return;
    c._atFocus = el.value;
    c._touched = true;
    dispatch(el, new VEvent('change', null, { bubbles: true, cancelable: false }), { reactName: null });
  }

  // ---------------- text editing proxy ----------------
  activateProxy(el: CElement) {
    this.proxyFor = el;
    this.blink();
    const p = el.type === 'password' ? this.secret as unknown as HTMLTextAreaElement : this.area;
    if (p !== this.proxy) { const old = this.proxy; this.proxy = p; old.value = ''; old.setAttribute('aria-hidden', 'true'); }
    if (this.mirror) { p.removeAttribute('aria-hidden'); this.mirror.describe(p, el); }
    if (p.value !== el.value) p.value = el.value;
    const im = el.getAttribute('inputmode') ?? (el.type === 'email' ? 'email' : el.type === 'number' ? 'decimal' : el.type === 'tel' ? 'tel' : el.type === 'url' ? 'url' : el.type === 'search' ? 'search' : 'text');
    p.inputMode = im;
    const eh = el.getAttribute('enterkeyhint'); if (eh) p.setAttribute('enterkeyhint', eh); else p.removeAttribute('enterkeyhint');
    p.setAttribute('autocapitalize', el.getAttribute('autocapitalize') ?? 'sentences');
    p.spellcheck = el.getAttribute('spellcheck') !== 'false';
    this.positionProxy();
    if (realActive() !== p) { this.suppressNativeBlur = true; p.focus({ preventScroll: true }); this.suppressNativeBlur = false; }
    try { p.setSelectionRange(el.selectionStart_, el.selectionEnd_, el.selectionDirection_); } catch { /* ignore */ }
  }
  deactivateProxy() {
    const was = this.proxyFor;
    this.proxyFor = null;
    if (was) { mirrorHooks.mark?.(was, 1); this.proxy.setAttribute('aria-hidden', 'true'); if (this.proxy as HTMLElement === this.secret) this.secret.value = ''; }
    if (realActive() === this.proxy) { this.suppressNativeBlur = true; this.proxy.blur(); this.suppressNativeBlur = false; }
  }
  positionProxy() {
    const el = this.proxyFor;
    if (!el) return;
    const r = this.eng.rectOf(el);
    if (!r) return;
    const s = this.proxy.style, c = el.computed, b = el.box;
    s.left = `${Math.max(0, r.x)}px`; s.top = `${Math.max(0, r.y)}px`;
    if (!c || !b) return;
    // The same lines as the drawn text, so the arrow keys move the caret as they would there. (Text under 16px makes
    // iOS zoom in: small text is laid out at 16px and scaled down.)
    const k = c.fontSize && c.fontSize < 16 ? 16 / c.fontSize : 1, multi = el.localName === 'textarea';
    s.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize * k}px ${c.fontFamily}`;
    s.letterSpacing = c.letterSpacing ? `${c.letterSpacing * k}px` : ''; s.wordSpacing = c.wordSpacing ? `${c.wordSpacing * k}px` : '';
    s.whiteSpace = multi ? (c.textWrapMode === 'nowrap' ? 'pre' : 'pre-wrap') : 'pre';
    s.width = `${Math.max(1, (multi ? b.w - b.bl - b.br - b.pl - b.pr : r.width) * k)}px`; s.height = `${Math.max(1, Math.min(r.height, 40) * k)}px`;
    s.transform = k === 1 ? '' : `scale(${1 / k})`;
  }
  onProxyBlur() {
    // the real proxy lost focus (e.g. iOS "done" or window blur): mirror by blurring the virtual field
    if (this.proxyFor && document.hasFocus()) { const el = this.proxyFor; this.proxyFor = null; if (this.eng.focusEl === el) this.setFocus(null); }
  }
  syncProxyFromEl() {
    const el = this.proxyFor; if (!el) return;
    const p = this.proxy;
    if (p.value !== el.value) p.value = el.value;
    try { p.setSelectionRange(el.selectionStart_, el.selectionEnd_); } catch { /* ignore */ }
  }
  syncSelectionFromProxy() {
    const el = this.proxyFor; if (!el || realActive() !== this.proxy) return;
    const p = this.proxy;
    if (p.value !== el.value) return; // (its caret is one in another text)
    if (el.selectionStart_ !== p.selectionStart || el.selectionEnd_ !== p.selectionEnd) {
      el.selectionStart_ = p.selectionStart; el.selectionEnd_ = p.selectionEnd; el.selectionDirection_ = p.selectionDirection as 'forward';
      this.eng.caretOn = true;
      this.eng.invalidatePaint();
    }
  }
  onBeforeInput(e: InputEvent) {
    if (originOf(e) !== this.proxy || !this.proxyFor) return;
    const el = this.proxyFor;
    if (el.readOnly || isDisabled(el)) { e.preventDefault(); return; }
    if (el.localName === 'input' && (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph')) { e.preventDefault(); return; }
    const ev = new VEvent('beforeinput', e, {});
    dispatch(el, ev);
    this.flush();
  }
  onProxyInput(e: InputEvent) {
    if (originOf(e) !== this.proxy || !this.proxyFor) return;
    const el = this.proxyFor;
    let v = this.proxy.value;
    if (el.localName === 'input') {
      const nv = v.replace(/[\r\n]+/g, '');
      if (nv !== v) { const pos = this.proxy.selectionStart - (v.length - nv.length); v = nv; this.proxy.value = v; this.proxy.setSelectionRange(pos, pos); }
      const ml = parseInt(el.getAttribute('maxlength') ?? '', 10);
      if (ml >= 0 && v.length > ml) { v = v.slice(0, ml); this.proxy.value = v; }
    }
    if (el.type === 'number' && el.localName === 'input') { const nv = v.replace(/[^\d.eE+-]/g, ''); if (nv !== v) { v = nv; this.proxy.value = v; } }
    this.hideBubble();
    el._value = v;
    (el as Control)._dirty = true;
    el.selectionStart_ = this.proxy.selectionStart; el.selectionEnd_ = this.proxy.selectionEnd;
    this.eng.invalidateForm(el);
    this.eng.invalidateLayout(el);
    const ev = new VEvent('input', e, { bubbles: true, cancelable: false });
    // React's onChange for text fields fires on input
    dispatch(el, ev, { reactName: 'Input' });
    // (`change` itself comes when the field is left)
    this.reactChange(el, e);
    this.flush();
    this.restoreControlled(el);
    this.eng.caretOn = true;
    this.afterEvent();
  }
  restoreControlled(el: CElement) {
    const p = el.props;
    if (!p) return;
    if (p.value != null && el.value !== String(p.value)) {
      const pos = el.selectionStart_;
      el.value = String(p.value);
      const np = Math.min(pos, el.value.length);
      el.selectionStart_ = el.selectionEnd_ = np;
      if (this.proxyFor === el) this.syncProxyFromEl();
    }
  }
  onComposition(e: CompositionEvent) {
    if (originOf(e) !== this.proxy || !this.proxyFor) return;
    this.composing = e.type !== 'compositionend';
    dispatch(this.proxyFor, new VEvent(e.type, e, {}));
    this.flush();
  }
  onClipboard(e: ClipboardEvent) {
    const target: CNode = this.eng.focusEl ?? cdoc.body;
    const ev = new VEvent(e.type, e, {});
    dispatch(target, ev);
    this.flush();
  }
  placeCaret(el: CElement, cx: number, cy: number) {
    const r = this.eng.rectOf(el); const b = el.box;
    if (!r || !b) return;
    const cs = el.computed!;
    const font = fontString(cs);
    const v = el.value;
    let idx = v.length;
    if (el.localName === 'textarea') {
      const cw = b.w - b.bl - b.br - b.pl - b.pr;
      const lines = wrapTextareaLines(v, font, cs.letterSpacing, cw);
      const m = metrics(font);
      const lh = cs.lineHeight === 'normal' ? m.ascent + m.descent : lineHeightPx(cs);
      const ly = cy - (r.y + b.bt + b.pt) + el.scrollY_;
      const li = Math.max(0, Math.min(lines.length - 1, Math.floor(ly / lh)));
      const l = lines[li];
      if (l) idx = l.start + nearestIndex(font, l.text, cx - (r.x + b.bl + b.pl), cs.letterSpacing);
    } else {
      idx = nearestIndex(font, el.type === 'password' ? '•'.repeat(v.length) : v, cx - (r.x + b.bl + b.pl) + el.scrollX_, cs.letterSpacing);
    }
    el.selectionStart_ = el.selectionEnd_ = idx;
    if (this.proxyFor === el) this.syncProxyFromEl();
    this.eng.invalidatePaint();
  }

  afterEvent() {
    if (this.proxyFor) {
      if (!this.proxyFor.isConnected || this.eng.focusEl !== this.proxyFor) this.deactivateProxy();
      else { this.syncProxyFromEl(); this.positionProxy(); }
    }
  }

  // ---------------- <select> popup ----------------
  openSelect(el: CElement) {
    if (isDisabled(el)) return;
    const r = this.eng.rectOf(el); if (!r) return;
    this.setFocus(el, { preventScroll: true });
    const itemH = 24;
    const n = el.options.length;
    let y = r.y + r.height;
    if (y + n * itemH > this.eng.vh) y = Math.max(0, r.y - n * itemH);
    this.selectOverlay = { el, x: r.x, y, w: Math.max(r.width, 120), itemH, hover: el.selectedIndex };
    this.eng.invalidatePaint();
  }
  closeSelect() { this.selectOverlay = null; this.eng.invalidatePaint(); }
  chooseOption(i: number) {
    const o = this.selectOverlay; if (!o) return;
    const el = o.el;
    this.closeSelect();
    if (i >= 0 && i !== el.selectedIndex) {
      el.selectedIndex = i;
      this.simple(el, 'input', { bubbles: true });
      this.simple(el, 'change', { bubbles: true });
      this.flush();
      this.restoreControlled(el);
    }
  }
  handleOverlayMouse(e: MouseEvent) {
    const o = this.selectOverlay!;
    const n = o.el.options.length;
    const inside = e.clientX >= o.x && e.clientX < o.x + o.w && e.clientY >= o.y && e.clientY < o.y + n * o.itemH;
    const i = inside ? Math.floor((e.clientY - o.y) / o.itemH) : -1;
    if (e.type === 'mousemove') { if (i !== o.hover && i >= 0) { o.hover = i; this.eng.invalidatePaint(); } return; }
    if (e.type === 'mousedown') { e.preventDefault(); if (!inside) this.closeSelect(); return; }
    if (e.type === 'mouseup' && inside) this.chooseOption(i);
    if (e.type === 'click' && inside) this.chooseOption(i);
  }
  handleOverlayKey(e: KeyboardEvent) {
    const o = this.selectOverlay!;
    const n = o.el.options.length;
    e.preventDefault();
    if (e.key === 'ArrowDown') o.hover = Math.min(n - 1, o.hover + 1);
    else if (e.key === 'ArrowUp') o.hover = Math.max(0, o.hover - 1);
    else if (e.key === 'Enter' || e.key === ' ') { this.chooseOption(o.hover); return; }
    else if (e.key === 'Escape' || e.key === 'Tab') { this.closeSelect(); return; }
    this.eng.invalidatePaint();
  }
  paintSelectOverlay(ctx: CanvasRenderingContext2D) {
    const o = this.selectOverlay; if (!o) return;
    const opts = o.el.options;
    const cs = o.el.computed;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 12 * this.eng.dpr; ctx.shadowOffsetY = 2 * this.eng.dpr;
    ctx.fillStyle = '#fff';
    ctx.fillRect(o.x, o.y, o.w, opts.length * o.itemH);
    ctx.restore();
    ctx.save();
    ctx.font = cs ? fontString(cs) : '14px sans-serif';
    ctx.textBaseline = 'middle';
    opts.forEach((op, i) => {
      if (i === o.hover) { ctx.fillStyle = '#1a73e8'; ctx.fillRect(o.x, o.y + i * o.itemH, o.w, o.itemH); }
      ctx.fillStyle = i === o.hover ? '#fff' : '#111';
      ctx.fillText(op.textContent.replace(/\s+/g, ' ').trim(), o.x + 8, o.y + i * o.itemH + o.itemH / 2);
    });
    ctx.restore();
  }
}

function nearestIndex(font: string, text: string, x: number, ls: number): number {
  if (x <= 0) return 0;
  let prev = 0;
  for (let i = 1; i <= text.length; i++) {
    const w = measure(font, text.slice(0, i), ls);
    if (w >= x) return x - prev < w - x ? i - 1 : i;
    prev = w;
  }
  return text.length;
}

function commonAncestor(a: CNode, b: CNode): CNode | null {
  const pa = new Set<CNode>();
  for (let n: CNode | null = a; n; n = n.parentNode) pa.add(n);
  for (let n: CNode | null = b; n; n = n.parentNode) if (pa.has(n)) return n;
  return null;
}

export { CText, TEXT_NODE };
