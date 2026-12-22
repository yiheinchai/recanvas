// Layout: sizing, block flow, positioned boxes, intrinsic sizes, dispatch.

import { Box, buildGen, passGen, touch, type LayoutEntry } from './box';
import { resolveLen, viewport, type Len } from '../css/values';
import type { SizeVal } from '../css/computed';
import { layoutInline, inlineIntrinsic } from './inline';
import { layoutFlex, flexIntrinsic } from './flex';
import { layoutGrid, gridIntrinsic } from './grid';
import { layoutTable, tableIntrinsic, collapsedOuterEdges } from './table';
import { collapsedHalf as half } from './table';
import { anyFloats, clearTo, edgesAt, floats, floatsBottom, leaksFloats, nextBottom, placeFloat, setFloats, type FloatContext } from './float';
import { layoutReplaced, replacedIntrinsic } from './replaced';

export const LU = 64;
export const lt = (v: number) => (v >= 0 ? Math.floor(v * LU + 1e-7) : Math.ceil(v * LU - 1e-7)) / LU; // truncate to LayoutUnit
export const luCeil = (v: number) => Math.ceil(v * LU - 1e-7) / LU;
export const luRound = (v: number) => Math.round(v * LU) / LU;

export interface Space {
  cbW: number;          // containing block (content box) width, for % and auto width
  cbH: number | null;   // containing block height when definite
  forcedW?: number;     // border-box width imposed by parent (flex/grid/table)
  forcedH?: number;     // border-box height imposed by parent
  shrink?: boolean;     // width:auto shrinks to fit (inline-block, abs, float, flex/grid items with non-stretch)
  availW?: number;      // available width for shrink-to-fit (defaults to cbW)
  percentH?: number | null; // basis for % heights of children (defaults: own definite height)
  stretchH?: boolean;
  topMarginCollapsed?: boolean; // first child's top margin already absorbed by an ancestor
}

export let layoutGen = 0;
export function bumpGen() { layoutGen++; }

export function rl(l: Len, basis: number) { return lt(resolveLen(l, basis)); }

export function resolveEdges(box: Box, cbW: number) {
  const s = box.style;
  box.pt = rl(s.paddingTop, cbW); box.pr = rl(s.paddingRight, cbW); box.pb = rl(s.paddingBottom, cbW); box.pl = rl(s.paddingLeft, cbW);
  box.bt = s.borderTopWidth; box.br = s.borderRightWidth; box.bb = s.borderBottomWidth; box.bl = s.borderLeftWidth;
  // (rows and their groups have no borders of their own: in the collapsed model their cells take them)
  if (box.inner === 'row' || box.inner === 'row-group' || box.inner === 'column') { box.bt = box.br = box.bb = box.bl = 0; box.pt = box.pr = box.pb = box.pl = 0; }
  if (box.edges) {
    // collapsed borders: each cell owns half of shared borders
    const e = box.edges;
    box.bt = half(e[0].w, true); box.br = half(e[1].w, false); box.bb = half(e[2].w, false); box.bl = half(e[3].w, true);
  }
  if (box.legendDrop) box.pt += box.legendDrop;
  if (box.inner === 'table' && s.borderCollapse === 'collapse') {
    // collapsed model: no table padding; the table's border is half of the widest outer collapsed border
    box.pt = box.pr = box.pb = box.pl = 0;
    const e = collapsedOuterEdges(box);
    box.bt = half(e[0], false); box.br = half(e[1], true); box.bb = half(e[2], true); box.bl = half(e[3], false);
  }
  box.mt = s.marginTop === 'auto' ? 0 : rl(s.marginTop, cbW);
  box.mr = s.marginRight === 'auto' ? 0 : rl(s.marginRight, cbW);
  box.mb = s.marginBottom === 'auto' ? 0 : rl(s.marginBottom, cbW);
  box.ml = s.marginLeft === 'auto' ? 0 : rl(s.marginLeft, cbW);
}

export function bpW(b: Box) { return b.pl + b.pr + b.bl + b.br; }
export function bpH(b: Box) { return b.pt + b.pb + b.bt + b.bb; }

/** Resolve a width-like size value to a border-box px value, or null for auto/indefinite. */
export function resolveWidth(box: Box, v: SizeVal, cbW: number, isMax = false): number | null {
  if (v === 'auto' || v === 'none') return null;
  if (v === 'min-content') return minContent(box);
  if (v === 'max-content') return maxContent(box);
  if (v === 'fit-content') return Math.min(maxContent(box), Math.max(minContent(box), cbW - box.ml - box.mr));
  if (v === 'stretch') return cbW - box.ml - box.mr;
  if (typeof v === 'object' && 'fitContent' in v) return Math.min(maxContent(box), Math.max(minContent(box), rl(v.fitContent, cbW)));
  void isMax;
  const px = rl(v as Len, cbW);
  return box.style.boxSizing === 'border-box' ? Math.max(px, bpW(box)) : px + bpW(box);
}
export function resolveHeight(box: Box, v: SizeVal, cbH: number | null): number | null {
  if (v === 'auto' || v === 'none' || v === 'min-content' || v === 'max-content' || v === 'fit-content' || v === 'stretch') return null;
  if (typeof v === 'object' && 'fitContent' in v) return null;
  const l = v as Len;
  if (typeof l !== 'number' && cbH == null) return null;
  const px = rl(l, cbH ?? 0);
  return box.style.boxSizing === 'border-box' ? Math.max(px, bpH(box)) : px + bpH(box);
}

