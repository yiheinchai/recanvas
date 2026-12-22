// React host config: renders React elements into the virtual DOM (CNode tree).

import Reconciler from 'react-reconciler';
import { DefaultEventPriority, DiscreteEventPriority, ContinuousEventPriority, NoEventPriority } from 'react-reconciler/constants';
import * as React from 'react';
import { createContext, version } from 'react';
import type { RootOptions } from 'react-dom/client';
import { CElement, CNode, CText, cdoc, SVG_NS, HTML_NS, camelToKebab, getHost, ELEMENT_NODE } from './dom';
import { portalTwin } from './twins';
import { isHeadTag, syncHead, trackHeadTag } from './head';

type Props = Record<string, unknown>;
type HostContext = { ns: string };

const UNITLESS = new Set(['animationIterationCount', 'aspectRatio', 'borderImageOutset', 'borderImageSlice', 'borderImageWidth', 'boxFlex', 'boxFlexGroup', 'boxOrdinalGroup', 'columnCount', 'columns', 'flex', 'flexGrow', 'flexPositive', 'flexShrink', 'flexNegative', 'flexOrder', 'gridArea', 'gridRow', 'gridRowEnd', 'gridRowSpan', 'gridRowStart', 'gridColumn', 'gridColumnEnd', 'gridColumnSpan', 'gridColumnStart', 'fontWeight', 'lineClamp', 'lineHeight', 'opacity', 'order', 'orphans', 'scale', 'tabSize', 'widows', 'zIndex', 'zoom', 'fillOpacity', 'floodOpacity', 'stopOpacity', 'strokeDasharray', 'strokeDashoffset', 'strokeMiterlimit', 'strokeOpacity', 'strokeWidth', 'WebkitLineClamp', 'MozBoxFlex']);

const styleNames = new Map<string, string>();
export function styleName(k: string): string {
  let n = styleNames.get(k);
  if (n === undefined) { n = camelToKebab(k); styleNames.set(k, n); }
  return n;
}
export function styleValue(k: string, v: unknown): string | null {
  if (v == null || typeof v === 'boolean' || v === '') return null;
  if (typeof v === 'number' && v !== 0 && !k.startsWith('--') && !UNITLESS.has(k)) return `${v}px`;
  return String(v).trim();
}

const BOOL_ATTRS = new Set(['allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls', 'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open', 'playsinline', 'readonly', 'required', 'reversed', 'scoped', 'seamless', 'selected', 'itemscope']);
const ENUM_BOOL = new Set(['draggable', 'spellcheck', 'contenteditable']);
const SVG_HYPHEN = /^(stroke|fill|stop|font|text|dominant|clip|vector|letter|word|alignment|baseline|color|flood|lighting|marker|shape|image|pointer|glyph|horiz|vert|underline|overline|strikethrough|unicode|writing|enable|paint|transform)[A-Z]/;
const SVG_KEEP = new Set(['transformOrigin']);

function attrName(el: CElement, key: string): string {
  if (key === 'className') return 'class';
  if (key === 'htmlFor') return 'for';
  if (key.startsWith('aria-') || key.startsWith('data-')) return key;
  if (el.isSvg) {
    if (key === 'xlinkHref') return 'xlink:href';
    if (key === 'xmlnsXlink') return 'xmlns:xlink';
    if (key === 'transformOrigin') return 'transform-origin';
    if (SVG_HYPHEN.test(key) && !SVG_KEEP.has(key)) return camelToKebab(key);
    return key;
  }
  return key.toLowerCase();
}

function isEventProp(k: string, v: unknown) { return k.charCodeAt(0) === 111 && k.charCodeAt(1) === 110 && /^on[A-Z]/.test(k) && (typeof v === 'function' || v == null); }

