import { evaluateXPath } from './xpath';
// Browser API shims so app code written against the DOM works on the virtual tree.

import { CElement, CNode, CText, cdoc, ELEMENT_NODE, TEXT_NODE, getHost } from './dom';
import type { Engine } from './engine';
import type { ComputedStyle } from './css/computed';
import { resolveLen, type Len } from './css/values';
import { transformValue } from './paint/paint';
import { isLegacy, parseColor, rgbaString } from './paint/color';
import type { Box } from './layout/box';
import { adopt, realOf, showDrawn, twinFor, twinOf } from './twins';
import { foreignHooks } from './dom';
import { realActive } from './host';
import { nativeAdd } from '../runtime/listeners';
import { drawn as drawnNodes } from '../runtime/nodes';
import { VEvent } from './events';
import { formDataOf } from './forms';
import { installMutationObserver } from './mutations';

// ---------------- getComputedStyle ----------------

function px(v: number) { return `${Math.round(v * 1000) / 1000}px`; }
function lenStr(l: unknown, basis = 0): string {
  if (l === 'auto' || l === 'none' || l === 'normal') return l;
  if (typeof l === 'number') return px(l);
  if (l && typeof l === 'object' && ('px' in l || 'fn' in l)) return px(resolveLen(l as Len, basis));
  return String(l ?? '');
}

/** Colours serialise like Chrome: legacy sRGB forms as rgb()/rgba(), keywords resolved, modern spaces kept. */
function colorValue(v: string, cs: ComputedStyle): string {
  const l = v.trim().toLowerCase();
  if (l === 'auto' || l === 'none') return v;
  if (l === 'currentcolor') return colorValue(cs.color, cs);
  if (!isLegacy(l)) return v;
  const c = parseColor(l);
  return c ? rgbaString(c) : v;
}

/** Shortest CSS form of a four-sided value list (top right bottom left). */
function sides(v: string[]): string {
  const [t, r, b, l] = v;
  if (l === r) { if (b === t) { if (r === t) return t; return `${t} ${r}`; } return `${t} ${r} ${b}`; }
  return `${t} ${r} ${b} ${l}`;
}

function pseudoBox(el: CElement, pseudo: string) {
  const which = pseudo.replace(/^:+/, '');
  const b = el.box;
  if (!b) return null;
  if (which === 'marker') return b.marker ?? b.children.find(k => k.pseudo === 'marker') ?? null;
  const find = (x: Box): Box | null => {
    for (const k of x.children) {
      if (k.pseudo === which && k.el === null && k.node === el) return k;
      if (k.anonymous) { const r = find(k); if (r) return r; }
    }
    return null;
  };
  return find(b);
}