/** The width a box asks for: its `width`, or what its `aspect-ratio` makes of its height; null for auto. */
export function preferredWidth(box: Box, cbW: number, cbH: number | null): number | null {
  const s = box.style;
  if (s.width !== 'auto' || s.aspectRatio == null || box.inner === 'replaced') return resolveWidth(box, s.width, cbW);
  const h = resolveHeight(box, s.height, cbH);
  if (h == null) return null;
  const c = clampH(box, h, cbH), border = s.boxSizing === 'border-box';
  // (not narrower than its content, unless it scrolls or has a min-width)
  const least = s.minWidth === 'auto' && !isScrollContainer(box) ? contentSizes(box, bpW(box)).mn : bpW(box);
  return Math.max(least, lt((border ? c : c - bpH(box)) * s.aspectRatio) + (border ? 0 : bpW(box)));
}
/** The height an `aspect-ratio` gives a box whose width is known. */
function ratioHeight(box: Box): number {
  const border = box.style.boxSizing === 'border-box';
  return lt((box.w - (border ? 0 : bpW(box))) / box.style.aspectRatio!) + (border ? 0 : bpH(box));
}

export function clampW(box: Box, w: number, cbW: number) {
  const s = box.style;
  const mx = resolveWidth(box, s.maxWidth, cbW, true);
  if (mx != null) w = Math.min(w, mx);
  const mn = s.minWidth === 'auto' ? null : resolveWidth(box, s.minWidth, cbW);
  if (mn != null) w = Math.max(w, mn);
  return Math.max(w, bpW(box));
}
export function clampH(box: Box, h: number, cbH: number | null) {
  const s = box.style;
  const mx = resolveHeight(box, s.maxHeight, cbH);
  if (mx != null) h = Math.min(h, mx);
  const mn = s.minHeight === 'auto' ? null : resolveHeight(box, s.minHeight, cbH);
  if (mn != null) h = Math.max(h, mn);
  return Math.max(h, bpH(box));
}

export function isBfcRoot(box: Box): boolean {
  const s = box.style;
  if (box.inner !== 'flow') return true; // flow-root, flex, grid, table, cell, replaced...
  if (box.parent && !box.parent.parent) return true; // <html>
  if (s.overflowX !== 'visible' && s.overflowX !== 'clip') return true;
  if (s.overflowY !== 'visible' && s.overflowY !== 'clip') return true;
  if (s.float !== 'none' || box.isPositioned) return true;
  if (s.display === 'flow-root') return true;
  if (/\b(layout|paint|strict|content)\b/.test(s.contain)) return true;
  const p = box.parent;
  if (p && (p.inner === 'flex' || p.inner === 'grid')) return true;
  if (!p) return true;
  if (box.outer === 'inline') return true;
  return false;
}

// ---------------- intrinsic sizes (border-box, without margins) ----------------

export function minContent(box: Box): number { intrinsic(box); return box.minContent; }
export function maxContent(box: Box): number { intrinsic(box); return box.maxContent; }

function intrinsic(box: Box) {
  if (box.intrinsicGen === layoutGen) return;
  // a reused subtree has the same content as when its intrinsic sizes were measured
  if (box.intrinsicGen >= 0 && box.gen < buildGen) { box.intrinsicGen = layoutGen; resolveEdges(box, 0); return; }
  box.intrinsicGen = layoutGen;
  resolveEdges(box, 0);
  const s = box.style;
  const bp = bpW(box);
  // definite width short-circuits
  if (typeof s.width === 'number' || (typeof s.width === 'object' && s.width && 'px' in s.width && s.width.pct === 0)) {
    const w = resolveWidth(box, s.width, 0)!;
    box.minContent = box.maxContent = clampIntrinsic(box, w);
    return;
  }
  const byRatio = s.aspectRatio != null ? preferredWidth(box, 0, null) : null;
  if (byRatio != null && s.width === 'auto') { box.minContent = box.maxContent = clampIntrinsic(box, byRatio); return; }
  const { mn, mx } = contentSizes(box, bp);
  box.minContent = clampIntrinsic(box, mn);
  box.maxContent = clampIntrinsic(box, Math.max(mn, mx));
}
/** The narrowest and widest its content makes a box, whatever width it is given. */
function contentSizes(box: Box, bp: number): { mn: number; mx: number } {
  let mn = 0, mx = 0;
  switch (box.inner) {
    case 'replaced': { const r = replacedIntrinsic(box); mn = r.min; mx = r.max; break; }
    case 'flex': { const r = flexIntrinsic(box); mn = r.min + bp; mx = r.max + bp; break; }
    case 'grid': { const r = gridIntrinsic(box); mn = r.min + bp; mx = r.max + bp; break; }
    case 'table': { const r = tableIntrinsic(box); mn = r.min + bp; mx = r.max + bp; break; }
    default: {
      if (box.inlineContent) { const r = inlineIntrinsic(box); mn = r.min; mx = r.max; }
      else {
        let row = 0;
        for (const c of box.children) {
          if (c.isPositioned) continue;
          intrinsic(c);
          const cm = marginsInline(c);
          // (floats go side by side)
          if (c.style.float !== 'none') mx = Math.max(mx, (row += c.maxContent + cm)); else row = 0;
          mn = Math.max(mn, c.minContent + cm);
          mx = Math.max(mx, c.maxContent + cm);
        }
      }
      mn += bp; mx += bp;
    }
  }
  return { mn, mx };
}
/** How narrow a flex item may get when it has no `min-width`: its content's size, also when its width is given. */
export function contentMin(box: Box): number {
  intrinsic(box);
  const w = box.style.width;
  return typeof w === 'number' || (typeof w === 'object' && w && 'px' in w && w.pct === 0) ? contentSizes(box, bpW(box)).mn : box.minContent;
}
export function clampIntrinsic(box: Box, w: number) {
  const s = box.style;
  if (typeof s.maxWidth === 'number') w = Math.min(w, resolveWidth(box, s.maxWidth, 0)!);
  if (typeof s.minWidth === 'number') w = Math.max(w, resolveWidth(box, s.minWidth, 0)!);
  return w;
}
export function marginsInline(c: Box) {
  const s = c.style;
  const f = (m: Len | 'auto') => (m === 'auto' ? 0 : typeof m === 'number' ? m : 0);
  return f(s.marginLeft) + f(s.marginRight);
}

