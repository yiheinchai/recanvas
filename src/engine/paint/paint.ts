// Painting: stacking contexts, clips/scroll chains, backgrounds, borders, shadows, text, controls.

import { checkbox, chevron, progress, radio, slider, type Face } from './controls';
import { isDisabled } from '../forms';
import { usesDark } from '../css/computed';
import { Box, passGen, type Edge, type TextFrag } from '../layout/box';
import { rootEm, type Len, resolveLen, splitComma, splitWS, parseLen, parseAngle } from '../css/values';
import { parseColor, mix, rgbaString, isLegacy, isTransparent, type RGBA } from './color';
import { snap } from '../viewport';
import { fontString, metrics, measure, lineHeightPx, halfLeading } from '../layout/text';
import { clipPathOf, paintSvg } from './svg';
import { dateDisplay } from '../layout/replaced';
import type { CElement } from '../dom';
import { recorded } from '../damage';
import { tiling, offsetIn } from './tiling';
import { shapePath } from './shapes';
import type { ComputedStyle } from '../css/computed';
import { matchState } from '../css/selector';
import { RecPath, newCanvas, isRecCanvas, type RecCtx } from '../raster/record';

export interface PaintEnv {
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  dpr: number;
  scrollX: number; scrollY: number;
  vw: number; vh: number;
  time: number;
  focus: CElement | null;
  caretOn: boolean;
  images: (url: string) => CanvasImageSource | null;
  stickyOffset: (b: Box) => { x: number; y: number };
  extraLayers?: (b: Box, env: PaintEnv) => void;
  /** box whose background was propagated to the canvas */
  skipBg?: Box | null;
  /** Only this viewport region (CSS px) is being repainted. */
  clip?: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Size of the surface being painted (CSS px): the viewport, or a tile of the page. */
  pw: number; ph: number;
  /** Compositor pass: 'scroll' paints what scrolls with the page (viewport-attached contexts are left out), 'fixed'
   * paints only the viewport-attached contexts (fixed to the viewport, or sticky to the page). Unset: everything. */
  pass?: 'scroll' | 'fixed';
  /** Inside a viewport-attached context during the 'fixed' pass. */
  inFixed?: boolean;
  /** Opacity/filter layers open (their canvas is not the surface's). */
  layerDepth?: number;
  /** Where the innermost of them starts on the surface, in device pixels. */
  layerX?: number;
  /** Inside a blurred layer: the clips around it wait until it has been blurred, and what lies this far outside them counts. */
  unclipped?: { ops: Set<Op>; reach: number };
  layerY?: number;
  /** The rows of the page (CSS px) that backdrops were read from. */
  readY0?: number;
  readY1?: number;
  /** A backdrop-filtered context in the 'fixed' pass, at a client rect with radii: the compositor gives it a real backdrop
   * and continues on a fresh surface above it. False: paint the backdrop into the canvas. */
  backdrop?: (r: Box, rect: { x: number; y: number; w: number; h: number }, radii: number[] | null) => boolean;
  /** 'scroll' pass: the document region being painted, and the damage comparison's generation whose subtree rects
   * (document coordinates) are current: subtrees entirely outside the region are not visited at all. */
  cull?: { x0: number; y0: number; x1: number; y1: number; gen: number; stamp: number } | null;
  /** Inside an animated box: its subtree is not culled (cullOff), or its recorded extents are shifted by how far it
   * moved since (cullDx/cullDy). */
  cullOff?: number; cullDx?: number; cullDy?: number;
  /** 'fixed' pass: device rects (viewport) each viewport-attached context can paint, collected for the compositor. */
  inkOut?: number[][];
  /** Painting one element into its own layer, which the compositor moves and fades: it is painted without its own
   * opacity and transform. */
  layerRoot?: Box | null;
  /** Client position of that layer's canvas, for content fixed to the viewport. */
  fixX?: number; fixY?: number;
}

/** Is the subtree of `b` known (from the last damage comparison) to lie outside the region being painted? */
/** Looking for what is at a point (collectAt): boxes count where they are, drawn or not. */
let forPoint = false;
function culled(b: Box): boolean {
  const c = env.cull, r = b.dmg;
  if (!c || !r || !c.gen || !recorded(b) || r.vp || env.cullOff || b.noCull === c.stamp) return false;
  if (forPoint) return c.y0 < r.p0 || c.y0 >= r.p1;
  const dx = env.cullDx ?? 0, dy = env.cullDy ?? 0;
  const m = env.unclipped?.reach ?? 0;
  return r.s1 + dy - m >= c.y1 || r.s3 + dy + m <= c.y0 || r.s0 + dx - m >= c.x1 || r.s2 + dx + m <= c.x0;
}

export type Op = { k: 'clip'; x: number; y: number; w: number; h: number; r: number[] | null } | { k: 'tr'; x: number; y: number } | { k: 'mat'; m: DOMMatrix };

const chainCache = new Map<Box, Op[]>();
let env: PaintEnv;
export function paintEnv() { return env; }
export function beginFrame(e: PaintEnv) { env = e; chainCache.clear(); visCache.clear(); inkCache.clear(); scInkCache.clear(); }

// ---------------- geometry helpers ----------------

export function computeAbsolute(b: Box, ox: number, oy: number) {
  const ax = ox + b.x, ay = oy + b.y;
  // a subtree unchanged by this pass, in the same place: every position in it is the same
  if (ax === b.ax && ay === b.ay && b.chg < passGen) return;
  b.ax = ax; b.ay = ay; b.chg = passGen;
  for (const c of b.children) computeAbsolute(c, b.ax, b.ay);
  if (b.marker) { const an = (b.marker as Box & { anchor?: Box | null }).anchor; computeAbsolute(b.marker, an ? an.ax : b.ax, an ? an.ay : b.ay); }
}

export function establishesSC(b: Box): boolean {
  const s = b.style;
  if (!b.parent || !b.parent.parent) return true; // root
  if ((s.position === 'absolute' || s.position === 'relative') && s.zIndex !== 'auto') return true;
  if (s.position === 'fixed' || s.position === 'sticky') return true;
  if (s.opacity < 1) return true;
  if (s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none') return true;
  if (s.filter !== 'none' || s.backdropFilter !== 'none' || s.isolation === 'isolate' || s.mixBlendMode !== 'normal' || s.clipPath !== 'none' || s.maskImage !== 'none') return true;
  if (s.contain !== 'none' && /\b(paint|strict|content|layout)\b/.test(s.contain)) return true;
  if (s.willChange !== 'auto' && /\b(transform|opacity|filter)\b/.test(s.willChange)) return true;
  const p = b.parent;
  if (p && (p.inner === 'flex' || p.inner === 'grid') && s.zIndex !== 'auto') return true;
  return false;
}

function clipsContent(b: Box) {
  const s = b.style;
  return s.overflowX !== 'visible' || s.overflowY !== 'visible' || /\b(paint|strict|content)\b/.test(s.contain);
}

export function radii(b: Box, w = b.w, h = b.h): number[] | null {
  const s = b.style;
  // calc(infinity * 1px) etc. clamp like Chrome (to ~2^25 px)
  const cl = (v: number) => (Number.isFinite(v) ? v : v > 0 ? 33554428 : 0);
  const one = (l: Len, basis: number) => {
    const o = l as unknown as { px?: number | null };
    if (o && typeof o === 'object' && o.px != null && !Number.isFinite(o.px)) return o.px > 0 ? 33554428 : 0;
    return cl(resolveLen(l, basis));
  };
  const r = (v: [Len, Len]) => [one(v[0], w), one(v[1], h)];
  const tl = r(s.rTL), tr = r(s.rTR), br = r(s.rBR), bl = r(s.rBL);
  if (!tl[0] && !tr[0] && !br[0] && !bl[0] && !tl[1] && !tr[1] && !br[1] && !bl[1]) return null;
  // scale down overlapping radii
  let f = 1;
  const chk = (sum: number, len: number) => { if (sum > len && sum > 0) f = Math.min(f, len / sum); };
  chk(tl[0] + tr[0], w); chk(bl[0] + br[0], w); chk(tl[1] + bl[1], h); chk(tr[1] + br[1], h);
  return [tl[0] * f, tl[1] * f, tr[0] * f, tr[1] * f, br[0] * f, br[1] * f, bl[0] * f, bl[1] * f];
}
function insetRadii(r: number[] | null, t: number, rt: number, bt: number, l: number): number[] | null {
  if (!r) return null;
  return [Math.max(0, r[0] - l), Math.max(0, r[1] - t), Math.max(0, r[2] - rt), Math.max(0, r[3] - t), Math.max(0, r[4] - rt), Math.max(0, r[5] - bt), Math.max(0, r[6] - l), Math.max(0, r[7] - bt)];
}
function outsetRadii(r: number[] | null, d: number): number[] | null {
  if (!r) return null;
  return r.map(v => (v > 0 ? Math.max(0, v + d) : 0));
}
export function roundRectPath(p: Path2D | CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number[] | null) {
  if (!r || r.every(v => v <= 0)) { p.rect(x, y, w, h); return; }
  const [tlx, tly, trx, try_, brx, bry, blx, bly] = r.map(v => Math.max(0, v));
  // native rrect: the same SkRRect geometry (conic arcs) Chrome uses for CSS border-radius
  if (w < 0 || h < 0) return;
  p.roundRect(x, y, w, h, [{ x: tlx, y: tly }, { x: trx, y: try_ }, { x: brx, y: bry }, { x: blx, y: bly }]);
}

/** The last matrix computed for a box and what it was computed from (it is asked for many times a frame). */
const tmCache = new WeakMap<Box, { t: string; tr: string; sc: string; ro: string; o: string; fs: number; ax: number; ay: number; w: number; h: number; vw: number; vh: number; m: DOMMatrix }>();
export function transformMatrix(b: Box): DOMMatrix | null {
  const s = b.style;
  if (s.transform === 'none' && s.translate === 'none' && s.scale === 'none' && s.rotate === 'none') return null;
  if (env?.layerRoot && (b === env.layerRoot || b.el?._layer)) return null;
  const vw = env?.vw ?? innerWidth, vh = env?.vh ?? innerHeight;
  const c = tmCache.get(b);
  if (c && c.t === s.transform && c.tr === s.translate && c.sc === s.scale && c.ro === s.rotate && c.o === s.transformOrigin && c.fs === s.fontSize &&
    c.ax === b.ax && c.ay === b.ay && c.w === b.w && c.h === b.h && c.vw === vw && c.vh === vh) return c.m;
  const m = computeMatrix(b);
  tmCache.set(b, { t: s.transform, tr: s.translate, sc: s.scale, ro: s.rotate, o: s.transformOrigin, fs: s.fontSize, ax: b.ax, ay: b.ay, w: b.w, h: b.h, vw, vh, m });
  return m;
}
function computeMatrix(b: Box): DOMMatrix {
  const s = b.style;
  const ctxL = { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: env?.vw ?? innerWidth, vh: env?.vh ?? innerHeight };
  const len = (t: string, basis: number) => { const l = parseLen(t, ctxL); return l == null ? 0 : resolveLen(l, basis); };
  const [ox, oy] = (() => {
    const p = splitWS(s.transformOrigin);
    const kw = (t: string, basis: number, axis: 'x' | 'y') => {
      if (t === 'left' || t === 'top') return 0; if (t === 'right' || t === 'bottom') return basis; if (t === 'center') return basis / 2;
      void axis; return len(t, basis);
    };
    let x = p[0] ?? '50%', y = p[1] ?? '50%';
    if (x === 'top' || x === 'bottom') [x, y] = [y ?? 'center', x];
    return [kw(x, b.w, 'x'), kw(y, b.h, 'y')];
  })();
  let m = new DOMMatrix();
  m = m.translate(b.ax + ox, b.ay + oy);
  if (s.translate !== 'none') { const p = splitWS(s.translate); m = m.translate(len(p[0], b.w), len(p[1] ?? '0', b.h)); }
  if (s.rotate !== 'none') { const a = parseAngle(s.rotate.split(/\s+/).pop()!) ?? 0; m = m.rotate(a); }
  if (s.scale !== 'none') { const p = splitWS(s.scale).map(v => v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v)); m = m.scale(p[0], p[1] ?? p[0]); }
  if (s.transform !== 'none') m = m.multiply(parseTransform(s.transform, b.w, b.h, len));
  m = m.translate(-(b.ax + ox), -(b.ay + oy));
  return m;
}

/** The computed `transform` value as getComputedStyle reports it: a matrix() with lengths resolved, or none. */
export function transformValue(s: ComputedStyle, w: number, h: number): string {
  if (s.transform === 'none') return 'none';
  const ctxL = { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: innerWidth, vh: innerHeight };
  const len = (t: string, basis: number) => { const l = parseLen(t, ctxL); return l == null ? 0 : resolveLen(l, basis); };
  const m = parseTransform(s.transform, w, h, len);
  const n = (v: number) => String(Math.round(v * 1e6) / 1e6);
  if (m.is2D) return `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(n).join(', ')})`;
  return `matrix3d(${[m.m11, m.m12, m.m13, m.m14, m.m21, m.m22, m.m23, m.m24, m.m31, m.m32, m.m33, m.m34, m.m41, m.m42, m.m43, m.m44].map(n).join(', ')})`;
}

function parseTransform(t: string, w: number, h: number, len: (t: string, b: number) => number): DOMMatrix {
  if (t.startsWith('-cv-mix ')) {
    // a transition between transform lists of different shapes (see MIX in anim.ts)
    const m0 = /^-cv-mix (\S+) (\d+)\|/.exec(t);
    if (!m0) return new DOMMatrix();
    const rest = t.slice(m0[0].length), n = Number(m0[2]);
    return mixMatrices(parseTransform(rest.slice(0, n), w, h, len), parseTransform(rest.slice(n), w, h, len), Number(m0[1]));
  }
  let m = new DOMMatrix();
  const re = /([a-zA-Z0-9]+)\(([^)]*)\)/g;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(t))) {
    const fn = mm[1].toLowerCase();
    const args = mm[2].split(/\s*,\s*|\s+/).filter(Boolean);
    switch (fn) {
      case 'translate': m = m.translate(len(args[0], w), len(args[1] ?? '0', h)); break;
      case 'translatex': m = m.translate(len(args[0], w), 0); break;
      case 'translatey': m = m.translate(0, len(args[0], h)); break;
      case 'translate3d': m = m.translate(len(args[0], w), len(args[1], h)); break;
      case 'scale': m = m.scale(parseFloat(args[0]), parseFloat(args[1] ?? args[0])); break;
      case 'scalex': m = m.scale(parseFloat(args[0]), 1); break;
      case 'scaley': m = m.scale(1, parseFloat(args[0])); break;
      case 'scale3d': m = m.scale(parseFloat(args[0]), parseFloat(args[1])); break;
      case 'rotate': case 'rotatez': m = m.rotate(parseAngle(args[0]) ?? 0); break;
      case 'skew': m = m.skewX(parseAngle(args[0]) ?? 0); if (args[1]) m = m.skewY(parseAngle(args[1]) ?? 0); break;
      case 'skewx': m = m.skewX(parseAngle(args[0]) ?? 0); break;
      case 'skewy': m = m.skewY(parseAngle(args[0]) ?? 0); break;
      case 'matrix': { const a = args.map(Number); m = m.multiply(new DOMMatrix([a[0], a[1], a[2], a[3], a[4], a[5]])); break; }
      case 'perspective': case 'rotatex': case 'rotatey': break;
    }
  }
  return m;
}

