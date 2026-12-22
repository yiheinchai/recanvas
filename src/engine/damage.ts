// Damage: which parts of the screen a restyle or layout changed, found by comparing every box with what it was at the
// last comparison (where its ink was, which style, line layout and image it had). Only those regions are repainted.
//
// Each box's own ink rectangle is mapped through the transforms, sticky offsets and scroll offsets above it into its
// layer's coordinates: the document for the page, the viewport for viewport-attached boxes. A box that moved or changed
// damages its old and new rectangles; a stacking context whose own style changed (opacity, z-index, transform...)
// damages its whole subtree; a box that disappeared damages where it was.

import { passGen, type Box } from './layout/box';
import type { ComputedStyle } from './css/computed';
import { transformMatrix, inkMargin, filterReach } from './paint/paint';
import { isTransparent } from './paint/color';

interface Rec {
  gen: number; vp: boolean;
  x0: number; y0: number; x1: number; y1: number;
  s0: number; s1: number; s2: number; s3: number;
  /** The rows the subtree's boxes take up, painted or not. */
  p0: number; p1: number;
  st: ComputedStyle; ln: unknown; img: unknown;
  /** Content transform (layout → layer coordinates) for descendants. */
  a: number; b: number; c: number; d: number; e: number; f: number;
  /** The tree pass this subtree was last compared after, and whether it holds a box placed by scrolling (sticky, or a
   * scroller's content), which can move without a pass. */
  dg: number; dyn: boolean;
  /** How far filters spread it. */
  grow: number;
  /** The comparison this box was last gone through in (its children's records are from then, too), and those records. */
  vg: number; kids: Rec[];
}
/** Is a box's record the one of the last comparison (its parent, last gone through then, saw it)? */
export function recorded(b: Box): boolean { const r = b.dmg, p = b.parent?.dmg; return !!r && !!p && r.gen === p.vg; }
declare module './layout/box' { interface Box { dmg?: Rec; dmgForced?: number } }

export interface DamageSink {
  /** Page rows (document CSS px) changed. */
  doc(y0: number, y1: number): void;
  /** A viewport region (CSS px) of the viewport-attached layer changed. */
  client(x0: number, y0: number, x1: number, y1: number): void;
}

/** An edge moved (an empty rectangle's infinite edges compare equal to each other). */
function moved(a: number, b: number) { return a !== b && !(Math.abs(a - b) <= 1e-3); }

const margins = new WeakMap<ComputedStyle, { k: string; m: number }>();
function margin(s: ComputedStyle): number {
  const k = s.boxShadow + '|' + s.outlineStyle + s.outlineWidth + '|' + s.outlineOffset + '|' + s.textShadow;
  const c = margins.get(s);
  if (c && c.k === k) return c.m;
  const m = inkMargin(s);
  margins.set(s, { k, m });
  return m;
}

/** True when the box itself draws nothing (no background, border, shadow, outline or replaced content): its own
 * rectangle moving or changing size repaints nothing; what it holds is compared box by box. The root never paints its
 * own decorations, and the box whose background became the canvas's (`bgSource`) does not paint it. */
function inkless(bx: Box, s: ComputedStyle, root: boolean, bgSource: Box | null): boolean {
  if (root) return true;
  if (bx.inner === 'replaced' || bx.isScroller) return false;
  if (bx.bt || bx.br || bx.bb || bx.bl) return false;
  if (s.boxShadow !== 'none' || (s.outlineStyle !== 'none' && s.outlineWidth > 0)) return false;
  return bx === bgSource || (isTransparent(s.backgroundColor) && s.backgroundImage === 'none');
}

export class Damager {
  private gen = 0;
  /** Boxes whose painting changed without a change this comparison can see (marked by the engine). */
  forced = new Set<Box>();
  /** Damaged area in viewport heights (page rows plus overlay), to decide when repainting everything is simpler. */
  area = 0;
  private sink!: DamageSink;
  private sx = 0; private sy = 0;
  private sticky!: (b: Box) => { x: number; y: number };
  private vh = 0;
  private bgSource: Box | null = null;

  get primed() { return this.gen > 0; }
  set primed(v: boolean) { if (!v) this.gen = 0; }
  get generation() { return this.gen; }

