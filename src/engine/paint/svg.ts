// SVG painting onto the 2D canvas.

import type { Box } from '../layout/box';
import { CElement, ELEMENT_NODE, TEXT_NODE, CText, cdoc } from '../dom';
import type { ComputedStyle } from '../css/computed';
import { resolveLen, parseAngle, rootEm } from '../css/values';
import { parseColor, rgbaString } from './color';
import { pathBox, vertices, type Vertex } from './path';
import type { PaintEnv } from './paint';
import { RecPath, newCanvas } from '../raster/record';

type Ctx = PaintEnv['ctx'];

function num(el: CElement, name: string, basis = 0, d = 0): number {
  const v = el.getAttribute(name);
  if (v == null || v === '') {
    // geometry properties may also come from CSS (cx, cy, r, x, y, width, height)
    return d;
  }
  const t = v.trim();
  if (t.endsWith('%')) return (parseFloat(t) / 100) * basis;
  const n = parseFloat(t);
  if (!Number.isFinite(n)) return d;
  return t.endsWith('em') ? n * (t.endsWith('rem') ? rootEm.px : el.computed?.fontSize ?? 16) : t.endsWith('ex') ? n * (el.computed?.fontSize ?? 16) / 2 : n;
}

export function viewBoxOf(el: CElement): [number, number, number, number] | null {
  const vb = el.getAttribute('viewBox');
  if (!vb) return null;
  const p = vb.trim().split(/[\s,]+/).map(Number);
  if (p.length !== 4 || p.some(v => !Number.isFinite(v)) || p[2] <= 0 || p[3] <= 0) return null;
  return p as [number, number, number, number];
}

export function viewBoxMatrix(el: CElement, w: number, h: number): DOMMatrix {
  const vb = viewBoxOf(el);
  let m = new DOMMatrix();
  if (!vb) return m;
  const par = (el.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet').trim().split(/\s+/);
  const align = par[0];
  const slice = par[1] === 'slice';
  let sx = w / vb[2], sy = h / vb[3];
  if (align !== 'none') {
    const s = slice ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = s;
  }
  let tx = -vb[0] * sx, ty = -vb[1] * sy;
  if (align !== 'none') {
    const fw = w - vb[2] * sx, fh = h - vb[3] * sy;
    if (align.includes('xMid')) tx += fw / 2; else if (align.includes('xMax')) tx += fw;
    if (align.includes('YMid')) ty += fh / 2; else if (align.includes('YMax')) ty += fh;
  }
  m = m.translate(tx, ty).scale(sx, sy);
  return m;
}

export function parseSvgTransform(t: string | null): DOMMatrix | null {
  if (!t) return null;
  let m = new DOMMatrix();
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r: RegExpExecArray | null;
  let any = false;
  while ((r = re.exec(t))) {
    any = true;
    const a = r[2].trim().split(/[\s,]+/).map(v => parseFloat(v));
    switch (r[1]) {
      case 'matrix': m = m.multiply(new DOMMatrix([a[0], a[1], a[2], a[3], a[4], a[5]])); break;
      case 'translate': m = m.translate(a[0] || 0, a[1] || 0); break;
      case 'scale': m = m.scale(a[0], a.length > 1 ? a[1] : a[0]); break;
      case 'rotate': if (a.length >= 3) m = m.translate(a[1], a[2]).rotate(a[0]).translate(-a[1], -a[2]); else m = m.rotate(a[0]); break;
      case 'skewX': m = m.skewX(a[0]); break;
      case 'skewY': m = m.skewY(a[0]); break;
    }
  }
  return any ? m : null;
}

/** CSS transform on an SVG element (transform-box: view-box default; origin 0 0). */
function cssTransform(el: CElement, cs: ComputedStyle): DOMMatrix | null {
  if (cs.transform === 'none' && cs.rotate === 'none' && cs.scale === 'none' && cs.translate === 'none') return null;
  let m = new DOMMatrix();
  // transform-origin for SVG elements defaults to 0 0 (view box)
  const o = cs.transformOrigin.split(/\s+/);
  let ox = 0, oy = 0;
  const box = (cs as ComputedStyle & { transformBox?: string }).transformBox;
  let bb: { x: number; y: number; w: number; h: number } | null = null;
  if (box === 'fill-box' || box === 'border-box') bb = bboxOf(el);
  const pos = (v: string | undefined, base: number, size: number) => {
    if (!v) return base + size / 2;
    if (v === 'left' || v === 'top') return base; if (v === 'right' || v === 'bottom') return base + size; if (v === 'center') return base + size / 2;
    if (v.endsWith('%')) return base + (parseFloat(v) / 100) * size;
    return base + parseFloat(v);
  };
  if (bb) { ox = pos(o[0], bb.x, bb.w); oy = pos(o[1], bb.y, bb.h); }
  else if (o[0] && !o[0].endsWith('%')) { ox = pos(o[0], 0, 0); oy = pos(o[1] ?? '0', 0, 0); }
  m = m.translate(ox, oy);
  if (cs.translate !== 'none') { const p = cs.translate.split(/\s+/); m = m.translate(parseFloat(p[0]) || 0, parseFloat(p[1] ?? '0') || 0); }
  if (cs.rotate !== 'none') m = m.rotate(parseAngle(cs.rotate) ?? 0);
  if (cs.scale !== 'none') { const p = cs.scale.split(/\s+/).map(Number); m = m.scale(p[0], p[1] ?? p[0]); }
  if (cs.transform !== 'none') {
    const re = /([a-zA-Z0-9]+)\(([^)]*)\)/g; let r: RegExpExecArray | null;
    while ((r = re.exec(cs.transform))) {
      const a = r[2].split(/\s*,\s*|\s+/).filter(Boolean);
      const n = (s: string | undefined) => (s ? parseFloat(s) : 0);
      switch (r[1].toLowerCase()) {
        case 'translate': m = m.translate(n(a[0]), n(a[1])); break;
        case 'translatex': m = m.translate(n(a[0]), 0); break;
        case 'translatey': m = m.translate(0, n(a[0])); break;
        case 'rotate': m = m.rotate(parseAngle(a[0]) ?? 0); break;
        case 'scale': m = m.scale(parseFloat(a[0]), parseFloat(a[1] ?? a[0])); break;
        case 'matrix': { const v = a.map(Number); m = m.multiply(new DOMMatrix([v[0], v[1], v[2], v[3], v[4], v[5]])); break; }
      }
    }
  }
  m = m.translate(-ox, -oy);
  return m;
}