type Decomposed = { tx: number; ty: number; sx: number; sy: number; angle: number; m: [number, number, number, number] };
/** 2D matrix decomposition, as CSS Transforms 1 specifies for interpolation. */
function decompose2d(mx: DOMMatrix): Decomposed {
  let r0x = mx.a, r0y = mx.b, r1x = mx.c, r1y = mx.d;
  let sx = Math.hypot(r0x, r0y), sy = Math.hypot(r1x, r1y);
  if (r0x * r1y - r0y * r1x < 0) { if (r0x < r1y) sx = -sx; else sy = -sy; }
  if (sx) { r0x /= sx; r0y /= sx; }
  if (sy) { r1x /= sy; r1y /= sy; }
  const angle = Math.atan2(r0y, r0x);
  if (angle) {
    const sn = -r0y, cs = r0x, a = r0x, b = r0y, c = r1x, d = r1y;
    r0x = cs * a + sn * c; r0y = cs * b + sn * d;
    r1x = -sn * a + cs * c; r1y = -sn * b + cs * d;
  }
  return { tx: mx.e, ty: mx.f, sx, sy, angle: angle * 180 / Math.PI, m: [r0x, r0y, r1x, r1y] };
}
function mixMatrices(ma: DOMMatrix, mb: DOMMatrix, p: number): DOMMatrix {
  const A = decompose2d(ma), B = decompose2d(mb);
  if ((A.sx < 0 && B.sy < 0) || (A.sy < 0 && B.sx < 0)) { A.sx = -A.sx; A.sy = -A.sy; A.angle += A.angle < 0 ? 180 : -180; }
  if (!A.angle) A.angle = 360;
  if (!B.angle) B.angle = 360;
  if (Math.abs(A.angle - B.angle) > 180) { if (A.angle > B.angle) A.angle -= 360; else B.angle -= 360; }
  const l = (x: number, y: number) => x + (y - x) * p;
  const m = [0, 1, 2, 3].map(i => l(A.m[i], B.m[i]));
  return new DOMMatrix().translate(l(A.tx, B.tx), l(A.ty, B.ty)).rotate(l(A.angle, B.angle))
    .multiply(new DOMMatrix([m[0], m[1], m[2], m[3], 0, 0])).scale(l(A.sx, B.sx), l(A.sy, B.sy));
}

/** Ops that `anc` applies to its descendants' content. */
export function contentOps(anc: Box): Op[] {
  const ops: Op[] = [];
  const tm = transformMatrix(anc);
  if (tm) ops.push({ k: 'mat', m: tm });
  const st = anc.style.position === 'sticky' ? env.stickyOffset(anc) : null;
  if (st && (st.x || st.y)) ops.push({ k: 'tr', x: st.x, y: st.y });
  if (clipsContent(anc) && anc.parent) {
    const r = radii(anc);
    const s = anc.style;
    const clipX = s.overflowX !== 'visible', clipY = s.overflowY !== 'visible' || /\b(paint|strict|content)\b/.test(s.contain);
    const contain = /\b(paint|strict|content)\b/.test(s.contain);
    // the clip is the pixel-snapped border box inset by the borders
    const [sx, sy, sw, sh] = snapRect(anc.ax, anc.ay, anc.w, anc.h);
    const x = clipX || contain ? sx + anc.bl : -1e7, y = clipY || contain ? sy + anc.bt : -1e7;
    const w = clipX || contain ? sw - anc.bl - anc.br : 2e7, h = clipY || contain ? sh - anc.bt - anc.bb : 2e7;
    ops.push({ k: 'clip', x, y, w, h, r: clipX && clipY ? insetRadii(r, anc.bt, anc.br, anc.bb, anc.bl) : null });
    const el = anc.el;
    if (el && (el.scrollX_ || el.scrollY_)) ops.push({ k: 'tr', x: -el.scrollX_, y: -el.scrollY_ });
  }
  return ops;
}

const fixedOps = (): Op[] => (env.fixX || env.fixY ? [{ k: 'tr', x: -env.fixX!, y: -env.fixY! }] : []);
/** Ops from the document root down to (but excluding) `b`'s own effects. */
export function chainOf(b: Box): Op[] {
  const c = chainCache.get(b);
  if (c) return c;
  let ops: Op[];
  const pos = b.style.position;
  if (!b.parent) ops = [];
  else if (!b.parent.parent) ops = [{ k: 'tr', x: -env.scrollX, y: -env.scrollY }]; // html box under viewport
  else if (pos === 'fixed' && b.fixedRoot) ops = fixedOps();
  else {
    const via = (pos === 'absolute' || pos === 'fixed') && b.cb ? b.cb : b.parent;
    if (!via.parent) ops = pos === 'fixed' ? fixedOps() : [{ k: 'tr', x: -env.scrollX, y: -env.scrollY }];
    else ops = [...chainOf(via), ...contentOps(via)];
    // ancestors between parent and cb that are transformed still apply (they are CBs themselves)
  }
  chainCache.set(b, ops);
  return ops;
}

export function applyOps(ctx: PaintEnv['ctx'], ops: Op[]) {
  for (const o of ops) {
    if (o.k === 'tr') ctx.translate(o.x, o.y);
    else if (o.k === 'mat') ctx.transform(o.m.a, o.m.b, o.m.c, o.m.d, o.m.e, o.m.f);
    else if (!env.unclipped?.ops.has(o)) { ctx.beginPath(); roundRectPath(ctx, o.x, o.y, o.w, o.h, o.r); ctx.clip(); }
  }
}


// ---------------- culling ----------------
// Painting skips what cannot reach the viewport: a box's ink (border box plus shadows and outline) is
// compared with the part of the viewport visible through its chain of scroll offsets and clips. Opacity
// and filter layers are composited only over their subtree's ink. Anything under a 2D/3D transform or
// otherwise hard to bound is never culled.

type R = { x0: number; y0: number; x1: number; y1: number };
const INF: R = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };
let visCache = new Map<Box, R | null>();
const inkCache = new Map<Box, R>();

/** The viewport region visible in the coordinates reached after `ops` (null when a transform makes it unknown). */
function visibleThrough(ops: Op[]): R | null {
  let x0 = 0, y0 = 0, x1 = env.pw, y1 = env.ph;
  if (env.clip) { x0 = Math.max(x0, env.clip.x0); y0 = Math.max(y0, env.clip.y0); x1 = Math.min(x1, env.clip.x1); y1 = Math.min(y1, env.clip.y1); }
  const u = env.unclipped, m = u?.reach ?? 0;
  x0 -= m; y0 -= m; x1 += m; y1 += m;
  for (const o of ops) {
    if (o.k === 'tr') { x0 -= o.x; x1 -= o.x; y0 -= o.y; y1 -= o.y; }
    else if (o.k === 'clip') { const e = u?.ops.has(o) ? m : 0; x0 = Math.max(x0, o.x - e); y0 = Math.max(y0, o.y - e); x1 = Math.min(x1, o.x + o.w + e); y1 = Math.min(y1, o.y + o.h + e); }
    else return null;
  }
  return { x0, y0, x1, y1 };
}
function visibleFor(b: Box): R | null {
  if (visCache.has(b)) return visCache.get(b)!;
  const v = visibleThrough(chainOf(b));
  visCache.set(b, v);
  return v;
}
/** How far a box's own painting can reach outside its border box. */
export function inkMargin(s: Box['style']): number {
  let m = 2;
  if (s.boxShadow !== 'none') { let sum = 0; for (const n of s.boxShadow.match(/-?\d*\.?\d+(?=px)/g) ?? []) sum += Math.abs(parseFloat(n)); m += sum * 2; }
  if (s.outlineStyle !== 'none') m += s.outlineWidth + Math.abs(s.outlineOffset) + 2;
  if (s.textShadow !== 'none') { let sum = 0; for (const n of s.textShadow.match(/-?\d*\.?\d+(?=px)/g) ?? []) sum += Math.abs(parseFloat(n)); m += sum * 2; }
  return m;
}
const intersects = (a: R, v: R) => a.x0 < v.x1 && a.x1 > v.x0 && a.y0 < v.y1 && a.y1 > v.y0;

/** True when nothing `b` paints itself (decorations, replaced content) can reach the viewport. */
function boxOffscreen(b: Box): boolean {
  if (b.style.position === 'sticky' || b.style.position === 'fixed' || env.extraLayers) return false;
  const v = visibleFor(b);
  if (!v) return false;
  const m = inkMargin(b.style);
  return !intersects({ x0: b.ax - m, y0: b.ay - m, x1: b.ax + b.w + m, y1: b.ay + b.h + m }, v);
}

/** Ink bounds of a subtree in its chain's coordinates (INF when it cannot be bounded cheaply). */
function subtreeInk(b: Box): R {
  const c = inkCache.get(b);
  if (c) return c;
  const s = b.style;
  let r: R;
  // a fixed or sticky descendant is placed through another chain; the box measured, fixed to the viewport, is not
  // (a backdrop filter draws within the border box)
  if ((s.position === 'fixed' && !(b === cur && b.fixedRoot)) || (s.position === 'sticky' && b !== cur)) r = INF;
  else {
    const m = inkMargin(s);
    r = { x0: b.ax - m, y0: b.ay - m, x1: b.ax + b.w + m, y1: b.ay + b.h + m };
    const add = (q: R) => { r.x0 = Math.min(r.x0, q.x0); r.y0 = Math.min(r.y0, q.y0); r.x1 = Math.max(r.x1, q.x1); r.y1 = Math.max(r.y1, q.y1); };
    if (b.lines) for (const l of b.lines) for (const f of l.frags) add({ x0: b.ax + f.x - 50, y0: b.ay + l.top - 50, x1: b.ax + f.x + f.w + 50, y1: b.ay + l.top + l.height + 50 });
    if (b.marker) add({ x0: b.marker.ax - 50, y0: b.marker.ay - 50, x1: b.marker.ax + b.marker.w + 50, y1: b.marker.ay + b.marker.h + 50 });
    if (b.isScroller && b.inner !== 'replaced') {
      // a scroll container clips its content; only positioned boxes that escape its clip would reach further
      if (escapes(b, b)) r = INF;
    } else if (b.inner === 'replaced') {
      if (b.el?.localName === 'svg' && s.overflowX === 'visible') r = INF;
    } else {
      for (const ch of b.children) {
        if (ch.inner === 'text' || ch.style.display === 'none') continue;
        // positioned through a containing block outside the layer: its chain differs from the layer's
        if (ch.style.position === 'absolute' && ch.cb && cur) { let inside = false; for (let a: Box | null = ch.cb; a; a = a.parent) if (a === cur) { inside = true; break; } if (!inside && !samePlace(ch)) { r = INF; break; } }
        add(subtreeInk(ch));
        if (r === INF || r.x0 === -Infinity) { r = INF; break; }
      }
    }
  }
  if (b !== cur && s.filter !== 'none' && r !== INF && r.x0 !== -Infinity) { const m = filterReach(s.filter); r = { x0: r.x0 - m, y0: r.y0 - m, x1: r.x1 + m, y1: r.y1 + m }; }
  // (a transform inside the subtree moves what it holds)
  const tm = b !== cur && r !== INF && r.x0 !== -Infinity ? transformMatrix(b) : null;
  if (tm) {
    const c = [[r.x0, r.y0], [r.x1, r.y0], [r.x0, r.y1], [r.x1, r.y1]].map(([x, y]) => tm.transformPoint(new DOMPoint(x, y)));
    r = tm.is2D ? { x0: Math.min(...c.map(p => p.x)), y0: Math.min(...c.map(p => p.y)), x1: Math.max(...c.map(p => p.x)), y1: Math.max(...c.map(p => p.y)) } : INF;
  }
  inkCache.set(b, r);
  return r;
}
let cur: Box | null = null;
/** Is a positioned box shown where its layout coordinates say, though its containing block is outside the layer: nothing
 * between them scrolls, sticks or transforms what it holds? */
function samePlace(b: Box): boolean {
  for (let p = b.parent; p && p !== b.cb; p = p.parent) if (p.el && (p.el.scrollX_ || p.el.scrollY_) || p.style.position === 'sticky' || p.style.position === 'fixed' || transformMatrix(p)) return false;
  return true;
}
/** Does a positioned descendant of `b` have a containing block outside the scroller `sc`? */
function escapes(b: Box, sc: Box): boolean {
  for (const c of b.children) {
    if (c.inner === 'text') continue;
    const p = c.style.position;
    if (p === 'fixed') return true;
    if (p === 'absolute' && c.cb) { let inside = false; for (let a: Box | null = c.cb; a; a = a.parent) if (a === sc) { inside = true; break; } if (!inside) return true; }
    if (escapes(c, sc)) return true;
  }
  return false;
}
/** Device-pixel rectangle [x, y, w, h] a box's subtree can paint into, or null when it cannot be bounded. */
export function deviceInk(b: Box) { return layerRect(b, false); }
/** Client-space device-pixel rect a stacking context's layer can cover (null: the whole viewport), with what lies up to
 * `out` px off the screen. */
function layerRect(r: Box, clamp = true, out = 0): [number, number, number, number] | null {
  cur = r;
  inkCache.clear();
  const q = subtreeInk(r);
  cur = null;
  inkCache.clear();
  if (q.x0 === -Infinity) return null;
  // (what the element itself paints: unless the layer is what is asked for, with its own filter)
  if (!clamp && r.style.filter !== 'none') { const m = filterReach(r.style.filter); q.x0 -= m; q.y0 -= m; q.x1 += m; q.y1 += m; }
  const so = r.style.position === 'sticky' ? env.stickyOffset(r) : { x: 0, y: 0 };
  const pts: [number, number][] = [[q.x0 + so.x, q.y0 + so.y], [q.x1 + so.x, q.y0 + so.y], [q.x0 + so.x, q.y1 + so.y], [q.x1 + so.x, q.y1 + so.y]];
  const tm = transformMatrix(r);
  const map = (m: DOMMatrix) => { for (const p of pts) { const o = m.transformPoint(new DOMPoint(p[0], p[1])); p[0] = o.x; p[1] = o.y; } };
  if (tm) map(tm);
  const ops = chainOf(r);
  // walk the chain from the inside out: transforms and translations map points, clips bound them
  let clip: R = INF;
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i];
    if (o.k === 'tr') { for (const p of pts) { p[0] += o.x; p[1] += o.y; } clip = { x0: clip.x0 + o.x, y0: clip.y0 + o.y, x1: clip.x1 + o.x, y1: clip.y1 + o.y }; }
    else if (o.k === 'mat') { map(o.m); clip = INF; }
    else { const e = env.unclipped?.ops.has(o) ? env.unclipped.reach : 0, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); const b0 = { x0: Math.max(Math.min(...xs), o.x - e), y0: Math.max(Math.min(...ys), o.y - e), x1: Math.min(Math.max(...xs), o.x + o.w + e), y1: Math.min(Math.max(...ys), o.y + o.h + e) }; pts.splice(0, 4, [b0.x0, b0.y0], [b0.x1, b0.y0], [b0.x0, b0.y1], [b0.x1, b0.y1]); }
  }
  void clip;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = env.dpr;
  let x0 = Math.floor(Math.min(...xs) * d) - 2, y0 = Math.floor(Math.min(...ys) * d) - 2;
  let x1 = Math.ceil(Math.max(...xs) * d) + 2, y1 = Math.ceil(Math.max(...ys) * d) + 2;
  if (clamp) { const o = Math.ceil(out * d); x0 = Math.max(-o, x0); y0 = Math.max(-o, y0); x1 = Math.min(Math.ceil(env.pw * d) + o, x1); y1 = Math.min(Math.ceil(env.ph * d) + o, y1); }
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
}

// ---------------- stacking contexts ----------------

export interface Layers { neg: Box[]; blocks: Box[]; inlines: (Box | { atomic: Box })[]; zero: Box[]; pos: Box[]; floats: Box[] }

/**
 * Sort r's descendants into the paint layers of the stacking context being painted.
 * A box painted "as if" it were a stacking context (z-index:auto positioned boxes, floats, inline-blocks)
 * is atomic for its normal-flow content only: its positioned descendants and descendant stacking contexts
 * belong to the enclosing real stacking context (CSS 2.1 appendix E). So when `r` is such a pseudo context
 * (`pseudo`), those are skipped here, and the real context hoists them into its own lists instead.
 */
