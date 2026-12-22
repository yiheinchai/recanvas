// Virtual DOM nodes for the canvas renderer.
//
// These are plain JS objects with a DOM-like API: what refs, imperative code and
// libraries use of Element, Node and Text. They are never inserted into the
// browser's document: style, layout and paint are done by the canvas engine from
// this tree.

import { parseHTML, serializeHTML } from './html';
import type { ComputedStyle } from './css/computed';
import type { Box } from './layout/box';
import { checkAll, elementsOf, failing, formOf, messageOf, resetControls, setCustom, validityOf, valueAsNumber, willValidate } from './forms';

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const COMMENT_NODE = 8;
export const DOCUMENT_FRAGMENT_NODE = 11;

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const HTML_NS = 'http://www.w3.org/1999/xhtml';

type Listener = { type: string; fn: EventListenerOrEventListenerObject; capture: boolean; once: boolean; passive: boolean };

export interface Host {
  invalidateStyle(node: CNode, subtree: boolean): void;
  attrInvalidate(el: CElement, name: string, oldV: string | null, newV: string | null): void;
  childrenChanged(parent: CNode): void;
  invalidateLayout(node: CNode): void;
  /** The state of a form control (its value, whether it is checked, valid...) changed. */
  invalidateForm(el: CElement): void;
  invalidatePaint(): void;
  /** Only this element's painting changed. */
  damageElement?(el: CElement): void;
  /** Something may have changed: compare boxes to find what to repaint. */
  requestDiff?(): void;
  nodeRemoved(node: CNode): void;
  nodeInserted(node: CNode): void;
  rectOf(el: CElement): { x: number; y: number; width: number; height: number } | null;
  scrollOf(el: CElement): { scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number; clientTop: number; clientLeft: number; offsetWidth: number; offsetHeight: number; offsetTop: number; offsetLeft: number; offsetParent: CElement | null };
  setScroll(el: CElement, left: number | null, top: number | null, smooth: boolean): void;
  scrollIntoView(el: CElement, opts: ScrollIntoViewOptions | boolean | undefined): void;
  focus(el: CElement | null, opts?: FocusOptions): void;
  activeElement(): CElement | null;
  computedStyleOf(el: CElement, pseudo?: string | null): ComputedStyle | null;
  click(el: CElement): void;
  rangeRects?(node: CNode, start: number, end: number): DOMRect[];
}

let host: Host | null = null;
export function setHost(h: Host) { host = h; }
export function getHost() { return host; }

/** Told about changes while something observes drawn nodes (see mutations.ts). */
export const treeHooks: {
  child?: (parent: CNode, added: CNode | null, removed: CNode | null, prev: CNode | null, next: CNode | null) => void;
  attr?: (el: CElement, name: string, old: string | null) => void;
  text?: (n: CText, old: string) => void;
} = {};

/** Told what changed, for the accessibility copy (see mirror.ts): 1 attributes and state, 2 children, 4 text. */
export const mirrorHooks: { mark?: (n: CNode, what: number) => void } = {};

let nodeSeq = 1;

export class CNode {
  static ELEMENT_NODE = 1; static TEXT_NODE = 3; static COMMENT_NODE = 8; static DOCUMENT_NODE = 9; static DOCUMENT_FRAGMENT_NODE = 11;
  static DOCUMENT_POSITION_PRECEDING = 2; static DOCUMENT_POSITION_FOLLOWING = 4; static DOCUMENT_POSITION_CONTAINS = 8; static DOCUMENT_POSITION_CONTAINED_BY = 16;
  readonly ELEMENT_NODE = 1; readonly TEXT_NODE = 3; readonly COMMENT_NODE = 8; readonly DOCUMENT_NODE = 9;
  id_ = nodeSeq++;
  nodeType: number;
  parentNode: CElement | null = null;
  childNodes: CNode[] = [];
  listeners: Listener[] | null = null;
  // engine data
  box: Box | null = null;
  /** Layout: this node's box must be rebuilt / some descendant's box must be rebuilt. */
  _ld = false; _ldd = false;
  /** Cached position in the parent's childNodes (_i) and among its element children (_ei), valid while the parent's
   * child-list version (_kv) equals the version they were computed at (_eiv on the parent). Appends keep them valid. */
  _i = -1; _ei = -1;
  _kv = 0; _eiv = -1; _ecount = 0;
  constructor(nodeType: number) { this.nodeType = nodeType; }

  /** Recompute the cached indices of this node's children. */
  _reindex() {
    const kids = this.childNodes;
    let e = 0;
    for (let i = 0; i < kids.length; i++) { const k = kids[i]; k._i = i; k._ei = k.nodeType === ELEMENT_NODE ? e++ : -1; }
    this._ecount = e;
    this._eiv = this._kv;
  }
  /** Index in the parent's childNodes (-1 without a parent). */
  _index(): number {
    const p = this.parentNode;
    if (!p) return -1;
    if (p._eiv !== p._kv || p.childNodes[this._i] !== this) p._reindex();
    return this._i;
  }
  /** 0-based index among the parent's element children. */
  _elIndex(): number {
    const p = this.parentNode;
    if (!p) return 0;
    if (p._eiv !== p._kv || p.childNodes[this._i] !== this) p._reindex();
    return this._ei;
  }
  /** Number of element children. */
  _elCount(): number { if (this._eiv !== this._kv) this._reindex(); return this._ecount; }