function applyStyle(el: CElement, prev: Props | null, next: Props | null) {
  const p = (prev ?? {}) as Record<string, unknown>, n = (next ?? {}) as Record<string, unknown>;
  if (!prev && !el.inlineStyle.size) {
    // a new element: written straight into its declarations
    for (const k in n) {
      const v = styleValue(k, n[k]);
      if (v == null) continue;
      const name = styleName(k), imp = v.endsWith('!important');
      el.inlineStyle.set(name, imp ? v.replace(/\s*!important\s*$/i, '') : v);
      if (imp) el.inlineImportant.add(name);
    }
    if (el.inlineStyle.size) el.styleChanged();
    return;
  }
  for (const k of Object.keys(p)) if (!(k in n)) el.style.removeProperty(styleName(k));
  for (const k of Object.keys(n)) {
    if (p[k] === n[k] && prev) continue;
    const name = styleName(k);
    const v = styleValue(k, n[k]);
    if (v == null) el.style.removeProperty(name);
    else {
      const imp = /\s*!important\s*$/i.test(v);
      el.style.setProperty(name, imp ? v.replace(/\s*!important\s*$/i, '') : v, imp ? 'important' : '');
    }
  }
}

function setProp(el: CElement, key: string, value: unknown, prevValue: unknown, initial: boolean) {
  switch (key) {
    case 'children': case 'key': case 'ref': case 'suppressContentEditableWarning': case 'suppressHydrationWarning': case 'defaultValue': case 'defaultChecked':
      return;
    case 'style':
      applyStyle(el, (prevValue as Props) ?? null, (value as Props) ?? null);
      return;
    case 'dangerouslySetInnerHTML': {
      const h = (value as { __html?: string } | null)?.__html;
      const ph = (prevValue as { __html?: string } | null)?.__html;
      if (h !== ph || initial) el.innerHTML = h ?? '';
      return;
    }
    case 'value':
      if (el.localName === 'input' || el.localName === 'textarea' || el.localName === 'select') {
        if (value == null) return;
        const s = String(value);
        if (el.value !== s) el.value = s;
        if (el.localName === 'input') el.setAttribute('value', s);
        // react-dom keeps a controlled textarea's default value (its text content) equal to the value
        if (el.localName === 'textarea') el.defaultValue = s;
        return;
      }
      break;
    case 'checked':
      if (el.localName === 'input') { el.checked = !!value; return; }
      break;
    case 'selected':
      if (el.localName === 'option') { (el as CElement & { _selected?: boolean | null })._selected = !!value; return; }
      break;
    case 'autoFocus':
      return;
  }
  if (isEventProp(key, value)) return; // handlers live in el.props
  const name = attrName(el, key);
  if (value == null || (typeof value === 'function') || typeof value === 'symbol') { el.removeAttribute(name); return; }
  if (typeof value === 'boolean') {
    if (BOOL_ATTRS.has(name)) { if (value) el.setAttribute(name, ''); else el.removeAttribute(name); return; }
    if (ENUM_BOOL.has(name) || name.startsWith('aria-') || name.startsWith('data-')) { el.setAttribute(name, String(value)); return; }
    el.removeAttribute(name);
    return;
  }
  if (BOOL_ATTRS.has(name) && (value === '' || value === 0)) { if (value === '') el.setAttribute(name, ''); else el.removeAttribute(name); return; }
  el.setAttribute(name, String(value));
}

function applyProps(el: CElement, prev: Props | null, next: Props) {
  const initial = prev == null;
  if (prev) for (const k of Object.keys(prev)) if (!(k in next)) setProp(el, k, null, prev[k], false);
  for (const k of Object.keys(next)) {
    if (!initial && prev![k] === next[k]) continue;
    setProp(el, k, next[k], prev ? prev[k] : undefined, initial);
  }
  if (initial) {
    if (el.localName === 'input') {
      if (next.value == null && next.defaultValue != null) { el.value = String(next.defaultValue); el.setAttribute('value', String(next.defaultValue)); }
      if (next.checked == null && next.defaultChecked != null) el.checked = !!next.defaultChecked;
    }
    if (el.localName === 'textarea') {
      const v = next.value ?? next.defaultValue ?? (typeof next.children === 'string' ? next.children : null);
      // as react-dom's initTextarea: the initial value becomes the text content (default value) too
      el.defaultValue = v != null ? String(v) : '';
      if (v != null) el.value = String(v);
    }
  }
  el.props = next;
}