// ---------------- main entry ----------------

const NO_CACHE = new Set(['cell', 'row', 'row-group', 'column', 'caption', 'text', 'inline', 'br']);
/** A cached layout result: the space (compared field by field) and the box's own results in it. */
class Entry {
  // the space
  cbW: number; cbH: number | null; forcedW: number | undefined; forcedH: number | undefined; shrink: boolean; availW: number | undefined;
  percentH: number | null | undefined; stretchH: boolean; tmc: boolean; pInner: string;
  space: Space;
  // the results
  w = 0; h = 0; mt = 0; mr = 0; mb = 0; ml = 0; pt = 0; pr = 0; pb = 0; pl = 0; bt = 0; br = 0; bb = 0; bl = 0;
  natW = 0; natH = 0; natRatio = 0; baseline: number | null = null; lastBaseline: number | null = null;
  st0 = 0; st1 = 0; sb0 = 0; sb1 = 0; flags = 0;
  /** The layout pass the results are from. */
  pass = -1;
  constructor(s: Space, pInner: string) {
    this.cbW = s.cbW; this.cbH = s.cbH; this.forcedW = s.forcedW; this.forcedH = s.forcedH; this.shrink = !!s.shrink; this.availW = s.availW;
    this.percentH = s.percentH; this.stretchH = !!s.stretchH; this.tmc = !!s.topMarginCollapsed; this.pInner = pInner;
    this.space = { ...s };
  }
}
const same = (a: number | null | undefined, b: number | null | undefined) => a === b || (a !== a && b !== b);
function matches(e: Entry, s: Space, pInner: string) {
  return same(e.cbW, s.cbW) && same(e.cbH, s.cbH) && same(e.forcedW, s.forcedW) && same(e.forcedH, s.forcedH) && e.shrink === !!s.shrink &&
    same(e.availW, s.availW) && same(e.percentH, s.percentH) && e.stretchH === !!s.stretchH && e.tmc === !!s.topMarginCollapsed && e.pInner === pInner;
}
/** Whether `box` is cached at all, and the cached entry for `space` if there is one. */
function cacheable(box: Box): boolean {
  if (NO_CACHE.has(box.inner) || box.anonymous) return false;
  // (what lies beside floats, or lets its own out, depends on more than its space)
  if (anyFloats && !isBfcRoot(box) && (floats?.items.length || leaksFloats(box, isBfcRoot))) return false;
  const p = box.parent;
  return !(p && NO_CACHE.has(p.inner));
}
function findEntry(box: Box, s: Space): Entry | null {
  const lc = box.lc as unknown as Entry[] | null;
  if (!lc) return null;
  const pInner = box.parent ? box.parent.inner : '';
  // the last one applied first: a box is usually laid out in the space it had last time
  const a = box.akey as unknown as Entry | null;
  if (a && matches(a, s, pInner)) return a;
  for (let i = lc.length - 1; i >= 0; i--) if (lc[i] !== a && matches(lc[i], s, pInner)) return lc[i];
  return null;
}
function save(box: Box, e: Entry) {
  e.w = box.w; e.h = box.h; e.mt = box.mt; e.mr = box.mr; e.mb = box.mb; e.ml = box.ml;
  e.pt = box.pt; e.pr = box.pr; e.pb = box.pb; e.pl = box.pl; e.bt = box.bt; e.br = box.br; e.bb = box.bb; e.bl = box.bl;
  e.natW = box.natW; e.natH = box.natH; e.natRatio = box.natRatio; e.baseline = box.baseline; e.lastBaseline = box.lastBaseline;
  e.st0 = box.marginStrutTop[0]; e.st1 = box.marginStrutTop[1]; e.sb0 = box.marginStrutBottom[0]; e.sb1 = box.marginStrutBottom[1];
  e.flags = (box.isScroller ? 1 : 0) | (box.collapsedThroughTop ? 2 : 0) | (box.visibleOverflow ? 4 : 0);
  e.pass = layoutGen;
}
function restore(box: Box, e: Entry) {
  box.w = e.w; box.h = e.h; box.mt = e.mt; box.mr = e.mr; box.mb = e.mb; box.ml = e.ml;
  box.pt = e.pt; box.pr = e.pr; box.pb = e.pb; box.pl = e.pl; box.bt = e.bt; box.br = e.br; box.bb = e.bb; box.bl = e.bl;
  box.natW = e.natW; box.natH = e.natH; box.natRatio = e.natRatio; box.baseline = e.baseline; box.lastBaseline = e.lastBaseline;
  box.marginStrutTop = [e.st0, e.st1]; box.marginStrutBottom = [e.sb0, e.sb1];
  box.isScroller = !!(e.flags & 1); box.collapsedThroughTop = !!(e.flags & 2); box.visibleOverflow = !!(e.flags & 4);
}