  get ownerDocument(): Document { return appDocument(); }
  get isConnected(): boolean { let n: CNode | null = this; while (n) { if (n === cdoc.documentElement) return true; n = n.parentNode; } return false; }
  get parentElement(): CElement | null { const p = this.parentNode as unknown as { nodeType?: number } | null; return p && p.nodeType === 1 ? this.parentNode : null; }
  get firstChild(): CNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): CNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling(): CNode | null { const p = this.parentNode; if (!p) return null; return p.childNodes[this._index() + 1] ?? null; }
  get previousSibling(): CNode | null { const p = this.parentNode; if (!p) return null; const i = this._index(); return i > 0 ? p.childNodes[i - 1] : null; }
  get nextElementSibling(): CElement | null { const p = this.parentNode; if (!p) return null; const k = p.childNodes; for (let i = this._index() + 1; i < k.length; i++) if (k[i].nodeType === ELEMENT_NODE) return k[i] as CElement; return null; }
  get previousElementSibling(): CElement | null { const p = this.parentNode; if (!p) return null; const k = p.childNodes; for (let i = this._index() - 1; i >= 0; i--) if (k[i].nodeType === ELEMENT_NODE) return k[i] as CElement; return null; }
  get nodeName(): string { return '#node'; }
  get textContent(): string { return ''; }
  set textContent(_v: string) { /* overridden */ }
  get nodeValue(): string | null { return null; }
  hasChildNodes() { return this.childNodes.length > 0; }
  getRootNode(): CNode | Document { let n: CNode = this; while (n.parentNode && (n.parentNode as unknown) !== cdoc) n = n.parentNode; return n === cdoc.documentElement ? appDocument() : n; }

  contains(other: unknown): boolean {
    let n = inTree(other);
    if (!n) return false;
    while (n) { if (n === this) return true; n = n.parentNode; }
    return false;
  }
  compareDocumentPosition(other: CNode): number {
    const at = inTree(other); if (!at) return 1 | 32;
    other = at;
    if (other === this) return 0;
    if (this.contains(other)) return 20; // CONTAINED_BY | FOLLOWING
    if (other.contains(this)) return 10; // CONTAINS | PRECEDING
    const pa: CNode[] = []; for (let n: CNode | null = this; n; n = n.parentNode) pa.unshift(n);
    const pb: CNode[] = []; for (let n: CNode | null = other; n; n = n.parentNode) pb.unshift(n);
    let i = 0; while (pa[i] && pa[i] === pb[i]) i++;
    if (i === 0) return 1 | 32;
    const parent = pa[i - 1];
    return parent.childNodes.indexOf(pa[i]) < parent.childNodes.indexOf(pb[i]) ? 4 : 2;
  }

  // ---- tree mutation ----
  appendChild<T extends CNode>(child: T): T { return this.insertBefore(child, null); }
  insertBefore<T extends CNode>(child: T, ref: CNode | null): T {
    if (!(child instanceof CNode)) child = adoptForeign(child) as unknown as T;
    if (ref && !(ref instanceof CNode)) ref = inTree(ref);
    if (child.nodeType === DOCUMENT_FRAGMENT_NODE) {
      const kids = [...child.childNodes];
      for (const k of kids) this.insertBefore(k, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    const self = this as unknown as CElement;
    child.parentNode = self;
    if (ref && ref.parentNode === self) {
      const i = ref._index();
      this.childNodes.splice(i, 0, child);
      this._kv++; treeV++;
    } else {
      // an append keeps the cached indices of the other children valid
      const valid = this._eiv === this._kv;
      this.childNodes.push(child);
      this._kv++; treeV++;
      if (valid) { child._i = this.childNodes.length - 1; child._ei = child.nodeType === ELEMENT_NODE ? this._ecount++ : -1; this._eiv = this._kv; }
    }
    host?.nodeInserted(child);
    host?.childrenChanged(this as unknown as CNode);
    mirrorHooks.mark?.(this as unknown as CNode, 2);
    treeHooks.child?.(this, child, null, child.previousSibling, child.nextSibling);
    return child;
  }
  removeChild<T extends CNode>(child: T): T {
    if (!(child instanceof CNode)) child = adoptForeign(child) as unknown as T;
    const i = child.parentNode === (this as unknown as CElement) ? child._index() : -1;
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      this._kv++; treeV++;
      child.parentNode = null;
      host?.nodeRemoved(child);
      host?.childrenChanged(this as unknown as CNode);
      mirrorHooks.mark?.(this as unknown as CNode, 2);
      treeHooks.child?.(this, null, child, this.childNodes[i - 1] ?? null, this.childNodes[i] ?? null);
    }
    return child;
  }
  replaceChild<T extends CNode>(newChild: CNode, oldChild: T): T { this.insertBefore(newChild, oldChild); return this.removeChild(oldChild); }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(...nodes: (CNode | string)[]) {
    const p = this.parentNode; if (!p) return;
    const next = this.nextSibling;
    p.removeChild(this);
    for (const n of nodes) p.insertBefore(typeof n === 'string' ? new CText(n) : n, next);
  }
  before(...nodes: (CNode | string)[]) { const p = this.parentNode; if (!p) return; for (const n of nodes) p.insertBefore(typeof n === 'string' ? new CText(n) : n, this); }
  after(...nodes: (CNode | string)[]) { const p = this.parentNode; if (!p) return; const nx = this.nextSibling; for (const n of nodes) p.insertBefore(typeof n === 'string' ? new CText(n) : n, nx); }
  normalize() {
    for (let i = 0; i < this.childNodes.length; i++) {
      const c = this.childNodes[i];
      if (c.nodeType === TEXT_NODE) {
        const t = c as CText;
        while (this.childNodes[i + 1]?.nodeType === TEXT_NODE) { t.data += (this.childNodes[i + 1] as CText).data; this.childNodes.splice(i + 1, 1); this._kv++; treeV++; }
        if (!t.data) { this.childNodes.splice(i, 1); this._kv++; treeV++; i--; }
      } else c.normalize();
    }
  }
  cloneNode(deep = false): CNode { void deep; return new CNode(this.nodeType); }

  // ---- events ----
  addEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
    if (!fn) return;
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    const once = typeof opts === 'object' && !!opts?.once;
    const passive = typeof opts === 'object' && !!opts?.passive;
    this.listeners ||= [];
    if (this.listeners.some(l => l.type === type && l.fn === fn && l.capture === capture)) return;
    this.listeners.push({ type, fn, capture, once, passive });
    const signal = typeof opts === 'object' ? opts?.signal : undefined;
    if (signal) signal.addEventListener('abort', () => this.removeEventListener(type, fn, { capture }));
  }
  removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
    if (!this.listeners || !fn) return;
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  dispatchEvent(ev: Event): boolean {
    // script-dispatched events reach React props and default actions too, as with React DOM
    if (eventHooks.dispatch && this.isConnected) return eventHooks.dispatch(this, ev);
    dispatchVirtualEvent(this, ev as unknown as VirtualEventLike);
    return !ev.defaultPrevented;
  }
}

export const eventHooks: { dispatch?: (t: CNode, ev: Event) => boolean } = {};

export interface VirtualEventLike {
  type: string; target?: unknown; currentTarget?: unknown; eventPhase?: number; bubbles?: boolean;
  defaultPrevented?: boolean; cancelBubble?: boolean; _stopImmediate?: boolean;
  stopPropagation?: () => void;
}

/** Calls addEventListener-registered listeners along the virtual path (capture → target → bubble). */
export function dispatchVirtualEvent(target: CNode, ev: VirtualEventLike, path?: CNode[]) {
  const p = path ?? composedPath(target);
  const def = (k: string, v: unknown) => { try { Object.defineProperty(ev, k, { value: v, configurable: true, writable: true }); } catch { /* ignore */ } };
  def('target', target);
  const stopped = () => !!(ev.cancelBubble || (ev as { _stopped?: boolean })._stopped);
  const invoke = (n: CNode, capturePhase: boolean, atTarget: boolean) => {
    if (!n.listeners) return;
    def('currentTarget', n);
    def('eventPhase', atTarget ? 2 : capturePhase ? 1 : 3);
    for (const l of [...n.listeners]) {
      if (l.type !== ev.type) continue;
      if (!atTarget && l.capture !== capturePhase) continue;
      if (l.once) n.removeEventListener(l.type, l.fn, { capture: l.capture });
      try {
        if (typeof l.fn === 'function') l.fn.call(n, ev as unknown as Event);
        else l.fn.handleEvent(ev as unknown as Event);
      } catch (err) { setTimeout(() => { throw err; }); }
      if (ev._stopImmediate) return;
    }
  };
  for (let i = p.length - 1; i > 0; i--) { invoke(p[i], true, false); if (stopped()) return; }
  invoke(p[0], false, true); if (stopped()) return;
  if (ev.bubbles !== false) for (let i = 1; i < p.length; i++) { invoke(p[i], false, false); if (stopped()) return; }
}

export function composedPath(n: CNode): CNode[] {
  const out: CNode[] = [];
  for (let c: CNode | null = n; c; c = c.parentNode) out.push(c);
  return out;
}

/** Real DOM nodes handed to the virtual tree: text/fragments are converted; elements become foreign layers or copies. */
export const foreignHooks: { element?: (el: Element) => CNode; find?: (el: unknown) => CNode | null } = {};
/** The node of this tree that `n` is, or stands for when it is an element of the browser's. */
function inTree(n: unknown): CNode | null {
  if (n instanceof CNode) return n;
  return n ? foreignHooks.find?.(n) ?? null : null;
}
export function adoptForeign(n: unknown): CNode {
  const node = n as Node;
  if (node && node.nodeType === TEXT_NODE) return new CText((node as Text).data);
  if (node && node.nodeType === COMMENT_NODE) return new CComment((node as Comment).data);
  if (node && node.nodeType === DOCUMENT_FRAGMENT_NODE) {
    const f = new CFragment();
    for (const c of Array.from(node.childNodes)) f.appendChild(adoptForeign(c));
    return f;
  }
  if (node && node.nodeType === ELEMENT_NODE) {
    if (foreignHooks.element) return foreignHooks.element(node as Element);
    const el = node as Element;
    const ns = el.namespaceURI === SVG_NS ? SVG_NS : HTML_NS;
    const c = new CElement(el.localName, ns);
    for (const a of Array.from(el.attributes)) c.setAttribute(a.name, a.value);
    for (const k of Array.from(el.childNodes)) c.appendChild(adoptForeign(k));
    return c;
  }
  throw new TypeError("Failed to execute 'insertBefore': parameter is not a Node");
}

export class CText extends CNode {
  private _data: string;
  constructor(data: string) { super(TEXT_NODE); this._data = data; }
  get data() { return this._data; }
  set data(v: string) { v = String(v); if (v === this._data) return; const old = this._data; this._data = v; host?.invalidateLayout(this); mirrorHooks.mark?.(this, 4); treeHooks.text?.(this, old); }
  get nodeName() { return '#text'; }
  get nodeValue() { return this._data; }
  set nodeValue(v: string | null) { this.data = v ?? ''; }
  get textContent() { return this._data; }
  set textContent(v: string) { this.data = v ?? ''; }
  get wholeText() { return this._data; }
  get length() { return this._data.length; }
  splitText(offset: number): CText {
    const rest = new CText(this._data.slice(offset));
    this.data = this._data.slice(0, offset);
    this.parentNode?.insertBefore(rest, this.nextSibling);
    return rest;
  }
  substringData(o: number, c: number) { return this._data.substr(o, c); }
  appendData(s: string) { this.data = this._data + s; }
  cloneNode() { return new CText(this._data); }
}