function textChildren(props: Props): string | null {
  const c = props.children;
  if (typeof c === 'string' || typeof c === 'number' || typeof c === 'bigint') return String(c);
  return null;
}

const fragments = new WeakMap<Node, CElement>();
/** Where a container's content goes in the drawn tree: the counterpart of a real element (a portal target such as
 * document.body), or the drawn element itself. */
export function mapContainer(c: unknown): CElement {
  if (c instanceof CNode) return c as CElement;
  if (typeof Node !== 'undefined' && c instanceof Node) {
    if (c === document) return cdoc.body;
    if (c.nodeType === ELEMENT_NODE) return portalTwin(c as Element);
    // (component libraries render what is not shown yet into a fragment)
    if (c.nodeType === 11 && !('host' in c)) { let f = fragments.get(c); if (!f) { f = new CElement('div', HTML_NS); fragments.set(c, f); } return f; }
  }
  if (c === (cdoc as unknown)) return cdoc.body;
  throw new Error('recanvas: this portal container is not supported (a shadow root).');
}

/** The update priority react-dom's flushSync asks for (see reactdom.ts). */
export const reactDomPriority: { get: () => number } = { get: () => 0 };
const NOT_PENDING = Object.freeze({ pending: false, data: null, method: null, action: null });
type FormFibre = CElement & { _fiber?: unknown };
/** Run a form's `action` function as a transition, as react-dom does. */
export function startFormAction(form: CElement, action: ((d: FormData) => unknown) | null, data: FormData) {
  const pending = { pending: true, data, method: form.getAttribute('method') ?? 'get', action };
  (reconciler as unknown as { startHostTransition(f: unknown, p: unknown, a: unknown, d: FormData): void })
    .startHostTransition((form as FormFibre)._fiber, pending, action ? async (d: FormData) => { try { return await action(d); } finally { form.reset(); } } : null, data);
}
export function resetFormFibre(form: CElement) { queueMicrotask(() => form.reset()); }

let currentPriority: number = NoEventPriority;

export function eventPriorityOf(type: string): number {
  switch (type) {
    case 'click': case 'keydown': case 'keyup': case 'input': case 'change': case 'submit': case 'mousedown': case 'mouseup': case 'pointerdown': case 'pointerup': case 'pointercancel':
    case 'touchstart': case 'touchend': case 'touchcancel': case 'focusin': case 'focusout': case 'contextmenu': case 'dblclick': case 'beforeinput': case 'compositionstart': case 'compositionend': case 'paste': case 'copy': case 'cut': case 'select': case 'selectionchange':
      return DiscreteEventPriority;
    case 'pointermove': case 'mousemove': case 'touchmove': case 'wheel': case 'scroll': case 'pointerenter': case 'pointerleave': case 'mouseenter': case 'mouseleave': case 'pointerover': case 'pointerout': case 'mouseover': case 'mouseout': case 'drag':
      return ContinuousEventPriority;
  }
  return DefaultEventPriority;
}

const autoFocusQueue: CElement[] = [];