const pathCache = new Map<string, Path2D>();
function pathFor(d: string): Path2D {
  let p = pathCache.get(d);
  if (!p) { p = new RecPath(d); if (pathCache.size > 5000) pathCache.clear(); pathCache.set(d, p); }
  return p;
}

export function shapePath(el: CElement, vw: number, vh: number): Path2D | null {
  const diag = Math.sqrt((vw * vw + vh * vh) / 2);
  switch (el.localName) {
    case 'path': { const d = el.getAttribute('d') ?? (el.computed as ComputedStyle & { d?: string })?.d; if (!d || d === 'none') return null; return pathFor(d.replace(/^path\(["']?|["']?\)$/g, '')); }
    case 'circle': {
      const p = new RecPath();
      const r = num(el, 'r', diag, 0); if (r <= 0) return null;
      p.arc(num(el, 'cx', vw), num(el, 'cy', vh), r, 0, Math.PI * 2);
      return p;
    }
    case 'ellipse': {
      const p = new RecPath();
      let rx = num(el, 'rx', vw, NaN), ry = num(el, 'ry', vh, NaN);
      if (Number.isNaN(rx)) rx = ry; if (Number.isNaN(ry)) ry = rx;
      if (!(rx > 0) || !(ry > 0)) return null;
      p.ellipse(num(el, 'cx', vw), num(el, 'cy', vh), rx, ry, 0, 0, Math.PI * 2);
      return p;
    }
    case 'rect': {
      const x = num(el, 'x', vw), y = num(el, 'y', vh), w = num(el, 'width', vw), h = num(el, 'height', vh);
      if (w <= 0 || h <= 0) return null;
      let rx = num(el, 'rx', vw, NaN), ry = num(el, 'ry', vh, NaN);
      if (Number.isNaN(rx)) rx = Number.isNaN(ry) ? 0 : ry; if (Number.isNaN(ry)) ry = rx;
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      const p = new RecPath();
      if (rx > 0 && ry > 0) {
        p.moveTo(x + rx, y); p.lineTo(x + w - rx, y); p.ellipse(x + w - rx, y + ry, rx, ry, 0, -Math.PI / 2, 0);
        p.lineTo(x + w, y + h - ry); p.ellipse(x + w - rx, y + h - ry, rx, ry, 0, 0, Math.PI / 2);
        p.lineTo(x + rx, y + h); p.ellipse(x + rx, y + h - ry, rx, ry, 0, Math.PI / 2, Math.PI);
        p.lineTo(x, y + ry); p.ellipse(x + rx, y + ry, rx, ry, 0, Math.PI, Math.PI * 1.5);
        p.closePath();
      } else p.rect(x, y, w, h);
      return p;
    }
    case 'line': {
      const p = new RecPath();
      p.moveTo(num(el, 'x1', vw), num(el, 'y1', vh)); p.lineTo(num(el, 'x2', vw), num(el, 'y2', vh));
      return p;
    }
    case 'polyline': case 'polygon': {
      const pts = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number).filter(v => Number.isFinite(v));
      if (pts.length < 2) return null;
      const p = new RecPath();
      p.moveTo(pts[0], pts[1]);
      for (let i = 2; i + 1 < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
      if (el.localName === 'polygon') p.closePath();
      return p;
    }
  }
  return null;
}

export interface Bounds { x: number; y: number; w: number; h: number }
let ruler: Ctx | null = null;
const measuring = () => (ruler ??= document.createElement('canvas').getContext('2d')! as unknown as Ctx);

/** The box around what an element draws, in its own coordinates (before its transform); with the lines around shapes, or without. */
export function bboxOf(el: CElement, vw = 0, vh = 0, lines = false): Bounds {
  const cs = el.computed;
  let b: Bounds = { x: 0, y: 0, w: 0, h: 0 };
  switch (el.localName) {
    case 'circle': { const r = num(el, 'r', Math.hypot(vw, vh) / Math.SQRT2), cx = num(el, 'cx', vw), cy = num(el, 'cy', vh); b = { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r }; break; }
    case 'ellipse': { const rx = num(el, 'rx', vw), ry = num(el, 'ry', vh, rx), cx = num(el, 'cx', vw), cy = num(el, 'cy', vh); b = { x: cx - rx, y: cy - ry, w: 2 * rx, h: 2 * ry }; break; }
    case 'rect': case 'foreignObject': b = { x: num(el, 'x', vw), y: num(el, 'y', vh), w: num(el, 'width', vw), h: num(el, 'height', vh) }; break;
    case 'image': b = { x: num(el, 'x', vw), y: num(el, 'y', vh), w: num(el, 'width', vw), h: num(el, 'height', vh) }; return b;
    case 'line': { const x1 = num(el, 'x1', vw), y1 = num(el, 'y1', vh), x2 = num(el, 'x2', vw), y2 = num(el, 'y2', vh); b = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }; break; }
    case 'polyline': case 'polygon': b = pathBox(`M${el.getAttribute('points') ?? ''}`); break;
    case 'path': b = pathBox(el.getAttribute('d') ?? ''); break;
    case 'text': case 'tspan': {
      let text = el;
      while (text.localName !== 'text' && text.parentNode) text = text.parentNode;
      if (text.localName !== 'text' || !text.computed) return b;
      const ctx = measuring(), parts: Bounds[] = [];
      for (const { r, x, y, w } of placeText(ctx, text, null, vw, vh)) {
        if (!r.text || !el.contains(r.el)) continue;
        setFont(ctx, r);
        const m = ctx.measureText(r.text);
        parts.push({ x, y: y - m.fontBoundingBoxAscent, w, h: m.fontBoundingBoxAscent + m.fontBoundingBoxDescent });
      }
      return around(parts);
    }
    case 'use': {
      const t = hrefOf(el);
      if (!t || t.contains(el)) return b;
      b = t.localName === 'symbol' ? { x: 0, y: 0, w: num(el, 'width', vw, vw), h: num(el, 'height', vh, vh) } : moved(bboxOf(t, vw, vh, lines), ownMatrix(t));
      return { ...b, x: b.x + num(el, 'x', vw), y: b.y + num(el, 'y', vh) };
    }
    case 'g': case 'svg': case 'a': case 'switch': case 'symbol': case 'marker': case 'clipPath': case 'mask': case 'defs': case 'pattern':
      return around(childElements(el).filter(c => c.computed && c.computed.display !== 'none' && !HIDDEN.has(c.localName))
        .map(c => moved(bboxOf(c, vw, vh, lines), c.localName === 'svg' ? innerMatrix(c, vw, vh) : ownMatrix(c))).filter(c => c.w || c.h));
    default: return b;
  }
  if (lines && cs && cs.stroke !== 'none') { const k = strokeWidthOf(cs, vw, vh) / 2; b = { x: b.x - k, y: b.y - k, w: b.w + 2 * k, h: b.h + 2 * k }; }
  return b;
}
function around(list: Bounds[]): Bounds {
  if (!list.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...list.map(b => b.x)), y = Math.min(...list.map(b => b.y));
  return { x, y, w: Math.max(...list.map(b => b.x + b.w)) - x, h: Math.max(...list.map(b => b.y + b.h)) - y };
}
/** The transform of an element itself. */
function ownMatrix(el: CElement): DOMMatrix | null {
  return (el.computed && cssTransform(el, el.computed)) ?? parseSvgTransform(el.getAttribute('transform'));
}
/** From what an inner <svg> holds to what is around it. */
function innerMatrix(el: CElement, vw: number, vh: number): DOMMatrix {
  const at = new DOMMatrix().translate(num(el, 'x', vw), num(el, 'y', vh));
  return at.multiply(viewBoxMatrix(el, num(el, 'width', vw, vw), num(el, 'height', vh, vh)));
}
/** From an element's coordinates to the pixels of the outer <svg>'s content box, which is w × h; with the size its percentages refer to. */
export function matrixIn(el: CElement, root: CElement, w: number, h: number): { m: DOMMatrix; vw: number; vh: number } {
  const path: CElement[] = [];
  for (let n: CElement | null = el; n && n !== root; n = n.parentNode) path.unshift(n);
  let m = viewBoxMatrix(root, w, h), vb = viewBoxOf(root), vw = vb ? vb[2] : w, vh = vb ? vb[3] : h;
  for (const n of path) {
    const own = ownMatrix(n);
    if (own) m = m.multiply(own);
    if (n.localName === 'svg') {
      m = m.multiply(innerMatrix(n, vw, vh)); vb = viewBoxOf(n);
      if (n !== el) [vw, vh] = vb ? [vb[2], vb[3]] : [num(n, 'width', vw, vw), num(n, 'height', vh, vh)];
    }
  }
  return { m, vw, vh };
}
/** The box an element covers inside the outer <svg>'s content box, in pixels. */
export function rectIn(el: CElement, root: CElement, w: number, h: number): Bounds {
  const { m, vw, vh } = matrixIn(el, root, w, h);
  if (HIDDEN.has(el.localName) || el.localName === 'stop') return { x: NaN, y: NaN, w: 0, h: 0 };
  return moved(bboxOf(el, vw, vh), m);
}

function moved(b: { x: number; y: number; w: number; h: number }, m: DOMMatrix | null) {
  if (!m) return b;
  const p = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => m.transformPoint({ x: b.x + i * b.w, y: b.y + j * b.h })), xs = p.map(q => q.x), ys = p.map(q => q.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function findById(id: string): CElement | null {
  return cdoc.getElementById(id);
}

const urlId = (v: string | null | undefined): string | null => /url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(v ?? '')?.[1] ?? null;

/** What a shape is filled or stroked with: a colour, a gradient (in the coordinates of `m`, if given) or a pattern. */
interface Paint { style?: string | CanvasGradient; m?: DOMMatrix; pattern?: CElement }
/** While a mask's content is painted: colours become their brightness, as opacity. */
let masking = false;
const solid = (r: number, g: number, b: number, a: number) => rgbaString(masking ? [1, 1, 1, a * (0.2125 * r + 0.7154 * g + 0.0721 * b)] : [r, g, b, a]);

function paintServer(ctx: Ctx, value: string, el: CElement, cs: ComputedStyle, opacity: number): Paint | null {
  if (!value || value === 'none') return null;
  const m = /^url\(\s*["']?#([^"')]+)["']?\s*\)\s*(.*)$/.exec(value);
  if (m) {
    const g = findById(m[1]);
    if (!g) return m[2] ? paintServer(ctx, m[2], el, cs, opacity) : null;
    if (g.localName === 'pattern') return { pattern: g };
    return gradientFor(ctx, g, el, opacity);
  }
  let v = value;
  if (/^currentcolor$/i.test(v)) v = cs.color;
  if (/^context-(fill|stroke)$/.test(v)) return null;
  const c = parseColor(v);
  if (!c) return null;
  return { style: solid(c[0], c[1], c[2], c[3] * opacity) };
}

/** The element an `href` points to, for gradients and patterns that take what they lack from another. */
function hrefOf(g: CElement): CElement | null {
  const href = g.getAttribute('href') ?? g.getAttribute('xlink:href');
  return href?.startsWith('#') ? findById(href.slice(1)) : null;
}
function attrOf(g: CElement, name: string, depth = 0): string | null {
  const v = g.getAttribute(name);
  if (v != null) return v;
  const r = depth < 8 ? hrefOf(g) : null;
  return r && r !== g ? attrOf(r, name, depth + 1) : null;
}
const childElements = (g: CElement) => g.childNodes.filter(c => c.nodeType === ELEMENT_NODE) as CElement[];
function collectStops(g: CElement, depth = 0): CElement[] {
  const stops = childElements(g).filter(c => c.localName === 'stop');
  if (stops.length || depth > 8) return stops;
  const r = hrefOf(g);
  return r ? collectStops(r, depth + 1) : [];
}

function gradientFor(ctx: Ctx, g: CElement, el: CElement, opacity: number): Paint | null {
  const obb = attrOf(g, 'gradientUnits') !== 'userSpaceOnUse', bb = bboxOf(el);
  if (obb && (!bb.w || !bb.h)) return null;
  const at = (name: string, d: string) => { const v = attrOf(g, name) ?? d; return v.trim().endsWith('%') ? parseFloat(v) / 100 : parseFloat(v); };
  let grad: CanvasGradient;
  if (g.localName === 'linearGradient') grad = ctx.createLinearGradient(at('x1', '0'), at('y1', '0'), at('x2', '1'), at('y2', '0'));
  else if (g.localName === 'radialGradient') {
    const cx = at('cx', '0.5'), cy = at('cy', '0.5'), r = at('r', '0.5');
    grad = ctx.createRadialGradient(attrOf(g, 'fx') != null ? at('fx', '0.5') : cx, attrOf(g, 'fy') != null ? at('fy', '0.5') : cy, at('fr', '0'), cx, cy, r);
  } else return null;
  let last = 0;
  for (const s of collectStops(g)) {
    const cs = s.computed, off = s.getAttribute('offset') ?? '0';
    let o = off.endsWith('%') ? parseFloat(off) / 100 : parseFloat(off);
    if (!Number.isFinite(o)) o = 0;
    o = Math.max(last, Math.min(1, o)); last = o;
    const color = cs?.stopColor ?? s.getAttribute('stop-color') ?? 'black';
    const c = parseColor(/currentcolor/i.test(color) ? cs?.color ?? 'black' : color) ?? [0, 0, 0, 1];
    const so = Number(cs ? cs.stopOpacity : (s.getAttribute('stop-opacity') ?? '1'));
    grad.addColorStop(o, solid(c[0], c[1], c[2], c[3] * (Number.isFinite(so) ? so : 1) * opacity));
  }
  let m: DOMMatrix | undefined;
  if (obb) m = new DOMMatrix([bb.w, 0, 0, bb.h, bb.x, bb.y]);
  const t = parseSvgTransform(attrOf(g, 'gradientTransform'));
  if (t) m = m ? m.multiply(t) : t;
  return { style: grad, m };
}

/** Fill a path with a pattern: its tile painted at every place it repeats, inside the path. */
function fillPattern(ctx: Ctx, g: CElement, p: Path2D, rule: CanvasFillRule, el: CElement, vw: number, vh: number, opacity: number, env: PaintEnv) {
  const bb = bboxOf(el), obb = attrOf(g, 'patternUnits') !== 'userSpaceOnUse', len = (n: string, size: number) => {
    const v = attrOf(g, n) ?? '0', k = v.trim().endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
    return !Number.isFinite(k) ? 0 : obb ? k * size : v.trim().endsWith('%') ? k * (n === 'x' || n === 'width' ? vw : vh) : k;
  };
  const w = len('width', bb.w), h = len('height', bb.h);
  if (!(w > 0) || !(h > 0)) return;
  const x0 = len('x', bb.w) + (obb ? bb.x : 0), y0 = len('y', bb.h) + (obb ? bb.y : 0);
  let from: CElement | null = g;
  for (let i = 0; i < 8 && from && !childElements(from).length; i++) from = hrefOf(from);
  if (!from) return;
  const t = parseSvgTransform(attrOf(g, 'patternTransform')), area = t ? moved(bb, t.inverse()) : bb;
  const i0 = Math.floor((area.x - x0) / w), i1 = Math.ceil((area.x + area.w - x0) / w), j0 = Math.floor((area.y - y0) / h), j1 = Math.ceil((area.y + area.h - y0) / h);
  if ((i1 - i0) * (j1 - j0) > 4000) return;
  ctx.save();
  ctx.clip(p, rule);
  if (t) ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f);
  const vb = attrOf(g, 'viewBox') ? viewBoxMatrix(from, w, h) : null;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    ctx.save();
    ctx.translate(x0 + i * w, y0 + j * h);
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    if (vb) ctx.transform(vb.a, vb.b, vb.c, vb.d, vb.e, vb.f);
    else if (attrOf(g, 'patternContentUnits') === 'objectBoundingBox') ctx.scale(bb.w, bb.h);
    for (const c of childElements(from)) paintNode(ctx, c, vw, vh, opacity, env, null);
    ctx.restore();
  }
  ctx.restore();
}

/** The shapes of a `clipPath` as one path (each taken with its own fill rule only when there is one). */
export function clipPathOf(id: string, bb: { x: number; y: number; w: number; h: number }, vw: number, vh: number): { path: Path2D; rule: CanvasFillRule } | null {
  const c = findById(id);
  if (!c || c.localName !== 'clipPath') return null;
  const path = new RecPath();
  let rule: CanvasFillRule = 'nonzero';
  let m = parseSvgTransform(c.getAttribute('transform')) ?? new DOMMatrix();
  if (c.getAttribute('clipPathUnits') === 'objectBoundingBox') m = m.multiply(new DOMMatrix([bb.w, 0, 0, bb.h, bb.x, bb.y]));
  const add = (el: CElement, k: DOMMatrix) => {
    if (el.computed?.display === 'none') return;
    const t = parseSvgTransform(el.getAttribute('transform')), n = t ? k.multiply(t) : k;
    if (el.localName === 'use') { const r = hrefOf(el); if (r) add(r, n.translate(num(el, 'x', vw), num(el, 'y', vh))); return; }
    const p = shapePath(el, vw, vh);
    if (!p) return;
    if (el.getAttribute('clip-rule') === 'evenodd') rule = 'evenodd';
    path.addPath(p, n);
  };
  for (const el of childElements(c)) add(el, m);
  return { path, rule };
}

export function svgFont(cs: ComputedStyle): string {
  const fam = cs.fontFamily;
  return `${cs.fontStyle !== 'normal' ? cs.fontStyle + ' ' : ''}${cs.fontWeight} ${cs.fontSize}px ${fam}`;
}

function strokeWidthOf(cs: ComputedStyle, vw: number, vh: number): number {
  const diag = Math.sqrt((vw * vw + vh * vh) / 2);
  return resolveLen(cs.strokeWidth, diag);
}

/** Content shown through a `use` element inherits from it, not from where it is written. */
interface Used { from: ComputedStyle; base: ComputedStyle | null }
const USED_KEYS = ['fill', 'stroke', 'strokeWidth', 'color', 'fillOpacity', 'strokeOpacity', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeDashoffset', 'fillRule'] as const;
function styleIn(cs: ComputedStyle, used: Used | null): ComputedStyle {
  if (!used) return cs;
  const o = Object.create(cs) as ComputedStyle;
  for (const k of USED_KEYS) if (!used.base || cs[k] === used.base[k]) (o as unknown as Record<string, unknown>)[k] = used.from[k];
  return o;
}
const HIDDEN = new Set(['defs', 'linearGradient', 'radialGradient', 'clipPath', 'mask', 'title', 'desc', 'metadata', 'symbol', 'style', 'filter', 'pattern', 'marker', 'script']);

function paintNode(ctx: Ctx, el: CElement, vw: number, vh: number, inheritedOpacity: number, env: PaintEnv, used: Used | null) {
  if (!el.computed || el.computed.display === 'none' || HIDDEN.has(el.localName)) return;
  const cs = styleIn(el.computed, used), name = el.localName;
  const tr = parseSvgTransform(el.getAttribute('transform'));
  const ctr = cssTransform(el, cs);
  ctx.save();
  if (ctr) ctx.transform(ctr.a, ctr.b, ctr.c, ctr.d, ctr.e, ctr.f);
  else if (tr) ctx.transform(tr.a, tr.b, tr.c, tr.d, tr.e, tr.f);
  const clip = cs.clipPath !== 'none' ? urlId(cs.clipPath) : null;
  if (clip) { const c = clipPathOf(clip, bboxOf(el, vw, vh), vw, vh); if (c) ctx.clip(c.path, c.rule); }
  const mask = urlId(el.getAttribute('mask') ?? (cs.maskImage !== 'none' ? cs.maskImage : null)), m = mask ? findById(mask) : null;
  const filter = cs.filter !== 'none' && !/url\(/.test(cs.filter) ? cs.filter : null;
  const group = name === 'g' || name === 'svg' || name === 'a' || name === 'use' || name === 'switch';
  if (m?.localName === 'mask' || filter || (group && cs.opacity < 1 && !(childElements(el).length === 1 && name !== 'use'))) {
    // painted on a layer of its own first
    const layer = newCanvas(ctx, ctx.canvas.width, ctx.canvas.height), l = layer.getContext('2d')! as Ctx;
    l.setTransform(ctx.getTransform());
    paintContent(l, el, cs, vw, vh, 1, env, used);
    if (m?.localName === 'mask') {
      const mc = newCanvas(ctx, layer.width, layer.height), c = mc.getContext('2d')! as Ctx, bb = bboxOf(el, vw, vh), was = masking;
      c.setTransform(ctx.getTransform());
      if (m.getAttribute('maskContentUnits') === 'objectBoundingBox') c.transform(bb.w, 0, 0, bb.h, bb.x, bb.y);
      masking = !/mask-type\s*:\s*alpha/.test(m.getAttribute('style') ?? '') && m.getAttribute('mask-type') !== 'alpha';
      for (const k of childElements(m)) paintNode(c, k, vw, vh, 1, env, null);
      masking = was;
      l.setTransform(1, 0, 0, 1, 0, 0); l.globalCompositeOperation = 'destination-in'; l.globalAlpha = 1; l.filter = 'none'; l.drawImage(mc, 0, 0);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (filter) ctx.filter = filter.replace(/(-?[\d.]+)px/g, (_, n: string) => `${Number(n) * env.dpr}px`);
    ctx.globalAlpha *= cs.opacity * inheritedOpacity;
    ctx.drawImage(layer, 0, 0);
  } else paintContent(ctx, el, cs, vw, vh, inheritedOpacity * cs.opacity, env, used);
  ctx.restore();
}

/** An element without its own transform, clipping and opacity. */
function paintContent(ctx: Ctx, el: CElement, cs: ComputedStyle, vw: number, vh: number, opacity: number, env: PaintEnv, used: Used | null) {
  const name = el.localName;
  if (name === 'g' || name === 'svg' || name === 'a' || name === 'switch') {
    if (name === 'svg') viewport(ctx, el, num(el, 'x', vw), num(el, 'y', vh), num(el, 'width', vw, vw), num(el, 'height', vh, vh));
    for (const c of childElements(el)) paintNode(ctx, c, vw, vh, opacity, env, used);
    return;
  }
  if (name === 'use') {
    const t = hrefOf(el);
    if (!t || t.contains(el)) return;
    const from: Used = { from: cs, base: (t.parentNode as CElement | null)?.computed ?? null };
    ctx.translate(num(el, 'x', vw), num(el, 'y', vh));
    if (t.localName === 'symbol') {
      const w = num(el, 'width', vw, vw), h = num(el, 'height', vh, vh), vb = viewBoxOf(t);
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
      viewport(ctx, t, 0, 0, w, h);
      for (const c of childElements(t)) paintNode(ctx, c, vb ? vb[2] : w, vb ? vb[3] : h, opacity, env, from);
    } else paintNode(ctx, t, vw, vh, opacity, env, from);
    return;
  }
  if (cs.visibility === 'hidden') return;
  if (name === 'text') { paintText(ctx, el, vw, vh, opacity, used); return; }
  if (name === 'foreignObject') return; // (painted with the HTML boxes: see the engine)
  if (name === 'image') {
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href');
    const im = href ? env.images(href) : null;
    if (!im) return;
    const iw = (im as HTMLImageElement).naturalWidth || (im as ImageBitmap).width, ih = (im as HTMLImageElement).naturalHeight || (im as ImageBitmap).height;
    const w = num(el, 'width', vw, iw), h = num(el, 'height', vh, ih), par = el.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet';
    ctx.globalAlpha *= opacity;
    if (par.startsWith('none')) { ctx.drawImage(im, num(el, 'x', vw), num(el, 'y', vh), w, h); return; }
    const k = par.includes('slice') ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
    ctx.translate(num(el, 'x', vw), num(el, 'y', vh));
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    const f = (a: string, free: number) => (par.includes(`${a}Min`) ? 0 : par.includes(`${a}Max`) ? free : free / 2);
    ctx.drawImage(im, f('x', w - iw * k), f('Y', h - ih * k), iw * k, ih * k);
    return;
  }
  const p = shapePath(el, vw, vh);
  if (!p) return;
  const rule: CanvasFillRule = cs.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
  const fill = name === 'line' ? null : paintServer(ctx, cs.fill, el, cs, opacity * cs.fillOpacity);
  if (fill?.pattern) fillPattern(ctx, fill.pattern, p, rule, el, vw, vh, opacity * cs.fillOpacity, env);
  else if (fill) {
    if (masking) cut(ctx, () => ctx.fill(p, rule));
    ctx.fillStyle = fill.style!;
    if (fill.m) {
      // (a canvas gradient cannot be transformed: the shape is drawn in the gradient's own coordinates)
      const q = new RecPath(); q.addPath(p, fill.m.inverse());
      ctx.save(); ctx.transform(fill.m.a, fill.m.b, fill.m.c, fill.m.d, fill.m.e, fill.m.f); ctx.fill(q, rule); ctx.restore();
    } else ctx.fill(p, rule);
  }
  const sw = strokeWidthOf(cs, vw, vh);
  const stroke = sw > 0 ? paintServer(ctx, cs.stroke, el, cs, opacity * cs.strokeOpacity) : null;
  if (stroke?.style) {
    const nonScaling = (el.getAttribute('vector-effect') ?? cs.vectorEffect) === 'non-scaling-stroke';
    ctx.lineCap = cs.strokeLinecap as CanvasLineCap;
    ctx.lineJoin = (cs.strokeLinejoin === 'miter-clip' || cs.strokeLinejoin === 'arcs' ? 'miter' : cs.strokeLinejoin) as CanvasLineJoin;
    ctx.miterLimit = cs.strokeMiterlimit;
    const total = parseFloat(el.getAttribute('pathLength') ?? ''), unit = total > 0 ? lengthOf(el, vw, vh) / total : 1;
    if (cs.strokeDasharray !== 'none') {
      const arr = cs.strokeDasharray.split(/[\s,]+/).map(v => parseFloat(v) * unit).filter(v => Number.isFinite(v));
      ctx.setLineDash(arr.length % 2 ? [...arr, ...arr] : arr);
      ctx.lineDashOffset = cs.strokeDashoffset * unit;
    }
    ctx.lineWidth = sw;
    if (nonScaling) { const t = ctx.getTransform(), k = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) / env.dpr; if (k > 0) ctx.lineWidth = sw / k; }
    if (masking) cut(ctx, () => ctx.stroke(p));
    if (stroke.m) {
      // a gradient in other coordinates: painted over the area of the stroke, then kept where the stroke is
      const layer = newCanvas(ctx, ctx.canvas.width, ctx.canvas.height), l = layer.getContext('2d')! as Ctx, bb = bboxOf(el), far = sw * Math.max(2, cs.strokeMiterlimit);
      l.setTransform(ctx.getTransform());
      l.lineWidth = ctx.lineWidth; l.lineCap = ctx.lineCap; l.lineJoin = ctx.lineJoin; l.miterLimit = ctx.miterLimit; l.setLineDash(ctx.getLineDash()); l.lineDashOffset = ctx.lineDashOffset;
      l.strokeStyle = '#000'; l.stroke(p);
      l.globalCompositeOperation = 'source-in';
      const q = new RecPath(), r = new RecPath(); r.rect(bb.x - far, bb.y - far, bb.w + 2 * far, bb.h + 2 * far); q.addPath(r, stroke.m.inverse());
      l.transform(stroke.m.a, stroke.m.b, stroke.m.c, stroke.m.d, stroke.m.e, stroke.m.f);
      l.fillStyle = stroke.style; l.fill(q);
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(layer, 0, 0); ctx.restore();
    } else { ctx.strokeStyle = stroke.style; ctx.stroke(p); }
    ctx.setLineDash([]);
  }
  if (name === 'path' || name === 'line' || name === 'polyline' || name === 'polygon') paintMarkers(ctx, el, sw, vw, vh, opacity, env);
}
/** In a mask, what is painted replaces the brightness under it. */
function cut(ctx: Ctx, draw: () => void) {
  const o = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = ctx.strokeStyle = '#000'; draw(); ctx.globalCompositeOperation = o;
}
function viewport(ctx: Ctx, el: CElement, x: number, y: number, w: number, h: number) {
  ctx.translate(x, y);
  const m = viewBoxMatrix(el, w, h); ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
}
/** A real element with a shape's outline: it tells lengths and points along it. */
export function outlineOf(el: CElement): SVGGeometryElement {
  const p = document.createElementNS('http://www.w3.org/2000/svg', el.localName) as SVGGeometryElement;
  for (const k of ['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points']) { const v = el.getAttribute(k); if (v != null) p.setAttribute(k, v); }
  return p;
}
function lengthOf(el: CElement, vw: number, vh: number): number {
  try { return outlineOf(el).getTotalLength(); } catch { return Math.hypot(vw, vh); }
}

function paintMarkers(ctx: Ctx, el: CElement, sw: number, vw: number, vh: number, opacity: number, env: PaintEnv) {
  const of = (n: string) => { const id = urlId(el.getAttribute(n) ?? el.getAttribute('marker')), m = id ? findById(id) : null; return m?.localName === 'marker' ? m : null; };
  const start = of('marker-start'), mid = of('marker-mid'), end = of('marker-end');
  if (!start && !mid && !end) return;
  const v = el.localName === 'path' ? vertices(el.getAttribute('d') ?? '') : lineVertices(el, vw, vh);
  v.forEach((q, i) => {
    for (const [m, first] of [[i === 0 ? start : null, true], [i > 0 && i < v.length - 1 ? mid : null, false], [i === v.length - 1 ? end : null, false]] as [CElement | null, boolean][]) {
      if (!m) continue;
      const orient = m.getAttribute('orient') ?? '0', dir = q.in == null ? q.out ?? 0 : q.out == null ? q.in : Math.atan2(Math.sin(q.in) + Math.sin(q.out), Math.cos(q.in) + Math.cos(q.out));
      const angle = orient.startsWith('auto') ? dir + (first && orient === 'auto-start-reverse' ? Math.PI : 0) : (parseAngle(/[a-z]$/.test(orient) ? orient : `${orient}deg`) ?? 0) * Math.PI / 180;
      const w = num(m, 'markerWidth', vw, 3), h = num(m, 'markerHeight', vh, 3), vb = viewBoxMatrix(m, w, h);
      const ref = vb.transformPoint({ x: num(m, 'refX', vw), y: num(m, 'refY', vh) });
      ctx.save();
      ctx.translate(q.x, q.y); ctx.rotate(angle);
      if (m.getAttribute('markerUnits') !== 'userSpaceOnUse') ctx.scale(sw, sw);
      ctx.translate(-ref.x, -ref.y);
      if (m.getAttribute('overflow') !== 'visible' && m.computed?.overflowX !== 'visible') { ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip(); }
      ctx.transform(vb.a, vb.b, vb.c, vb.d, vb.e, vb.f);
      for (const c of childElements(m)) paintNode(ctx, c, vw, vh, opacity, env, null);
      ctx.restore();
    }
  });
}
function lineVertices(el: CElement, vw: number, vh: number): Vertex[] {
  if (el.localName === 'line') return vertices(`M${num(el, 'x1', vw)} ${num(el, 'y1', vh)}L${num(el, 'x2', vw)} ${num(el, 'y2', vh)}`);
  return vertices(`M${el.getAttribute('points') ?? ''}${el.localName === 'polygon' ? 'Z' : ''}`);
}

interface Run { text: string; el: CElement; cs: ComputedStyle; x: number | null; y: number | null; dx: number; dy: number; rotate: number }
function runsOf(el: CElement, used: Used | null, vw: number, vh: number): Run[] {
  const out: Run[] = [];
  const walk = (e: CElement, cs: ComputedStyle) => {
    let at: Pick<Run, 'x' | 'y' | 'dx' | 'dy'> | null = {
      x: e.hasAttribute('x') ? num(e, 'x', vw) : e === el ? 0 : null, y: e.hasAttribute('y') ? num(e, 'y', vh) : e === el ? 0 : null, dx: num(e, 'dx', vw), dy: num(e, 'dy', vh),
    };
    for (const c of e.childNodes) {
      if (c.nodeType === TEXT_NODE) {
        const text = cs.whiteSpaceCollapse === 'preserve' ? (c as CText).data : (c as CText).data.replace(/\s+/g, ' ');
        if (!text) continue;
        out.push({ text, el: e, cs, x: at?.x ?? null, y: at?.y ?? null, dx: at?.dx ?? 0, dy: at?.dy ?? 0, rotate: 0 }); at = null;
      } else if (c.nodeType === ELEMENT_NODE && /^(tspan|a|textPath)$/.test((c as CElement).localName)) {
        const k = c as CElement;
        if (!k.computed || k.computed.display === 'none') continue;
        const n = out.length;
        walk(k, styleIn(k.computed, used));
        // (the position of the outer element goes to the first text in it)
        if (at && out.length > n) { const r = out[n]; r.x ??= at.x; r.y ??= at.y; r.dx += at.dx; r.dy += at.dy; at = null; }
      }
    }
  };
  walk(el, styleIn(el.computed!, used));
  // spaces around line starts and ends, and doubled ones across elements, are dropped
  let space = true;
  for (const r of out) {
    if (r.cs.whiteSpaceCollapse === 'preserve') { space = false; continue; }
    if (space || r.x != null) r.text = r.text.replace(/^ /, '');
    if (r.text) space = r.text.endsWith(' ');
  }
  const l = out[out.length - 1]; if (l && l.cs.whiteSpaceCollapse !== 'preserve') l.text = l.text.replace(/ $/, '');
  return out.filter(r => r.text || r.x != null || r.y != null || r.dy || r.dx);
}

/** Where each run of a text element goes. */
function placeText(ctx: Ctx, el: CElement, used: Used | null, vw: number, vh: number): { r: Run; x: number; y: number; w: number }[] {
  const runs = runsOf(el, used, vw, vh), out: { r: Run; x: number; y: number; w: number }[] = [];
  let x = 0, y = 0;
  for (let i = 0; i < runs.length;) {
    // one stretch of text from a position to the next is anchored as a whole
    let j = i + 1;
    while (j < runs.length && runs[j].x == null) j++;
    const widths = runs.slice(i, j).map(r => { setFont(ctx, r); return r.text ? ctx.measureText(r.text).width : 0; });
    if (runs[i].x != null) x = runs[i].x!;
    const total = widths.reduce((a, b, k) => a + b + (k ? runs[i + k].dx : 0), 0), anchor = runs[i].cs.textAnchor;
    x -= anchor === 'middle' ? total / 2 : anchor === 'end' ? total : 0;
    for (let k = i; k < j; k++) {
      const r = runs[k];
      if (r.y != null) y = r.y;
      x += r.dx; y += r.dy;
      out.push({ r, x, y, w: widths[k - i] });
      x += widths[k - i];
    }
    i = j;
  }
  return out;
}
function setFont(ctx: Ctx, r: Run) {
  const c = r.cs, db = c.dominantBaseline;
  ctx.font = svgFont(c); ctx.fontKerning = 'normal'; ctx.letterSpacing = c.letterSpacing ? `${c.letterSpacing}px` : '0px'; ctx.wordSpacing = c.wordSpacing ? `${c.wordSpacing}px` : '0px';
  ctx.textAlign = 'left';
  ctx.textBaseline = db === 'middle' || db === 'central' ? 'middle' : db === 'hanging' || db === 'text-before-edge' ? 'hanging' : db === 'text-after-edge' || db === 'ideographic' ? 'ideographic' : 'alphabetic';
}

function paintText(ctx: Ctx, el: CElement, vw: number, vh: number, opacity: number, used: Used | null) {
  for (const { r, x, y } of placeText(ctx, el, used, vw, vh)) {
    const c = r.cs;
    if (!r.text || c.visibility === 'hidden') continue;
    setFont(ctx, r);
    const o = r.el === el ? opacity : opacity * c.opacity;
    const fill = paintServer(ctx, c.fill, el, c, o * c.fillOpacity), sw = strokeWidthOf(c, vw, vh);
    if (fill?.style) { ctx.fillStyle = fill.style; ctx.fillText(r.text, x, y); }
    const stroke = sw > 0 ? paintServer(ctx, c.stroke, el, c, o * c.strokeOpacity) : null;
    if (stroke?.style) { ctx.strokeStyle = stroke.style; ctx.lineWidth = sw; ctx.strokeText(r.text, x, y); }
  }
  ctx.textBaseline = 'alphabetic';
}

export function paintSvg(el: CElement, b: Box, ctx: Ctx, x: number, y: number, w: number, h: number, env: PaintEnv) {
  if (w <= 0 || h <= 0) return;
  ctx.save();
  const s = b.style;
  if (s.overflowX !== 'visible' || true) {
    // svg root clips to its viewport unless overflow: visible
    if (s.overflowX === 'hidden' || s.overflowX === 'clip' || !el.getAttribute('overflow')) {
      if (s.overflowX !== 'visible') { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); }
    }
  }
  ctx.translate(x, y);
  const m = viewBoxMatrix(el, w, h);
  ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
  const vb = viewBoxOf(el);
  const vw = vb ? vb[2] : w, vh = vb ? vb[3] : h;
  for (const c of childElements(el)) paintNode(ctx, c, vw, vh, 1, env, null);
  ctx.restore();
}

/** Hit test an svg root: returns the deepest shape element under the point (in svg-local px). */
export function hitSvg(el: CElement, px: number, py: number, w: number, h: number, ctx: Ctx): CElement | null {
  const m = viewBoxMatrix(el, w, h);
  const vb = viewBoxOf(el);
  const vw = vb ? vb[2] : w, vh = vb ? vb[3] : h;
  let hit: CElement | null = null;
  const walk = (n: CElement, mat: DOMMatrix, vw: number, vh: number) => {
    for (const e of childElements(n)) {
      const cs = e.computed, name = e.localName;
      if (!cs || cs.display === 'none' || HIDDEN.has(name)) continue;
      const own = ownMatrix(e), mm = own ? mat.multiply(own) : mat;
      if (name === 'g' || name === 'a' || name === 'switch') { walk(e, mm, vw, vh); continue; }
      if (name === 'svg') { const vb = viewBoxOf(e); walk(e, mm.multiply(innerMatrix(e, vw, vh)), vb ? vb[2] : num(e, 'width', vw, vw), vb ? vb[3] : num(e, 'height', vh, vh)); continue; }
      const pe = cs.pointerEvents as string;
      if (pe === 'none' || (cs.visibility === 'hidden' && !/^(all|fill|stroke|painted)$/.test(pe))) continue;
      const q = mm.inverse().transformPoint(new DOMPoint(px, py));
      const p = shapePath(e, vw, vh);
      if (!p) {
        if (name === 'text' || name === 'image' || name === 'use') {
          const parts = name === 'text' ? [...(e.querySelectorAll('tspan') as CElement[]).reverse(), e] : [e];
          for (const t of parts) { const b = bboxOf(t, vw, vh); if (q.x >= b.x && q.x <= b.x + b.w && q.y >= b.y && q.y <= b.y + b.h) { hit = t; break; } }
        }
        continue;
      }
      const any = pe === 'all' || pe === 'bounding-box';
      const fillOk = (any || /fill/i.test(pe) || (cs.fill !== 'none' && !/stroke/i.test(pe))) && ctx.isPointInPath(p, q.x, q.y);
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.lineWidth = Math.max(1, strokeWidthOf(cs, vw, vh));
      const strokeOk = (any || /stroke/i.test(pe) || (cs.stroke !== 'none' && !/fill/i.test(pe))) && ctx.isPointInStroke(p, q.x, q.y);
      ctx.restore();
      if (fillOk || strokeOk) hit = e;
    }
  };
  walk(el, m, vw, vh);
  return hit;
}