export class CComment extends CNode {
  data: string;
  constructor(data: string) { super(COMMENT_NODE); this.data = data; }
  get nodeName() { return '#comment'; }
  get textContent() { return this.data; }
  cloneNode() { return new CComment(this.data); }
}

export class CFragment extends CNode {
  constructor() { super(DOCUMENT_FRAGMENT_NODE); }
  get nodeName() { return '#document-fragment'; }
  get textContent(): string { return this.childNodes.map(c => c.textContent).join(''); }
  get children(): CElement[] { return this.childNodes.filter(c => c.nodeType === ELEMENT_NODE) as CElement[]; }
  querySelector(sel: string) { return querySelectorImpl(this, sel, true)[0] ?? null; }
  querySelectorAll(sel: string) { return querySelectorImpl(this, sel, false); }
  cloneNode(deep = false) { const f = new CFragment(); if (deep) for (const c of this.childNodes) f.appendChild(c.cloneNode(true)); return f; }
}

/** Changes whenever any node gains or loses a child. */
let treeV = 0;
/** Attributes `[name]` queries were made for, and how often each was added or removed anywhere. */
const queried = new Map<string, number>();
const attrLists = new WeakMap<CNode, Map<string, { tree: number; attr: number; list: CElement[] }>>();
/** All elements in `root` with an attribute: cached, since pages with many marked elements ask for them often. */
function withAttr(root: CNode, name: string): CElement[] {
  let m = attrLists.get(root);
  if (!m) attrLists.set(root, m = new Map());
  const v = queried.get(name) ?? 0, had = m.get(name);
  if (had && had.tree === treeV && had.attr === v) return had.list;
  queried.set(name, v);
  const list: CElement[] = [];
  const walk = (n: CNode) => { const kids = n.childNodes; for (let i = 0; i < kids.length; i++) { const c = kids[i]; if (c.nodeType === ELEMENT_NODE) { if ((c as CElement).attrs.has(name)) list.push(c as CElement); walk(c); } } };
  walk(root);
  if (m.size > 20) m.clear();
  m.set(name, { tree: treeV, attr: v, list });
  return list;
}

const kebabs = new Map<string, string>();
function camelToKebab(s: string) {
  let k = kebabs.get(s);
  if (k === undefined) { k = toKebab(s); if (kebabs.size < 5000) kebabs.set(s, k); }
  return k;
}
function toKebab(s: string) {
  if (s.startsWith('--')) return s;
  if (s === 'cssFloat') return 'float';
  return s.replace(/[A-Z]/g, m => '-' + m.toLowerCase()).replace(/^(webkit|moz|ms)-/, '-$1-');
}
export { camelToKebab };

/** CSSStyleDeclaration-like proxy over an element's inline style map. */
function makeStyleProxy(el: CElement): CSSStyleDeclaration {
  const api = {
    setProperty(name: string, value: string | null, prio?: string) {
      // (as in the DOM, writing what is already there changes nothing: no restyle)
      if (value == null || value === '') {
        if (!el.inlineStyle.has(name)) return;
        el.inlineStyle.delete(name); el.inlineImportant.delete(name);
      } else {
        const v = String(value), imp = prio === 'important';
        if (el.inlineStyle.get(name) === v && el.inlineImportant.has(name) === imp) return;
        el.inlineStyle.set(name, v); if (imp) el.inlineImportant.add(name); else el.inlineImportant.delete(name);
      }
      el.styleChanged();
    },
    getPropertyValue(name: string) { return el.inlineStyle.get(name) ?? ''; },
    getPropertyPriority(name: string) { return el.inlineImportant.has(name) ? 'important' : ''; },
    removeProperty(name: string) { if (!el.inlineStyle.has(name)) return ''; const v = el.inlineStyle.get(name)!; el.inlineStyle.delete(name); el.inlineImportant.delete(name); el.styleChanged(); return v; },
    item(i: number) { return [...el.inlineStyle.keys()][i] ?? ''; },
    get length() { return el.inlineStyle.size; },
    get cssText() { return [...el.inlineStyle].map(([k, v]) => `${k}: ${v}${el.inlineImportant.has(k) ? ' !important' : ''};`).join(' '); },
    set cssText(v: string) {
      el.inlineStyle.clear(); el.inlineImportant.clear();
      for (const [k, val, imp] of splitDeclarations(v)) { el.inlineStyle.set(k, val); if (imp) el.inlineImportant.add(k); }
      el.styleChanged();
    },
  };
  return new Proxy(api as unknown as CSSStyleDeclaration, {
    get(t, k) {
      if (typeof k === 'symbol') return undefined;
      if (k in t) return (t as unknown as Record<string, unknown>)[k];
      return el.inlineStyle.get(camelToKebab(k)) ?? '';
    },
    set(t, k, v) {
      if (typeof k === 'symbol') return true;
      if (k === 'cssText') { (t as unknown as { cssText: string }).cssText = v; return true; }
      const name = camelToKebab(k);
      if (v == null || v === '') { if (!el.inlineStyle.has(name)) return true; el.inlineStyle.delete(name); el.inlineImportant.delete(name); }
      else { const sv = String(v); if (el.inlineStyle.get(name) === sv && !el.inlineImportant.has(name)) return true; el.inlineStyle.set(name, sv); el.inlineImportant.delete(name); }
      el.styleChanged();
      return true;
    },
  });
}

export function splitDeclarations(text: string): [string, string, boolean][] {
  const out: [string, string, boolean][] = [];
  let depth = 0, quote = '', start = 0;
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  for (const p of parts) {
    const c = p.indexOf(':');
    if (c < 0) continue;
    const name = p.slice(0, c).trim();
    let value = p.slice(c + 1).trim();
    if (!name || !value) continue;
    let imp = false;
    const m = /!\s*important\s*$/i.exec(value);
    if (m) { imp = true; value = value.slice(0, m.index).trim(); }
    out.push([name.startsWith('--') ? name : name.toLowerCase(), value, imp]);
  }
  return out;
}

class ClassList {
  private el: CElement;
  constructor(el: CElement) { this.el = el; }
  private s = '';
  private l: string[] = [];
  private get tokens(): readonly string[] {
    const s = this.el.attrs.get('class') || '';
    if (s !== this.s) { this.l = s.split(/\s+/).filter(Boolean); this.s = s; }
    return this.l;
  }
  private get list() { return this.tokens.slice(); }
  private set list(v: string[]) { this.el.setAttribute('class', v.join(' ')); }
  contains(c: string) { return this.tokens.includes(c); }
  add(...cs: string[]) { const l = this.list; let ch = false; for (const c of cs) if (!l.includes(c)) { l.push(c); ch = true; } if (ch) this.list = l; }
  remove(...cs: string[]) { const l = this.list; const n = l.filter(c => !cs.includes(c)); if (n.length !== l.length) this.list = n; }
  toggle(c: string, force?: boolean) { const has = this.contains(c); const want = force ?? !has; if (want && !has) this.add(c); else if (!want && has) this.remove(c); return want; }
  replace(a: string, b: string) { const l = this.list; const i = l.indexOf(a); if (i < 0) return false; l[i] = b; this.list = l; return true; }
  get length() { return this.list.length; }
  item(i: number) { return this.list[i] ?? null; }
  get value() { return this.el.getAttribute('class') || ''; }
  toString() { return this.value; }
  [Symbol.iterator]() { return this.list[Symbol.iterator](); }
  forEach(fn: (c: string, i: number) => void) { this.list.forEach(fn); }
}

const dataAttrs = new Map<string, string>();
function datasetProxy(el: CElement): DOMStringMap {
  const toAttr = (k: string) => {
    let a = dataAttrs.get(k);
    if (a === undefined) { a = 'data-' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()); if (dataAttrs.size < 5000) dataAttrs.set(k, a); }
    return a;
  };
  return new Proxy({} as DOMStringMap, {
    get(_t, k) { if (typeof k !== 'string') return undefined; return el.getAttribute(toAttr(k)) ?? undefined; },
    set(_t, k, v) { if (typeof k === 'string') el.setAttribute(toAttr(k), String(v)); return true; },
    deleteProperty(_t, k) { if (typeof k === 'string') el.removeAttribute(toAttr(k)); return true; },
    has(_t, k) { return typeof k === 'string' && el.hasAttribute(toAttr(k)); },
    ownKeys() { return [...el.attrs.keys()].filter(a => a.startsWith('data-')).map(a => a.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())); },
    getOwnPropertyDescriptor(_t, k) {
      if (typeof k !== 'string') return undefined;
      const v = el.getAttribute(toAttr(k));
      return v == null ? undefined : { value: v, enumerable: true, configurable: true, writable: true };
    },
  });
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
export { VOID as VOID_ELEMENTS };