/** Lay out `box` (sets w/h and children). Position (x,y) is set by the parent. */
export function layoutBox(box: Box, space: Space): void {
  if (!cacheable(box)) { box.akey = null; layoutBoxReal(box, space); return; }
  const prev = box.akey;
  let e = findEntry(box, space);
  // laid out in this space before, by this pass or (a clean subtree) an earlier one: take its results (internals are fixed
  // up afterwards if they were from another space). Within a pass nothing changes, so a new box measured more than once
  // in the same space (nested flex and grid items are, at every level) is laid out once.
  if (e && (box.gen < buildGen || e.pass === layoutGen)) {
    box.akey = e as unknown as LayoutEntry;
    restore(box, e);
    if (box.akey !== box.ikey) stale.push(box);
    if (box.akey !== prev) touch(box);
    return;
  }
  layoutBoxReal(box, space);
  const lc = (box.lc ||= []) as unknown as Entry[];
  if (!e) {
    e = new Entry(space, box.parent ? box.parent.inner : '');
    lc.push(e);
    if (lc.length > 8) lc.shift();
  }
  save(box, e);
  box.akey = box.ikey = e as unknown as LayoutEntry;
}

/** Lay out a new box ahead of its container's layout, in every space its sibling `like` was laid out in (their
 * results are in its cache when the container is laid out). */
export function preLayoutBox(box: Box, like: Box) {
  const lc = like.lc as unknown as Entry[] | null;
  if (!lc) return;
  const a = like.akey as unknown as Entry | null;
  for (const e of lc) if (e !== a && e.space.forcedH === undefined) layoutBox(box, { ...e.space });
  if (a) layoutBox(box, { ...a.space });
}

/**
 * After a layout pass: a box whose last cached result came from a different space than its
 * children reflect is laid out again in that space, keeping the results its parent saw.
 */
let stale: Box[] = [];
export function fixStaleInternals() {
  const depth = (b: Box) => { let d = 0; for (let p = b.parent; p; p = p.parent) d++; return d; };
  // (outermost first: laying one out again may leave others in it stale, or settle them)
  while (stale.length) {
    const l = stale; stale = [];
    for (const [, b] of l.map(b => [depth(b), b] as const).sort((x, y) => x[0] - y[0])) fixStale(b);
  }
}
function fixStale(b: Box) {
  if (b.akey && b.ikey !== b.akey) {
    const e = b.akey as unknown as Entry, keep = new Entry(e.space, e.pInner);
    save(b, keep);
    const x = b.x, y = b.y;
    layoutBoxReal(b, e.space);
    b.ikey = b.akey;
    restore(b, keep); b.x = x; b.y = y;
  }
}

function layoutBoxReal(box: Box, space: Space): void {
  touch(box);
  markLaid(box);
  if (box.legend) {
    // the legend is laid out first: the content starts below it, and the border runs through its middle
    const lg = box.legend;
    box.legendDrop = 0;
    resolveEdges(box, space.cbW);
    const w = (space.forcedW ?? computeBlockWidth(box, space)) - bpW(box);
    layoutBox(lg, { cbW: w, cbH: null, shrink: true });
    box.legendDrop = Math.max(0, lg.h + lg.mt + lg.mb - box.bt);
    const s = lg.style, free = Math.max(0, w - lg.w - lg.ml - lg.mr), al = s.marginLeft === 'auto' ? (s.marginRight === 'auto' ? 'center' : 'right') : s.marginRight === 'auto' ? 'left' : lg.el?.getAttribute('align') ?? 'left';
    lg.x = box.bl + box.pl + lg.ml + (al === 'center' ? free / 2 : al === 'right' ? free : 0); lg.y = lg.mt;
  }
  resolveEdges(box, space.cbW);
  switch (box.inner) {
    case 'replaced': layoutReplaced(box, space); break;
    case 'flex': layoutFlex(box, space); break;
    case 'grid': layoutGrid(box, space); break;
    case 'table': layoutTable(box, space); break;
    default: layoutFlowBox(box, space);
  }
  // (a box that has a height by its ratio holds its content in that, like one with a height of its own)
  if (box.style.aspectRatio != null && space.forcedH == null && (box.inner === 'flex' || box.inner === 'grid') && resolveHeight(box, box.style.height, space.cbH) == null) {
    const h = clampH(box, ratioHeight(box), space.cbH);
    if (h > box.h + 0.01 || (h < box.h - 0.01 && isScrollContainer(box))) {
      resolveEdges(box, space.cbW);
      if (box.inner === 'flex') layoutFlex(box, { ...space, forcedH: h }); else layoutGrid(box, { ...space, forcedH: h });
    }
  }
  if (box.inner === 'flex') staticInContainer(box, box.style.flexDirection.startsWith('row')); else if (box.inner === 'grid') staticInContainer(box, null);
  box.isScroller = isScrollContainer(box);
  layoutAbsChildren(box);
}