export function collect(r: Box, out: Layers, root: Box, pseudo = false) {
  for (const c of r.children) collectBox(c, out, root, pseudo);
  if (r.marker) out.inlines.push({ atomic: r.marker });
}
/** As collect, for what may be at one point of the page: subtrees that were nowhere near it in the last frame are left out. */
export function collectAt(r: Box, out: Layers, x: number, y: number, gen: number, stamp: number) {
  const was = env.cull;
  env.cull = { x0: x, y0: y, x1: x + 0.01, y1: y + 0.01, gen, stamp };
  forPoint = true;
  try { collect(r, out, r); } finally { env.cull = was; forPoint = false; }
}
function layerOf(c: Box, out: Layers) {
  const s = c.style;
  const z = s.zIndex === 'auto' || !c.sc ? 0 : s.zIndex;
  if (z < 0) out.neg.push(c); else if (z > 0) out.pos.push(c); else out.zero.push(c);
}
/** Positioned descendants and stacking contexts inside a pseudo stacking context, for the enclosing real one. */
let zOnly = false;
/** Only the positioned boxes and stacking contexts of `r` (its blocks and inlines are not all collected). */
export function collectZ(r: Box, out: Layers, pseudo: boolean) { zOnly = true; try { collect(r, out, r, pseudo); } finally { zOnly = false; } }
function hoist(b: Box, out: Layers) {
  if (b.inner === 'replaced') return;
  for (const c of b.children) {
    if (c.inner === 'text' || c.style.display === 'none' || !c.hasZ) continue;
    if (c.style.position !== 'static' || c.sc) { layerOf(c, out); if (!c.sc) hoist(c, out); }
    else hoist(c, out);
  }
}
function collectBox(c: Box, out: Layers, root: Box, pseudo: boolean) {
  const s = c.style;
  if (c.inner === 'text') return; // text boxes share their parent's style object; they are painted via line fragments
  if (s.display === 'none') return;
  // looking for the viewport-attached boxes (the fixed pass, outside them): a subtree without one has nothing
  if (vpOnly && !c.hasVp) return;
  if (zOnly && !c.hasZ) return;
  const positioned = s.position !== 'static';
  const sc = c.sc;
  if (positioned || sc) {
    if (pseudo) return;
    layerOf(c, out);
    if (!sc) hoist(c, out);
    return;
  }
  if (c.outer === 'inline' && c.inner === 'inline') { collect(c, out, root, pseudo); return; }
  if (c.outer === 'inline' || s.float !== 'none') { out.inlines.push({ atomic: c }); if (!pseudo) hoist(c, out); return; }
  if (culled(c) && !(forPoint && c.hasVp)) return;
  out.blocks.push(c);
  if (c.lines) out.inlines.push(c);
  collect(c, out, root, pseudo);
}

export function paintTree(htmlBox: Box) {
  paintSC(htmlBox);
}

export const stable = (list: Box[]) => list.map((b, i) => ({ b, i })).sort((a, b) => ((a.b.style.zIndex as number) || 0) - ((b.b.style.zIndex as number) || 0) || a.i - b.i).map(x => x.b);

/** True when the subtree paints at most one plain shape (Chrome folds the effect's alpha into that single draw). */
function singleDraw(r: Box): boolean {
  let n = 0;
  const walk = (b: Box): boolean => {
    if (b.inner === 'text') return !b.text?.trim();
    // an icon of one line or shape is one draw too
    if (b.inner === 'replaced' && b.el?.localName === 'svg' && !b.bt && !b.bl && b.style.boxShadow === 'none' && isTransparent(b.style.backgroundColor) && b.style.backgroundImage === 'none') {
      const k = b.el.childNodes.filter(c => c.nodeType === 1) as CElement[], cs = k[0]?.computed;
      return k.length === 1 && !!cs && !k[0].childNodes.length && ++n === 1 && /^(path|polyline|polygon|line|circle|ellipse|rect)$/.test(k[0].localName) && cs.opacity === 1 && (cs.fill === 'none' || cs.stroke === 'none');
    }
    if (b.inner === 'replaced' || b.marker || b.lines?.some(l => l.frags.length)) return false;
    const st = b.style;
    if (st.visibility !== 'hidden') {
      if (st.boxShadow !== 'none' || st.backgroundImage !== 'none' || (st.outlineStyle !== 'none' && st.outlineWidth > 0)) return false;
      const bg = !isTransparent(st.backgroundColor), bd = b.bt || b.br || b.bb || b.bl;
      if (bg && bd) return false;
      if (bg || bd) n++;
      if (n > 1) return false;
    }
    if (b !== r && (st.opacity < 1 || st.filter !== 'none' || st.transform !== 'none')) return false;
    return b.children.every(walk);
  };
  return walk(r);
}

/** True when nothing in the stacking context `r` (painted in its parent's layer) can reach the region being painted. */
function scOffscreen(r: Box): boolean {
  const s = r.style;
  if (s.position === 'sticky' || s.position === 'fixed' || env.extraLayers || s.backdropFilter !== 'none' || s.filter !== 'none') return false;
  const v = visibleFor(r);
  if (!v) return false;
  const q = scInk(r);
  return q.x0 !== -Infinity && !intersects(q, v);
}
/** Subtree ink of a stacking context in its own chain's coordinates (cached for the frame). */
const scInkCache = new Map<Box, R>();
function scInk(r: Box): R {
  let q = scInkCache.get(r);
  if (q) return q;
  if (transformMatrix(r)) q = INF;
  else {
    const prevCur = cur, saved = new Map(inkCache);
    cur = r; inkCache.clear();
    q = subtreeInk(r);
    cur = prevCur; inkCache.clear(); for (const [k, v] of saved) inkCache.set(k, v);
  }
  scInkCache.set(r, q);
  return q;
}

/** collect() is gathering for visitFixed: only subtrees holding viewport-attached boxes matter. */
let vpOnly = false;
/** In the 'fixed' pass, outside viewport-attached contexts: visit only the contexts that lead to one. */
function visitFixed(r: Box, isRoot: boolean) {
  const L: Layers = { neg: [], blocks: [], inlines: [], zero: [], pos: [], floats: [] };
  if (r.inner !== 'replaced') { vpOnly = true; try { collect(r, L, r, !isRoot && !r.sc); } finally { vpOnly = false; } }
  for (const b of stable(L.neg)) if (b.hasVp) paintSC(b);
  for (const it of L.inlines) if ('atomic' in it && it.atomic.pseudo !== 'marker' && it.atomic.hasVp) paintSC(it.atomic);
  for (const b of L.zero) if (b.hasVp) paintSC(b);
  for (const b of stable(L.pos)) if (b.hasVp) paintSC(b);
}

/** Give a backdrop-filtered context in the 'fixed' pass a real backdrop (see PaintEnv.backdrop). */
function splitBackdrop(r: Box): boolean {
  if (!env.backdrop || (env.pass && !env.inFixed) || env.layerDepth) return false;
  const ctx = env.ctx;
  ctx.save();
  applyOps(ctx, chainOf(r));
  const tm = transformMatrix(r); if (tm) ctx.transform(tm.a, tm.b, tm.c, tm.d, tm.e, tm.f);
  const st = r.style.position === 'sticky' ? env.stickyOffset(r) : null;
  if (st) ctx.translate(st.x, st.y);
  const t = ctx.getTransform();
  ctx.restore();
  if (Math.abs(t.b) > 1e-9 || Math.abs(t.c) > 1e-9 || t.a <= 0 || t.d <= 0) return false;
  const [x, y, w, h] = snapRect(r.ax, r.ay, r.w, r.h);
  const d = env.dpr, rad = radii(r, w, h);
  return env.backdrop(r, { x: (t.a * x + t.e) / d, y: (t.d * y + t.f) / d, w: t.a * w / d, h: t.d * h / d }, rad ? rad.map(v => v * t.a / d) : null);
}

/** Client rectangle (CSS px) of what an element paints without its own transform, and how far its layout coordinates
 * are shifted there; null when it cannot be bounded or is itself under a transform. */
export function layerInk(b: Box): { x0: number; y0: number; x1: number; y1: number; dx: number; dy: number } | null {
  const was = env.layerRoot;
  env.layerRoot = b; chainCache.clear();
  try {
    let dx = 0, dy = 0, clip: R = INF;
    for (const o of chainOf(b)) {
      if (o.k === 'tr') { dx += o.x; dy += o.y; }
      else if (o.k === 'mat') return null;
      else clip = { x0: Math.max(clip.x0, o.x + dx), y0: Math.max(clip.y0, o.y + dy), x1: Math.min(clip.x1, o.x + o.w + dx), y1: Math.min(clip.y1, o.y + o.h + dy) };
    }
    cur = b; inkCache.clear();
    const q = subtreeInk(b);
    cur = null; inkCache.clear();
    if (q.x0 === -Infinity) return null;
    return { x0: Math.max(q.x0 + dx, clip.x0), y0: Math.max(q.y0 + dy, clip.y0), x1: Math.min(q.x1 + dx, clip.x1), y1: Math.min(q.y1 + dy, clip.y1), dx, dy };
  } finally { env.layerRoot = was; chainCache.clear(); }
}

/** With a recording: tell it which rows of the surface what `b` paints next can reach (layout coordinates `y0` to `y1`),
 * so that tiles it is not on skip it. Returns -1 when that is not known. */
function openRows(b: Box, y0: number, y1: number): number {
  const cx = env.ctx as unknown as RecCtx;
  if (!isRecCanvas((env.ctx as { canvas: unknown }).canvas) || !cx.rows) return -1;
  // (the context is in the surface's own coordinates here)
  let dy = 0;
  for (const o of chainOf(b)) { if (o.k === 'mat') return -1; if (o.k === 'tr') dy += o.y; }
  if (transformMatrix(b) || b.style.position === 'sticky') return -1;
  const t = cx.offset();
  if (!t) return -1;
  return cx.rows((y0 + dy) * t[0] + t[1], (y1 + dy) * t[0] + t[1]);
}
function closeRows(cx: PaintEnv['ctx'], g: number) { if (g >= 0) (cx as unknown as RecCtx).endRows(g); }

export function paintSC(r: Box) {
  let s = r.style;
  if (s.visibility === 'collapse') return;
  // painted in a layer of its own (see Compositor)
  if (r.el?._layer && r.el._layer !== 'page') {
    if (env.layerRoot !== r) return;
    if (s.opacity !== 1) { s = Object.create(s) as typeof s; s.opacity = 1; }
  }
  const isRoot = !r.parent?.parent;
  if (env.pass === 'scroll') { if (!isRoot && (r.vpAttached || culled(r))) return; }
  else if (env.pass === 'fixed' && !env.inFixed) {
    if (isRoot || !r.vpAttached) { if (r.hasVp) visitFixed(r, isRoot); return; }
    if (env.inkOut) {
      const q = layerRect(r, false);
      if (!q) env.inkOut.push([0, 0, Math.ceil(env.pw * env.dpr), Math.ceil(env.ph * env.dpr)]);
      else env.inkOut.push(q);
    }
    env.inFixed = true;
    try { paintSC(r); } finally { env.inFixed = false; }
    return;
  }
  if (!isRoot && scOffscreen(r)) return;
  // effects
  const cut = !isRoot && (s.clipPath !== 'none' || s.maskImage !== 'none');
  if (s.backfaceVisibility === 'hidden' && facesAway(r)) return;
  let needsLayer = !isRoot && (s.opacity < 1 || s.filter !== 'none' || s.mixBlendMode !== 'normal' || cut);
  if (needsLayer && s.opacity <= 0) return;
  // a leaf with only text needs no isolation: drawing it with alpha blends like Chrome's effect node
  // (a layer would quantise the source colour first)
  const directAlpha = needsLayer && !cut && s.filter === 'none' && s.mixBlendMode === 'normal' && singleDraw(r);
  const savedAlpha = env.ctx.globalAlpha;
  if (directAlpha) { needsLayer = false; env.ctx.globalAlpha = savedAlpha * s.opacity; }
  let layerCtx: PaintEnv['ctx'] | null = null;
  let prevCtx: PaintEnv['ctx'] | null = null;
  let layerCanvas: OffscreenCanvas | null = null;
  if (s.backdropFilter !== 'none' && !isRoot && !splitBackdrop(r)) paintBackdrop(r);
  let lr: [number, number, number, number] | null = null, outX = 0, outY = 0;
  // (what is around the element clips it once it is blurred)
  const outer = env.unclipped, seen = visCache, reach = s.filter === 'none' ? 0 : filterReach(s.filter);
  if (needsLayer) {
    if (reach) { env.unclipped = { ops: new Set(chainOf(r).filter(o => o.k === 'clip')), reach: reach + (outer?.reach ?? 0) }; visCache = new Map(); }
    lr = layerRect(r, true, env.unclipped?.reach ?? 0);
    if (lr && (lr[2] <= 0 || lr[3] <= 0)) { env.ctx.globalAlpha = savedAlpha; env.unclipped = outer; visCache = seen; return; } // nothing of it on screen
    // a layer canvas just big enough for the subtree: compositing copies the whole source canvas
    layerCanvas = lr ? newCanvas(env.ctx, lr[2], lr[3]) : takeLayer();
    layerCtx = layerCanvas.getContext('2d', { willReadFrequently: true })!;
    if (!lr) { layerCtx.setTransform(1, 0, 0, 1, 0, 0); layerCtx.clearRect(0, 0, layerCanvas.width, layerCanvas.height); }
    layerCtx.setTransform(env.dpr, 0, 0, env.dpr, lr ? -lr[0] : 0, lr ? -lr[1] : 0);
    prevCtx = env.ctx;
    env.ctx = layerCtx;
    env.layerDepth = (env.layerDepth ?? 0) + 1;
    [outX, outY] = [env.layerX ?? 0, env.layerY ?? 0];
    env.layerX = lr ? lr[0] : 0; env.layerY = lr ? lr[1] : 0;
  }
  const c2 = env.ctx;
  c2.save();
  applyOps(c2, chainOf(r));
  const tm = transformMatrix(r);
  if (tm) c2.transform(tm.a, tm.b, tm.c, tm.d, tm.e, tm.f);
  const st = r.style.position === 'sticky' ? env.stickyOffset(r) : null;
  if (st) c2.translate(st.x, st.y);
  if (!isRoot && (tm || !boxOffscreen(r))) paintDecorations(r);
  c2.restore();
  const L: Layers = { neg: [], blocks: [], inlines: [], zero: [], pos: [], floats: [] };
  const animated = !!env.cull && r.animRoot === env.cull.stamp;
  const sh = animated ? r.animShift : null;
  if (sh) { env.cullDx = (env.cullDx ?? 0) + sh[0]; env.cullDy = (env.cullDy ?? 0) + sh[1]; }
  else if (animated) env.cullOff = (env.cullOff ?? 0) + 1;
  if (r.lines) L.inlines.push(r);
  if (r.inner !== 'replaced') collect(r, L, r, !isRoot && !r.sc);
  for (const b of stable(L.neg)) paintSC(b);
  // (env.ctx, not c2: a backdrop split in the 'fixed' pass moves painting to a fresh surface)
  for (const b of L.blocks) {
    if (boxOffscreen(b)) continue;
    const cx = env.ctx, m = inkMargin(b.style), g = openRows(b, b.ay - m, b.ay + b.h + m);
    cx.save(); applyOps(cx, chainOf(b)); paintDecorations(b); cx.restore();
    closeRows(cx, g);
  }
  for (const it of L.inlines) {
    if ('atomic' in it) { if (it.atomic.pseudo === 'marker' && !it.atomic.triangle) paintMarker(it.atomic); else paintSC(it.atomic); }
    else {
      const ls = it.lines, cx = env.ctx, m = 60 + inkMargin(it.style);
      const g = ls && ls.length ? openRows(it, it.ay + Math.min(0, ls[0].top) - m, it.ay + Math.max(it.h, ls[ls.length - 1].top + ls[ls.length - 1].height) + m) : -1;
      paintInlineContent(it);
      closeRows(cx, g);
    }
  }
  for (const b of L.zero) paintSC(b);
  for (const b of stable(L.pos)) paintSC(b);
  if (sh) { env.cullDx! -= sh[0]; env.cullDy! -= sh[1]; }
  else if (animated) env.cullOff!--;
  if (directAlpha) env.ctx.globalAlpha = savedAlpha;
  if (cut) cutLayer(r, s, layerCanvas!);
  if (needsLayer && prevCtx && layerCanvas) {
    env.ctx = prevCtx;
    env.layerDepth = (env.layerDepth ?? 1) - 1;
    env.layerX = outX; env.layerY = outY;
    prevCtx.save();
    if (reach) {
      env.unclipped = outer; visCache = seen;
      const ops = chainOf(r);
      if (ops.some(o => o.k === 'clip' && !outer?.ops.has(o))) { prevCtx.setTransform(env.dpr, 0, 0, env.dpr, -outX, -outY); applyOps(prevCtx, ops); }
    }
    prevCtx.setTransform(1, 0, 0, 1, 0, 0);
    prevCtx.globalAlpha = s.opacity;
    if (s.filter !== 'none') prevCtx.filter = scaleFilter(cssFilter(s.filter), env.dpr);
    if (s.mixBlendMode !== 'normal') prevCtx.globalCompositeOperation = s.mixBlendMode as GlobalCompositeOperation;
    prevCtx.drawImage(layerCanvas, (lr ? lr[0] : 0) - outX, (lr ? lr[1] : 0) - outY);
    prevCtx.restore();
    if (!lr) releaseLayer(layerCanvas);
  }
}