  run(root: Box, sink: DamageSink, scrollX: number, scrollY: number, vh: number, sticky: (b: Box) => { x: number; y: number }, bgSource: Box | null = null) {
    this.gen++;
    this.bgSource = bgSource;
    this.sink = sink; this.sx = scrollX; this.sy = scrollY; this.sticky = sticky; this.vh = vh;
    this.area = 0;
    // a forced box is compared with its ancestors (an unchanged subtree is otherwise not gone through)
    for (const b of this.forced) for (let p: Box | null = b; p && p.dmgForced !== this.gen; p = p.parent) p.dmgForced = this.gen;
    // (a rebuilt box of the same element changes nothing for the boxes below it)
    const bgEl = bgSource ? bgSource.el : null;
    this.reuse = bgEl === this.lastBg;
    this.lastBg = bgEl;
    this.left.length = 0;
    this.visit(root, 1, 0, 0, 1, 0, 0, false);
    // (looked at last: a box that is no longer where it was may have been found elsewhere since)
    for (const r of this.left) this.gone(r);
    this.left.length = 0;
    this.forced.clear();
  }

  private reuse = false;
  private lastBg: object | null = null;
  /** Records of boxes that were not found under the parent they had. */
  private left: Rec[] = [];
  private gone(r: Rec) {
    if (r.gen === this.gen) return;
    r.gen = this.gen;
    this.hit(r.vp, r.x0, r.y0, r.x1, r.y1);
    for (const k of r.kids) this.gone(k);
    r.kids = [];
  }

  private hit(vp: boolean, x0: number, y0: number, x1: number, y1: number) {
    if (!(x1 > x0 && y1 > y0)) return;
    if (vp) this.sink.client(x0, y0, x1, y1); else this.sink.doc(y0, y1);
    this.area += (y1 - y0) / (this.vh || 1);
  }

  /** How far an animated box's content moved since the last comparison, when it only moved (its transform now
   * differs from the recorded one by a translation): its subtree's recorded extents, shifted by that, still bound it.
   * Null when it cannot be told (scaled, rotated, or no current record). */
  shift(bx: Box): [number, number] | null {
    const r = bx.dmg, s = bx.style, pos = s.position;
    if (!r || !recorded(bx) || r.vp || pos === 'sticky' || pos === 'fixed' || bx.vpAttached) return null;
    const pb = (pos === 'absolute' && bx.cb && bx.cb !== bx.parent ? bx.cb : bx.parent);
    const p = pb?.dmg;
    if (!p || p.vp) return null;
    let a = p.a, b = p.b, c = p.c, d = p.d, e = p.e, f = p.f;
    const tm = transformMatrix(bx);
    if (tm) {
      const na = a * tm.a + c * tm.b, nb = b * tm.a + d * tm.b, nc = a * tm.c + c * tm.d, nd = b * tm.c + d * tm.d;
      const ne = a * tm.e + c * tm.f + e, nf = b * tm.e + d * tm.f + f;
      a = na; b = nb; c = nc; d = nd; e = ne; f = nf;
    }
    const el = bx.el;
    if (bx.isScroller && el && (el.scrollX_ || el.scrollY_)) { e -= a * el.scrollX_ + c * el.scrollY_; f -= b * el.scrollX_ + d * el.scrollY_; }
    const eps = 1e-6;
    if (Math.abs(a - r.a) > eps || Math.abs(b - r.b) > eps || Math.abs(c - r.c) > eps || Math.abs(d - r.d) > eps) return null;
    return [e - r.e, f - r.f];
  }

