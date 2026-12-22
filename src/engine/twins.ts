// Real elements that have a counterpart ("twin") in the drawn tree: <html>, <body>, the containers given to createRoot
// and createPortal with the elements around them, and real elements an app puts into the drawn tree.
//
// Attributes and styles set on the real element are copied to its twin as they change, so `document.body.style.overflow`,
// a theme class on <html> or `container.dataset` work as in the DOM.

import { canvasHooks, CComment, CElement, CNode, CText, cdoc, ELEMENT_NODE, HTML_NS, SVG_NS, TEXT_NODE } from './dom';
import { registry, twinHook } from '../runtime/listeners';
import { viewHost } from './host';

const twins = new WeakMap<Element, CElement>();
const reals = new WeakMap<CNode, Element>();
/** Twins made from all of a real element's content, which follows it as it changes. */
const deep = new WeakSet<Element>();
/** Containers rendered into: their real content is not shown. */
const containers = new Set<Element>();

export const twinOf = (el: unknown): CElement | null => twins.get(el as Element) ?? null;
export const realOf = (v: CNode): Element | null => reals.get(v) ?? null;

function copyAttr(real: Element, v: CElement, name: string) {
  if (real === document.documentElement && name === 'style') { v.style.cssText = real.getAttribute('style') ?? ''; return; }
  const val = containers.has(real) && name === 'style' ? containerStyle(real) : real.getAttribute(name);
  if (val == null) { if (v.hasAttribute(name)) v.removeAttribute(name); } else if (v.getAttribute(name) !== val) v.setAttribute(name, val);
}
function copyAttrs(real: Element, v: CElement) {
  for (const k of [...v.attrs.keys()]) if (!real.hasAttribute(k)) v.removeAttribute(k);
  for (const a of Array.from(real.attributes)) copyAttr(real, v, a.name);
}

function link(real: Element, v: CElement) {
  twins.set(real, v); reals.set(v, real);
  copyAttrs(real, v);
  if (real.localName === 'canvas') canvasHooks.adopt?.(v, real as HTMLCanvasElement);
}

const observer = typeof MutationObserver !== 'undefined' ? new MutationObserver(recs => apply(recs)) : null;
function apply(recs: MutationRecord[]) {
  const redo = new Set<Element>();
  let moved = false;
  for (const r of recs) {
    const t = r.target as Element;
    const v = twins.get(t);
    if (r.type === 'attributes') { if (v) copyAttr(t, v, r.attributeName!); continue; }
    for (let n: Node | null = t; n; n = n.parentNode) if (deep.has(n as Element)) { redo.add(n as Element); break; }
    if (r.type === 'childList') {
      for (const n of Array.from(r.addedNodes)) if (twins.has(n as Element)) moved = true;
      for (const n of Array.from(r.removedNodes)) { const w = twins.get(n as Element); if (w && !(n as Element).isConnected && !adopted.has(n as Element)) { w.remove(); moved = true; } }
    }
  }
  for (const r of redo) fill(r);
  if (moved) for (const p of waiting) if (p.isConnected) { waiting.delete(p); place(p); }
}
/** Bring twins up to date now (observers report changes only after the current task). */
export function syncTwins() { const r = observer?.takeRecords(); if (r?.length) apply(r); }

/** Portal targets that are not in the page yet. */
const waiting = new Set<Element>();
const adopted = new WeakSet<Element>();

/** Put the twin of a connected element where the element is: inside its parent's twin, in the order of the page. */
function place(real: Element) {
  const v = twins.get(real)!;
  const parent = real.parentElement;
  if (!parent || !real.isConnected) { waiting.add(real); observer?.observe(real, { attributes: true }); return; }
  const pv = twins.get(parent) ?? twinFor(parent);
  let before: CNode | null = null;
  for (let s = real.nextElementSibling; s; s = s.nextElementSibling) { const sv = twins.get(s); if (sv && sv.parentNode === pv) { before = sv; break; } }
  pv.insertBefore(v, before);
}
/** The drawn counterpart of a real element, made on first use (as a container: without the element's own content). */
export function twinFor(real: Element): CElement {
  const had = twins.get(real);
  if (had) return had;
  const v = new CElement(real.localName, real.namespaceURI === SVG_NS ? SVG_NS : HTML_NS);
  link(real, v);
  place(real);
  return v;
}