const layerPool: OffscreenCanvas[] = [];
/** Is the back of the box towards the viewer (turned by its own or an ancestor's 3D transform)? */
function facesAway(b: Box): boolean {
  let m: DOMMatrix | null = null;
  for (let p: Box | null = b; p; p = p.parent) { const t = transformMatrix(p); if (t) m = m ? t.multiply(m) : t; }
  return !!m && !m.is2D && m.m33 < 0;
}

/** clip-path and mask: keep only the part of what was painted of `r` that is inside. */
function cutLayer(r: Box, s: ComputedStyle, layer: OffscreenCanvas) {
  const place = (c: PaintEnv['ctx']) => {
    applyOps(c, chainOf(r));
    const tm = transformMatrix(r);
    if (tm) c.transform(tm.a, tm.b, tm.c, tm.d, tm.e, tm.f);
    if (r.style.position === 'sticky') { const st = env.stickyOffset(r); c.translate(st.x, st.y); }
  };
  const ctx = env.ctx, base = ctx.getTransform();
  if (s.clipPath !== 'none') {
    ctx.save();
    place(ctx);
    ctx.globalCompositeOperation = 'destination-in'; ctx.fillStyle = '#000';
    const [value, box] = [s.clipPath.replace(/\b(border|padding|content|fill|stroke|view|margin)-box\b/, '').trim(), /padding-box|content-box/.exec(s.clipPath)?.[0] ?? 'border-box'];
    ctx.beginPath();
    const [x, y, w, h] = bgBox(r, box, r.ax, r.ay, r.w, r.h, null);
    const url = /^url\(\s*["']?#([^"')]+)/.exec(value)?.[1], sh = url ? clipPathOf(url, { x: 0, y: 0, w, h }, w, h) : value ? shapePath(ctx, value, { x, y, w, h }, { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: env.vw, vh: env.vh }, d => new RecPath(d)) : (roundRectPath(ctx, x, y, w, h, radii(r)), { rule: 'nonzero' as const, path: undefined });
    if (sh?.path) { ctx.translate(x, y); ctx.fill(sh.path, sh.rule); } else if (sh) ctx.fill(sh.rule);
    ctx.restore();
  }
  if (s.maskImage !== 'none') {
    const n = splitComma(s.maskImage).length, ops = splitComma(s.maskComposite);
    const list = (v: string, i: number) => { const l = splitComma(v); return l[i % l.length]; };
    const draw = (c: PaintEnv['ctx'], i: number) => {
      const st = Object.create(s) as ComputedStyle, b = Object.create(r) as Box;
      st.backgroundColor = 'transparent';
      const pick = (v: string) => (i < 0 ? v : list(v, i));
      st.backgroundImage = pick(s.maskImage); st.backgroundSize = pick(s.maskSize); st.backgroundPositionX = pick(s.maskPositionX); st.backgroundPositionY = pick(s.maskPositionY);
      st.backgroundRepeat = pick(s.maskRepeat); st.backgroundOrigin = pick(s.maskOrigin); st.backgroundClip = pick(s.maskClip).replace('no-clip', 'border-box');
      b.style = st;
      env.ctx = c;
      const [x, y, w, h] = snapRect(r.ax, r.ay, r.w, r.h);
      c.save(); c.setTransform(base); place(c); paintBackground(b, x, y, w, h, radii(r, w, h)); c.restore();
      env.ctx = ctx;
    };
    const mask = newCanvas(ctx, layer.width, layer.height), mc = mask.getContext('2d')! as PaintEnv['ctx'];
    if (ops.every(o => o === 'add' || o === 'source-over')) draw(mc, -1);
    else for (let i = n - 1; i >= 0; i--) {
      const one = newCanvas(ctx, layer.width, layer.height);
      draw(one.getContext('2d')! as PaintEnv['ctx'], i);
      const op = i === n - 1 ? 'add' : ops[i % ops.length];
      mc.globalCompositeOperation = /exclude|xor/.test(op) ? 'xor' : /intersect|source-in/.test(op) ? 'source-in' : /subtract|source-out/.test(op) ? 'source-out' : 'source-over';
      mc.drawImage(one, 0, 0);
    }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(mask, 0, 0); ctx.restore();
  }
}

function takeLayer(): OffscreenCanvas {
  const w = Math.ceil(env.pw * env.dpr), h = Math.ceil(env.ph * env.dpr);
  if (isRecCanvas(env.ctx.canvas)) return newCanvas(env.ctx, w, h);
  const l = layerPool.pop();
  if (l && l.width === w && l.height === h) return l;
  return new OffscreenCanvas(w, h);
}
function releaseLayer(l: OffscreenCanvas) { if (!isRecCanvas(l) && layerPool.length < 6) layerPool.push(l); }

function cssFilter(f: string): string {
  // canvas filter accepts CSS filter functions directly; drop url() filters
  return f.replace(/url\([^)]*\)/g, '').trim() || 'none';
}

function paintBackdrop(r: Box) {
  const ctx = env.ctx;
  const f = r.style.backdropFilter;
  if (!(ctx.canvas instanceof HTMLCanvasElement || ctx.canvas instanceof OffscreenCanvas || isRecCanvas(ctx.canvas))) return;
  // (a group of its own, with nothing in it yet: there is nothing to blur)
  if (isRecCanvas(ctx.canvas) && !(ctx as unknown as RecCtx).drew) return;
  ctx.save();
  applyOps(ctx, chainOf(r));
  const tm = transformMatrix(r); if (tm) ctx.transform(tm.a, tm.b, tm.c, tm.d, tm.e, tm.f);
  const [x, y, w, h] = snapRect(r.ax, r.ay, r.w, r.h);
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, radii(r, w, h));
  ctx.clip();
  // the backdrop is the content behind the border box, read with mirrored edges (Chrome's edge mode)
  const t = ctx.getTransform();
  const dx0 = Math.round(t.a * x + t.e), dy0 = Math.round(t.d * y + t.f);
  const dw = Math.max(1, Math.round(t.a * w)), dh = Math.max(1, Math.round(t.d * h));
  const sigma = Math.max(...[...f.matchAll(/blur\(\s*([\d.]+)px/g)].map(m => Number(m[1])), 0) * env.dpr;
  const pad = Math.min(Math.ceil(sigma * 3), Math.max(dw, dh));
  const snap = newCanvas(ctx, dw + 2 * pad, dh + 2 * pad);
  const sctx = snap.getContext('2d')!;
  // copy the backdrop once, then mirror the copy; every copy stays on the GPU (no pixel read-back)
  const area = newCanvas(ctx, dw, dh);
  if (isRecCanvas(area)) area.keep = true;
  const actx = area.getContext('2d')!;
  const cw0 = ctx.canvas.width, ch0 = ctx.canvas.height, py = env.scrollY + ((env.layerY ?? 0) + dy0) / env.dpr;
  env.readY0 = Math.min(env.readY0 ?? Infinity, py); env.readY1 = Math.max(env.readY1 ?? -Infinity, py + dh / env.dpr);
  const ix = Math.max(0, dx0), iy = Math.max(0, dy0), iw = Math.min(cw0, dx0 + dw) - ix, ih = Math.min(ch0, dy0 + dh) - iy;
  if (iw > 0 && ih > 0) actx.drawImage(ctx.canvas as OffscreenCanvas, ix, iy, iw, ih, ix - dx0, iy - dy0, iw, ih);
  for (const mx of [-1, 0, 1]) for (const my of [-1, 0, 1]) {
    if (!pad && (mx || my)) continue;
    sctx.setTransform(mx ? -1 : 1, 0, 0, my ? -1 : 1, mx === -1 ? pad : mx === 1 ? pad + 2 * dw : 0, my === -1 ? pad : my === 1 ? pad + 2 * dh : 0);
    const ox = mx === 0 ? pad : 0, oy = my === 0 ? pad : 0;
    sctx.drawImage(area, 0, 0, dw, dh, ox, oy, dw, dh);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = scaleFilter(cssFilter(f), env.dpr);
  ctx.drawImage(snap, dx0 - pad, dy0 - pad);
  ctx.restore();
}

/** How far a filter can move or spread what it is given. */
export function filterReach(f: string): number {
  let n = 0;
  for (const [, fn, a] of f.matchAll(/(blur|drop-shadow)\(((?:[^()]|\([^()]*\))*)\)/g)) for (const [, v] of a.matchAll(/(-?[\d.]+)px/g)) n += Math.abs(Number(v)) * (fn === 'blur' ? 3 : 2);
  return n;
}

/** Scale the px lengths of blur()/drop-shadow() for drawing with an identity (device px) transform. */
function scaleFilter(f: string, k: number): string {
  if (f === 'none' || k === 1) return f;
  return f.replace(/(blur|drop-shadow)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, (_m, fn: string, a: string) => `${fn}(${a.replace(/(-?[\d.]+)px/g, (_x, n: string) => `${Number(n) * k}px`)})`);
}

// ---------------- decorations ----------------

function snapRect(x: number, y: number, w: number, h: number): [number, number, number, number] {
  const x0 = snap(x), y0 = snap(y), x1 = snap(x + w), y1 = snap(y + h);
  return [x0, y0, x1 - x0, y1 - y0];
}

export function paintDecorations(b: Box) {
  const s = b.style;
  if (s.visibility === 'hidden') { if (b.inner === 'replaced') return; return; }
  const ctx = env.ctx;
  const [x, y, w, h] = snapRect(b.ax, b.ay, b.w, b.h);
  const r = radii(b, w, h);
  if (s.boxShadow !== 'none') paintShadows(b, x, y, w, h, r, false);
  if (b.legendDrop) { const d = Math.round(b.legendDrop / 2); if (env.skipBg !== b) paintBackground(b, x, y + d, w, h - d, r); }
  else if (env.skipBg !== b) {
    const k = bleedInset(b, r);
    if (k) paintBackground(b, x + k, y + k, w - 2 * k, h - 2 * k, insetRadii(r, k, k, k, k));
    else paintBackground(b, x, y, w, h, r);
  }
  if (s.boxShadow !== 'none') paintShadows(b, x, y, w, h, r, true);
  if (b.edges) {
    // collapsed borders are drawn full width, centred on the grid lines; a shared one by the cell right of it or below
    const e = b.edges, o: Edge = { w: 0, style: 'none', color: 'transparent' }, [t0, r0, b0, l0] = [e[0].w - b.bt, e[1].w - b.br, e[2].w - b.bb, e[3].w - b.bl];
    const X = snap(b.ax - l0), Y = snap(b.ay - t0), W = snap(b.ax + b.w + r0) - X, H = snap(b.ay + b.h + b0) - Y;
    if (e[3].w) paintEdges([o, o, o, e[3]], X, Y, W, H, null);
    if (e[1].w && b.lastCol) paintEdges([o, e[1], o, o], X, Y, W, H, null);
    if (e[0].w) paintEdges([e[0], o, o, o], X, Y, W, H, null);
    if (e[2].w && b.lastRow) paintEdges([o, o, e[2], o], X, Y, W, H, null);
  } else if (b.inner !== 'table' || b.style.borderCollapse !== 'collapse') paintBorders(b, x, y, w, h, r);
  if (b.triangle) disclosure(b.triangle, b.ax, b.ay, b.w, s);
  if (b.inner === 'replaced' && b.el) { ctx.save(); paintReplaced(b, x, y, w, h, r); ctx.restore(); }
  if (s.outlineStyle !== 'none' && s.outlineWidth > 0) paintOutline(b, x, y, w, h, r);
}

/** Chrome's background bleed avoidance: under an opaque solid rounded border the background is shrunk slightly. */
function bleedInset(b: Box, r: number[] | null): number {
  if (!r || !r.some(v => v > 0)) return 0;
  const s = b.style;
  if (s.backgroundImage !== 'none' || s.backgroundClip.split(',').pop()!.trim() !== 'border-box') return 0;
  if (s.boxShadow !== 'none' && /inset/.test(s.boxShadow)) return 0;
  const sides: [number, string, string][] = [[b.bt, s.borderTopStyle, s.borderTopColor], [b.br, s.borderRightStyle, s.borderRightColor], [b.bb, s.borderBottomStyle, s.borderBottomColor], [b.bl, s.borderLeftStyle, s.borderLeftColor]];
  let min = Infinity;
  for (const [wd, st, col] of sides) {
    if (!(wd > 0) || st !== 'solid') return 0;
    const c = parseColor(col); if (!c || c[3] < 1) return 0;
    min = Math.min(min, wd);
  }
  return Math.min(min / 2, 1);
}

function bgBox(b: Box, which: string, x: number, y: number, w: number, h: number, r: number[] | null): [number, number, number, number, number[] | null] {
  if (which === 'padding-box') return [x + b.bl, y + b.bt, w - b.bl - b.br, h - b.bt - b.bb, insetRadii(r, b.bt, b.br, b.bb, b.bl)];
  if (which === 'content-box') return [x + b.bl + b.pl, y + b.bt + b.pt, w - bpw(b), h - bph(b), insetRadii(r, b.bt + b.pt, b.br + b.pr, b.bb + b.pb, b.bl + b.pl)];
  return [x, y, w, h, r];
}
const bpw = (b: Box) => b.bl + b.br + b.pl + b.pr;
const bph = (b: Box) => b.bt + b.bb + b.pt + b.pb;

function paintBackground(b: Box, x: number, y: number, w: number, h: number, r: number[] | null) {
  const s = b.style;
  const ctx = env.ctx;
  const clips = splitComma(s.backgroundClip);
  const bottomClip = clips[clips.length - 1] ?? 'border-box';
  if (!isTransparent(s.backgroundColor) && bottomClip !== 'text') {
    const [cx, cy, cw, ch, cr] = bgBox(b, bottomClip, x, y, w, h, native(b) ? [2, 2, 2, 2, 2, 2, 2, 2] : r);
    ctx.fillStyle = s.backgroundColor;
    ctx.beginPath(); roundRectPath(ctx, cx, cy, cw, ch, cr); ctx.fill();
  }
  if (s.backgroundImage === 'none') return;
  const layers = splitComma(s.backgroundImage);
  const sizes = splitComma(s.backgroundSize), pxs = splitComma(s.backgroundPositionX), pys = splitComma(s.backgroundPositionY), reps = splitComma(s.backgroundRepeat), origins = splitComma(s.backgroundOrigin);
  // (a list shorter than the images repeats)
  const nth = (l: string[], i: number, d: string) => (l.length ? l[i % l.length] : d);
  const lc = { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: env.vw, vh: env.vh };
  for (let i = layers.length - 1; i >= 0; i--) {
    const img = layers[i];
    if (img === 'none') continue;
    const clip = nth(clips, i, 'border-box');
    if (clip === 'text') continue; // (drawn with the text)
    const [cx, cy, cw, ch, cr] = bgBox(b, clip, x, y, w, h, r);
    const [ox, oy, ow, oh] = bgBox(b, nth(origins, i, 'padding-box'), x, y, w, h, r);
    if (cw <= 0 || ch <= 0) continue;
    const gradient = /gradient\(/i.test(img);
    const im = gradient ? null : env.images(imageUrl(img));
    if (!gradient && !im) continue;
    const natural = im ? imgSize(im) : null;
    if (natural && (!natural[0] || !natural[1])) continue;
    const t = tiling(nth(sizes, i, 'auto'), nth(pxs, i, '0%'), nth(pys, i, '0%'), nth(reps, i, 'repeat'), ow, oh, natural, lc);
    if (t.w <= 0 || t.h <= 0) continue;
    const x0 = ox + t.x, y0 = oy + t.y;
    ctx.save();
    ctx.beginPath(); roundRectPath(ctx, cx, cy, cw, ch, cr);
    // one gradient over the whole box fills its shape (the edge of a clip is not always smoothed)
    if (gradient && x0 <= cx && y0 <= cy && x0 + t.w >= cx + cw && y0 + t.h >= cy + ch) paintGradient(img, x0, y0, t.w, t.h, true);
    else {
      ctx.clip();
      const fx = t.repX ? x0 - Math.ceil((x0 - cx) / t.stepX) * t.stepX : x0, fy = t.repY ? y0 - Math.ceil((y0 - cy) / t.stepY) * t.stepY : y0;
      const nx = t.repX ? Math.ceil((cx + cw - fx) / t.stepX) : 1, ny = t.repY ? Math.ceil((cy + ch - fy) / t.stepY) : 1;
      let tile: CanvasImageSource | null = im && atSize(im, t.w, t.h);
      if (gradient && nx * ny > 12) {
        // many small tiles: painted once, then copied
        const k = env.dpr, c = newCanvas(ctx, Math.max(1, Math.round(t.w * k)), Math.max(1, Math.round(t.h * k))), g = c.getContext('2d')!;
        g.scale(c.width / t.w, c.height / t.h);
        const cur = env.ctx; env.ctx = g as PaintEnv['ctx']; paintGradient(img, 0, 0, t.w, t.h); env.ctx = cur;
        tile = c as unknown as CanvasImageSource;
      }
      for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
        const X = fx + ix * t.stepX, Y = fy + iy * t.stepY;
        if (tile) ctx.drawImage(tile, X, Y, t.w, t.h); else paintGradient(img, X, Y, t.w, t.h);
      }
    }
    ctx.restore();
  }
}
/** The address in `url(...)`, or the first one of an `image-set(...)`. */
export function imageUrl(img: string): string {
  const m = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i.exec(img) ?? /image-set\(\s*(?:"([^"]*)"|'([^']*)')/i.exec(img);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
}

function posVal(v: string, free: number, s: Box['style']): number {
  return offsetIn(v.trim(), free, { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: env.vw, vh: env.vh });
}

function imgSize(im: CanvasImageSource): [number, number] {
  const a = im as { naturalWidth?: number; width: number; naturalHeight?: number; height: number };
  return [a.naturalWidth || a.width, a.naturalHeight || a.height];
}

// ---- gradients ----

interface Stop { color: RGBA; legacy: boolean; pos: number | null }
function parseStops(args: string[], lineLen: number, s?: Box['style']): Stop[] {
  const out: Stop[] = [];
  for (const a of args) {
    const toks = splitWS(a);
    const posToks: string[] = [];
    while (toks.length > 1 && /^[-\d.]/.test(toks[toks.length - 1]) || (toks.length > 1 && /^calc\(/.test(toks[toks.length - 1]))) posToks.unshift(toks.pop()!);
    const colorStr = toks.join(' ');
    const c = parseColor(colorStr);
    if (!c) {
      // a lone position = interpolation hint (ignored)
      continue;
    }
    const lc = { fontSize: s?.fontSize ?? 16, rootFontSize: rootEm.px, vw: env.vw, vh: env.vh };
    const toPos = (t: string) => { if (/(deg|turn|rad|grad)$/.test(t)) { const an = parseAngle(t); return an == null ? null : an / 360; } const l = parseLen(t, lc); return l == null ? null : resolveLen(l, lineLen) / (lineLen || 1); };
    if (posToks.length === 0) out.push({ color: c, legacy: isLegacy(colorStr), pos: null });
    for (const p of posToks) out.push({ color: c, legacy: isLegacy(colorStr), pos: toPos(p) });
  }
  // fix up positions
  if (!out.length) return out;
  if (out[0].pos == null) out[0].pos = 0;
  if (out[out.length - 1].pos == null) out[out.length - 1].pos = 1;
  let maxSoFar = out[0].pos!;
  for (const st of out) { if (st.pos != null) { st.pos = Math.max(st.pos, maxSoFar); maxSoFar = st.pos; } }
  for (let i = 1; i < out.length; i++) {
    if (out[i].pos == null) {
      let j = i; while (out[j].pos == null) j++;
      const a = out[i - 1].pos!, bb = out[j].pos!;
      for (let k = i; k < j; k++) out[k].pos = a + ((bb - a) * (k - i + 1)) / (j - i + 1);
    }
  }
  return out;
}

const spaceOf = (stops: Stop[], space: string | null) => space ?? (stops.every(s => s.legacy) ? 'srgb' : 'oklab');

/** The stops as they are between 0 and 1: repeated if the gradient repeats, and cut (with the colour in between) at the ends. */
function stopsInRange(stops: Stop[], repeating: boolean, space: string | null): Stop[] {
  if (stops.length < 2) return stops;
  const first = stops[0].pos!, last = stops[stops.length - 1].pos!, period = last - first;
  let all = stops;
  if (repeating && period > 1e-4 && (first > 0 || last < 1)) {
    all = [];
    for (let k = Math.floor(-first / period); k <= Math.ceil((1 - first) / period) && all.length < 2000; k++) for (const s of stops) all.push({ ...s, pos: s.pos! + k * period });
  }
  if (all[0].pos! >= 0 && all[all.length - 1].pos! <= 1) return all;
  const sp = spaceOf(stops, space), out: Stop[] = [];
  const at = (p: number): Stop => {
    let i = 0; while (i < all.length && all[i].pos! <= p) i++;
    if (i === 0) return { ...all[0], pos: p };
    if (i === all.length) return { ...all[i - 1], pos: p };
    const a = all[i - 1], b = all[i];
    return { color: mix(a.color, b.color, (p - a.pos!) / (b.pos! - a.pos!), sp), legacy: a.legacy && b.legacy, pos: p };
  };
  out.push(at(0));
  for (const s of all) if (s.pos! > 0 && s.pos! < 1) out.push(s);
  // (where a hard edge falls on the very end, the colour before it is the last)
  const end = all.findIndex(s => s.pos! >= 1);
  out.push(end > 0 && all[end].pos === 1 ? all[end] : at(1));
  return out;
}

function addStops(g: CanvasGradient, stops: Stop[], space: string | null, repeating = false) {
  const sp = spaceOf(stops, space);
  stops = stopsInRange(stops, repeating, sp);
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  let last = '';
  const add = (pos: number, c: RGBA) => { const k = `${pos}|${rgbaString(c)}`; if (k === last) return; last = k; g.addColorStop(pos, rgbaString(c)); };
  if (stops.length === 1) { add(clamp(stops[0].pos!), stops[0].color); return; }
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    let ca = a.color, cb = b.color;
    if (sp === 'srgb') {
      // CSS interpolates premultiplied, canvas unpremultiplied. They agree when the colour is the same at both ends,
      // which a fully transparent stop can always be made to be (it has no colour once premultiplied).
      if (ca[3] === 0 && cb[3] !== 0) ca = [cb[0], cb[1], cb[2], 0] as RGBA;
      else if (cb[3] === 0 && ca[3] !== 0) cb = [ca[0], ca[1], ca[2], 0] as RGBA;
    }
    const p0 = clamp(a.pos!), p1 = clamp(b.pos!);
    add(p0, ca);
    if (sp === 'srgb' && (ca[3] === cb[3] || (ca[0] === cb[0] && ca[1] === cb[1] && ca[2] === cb[2]))) { add(p1, cb); continue; }
    // otherwise approximate the interpolation with sub-stops
    const N = 24;
    for (let k = 1; k <= N; k++) {
      const t = k / N;
      add(clamp(a.pos! + (b.pos! - a.pos!) * t), mix(ca, cb, t, sp));
    }
  }
}

/** Paint a gradient sized w by h at (x, y): over that rectangle, or into the current path (`fillPath`). */
function paintGradient(img: string, x: number, y: number, w: number, h: number, fillPath = false) {
  const ctx = env.ctx;
  const fill = (rx = x, ry = y, rw = w, rh = h) => { if (fillPath) ctx.fill(); else ctx.fillRect(rx, ry, rw, rh); };
  const m = /^([a-z-]+)\((.*)\)$/is.exec(img.trim());
  if (!m) return;
  const name = m[1].toLowerCase().replace('-webkit-', ''), repeating = name.startsWith('repeating-'), fn = name.replace('repeating-', '');
  const args = splitComma(m[2]);
  let space: string | null = null;
  const takeSpace = (a: string) => { const sm = /\bin\s+([a-z-]+)(\s+(shorter|longer|increasing|decreasing)\s+hue)?/i.exec(a); if (sm) { space = sm[1].toLowerCase(); return a.replace(sm[0], '').trim(); } return a; };
  if (fn === 'linear-gradient') {
    let angle = 180;
    const first = takeSpace(args[0]);
    let stopsArgs = args.slice(1);
    if (/^to\s/i.test(first)) {
      const dirs = first.slice(3).trim().split(/\s+/);
      const has = (d: string) => dirs.includes(d);
      if (dirs.length === 1) angle = has('top') ? 0 : has('right') ? 90 : has('bottom') ? 180 : 270;
      else {
        // (the 50% line runs through the other two corners)
        const base = Math.atan2(w, h) * 180 / Math.PI;
        if (has('top') && has('right')) angle = 90 - base; else if (has('bottom') && has('right')) angle = 90 + base;
        else if (has('bottom') && has('left')) angle = 270 - base; else angle = 270 + base;
      }
    } else if (parseAngle(first) != null) angle = parseAngle(first)!;
    else if (first === '') { /* only colour space */ }
    else stopsArgs = first ? [first, ...args.slice(1)] : args.slice(1);
    const rad = (angle * Math.PI) / 180;
    const len = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
    const cx = x + w / 2, cy = y + h / 2;
    const dx = (Math.sin(rad) * len) / 2, dy = (-Math.cos(rad) * len) / 2;
    const g = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
    addStops(g, parseStops(stopsArgs, len), space, repeating);
    ctx.fillStyle = g;
    fill();
    return;
  }
  if (fn === 'radial-gradient') {
    let shapeArg = takeSpace(args[0]);
    let stopsArgs = args.slice(1);
    const isShape = /^(circle|ellipse|closest|farthest|at\s|\d|[\d.]+%|[\d.]+px)/i.test(shapeArg) && !parseColor(splitWS(shapeArg)[0] ?? '');
    if (!isShape) { stopsArgs = shapeArg ? [shapeArg, ...args.slice(1)] : args.slice(1); shapeArg = ''; }
    let pos = ['50%', '50%'];
    const atIdx = shapeArg.search(/\bat\b/);
    let shapePart = shapeArg;
    if (atIdx >= 0) { pos = splitWS(shapeArg.slice(atIdx + 2).trim()); shapePart = shapeArg.slice(0, atIdx).trim(); }
    const st = { fontSize: 16 } as Box['style'];
    const pxp = x + posVal(normPos(pos[0], 'x'), w, st), pyp = y + posVal(normPos(pos[1] ?? 'center', 'y'), h, st);
    const toks = splitWS(shapePart);
    const circle = toks.includes('circle');
    let rx: number, ry: number;
    const sizes = toks.filter(t => /^[\d.]/.test(t));
    const lc = { fontSize: 16, rootFontSize: rootEm.px, vw: env.vw, vh: env.vh };
    const extent = toks.find(t => /closest|farthest/.test(t)) ?? 'farthest-corner';
    if (sizes.length) {
      rx = resolveLen(parseLen(sizes[0], lc) ?? 0, w);
      ry = sizes[1] ? resolveLen(parseLen(sizes[1], lc) ?? 0, h) : circle ? rx : rx;
    } else {
      const dl = pxp - x, dr = x + w - pxp, dt = pyp - y, db = y + h - pyp;
      if (circle) {
        if (extent === 'closest-side') rx = Math.min(dl, dr, dt, db);
        else if (extent === 'farthest-side') rx = Math.max(dl, dr, dt, db);
        else if (extent === 'closest-corner') rx = Math.min(Math.hypot(dl, dt), Math.hypot(dr, dt), Math.hypot(dl, db), Math.hypot(dr, db));
        else rx = Math.max(Math.hypot(dl, dt), Math.hypot(dr, dt), Math.hypot(dl, db), Math.hypot(dr, db));
        ry = rx;
      } else {
        let sx = extent.includes('closest') ? Math.min(dl, dr) : Math.max(dl, dr);
        let sy = extent.includes('closest') ? Math.min(dt, db) : Math.max(dt, db);
        if (extent.endsWith('corner')) { sx *= Math.SQRT2; sy *= Math.SQRT2; }
        rx = sx; ry = sy;
      }
    }
    if (rx <= 0 || ry <= 0) return;
    ctx.save();
    ctx.translate(pxp, pyp);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    addStops(g, parseStops(stopsArgs, rx), space, repeating);
    ctx.fillStyle = g;
    fill(x - pxp, (y - pyp) * (rx / ry), w, h * (rx / ry));
    ctx.restore();
    return;
  }
  if (fn === 'conic-gradient') {
    const first = takeSpace(args[0]);
    let from = 0; let pos = ['50%', '50%'];
    let stopsArgs = args.slice(1);
    if (/^(from|at)\b/.test(first)) {
      const fm = /from\s+([^\s]+)/.exec(first); if (fm) from = parseAngle(fm[1]) ?? 0;
      const am = /at\s+(.*)$/.exec(first); if (am) pos = splitWS(am[1]);
    } else stopsArgs = args;
    const st = { fontSize: 16 } as Box['style'];
    const px = x + posVal(pos[0], w, st), py = y + posVal(pos[1] ?? 'center', h, st);
    const g = ctx.createConicGradient(((from - 90) * Math.PI) / 180, px, py);
    const stops = parseStops(stopsArgs, 1, st);
    addStops(g, stops, space, repeating);
    ctx.fillStyle = g;
    fill();
  }
}
function normPos(v: string, axis: 'x' | 'y') { if (axis === 'x' && (v === 'top' || v === 'bottom')) return 'center'; return v; }

// ---- borders ----

/** The borders of a box: its own, or in a table with collapsed borders the ones its cell ends up with. */
function paintBorders(b: Box, x: number, y: number, w: number, h: number, r: number[] | null) {
  if (!b.bt && !b.br && !b.bb && !b.bl) return;
  const s = b.style;
  if (b.legendDrop) {
    // the border runs through the middle of the legend, and stops for it
    const lg = b.legend!, d = Math.round(b.legendDrop / 2), c = env.ctx;
    c.save(); c.beginPath(); c.rect(x - 1, y - 1, w + 2, h + 2);
    const lx = snap(lg.ax), ly = snap(lg.ay);
    c.rect(lx, ly, snap(lg.ax + lg.w) - lx, snap(lg.ay + lg.h) - ly);
    c.clip('evenodd');
    paintEdges([{ w: b.bt, style: s.borderTopStyle, color: s.borderTopColor }, { w: b.br, style: s.borderRightStyle, color: s.borderRightColor }, { w: b.bb, style: s.borderBottomStyle, color: s.borderBottomColor }, { w: b.bl, style: s.borderLeftStyle, color: s.borderLeftColor }], x, y + d, w, h - d, r);
    c.restore();
    return;
  }
  if (b.el?.localName === 'hr' && b.bt === 1 && b.bb === 1 && s.borderTopStyle === 'inset' && s.borderTopColor === s.color && rgbaString(parseColor(s.color)!) === rgbaString([128 / 255, 128 / 255, 128 / 255, 1])) {
    // (the rule as browsers have always drawn it)
    const a = { style: 'solid', w: 1, color: '#9a9a9a' }, z = { ...a, color: '#eee' };
    paintEdges([a, z, z, a], x, y, w, h, r);
    return;
  }
  if (native(b)) { ctxRing(x, y, w, h, isDisabled(b.el!) ? 'rgba(118,118,118,0.3)' : usesDark(s.colorScheme) ? '#858585' : '#767676'); return; }
  paintEdges([{ w: b.bt, style: s.borderTopStyle, color: s.borderTopColor }, { w: b.br, style: s.borderRightStyle, color: s.borderRightColor }, { w: b.bb, style: s.borderBottomStyle, color: s.borderBottomColor }, { w: b.bl, style: s.borderLeftStyle, color: s.borderLeftColor }], x, y, w, h, r);
}
/** A field or button whose border the page has not styled: the browser draws its own, thinner and slightly rounded. */
function native(b: Box): boolean {
  const s = b.style, t = b.el?.localName;
  return s.appearance !== 'none' && (t === 'input' || t === 'button') && b.bt === 2 && b.bl === 2 && (s.borderTopStyle === 'inset' || s.borderTopStyle === 'outset') && s.rTL[0] === 0 && NATIVE_EDGE.has(rgbaString(parseColor(s.borderTopColor) ?? [0, 0, 0, 0]));
}
const NATIVE_EDGE = new Set(['#767676', '#858585', '#000', '#fff', 'rgba(118,118,118,0.3)', 'rgba(195,195,195,0.3)'].map(c => rgbaString(parseColor(c)!)));
function ctxRing(x: number, y: number, w: number, h: number, color: string) {
  const ctx = env.ctx;
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 2); ctx.stroke();
}

/** The gap between dashes nearest `gap` that makes them end at the end of the line. */
function dashGap(len: number, dash: number, gap: number, closed: boolean): number {
  const n = Math.floor((closed ? len : len + gap) / (dash + gap)), g0 = closed ? n : n - 1, g1 = g0 + 1;
  const a = g0 > 0 ? (len - n * dash) / g0 : Infinity, b = (len - (n + 1) * dash) / g1;
  return b <= 0 || Math.abs(a - gap) < Math.abs(b - gap) ? (a === Infinity ? 0 : a) : b;
}
/** The dark side of an inset, outset, groove or ridge border. */
function shade(col: string, dark: boolean): string {
  const c = parseColor(col); if (!c) return col;
  const [r, g, b] = c, v = Math.max(r, g, b), far = (t: number) => (r - t) ** 2 + (g - t) ** 2 + (b - t) ** 2;
  let k: number;
  if (dark) { if (far(0) <= 3 * (0x20 / 255) ** 2) return col; k = v === 1 && r === g && g === b ? 171 / 255 : Math.max(0, (v - 0.33) / v); }
  else {
    if (far(1) <= 3 * (1 - 0xeb / 255) ** 2) return col;
    if (!v) return `rgba(84,84,84,${c[3]})`;
    k = Math.min(1, v + 0.33) / v;
  }
  const n = (x: number) => Math.min(255, Math.round(x * k * 255));
  return `rgba(${n(r)},${n(g)},${n(b)},${c[3]})`;
}
function perimeter(w: number, h: number, r: number[] | null): number {
  let p = 2 * (w + h);
  if (r) for (let i = 0; i < 8; i += 2) { const a = r[i], b = r[i + 1]; if (a > 0 && b > 0) p += Math.PI / 4 * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))) * 2 / 2 - (a + b); }
  return p;
}

