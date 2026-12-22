// Layout box tree built from the virtual DOM + computed styles.

import { noteFloat } from './float';
import { CElement, CNode, CText, ELEMENT_NODE, TEXT_NODE } from '../dom';
import { ComputedStyle, INHERITED } from '../css/computed';
import { isShared, markShared } from '../css/cascade';
import { formatCounter } from '../counters';

export type Inner = 'flow' | 'flow-root' | 'flex' | 'grid' | 'table' | 'row-group' | 'row' | 'cell' | 'caption' | 'replaced' | 'text' | 'br' | 'inline' | 'column';

export interface TextFrag {
  kind: 'text';
  box: Box;          // text box
  text: string;      // displayed text
  start: number;     // offset in box.text (processed)
  end: number;
  x: number;         // left, relative to the IFC container content box... (stored relative to container border box)
  w: number;
  baseline: number;  // relative to container border box
  font: string;
  style: ComputedStyle;
  hasEllipsis?: boolean;
}
export interface InlineFrag { box: Box; x: number; y: number; w: number; h: number; first: boolean; last: boolean }
export interface Line { top: number; height: number; baseline: number; frags: TextFrag[]; left: number; width: number; atomics: Box[] }

/** Box-tree build generation: boxes made in an earlier build than the current one are reused whole subtrees. */
export let buildGen = 0;
export function bumpBuild() { buildGen++; }

/** Tree pass generation (a layout, or styles patched in place): the whole-tree passes after layout (absolute
 * positions, stacking flags, extents) skip a subtree that has not changed since they last went through it. */
export let passGen = 0;
export function bumpPass() { passGen++; }
/** Mark `b` changed in this pass, with its ancestors (a box marked changed always has its ancestors marked). */
export function touch(b: Box | null) {
  for (let p = b; p && p.chg !== passGen; p = p.parent) p.chg = passGen;
}
/** Mark `b` changed after the last pass (its style was written in place): the next pass goes through it. */
export function touchNext(b: Box | null) {
  for (let p = b; p && p.chg <= passGen; p = p.parent) p.chg = passGen + 1;
}

/** One cached layout result of a box, for the space it was laid out in (layout.ts fills and reads it). */
export interface LayoutEntry { readonly brand: 'LayoutEntry' }