export class CElement extends CNode {
  readonly localName: string;
  readonly namespaceURI: string;
  attrs = new Map<string, string>();
  /** Class tokens cached for the class attribute they were split from (css/selector classSet). */
  _clsS: string | undefined = undefined;
  _clsSet: Set<string> | undefined = undefined;
  inlineStyle = new Map<string, string>();
  inlineImportant = new Set<string>();
  /** React props (event handlers etc.) for elements created by the reconciler. */
  props: Record<string, unknown> = {};
  // engine state
  computed: ComputedStyle | null = null;
  pseudo: { before?: ComputedStyle | null; after?: ComputedStyle | null; placeholder?: ComputedStyle | null; marker?: ComputedStyle | null; backdrop?: ComputedStyle | null } = {};
  styleDirty = true;
  /** Something below it may need restyling (then so says every ancestor). */
  _sd = false;
  /** The first child left for later while a new page is laid out in steps (Engine.deferred). */
  _from: CNode | null = null;
  /** Shown in a layer of its own that the compositor animates ('page': the whole page's layer). */
  _layer: false | 'page' | 'own' = false;
  scrollX_ = 0; scrollY_ = 0;
  // form state
  _value: string | null = null;
  _checked: boolean | null = null;
  selectionStart_ = 0; selectionEnd_ = 0; selectionDirection_: 'forward' | 'backward' | 'none' = 'none';
  hidden_ = false; // React Suspense hideInstance
  private _style?: CSSStyleDeclaration;
  private _classList?: ClassList;
  private _dataset?: DOMStringMap;
  // image state
  _img?: { src: string; x: number; bitmap: CanvasImageSource | null; w: number; h: number; failed: boolean };

  constructor(tag: string, ns = HTML_NS) {
    super(ELEMENT_NODE);
    this.namespaceURI = ns;
    this.localName = ns === HTML_NS ? tag.toLowerCase() : tag;
  }
  get tagName() { return this.namespaceURI === HTML_NS ? this.localName.toUpperCase() : this.localName; }
  get nodeName() { return this.tagName; }
  get isSvg() { return this.namespaceURI === SVG_NS; }