/** The boxes a layout of `b` may write to without laying them out: its children (positions, stretched sizes), the
 * inline content of its lines, the rows and cells of a table. */
function markLaid(b: Box) {
  // (once in a pass is enough: this goes through all of a table)
  if (b.laid === passGen) return;
  b.laid = passGen;
  if (b.marker) b.marker.chg = passGen;
  for (const c of b.children) {
    c.chg = passGen;
    if ((c.outer === 'inline' && (c.inner === 'inline' || c.inner === 'flow')) || c.anonymous || b.inner === 'table' || b.inner === 'row-group' || b.inner === 'row') markLaid(c);
  }
}

export function isScrollContainer(box: Box) {
  const s = box.style;
  return (s.overflowX !== 'visible' && s.overflowX !== 'clip') || (s.overflowY !== 'visible' && s.overflowY !== 'clip');
}

/** Width for a block-level/flow box per CSS 2.1 §10.3. Returns border-box width; sets auto margins. */
export function computeBlockWidth(box: Box, space: Space): number {
  const s = box.style;
  if (space.forcedW != null) return space.forcedW;
  const cbW = space.cbW;
  let w = preferredWidth(box, cbW, space.cbH);
  if (w == null) {
    // (a button is as wide as its content even as a block)
    if (space.shrink || box.outer === 'inline' || s.float !== 'none' || box.el?.localName === 'button') {
      const avail = (space.availW ?? cbW) - box.ml - box.mr;
      w = Math.min(Math.max(minContent(box), avail), maxContent(box));
    } else {
      w = cbW - box.ml - box.mr;
    }
  }
  w = clampW(box, w, cbW);
  // auto margins (block-level, in flow)
  if (box.outer === 'block' && !space.shrink && s.float === 'none' && !box.isPositioned) {
    const free = cbW - w - box.ml - box.mr;
    const la = s.marginLeft === 'auto', ra = s.marginRight === 'auto';
    if (la && ra) { box.ml += lt(Math.max(0, free) / 2); box.mr = cbW - w - box.ml; }
    else if (la) box.ml += Math.max(0, free);
    else if (ra) box.mr += free;
    else box.mr += free; // over-constrained: margin-right absorbs (ltr)
  }
  return w;
}

function layoutFlowBox(box: Box, space: Space) {
  const s = box.style;
  box.w = computeBlockWidth(box, space);
  const cw = Math.max(0, box.w - bpW(box));
  const specH = space.forcedH ?? resolveHeight(box, s.height, space.cbH);
  const ownDefiniteH = specH != null ? Math.max(0, specH - bpH(box)) : null;
  let contentH: number;
  const outer = floats, own = anyFloats && (!outer || isBfcRoot(box));
  let ox = 0, oy = 0;
  if (own) setFloats({ items: [], x: 0, y: 0, last: -Infinity });
  else if (outer) { ox = outer.x; oy = outer.y; outer.x += box.ml + box.bl + box.pl; outer.y += box.bt + box.pt; }
  if (box.inlineContent) {
    contentH = layoutInline(box, cw, ownDefiniteH);
  } else {
    contentH = layoutBlockChildren(box, cw, ownDefiniteH, !!space.topMarginCollapsed);
  }
  if (own) { contentH = Math.max(contentH, floatsBottom()); setFloats(outer); }
  else if (outer) { outer.x = ox; outer.y = oy; }
  let h = specH ?? contentH + bpH(box);
  if (specH == null && s.aspectRatio != null && space.forcedH == null) {
    h = isScrollContainer(box) ? ratioHeight(box) : Math.max(h, ratioHeight(box));
  }
  if (space.forcedH == null) {
    const own = h;
    h = clampH(box, h, space.cbH);
    // (the last child's margin ends inside a box that its min-height makes taller)
    if (h > own + 0.01) box.marginStrutBottom = [0, 0];
  }
  // line clamp
  if (s.lineClamp != null && box.lines && box.lines.length > s.lineClamp && specH == null) {
    const last = box.lines[s.lineClamp - 1];
    h = last.top + last.height - box.bt - box.pt + bpH(box);
  }
  box.h = h;
  // buttons center their content vertically
  if (box.el && box.el.localName === 'button' && box.inner !== 'flex' && box.inner !== 'grid') {
    const extra = box.h - bpH(box) - contentH;
    if (Math.abs(extra) > 0.01) shiftContent(box, lt(extra / 2));
  }
}

function shiftContent(box: Box, dy: number) {
  if (box.lines) for (const l of box.lines) { l.top += dy; l.baseline += dy; for (const f of l.frags) f.baseline += dy; for (const a of l.atomics) a.y += dy; }
  if (box.lines) { for (const c of allInlineBoxes(box)) if (c.inlineFrags) for (const f of c.inlineFrags) f.y += dy; }
  else for (const c of box.children) if (!c.isPositioned) c.y += dy;
  if (box.baseline != null) box.baseline += dy;
  if (box.lastBaseline != null) box.lastBaseline += dy;
}
function allInlineBoxes(box: Box): Box[] {
  const out: Box[] = [];
  const walk = (b: Box) => { for (const c of b.children) { if (c.outer === 'inline' && c.inner === 'inline') { out.push(c); walk(c); } } };
  walk(box);
  return out;
}