export class Box {
  /** Build generation this box was made in. */
  gen = buildGen;
  /** Layout cache: results per space (most recent last); `ikey` is the entry the subtree's internals currently reflect,
   * `akey` the last one applied. */
  lc: LayoutEntry[] | null = null;
  ikey: LayoutEntry | null = null;
  akey: LayoutEntry | null = null;
  el: CElement | null;
  node: CNode | null;
  pseudo: string | null = null;
  style: ComputedStyle;
  parent: Box | null = null;
  children: Box[] = [];
  outer: 'block' | 'inline' = 'block';
  inner: Inner = 'flow';
  anonymous = false;
  // text
  text = '';
  textMap: number[] | null = null; // processed index → node data index
  // geometry: border box relative to parent box border box
  x = 0; y = 0; w = 0; h = 0;
  // absolute (document/viewport) position of border box
  ax = 0; ay = 0;
  mt = 0; mr = 0; mb = 0; ml = 0;
  pt = 0; pr = 0; pb = 0; pl = 0;
  bt = 0; br = 0; bb = 0; bl = 0;
  // inline formatting results
  lines: Line[] | null = null;
  inlineFrags: InlineFrag[] | null = null; // for inline boxes: per-line fragments (relative to IFC container border box)
  ifcOwner: Box | null = null; // for inline/text boxes: the block container that laid them out
  baseline: number | null = null; // first baseline from border-box top
  lastBaseline: number | null = null;
  // flow
  inlineContent = false; // block container whose children are inline-level
  absChildren: Box[] = []; // positioned descendants whose containing block is this box
  cb: Box | null = null; // containing block for absolutely/fixed positioned boxes
  sc = false; // establishes a stacking context
  /** Where an absolutely positioned child of a flex or grid container goes in the space there: -1 start, 0 centre, 1 end. */
  staticW = 0; staticH = 0; staticAX = -1; staticAY = -1;
  staticX = 0; staticY = 0; staticParent: Box | null = null; staticInline = false;
  isScroller = false;
  scrollW = 0; scrollH = 0;
  fixedRoot = false; // position: fixed relative to viewport
  /** Attached to the viewport rather than the page: fixed to it, or sticky to the page's scroll (painted in the compositor's fixed pass). */
  vpAttached = false;
  /** Paint culling: stamps marking a box with a running animation, and its ancestors (their recorded extents are
   * stale while it moves). */
  animRoot = 0; noCull = 0; laid = -1;
  /** For an animated box: how far its content moved since its extents were recorded (null: unknown). */
  animShift: [number, number] | null = null;
  /** This box or a descendant is vpAttached. */
  hasVp = false;
  /** Is it, or does it hold, a positioned box or stacking context? */
  hasZ = true;
  /** The last pass that changed this box or its subtree (a new box: never seen by a pass). */
  chg = Number.MAX_SAFE_INTEGER;
  /** Cached results of the tree passes, with the pass they were made in: extents; stacking flags (the flags the
   * walk came in with, sticky descendants, whether one is viewport-attached); scroll clamping; the positioned
   * descendants whose containing block is outside this box. */
  extG = -1; extR = 0; extB = 0;
  fbG = -1; fbCtx = 0; fbSticky: Box[] | null = null; fbHv = false; fbHz = false;
  csG = -1;
  esc: Box[] | null = null;
  // stacking & paint
  stackingContext = false;
  zIndex = 0;
  marker: Box | null = null;
  /** A fieldset's legend, over its top border, and how far that border is moved down for it. */
  legend: Box | null = null; legendDrop = 0;
  /** A disclosure marker: which way its triangle points. */
  triangle = '';
  isLegend = false;
  /** In a table with collapsed borders: the borders a cell ends up with (top, right, bottom, left). */
  edges: Edge[] | null = null; lastCol = false; lastRow = false;
  // margin collapsing results
  collapsedThroughTop = false;
  marginStrutTop: [number, number] = [0, 0]; // [max positive, min negative]
  marginStrutBottom: [number, number] = [0, 0];
  // caches
  intrinsicGen = -1; minContent = 0; maxContent = 0;
  layoutKey = '';
  /** Index of children laid out for tables. */
  tableCol = 0; tableRow = 0; colSpan = 1; rowSpan = 1;
  /** for replaced: intrinsic */
  natW = 0; natH = 0; natRatio = 0;
  visibleOverflow = true;
  constructor(el: CElement | null, style: ComputedStyle, node: CNode | null = el) {
    this.el = el; this.style = style; this.node = node;
  }
  // text boxes share their parent's style object, so position/float there belong to the parent
  get isPositioned() { if (this.inner === 'text') return false; if (this.isLegend) return true; const p = this.style.position; return p === 'absolute' || p === 'fixed'; }
  get contentW() { return this.w - this.pl - this.pr - this.bl - this.br; }
  get contentH() { return this.h - this.pt - this.pb - this.bt - this.bb; }
}

const anonStyles = new WeakMap<ComputedStyle, Map<string, ComputedStyle>>();
export function anonStyle(parent: ComputedStyle, display = 'block'): ComputedStyle {
  if (!isShared(parent)) return makeAnonStyle(parent, display);
  let m = anonStyles.get(parent);
  if (!m) anonStyles.set(parent, (m = new Map()));
  let s = m.get(display);
  if (!s) { s = makeAnonStyle(parent, display); markShared(s); m.set(display, s); }
  return s;
}
function makeAnonStyle(parent: ComputedStyle, display: string): ComputedStyle {
  const cs = new ComputedStyle();
  for (const k of INHERITED) (cs as unknown as Record<string, unknown>)[k] = (parent as unknown as Record<string, unknown>)[k];
  cs.vars = parent.vars;
  cs.display = display;
  return cs;
}