  get style(): CSSStyleDeclaration { return (this._style ||= makeStyleProxy(this)); }
  set style(v: string | CSSStyleDeclaration) { if (typeof v === 'string') this.style.cssText = v; }
  get classList() { return (this._classList ||= new ClassList(this)) as unknown as DOMTokenList; }
  get dataset() { return (this._dataset ||= datasetProxy(this)); }
  get className(): string {
    // (an SVG element's is an object, as `typeof el.className === 'string'` checks expect)
    if (this.isSvg) { const el = this; return (this._svgClass ??= { get baseVal() { return el.getAttribute('class') ?? ''; }, set baseVal(v: string) { el.setAttribute('class', v); }, get animVal() { return el.getAttribute('class') ?? ''; } }) as unknown as string; }
    return this.getAttribute('class') ?? '';
  }
  private _svgClass?: { baseVal: string; readonly animVal: string };
  set className(v: string) { this.setAttribute('class', v); }
  get id(): string { return this.getAttribute('id') ?? ''; }
  set id(v: string) { this.setAttribute('id', v); }
  get title(): string { return this.getAttribute('title') ?? ''; }
  set title(v: string) { this.setAttribute('title', v); }
  get href(): string { const h = this.getAttribute('href'); if (h == null) return ''; try { return new URL(h, location.href).href; } catch { return h; } }
  set href(v: string) { this.setAttribute('href', v); }
  get src(): string { const h = this.getAttribute('src'); if (h == null) return ''; try { return new URL(h, location.href).href; } catch { return h; } }
  set src(v: string) { this.setAttribute('src', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v: boolean) { this.toggleAttribute('hidden', v); }
  get tabIndex(): number {
    const t = this.getAttribute('tabindex');
    if (t != null && t !== '') return parseInt(t, 10);
    return isNaturallyFocusable(this) ? 0 : -1;
  }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)); }
  get disabled(): boolean { return this.hasAttribute('disabled'); }
  set disabled(v: boolean) { this.toggleAttribute('disabled', !!v); }
  get type(): string { const t = this.getAttribute('type'); if (this.localName === 'button') return t || 'submit'; if (this.localName === 'input') return (t || 'text').toLowerCase(); return t || ''; }
  set type(v: string) { this.setAttribute('type', v); }
  get name() { return this.getAttribute('name') ?? ''; }
  set name(v: string) { this.setAttribute('name', v); }
  get placeholder() { return this.getAttribute('placeholder') ?? ''; }
  set placeholder(v: string) { this.setAttribute('placeholder', v); }
  get readOnly() { return this.hasAttribute('readonly'); }
  set readOnly(v: boolean) { this.toggleAttribute('readonly', !!v); }
  get required() { return this.hasAttribute('required'); }
  set required(v: boolean) { this.toggleAttribute('required', !!v); }
  get multiple() { return this.hasAttribute('multiple'); }
  set multiple(v: boolean) { this.toggleAttribute('multiple', !!v); }
  get open() { return this.hasAttribute('open'); }
  set open(v: boolean) { this.toggleAttribute('open', v); }
  get download() { return this.getAttribute('download') ?? ''; }
  set download(v: string) { this.setAttribute('download', v); }
  get target() { return this.getAttribute('target') ?? ''; }
  get rel() { return this.getAttribute('rel') ?? ''; }
  get lang() { return this.getAttribute('lang') ?? ''; }
  get dir() { return this.getAttribute('dir') ?? ''; }
  get alt() { return this.getAttribute('alt') ?? ''; }
  set alt(v: string) { this.setAttribute('alt', v); }
  get colSpan() { return parseInt(this.getAttribute('colspan') || '1', 10) || 1; }
  get rowSpan() { return parseInt(this.getAttribute('rowspan') || '1', 10) || 1; }
  get form(): CElement | null { return formOf(this); }
  get labels(): CElement[] { const id = this.id; const out: CElement[] = []; if (id) out.push(...(cdoc.querySelectorAll(`label[for="${cssEscape(id)}"]`) as CElement[])); const l = this.closest('label'); if (l && !out.includes(l)) out.push(l); return out; }
  get naturalWidth() { return this._img?.w ?? 0; }
  get naturalHeight() { return this._img?.h ?? 0; }
  get currentSrc() { return this._img?.src ?? ''; }
  get complete() { return !!this._img && (!!this._img.bitmap || this._img.failed); }
  get width(): number { if (this.localName === 'canvas') return canvasSize(this, 'width', 300); if (this.localName === 'img') { const r = host?.rectOf(this); return r ? Math.round(r.width) : (parseInt(this.getAttribute('width') || '0', 10) || 0); } return parseInt(this.getAttribute('width') || '0', 10) || 0; }
  get height(): number { if (this.localName === 'canvas') return canvasSize(this, 'height', 150); if (this.localName === 'img') { const r = host?.rectOf(this); return r ? Math.round(r.height) : (parseInt(this.getAttribute('height') || '0', 10) || 0); } return parseInt(this.getAttribute('height') || '0', 10) || 0; }
  // a <canvas>'s width/height are its bitmap size (attributes), passed on to the real backing canvas once it has a context
  set width(v: number) { this.setAttribute('width', String(Math.max(0, Math.floor(+v) || 0))); canvasHooks.resize?.(this); }
  set height(v: number) { this.setAttribute('height', String(Math.max(0, Math.floor(+v) || 0))); canvasHooks.resize?.(this); }

  // ---- form values ----
  get value(): string {
    if (this.localName === 'select') {
      const opts = this.options; const sel = opts.find(o => o.selected) ?? (this.multiple ? undefined : opts[0]);
      return sel ? sel.value : '';
    }
    if (this.localName === 'option') return this.getAttribute('value') ?? this.textContent.replace(/\s+/g, ' ').trim();
    if (this.localName === 'textarea') return this._value ?? this.textContent;
    if (this.localName === 'input') {
      if (this.type === 'checkbox' || this.type === 'radio') return this.getAttribute('value') ?? 'on';
      return this._value ?? this.getAttribute('value') ?? '';
    }
    return this.getAttribute('value') ?? '';
  }
  set value(v: string) {
    v = v == null ? '' : String(v);
    if (this.localName === 'select') {
      for (const o of this.options) o._selected = o.value === v;
      host?.invalidateLayout(this); host?.invalidateForm(this);
      return;
    }
    if (this.localName === 'option') { this.setAttribute('value', v); return; }
    (this as CElement & { _tracked?: string })._tracked = v;
    if (this._value === v) return;
    this._value = v;
    this.selectionStart_ = this.selectionEnd_ = v.length;
    host?.invalidateLayout(this);
    host?.invalidateForm(this);
    editHooks.selectionChanged?.(this);
  }
  get defaultValue() { return this.localName === 'textarea' ? this.textContent : this.getAttribute('value') ?? ''; }
  /** As in the DOM: a textarea's default value is its text content, an input's is its value attribute. */
  set defaultValue(v: string) {
    v = v == null ? '' : String(v);
    if (this.localName === 'textarea') { if (this.textContent !== v) this.textContent = v; }
    else this.setAttribute('value', v);
  }
  get checked(): boolean { return this._checked ?? this.hasAttribute('checked'); }
  set checked(v: boolean) {
    v = !!v;
    if (this._checked === v) return;
    this._checked = v;
    if (v && this.type === 'radio' && this.name) {
      const scope = this.form ?? cdoc.documentElement;
      for (const r of scope.querySelectorAll(`input[type="radio"]`) as CElement[]) if (r !== this && r.name === this.name && r.checked) { r._checked = false; host?.invalidateForm(r); if (host?.damageElement) host.damageElement(r); }
    }
    host?.invalidateForm(this); if (host?.damageElement) host.damageElement(this); else host?.invalidatePaint();
  }
  private _indeterminate = false;
  get indeterminate() { return this._indeterminate; }
  set indeterminate(v: boolean) { v = !!v; if (v === this._indeterminate) return; this._indeterminate = v; host?.invalidateForm(this); this.paintChanged(); }
  _selected: boolean | null = null;
  get selected(): boolean {
    if (this._selected != null) return this._selected;
    return this.hasAttribute('selected');
  }
  set selected(v: boolean) {
    const sel = this.closest('select');
    if (sel && v) for (const o of sel.options) o._selected = o === this;
    else this._selected = v;
  }
  get options(): CElement[] { return this.querySelectorAll('option') as CElement[]; }
  get selectedIndex(): number { const o = this.options; const i = o.findIndex(x => x.selected); return i >= 0 ? i : (o.length ? 0 : -1); }
  set selectedIndex(i: number) { const o = this.options; o.forEach((x, j) => (x._selected = j === i)); host?.invalidateLayout(this); mirrorHooks.mark?.(this, 1); }
  get selectedOptions(): CElement[] { return this.options.filter(o => o.selected); }
  get index(): number { const s = this.closest('select'); return s ? s.options.indexOf(this) : 0; }
  get text(): string { return this.localName === 'option' ? this.textContent.replace(/[ \t\n\f\r]+/g, ' ').trim() : this.textContent; }
  get label(): string { const a = this.getAttribute('label'); return a != null && (a !== '' || this.localName !== 'option') ? a : this.localName === 'option' ? this.text : ''; }
  get selectionStart() { return this.selectionStart_; }
  set selectionStart(v: number) { this.setSelectionRange(v, Math.max(v, this.selectionEnd_), this.selectionDirection_); }
  get selectionEnd() { return this.selectionEnd_; }
  set selectionEnd(v: number) { this.setSelectionRange(Math.min(this.selectionStart_, v), v, this.selectionDirection_); }
  private paintChanged() { if (host?.damageElement) host.damageElement(this); else host?.invalidatePaint(); }
  get selectionDirection() { return this.selectionDirection_; }
  setSelectionRange(s: number, e: number, dir: 'forward' | 'backward' | 'none' = 'none') {
    const len = this.value.length;
    this.selectionStart_ = Math.max(0, Math.min(s, len)); this.selectionEnd_ = Math.max(this.selectionStart_, Math.min(e, len)); this.selectionDirection_ = dir;
    this.paintChanged();
    editHooks.selectionChanged?.(this);
  }
  select() { this.setSelectionRange(0, this.value.length); }
  setRangeText(text: string, start?: number, end?: number) {
    const s = start ?? this.selectionStart_, e = end ?? this.selectionEnd_;
    const v = this.value; this.value = v.slice(0, s) + text + v.slice(e);
    this.setSelectionRange(s + text.length, s + text.length);
  }
  checkValidity() { return checkAll(this); }
  reportValidity() { const bad = failing(this); if (bad.length) editHooks.report?.(bad[0]); return this.localName === 'form' ? !elementsOf(this).some(e => willValidate(e) && !validityOf(e).valid) : !willValidate(this) || validityOf(this).valid; }
  setCustomValidity(m: string) { setCustom(this, String(m ?? '')); }
  get validity() { return validityOf(this); }
  get validationMessage() { return messageOf(this); }
  get willValidate() { return willValidate(this); }
  get elements() { return elementsOf(this); }
  get noValidate() { return this.hasAttribute('novalidate'); }
  set noValidate(v: boolean) { this.toggleAttribute('novalidate', !!v); }
  get action() { try { return new URL(this.getAttribute('action') ?? '', location.href).href; } catch { return this.getAttribute('action') ?? ''; } }
  get method() { return (this.getAttribute('method') ?? 'get').toLowerCase(); }
  requestSubmit(submitter?: CElement | null) { editHooks.submit?.(this, submitter ?? null, true); }
  submit() { editHooks.submit?.(this, null, false); }
  reset() {
    const e = new Event('reset', { bubbles: true, cancelable: true });
    if (this.dispatchEvent(e)) resetControls(this);
  }
  files: FileList | null = null;
  get valueAsNumber() { return valueAsNumber(this); }
  set valueAsNumber(n: number) { this.value = Number.isNaN(n) ? '' : String(n); }
  get valueAsDate() { const n = valueAsNumber(this); return Number.isNaN(n) || !/^(date|month|time|week)$/.test(this.type) ? null : new Date(n); }
  stepUp(n = 1) { const s = parseFloat(this.getAttribute('step') ?? '') || 1; this.value = String(+((valueAsNumber(this) || 0) + s * n).toFixed(10)); }
  stepDown(n = 1) { this.stepUp(-n); }
  add(o: CNode, before?: CNode | null) { this.insertBefore(o, before ?? null); }
  showPicker() { editHooks.picker?.(this); }

  // ---- dialog and popover ----
  _topLayer: 'modal' | 'popover' | null = null;
  private toTopLayer(kind: 'modal' | 'popover' | null) {
    if (this._topLayer === kind) return;
    const i = topLayer.indexOf(this); if (i >= 0) topLayer.splice(i, 1);
    this._topLayer = kind;
    if (kind) topLayer.push(this);
    editHooks.topLayer?.(this, !!kind);
  }
  private toggled(from: string, to: string) {
    queueMicrotask(() => this.dispatchEvent(typeof ToggleEvent === 'function' ? new ToggleEvent('toggle', { oldState: from, newState: to }) : new Event('toggle')));
  }
  private dialogReturn = '';
  get returnValue() { return this.dialogReturn; }
  set returnValue(v: string) { this.dialogReturn = String(v); }
  show() { if (!this.hasAttribute('open')) { this.setAttribute('open', ''); this.toggled('closed', 'open'); } }
  showModal() {
    if (this._topLayer === 'modal') return;
    if (this.hasAttribute('open')) throw new DOMException('The dialog is already open.', 'InvalidStateError');
    if (!this.isConnected) throw new DOMException('The dialog is not in the document.', 'InvalidStateError');
    this.setAttribute('open', '');
    this.toTopLayer('modal');
    this.toggled('closed', 'open');
  }
  close(value?: string) {
    if (!this.hasAttribute('open')) return;
    if (value !== undefined) this.dialogReturn = String(value);
    this.removeAttribute('open');
    this.toTopLayer(null);
    this.toggled('open', 'closed');
    queueMicrotask(() => this.dispatchEvent(new Event('close')));
  }
  requestClose(value?: string) { if (this.hasAttribute('open') && this.dispatchEvent(new Event('cancel', { cancelable: true }))) this.close(value); }
  get popover() { return this.getAttribute('popover'); }
  set popover(v: string | null) { if (v == null) this.removeAttribute('popover'); else this.setAttribute('popover', v); }
  private beforeToggle(from: string, to: string) {
    return typeof ToggleEvent !== 'function' || this.dispatchEvent(new ToggleEvent('beforetoggle', { cancelable: to === 'open', oldState: from, newState: to }));
  }
  showPopover() { if (this._topLayer || !this.isConnected || !this.beforeToggle('closed', 'open')) return; this.toTopLayer('popover'); this.toggled('closed', 'open'); }
  hidePopover() { if (this._topLayer !== 'popover') return; this.beforeToggle('open', 'closed'); this.toTopLayer(null); this.toggled('open', 'closed'); }
  togglePopover(force?: boolean | { force?: boolean }) {
    const f = typeof force === 'object' ? force.force : force, open = this._topLayer === 'popover';
    if (f ?? !open) this.showPopover(); else this.hidePopover();
    return this._topLayer === 'popover';
  }

  // ---- attributes ----
  getAttribute(name: string): string | null {
    if (name === 'style' && this.inlineStyle.size) return (this._cssText ??= this.style.cssText);
    const v = this.attrs.get(this.isSvg ? name : name.toLowerCase()); return v === undefined ? null : v;
  }
  hasAttribute(name: string) { if (name === 'style' && this.inlineStyle.size) return true; return this.attrs.has(this.isSvg ? name : name.toLowerCase()); }
  setAttribute(name: string, value: unknown) {
    const k = this.isSvg ? name : name.toLowerCase();
    const v = String(value);
    const old = this.attrs.get(k);
    if (old === v) return;
    this.attrs.set(k, v);
    if (old === undefined && queried.has(k)) queried.set(k, queried.get(k)! + 1);
    if (k === 'style') { this.style.cssText = v; return; }
    this.attrChanged(k, old ?? null, v);
  }
  setAttributeNS(_ns: string | null, name: string, value: unknown) { this.setAttribute(name.replace(/^xlink:/, ''), value); }
  removeAttribute(name: string) {
    const k = this.isSvg ? name : name.toLowerCase();
    if (!this.attrs.has(k)) return;
    const old = this.attrs.get(k)!;
    this.attrs.delete(k);
    if (queried.has(k)) queried.set(k, queried.get(k)! + 1);
    if (k === 'style') { this.inlineStyle.clear(); this.inlineImportant.clear(); this.styleChanged(); return; }
    this.attrChanged(k, old, null);
  }
  toggleAttribute(name: string, force?: boolean) {
    const has = this.hasAttribute(name);
    const want = force ?? !has;
    if (want && !has) this.setAttribute(name, ''); else if (!want && has) this.removeAttribute(name);
    return want;
  }
  getAttributeNames() { return [...this.attrs.keys()]; }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value, localName: name, nodeName: name })); }
  attrChanged(k: string, oldV: string | null = null, newV: string | null = null) {
    mirrorHooks.mark?.(this, 1);
    treeHooks.attr?.(this, k, oldV);
    if (this.localName === 'img' ? k === 'src' || k === 'srcset' || k === 'sizes' : this.localName === 'source' && this.parentNode?.localName === 'picture') for (const i of this.localName === 'img' ? [this] : this.parentNode!.children) if (i.localName === 'img') imageHooks.load?.(i);
    if (k === 'value' && this.localName === 'input' && this._value == null) host?.invalidateLayout(this);
    if (host) host.attrInvalidate(this, k, oldV, newV);
  }
  /** Serialized inline style, cached until it changes. */
  _cssText: string | undefined = undefined;
  styleChanged() { this._cssText = undefined; treeHooks.attr?.(this, 'style', null); if (this.computed || this.parentNode) host?.invalidateStyle(this, false); }

  // ---- children ----
  get children(): CElement[] { return this.childNodes.filter(c => c.nodeType === ELEMENT_NODE) as CElement[]; }
  get childElementCount() { return this.children.length; }
  get firstElementChild(): CElement | null { return this.children[0] ?? null; }
  get lastElementChild(): CElement | null { const c = this.children; return c[c.length - 1] ?? null; }
  append(...nodes: (CNode | string)[]) { for (const n of nodes) this.appendChild(typeof n === 'string' ? new CText(n) : n); }
  prepend(...nodes: (CNode | string)[]) { const f = this.firstChild; for (const n of nodes) this.insertBefore(typeof n === 'string' ? new CText(n) : n, f); }
  replaceChildren(...nodes: (CNode | string)[]) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(...nodes); }

  get textContent(): string {
    let s = '';
    const walk = (n: CNode) => { for (const c of n.childNodes) { if (c.nodeType === TEXT_NODE) s += (c as CText).data; else if (c.nodeType === ELEMENT_NODE) walk(c); } };
    walk(this);
    return s;
  }
  set textContent(v: string) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (v != null && v !== '') this.appendChild(new CText(String(v)));
  }
  get innerText(): string { return renderedText(this); }
  set innerText(v: string) { this.textContent = v; }
  get innerHTML(): string { return this.childNodes.map(serializeHTML).join(''); }
  set innerHTML(html: string) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    const frag = parseHTML(String(html ?? ''), this.isSvg ? SVG_NS : HTML_NS);
    for (const c of [...frag.childNodes]) this.appendChild(c);
  }
  get outerHTML(): string { return serializeHTML(this); }
  insertAdjacentHTML(pos: InsertPosition, html: string) {
    const frag = parseHTML(html, HTML_NS);
    this.insertAdjacentElement(pos, frag as unknown as CElement);
  }
  insertAdjacentElement(pos: InsertPosition, el: CNode) {
    switch (pos) {
      case 'beforebegin': this.parentNode?.insertBefore(el, this); break;
      case 'afterbegin': this.insertBefore(el, this.firstChild); break;
      case 'beforeend': this.appendChild(el); break;
      case 'afterend': this.parentNode?.insertBefore(el, this.nextSibling); break;
    }
    return el;
  }
  insertAdjacentText(pos: InsertPosition, text: string) { this.insertAdjacentElement(pos, new CText(text)); }
  cloneNode(deep = false): CElement {
    const c = new CElement(this.localName, this.namespaceURI);
    for (const [k, v] of this.attrs) c.attrs.set(k, v);
    for (const [k, v] of this.inlineStyle) c.inlineStyle.set(k, v);
    if (deep) for (const ch of this.childNodes) c.appendChild(ch.cloneNode(true));
    return c;
  }

  // ---- selectors ----
  matches(sel: string): boolean { return selectorHooks.matches!(this, sel); }
  webkitMatchesSelector(sel: string) { return this.matches(sel); }
  closest(sel: string): CElement | null {
    for (let n: CElement | null = this; n; n = n.parentNode) if (n.nodeType === ELEMENT_NODE && n.matches(sel)) return n;
    return null;
  }
  querySelector(sel: string): CElement | null { return querySelectorImpl(this, sel, true)[0] ?? null; }
  querySelectorAll(sel: string): CElement[] & { item(i: number): CElement | null } { return querySelectorImpl(this, sel, false); }
  getElementsByTagName(tag: string) { return this.querySelectorAll(tag === '*' ? '*' : tag); }
  getElementsByClassName(cls: string) { return this.querySelectorAll(cls.split(/\s+/).filter(Boolean).map(c => '.' + cssEscape(c)).join('')); }

  // ---- geometry ----
  getBoundingClientRect(): DOMRect {
    const r = host?.rectOf(this) ?? { x: 0, y: 0, width: 0, height: 0 };
    return new DOMRect(r.x, r.y, r.width, r.height);
  }
  getClientRects(): DOMRect[] { const r = this.getBoundingClientRect(); return r.width || r.height ? [r] : []; }
  get offsetWidth() { return host?.scrollOf(this).offsetWidth ?? 0; }
  get offsetHeight() { return host?.scrollOf(this).offsetHeight ?? 0; }
  get offsetTop() { return host?.scrollOf(this).offsetTop ?? 0; }
  get offsetLeft() { return host?.scrollOf(this).offsetLeft ?? 0; }
  get offsetParent(): CElement | null { return host?.scrollOf(this).offsetParent ?? null; }
  get clientWidth() { return host?.scrollOf(this).clientWidth ?? 0; }
  get clientHeight() { return host?.scrollOf(this).clientHeight ?? 0; }
  get clientTop() { return host?.scrollOf(this).clientTop ?? 0; }
  get clientLeft() { return host?.scrollOf(this).clientLeft ?? 0; }
  get scrollWidth() { return host?.scrollOf(this).scrollWidth ?? 0; }
  get scrollHeight() { return host?.scrollOf(this).scrollHeight ?? 0; }
  get scrollTop() { return this.scrollY_; }
  set scrollTop(v: number) { host?.setScroll(this, null, v, false); }
  get scrollLeft() { return this.scrollX_; }
  set scrollLeft(v: number) { host?.setScroll(this, v, null, false); }
  scrollTo(a?: number | ScrollToOptions, b?: number) {
    if (typeof a === 'object' && a) host?.setScroll(this, a.left ?? null, a.top ?? null, a.behavior === 'smooth');
    else host?.setScroll(this, a ?? null, b ?? null, false);
  }
  scroll(a?: number | ScrollToOptions, b?: number) { this.scrollTo(a, b); }
  scrollBy(a?: number | ScrollToOptions, b?: number) {
    if (typeof a === 'object' && a) host?.setScroll(this, a.left != null ? this.scrollX_ + a.left : null, a.top != null ? this.scrollY_ + a.top : null, a.behavior === 'smooth');
    else host?.setScroll(this, this.scrollX_ + (a ?? 0), this.scrollY_ + (b ?? 0), false);
  }
  scrollIntoView(opts?: ScrollIntoViewOptions | boolean) { host?.scrollIntoView(this, opts); }
  scrollIntoViewIfNeeded() { host?.scrollIntoView(this, { block: 'nearest' }); }
  /** Element.checkVisibility(): false without a box (display:none here or above, or not rendered). */
  checkVisibility(opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean; opacityProperty?: boolean; visibilityProperty?: boolean }): boolean {
    if (!this.isConnected) return false;
    // (what is inside an <svg> has no box of its own)
    let at: CElement | null = this;
    if (this.isSvg) while (at && at.isSvg && !at.box) { if ((at.computed as { display?: string } | undefined)?.display === 'none') return false; at = at.parentNode; }
    if (!at?.box) return false;
    const cs = this.computed as { visibility?: string; opacity?: number } | undefined;
    if ((opts?.checkVisibilityCSS || opts?.visibilityProperty) && cs?.visibility !== 'visible') return false;
    if (opts?.checkOpacity || opts?.opacityProperty) for (let n: CElement | null = this; n; n = n.parentNode) if ((n.computed as { opacity?: number } | undefined)?.opacity === 0) return false;
    return true;
  }
  focus(opts?: FocusOptions) { host?.focus(this, opts); }
  blur() { if (host?.activeElement() === this) host?.focus(null); }
  click() { host?.click(this); }
  setPointerCapture(id: number) { pointerHooks.capture?.(this, id); }
  releasePointerCapture(id: number) { pointerHooks.release?.(this, id); }
  hasPointerCapture(id: number) { return pointerHooks.has?.(this, id) ?? false; }
  requestFullscreen() { return document.documentElement.requestFullscreen?.() ?? Promise.resolve(); }
  animate() { const a = { finished: Promise.resolve(), cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null, addEventListener() {} }; return a as unknown as Animation; }
  getAnimations() { return [] as Animation[]; }
  // SVG
  getBBox(): DOMRect { const b = svgHooks.geometry?.(this, 'box') as { x: number; y: number; w: number; h: number } | null | undefined; return new DOMRect(b?.x, b?.y, b?.w, b?.h); }
  getCTM() { return (svgHooks.geometry?.(this, 'ctm') as DOMMatrix | null | undefined) ?? null; }
  getScreenCTM() { return (svgHooks.geometry?.(this, 'screen') as DOMMatrix | null | undefined) ?? null; }
  createSVGPoint() { return new DOMPoint(); }
  createSVGMatrix() { return new DOMMatrix(); }
  createSVGRect() { return new DOMRect(); }
  get ownerSVGElement(): CElement | null { if (!this.isSvg) return null; let n = this.parentNode; while (n && n.isSvg && n.localName !== 'svg') n = n.parentNode; return n?.localName === 'svg' ? n : null; }
  get viewportElement() { return this.ownerSVGElement; }
  getComputedTextLength() { return this.getBBox().width; }
  getTotalLength() { return svgHooks.totalLength?.(this) ?? 0; }
  getPointAtLength(l: number) { return svgHooks.pointAt?.(this, l) ?? { x: 0, y: 0 }; }
  // <canvas> elements of the app
  getContext(kind: string, opts?: unknown) { return canvasHooks.getContext?.(this, kind, opts) ?? null; }
  toDataURL(type?: string, q?: number) { return canvasHooks.toDataURL?.(this, type, q) ?? 'data:,'; }
  // media
  play() { return Promise.resolve(); }
  pause() { /* no-op */ }
  load() { /* no-op */ }
}