export function cssStyleFor(el: CElement, cs: ComputedStyle, eng: Engine, pseudo: string | null = null): CSSStyleDeclaration {
  const b = pseudo ? pseudoBox(el, pseudo) : el.box;
  const radius = (r: [Len, Len]) => {
    const one = (l: Len) => {
      if (typeof l === 'number') return px(l);
      if ('fn' in l) return lenStr(l);
      if (l.pct === 0) return px(l.px);
      if (l.px === 0) return `${Math.round(l.pct * 1000) / 1000}%`;
      return `calc(${Math.round(l.pct * 1000) / 1000}% + ${px(l.px)})`;
    };
    const x = one(r[0]), y = one(r[1]);
    return x === y ? x : `${x} ${y}`;
  };
  const get = (name: string): string => {
    switch (name) {
      case 'border-top-left-radius': return radius(cs.rTL);
      case 'border-top-right-radius': return radius(cs.rTR);
      case 'border-bottom-right-radius': return radius(cs.rBR);
      case 'border-bottom-left-radius': return radius(cs.rBL);
      case 'border-radius': {
        const c = [cs.rTL, cs.rTR, cs.rBR, cs.rBL].map(radius);
        if (c.every(v => !v.includes(' '))) return sides(c);
        const hs = c.map(v => v.split(' ')[0]), vs = c.map(v => v.split(' ')[1] ?? v);
        return `${sides(hs)} / ${sides(vs)}`;
      }
      case 'margin': case 'padding': case 'border-width': case 'border-style': case 'border-color': case 'inset': {
        const parts = name === 'inset' ? ['top', 'right', 'bottom', 'left'] : ['top', 'right', 'bottom', 'left'].map(sd => name.startsWith('border-') ? `border-${sd}-${name.slice(7)}` : `${name}-${sd}`);
        return sides(parts.map(p => get(p)));
      }
      case 'transform': return transformValue(cs, b ? b.w : 0, b ? b.h : 0);
      case 'width': return b ? px(b.style.boxSizing === 'border-box' ? b.w : b.w - b.pl - b.pr - b.bl - b.br) : lenStr(cs.width);
      case 'height': return b ? px(b.style.boxSizing === 'border-box' ? b.h : b.h - b.pt - b.pb - b.bt - b.bb) : lenStr(cs.height);
      case 'line-height': {
        const lh = cs.lineHeight;
        if (lh === 'normal') return 'normal';
        if (typeof lh === 'number') return px(lh);
        return px(lh.num * cs.fontSize);
      }
      case 'font-size': return px(cs.fontSize);
      case 'font-weight': return String(cs.fontWeight);
      case 'font-family': return cs.fontFamily;
      case 'margin-top': return b ? px(b.mt) : lenStr(cs.marginTop);
      case 'margin-bottom': return b ? px(b.mb) : lenStr(cs.marginBottom);
      case 'margin-left': return b ? px(b.ml) : lenStr(cs.marginLeft);
      case 'margin-right': return b ? px(b.mr) : lenStr(cs.marginRight);
      case 'padding-top': return b ? px(b.pt) : lenStr(cs.paddingTop);
      case 'padding-bottom': return b ? px(b.pb) : lenStr(cs.paddingBottom);
      case 'padding-left': return b ? px(b.pl) : lenStr(cs.paddingLeft);
      case 'padding-right': return b ? px(b.pr) : lenStr(cs.paddingRight);
      case 'top': case 'left': case 'right': case 'bottom': return lenStr((cs as unknown as Record<string, unknown>)[name]);
      case 'opacity': return String(cs.opacity);
      case 'z-index': return String(cs.zIndex);
      case 'letter-spacing': return cs.letterSpacing ? px(cs.letterSpacing) : 'normal';
      case 'border-top-width': return px(cs.borderTopWidth);
      case 'border-bottom-width': return px(cs.borderBottomWidth);
      case 'border-left-width': return px(cs.borderLeftWidth);
      case 'border-right-width': return px(cs.borderRightWidth);
    }
    if (name.startsWith('--')) return cs.vars.get(name) ?? '';
    const key = name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()) as keyof ComputedStyle;
    const v = (cs as unknown as Record<string, unknown>)[key as string];
    if (v === undefined) return '';
    if (typeof v === 'string' && (name.endsWith('color') || name === 'fill' || name === 'stroke' || name === '-webkit-text-fill-color')) return colorValue(v, cs);
    return typeof v === 'number' ? (/(color|opacity|weight|index|grow|shrink|order)$/i.test(name) ? String(v) : px(v)) : lenStr(v);
  };
  void eng;
  return new Proxy({} as CSSStyleDeclaration, {
    get(_t, k) {
      if (k === 'getPropertyValue') return (n: string) => get(n);
      if (k === 'getPropertyPriority') return () => '';
      if (k === 'length') return 0;
      if (k === 'item') return () => '';
      if (k === Symbol.iterator) return [][Symbol.iterator];
      if (typeof k !== 'string') return undefined;
      if (k === 'cssFloat') return cs.float;
      return get(k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()).replace(/^webkit-/, '-webkit-'));
    },
  });
}

// ---------------- TreeWalker / Range ----------------

class VTreeWalker {
  root: CNode; whatToShow: number; filter: NodeFilter | null; currentNode: CNode;
  constructor(root: CNode, what: number, filter: NodeFilter | null) { this.root = root; this.whatToShow = what; this.filter = filter; this.currentNode = root; }
  private ok(n: CNode): boolean {
    const bit = n.nodeType === ELEMENT_NODE ? 1 : n.nodeType === TEXT_NODE ? 4 : n.nodeType === 8 ? 128 : 0;
    if (!(this.whatToShow & bit)) return false;
    if (!this.filter) return true;
    const r = typeof this.filter === 'function' ? (this.filter as (n: unknown) => number)(n) : this.filter.acceptNode(n as unknown as Node);
    return r === 1;
  }
  private next(n: CNode): CNode | null {
    if (n.childNodes.length) return n.childNodes[0];
    for (let c: CNode | null = n; c && c !== this.root; c = c.parentNode) { const s = c.nextSibling; if (s) return s; }
    return null;
  }
  private prev(n: CNode): CNode | null {
    if (n === this.root) return null;
    let s = n.previousSibling;
    if (!s) return n.parentNode;
    while (s.childNodes.length) s = s.childNodes[s.childNodes.length - 1];
    return s;
  }
  nextNode(): CNode | null { let n: CNode | null = this.currentNode; while ((n = this.next(n!))) if (this.ok(n)) { this.currentNode = n; return n; } return null; }
  previousNode(): CNode | null { let n: CNode | null = this.currentNode; while ((n = this.prev(n!))) { if (this.ok(n)) { this.currentNode = n; return n; } if (n === this.root) break; } return null; }
  parentNode(): CNode | null { let n = this.currentNode.parentNode; while (n && n !== this.root.parentNode) { if (this.ok(n)) { this.currentNode = n; return n; } if (n === this.root) break; n = n.parentNode; } return null; }
  firstChild(): CNode | null { const c = this.currentNode.childNodes.find(x => this.ok(x)); if (c) this.currentNode = c; return c ?? null; }
  lastChild(): CNode | null { const c = [...this.currentNode.childNodes].reverse().find(x => this.ok(x)); if (c) this.currentNode = c; return c ?? null; }
  nextSibling(): CNode | null { let s = this.currentNode.nextSibling; while (s && !this.ok(s)) s = s.nextSibling; if (s) this.currentNode = s; return s; }
  previousSibling(): CNode | null { let s = this.currentNode.previousSibling; while (s && !this.ok(s)) s = s.previousSibling; if (s) this.currentNode = s; return s; }
}