function paintEdges(e: Edge[], x: number, y: number, w: number, h: number, r: number[] | null) {
  const ctx = env.ctx;
  const none = (k: Edge) => !k.w || k.style === 'none' || k.style === 'hidden';
  const bt = none(e[0]) ? 0 : e[0].w, br = none(e[1]) ? 0 : e[1].w, bb = none(e[2]) ? 0 : e[2].w, bl = none(e[3]) ? 0 : e[3].w;
  const seen = e.filter(k => !none(k));
  if (!seen.length) return;
  const one = seen[0];
  const sameColor = seen.every(k => k.color === one.color), same = (st: string) => seen.every(k => k.style === st);
  if (sameColor && isTransparent(one.color)) return;
  const ring = (t: number, rr: number, bo: number, l: number, ox = x, oy = y, ow = w, oh = h, or = r) => {
    ctx.beginPath();
    roundRectPath(ctx, ox, oy, ow, oh, or);
    roundRectPath(ctx, ox + l, oy + t, Math.max(0, ow - l - rr), Math.max(0, oh - t - bo), insetRadii(or, t, rr, bo, l));
    ctx.fill('evenodd');
  };
  if (sameColor && same('solid')) {
    if (r && bt === br && bt === bb && bt === bl && w > 2 * bt && h > 2 * bt) {
      // concentric uniform ring: Chrome draws it as a stroked rrect (GraphicsContext::FillDRRect fast path)
      ctx.strokeStyle = one.color; ctx.lineWidth = bt;
      ctx.lineJoin = 'miter'; ctx.beginPath(); roundRectPath(ctx, x + bt / 2, y + bt / 2, w - bt, h - bt, r.map(v => Math.max(0, v - bt / 2))); ctx.stroke();
      return;
    }
    ctx.fillStyle = one.color;
    ring(bt, br, bb, bl);
    return;
  }
  const third = (k: number) => (k ? Math.max(1, Math.round(k / 3)) : 0);
  if (sameColor && same('double')) {
    ctx.fillStyle = one.color;
    ring(third(bt), third(br), third(bb), third(bl));
    const o = [bt, br, bb, bl].map(k => k - third(k));
    ring(third(bt), third(br), third(bb), third(bl), x + o[3], y + o[0], w - o[1] - o[3], h - o[0] - o[2], insetRadii(r, o[0], o[1], o[2], o[3]));
    return;
  }
  const uniform = sameColor && seen.length === 4 && (same('dashed') || same('dotted')) && bt === br && bt === bb && bt === bl;
  // per side: clipped to the part between the lines through the corners, as far in as rounded corners may reach
  const deep = (t: number, a: number, b: number, along: number, across: number) => (t ? Math.min(a + b ? (along * t) / (a + b) : Infinity, Math.max(t, across / 2)) / t : 0);
  const kt = deep(bt, bl, br, w, h), kr = deep(br, bt, bb, h, w), kb = deep(bb, bl, br, w, h), kl = deep(bl, bt, bb, h, w);
  const polys: [number, number][][] = [
    [[x, y], [x + w, y], [x + w - br * kt, y + bt * kt], [x + bl * kt, y + bt * kt]],
    [[x + w, y], [x + w, y + h], [x + w - br * kr, y + h - bb * kr], [x + w - br * kr, y + bt * kr]],
    [[x + w, y + h], [x, y + h], [x + bl * kb, y + h - bb * kb], [x + w - br * kb, y + h - bb * kb]],
    [[x, y + h], [x, y], [x + bl * kl, y + bt * kl], [x + bl * kl, y + h - bb * kl]],
  ];
  const round = !!r?.some(v => v > 0);
  const alone = (i: number) => none(e[(i + 1) % 4]) && none(e[(i + 3) % 4]);
  e.forEach((k, i) => {
    if (none(k) || isTransparent(k.color) || (uniform && round && i)) return;
    const wd = k.w, poly = polys[i];
    ctx.save();
    if (!(alone(i) && !round) && !uniform) {
      // extend trapezoid outward to cover anti-aliased curves
      ctx.beginPath(); ctx.moveTo(poly[0][0], poly[0][1]); for (const p of poly.slice(1)) ctx.lineTo(p[0], p[1]); ctx.closePath();
      ctx.clip();
    }
    if (k.style === 'dashed' || k.style === 'dotted') {
      const dots = k.style === 'dotted' && wd >= 3;
      const dash = dots ? 0 : k.style === 'dotted' ? wd : wd >= 3 ? wd * 2 : wd * 3, gap = dots ? wd * 2 : dash;
      ctx.strokeStyle = k.color; ctx.lineWidth = wd;
      if (dots) ctx.lineCap = 'round';
      ctx.beginPath();
      if (round) {
        const rr = r!.map(v => Math.max(0, v - wd / 2)), len = perimeter(w - wd, h - wd, rr);
        ctx.setLineDash([dash, dashGap(len, dash, gap, true)]);
        roundRectPath(ctx, x + wd / 2, y + wd / 2, w - wd, h - wd, rr);
      } else {
        const vert = i % 2 === 1, end = dots ? wd / 2 : 0, len = (vert ? h : w) - 2 * end;
        ctx.setLineDash([dash, Math.max(0, dashGap(len, dash, gap, false))]);
        const cx = i === 1 ? x + w - wd / 2 : x + wd / 2, cy = i === 2 ? y + h - wd / 2 : y + wd / 2;
        if (vert) { ctx.moveTo(cx, y + end); ctx.lineTo(cx, y + h - end); } else { ctx.moveTo(x + end, cy); ctx.lineTo(x + w - end, cy); }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (k.style === 'double') {
      ctx.fillStyle = k.color;
      ring(third(bt), third(br), third(bb), third(bl));
      const o = [bt, br, bb, bl].map(v => v - third(v));
      ring(third(bt), third(br), third(bb), third(bl), x + o[3], y + o[0], w - o[1] - o[3], h - o[0] - o[2], insetRadii(r, o[0], o[1], o[2], o[3]));
    } else if (k.style === 'groove' || k.style === 'ridge') {
      const topLeft = i === 0 || i === 3, first = (k.style === 'groove') === topLeft, half = [bt, br, bb, bl].map(v => Math.ceil(v / 2));
      ctx.fillStyle = shade(k.color, first); ring(half[0], half[1], half[2], half[3]);
      ctx.fillStyle = shade(k.color, !first); ring(bt - half[0], br - half[1], bb - half[2], bl - half[3], x + half[3], y + half[0], w - half[1] - half[3], h - half[0] - half[2], insetRadii(r, half[0], half[1], half[2], half[3]));
    } else {
      ctx.fillStyle = k.style === 'inset' ? shade(k.color, i === 0 || i === 3) : k.style === 'outset' ? shade(k.color, i === 1 || i === 2) : k.color;
      ring(bt, br, bb, bl);
    }
    ctx.restore();
  });
}

function paintOutline(b: Box, x: number, y: number, w: number, h: number, r: number[] | null) {
  const s = b.style;
  const ctx = env.ctx;
  const ow = s.outlineWidth, off = s.outlineOffset;
  if (isTransparent(s.outlineColor) && s.outlineStyle !== 'auto') return;
  const o = off + ow;
  if (s.outlineStyle !== 'auto' && s.outlineStyle !== 'solid') {
    const e = { w: ow, style: s.outlineStyle, color: s.outlineColor };
    paintEdges([e, e, e, e], x - o, y - o, w + 2 * o, h + 2 * o, outsetRadii(r, o) ?? null);
    return;
  }
  ctx.save();
  ctx.fillStyle = s.outlineStyle === 'auto' ? '#101010' : s.outlineColor;
  ctx.beginPath();
  roundRectPath(ctx, x - o, y - o, w + 2 * o, h + 2 * o, outsetRadii(r, o) ?? null);
  roundRectPath(ctx, x - off, y - off, w + 2 * off, h + 2 * off, outsetRadii(r, off) ?? null);
  ctx.fill('evenodd');
  ctx.restore();
}

// ---- shadows ----

interface Shadow { inset: boolean; x: number; y: number; blur: number; spread: number; color: string }
const shadowCache = new Map<string, Shadow[]>();
export function parseShadows(v: string, fontSize: number): Shadow[] {
  const k = `${v}|${fontSize}|${rootEm.px}`;
  const c = shadowCache.get(k); if (c) return c;
  const out: Shadow[] = [];
  for (const part of splitComma(v)) {
    if (!part || part === 'none') continue;
    const toks = splitWS(part);
    let inset = false; const lens: number[] = []; const colorToks: string[] = [];
    for (const t of toks) {
      if (t === 'inset') { inset = true; continue; }
      const l = parseLen(t, { fontSize, rootFontSize: rootEm.px, vw: 0, vh: 0 });
      if (l != null && typeof l === 'number') lens.push(l); else colorToks.push(t);
    }
    out.push({ inset, x: lens[0] ?? 0, y: lens[1] ?? 0, blur: lens[2] ?? 0, spread: lens[3] ?? 0, color: colorToks.join(' ') || 'rgba(0,0,0,1)' });
  }
  shadowCache.set(k, out);
  return out;
}

/** Is all of the region being repainted inside the box, where its outer shadow is not drawn? (A blink of the caret in a
 * dialog would blur the dialog's shadow again.) */
function hides(b: Box, x: number, y: number, w: number, h: number, r: number[] | null): boolean {
  const c = env.clip;
  if (!c || env.layerDepth) return false;
  let dx = 0, dy = 0;
  for (const o of chainOf(b)) { if (o.k === 'mat') return false; if (o.k === 'tr') { dx += o.x; dy += o.y; } }
  if (transformMatrix(b)) return false;
  if (b.style.position === 'sticky') { const s = env.stickyOffset(b); dx += s.x; dy += s.y; }
  const m = r ? Math.max(...r) : 0;
  const inside = (mx: number, my: number) => c.x0 >= x + dx + mx + 1 && c.x1 <= x + dx + w - mx - 1 && c.y0 >= y + dy + my + 1 && c.y1 <= y + dy + h - my - 1;
  return inside(m, 0) || inside(0, m);
}
function paintShadows(b: Box, x: number, y: number, w: number, h: number, r: number[] | null, inset: boolean) {
  const ctx = env.ctx;
  const list = parseShadows(b.style.boxShadow, b.style.fontSize).filter(s => s.inset === inset);
  if (list.length && !inset && hides(b, x, y, w, h, r)) return;
  for (let i = list.length - 1; i >= 0; i--) {
    const sh = list[i];
    if (isTransparent(sh.color)) continue;
    const color = sh.color.replace(/currentcolor/gi, b.style.color);
    ctx.save();
    const far = 100000;
    if (!inset && env.layerRoot && sh.blur * env.dpr >= 24 && isRecCanvas(ctx.canvas)) {
      // in a layer that is shown while it moves: drawn small and enlarged (a wide blur is slow, and holds no detail)
      const k = Math.max(4, Math.floor(sh.blur * env.dpr / 8)) / env.dpr, m = sh.blur * 1.6 + 2 * k;
      const X = x - sh.spread + sh.x - m, Y = y - sh.spread + sh.y - m, W = w + 2 * sh.spread + 2 * m, H = h + 2 * sh.spread + 2 * m;
      const small = newCanvas(ctx, Math.ceil(W / k), Math.ceil(H / k)), c = small.getContext('2d')!;
      c.shadowColor = color; c.shadowBlur = sh.blur / k; c.shadowOffsetX = far; c.fillStyle = '#000';
      c.scale(1 / k, 1 / k);
      c.beginPath(); roundRectPath(c, m - far * k, m, w + 2 * sh.spread, h + 2 * sh.spread, outsetRadii(r, sh.spread)); c.fill();
      ctx.beginPath(); ctx.rect(-far, -far, far * 3, far * 3); roundRectPath(ctx, x, y, w, h, r); ctx.clip('evenodd');
      ctx.drawImage(small, X, Y, small.width * k, small.height * k);
    } else if (!inset) {
      // clip out the border box
      ctx.beginPath();
      ctx.rect(-far, -far, far * 3, far * 3);
      roundRectPath(ctx, x, y, w, h, r);
      ctx.clip('evenodd');
      const sx = x - sh.spread, sy = y - sh.spread, sw = w + 2 * sh.spread, shh = h + 2 * sh.spread;
      const sr = outsetRadii(r, sh.spread);
      ctx.shadowColor = color;
      ctx.shadowBlur = sh.blur * env.dpr;
      ctx.shadowOffsetX = (sh.x + far) * env.dpr * scaleX(ctx);
      ctx.shadowOffsetY = sh.y * env.dpr * scaleY(ctx);
      ctx.fillStyle = '#000';
      ctx.beginPath(); roundRectPath(ctx, sx - far, sy, sw, shh, sr); ctx.fill();
    } else {
      const [px, py, pw, ph, pr] = bgBox(b, 'padding-box', x, y, w, h, r);
      ctx.beginPath(); roundRectPath(ctx, px, py, pw, ph, pr); ctx.clip();
      const ix = px + sh.spread, iy = py + sh.spread, iw = pw - 2 * sh.spread, ih = ph - 2 * sh.spread;
      ctx.shadowColor = color;
      ctx.shadowBlur = sh.blur * env.dpr;
      ctx.shadowOffsetX = (sh.x + far) * env.dpr * scaleX(ctx);
      ctx.shadowOffsetY = sh.y * env.dpr * scaleY(ctx);
      ctx.fillStyle = '#000';
      // a frame around the hole, wide enough to cast the shadow over the whole padding box, kept entirely off to
      // the left so only its shadow lands
      const m = pw + ph + 2 * Math.abs(sh.spread) + 3 * sh.blur + Math.abs(sh.x) + Math.abs(sh.y) + 1;
      ctx.beginPath();
      ctx.rect(px - far - m, py - m, pw + 2 * m, ph + 2 * m);
      roundRectPath(ctx, ix - far, iy, Math.max(0, iw), Math.max(0, ih), outsetRadii(pr, -sh.spread));
      ctx.fill('evenodd');
    }
    ctx.restore();
  }
}
function scaleX(ctx: PaintEnv['ctx']) { const t = ctx.getTransform(); return Math.hypot(t.a, t.b) / env.dpr; }
function scaleY(ctx: PaintEnv['ctx']) { const t = ctx.getTransform(); return Math.hypot(t.c, t.d) / env.dpr; }

// ---------------- inline content ----------------

function paintInlineContent(owner: Box) {
  const ctx = env.ctx;
  if (!owner.lines) return;
  const tm = transformMatrix(owner);
  const cops = contentOps(owner).filter(o => o.k !== 'mat');
  // lines outside the visible region are skipped (with room for overhanging glyphs and shadows)
  const v = (tm && owner.sc) || owner.style.position === 'sticky' || env.extraLayers ? null : visibleThrough([...chainOf(owner), ...cops]);
  const pad = 60 + (owner.style.textShadow !== 'none' ? inkMargin(owner.style) : 0);
  if (v && owner.lines.length) {
    const first = owner.lines[0], last = owner.lines[owner.lines.length - 1];
    if (owner.ay + first.top - pad >= v.y1 || owner.ay + last.top + last.height + pad <= v.y0) return;
    if (v.x0 >= v.x1 || v.y0 >= v.y1) return;
  }
  ctx.save();
  applyOps(ctx, chainOf(owner));
  if (tm && owner.sc) ctx.transform(tm.a, tm.b, tm.c, tm.d, tm.e, tm.f);
  if (owner.style.position === 'sticky' && owner.sc) { const st = env.stickyOffset(owner); ctx.translate(st.x, st.y); }
  applyOps(ctx, cops);
  // inline box backgrounds/borders
  const walk = (b: Box) => {
    for (const c of b.children) {
      if (c.outer === 'inline' && c.inner === 'inline') {
        if (c.inlineFrags && c.style.visibility !== 'hidden') for (const f of c.inlineFrags) paintInlineFrag(c, owner, f);
        walk(c);
      }
    }
  };
  walk(owner);
  const clamp = owner.style.lineClamp;
  owner.lines.forEach((line, li) => {
    if (clamp != null && li >= clamp) return;
    if (v && (owner.ay + line.top - pad >= v.y1 || owner.ay + line.top + line.height + pad <= v.y0)) return;
    for (const f of line.frags) paintText(f, owner);
  });
  ctx.restore();
}

function paintInlineFrag(c: Box, owner: Box, f: { x: number; y: number; w: number; h: number; first: boolean; last: boolean }) {
  const s = c.style;
  const ctx = env.ctx;
  const x = owner.ax + f.x, y = owner.ay + f.y;
  const w = f.w, h = f.h;
  if (!isTransparent(s.backgroundColor) || s.backgroundImage !== 'none' || s.boxShadow !== 'none' || c.bt || c.bl || c.br || c.bb) {
    const r = radii(c, w, h);
    const rr = r ? [f.first ? r[0] : 0, f.first ? r[1] : 0, f.last ? r[2] : 0, f.last ? r[3] : 0, f.last ? r[4] : 0, f.last ? r[5] : 0, f.first ? r[6] : 0, f.first ? r[7] : 0] : null;
    const [sx, sy, sw, sh] = snapRect(x, y, w, h);
    if (s.boxShadow !== 'none') paintShadows(c, sx, sy, sw, sh, rr, false);
    paintBackground(c, sx, sy, sw, sh, rr);
    const save = [c.bl, c.br];
    if (!f.first) c.bl = 0; if (!f.last) c.br = 0;
    paintBorders(c, sx, sy, sw, sh, rr);
    c.bl = save[0]; c.br = save[1];
  }
  if (s.outlineStyle !== 'none' && s.outlineWidth > 0) paintOutline(c, x, y, w, h, radii(c, w, h));
  void ctx;
}

function paintText(f: TextFrag, owner: Box) {
  const s = f.box ? f.box.style : f.style; // the box carries the latest style after a paint-only restyle
  if (s.visibility === 'hidden') return;
  const ctx = env.ctx;
  let text = f.text.slice(f.start, f.end);
  if (f.hasEllipsis) text += '…';
  if (!text.trim() && !f.hasEllipsis) return;
  const x = owner.ax + f.x;
  const y = snap(owner.ay + f.baseline);
  ctx.font = f.font; ctx.fontKerning = 'normal';
  ctx.letterSpacing = s.letterSpacing ? `${s.letterSpacing}px` : '0px';
  const just = (f as TextFrag & { justify?: number }).justify;
  ctx.wordSpacing = s.wordSpacing || just ? `${(s.wordSpacing || 0) + (just || 0)}px` : '0px';
  const color = s.webkitTextFillColor && s.webkitTextFillColor !== s.color && s.webkitTextFillColor !== 'currentcolor' ? s.webkitTextFillColor : s.color;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const under = decorationsFor(f.box, owner), dw = under.length ? measure(f.font, text, s.letterSpacing, (s.wordSpacing || 0) + (just || 0)) : 0;
  if (s.textShadow !== 'none') {
    for (const sh of parseShadows(s.textShadow, s.fontSize).reverse()) {
      ctx.save();
      // (only the shadow: the text that casts it is far outside, and whole even where the text itself is see-through)
      const t = ctx.getTransform(), far = 10000;
      ctx.shadowColor = sh.color; ctx.shadowBlur = sh.blur * Math.hypot(t.a, t.b);
      ctx.shadowOffsetX = t.a * (sh.x + far) + t.c * sh.y; ctx.shadowOffsetY = t.b * (sh.x + far) + t.d * sh.y;
      ctx.fillStyle = '#000';
      ctx.fillText(text, x - far, y);
      ctx.restore();
    }
  }
  const clipped = textBackground(f.box, owner);
  if (clipped) {
    for (const g of clipped) {
      if (g.color) { ctx.fillStyle = g.color; ctx.fillText(text, x, y); continue; }
      const c = ctx; // (the gradient's own fill becomes the text)
      const [gx, gy, gw, gh] = g.box;
      const style = gradientStyle(g.image!, gx, gy, gw, gh);
      if (style) { c.fillStyle = style; c.fillText(text, x, y); }
    }
    ctx.fillStyle = color;
  }
  // (lines under and over the text are drawn first, a line through it last)
  for (const d of under) paintDecoration(d, false, f.font, text, s, x, y, dw, just || 0);
  ctx.fillStyle = color;
  if (!isTransparent(color)) ctx.fillText(text, x, y);
  if (s.webkitTextStrokeWidth > 0) {
    ctx.strokeStyle = s.webkitTextStrokeColor === 'currentcolor' ? s.color : s.webkitTextStrokeColor; ctx.lineWidth = s.webkitTextStrokeWidth; ctx.lineJoin = 'miter'; ctx.miterLimit = 4;
    ctx.strokeText(text, x, y);
  }
  for (const d of under) paintDecoration(d, true, f.font, text, s, x, y, dw, just || 0);
}

function paintDecoration(d: Decoration, through: boolean, font: string, text: string, s: ComputedStyle, x: number, y: number, w: number, just: number) {
  const ctx = env.ctx, th = d.thickness ?? Math.max(1, d.style === 'wavy' ? s.fontSize / 10 : Math.round(s.fontSize / 16));
  ctx.fillStyle = ctx.strokeStyle = d.color;
  if (through) { if (d.line.includes('line-through')) decorationLine(x, y - Math.round(metrics(font).xHeight / 2) - th / 2, w, th, d.style, null); return; }
  if (d.line.includes('underline')) {
    const off = d.offset ?? Math.max(1, Math.round(s.fontSize * 0.1));
    decorationLine(x, y + off, w, th, d.style, skips(font, text, s.letterSpacing, (s.wordSpacing || 0) + just, off, d.style === 'double' ? 2 * th + 1 : th));
  }
  if (d.line.includes('overline')) decorationLine(x, y - metrics(font).ascent, w, th, d.style, null);
}
/** One decoration line, broken where `gaps` (pairs of offsets) says. */
function decorationLine(x: number, y: number, w: number, th: number, style: string, gaps: number[] | null) {
  const ctx = env.ctx;
  ctx.save();
  if (gaps?.length) {
    ctx.beginPath();
    let at = -th - 4;
    for (let i = 0; i < gaps.length; i += 2) { if (gaps[i] > at) ctx.rect(x + at, y - 100, gaps[i] - at, 200); at = Math.max(at, gaps[i + 1]); }
    ctx.rect(x + at, y - 100, Math.max(0, w + th + 4 - at), 200);
    ctx.clip();
  }
  if (style === 'wavy') {
    const len = 1 + 2 * Math.round(2 * th + 0.5), cp = 0.5 + Math.round(3 * th + 0.5), my = y + th / 2 + cp / 2;
    ctx.beginPath(); ctx.rect(x, y - cp - th, w, 3 * cp + 2 * th); ctx.clip();
    ctx.lineWidth = th; ctx.beginPath(); ctx.moveTo(x - len, my);
    for (let k = x - len; k < x + w + len; k += len) ctx.bezierCurveTo(k + len / 2, my + cp, k + len / 2, my - cp, k + len, my);
    ctx.stroke();
  } else if (style === 'dotted' || style === 'dashed') {
    const dots = style === 'dotted' && th >= 3, dash = dots ? 0 : style === 'dotted' ? th : th >= 3 ? th * 2 : th * 3, gap = dots ? th * 2 : dash, end = dots ? th / 2 : 0;
    ctx.lineWidth = th; if (dots) ctx.lineCap = 'round';
    ctx.setLineDash([dash, Math.max(0, dashGap(w - 2 * end, dash, gap, false))]);
    ctx.beginPath(); ctx.moveTo(x + end, y + th / 2); ctx.lineTo(x + w - end, y + th / 2); ctx.stroke();
    ctx.setLineDash([]);
  } else {
    ctx.fillRect(x, y, w, th);
    if (style === 'double') ctx.fillRect(x, y + th + 1, w, th);
  }
  ctx.restore();
}
const skipCache = new Map<string, number[] | null>();
let skipCtx: OffscreenCanvasRenderingContext2D | null = null;
/** Where an underline stops for the letters that reach below it: the ink of the text in the rows of the line, widened by the line's
 * thickness on both sides (`text-decoration-skip-ink: auto`). */
function skips(font: string, text: string, ls: number, ws: number, off: number, th: number): number[] | null {
  if (!/[gjpqyQ,;()[\]{}|@$/\\]|[^\0-\x7f]/.test(text)) return null;
  const key = `${font}|${ls}|${ws}|${off}|${th}|${text}`;
  let g = skipCache.get(key);
  if (g !== undefined) return g;
  const k = 4, w = Math.ceil(measure(font, text, ls, ws) * k) + 8 * k, h = Math.max(1, Math.round(th * k));
  if (w > 8192) return null;
  const c = (skipCtx ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!);
  if (c.canvas.width < w) c.canvas.width = w;
  if (c.canvas.height < h) c.canvas.height = h;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h); c.setTransform(k, 0, 0, k, 4 * k, 0);
  c.font = font; c.fontKerning = 'normal'; c.letterSpacing = `${ls}px`; c.wordSpacing = `${ws}px`;
  c.fillText(text, 0, -off);
  const px = c.getImageData(0, 0, w, h).data, out: number[] = [];
  for (let i = 0; i < w; i++) {
    let ink = false;
    for (let j = 0; j < h && !ink; j++) ink = px[(j * w + i) * 4 + 3] > 40;
    if (!ink) continue;
    const a = i / k - 4 - th, b = (i + 1) / k - 4 + th;
    if (out.length && a <= out[out.length - 1]) out[out.length - 1] = b; else out.push(a, b);
  }
  g = out.length ? out : null;
  if (skipCache.size > 4000) skipCache.clear();
  skipCache.set(key, g);
  return g;
}
/** The triangle beside a summary. */
function disclosure(kind: string, X: number, Y: number, d: number, s: ComputedStyle) {
  const ctx = env.ctx;
  ctx.fillStyle = s.color;
  const p = (a: number, b: number) => [X + a * d, Y + b * d] as const;
  ctx.beginPath();
  const t = kind.endsWith('open') ? [p(0, 0.07), p(0.5, 0.93), p(1, 0.07)] : [p(0.07, 0), p(0.93, 0.5), p(0.07, 1)];
  ctx.moveTo(...t[0]); ctx.lineTo(...t[1]); ctx.lineTo(...t[2]); ctx.closePath(); ctx.fill();
}

/** `background-clip: text`: what the background of the nearest such box paints this text with, bottom layer first. */
function textBackground(tb: Box, owner: Box): { color?: string; image?: string; box: [number, number, number, number] }[] | null {
  for (let b: Box | null = tb.parent; b; b = b.parent) {
    const s = b.style;
    if (s.backgroundClip.includes('text')) {
      const fr = b.inner === 'inline' ? b.inlineFrags?.[0] : null;
      const box: [number, number, number, number] = fr ? [owner.ax + fr.x, owner.ay + fr.y, fr.w, fr.h] : [b.ax, b.ay, b.w, b.h];
      const out: { color?: string; image?: string; box: [number, number, number, number] }[] = [];
      if (!isTransparent(s.backgroundColor)) out.push({ color: s.backgroundColor, box });
      for (const im of splitComma(s.backgroundImage).reverse()) if (/gradient\(/i.test(im)) out.push({ image: im, box });
      return out.length ? out : null;
    }
    if (b.outer !== 'inline' && b.isPositioned) break;
  }
  return null;
}
/** A gradient as a fill style (an elliptical radial one becomes circular). */
function gradientStyle(img: string, x: number, y: number, w: number, h: number): CanvasGradient | string | null {
  const real = env.ctx;
  let got: CanvasGradient | string | null = null;
  const probe = {
    createLinearGradient: (a: number, b: number, c: number, d: number) => real.createLinearGradient(a, b, c, d),
    createRadialGradient: (_a: number, _b: number, r0: number, _c: number, _d: number, r1: number) => real.createRadialGradient(at[0], at[1], r0, at[0], at[1], r1),
    createConicGradient: (a: number, b: number, c: number) => real.createConicGradient(a, b, c),
    save() { /* */ }, restore() { /* */ }, scale() { /* */ }, fillRect() { /* */ },
    translate(a: number, b: number) { at = [a, b]; },
    set fillStyle(v: CanvasGradient | string) { got = v; },
  };
  let at: [number, number] = [0, 0];
  env.ctx = probe as unknown as PaintEnv['ctx'];
  try { paintGradient(img, x, y, w, h); } finally { env.ctx = real; }
  return got;
}

interface Decoration { line: string; style: string; color: string; thickness: number | null; offset: number | null }
function decorationsFor(tb: Box, owner: Box): Decoration[] {
  const out: Decoration[] = [];
  for (let b: Box | null = tb.parent; b; b = b.parent) {
    const s = b.style;
    if (s.textDecorationLine !== 'none') {
      const th = s.textDecorationThickness;
      const off = s.textUnderlineOffset;
      out.push({ line: s.textDecorationLine, style: s.textDecorationStyle, color: s.textDecorationColor, thickness: typeof th === 'number' ? th : null, offset: typeof off === 'number' ? off + Math.max(1, Math.round(s.fontSize * 0.1)) : null });
    }
    if (b === owner) {
      // continue into the owner's ancestors only for block-level propagation
      if (b.outer === 'inline' && b.inner !== 'inline') break;
    }
    if (b.inner === 'flow-root' || b.isPositioned || b.inner === 'flex' || b.inner === 'grid') break;
  }
  return out;
}

function paintMarker(m: Box) {
  const ctx = env.ctx;
  const li = m.parent!;
  const v = li.style.position === 'sticky' ? null : visibleFor(li);
  if (v && !intersects({ x0: li.ax - 200, y0: li.ay - 60, x1: li.ax + li.w + 60, y1: li.ay + li.h + 60 }, v)) return;
  const an = (m as Box & { anchor?: Box | null }).anchor;
  const bx = an ? an.ax : li.ax, by = an ? an.ay : li.ay;
  ctx.save();
  applyOps(ctx, chainOf(li));
  applyOps(ctx, contentOps(li).filter(o => o.k !== 'mat'));
  const sym = (m as Box & { symbol?: { kind: string; x: number; y: number; s: number } }).symbol;
  if (sym) {
    // pixel-snapped rect in CSS px, then an antialiased ellipse / square
    const x0 = snap(bx + sym.x), y0 = snap(by + sym.y);
    const x1 = snap(bx + sym.x + sym.s), y1 = snap(by + sym.y + sym.s);
    const w = x1 - x0, h = y1 - y0;
    ctx.fillStyle = m.style.color; ctx.strokeStyle = m.style.color; ctx.lineWidth = 1;
    if (sym.kind === 'square') ctx.fillRect(x0, y0, w, h);
    else {
      ctx.beginPath(); ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      if (sym.kind === 'disc') ctx.fill(); else { ctx.beginPath(); ctx.ellipse(x0 + w / 2, y0 + h / 2, Math.max(0, w / 2 - 0.5), Math.max(0, h / 2 - 0.5), 0, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.restore();
    return;
  }
  ctx.font = fontString(m.style); ctx.fontKerning = 'normal';
  ctx.fillStyle = m.style.color;
  ctx.letterSpacing = '0px'; ctx.wordSpacing = '0px';
  ctx.fillText(m.text, bx + m.x, snap(by + (m.baseline ?? 0)));
  ctx.restore();
}

// ---------------- replaced content ----------------

function paintReplaced(b: Box, x: number, y: number, w: number, h: number, r: number[] | null) {
  const el = b.el!;
  const ctx = env.ctx;
  const cx = x + b.bl + b.pl, cy = y + b.bt + b.pt, cw = w - bpw(b), ch = h - bph(b);
  switch (el.localName) {
    case 'img': {
      const im = el._img;
      if (!im?.bitmap) return;
      ctx.beginPath(); roundRectPath(ctx, cx, cy, cw, ch, insetRadii(r, b.bt + b.pt, b.br + b.pr, b.bb + b.pb, b.bl + b.pl)); ctx.clip();
      drawFitted(im.bitmap, im.w, im.h, cx, cy, cw, ch, b.style.objectFit, b.style.objectPosition, b);
      return;
    }
    case 'svg': paintSvg(el, b, ctx, cx, cy, cw, ch, env); return;
    case 'canvas': {
      const real = (el as CElement & { _real?: HTMLCanvasElement })._real;
      if (!real || !real.width || !real.height) return;
      ctx.beginPath(); roundRectPath(ctx, cx, cy, cw, ch, insetRadii(r, b.bt + b.pt, b.br + b.pr, b.bb + b.pb, b.bl + b.pl)); ctx.clip();
      drawFitted(real, real.width, real.height, cx, cy, cw, ch, b.style.objectFit, b.style.objectPosition, b);
      return;
    }
    case 'input': paintInput(b, cx, cy, cw, ch, x, y, w, h); return;
    case 'textarea': paintTextarea(b, cx, cy, cw, ch); return;
    case 'select': paintSelect(b, cx, cy, cw, ch); return;
    case 'progress': case 'meter': {
      if (b.style.appearance === 'none') return;
      const num = (k: string) => { const v = parseFloat(el.getAttribute(k) ?? ''); return Number.isFinite(v) ? v : null; };
      const min = el.localName === 'meter' ? num('min') ?? 0 : 0, max = Math.max(min, num('max') ?? 1), v = num('value');
      const k = Math.max(0, Math.min(1, ((v ?? 0) - min) / ((max - min) || 1)));
      if (el.localName === 'progress') { progress(ctx, cx, cy, cw, ch, v == null ? null : k, faceOf(b)); return; }
      const low = num('low') ?? min, high = num('high') ?? max, best = num('optimum') ?? (min + max) / 2, at = v ?? 0;
      const zone = (n: number) => (n < low ? 0 : n > high ? 2 : 1), far = Math.abs(zone(at) - zone(best));
      progress(ctx, cx, cy, cw, ch, k, faceOf(b), far === 0 ? '#107c10' : far === 1 ? '#ffb900' : '#d83b01');
      return;
    }
  }
}

function drawFitted(src: CanvasImageSource, iw: number, ih: number, x: number, y: number, w: number, h: number, fit: string, pos: string, b: Box) {
  const ctx = env.ctx;
  let dw = w, dh = h;
  if (fit === 'contain' || fit === 'scale-down') { const k = Math.min(w / iw, h / ih); dw = iw * k; dh = ih * k; if (fit === 'scale-down' && k > 1) { dw = iw; dh = ih; } }
  else if (fit === 'cover') { const k = Math.max(w / iw, h / ih); dw = iw * k; dh = ih * k; }
  else if (fit === 'none') { dw = iw; dh = ih; }
  const p = splitWS(pos);
  const dx = x + posVal(p[0] ?? '50%', w - dw, b.style), dy = y + posVal(p[1] ?? '50%', h - dh, b.style);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(atSize(src, dw, dh), dx, dy, dw, dh);
}
const vector = new WeakMap<object, Map<string, ImageBitmap>>();
/** An SVG image as a bitmap of the size it is shown at (its own size is only a hint); other images as they are. */
function atSize(src: CanvasImageSource, w: number, h: number): CanvasImageSource {
  if (!(src instanceof HTMLImageElement) || !/^data:image\/svg|\.svg(\?|#|$)/i.test(src.src)) return src;
  const t = env.ctx.getTransform(), W = Math.min(4096, Math.ceil(w * Math.hypot(t.a, t.b))), H = Math.min(4096, Math.ceil(h * Math.hypot(t.c, t.d)));
  if (!(W > 0 && H > 0) || (W === src.naturalWidth && H === src.naturalHeight)) return src;
  let m = vector.get(src);
  if (!m) vector.set(src, m = new Map());
  const k = `${W}x${H}`;
  let b = m.get(k);
  if (!b) {
    const c = new OffscreenCanvas(W, H);
    try { c.getContext('2d')!.drawImage(src, 0, 0, W, H); b = c.transferToImageBitmap(); } catch { return src; }
    if (m.size > 3) m.delete(m.keys().next().value!);
    m.set(k, b);
  }
  return b;
}

export function inputDisplayText(el: CElement): { text: string; placeholder: boolean } {
  const v = el.value;
  if (v === '' && el.getAttribute('placeholder')) return { text: el.getAttribute('placeholder')!, placeholder: true };
  if (el.type === 'password') return { text: '•'.repeat(v.length), placeholder: false };
  return { text: v, placeholder: false };
}

const faceOf = (b: Box): Face => ({ accent: b.style.accentColor !== 'auto' ? b.style.accentColor : '#0075ff', disabled: isDisabled(b.el!), dark: usesDark(b.style.colorScheme) });

/** A file field: a button and the names of the files. */
function paintFile(b: Box, x: number, y: number, h: number) {
  const ctx = env.ctx, s = b.style, el = b.el!, font = fontString(s), m = metrics(font);
  const label = el.hasAttribute('multiple') ? 'Choose Files' : 'Choose File', bw = Math.ceil(measure(font, label)) + 16, bh = m.ascent + m.descent + 6, f = el.files;
  const top = y + (h - bh) / 2, base = snap(top + 3 + m.ascent), dark = usesDark(s.colorScheme);
  ctx.font = font; ctx.fontKerning = 'normal'; ctx.letterSpacing = '0px'; ctx.wordSpacing = '0px';
  ctx.beginPath(); ctx.roundRect(x + 0.5, top + 0.5, bw - 1, bh - 1, 2.5); ctx.fillStyle = dark ? '#6b6b6b' : '#efefef'; ctx.fill(); ctx.strokeStyle = dark ? '#858585' : '#767676'; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = dark ? '#fff' : '#000'; ctx.fillText(label, x + 8, base);
  ctx.fillStyle = s.color; ctx.fillText(!f?.length ? 'No file chosen' : f.length > 1 ? `${f.length} files` : f[0].name, x + bw + 4, base);
}

function paintInput(b: Box, cx: number, cy: number, cw: number, ch: number, x: number, y: number, w: number, h: number) {
  const el = b.el!;
  const ctx = env.ctx;
  const s = b.style;
  const t = el.type;
  const face = faceOf(b);
  if (t === 'checkbox' || t === 'radio') {
    if (s.appearance === 'none') return;
    const sz = Math.min(w, h), ox = x + (w - sz) / 2, oy = y + (h - sz) / 2;
    if (t === 'radio') radio(ctx, ox, oy, sz, el.checked, face); else checkbox(ctx, ox, oy, sz, el.checked, el.indeterminate, face);
    return;
  }
  if (t === 'range') {
    if (s.appearance === 'none') return;
    const num = (k: string, d: number) => { const v = parseFloat(el.getAttribute(k) ?? ''); return Number.isFinite(v) ? v : d; };
    const min = num('min', 0), max = Math.max(min, num('max', 100)), v = parseFloat(el.value || String((min + max) / 2));
    slider(ctx, cx, cy, cw, ch, Math.max(0, Math.min(1, (v - min) / ((max - min) || 1))), face);
    return;
  }
  if (t === 'color') {
    ctx.fillStyle = el.value || '#000'; ctx.fillRect(cx + 3, cy + 3, cw - 6, ch - 6);
    ctx.strokeStyle = '#767676'; ctx.lineWidth = 1; ctx.strokeRect(cx + 2.5, cy + 2.5, cw - 5, ch - 5);
    return;
  }
  if (t === 'file') { paintFile(b, cx, cy, ch); return; }
  const isDate = t === 'date';
  const { text, placeholder } = isDate ? { text: dateDisplay(el.value, t).text, placeholder: false } : inputDisplayText(el);
  if (isDate && s.appearance !== 'none') paintCalendarIcon(cx + cw, cy + ch / 2, s.fontSize, s.color);
  if (isDate) { cx += 1; cw -= 1 + s.fontSize; }
  const font = fontString(s);
  const m = metrics(font);
  const lh = s.lineHeight === 'normal' ? m.ascent + m.descent + m.lineGap : lineHeightPx(s);
  const baseline = snap(cy + (ch - lh) / 2 + m.ascent + halfLeading(lh, m));
  ctx.save();
  ctx.beginPath(); ctx.rect(cx, cy - 2, cw, ch + 4); ctx.clip();
  ctx.font = font; ctx.fontKerning = 'normal';
  ctx.letterSpacing = s.letterSpacing ? `${s.letterSpacing}px` : '0px';
  ctx.wordSpacing = '0px';
  const ph = placeholder ? (b.el as CElement & { _phStyle?: { color: string } })._phStyle : null;
  const focused = env.focus === el;
  const tw = measure(font, text, s.letterSpacing);
  let shift = el.scrollX_;
  const caretX = placeholder ? 0 : measure(font, text.slice(0, el.selectionStart_), s.letterSpacing);
  if (focused) {
    if (caretX - shift > cw - 1) shift = caretX - cw + 1;
    if (caretX - shift < 0) shift = caretX;
    el.scrollX_ = Math.max(0, Math.min(shift, Math.max(0, tw - cw + 1)));
  }
  let tx = cx - el.scrollX_;
  if (s.textAlign === 'center') tx = cx + (cw - tw) / 2; else if (s.textAlign === 'right' || s.textAlign === 'end') tx = cx + cw - tw;
  // selection
  if (focused && !placeholder && el.selectionEnd_ > el.selectionStart_) {
    const a = measure(font, text.slice(0, el.selectionStart_), s.letterSpacing), bb = measure(font, text.slice(0, el.selectionEnd_), s.letterSpacing);
    ctx.fillStyle = 'rgba(0, 117, 255, 0.3)';
    ctx.fillRect(tx + a, cy + (ch - lh) / 2, bb - a, lh);
  }
  ctx.fillStyle = placeholder ? (ph?.color ?? 'rgb(117,117,117)') : s.color;
  ctx.fillText(text, tx, baseline);
  if (focused && env.caretOn && el.selectionStart_ === el.selectionEnd_) {
    ctx.fillStyle = s.caretColor !== 'auto' ? s.caretColor : s.color;
    ctx.fillRect(Math.round((tx + (placeholder ? 0 : caretX)) * env.dpr) / env.dpr, baseline - m.ascent, 1, m.ascent + m.descent);
  }
  ctx.restore();
}

const CALENDAR_ICON = new RecPath('M3 4h4V1h2v3h6V1h2v3h4v18H3zM5 9v11h14V9z');
/** The sign at the end of a date field: 0.76em by 0.87em, 0.17em from the edge of the content box. */
function paintCalendarIcon(right: number, midY: number, fs: number, color: string) {
  const ctx = env.ctx;
  const w = fs * 0.76, h = fs * 0.87;
  ctx.save();
  ctx.translate(right - fs * 0.17 - w, midY - 0.5 - h / 2);
  ctx.scale(w / 20, h / 22);
  ctx.translate(-2, -1);
  ctx.fillStyle = color;
  ctx.fill(CALENDAR_ICON);
  ctx.restore();
}

export function wrapTextareaLines(text: string, font: string, ls: number, width: number): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let start = 0;
  for (const para of text.split('\n')) {
    if (!para) { out.push({ text: '', start }); start += 1; continue; }
    let i = 0;
    while (i < para.length) {
      let j = i; let lastSpace = -1;
      while (j < para.length && measure(font, para.slice(i, j + 1), ls) <= width) { if (para[j] === ' ') lastSpace = j; j++; }
      if (j < para.length) { if (lastSpace >= i) j = lastSpace + 1; else if (j === i) j = i + 1; }
      out.push({ text: para.slice(i, j), start: start + i });
      i = j;
    }
    start += para.length + 1;
  }
  return out;
}

function paintTextarea(b: Box, cx: number, cy: number, cw: number, _ch: number) {
  const el = b.el!;
  const ctx = env.ctx;
  const s = b.style;
  const font = fontString(s);
  const m = metrics(font);
  const lh = s.lineHeight === 'normal' ? m.ascent + m.descent + m.lineGap : lineHeightPx(s);
  const v = el.value;
  const placeholder = !v && !!el.getAttribute('placeholder');
  const text = placeholder ? el.getAttribute('placeholder')! : v;
  const lines = wrapTextareaLines(text, font, s.letterSpacing, cw);
  ctx.save();
  ctx.beginPath(); ctx.rect(b.ax + b.bl, b.ay + b.bt, b.w - b.bl - b.br, b.h - b.bt - b.bb); ctx.clip();
  ctx.font = font; ctx.fontKerning = 'normal'; ctx.letterSpacing = s.letterSpacing ? `${s.letterSpacing}px` : '0px'; ctx.wordSpacing = '0px';
  const ph = (b.el as CElement & { _phStyle?: { color: string } })._phStyle;
  ctx.fillStyle = placeholder ? (ph?.color ?? 'rgb(117,117,117)') : s.color;
  const half = halfLeading(lh, m);
  const top = cy - el.scrollY_;
  lines.forEach((l, i) => ctx.fillText(l.text, cx, snap(top + i * lh + half + m.ascent)));
  const focused = env.focus === el;
  if (focused && !placeholder && el.selectionEnd_ > el.selectionStart_) {
    ctx.fillStyle = 'rgba(0, 117, 255, 0.3)';
    lines.forEach((l, i) => {
      const a = Math.max(el.selectionStart_, l.start), e = Math.min(el.selectionEnd_, l.start + l.text.length);
      if (e > a) ctx.fillRect(cx + measure(font, l.text.slice(0, a - l.start), s.letterSpacing), top + i * lh, measure(font, l.text.slice(a - l.start, e - l.start), s.letterSpacing), lh);
    });
  }
  if (focused && env.caretOn && el.selectionStart_ === el.selectionEnd_) {
    const pos = placeholder ? 0 : el.selectionStart_;
    let li = lines.findIndex((l, i) => pos >= l.start && (pos <= l.start + l.text.length) && (i === lines.length - 1 || pos < lines[i + 1].start));
    if (li < 0) li = lines.length - 1;
    const l = lines[Math.max(0, li)] ?? { text: '', start: 0 };
    const x = cx + measure(font, l.text.slice(0, pos - l.start), s.letterSpacing);
    ctx.fillStyle = s.caretColor !== 'auto' ? s.caretColor : s.color;
    ctx.fillRect(Math.round(x * env.dpr) / env.dpr, top + Math.max(0, li) * lh + half, 1, m.ascent + m.descent);
  }
  ctx.restore();
  if (s.resize !== 'none') {
    // the grip in the corner
    const R = snap(b.ax + b.w - b.br), B = snap(b.ay + b.h - b.bb), one = (k: number, n: number) => { for (let i = 0; i < n; i++) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(R - 3 - i, B - k + i, 1, 1); } };
    one(9, 7); one(5, 3);
  }
}

function paintSelect(b: Box, cx: number, cy: number, cw: number, ch: number) {
  const el = b.el!;
  const ctx = env.ctx;
  const s = b.style;
  const opt = el.options[el.selectedIndex];
  const text = opt ? opt.textContent.replace(/\s+/g, ' ').trim() : '';
  const font = fontString(s);
  const m = metrics(font);
  ctx.save();
  ctx.beginPath(); ctx.rect(cx, cy, cw, ch); ctx.clip();
  ctx.font = font; ctx.fontKerning = 'normal'; ctx.letterSpacing = s.letterSpacing ? `${s.letterSpacing}px` : '0px'; ctx.wordSpacing = '0px';
  ctx.fillStyle = s.color;
  const baseline = snap(cy + (ch - (m.ascent + m.descent)) / 2 + m.ascent);
  ctx.fillText(text, cx + (s.appearance === 'none' ? 0 : 4), baseline);
  ctx.restore();
  if (s.appearance !== 'none') chevron(ctx, snap(b.ax + b.w) - b.br - 3.5, cy + ch / 2, s.color);
}

export { matchState };