// attributes that properties of the same or a similar name show
const REFLECT: [string, string, 's' | 'b' | 'n', number?][] = [
  ['htmlFor', 'for', 's'], ['min', 'min', 's'], ['max', 'max', 's'], ['step', 'step', 's'], ['pattern', 'pattern', 's'], ['accept', 'accept', 's'], ['autocomplete', 'autocomplete', 's'], ['srcset', 'srcset', 's'], ['sizes', 'sizes', 's'], ['loading', 'loading', 's'],
  ['role', 'role', 's'], ['slot', 'slot', 's'], ['accessKey', 'accesskey', 's'], ['inputMode', 'inputmode', 's'], ['enterKeyHint', 'enterkeyhint', 's'], ['crossOrigin', 'crossorigin', 's'], ['httpEquiv', 'http-equiv', 's'], ['content', 'content', 's'], ['media', 'media', 's'], ['scope', 'scope', 's'],
  ['draggable', 'draggable', 'b'], ['autofocus', 'autofocus', 'b'], ['inert', 'inert', 'b'], ['controls', 'controls', 'b'], ['loop', 'loop', 'b'], ['muted', 'muted', 'b'], ['formNoValidate', 'formnovalidate', 'b'], ['defaultChecked', 'checked', 'b'], ['defaultSelected', 'selected', 'b'],
  ['maxLength', 'maxlength', 'n', -1], ['minLength', 'minlength', 'n', -1], ['rows', 'rows', 'n', 2], ['cols', 'cols', 'n', 20], ['size', 'size', 'n', 0],
];
for (const [prop, attr, kind, dflt] of REFLECT) {
  if (prop in CElement.prototype) continue;
  Object.defineProperty(CElement.prototype, prop, {
    configurable: true,
    get(this: CElement) { const v = this.getAttribute(attr); return kind === 'b' ? (prop === 'draggable' ? v === 'true' : v != null) : kind === 'n' ? (Number.isNaN(parseInt(v ?? '', 10)) ? dflt : parseInt(v!, 10)) : v ?? ''; },
    set(this: CElement, v: unknown) { if (kind === 'b') { if (prop === 'draggable') this.setAttribute(attr, String(!!v)); else this.toggleAttribute(attr, !!v); } else this.setAttribute(attr, v); },
  });
}
// ---- the parts of a table ----
{
  type T = CElement;
  const SECTION = new Set(['thead', 'tbody', 'tfoot']);
  const kids = (e: T, ...names: string[]) => (e.childNodes as CNode[]).filter(c => c.nodeType === ELEMENT_NODE && names.includes((c as T).localName)) as T[];
  const list = (l: T[]) => Object.assign(l, { item: (i: number) => l[i] ?? null });
  const rows = (t: T): T[] => (SECTION.has(t.localName) ? kids(t, 'tr') : [...kids(t, 'thead').flatMap(rows), ...(t.childNodes as CNode[]).flatMap(c => ((c as T).localName === 'tr' ? [c as T] : (c as T).localName === 'tbody' ? rows(c as T) : [])), ...kids(t, 'tfoot').flatMap(rows)]);
  const table = (e: T) => e.closest('table') as T | null;
  const index = (l: T[], i: number, end: number) => { if (i < -1 || i > end) throw new DOMException(`The index ${i} is outside the range [-1, ${end}].`, 'IndexSizeError'); return i === -1 ? null : l[i] ?? null; };
  const P = CElement.prototype, was = Object.getOwnPropertyDescriptor(P, 'rows')!;
  const get = (k: string, f: (this: T) => unknown, set?: (this: T, v: unknown) => void) => Object.defineProperty(P, k, { configurable: true, get: f, set });
  get('rows', function () { return this.localName === 'table' || SECTION.has(this.localName) ? list(rows(this)) : was.get!.call(this); }, was.set);
  get('cells', function () { return this.localName === 'tr' ? list(kids(this, 'td', 'th')) : undefined; });
  get('tBodies', function () { return this.localName === 'table' ? list(kids(this, 'tbody')) : undefined; });
  for (const [k, tag] of [['tHead', 'thead'], ['tFoot', 'tfoot'], ['caption', 'caption']]) get(k, function () { return this.localName === 'table' ? kids(this, tag)[0] ?? null : undefined; });
  get('cellIndex', function () { return this.localName !== 'td' && this.localName !== 'th' ? undefined : this.parentNode ? kids(this.parentNode as T, 'td', 'th').indexOf(this) : -1; });
  get('rowIndex', function () { const t = this.localName === 'tr' && table(this); return t ? rows(t).indexOf(this) : this.localName === 'tr' ? -1 : undefined; });
  get('sectionRowIndex', function () { return this.localName !== 'tr' ? undefined : this.parentNode ? kids(this.parentNode as T, 'tr').indexOf(this) : -1; });
  const add = (into: T, tag: string, l: T[], i: number) => { const e = new CElement(tag, HTML_NS), at = index(l, i, l.length); if (at) at.parentNode!.insertBefore(e, at); else into.appendChild(e); return e; };
  Object.assign(P, {
    insertRow(this: T, i = -1) { const l = rows(this); return add(SECTION.has(this.localName) ? this : l.at(-1)?.parentNode as T ?? kids(this, 'tbody').at(-1) ?? this.appendChild(new CElement('tbody', HTML_NS)), 'tr', l, i); },
    deleteRow(this: T, i: number) { const l = rows(this); (i === -1 ? l.at(-1) : index(l, i, l.length - 1))?.remove(); },
    insertCell(this: T, i = -1) { return add(this, 'td', kids(this, 'td', 'th'), i); },
    deleteCell(this: T, i: number) { const l = kids(this, 'td', 'th'); (i === -1 ? l.at(-1) : index(l, i, l.length - 1))?.remove(); },
  });
}
// (ariaExpanded and the like)
if (typeof Element !== 'undefined') for (const k of Object.getOwnPropertyNames(Element.prototype)) {
  if (!/^aria[A-Z]/.test(k) || k in CElement.prototype || k.endsWith('Elements') || k.endsWith('Element')) continue;
  const attr = 'aria-' + k.slice(4).toLowerCase();
  Object.defineProperty(CElement.prototype, k, { configurable: true, get(this: CElement) { return this.getAttribute(attr); }, set(this: CElement, v: unknown) { if (v == null) this.removeAttribute(attr); else this.setAttribute(attr, v); } });
}