/** A real element that was put into the drawn tree stands for what is drawn of it. */
const drawnFor = (n: CNode | Node): CNode | Node => (n instanceof CNode ? n : twinOf(n) ?? n);
export class VRange {
  startContainer: CNode | null = null; startOffset = 0; endContainer: CNode | null = null; endOffset = 0;
  real: Range | null = null;
  private realRange() { return (this.real ||= realCreateRange()); }
  private isV(n: unknown) { return n instanceof CNode; }
  get collapsed() { return this.real ? this.real.collapsed : this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
  get commonAncestorContainer(): CNode | Node | null {
    if (this.real) return this.real.commonAncestorContainer;
    const a = new Set<CNode>(); for (let n = this.startContainer; n; n = n.parentNode) a.add(n);
    for (let n = this.endContainer; n; n = n.parentNode) if (a.has(n)) return n;
    return null;
  }
  setStart(n: CNode | Node, o: number) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setStart(n as Node, o); this.startContainer = n as CNode; this.startOffset = o; if (!this.endContainer) { this.endContainer = n as CNode; this.endOffset = o; } }
  setEnd(n: CNode | Node, o: number) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setEnd(n as Node, o); this.endContainer = n as CNode; this.endOffset = o; }
  setStartBefore(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setStartBefore(n as Node); const c = n as CNode; this.setStart(c.parentNode!, c.parentNode!.childNodes.indexOf(c)); }
  setStartAfter(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setStartAfter(n as Node); const c = n as CNode; this.setStart(c.parentNode!, c.parentNode!.childNodes.indexOf(c) + 1); }
  setEndBefore(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setEndBefore(n as Node); const c = n as CNode; this.setEnd(c.parentNode!, c.parentNode!.childNodes.indexOf(c)); }
  setEndAfter(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().setEndAfter(n as Node); const c = n as CNode; this.setEnd(c.parentNode!, c.parentNode!.childNodes.indexOf(c) + 1); }
  selectNode(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().selectNode(n as Node); this.setStartBefore(n); this.setEndAfter(n); }
  selectNodeContents(n: CNode | Node) { n = drawnFor(n); if (!this.isV(n)) return this.realRange().selectNodeContents(n as Node); const c = n as CNode; this.startContainer = c; this.startOffset = 0; this.endContainer = c; this.endOffset = c.nodeType === TEXT_NODE ? (c as CText).data.length : c.childNodes.length; }
  collapse(toStart = false) { if (this.real) return this.real.collapse(toStart); if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; } else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; } }
  cloneRange() { if (this.real) return this.real.cloneRange(); const r = new VRange(); Object.assign(r, { startContainer: this.startContainer, startOffset: this.startOffset, endContainer: this.endContainer, endOffset: this.endOffset }); return r; }
  detach() {}
  toString() {
    if (this.real) return this.real.toString();
    if (this.startContainer === this.endContainer && this.startContainer?.nodeType === TEXT_NODE) return (this.startContainer as CText).data.slice(this.startOffset, this.endOffset);
    return this.textNodes().map(([t, a, b]) => t.data.slice(a, b)).join('');
  }
  /** Text nodes covered, with offsets. */
  textNodes(): [CText, number, number][] {
    const out: [CText, number, number][] = [];
    const sc = this.startContainer, ec = this.endContainer;
    if (!sc || !ec) return out;
    const startNode = sc.nodeType === TEXT_NODE ? sc : (sc.childNodes[this.startOffset] ?? null);
    const endNode = ec.nodeType === TEXT_NODE ? ec : (ec.childNodes[this.endOffset - 1] ?? ec);
    let started = !startNode;
    const walk = (n: CNode): boolean => {
      if (n === startNode) started = true;
      if (started && n.nodeType === TEXT_NODE) {
        const t = n as CText;
        const a = t === sc ? this.startOffset : 0, b = t === ec ? this.endOffset : t.data.length;
        out.push([t, a, b]);
      }
      if (n === endNode && n.childNodes.length === 0) return true;
      for (const c of n.childNodes) if (walk(c)) return true;
      return n === endNode;
    };
    const root = this.commonAncestorContainer as CNode;
    if (root) walk(root);
    return out;
  }
  getClientRects(): DOMRect[] {
    if (this.real) return Array.from(this.real.getClientRects());
    const host = getHost();
    const rects: DOMRect[] = [];
    for (const [t, a, b] of this.textNodes()) rects.push(...(host?.rangeRects?.(t, a, b) ?? []));
    if (!rects.length && this.startContainer && this.startContainer.nodeType === ELEMENT_NODE) rects.push((this.startContainer as CElement).getBoundingClientRect());
    return rects;
  }
  getBoundingClientRect(): DOMRect {
    if (this.real) return this.real.getBoundingClientRect();
    const rs = this.getClientRects().filter(r => r.width || r.height);
    if (!rs.length) return new DOMRect(0, 0, 0, 0);
    const x0 = Math.min(...rs.map(r => r.left)), y0 = Math.min(...rs.map(r => r.top));
    return new DOMRect(x0, y0, Math.max(...rs.map(r => r.right)) - x0, Math.max(...rs.map(r => r.bottom)) - y0);
  }
  surroundContents(wrapper: CElement | Element) {
    if (this.real) return this.real.surroundContents(wrapper as Element);
    const sc = this.startContainer, ec = this.endContainer;
    if (!sc || sc !== ec || sc.nodeType !== TEXT_NODE) throw new DOMException('The Range has partially selected a non-Text node.', 'InvalidStateError');
    const t = sc as CText;
    const mid = t.splitText(this.startOffset);
    mid.splitText(this.endOffset - this.startOffset);
    if (wrapper instanceof CNode) { mid.parentNode!.insertBefore(wrapper, mid); wrapper.appendChild(mid); }
    else {
      // (an element made with document.createElement: what is drawn follows its content)
      wrapper.replaceChildren(mid.data);
      mid.parentNode!.insertBefore(wrapper as unknown as CNode, mid);
      mid.remove();
    }
    this.selectNode(wrapper as unknown as CNode);
  }
  deleteContents() {
    if (this.real) return this.real.deleteContents();
    for (const [t, a, b] of this.textNodes()) t.data = t.data.slice(0, a) + t.data.slice(b);
  }
  extractContents() { if (this.real) return this.real.extractContents(); throw new Error('extractContents unsupported on virtual ranges'); }
  cloneContents() { if (this.real) return this.real.cloneContents(); throw new Error('cloneContents unsupported on virtual ranges'); }
  insertNode(n: CNode | Node) {
    if (this.real) return this.real.insertNode(n as Node);
    const sc = this.startContainer!;
    if (sc.nodeType === TEXT_NODE) { const rest = (sc as CText).splitText(this.startOffset); rest.parentNode!.insertBefore(n as CNode, rest); }
    else sc.insertBefore(n as CNode, sc.childNodes[this.startOffset] ?? null);
  }
  compareBoundaryPoints() { return 0; }
}