// ---------------- block flow with margin collapsing ----------------

type Strut = [number, number];
const strutAdd = (s: Strut, m: number): Strut => [Math.max(s[0], m > 0 ? m : 0), Math.min(s[1], m < 0 ? m : 0)];
const strutSum = (s: Strut) => s[0] + s[1];
const strutMerge = (a: Strut, b: Strut): Strut => [Math.max(a[0], b[0]), Math.min(a[1], b[1])];

function canCollapseTop(box: Box) { return !isBfcRoot(box) && box.pt === 0 && box.bt === 0; }

/** Top margin strut of a block (own margin + collapsed-through first child). Requires edges resolved. */
function topStrut(box: Box, cbW: number): Strut {
  resolveEdges(box, cbW);
  let st: Strut = strutAdd([0, 0], box.mt);
  if (box.inner === 'flow' && !box.inlineContent && canCollapseTop(box)) {
    for (const c of box.children) {
      if (c.isPositioned || c.style.float !== 'none') continue;
      st = strutMerge(st, topStrut(c, cbW));
      if (!isEmptyCollapsible(c)) break;
      st = strutAdd(st, c.mb);
    }
  }
  return st;
}

/** Inline content that makes no line: nothing, white space, and inline boxes with only that and no edges of their own. */
function noLine(k: Box): boolean {
  if (k.isPositioned) return true;
  if (k.inner === 'text') return /^[ \t\n\r]*$/.test(k.text) && k.style.whiteSpaceCollapse === 'collapse';
  if (k.inner !== 'inline' || k.el?.localName === 'br') return false;
  const s = k.style, zero = (v: unknown) => v === 0;
  return zero(s.paddingLeft) && zero(s.paddingRight) && zero(s.marginLeft) && zero(s.marginRight) && (s.borderLeftStyle === 'none' || !s.borderLeftWidth) && (s.borderRightStyle === 'none' || !s.borderRightWidth) && k.children.every(noLine);
}
function isEmptyCollapsible(c: Box): boolean {
  if (c.inner !== 'flow' || isBfcRoot(c)) return false;
  const s = c.style;
  if (c.pt || c.pb || c.bt || c.bb) return false;
  if (s.height !== 'auto' && !(typeof s.height === 'number' && s.height === 0)) return false;
  if (s.minHeight !== 'auto' && !(typeof s.minHeight === 'number' && s.minHeight === 0)) return false;
  if (c.inlineContent) return c.children.every(noLine);
  return c.children.every(k => k.isPositioned || k.style.float !== 'none' || isEmptyCollapsible(k));
}

/** Lays out block-level children; returns content height. */
function layoutBlockChildren(box: Box, cw: number, definiteH: number | null, topCollapsed: boolean): number {
  let y = 0;
  let pending: Strut = [0, 0];
  const collapseTop = canCollapseTop(box);
  const collapseBottom = !isBfcRoot(box) && box.pb === 0 && box.bb === 0 && box.style.height === 'auto';
  let first = true;
  let lastInFlow: Box | null = null;
  box.baseline = null; box.lastBaseline = null;
  const children = box.children;
  for (const c of children) {
    if (c.isLegend) continue;
    if (c.isPositioned) {
      c.staticParent = box; c.staticAX = c.staticAY = -1; c.staticX = box.bl + box.pl; c.staticY = box.bt + box.pt + y + strutSum(pending);
      continue;
    }
    if (c.style.float !== 'none' && floats) {
      layoutBox(c, { cbW: cw, cbH: definiteH, shrink: true, availW: cw });
      placeFloat(c, box, cw, y + (first && collapseTop ? 0 : strutSum(pending)));
      if (c.style.position === 'relative') applyRelative(c, cw, definiteH);
      continue;
    }
    const st = topStrut(c, cw);
    let cy: number;
    let childTopCollapsed = false;
    if (first && collapseTop && topCollapsed) {
      // our top margin (with this child's) was absorbed by an ancestor
      cy = 0; childTopCollapsed = true;
    } else if (first && collapseTop) {
      // child's top margin collapses through us: absorbed by our own margin (handled by parent)
      cy = 0; childTopCollapsed = true;
    } else {
      const merged = strutMerge(pending, st);
      cy = y + strutSum(merged);
      childTopCollapsed = canCollapseTop(c);
    }
    let empty = isEmptyCollapsible(c), at = -1;
    const fl: FloatContext | null = floats;
    if (fl?.items.length) {
      if (c.style.clear !== 'none') { const to = clearTo(c.style.clear); if (to > cy) { cy = to; empty = false; } }
      if (isBfcRoot(c)) {
        // beside the floats: as wide as they leave, or below them
        const auto = c.style.width === 'auto' && c.inner !== 'table' && c.inner !== 'replaced';
        for (;;) {
          const [l, r] = edgesAt(cy, 1, cw), x0 = Math.max(l, c.ml), room = cw - x0 - Math.max(r, c.mr);
          if (l || r) at = x0;
          layoutBox(c, { cbW: cw, cbH: definiteH, ...(auto && (l || r) ? { forcedW: clampW(c, Math.max(0, room), cw) } : {}) });
          if ((!l && !r) || (auto ? minContent(c) : c.w) <= room + 0.01) break;
          const n = nextBottom(cy);
          if (n == null) break;
          cy = n; at = -1;
        }
      } else {
        const y0 = fl.y;
        fl.y += cy;
        layoutBox(c, { cbW: cw, cbH: definiteH, topMarginCollapsed: childTopCollapsed && c.inner === 'flow' });
        fl.y = y0;
      }
    } else {
      if (fl) fl.y += cy;
      layoutBox(c, { cbW: cw, cbH: definiteH, topMarginCollapsed: childTopCollapsed && c.inner === 'flow' });
      if (fl) fl.y -= cy;
    }
    // the child's own top margin is part of `st`; position border box
    c.x = box.bl + box.pl + (at >= 0 ? at : c.ml);
    c.y = box.bt + box.pt + cy;
    if (empty) {
      // margins collapse through: carry them forward
      pending = strutAdd(strutMerge(first && collapseTop ? [0, 0] : pending, st), c.mb);
      if (first && collapseTop) { /* still first */ } else first = false;
      continue;
    }
    if (c.style.position === 'relative' || c.style.position === 'sticky') applyRelative(c, cw, definiteH);
    if (box.baseline == null && c.baseline != null && c.style.position !== 'absolute') box.baseline = c.y + c.baseline;
    if (c.lastBaseline != null || c.baseline != null) box.lastBaseline = c.y + (c.lastBaseline ?? c.baseline!);
    y = cy + c.h;
    pending = bottomStrut(c);
    first = false;
    lastInFlow = c;
  }
  void lastInFlow;
  if (collapseBottom) {
    box.marginStrutBottom = pending;
    return y;
  }
  box.marginStrutBottom = [0, 0];
  return y + strutSum(pending);
}