const hostConfig = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  scheduleMicrotask: (fn: () => void) => queueMicrotask(fn),
  isPrimaryRenderer: true,
  warnsIfNotActing: false,
  rendererVersion: version,
  rendererPackageName: 'recanvas',
  extraDevToolsConfig: null,
  noTimeout: -1,
  scheduleTimeout: (fn: (...a: unknown[]) => unknown, d?: number) => setTimeout(fn, d),
  cancelTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  NotPendingTransition: NOT_PENDING,
  HostTransitionContext: createContext(NOT_PENDING),

  getRootHostContext(): HostContext { return { ns: HTML_NS }; },
  getChildHostContext(parent: HostContext, type: string): HostContext {
    if (type === 'svg') return { ns: SVG_NS };
    if (parent.ns === SVG_NS && type === 'foreignObject') return { ns: HTML_NS };
    return parent;
  },
  getPublicInstance(i: CNode) { return i; },
  prepareForCommit() { return null; },
  resetAfterCommit() {
    // what the commit changed was reported through style/layout invalidation; the frame compares boxes to repaint it
    getHost()?.requestDiff?.();
    syncHead();
    while (autoFocusQueue.length) { const el = autoFocusQueue.shift()!; if (el.isConnected) el.focus(); }
  },
  preparePortalMount() {},
  createInstance(type: string, props: Props, _root: unknown, ctx: HostContext, handle: unknown) {
    const ns = type === 'svg' ? SVG_NS : ctx.ns;
    const el = new CElement(type, ns);
    (el as CElement & { _fiber?: unknown })._fiber = handle;
    applyProps(el, null, props);
    if (ns === HTML_NS && isHeadTag(type, props)) trackHeadTag(el);
    return el;
  },
  createTextInstance(text: string) { return new CText(text); },
  appendInitialChild(p: CElement, c: CNode) { p.appendChild(c); },
  finalizeInitialChildren(el: CElement, _type: string, props: Props) {
    const t = textChildren(props);
    if (t != null) el.textContent = t;
    if (el.localName === 'select' && props.value != null) el.value = String(props.value);
    else if (el.localName === 'select' && props.defaultValue != null) el.value = String(props.defaultValue);
    return !!props.autoFocus;
  },
  commitMount(el: CElement) { autoFocusQueue.push(el); },
  shouldSetTextContent(type: string, props: Props) {
    return type === 'textarea' || type === 'noscript' || textChildren(props) != null || props.dangerouslySetInnerHTML != null;
  },
  appendChild(p: CElement, c: CNode) { p.appendChild(c); },
  appendChildToContainer(c: unknown, child: CNode) { mapContainer(c).appendChild(child); },
  insertBefore(p: CElement, c: CNode, before: CNode) { p.insertBefore(c, before); },
  insertInContainerBefore(c: unknown, child: CNode, before: CNode) { mapContainer(c).insertBefore(child, before); },
  removeChild(p: CElement, c: CNode) { p.removeChild(c); },
  removeChildFromContainer(c: unknown, child: CNode) { const m = mapContainer(c); if (child.parentNode === m) m.removeChild(child); },
  resetTextContent(el: CElement) { el.textContent = ''; },
  commitTextUpdate(t: CText, _o: string, n: string) { t.data = n; },
  commitUpdate(el: CElement, type: string, prev: Props, next: Props) {
    applyProps(el, prev, next);
    const pt = textChildren(prev), nt = textChildren(next);
    if (nt != null && nt !== pt) el.textContent = nt;
    else if (nt == null && pt != null && next.dangerouslySetInnerHTML == null && type !== 'textarea') { /* children became elements: React clears via resetTextContent */ }
    if (type === 'select' && next.value != null) el.value = String(next.value);
  },
  hideInstance(el: CElement) { el.hidden_ = true; el.style.setProperty('display', 'none', 'important'); },
  hideTextInstance(t: CText) { (t as CText & { _hiddenData?: string })._hiddenData = t.data; t.data = ''; },
  unhideInstance(el: CElement, props: Props) {
    el.hidden_ = false;
    el.style.removeProperty('display');
    const st = props.style as Record<string, unknown> | undefined;
    if (st && st.display != null) el.style.setProperty('display', String(st.display));
  },
  unhideTextInstance(t: CText, text: string) { t.data = text; },
  clearContainer(c: unknown) { const m = mapContainer(c); for (const k of [...m.childNodes]) m.removeChild(k); },
  detachDeletedInstance() {},
  getInstanceFromNode() { return null; },
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  prepareScopeUpdate() {},
  getInstanceFromScope() { return null; },

  setCurrentUpdatePriority(p: number) { currentPriority = p; },
  getCurrentUpdatePriority() { return currentPriority; },
  resolveUpdatePriority() {
    if (currentPriority !== NoEventPriority) return currentPriority;
    const p = reactDomPriority.get();
    if (p) return p;
    const ev = typeof window !== 'undefined' ? window.event : undefined;
    return ev ? eventPriorityOf(ev.type) : DefaultEventPriority;
  },
  resetFormInstance(form: CElement) { form.reset(); },
  requestPostPaintCallback(cb: (t: number) => void) { requestAnimationFrame(() => requestAnimationFrame(t => cb(t))); },
  shouldAttemptEagerTransition() { return false; },
  trackSchedulerEvent() {},
  resolveEventType() { return typeof window !== 'undefined' && window.event ? window.event.type : null; },
  resolveEventTimeStamp() { return typeof window !== 'undefined' && window.event ? window.event.timeStamp : -1.1; },
  maySuspendCommit() { return false; },
  maySuspendCommitOnUpdate() { return false; },
  maySuspendCommitInSyncRender() { return false; },
  preloadInstance() { return true; },
  startSuspendingCommit() { return null; },
  suspendInstance() {},
  suspendOnActiveViewTransition() {},
  waitForCommitToBeReady() { return null; },
  getSuspendedCommitReason() { return null; },
  bindToConsole(methodName: string, args: unknown[]) {
    // eslint-disable-next-line no-console
    return (console as unknown as Record<string, (...a: unknown[]) => unknown>)[methodName].bind(console, ...args);
  },
  // <ViewTransition>: the update happens without the animation
  startViewTransition(_s: unknown, _c: unknown, _t: unknown, mutate: () => void, layout: () => void, _a: unknown, spawned: () => void) { mutate(); layout(); spawned(); return null; },
  startGestureTransition() { return null; },
  stopViewTransition() {},
  addViewTransitionFinishedListener() {},
  applyViewTransitionName() {}, restoreViewTransitionName() {}, cancelViewTransitionName() {}, cancelRootViewTransitionName() {}, restoreRootViewTransitionName() {},
  cloneRootViewTransitionContainer() { return null; }, removeRootViewTransitionClone() {},
  createViewTransitionInstance() { return null; },
  measureInstance() { return null; }, measureClonedInstance() { return null; },
  wasInstanceInViewport() { return true; }, hasInstanceChanged() { return false; }, hasInstanceAffectedParent() { return false; },
  getCurrentGestureOffset() { return 0; },
  createFragmentInstance(fiber: unknown) { return new FragmentRef(fiber as Fibre); },
  updateFragmentInstanceFiber(fiber: unknown, i: FragmentRef) { i._fiber = fiber as Fibre; },
  commitNewChildToFragmentInstance(child: CElement, i: FragmentRef) { i._added(child); },
  deleteChildFromFragmentInstance(child: CElement, i: FragmentRef) { i._removed(child); },
  supportsResources: false,
  supportsSingletons: false,
  supportsTestSelectors: false,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const reconciler = Reconciler(hostConfig as any);