let realCreateRange: () => Range = () => document.createRange();

// ---------------- selection (virtual, collapsed unless the renderer selects) ----------------

export class VSelection {
  ranges: VRange[] = [];
  get rangeCount() { return this.ranges.length; }
  get isCollapsed() { return !this.ranges.length || this.ranges[0].collapsed; }
  get anchorNode() { return this.ranges[0]?.startContainer ?? null; }
  get focusNode() { return this.ranges[0]?.endContainer ?? null; }
  get anchorOffset() { return this.ranges[0]?.startOffset ?? 0; }
  get focusOffset() { return this.ranges[0]?.endOffset ?? 0; }
  get type() { return !this.ranges.length ? 'None' : this.isCollapsed ? 'Caret' : 'Range'; }
  getRangeAt(i: number) { const r = this.ranges[i]; if (!r) throw new DOMException('index out of range', 'IndexSizeError'); return r; }
  addRange(r: VRange) { this.ranges = [r]; getHost()?.invalidatePaint(); }
  removeAllRanges() { this.ranges = []; getHost()?.invalidatePaint(); }
  empty() { this.removeAllRanges(); }
  collapseToEnd() { this.ranges[0]?.collapse(false); }
  collapseToStart() { this.ranges[0]?.collapse(true); }
  toString() { return this.ranges.map(r => r.toString()).join(''); }
  containsNode() { return false; }
}
export const vselection = new VSelection();

// ---------------- observers ----------------

type ROEntry = { target: CElement; contentRect: DOMRectReadOnly; borderBoxSize: { inlineSize: number; blockSize: number }[]; contentBoxSize: { inlineSize: number; blockSize: number }[] };