export interface Edge { w: number; style: string; color: string }

const REPLACED = new Set(['img', 'svg', 'canvas', 'input', 'select', 'textarea', 'iframe', 'video', 'audio', 'object', 'embed', 'progress', 'meter']);

export function isReplaced(el: CElement) {
  if (el.localName === 'input' && el.type === 'hidden') return false;
  return REPLACED.has(el.localName) && !(el.isSvg && el.localName !== 'svg');
}

function classify(box: Box, cs: ComputedStyle, el: CElement | null) {
  if (cs.float !== 'none') noteFloat();
  const d = cs.display;
  box.outer = d.startsWith('inline') || d === 'ruby' ? 'inline' : 'block';
  if (el && isReplaced(el)) { box.inner = 'replaced'; return; }
  switch (d) {
    case 'inline': box.inner = 'inline'; break;
    case 'block': case 'list-item': box.inner = 'flow'; break;
    case 'inline-block': case 'flow-root': box.inner = 'flow-root'; break;
    case 'flex': case 'inline-flex': box.inner = 'flex'; break;
    case 'grid': case 'inline-grid': box.inner = 'grid'; break;
    case 'table': case 'inline-table': box.inner = 'table'; break;
    case 'table-row-group': case 'table-header-group': case 'table-footer-group': box.inner = 'row-group'; box.outer = 'block'; break;
    case 'table-row': box.inner = 'row'; box.outer = 'block'; break;
    case 'table-cell': box.inner = 'cell'; box.outer = 'block'; break;
    case 'table-caption': box.inner = 'caption'; break;
    case 'table-column': case 'table-column-group': box.inner = 'column'; break;
    default: box.inner = 'flow';
  }
  // buttons are block containers even when inline-level
  if (el && el.localName === 'button' && box.inner === 'inline') box.inner = 'flow-root';
}

export interface BuildCtx {
  styleOf(el: CElement): ComputedStyle | null;
  pseudoOf(el: CElement, which: 'before' | 'after' | 'marker'): ComputedStyle | null;
  contentText(el: CElement, cs: ComputedStyle): string | null;
  /** Elements shown above everything else, in order, and the document element, whose box holds them. */
  topLayer?: { root: CElement; els: CElement[] };
  /** Reuse the previous box subtree of elements with no layout change. */
  reuse?: boolean;
}