export const editHooks: { submit?: (form: CElement, submitter: CElement | null, asUser: boolean) => void; selectionChanged?: (el: CElement) => void; report?: (el: CElement) => void; picker?: (el: CElement) => void; topLayer?: (el: CElement, on: boolean) => void } = {};
/** Modal dialogs and open popovers, in the order they were opened: shown above everything else. */
export const topLayer: CElement[] = [];
export const imageHooks: { load?: (el: CElement) => void } = {};
export const pointerHooks: { capture?: (el: CElement, id: number) => void; release?: (el: CElement, id: number) => void; has?: (el: CElement, id: number) => boolean } = {};
export const selectorHooks: { matches?: (el: CElement, sel: string) => boolean; queryAll?: (root: CNode, sel: string, first: boolean) => CElement[] } = {};
export const svgHooks: { geometry?: (el: CElement, what: 'box' | 'ctm' | 'screen') => unknown; totalLength?: (el: CElement) => number; pointAt?: (el: CElement, l: number) => { x: number; y: number } } = {};
export const canvasHooks: { adopt?: (el: CElement, real: HTMLCanvasElement) => void; getContext?: (el: CElement, kind: string, opts: unknown) => unknown; resize?: (el: CElement) => void; toDataURL?: (el: CElement, type?: string, q?: number) => string } = {};
function canvasSize(el: CElement, attr: 'width' | 'height', dflt: number): number {
  const v = parseInt(el.getAttribute(attr) ?? '', 10);
  return Number.isFinite(v) && v >= 0 ? v : dflt;
}