/** A container's real element is hidden, which its twin must not copy. */
const hiddenBy = new WeakMap<Element, { value: string; prio: string }>();
function containerStyle(real: Element): string | null {
  const st = (real as HTMLElement).style, h = hiddenBy.get(real);
  if (!h) return real.getAttribute('style');
  if (st.getPropertyValue('display') !== 'none' || st.getPropertyPriority('display') !== 'important') {
    // (the app set another display meanwhile: that is the twin's)
    h.value = st.getPropertyValue('display'); h.prio = st.getPropertyPriority('display');
    st.setProperty('display', 'none', 'important');
  }
  const copy = document.createElement('i').style;
  copy.cssText = st.cssText;
  copy.removeProperty('display');
  if (h.value) copy.setProperty('display', h.value, h.prio);
  return copy.cssText || null;
}
export function addContainer(real: Element): CElement {
  const v = twinFor(real);
  containers.add(real);
  look(real, v);
  return v;
}
const looked = new WeakSet<Element>([document.body, document.documentElement]);
function look(real: Element, v: CElement) {
  if (looked.has(real) || deep.has(real)) return;
  looked.add(real); showDrawn(real, v);
}
/** The counterpart of an element a portal renders into. */
export function portalTwin(real: Element): CElement { const v = twinFor(real); look(real, v); return v; }
/** Code that looks into a real element finds the drawn nodes in it (and what `more` gives after them). */
export function showDrawn(real: Element, v: CElement, more: () => Node[] = () => []) {
  const kids = () => [...v.childNodes, ...more()] as unknown as Node[], els = () => kids().filter(n => n.nodeType === ELEMENT_NODE);
  const list = (l: Node[]) => Object.assign(l, { item: (i: number) => l[i] ?? null });
  const get = {
    childNodes: () => list(kids()), children: () => list(els()), childElementCount: () => els().length, firstChild: () => kids()[0] ?? null, lastChild: () => kids().at(-1) ?? null,
    firstElementChild: () => els()[0] ?? null, lastElementChild: () => els().at(-1) ?? null,
  };
  for (const [k, f] of Object.entries(get)) Object.defineProperty(real, k, { configurable: true, get: f });
}
/** Take a container off the screen: what it holds (a loading message, server-rendered HTML) is now drawn. */
export function hideContainer(real: Element) {
  if (hiddenBy.has(real)) return;
  const st = (real as HTMLElement).style;
  hiddenBy.set(real, { value: st.getPropertyValue('display'), prio: st.getPropertyPriority('display') });
  st.setProperty('display', 'none', 'important');
}
export function removeContainer(real: Element) {
  const h = hiddenBy.get(real);
  containers.delete(real); hiddenBy.delete(real);
  if (h) { const st = (real as HTMLElement).style; st.removeProperty('display'); if (h.value) st.setProperty('display', h.value, h.prio); }
}
export const allContainers = () => containers;