/** Build the box for `el` (already styled). Returns null for display:none. */
export function buildBox(el: CElement, ctx: BuildCtx): Box | null {
  const cs = ctx.styleOf(el);
  const old = el.box;
  if (ctx.reuse && old && !el._ld && !el._ldd && cs && old.style === cs && cs.display !== 'none' && old.gen < buildGen) {
    classify(old, cs, el); // the parent may have changed how it treats this box (flex items become blocks)
    return old;
  }
  el._ld = false; el._ldd = false;
  el.box = null;
  if (!cs || cs.display === 'none') return null;
  const box = new Box(el, cs);
  el.box = box;
  // the new box takes over the old one's damage record, so a rebuilt but unchanged box repaints nothing
  if (old) box.dmg = old.dmg;
  classify(box, cs, el);
  if (box.inner === 'replaced') return box;
  if (el.isSvg) return box; // non-root svg elements are painted by the svg painter
  const kids: Box[] = [];
  const addPseudo = (which: 'before' | 'after') => {
    const ps = ctx.pseudoOf(el, which);
    if (!ps || ps.display === 'none') return;
    const txt = ctx.contentText(el, ps);
    if (txt == null) return;
    const pb = new Box(null, ps, el);
    pb.pseudo = which;
    classify(pb, ps, null);
    if (txt) {
      const tb = new Box(null, ps, null);
      tb.inner = 'text'; tb.outer = 'inline'; tb.text = txt; tb.pseudo = which;
      pb.children.push(tb); tb.parent = pb;
      fixupChildren(pb);
    }
    kids.push(pb);
  };
  addPseudo('before');
  collectChildren(el, ctx, kids);
  addPseudo('after');
  if (ctx.topLayer?.root === el) for (const t of ctx.topLayer.els) {
    if (!t.isConnected) continue;
    const bs = t.pseudo.backdrop;
    if (bs && bs.display !== 'none' && t.computed && t.computed.display !== 'none') { const bb = new Box(null, bs, t); bb.pseudo = 'backdrop'; classify(bb, bs, null); kids.push(bb); }
    const b = buildBox(t, ctx);
    if (b) kids.push(b);
  }
  for (const k of kids) k.parent = box;
  box.children = kids;
  if (cs.display === 'list-item' || (el.localName === 'summary' && cs.display === 'list-item')) {
    const ms = ctx.pseudoOf(el, 'marker');
    if (ms && cs.listStyleType !== 'none') {
      const mb = new Box(null, ms, el);
      mb.pseudo = 'marker';
      mb.outer = 'inline'; mb.inner = 'text';
      mb.text = (ms.content !== 'normal' ? ctx.contentText(el, ms) : null) ?? markerText(el, cs);
      mb.parent = box;
      if (ms.content === 'normal' && cs.listStyleType.startsWith('disclosure-') && cs.listStylePosition === 'inside') {
        // a triangle, drawn where a small inline block stands
        const st = Object.assign(new ComputedStyle(), ms), em = ms.fontSize;
        st.display = 'inline-block'; st.width = st.height = 0.66 * em; st.marginRight = 0.4 * em;
        mb.style = st; mb.text = ''; mb.inner = 'flow-root'; mb.triangle = cs.listStyleType;
        box.children.unshift(mb);
      }
      if (mb.text) {
        if (cs.listStylePosition === 'inside') { box.children.unshift(mb); }
        else box.marker = mb;
      }
    }
  }
  if (el.localName === 'fieldset') {
    const l = kids.find(k => k.el?.localName === 'legend' && !k.isPositioned && k.style.float === 'none');
    if (l) { l.isLegend = true; if (l.outer === 'inline') { l.outer = 'block'; if (l.inner === 'inline') l.inner = 'flow'; } box.legend = l; }
  }
  fixupChildren(box);
  // anonymous boxes (wrappers, pseudo-elements) take over the records of their counterparts in the old box
  if (old) {
    const ok = old.children;
    for (let i = 0; i < box.children.length && i < ok.length; i++) {
      const k = box.children[i], o = ok[i];
      if (k && o && !k.el && !o.el && !k.dmg && o.dmg && k.pseudo === o.pseudo && k.inner === o.inner) k.dmg = o.dmg;
    }
  }
  return box;
}

function collectChildren(el: CNode, ctx: BuildCtx, kids: Box[]) {
  for (const c of el.childNodes) {
    if (c.nodeType === TEXT_NODE) {
      const t = c as CText;
      if (!t.data) continue;
      const parentCs = ctx.styleOf(el as CElement)!;
      const tb = new Box(null, parentCs, t);
      tb.inner = 'text'; tb.outer = 'inline';
      tb.text = t.data;
      t.box = tb;
      kids.push(tb);
    } else if (c.nodeType === ELEMENT_NODE) {
      const ce = c as CElement;
      const cs = ctx.styleOf(ce);
      if (ce._topLayer && ctx.topLayer) continue; // (made by the root)
      if (cs && cs.display === 'contents') { ce.box = null; collectChildren(ce, ctx, kids); continue; }
      const b = buildBox(ce, ctx);
      if (b) kids.push(b);
    }
  }
}

function isWhitespaceText(b: Box) {
  return b.inner === 'text' && b.style.whiteSpaceCollapse === 'collapse' && /^[ \t\n\r\f]*$/.test(b.text);
}