function bottomStrut(c: Box): Strut {
  let st: Strut = strutAdd([0, 0], c.mb);
  if (c.inner === 'flow' && !c.inlineContent && !isBfcRoot(c) && c.pb === 0 && c.bb === 0 && c.style.height === 'auto') st = strutMerge(st, c.marginStrutBottom);
  return st;
}

/** Where the absolutely positioned children of a flex or grid container go when nothing places them: as if each were its only item. */
export function staticInContainer(box: Box, row: boolean | null) {
  const s = box.style;
  const side = (v: string) => (v === 'center' || v === 'space-around' || v === 'space-evenly' ? 0 : v === 'end' || v === 'flex-end' || v === 'right' || v === 'self-end' ? 1 : -1);
  for (const c of box.children) {
    if (!c.isPositioned || c.isLegend) continue;
    c.staticParent = box; c.staticX = box.bl + box.pl; c.staticY = box.bt + box.pt;
    c.staticW = box.contentW; c.staticH = box.contentH;
    const al = c.style.alignSelf === 'auto' ? s.alignItems : c.style.alignSelf;
    if (row === null) { c.staticAX = side(c.style.justifySelf === 'auto' ? s.justifyItems : c.style.justifySelf); c.staticAY = side(al); continue; }
    let main = side(s.justifyContent), cross = side(al);
    if (s.flexDirection.endsWith('reverse')) main = -(main || -0) || main;
    if (s.flexWrap === 'wrap-reverse') cross = cross ? -cross : cross;
    c.staticAX = row ? main : cross; c.staticAY = row ? cross : main;
  }
}

export function applyRelative(c: Box, cbW: number, cbH: number | null) {
  const s = c.style;
  if (s.position === 'sticky') return; // applied at paint/scroll time
  let dx = 0, dy = 0;
  if (s.left !== 'auto') dx = rl(s.left, cbW); else if (s.right !== 'auto') dx = -rl(s.right, cbW);
  if (s.top !== 'auto') { if (typeof s.top === 'number' || cbH != null) dy = rl(s.top, cbH ?? 0); }
  else if (s.bottom !== 'auto') { if (typeof s.bottom === 'number' || cbH != null) dy = -rl(s.bottom, cbH ?? 0); }
  c.x += dx; c.y += dy;
}

// ---------------- absolutely positioned boxes ----------------

export function layoutAbsChildren(cb: Box) {
  if (!cb.absChildren.length) return;
  const padW = cb.w - cb.bl - cb.br;
  const padH = cb.h - cb.bt - cb.bb;
  // (the viewport's own size is the page's; what is fixed to it can have more or less)
  for (const a of cb.absChildren) layoutAbs(a, cb, padW, a.fixedRoot ? viewport.fixedH : padH);
}

/** Offset of `b`'s border box relative to `anc`'s border box (both laid out). */
export function offsetWithin(b: Box | null, anc: Box): { x: number; y: number } {
  let x = 0, y = 0;
  for (let n = b; n && n !== anc; n = n.parent) { x += n.x; y += n.y; }
  return { x, y };
}