  /** How far the filters of the boxes around spread what is painted. */
  private grow = 0;
  private visit(bx: Box, a: number, b: number, c: number, d: number, e: number, f: number, vp: boolean): boolean {
    const g = this.grow;
    if (bx.inner !== 'text' && bx.style.filter !== 'none') this.grow += filterReach(bx.style.filter);
    const on = this.compare(bx, a, b, c, d, e, f, vp);
    this.grow = g;
    return on;
  }
  private compare(bx: Box, a: number, b: number, c: number, d: number, e: number, f: number, vp: boolean): boolean {
    if (bx.inner === 'text') return false;
    const s = bx.style;
    if (s.display === 'none') return false;
    const pos = s.position;
    // the coordinates this box is painted in
    if (bx.vpAttached && !vp) {
      vp = true;
      if (pos === 'fixed') { a = 1; b = 0; c = 0; d = 1; e = 0; f = 0; }
      else { e -= this.sx; f -= this.sy; }
    } else if ((pos === 'absolute' || pos === 'fixed') && bx.cb && bx.cb !== bx.parent && bx.cb.dmg && bx.cb.dmg.gen === this.gen) {
      const r = bx.cb.dmg;
      a = r.a; b = r.b; c = r.c; d = r.d; e = r.e; f = r.f; vp = r.vp;
    }
    const tm = transformMatrix(bx);
    if (tm) {
      const na = a * tm.a + c * tm.b, nb = b * tm.a + d * tm.b, nc = a * tm.c + c * tm.d, nd = b * tm.c + d * tm.d;
      const ne = a * tm.e + c * tm.f + e, nf = b * tm.e + d * tm.f + f;
      a = na; b = nb; c = nc; d = nd; e = ne; f = nf;
    }
    if (pos === 'sticky') { const o = this.sticky(bx); if (o.x || o.y) { e += a * o.x + c * o.y; f += b * o.x + d * o.y; } }
    // own ink in layout coordinates
    const g = this.grow, m = margin(s) + g;
    let lx0 = bx.ax - m, ly0 = bx.ay - m, lx1 = bx.ax + bx.w + m, ly1 = bx.ay + bx.h + m;
    if (inkless(bx, s, !bx.parent?.parent, this.bgSource)) { lx0 = ly0 = Infinity; lx1 = ly1 = -Infinity; }
    if (bx.outer === 'inline' && bx.inner === 'inline' && bx.inlineFrags && bx.ifcOwner) {
      const o = bx.ifcOwner;
      lx0 = ly0 = Infinity; lx1 = ly1 = -Infinity;
      for (const fr of bx.inlineFrags) {
        lx0 = Math.min(lx0, o.ax + fr.x - m); ly0 = Math.min(ly0, o.ay + fr.y - m);
        lx1 = Math.max(lx1, o.ax + fr.x + fr.w + m); ly1 = Math.max(ly1, o.ay + fr.y + fr.h + m);
      }
      if (lx0 > lx1) { lx0 = ly0 = Infinity; lx1 = ly1 = -Infinity; }
    }
    const lines = bx.lines;
    if (lines) {
      const tsm = s.textShadow !== 'none' ? m : g;
      for (const l of lines) {
        const t = bx.ay + l.top - 4 - tsm, btm = bx.ay + l.top + l.height + 4 + tsm;
        if (t < ly0) ly0 = t; if (btm > ly1) ly1 = btm;
        for (const fr of l.frags) {
          const x0 = bx.ax + fr.x - 8 - tsm, x1 = bx.ax + fr.x + fr.w + 8 + tsm;
          if (x0 < lx0) lx0 = x0; if (x1 > lx1) lx1 = x1;
        }
      }
    }
    const mk = bx.marker;
    if (mk) { const k = 8 + g; lx0 = Math.min(lx0, mk.ax - k); ly0 = Math.min(ly0, mk.ay - k); lx1 = Math.max(lx1, mk.ax + mk.w + k); ly1 = Math.max(ly1, mk.ay + mk.h + k); }
    // mapped into the layer
    let x0: number, y0: number, x1: number, y1: number;
    if (!(lx1 >= lx0 && ly1 >= ly0)) { x0 = y0 = Infinity; x1 = y1 = -Infinity; }
    else if (b === 0 && c === 0) {
      x0 = a * lx0 + e; x1 = a * lx1 + e; if (x0 > x1) { const t = x0; x0 = x1; x1 = t; }
      y0 = d * ly0 + f; y1 = d * ly1 + f; if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
    } else {
      const px = [a * lx0 + c * ly0 + e, a * lx1 + c * ly0 + e, a * lx0 + c * ly1 + e, a * lx1 + c * ly1 + e];
      const py = [b * lx0 + d * ly0 + f, b * lx1 + d * ly0 + f, b * lx0 + d * ly1 + f, b * lx1 + d * ly1 + f];
      x0 = Math.min(...px); x1 = Math.max(...px); y0 = Math.min(...py); y1 = Math.max(...py);
    }
    const img = bx.el?._img?.bitmap ?? null;
    let r = bx.dmg;
    const changed = !r || r.vp !== vp || r.st !== s || r.ln !== lines || r.img !== img || this.forced.has(bx) ||
      moved(r.x0, x0) || moved(r.y0, y0) || moved(r.x1, x1) || moved(r.y1, y1);
    // a stacking context whose own style changed repaints its subtree (opacity, order, filters apply to all of it)
    // (as does one whose clipping changed: overflow, clip-path or mask)
    const whole = !!r && changed && r.st !== s && (bx.sc || pos !== 'static' || r.st.overflowX !== s.overflowX ||
      r.st.overflowY !== s.overflowY || r.st.clipPath !== s.clipPath || r.st.visibility !== s.visibility);
    const old = whole && r ? [r.s0, r.s1, r.s2, r.s3, r.vp] as const : null;
    if (changed) {
      if (r && r.gen !== this.gen) this.hit(r.vp, r.x0, r.y0, r.x1, r.y1);
      this.hit(vp, x0, y0, x1, y1);
    }
    const fresh = !r;
    if (!r) { r = { gen: 0, vp, x0, y0, x1, y1, s0: 0, s1: 0, s2: 0, s3: 0, p0: 0, p1: 0, st: s, ln: lines, img, a, b, c, d, e, f, dg: -1, dyn: true, vg: -1, grow: g, kids: [] }; bx.dmg = r; }
    r.gen = this.gen; r.vp = vp; r.x0 = x0; r.y0 = y0; r.x1 = x1; r.y1 = y1; r.st = s; r.ln = lines; r.img = img;
    // descendants: scrolled content moves by the scroll offset
    let ce = e, cf = f;
    const el = bx.el;
    if (bx.isScroller && el && (el.scrollX_ || el.scrollY_)) { ce = e - a * el.scrollX_ - c * el.scrollY_; cf = f - b * el.scrollX_ - d * el.scrollY_; }
    // a subtree no pass changed since it was last compared, seen through the same transform: nothing in it moved
    const same = !fresh && !changed && this.reuse && r.dg >= bx.chg && !r.dyn && bx.dmgForced !== this.gen &&
      r.a === a && r.b === b && r.c === c && r.d === d && r.e === ce && r.f === cf && r.grow === g;
    r.a = a; r.b = b; r.c = c; r.d = d; r.e = ce; r.f = cf; r.grow = g;
    // (an unchanged subtree's records stand)
    if (same) return true;
    let s0 = x0, s1 = y0, s2 = x1, s3 = y1;
    const ya = d * bx.ay + f, yb = d * (bx.ay + bx.h) + f;
    let p0 = Math.min(y0, ya, yb), p1 = Math.max(y1, ya, yb);
    if (b !== 0 || c !== 0) { p0 = -Infinity; p1 = Infinity; }
    let dyn = pos === 'sticky' || bx.isScroller;
    const had = r.kids, kids: Rec[] = [];
    r.vg = this.gen;
    for (const ch of bx.children) {
      const q = this.visit(ch, a, b, c, d, ce, cf, vp) ? ch.dmg : undefined;
      if (q) kids.push(q);
      if (q && q.dyn) dyn = true;
      if (q && q.vp === vp) { if (q.s0 < s0) s0 = q.s0; if (q.s1 < s1) s1 = q.s1; if (q.s2 > s2) s2 = q.s2; if (q.s3 > s3) s3 = q.s3; if (q.p0 < p0) p0 = q.p0; if (q.p1 > p1) p1 = q.p1; }
    }
    for (const k of had) if (k.gen !== this.gen) this.left.push(k);
    r.kids = kids;
    r.s0 = s0; r.s1 = s1; r.s2 = s2; r.s3 = s3; r.p0 = p0; r.p1 = p1;
    r.dyn = dyn; r.dg = passGen;
    if (old) { this.hit(old[4], old[0], old[1], old[2], old[3]); this.hit(vp, s0, s1, s2, s3); }
    return true;
  }
}