function querySelectorImpl(root: CNode, sel: string, first: boolean): CElement[] & { item(i: number): CElement | null } {
  const attr = !first && sel.charCodeAt(0) === 91 ? /^\[([a-z][a-z0-9-]*)\]$/.exec(sel) : null;
  const out = (attr ? withAttr(root, attr[1]).slice() : selectorHooks.queryAll!(root, sel, first)) as CElement[] & { item(i: number): CElement | null };
  out.item = (i: number) => out[i] ?? null;
  return out;
}

export function isNaturallyFocusable(el: CElement): boolean {
  if (el.isSvg) return false;
  switch (el.localName) {
    case 'button': case 'select': case 'textarea': return !el.disabled;
    case 'input': return !el.disabled && el.type !== 'hidden';
    case 'a': return el.hasAttribute('href');
    case 'summary': return true;
    default: return el.hasAttribute('contenteditable');
  }
}

export function cssEscape(s: string) { return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/([^\w-])/g, '\\$1'); }

/** Approximation of innerText: rendered text with block boundaries as newlines. */
function renderedText(el: CElement): string {
  const parts: string[] = [];
  const BLOCK = new Set(['div', 'p', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'header', 'footer', 'nav', 'main', 'aside', 'table', 'tr', 'blockquote', 'pre', 'form', 'details', 'summary', 'article', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'hr']);
  const walk = (n: CNode) => {
    for (const c of n.childNodes) {
      if (c.nodeType === TEXT_NODE) { parts.push((c as CText).data.replace(/\s+/g, ' ')); continue; }
      if (c.nodeType !== ELEMENT_NODE) continue;
      const e = c as CElement;
      const disp = e.computed?.display;
      if (disp === 'none' || e.localName === 'style' || e.localName === 'script') continue;
      if (e.localName === 'br') { parts.push('\n'); continue; }
      const block = disp ? (disp === 'block' || disp === 'flex' || disp === 'grid' || disp === 'list-item' || disp === 'table' || disp === 'table-row') : BLOCK.has(e.localName);
      if (block) parts.push('\n');
      walk(e);
      if (e.localName === 'td' || e.localName === 'th') parts.push('\t');
      if (block) parts.push('\n');
    }
  };
  walk(el);
  return parts.join('').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').replace(/^\n+|\n+$/g, '').replace(/[ \t]+$/gm, '');
}

/** The virtual document: html > head, body. */
export class CDocument {
  readonly nodeType = 9;
  documentElement: CElement;
  head: CElement;
  body: CElement;
  constructor() {
    this.documentElement = new CElement('html');
    this.head = new CElement('head');
    this.body = new CElement('body');
    this.documentElement.childNodes.push(this.head, this.body);
    this.documentElement._kv++;
    this.head.parentNode = this.documentElement;
    this.body.parentNode = this.documentElement;
  }
  createElement(tag: string) { return new CElement(tag); }
  createElementNS(ns: string | null, tag: string) { return new CElement(tag, ns === SVG_NS ? SVG_NS : HTML_NS); }
  createTextNode(t: string) { return new CText(t); }
  createComment(t: string) { return new CComment(t); }
  createDocumentFragment() { return new CFragment(); }
  getElementById(id: string): CElement | null {
    let found: CElement | null = null;
    const walk = (n: CNode): boolean => { for (const c of n.childNodes) { if (c.nodeType === ELEMENT_NODE) { if ((c as CElement).getAttribute('id') === id) { found = c as CElement; return true; } if (walk(c)) return true; } } return false; };
    walk(this.documentElement);
    return found;
  }
  readonly nodeName = '#document';
  readonly parentNode = null;
  get defaultView() { return window; }
  // document-level listeners (pointer moves while dragging, keys) see the native events, which reach the real document
  addEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) { if (fn) document.addEventListener(type, fn, opts); }
  removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) { if (fn) document.removeEventListener(type, fn, opts); }
  get ownerDocument() { return null; }
  get childNodes(): CNode[] { return [this.documentElement]; }
  get children(): CElement[] { return [this.documentElement]; }
  get firstChild() { return this.documentElement; }
  get activeElement(): CElement | null { return host?.activeElement() ?? this.body; }
  hasFocus() { return document.hasFocus(); }
  get location() { return location; }
  get title() { return document.title; }
  contains(n: unknown) { return n === this || (n instanceof CNode && n.isConnected); }
  querySelector(sel: string) { return this.documentElement.matches(sel) ? this.documentElement : this.documentElement.querySelector(sel); }
  querySelectorAll(sel: string) { const r = this.documentElement.querySelectorAll(sel); if (this.documentElement.matches(sel)) r.unshift(this.documentElement); return r; }
}

export const cdoc = new CDocument();
/** The document an app gets from a drawn node: the page's own, whose methods know the drawn tree. (The test driver walks the drawn tree as a document of its own.) */
const appDocument = (): Document => ((cdoc.documentElement.parentNode as unknown) === cdoc ? cdoc as unknown as Document : document);