export function layoutAbs(a: Box, cb: Box, padW: number, padH: number) {
  const s = a.style;
  resolveEdges(a, padW);
  // static position relative to cb border box
  let sx = 0, sy = 0;
  if (a.staticParent) {
    const o = offsetWithin(a.staticParent, cb);
    sx = o.x + a.staticX; sy = o.y + a.staticY;
    if (a.staticAX < 0) { /* at the start */ } else sx += (a.staticW) * (a.staticAX ? 1 : 0.5);
    if (a.staticAY >= 0) sy += a.staticH * (a.staticAY ? 1 : 0.5);
  }
  const L = s.left === 'auto' ? null : rl(s.left, padW);
  const R = s.right === 'auto' ? null : rl(s.right, padW);
  const T = s.top === 'auto' ? null : rl(s.top, padH);
  const B = s.bottom === 'auto' ? null : rl(s.bottom, padH);
  // width
  let w = preferredWidth(a, padW, padH);
  const autoML = s.marginLeft === 'auto', autoMR = s.marginRight === 'auto';
  if (w == null) {
    if (L != null && R != null) w = padW - L - R - a.ml - a.mr;
    else {
      const avail = (L != null ? padW - L : R != null ? padW - R : padW - (sx - cb.bl)) - a.ml - a.mr;
      w = Math.min(Math.max(minContent(a), avail), maxContent(a));
    }
  }
  w = clampW(a, w, padW);
  if (L != null && R != null && (autoML || autoMR) && s.width !== 'auto') {
    const free = padW - L - R - w;
    if (autoML && autoMR) { a.ml = Math.max(0, free / 2); a.mr = a.ml; } else if (autoML) a.ml = free - a.mr; else a.mr = free - a.ml;
  }
  // height
  let h = resolveHeight(a, s.height, padH);
  const forcedH = h == null && T != null && B != null ? padH - T - B - a.mt - a.mb : null;
  layoutBox(a, { cbW: padW, cbH: padH, forcedW: w, forcedH: h ?? (forcedH != null ? Math.max(clampH(a, forcedH, padH), 0) : undefined) });
  h = a.h;
  const autoMT = s.marginTop === 'auto', autoMB = s.marginBottom === 'auto';
  if (T != null && B != null && (autoMT || autoMB) && s.height !== 'auto') {
    const free = padH - T - B - h;
    if (autoMT && autoMB) { a.mt = Math.max(0, free / 2); a.mb = a.mt; } else if (autoMT) a.mt = free - a.mb; else a.mb = free - a.mt;
  }
  let x: number, y: number;
  if (L != null) x = cb.bl + L + a.ml;
  else if (R != null) x = cb.bl + padW - R - a.mr - w;
  else x = a.staticAX < 0 ? sx + a.ml : a.staticAX ? sx - a.mr - w : sx + (a.ml - a.mr - w) / 2;
  if (T != null) y = cb.bt + T + a.mt;
  else if (B != null) y = cb.bt + padH - B - a.mb - h;
  else y = a.staticAY < 0 ? sy + a.mt : a.staticAY ? sy - a.mb - h : sy + (a.mt - a.mb - h) / 2;
  // store position relative to the box tree parent
  const po = offsetWithin(a.parent, cb);
  const nx = x - po.x, ny = y - po.y;
  if (nx !== a.x || ny !== a.y) touch(a);
  a.x = nx; a.y = ny;
}

/** Assign absolutely positioned boxes to their containing blocks. A subtree reused from the last build is not walked:
 * the assignments inside it stand, and its positioned boxes whose containing block is outside it (recorded when it
 * was last walked) are handed to the current ones. */
export function assignContainingBlocks(root: Box, viewportBox: Box) {
  const { walk } = assigner(viewportBox);
  root.absChildren = [];
  walk(root, root, viewportBox);
}
/** The same inside a new box that is not in the tree yet: what has its containing block outside it is recorded, for when
 * it is. */
export function assignWithin(b: Box) {
  const out = new Box(null, b.style, null);
  out.children = [b];
  assigner(out).walk(out, out, out);
}
function assigner(viewportBox: Box) {
  const assign = (c: Box, cbAbs: Box, cbFixed: Box) => {
    const pos = c.style.position;
    const cb = pos === 'absolute' ? cbAbs : pos === 'fixed' ? cbFixed : null;
    const fr = pos === 'fixed' && cbFixed === viewportBox;
    if (cb) cb.absChildren.push(c);
    if (c.cb !== cb || c.fixedRoot !== fr) { c.cb = cb; c.fixedRoot = fr; touch(c); }
  };
  const walk = (b: Box, cbAbs: Box, cbFixed: Box) => {
    for (const c of b.children) {
      assign(c, cbAbs, cbFixed);
      const establishesAbs = c.style.position !== 'static' || hasTransformish(c);
      const establishesFixed = hasTransformish(c);
      const ka = establishesAbs ? c : cbAbs, kf = establishesFixed ? c : cbFixed;
      if (c.esc && c.gen < buildGen) {
        for (const e of c.esc) assign(e, ka, kf);
        continue;
      }
      c.absChildren = [];
      const same = ka === kf, a0 = ka.absChildren.length, f0 = kf.absChildren.length;
      walk(c, ka, kf);
      const esc = ka === c ? [] : ka.absChildren.slice(a0);
      if (!same && kf !== c) esc.push(...kf.absChildren.slice(f0));
      c.esc = esc;
    }
  };
  return { walk };
}

export function hasTransformish(b: Box) {
  const s = b.style;
  return s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none' || s.filter !== 'none' || s.backdropFilter !== 'none' ||
    (s.contain !== 'none' && /\b(layout|paint|strict|content)\b/.test(s.contain)) || (s.willChange !== 'auto' && /\b(transform|filter)\b/.test(s.willChange));
}