/** Wrap inline runs in anonymous blocks where needed; flex/grid items; tables. */
function fixupChildren(box: Box) {
  const inner = box.inner;
  const kids = box.children;
  if (inner === 'inline') return; // inline boxes keep inline children (block-in-inline is approximated)
  const inFlow = (b: Box) => b.inner === 'text' || (!b.isPositioned && b.style.float === 'none');
  if (inner === 'flex' || inner === 'grid') {
    const out: Box[] = [];
    let run: Box[] = [];
    const flush = () => {
      if (run.length && !run.every(b => isWhitespaceText(b) || b.isPositioned)) {
        const anon = new Box(null, anonStyle(box.style), null);
        anon.anonymous = true; anon.outer = 'block'; anon.inner = 'flow';
        anon.children = run.filter(b => !b.isPositioned); for (const r of anon.children) r.parent = anon;
        anon.parent = box;
        anon.inlineContent = true;
        out.push(anon);
        for (const r of run) if (r.isPositioned) out.push(r);
      } else for (const r of run) if (r.isPositioned) out.push(r);
      run = [];
    };
    for (const k of kids) {
      if (k.inner === 'text' || (k.outer === 'inline' && k.inner === 'inline')) run.push(k);
      else { flush(); out.push(k); }
    }
    flush();
    box.children = out;
    for (const k of out) { k.parent = box; if (k.outer === 'inline' && k.inner !== 'text') k.outer = 'block'; }
    return;
  }
  if (inner === 'table' || inner === 'row-group' || inner === 'row') {
    box.children = kids.filter(k => !isWhitespaceText(k));
    return;
  }
  if (inner === 'replaced') return;
  // block container
  const flowKids = kids.filter(inFlow);
  const hasBlock = flowKids.some(k => k.outer === 'block');
  const hasInline = flowKids.some(k => k.outer === 'inline' && !isWhitespaceText(k));
  if (!hasBlock) { box.inlineContent = flowKids.length > 0 || kids.length > 0; return; }
  if (!hasInline) {
    // drop whitespace-only text
    box.children = kids.filter(k => !(k.inner === 'text' && isWhitespaceText(k)));
    box.inlineContent = false;
    return;
  }
  const out: Box[] = [];
  let run: Box[] = [];
  const flush = () => {
    const real = run.filter(b => !(b.isPositioned));
    if (real.length && !real.every(isWhitespaceText)) {
      const anon = new Box(null, anonStyle(box.style), null);
      anon.anonymous = true; anon.outer = 'block'; anon.inner = 'flow'; anon.inlineContent = true;
      anon.children = run; for (const r of run) r.parent = anon;
      anon.parent = box;
      out.push(anon);
    } else out.push(...run.filter(b => b.isPositioned));
    run = [];
  };
  for (const k of kids) {
    if (k.outer === 'inline' || (!inFlow(k) && run.length)) run.push(k);
    else { flush(); out.push(k); }
  }
  flush();
  for (const k of out) k.parent = box;
  box.children = out;
  box.inlineContent = false;
}

function markerText(el: CElement, cs: ComputedStyle): string {
  const t = cs.listStyleType;
  if (t === 'none') return '';
  if (/^["']/.test(t)) return t.slice(1, -1);
  if (/^(disc|circle|square|disclosure-(open|closed))$/.test(t)) return `${formatCounter(0, t)} `;
  return `${formatCounter(ordinal(el), t)}. `;
}

const ordinals = new WeakMap<CElement, { gen: number; of: Map<CElement, number> }>();
/** The number of a list item: counted for the whole list once per build. */
function ordinal(el: CElement): number {
  const list = el.parentNode;
  if (!list) return 1;
  let o = ordinals.get(list);
  if (!o || o.gen !== buildGen || !o.of.has(el)) {
    o = { gen: buildGen, of: new Map() };
    const items = list.children.filter(c => c.localName === 'li'), back = list.localName === 'ol' && list.hasAttribute('reversed');
    const start = parseInt(list.getAttribute('start') ?? '', 10);
    let n = Number.isNaN(start) ? (back ? items.length : 1) : start;
    for (const li of items) { const v = parseInt(li.getAttribute('value') ?? '', 10); if (!Number.isNaN(v)) n = v; o.of.set(li, n); n += back ? -1 : 1; }
    ordinals.set(list, o);
  }
  return o.of.get(el) ?? 1;
}