// The reconciler belongs to React 19.3, whose transitions say which types they have. Those of 19.0 to 19.2 do not.
{
  const shared = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { S: ((t: { types?: unknown }, r: unknown) => void) | null } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const finish = shared?.S;
  if (shared && finish) shared.S = (t, r) => { if (t.types === undefined) t.types = null; finish(t, r); };
}

export function withPriority<T>(p: number, fn: () => T): T {
  const prev = currentPriority;
  currentPriority = p;
  try { return fn(); } finally { currentPriority = prev; }
}

type Fibre = { tag: number; stateNode: unknown; child: Fibre | null; sibling: Fibre | null; memoizedState: unknown };
/** What a ref on a <Fragment> gets. */
class FragmentRef {
  _fiber: Fibre;
  private listeners: [string, EventListener, boolean | AddEventListenerOptions | undefined][] = [];
  private observers = new Set<{ observe(e: Element): void; unobserve(e: Element): void }>();
  constructor(f: Fibre) { this._fiber = f; }
  private els(): CElement[] {
    const out: CElement[] = [];
    const walk = (f: Fibre | null) => { for (; f; f = f.sibling) { if (f.tag === 5) out.push(f.stateNode as CElement); else if (f.tag !== 4 && !(f.tag === 22 && f.memoizedState)) walk(f.child); } };
    walk(this._fiber.child);
    return out;
  }
  _added(c: CElement) { for (const l of this.listeners) c.addEventListener(...l); for (const o of this.observers) o.observe(c as unknown as Element); }
  _removed(c: CElement) { for (const l of this.listeners) c.removeEventListener(...l); }
  addEventListener(t: string, f: EventListener, o?: boolean | AddEventListenerOptions) { this.listeners.push([t, f, o]); for (const e of this.els()) e.addEventListener(t, f, o); }
  removeEventListener(t: string, f: EventListener, o?: boolean | AddEventListenerOptions) { this.listeners = this.listeners.filter(l => l[0] !== t || l[1] !== f); for (const e of this.els()) e.removeEventListener(t, f, o); }
  dispatchEvent(ev: Event) { return this.els()[0]?.parentNode?.dispatchEvent(ev) ?? true; }
  private focusables() { return this.els().flatMap(e => [e, ...e.querySelectorAll('*')]); }
  focus(o?: FocusOptions) { for (const e of this.focusables()) { e.focus(o); if (getHost()?.activeElement() === e) return; } }
  focusLast(o?: FocusOptions) { for (const e of this.focusables().reverse()) { e.focus(o); if (getHost()?.activeElement() === e) return; } }
  blur() { const a = getHost()?.activeElement(); if (a && this.els().some(e => e.contains(a))) a.blur(); }
  observeUsing(o: { observe(e: Element): void; unobserve(e: Element): void }) { this.observers.add(o); for (const e of this.els()) o.observe(e as unknown as Element); }
  unobserveUsing(o: { observe(e: Element): void; unobserve(e: Element): void }) { this.observers.delete(o); for (const e of this.els()) o.unobserve(e as unknown as Element); }
  getClientRects() { return this.els().flatMap(e => e.getClientRects()); }
  getRootNode() { return cdoc; }
  compareDocumentPosition(n: CNode) { const e = this.els(); return e.length ? e[0].compareDocumentPosition(n) : 1; }
  scrollIntoView(top = true) { const e = this.els(); (top ? e[0] : e[e.length - 1])?.scrollIntoView(top); }
}

const report = (e: unknown) => (typeof reportError === 'function' ? reportError(e) : console.error(e));
export function createCanvasRoot(container: CElement, o: RootOptions = {}) {
  const dev = process.env.NODE_ENV !== 'production';
  const root = reconciler.createContainer(
    container, 1 /* ConcurrentRoot */, null, false, null, o.identifierPrefix ?? '',
    (e: unknown, info: unknown) => { if (o.onUncaughtError) o.onUncaughtError(e, info as never); else { report(e); if (dev) console.warn('An error occurred in a React component and no error boundary caught it: the root was unmounted.'); } },
    (e: unknown, info: unknown) => { if (o.onCaughtError) o.onCaughtError(e, info as never); else console.error(e); },
    (e: unknown, info: unknown) => { if (o.onRecoverableError) o.onRecoverableError(e, info as never); else report(e); },
    () => {},
    null,
  );
  return {
    render(el: React.ReactNode) { reconciler.updateContainer(el, root, null, null); },
    unmount() { (reconciler as unknown as { updateContainerSync(e: null, r: unknown, p: null, c: null): void }).updateContainerSync(null, root, null, null); reconciler.flushSyncWork(); },
  };
}