export function installShims(eng: Engine) {
  const realDoc = document;
  realCreateRange = Document.prototype.createRange.bind(document);

  // ---- document queries ----
  const dq = realDoc.querySelector.bind(realDoc), dqa = realDoc.querySelectorAll.bind(realDoc), gid = realDoc.getElementById.bind(realDoc);
  const def = (o: object, k: string, v: unknown) => Object.defineProperty(o, k, { configurable: true, writable: true, value: v });
  // <html>, <head> and <body> are always the real ones; other real elements that have a drawn counterpart are that
  const out = (n: CElement) => (n === cdoc.body ? realDoc.body : n === cdoc.documentElement ? realDoc.documentElement : n === cdoc.head ? realDoc.head : n) as CElement;
  const drawn = <T extends Element | null>(e: T) => (e && e !== realDoc.body as Element && e !== realDoc.documentElement as Element && e !== realDoc.head as Element ? twinOf(e) ?? e : e);
  const all = (v: CElement[], real: Iterable<Element>) => {
    const list: (CElement | Element)[] = v.map(out);
    for (const e of real) { const d = drawn(e)!; if (!list.includes(d)) list.push(d); }
    return Object.assign(list, { item: (i: number) => list[i] ?? null });
  };
  def(realDoc, 'getElementById', (id: string) => cdoc.getElementById(id) ?? drawn(gid(id)));
  def(realDoc, 'querySelector', (s: string) => { const v = cdoc.querySelector(s); return v ? out(v) : drawn(dq(s)); });
  def(realDoc, 'querySelectorAll', (s: string) => all(cdoc.querySelectorAll(s), dqa(s)));
  def(realDoc, 'getElementsByClassName', (c: string) => all(cdoc.documentElement.getElementsByClassName(c), Document.prototype.getElementsByClassName.call(realDoc, c)));
  def(realDoc, 'getElementsByTagName', (t: string) => all(cdoc.documentElement.getElementsByTagName(t), Document.prototype.getElementsByTagName.call(realDoc, t)));
  def(realDoc, 'getElementsByName', (t: string) => all(cdoc.querySelectorAll(`[name="${CSS.escape(t)}"]`), Document.prototype.getElementsByName.call(realDoc, t)));
  def(realDoc, 'elementFromPoint', (x: number, y: number) => eng.elementFromPoint(x, y));
  def(realDoc, 'elementsFromPoint', (x: number, y: number) => { const e = eng.elementFromPoint(x, y); const out: CElement[] = []; for (let n = e; n; n = n.parentNode) out.push(n); return out; });
  def(realDoc, 'caretRangeFromPoint', () => null);
  // what <body> holds is the drawn tree, with the elements that are not drawn (scripts) after it
  const kidsOf = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')!.get!;
  showDrawn(realDoc.body, cdoc.body, () => Array.from(kidsOf.call(realDoc.body) as NodeListOf<Node>).filter(n => n.nodeType === ELEMENT_NODE && !twinOf(n)));
  def(cdoc, 'elementFromPoint', (x: number, y: number) => eng.elementFromPoint(x, y));
  def(cdoc, 'elementsFromPoint', (x: number, y: number) => realDoc.elementsFromPoint(x, y));
  def(cdoc, 'createRange', () => new VRange());
  def(cdoc, 'evaluate', (expr: string, ctx: CNode, res: unknown, type?: number) => evaluateXPath(expr, ctx ?? cdoc.documentElement, res, type));
  const rev = realDoc.evaluate.bind(realDoc);
  def(realDoc, 'evaluate', (expr: string, ctx: Node | CNode, res: XPathNSResolver | null, type?: number, r?: XPathResult | null) => (ctx instanceof CNode || ctx === (cdoc as unknown) ? evaluateXPath(expr, ctx as CNode, res, type) : rev(expr, ctx as Node, res, type, r)));
  const ctw = realDoc.createTreeWalker.bind(realDoc);
  def(realDoc, 'createTreeWalker', (root: Node | CNode, what = 0xffffffff, filter: NodeFilter | null = null) => (root instanceof CNode ? new VTreeWalker(root, what, filter) : ctw(root as Node, what, filter)));
  def(realDoc, 'createRange', () => new VRange());
  def(realDoc, 'getSelection', () => vselection);
  def(window, 'getSelection', () => vselection);
  Object.defineProperty(realDoc, 'activeElement', { configurable: true, get: () => { if (eng.focusEl) return eng.focusEl; const a = realActive(); return a && !a.isConnected ? realDoc.body : a && a.getRootNode() !== realDoc ? realDoc.body : a ?? realDoc.body; } });
  

  drawnNodes.is = n => n instanceof CNode;
  // real elements accept drawn nodes: they go into the element's counterpart
  const NP = Node.prototype;
  const vthis = (n: Node): CNode => (n === realDoc ? cdoc.documentElement : n.nodeType === ELEMENT_NODE ? twinFor(n as Element) : cdoc.body);
  const ref = (r: unknown) => (r instanceof CNode || !r ? r : twinOf(r)) as CNode | null;
  for (const [k, at] of [['appendChild', 0], ['insertBefore', 0], ['removeChild', 0], ['replaceChild', 0], ['contains', 0], ['compareDocumentPosition', 0]] as const) {
    const f = NP[k] as (...a: unknown[]) => unknown;
    def(NP, k, function (this: Node, ...a: unknown[]) {
      if (!(a[at] instanceof CNode)) { if (a[1] instanceof CNode && k === 'insertBefore') a[1] = realOf(a[1]); return f.apply(this, a); }
      if (k === 'contains') return this === realDoc || this === realDoc.documentElement ? (a[0] as CNode).isConnected : twinOf(this)?.contains(a[0]) ?? false;
      return (vthis(this) as unknown as Record<string, (...x: unknown[]) => unknown>)[k](a[0], ref(a[1]));
    });
  }
  const EP = Element.prototype;
  for (const k of ['append', 'prepend', 'before', 'after', 'replaceWith', 'insertAdjacentElement'] as const) {
    const f = EP[k] as (...a: unknown[]) => unknown;
    def(EP, k, function (this: Element, ...a: unknown[]) {
      return a.some(x => x instanceof CNode) ? (vthis(this) as unknown as Record<string, (...x: unknown[]) => unknown>)[k](...a) : f.apply(this, a);
    });
  }
  foreignHooks.element = el => adopt(el);
  foreignHooks.find = twinOf;
  // the setters and methods of form controls, called on a drawn one (form libraries set values this way, for React to see a change)
  for (const [C, keys] of [[HTMLInputElement, ['value', 'checked', 'files', 'indeterminate']], [HTMLTextAreaElement, ['value']], [HTMLSelectElement, ['value', 'selectedIndex']]] as const) {
    for (const k of keys) {
      const d = Object.getOwnPropertyDescriptor(C.prototype, k);
      if (!d?.set || !d.get) continue;
      Object.defineProperty(C.prototype, k, {
        ...d,
        get(this: unknown) { return this instanceof CElement ? (this as unknown as Record<string, unknown>)[k] : d.get!.call(this); },
        set(this: unknown, v: unknown) {
          if (!(this instanceof CElement)) { d.set!.call(this, v); return; }
          const e = this as CElement & { _tracked?: string }, seen = e._tracked;
          (e as unknown as Record<string, unknown>)[k] = v;
          e._tracked = seen;
        },
      });
    }
  }
  for (const C of [HTMLElement, SVGElement]) for (const k of ['focus', 'blur', 'click'] as const) {
    const f = (C.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[k];
    if (f) def(C.prototype, k, function (this: unknown, ...a: unknown[]) { return this instanceof CElement ? (this as unknown as Record<string, (...x: unknown[]) => unknown>)[k](...a) : f.apply(this, a); });
  }

  // scroll extents must be current before the app reads/sets them
  for (const el of [realDoc.documentElement, realDoc.body]) {
    for (const k of ['scrollHeight', 'scrollWidth', 'clientHeight', 'clientWidth', 'offsetHeight']) {
      const d = Object.getOwnPropertyDescriptor(Element.prototype, k) ?? Object.getOwnPropertyDescriptor(HTMLElement.prototype, k);
      if (!d?.get) continue;
      const g = d.get;
      Object.defineProperty(el, k, { configurable: true, get() { if (k === 'scrollHeight' || k === 'offsetHeight') eng.complete(); else eng.ensureLayout(); return g.call(el); } });
    }
  }
  for (const k of ['scrollTo', 'scroll', 'scrollBy'] as const) {
    const f = window[k].bind(window) as (...a: unknown[]) => void;
    def(window, k, (...a: unknown[]) => {
      // (to the top of the page: whatever its layout)
      if (k !== 'scrollBy') { const x = typeof a[0] === 'object' && a[0] ? (a[0] as ScrollToOptions).left ?? 0 : Number(a[0] ?? 0), y = typeof a[0] === 'object' && a[0] ? (a[0] as ScrollToOptions).top : Number(a[1] ?? 0); if (!x && y === 0) { f(...a); return; } }
      eng.ensureLayout();
      // (somewhere below what is laid out so far)
      const o = a[0], top = typeof o === 'object' && o ? (o as ScrollToOptions).top ?? 0 : Number(a[1] ?? 0);
      if (eng.deferred.size && top > 0 && (k === 'scrollBy' ? window.scrollY : 0) + top + eng.vh > eng.docH) eng.complete();
      f(...a);
    });
  }

  // ---- getComputedStyle ----
  const gcs = window.getComputedStyle.bind(window);
  def(window, 'getComputedStyle', (el: Element | CElement, pseudo?: string | null) => {
    if (el instanceof CElement) {
      eng.settle(el);
      const cs = eng.computedStyleOf(el, pseudo ?? null);
      return cssStyleFor(el, cs ?? (cdoc.body.computed as ComputedStyle), eng, pseudo ? pseudo : null);
    }
    return gcs(el as Element, pseudo);
  });

  // ---- instanceof for virtual elements ----
  const tags: Record<string, string> = {
    HTMLInputElement: 'input', HTMLTextAreaElement: 'textarea', HTMLSelectElement: 'select', HTMLOptionElement: 'option', HTMLOptGroupElement: 'optgroup', HTMLButtonElement: 'button',
    HTMLAnchorElement: 'a', HTMLImageElement: 'img', HTMLDivElement: 'div', HTMLSpanElement: 'span', HTMLLIElement: 'li', HTMLUListElement: 'ul', HTMLOListElement: 'ol', HTMLDListElement: 'dl',
    HTMLFormElement: 'form', HTMLLabelElement: 'label', HTMLFieldSetElement: 'fieldset', HTMLLegendElement: 'legend', HTMLOutputElement: 'output', HTMLProgressElement: 'progress', HTMLMeterElement: 'meter',
    HTMLCanvasElement: 'canvas', HTMLDetailsElement: 'details', HTMLDialogElement: 'dialog', HTMLParagraphElement: 'p', HTMLHeadingElement: 'h1 h2 h3 h4 h5 h6', HTMLQuoteElement: 'blockquote q',
    HTMLTableElement: 'table', HTMLTableRowElement: 'tr', HTMLTableCellElement: 'td th', HTMLTableSectionElement: 'thead tbody tfoot', HTMLTableColElement: 'col colgroup', HTMLTableCaptionElement: 'caption',
    HTMLIFrameElement: 'iframe', HTMLVideoElement: 'video', HTMLAudioElement: 'audio', HTMLMediaElement: 'video audio', HTMLPictureElement: 'picture', HTMLSourceElement: 'source', HTMLPreElement: 'pre', HTMLHRElement: 'hr', HTMLBRElement: 'br',
    HTMLStyleElement: 'style', HTMLScriptElement: 'script', HTMLLinkElement: 'link', HTMLMetaElement: 'meta', HTMLTitleElement: 'title', HTMLBodyElement: 'body', HTMLHtmlElement: 'html', HTMLHeadElement: 'head', HTMLTemplateElement: 'template', HTMLDataListElement: 'datalist',
    SVGSVGElement: 'svg', SVGPathElement: 'path', SVGCircleElement: 'circle', SVGRectElement: 'rect', SVGLineElement: 'line', SVGEllipseElement: 'ellipse', SVGPolygonElement: 'polygon', SVGPolylineElement: 'polyline', SVGGElement: 'g', SVGTextElement: 'text',
  };
  const GRAPHICS = new Set(['svg', 'path', 'circle', 'rect', 'line', 'ellipse', 'polygon', 'polyline', 'g', 'text', 'image', 'use', 'foreignObject', 'a', 'switch', 'tspan', 'textPath']);
  const tagOf: Record<string, (el: CElement) => boolean> = {
    Node: () => true, Element: () => true, HTMLElement: el => !el.isSvg, SVGElement: el => el.isSvg,
    SVGGraphicsElement: el => el.isSvg && GRAPHICS.has(el.localName), SVGGeometryElement: el => el.isSvg && /^(path|circle|rect|line|ellipse|polygon|polyline)$/.test(el.localName),
  };
  for (const n in tags) { const set = tags[n].split(' '), svg = n.startsWith('SVG'); tagOf[n] = el => el.isSvg === svg && set.includes(el.localName); }
  for (const [name, test] of Object.entries(tagOf)) {
    const C = (window as unknown as Record<string, unknown>)[name] as { [Symbol.hasInstance]?: unknown } | undefined;
    if (!C) continue;
    const orig = Function.prototype[Symbol.hasInstance];
    Object.defineProperty(C, Symbol.hasInstance, {
      configurable: true,
      value(o: unknown) {
        if (o instanceof CNode) return name === 'Node' ? true : o.nodeType === ELEMENT_NODE && test(o as CElement);
        return orig.call(this, o);
      },
    });
  }
  // (events the engine makes are told apart by their type)
  const kinds: Record<string, RegExp> = {
    Event: /./, UIEvent: /^(pointer|gotpointer|lostpointer|mouse|click|dblclick|auxclick|contextmenu|touch|key|focus|blur|wheel|input|beforeinput|composition|drag|drop)/, MouseEvent: /^(pointer|gotpointer|lostpointer|mouse|click|dblclick|auxclick|contextmenu|wheel|drag|drop)/,
    PointerEvent: /^(pointer|gotpointer|lostpointer|click|auxclick|contextmenu)/, KeyboardEvent: /^key/, TouchEvent: /^touch/, FocusEvent: /^(focus|blur)/, WheelEvent: /^wheel/, InputEvent: /^(input|beforeinput)$/, SubmitEvent: /^submit$/, DragEvent: /^(drag|drop)/, ClipboardEvent: /^(copy|cut|paste)$/, CompositionEvent: /^composition/,
  };
  for (const n in kinds) {
    const C = (window as unknown as Record<string, unknown>)[n] as object | undefined;
    if (C) Object.defineProperty(C, Symbol.hasInstance, { configurable: true, value(o: unknown) { return o instanceof VEvent ? kinds[n].test(o.type) : Function.prototype[Symbol.hasInstance].call(this, o); } });
  }
  const TextC = window.Text as unknown as object;
  Object.defineProperty(TextC, Symbol.hasInstance, { configurable: true, value(o: unknown) { return o instanceof CText || Function.prototype[Symbol.hasInstance].call(Text, o); } });

  // ---- FormData, MutationObserver ----
  const NativeFD = window.FormData;
  def(window, 'FormData', new Proxy(NativeFD, { construct(C, [form, submitter]: [unknown, unknown], T) { if (form instanceof CElement) { const d = new C(); formDataOf(form, submitter as CElement | null, d); return d; } return Reflect.construct(C, form === undefined ? [] : submitter === undefined ? [form] : [form, submitter], T) as object; } }));
  installMutationObserver();

  // ---- ResizeObserver ----
  const NativeRO = window.ResizeObserver;
  const roList = new Set<VResizeObserver>();
  class VResizeObserver {
    cb: ResizeObserverCallback; native: ResizeObserver | null = null;
    targets = new Map<CElement, string>();
    constructor(cb: ResizeObserverCallback) { this.cb = cb; roList.add(this); }
    observe(t: Element | CElement, opts?: ResizeObserverOptions) {
      if (t instanceof CElement) { this.targets.set(t, ''); eng.requestLayout(); return; }
      (this.native ||= new NativeRO(this.cb)).observe(t as Element, opts);
    }
    unobserve(t: Element | CElement) { if (t instanceof CElement) this.targets.delete(t); else this.native?.unobserve(t as Element); }
    disconnect() { this.targets.clear(); this.native?.disconnect(); }
    check() {
      const entries: ROEntry[] = [];
      for (const [t, last] of this.targets) {
        if (eng.waits(t)) continue; // (looked at again when it is laid out)
        const b = t.box;
        const w = b ? b.w - b.pl - b.pr - b.bl - b.br : 0, h = b ? b.h - b.pt - b.pb - b.bt - b.bb : 0;
        const key = `${w}x${h}`;
        if (key === last) continue;
        this.targets.set(t, key);
        entries.push({ target: t, contentRect: new DOMRectReadOnly(b?.pl ?? 0, b?.pt ?? 0, w, h), borderBoxSize: [{ inlineSize: b?.w ?? 0, blockSize: b?.h ?? 0 }], contentBoxSize: [{ inlineSize: w, blockSize: h }] });
      }
      if (entries.length) { try { this.cb(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver); } catch (e) { setTimeout(() => { throw e; }); } }
    }
  }
  def(window, 'ResizeObserver', VResizeObserver);
  // observers are checked after layout, before paint: in the frame that laid out, or the next one for a forced layout
  let roQueued = false;
  eng.afterLayout.push(() => {
    if (!roList.size || roQueued) return;
    roQueued = true;
    eng.beforePaint.push(() => { roQueued = false; for (const r of roList) if (r.targets.size) r.check(); });
    if (!eng.inFrame) eng.schedule();
  });

  // ---- IntersectionObserver ----
  const NativeIO = window.IntersectionObserver;
  const ioList = new Set<VIntersectionObserver>();
  class VIntersectionObserver {
    cb: IntersectionObserverCallback; root: CElement | null; margin: number[]; thresholds: number[];
    targets = new Map<CElement, number>(); native: IntersectionObserver | null = null; opts?: IntersectionObserverInit;
    constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
      this.cb = cb; this.opts = opts;
      this.root = opts?.root instanceof CElement ? opts.root : null;
      const m = (opts?.rootMargin ?? '0px').trim().split(/\s+/).map(v => parseFloat(v) * (v.endsWith('%') ? 0.01 : 1));
      this.margin = [m[0] ?? 0, m[1] ?? m[0] ?? 0, m[2] ?? m[0] ?? 0, m[3] ?? m[1] ?? m[0] ?? 0];
      const th = opts?.threshold ?? 0;
      this.thresholds = (Array.isArray(th) ? th : [th]).slice().sort((a, b) => a - b);
      ioList.add(this);
    }
    get rootMargin() { return this.opts?.rootMargin ?? '0px'; }
    observe(t: Element | CElement) {
      if (t instanceof CElement) { this.targets.set(t, -2); eng.requestLayout(); return; }
      (this.native ||= new NativeIO(this.cb, this.opts)).observe(t as Element);
    }
    unobserve(t: Element | CElement) { if (t instanceof CElement) this.targets.delete(t); else this.native?.unobserve(t as Element); }
    disconnect() { this.targets.clear(); this.native?.disconnect(); }
    takeRecords() { return []; }
    check() {
      const entries: IntersectionObserverEntry[] = [];
      let rr: DOMRect;
      if (this.root) { const r = this.root.getBoundingClientRect(); rr = r; } else rr = new DOMRect(0, 0, eng.vw, eng.vh);
      const pct = (v: number, basis: number) => (Math.abs(v) < 1 && v !== 0 && (this.opts?.rootMargin ?? '').includes('%') ? v * basis : v);
      const [mt, mr, mb, ml] = this.margin;
      const root = new DOMRect(rr.x - pct(ml, rr.width), rr.y - pct(mt, rr.height), rr.width + pct(ml, rr.width) + pct(mr, rr.width), rr.height + pct(mt, rr.height) + pct(mb, rr.height));
      for (const [t, last] of this.targets) {
        if (eng.waits(t) && last === -1) continue; // below the screen
        const b = eng.waits(t) ? new DOMRect(0, eng.vh + 1000, 0, 0) : t.getBoundingClientRect();
        const x0 = Math.max(b.left, root.left), y0 = Math.max(b.top, root.top), x1 = Math.min(b.right, root.right), y1 = Math.min(b.bottom, root.bottom);
        const inter = x1 >= x0 && y1 >= y0 && t.isConnected && !!t.box;
        const area = b.width * b.height;
        const ratio = inter ? (area > 0 ? ((x1 - x0) * (y1 - y0)) / area : 1) : 0;
        let idx = -1;
        for (let i = 0; i < this.thresholds.length; i++) if (inter && ratio >= this.thresholds[i]) idx = i;
        if (!inter) idx = -1;
        if (idx === last) continue;
        this.targets.set(t, idx);
        entries.push({
          target: t as unknown as Element, time: performance.now(), rootBounds: root, boundingClientRect: b,
          intersectionRect: inter ? new DOMRect(x0, y0, x1 - x0, y1 - y0) : new DOMRect(0, 0, 0, 0), intersectionRatio: ratio, isIntersecting: inter,
        } as IntersectionObserverEntry);
      }
      if (entries.length) { try { this.cb(entries, this as unknown as IntersectionObserver); } catch (e) { setTimeout(() => { throw e; }); } }
    }
  }
  def(window, 'IntersectionObserver', VIntersectionObserver);
  let ioQueued = false;
  const ioCheck = () => { if (ioList.size && !ioQueued) { ioQueued = true; eng.beforePaint.push(() => { ioQueued = false; for (const o of ioList) if (o.targets.size) o.check(); }); } };
  eng.afterLayout.push(ioCheck);
  nativeAdd(window, 'scroll', () => { ioCheck(); eng.schedule(); }, { passive: true });
}