/** A real element put into the drawn tree: a copy of it and its content that follows its changes. */
export function adopt(real: Element): CElement {
  const had = twins.get(real);
  if (had) return had;
  const v = new CElement(real.localName, real.namespaceURI === SVG_NS ? SVG_NS : HTML_NS);
  adopted.add(real); deep.add(real);
  link(real, v);
  fill(real);
  observer?.observe(real, { attributes: true, childList: true, characterData: true, subtree: true });
  delegate(real, v);
  return v;
}
function fill(real: Element) {
  const v = twins.get(real);
  if (!v) return;
  const keep = new Set<CNode>();
  let at = 0;
  for (const c of Array.from(real.childNodes)) {
    let k: CNode | null = null;
    if (c.nodeType === ELEMENT_NODE) {
      const e = c as Element;
      k = twins.get(e) ?? null;
      if (!k) { const n = new CElement(e.localName, e.namespaceURI === SVG_NS ? SVG_NS : HTML_NS); k = n; link(e, n); delegate(e, n); }
      fill(e);
    } else if (c.nodeType === TEXT_NODE) {
      const old = v.childNodes[at];
      if (old?.nodeType === TEXT_NODE) { (old as CText).data = (c as Text).data; k = old; } else k = new CText((c as Text).data);
    } else if (c.nodeType === 8) k = new CComment((c as Comment).data);
    if (!k) continue;
    keep.add(k);
    if (v.childNodes[at] !== k) v.insertBefore(k, v.childNodes[at] ?? null);
    at++;
  }
  for (const k of [...v.childNodes]) if (!keep.has(k)) v.removeChild(k);
}
/** Code that holds the real element asks it for its place and size: its twin has them. */
function delegate(real: Element, v: CElement) {
  const def = (k: string, get: () => unknown) => Object.defineProperty(real, k, { configurable: true, get });
  for (const k of ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft', 'offsetParent', 'clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight'] as const) def(k, () => v[k]);
  Object.defineProperty(real, 'getBoundingClientRect', { configurable: true, value: () => v.getBoundingClientRect() });
  if (adopted.has(real)) { def('parentNode', () => v.parentNode); def('parentElement', () => v.parentNode); def('isConnected', () => v.isConnected); Object.defineProperty(real, 'remove', { configurable: true, value: () => v.remove() });
    // (its place is in the drawn tree, so what goes by that asks its twin)
    const self = (n: CNode | null) => (n ? realOf(n) ?? n : null);
    for (const k of ['nextSibling', 'previousSibling', 'nextElementSibling', 'previousElementSibling'] as const) def(k, () => self(v[k]));
    const call = (k: string, f: (...a: never[]) => unknown) => Object.defineProperty(real, k, { configurable: true, value: f });
    for (const k of ['before', 'after', 'replaceWith'] as const) call(k, (...a: (CNode | string)[]) => v[k](...a));
    call('compareDocumentPosition', (n: CNode) => v.compareDocumentPosition(n));
    call('closest', (sel: string) => self(v.closest(sel)));
  }
}

/** Link the page's own elements. */
export function linkPage() {
  link(document.documentElement, cdoc.documentElement);
  link(document.body, cdoc.body);
  if (document.head) { twins.set(document.head, cdoc.head); reals.set(cdoc.head, document.head); }
  for (const l of registry.get(document.body) ?? []) cdoc.body.addEventListener(l.type, l.fn, l);
  registry.delete(document.body);
  observer?.observe(document.documentElement, { attributes: true });
  observer?.observe(document.body, { attributes: true, childList: true, subtree: true });
  twinHook.of = t => (t instanceof Element || (t as Node).nodeType === 1 ? twins.get(t as Element) ?? null : null);
}

const IGNORED = new Set(['script', 'style', 'link', 'meta', 'template', 'noscript', 'title', 'base']);
/** Content around a container that the DOM shows and the drawn page would cover, or null. */
export function contentAround(container: Element): string | null {
  for (let n: Element = container; n !== document.body && n.parentElement; n = n.parentElement) {
    for (const s of Array.from(n.parentElement.childNodes)) {
      if (s === n || s === viewHost()) continue;
      if (s.nodeType === TEXT_NODE) { if (/\S/.test((s as Text).data)) return 'there is text next to the root container'; continue; }
      if (s.nodeType !== ELEMENT_NODE) continue;
      const e = s as HTMLElement;
      if (IGNORED.has(e.localName) || containers.has(e) || twins.has(e)) continue;
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      if (r.width <= 1 || r.height <= 1 || cs.position === 'fixed' || cs.position === 'absolute' || cs.visibility === 'hidden' || +cs.opacity === 0) continue;
      return `there is other content next to the root container: <${e.localName}${e.id ? ` id="${e.id}"` : ''}>`;
    }
  }
  return null;
}
