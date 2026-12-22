// Recording 2D context: painting on the main thread writes drawing operations instead of pixels, and the raster worker
// turns them into pixels (raster.worker.ts), as a browser records display lists on its main thread and rasterises them
// on other threads. It keeps the state the painting code reads back (transform, alpha, font...) and answers
// measureText / isPointInPath with a real context.

import { plainFont, tabularPieces } from '../layout/text';
import { OP, SET, PROP, ROWS, type Prop, type PathArg, type GradArg } from './ops';

/** Registers image sources with the worker (set by the raster client). */
export interface ImageSink { ref(src: CanvasImageSource): number; text(font: string, t: string, letterSpacing: number): void }
let sink: ImageSink | null = null;
export function setImageSink(s: ImageSink | null) { sink = s; }

let nextId = 1;
export function newId() { return nextId++; }
/** Frame number: a layer drawn again in the same frame is referred to, not sent again. */
let recFrame = 0;
export function nextRecFrame() { recFrame++; }

/** A Path2D that also records how it was built, so it can be rebuilt in the worker. */
export class RecPath extends Path2D {
  ops: unknown[][] = [];
  constructor(d?: string | Path2D) {
    super(...((d === undefined ? [] : [d]) as []));
    if (typeof d === 'string') this.ops.push(['d', d]);
    else if (d instanceof RecPath) this.ops.push(['add', d.ops, null]);
  }
  override moveTo(x: number, y: number) { super.moveTo(x, y); this.ops.push(['moveTo', x, y]); }
  override lineTo(x: number, y: number) { super.lineTo(x, y); this.ops.push(['lineTo', x, y]); }
  override closePath() { super.closePath(); this.ops.push(['closePath']); }
  override bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number) { super.bezierCurveTo(a, b, c, d, e, f); this.ops.push(['bezierCurveTo', a, b, c, d, e, f]); }
  override quadraticCurveTo(a: number, b: number, c: number, d: number) { super.quadraticCurveTo(a, b, c, d); this.ops.push(['quadraticCurveTo', a, b, c, d]); }
  override arc(x: number, y: number, r: number, s: number, e: number, ccw?: boolean) { super.arc(x, y, r, s, e, ccw); this.ops.push(['arc', x, y, r, s, e, !!ccw]); }
  override arcTo(a: number, b: number, c: number, d: number, r: number) { super.arcTo(a, b, c, d, r); this.ops.push(['arcTo', a, b, c, d, r]); }
  override ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number, ccw?: boolean) { super.ellipse(x, y, rx, ry, rot, s, e, ccw); this.ops.push(['ellipse', x, y, rx, ry, rot, s, e, !!ccw]); }
  override rect(x: number, y: number, w: number, h: number) { super.rect(x, y, w, h); this.ops.push(['rect', x, y, w, h]); }
  override roundRect(x: number, y: number, w: number, h: number, r?: number | DOMPointInit | (number | DOMPointInit)[]) { super.roundRect(x, y, w, h, r); this.ops.push(['roundRect', x, y, w, h, plainRadii(r)]); }
  override addPath(p: Path2D, m?: DOMMatrix2DInit) {
    super.addPath(p, m);
    if (p instanceof RecPath) this.ops.push(['add', p.ops, m ? matrixArray(m) : null]);
  }
}

function plainRadii(r: number | DOMPointInit | (number | DOMPointInit)[] | undefined): unknown {
  const one = (v: number | DOMPointInit) => (typeof v === 'number' ? v : { x: v.x ?? 0, y: v.y ?? 0 });
  return r === undefined ? undefined : Array.isArray(r) ? r.map(one) : one(r);
}
function matrixArray(m: DOMMatrix2DInit): number[] {
  return [m.a ?? m.m11 ?? 1, m.b ?? m.m12 ?? 0, m.c ?? m.m21 ?? 0, m.d ?? m.m22 ?? 1, m.e ?? m.m41 ?? 0, m.f ?? m.m42 ?? 0];
}

class RecGradient {
  arg: GradArg;
  constructor(g: GradArg['g'], a: number[]) { this.arg = { g, a, s: [] }; }
  addColorStop(o: number, c: string) { this.arg.s.push([o, c]); }
}

/** An offscreen canvas recorded instead of drawn: a layer, or the surface a context paints. */
export class RecCanvas {
  id = newId();
  width: number; height: number;
  /** Drawn from more than once after it is painted. */
  keep = false;
  /** The surface being painted (drawn from, it is read as it is at that point). */
  target: boolean;
  opts: CanvasRenderingContext2DSettings | undefined;
  private ctx_: RecCtx | null = null;
  /** The operation count when this layer was last sent, and in which frame. */
  sentAt = -1; sentIn = -1;
  constructor(w: number, h: number, target = false) { this.width = w; this.height = h; this.target = target; }
  getContext(_kind: '2d', opts?: CanvasRenderingContext2DSettings): RecCtx {
    if (!this.ctx_) { this.ctx_ = new RecCtx(this); this.opts = opts; }
    return this.ctx_;
  }
  get ctx() { return this.getContext('2d'); }
}

/** A new canvas for a layer drawn into `like`: recorded when `like` records. */
export function newCanvas(like: unknown, w: number, h: number): OffscreenCanvas {
  if (like instanceof RecCtx) return new RecCanvas(w, h) as unknown as OffscreenCanvas;
  return new OffscreenCanvas(w, h);
}
export function isRecCanvas(c: unknown): c is RecCanvas { return c instanceof RecCanvas; }

const DEFAULTS: Record<Prop, unknown> = {
  fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, globalCompositeOperation: 'source-over', filter: 'none',
  lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', miterLimit: 10, lineDashOffset: 0, shadowBlur: 0,
  shadowColor: 'rgba(0, 0, 0, 0)', shadowOffsetX: 0, shadowOffsetY: 0, font: '10px sans-serif', textAlign: 'start',
  textBaseline: 'alphabetic', direction: 'inherit', letterSpacing: '0px', wordSpacing: '0px', fontKerning: 'auto',
  fontStretch: 'normal', fontVariantCaps: 'normal', textRendering: 'auto', imageSmoothingEnabled: true,
  imageSmoothingQuality: 'low',
};
const TEXT_PROPS: Prop[] = ['font', 'letterSpacing', 'wordSpacing', 'fontKerning', 'fontStretch', 'fontVariantCaps', 'textRendering', 'direction', 'textAlign', 'textBaseline'];

interface State { p: Record<Prop, unknown>; t: number[]; dash: number[] }

let scratch: OffscreenCanvasRenderingContext2D | null = null;
function real(): OffscreenCanvasRenderingContext2D {
  return (scratch ??= new OffscreenCanvas(1, 1).getContext('2d')!);
}

export class RecCtx {
  readonly canvas: RecCanvas;
  /** Start a group that draws only between two rows of the surface (device px, see ROWS): returns what `endRows` takes. */
  /** Vertical scale and offset of the current transform, when that is all it is. */
  offset(): [number, number] | null { const t = this.st.t; return t[1] === 0 && t[2] === 0 ? [t[3], t[5]] : null; }
  rows(y0: number, y1: number): number { this.ops.push(ROWS, 3, Math.floor(y0), Math.ceil(y1), 0); return this.ops.length; }
  endRows(at: number) { this.ops[at - 1] = this.ops.length - at; }
  /** Something recorded reads what is already painted (a backdrop). */
  readsTarget = false;
  /** Anything drawn since the recording started. */
  drew = false;
  ops: unknown[] = [];
  private st: State = { p: { ...DEFAULTS }, t: [1, 0, 0, 1, 0, 0], dash: [] };
  private stack: State[] = [];
  constructor(c: RecCanvas) { this.canvas = c; }

  /** Forget the state (a resized canvas starts afresh). */
  resetState() { this.st = { p: { ...DEFAULTS }, t: [1, 0, 0, 1, 0, 0], dash: [] }; this.stack = []; }
  /** A context for a recording that several surfaces share. */
  static shared(): RecCtx { return new RecCanvas(1, 1, true).getContext('2d'); }
  /** Take the recorded operations. */
  take(): unknown[] { const o = this.ops; this.ops = []; this.readsTarget = false; this.drew = false; return o; }

  private op(code: number, args: unknown[]) { this.ops.push(code, args.length, ...args); }

  // ---- state ----
  save() { this.stack.push({ p: { ...this.st.p }, t: this.st.t.slice(), dash: this.st.dash }); this.op(OP.save, []); }
  restore() { const s = this.stack.pop(); if (s) this.st = s; this.op(OP.restore, []); }
  private mul(a: number, b: number, c: number, d: number, e: number, f: number) {
    const t = this.st.t;
    this.st.t = [t[0] * a + t[2] * b, t[1] * a + t[3] * b, t[0] * c + t[2] * d, t[1] * c + t[3] * d, t[0] * e + t[2] * f + t[4], t[1] * e + t[3] * f + t[5]];
  }
  setTransform(a?: number | DOMMatrix2DInit, b?: number, c?: number, d?: number, e?: number, f?: number) {
    const m = typeof a === 'number' ? [a, b!, c!, d!, e!, f!] : a ? matrixArray(a) : [1, 0, 0, 1, 0, 0];
    if (!m.every(Number.isFinite)) return;
    this.st.t = m; this.op(OP.setTransform, m);
  }
  resetTransform() { this.st.t = [1, 0, 0, 1, 0, 0]; this.op(OP.resetTransform, []); }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    if (![a, b, c, d, e, f].every(Number.isFinite)) return;
    this.mul(a, b, c, d, e, f); this.op(OP.transform, [a, b, c, d, e, f]);
  }
  translate(x: number, y: number) { if (!Number.isFinite(x) || !Number.isFinite(y)) return; this.mul(1, 0, 0, 1, x, y); this.op(OP.translate, [x, y]); }
  scale(x: number, y: number) { if (!Number.isFinite(x) || !Number.isFinite(y)) return; this.mul(x, 0, 0, y, 0, 0); this.op(OP.scale, [x, y]); }
  rotate(r: number) { if (!Number.isFinite(r)) return; const c = Math.cos(r), s = Math.sin(r); this.mul(c, s, -s, c, 0, 0); this.op(OP.rotate, [r]); }
  getTransform(): DOMMatrix { return new DOMMatrix(this.st.t); }
  setLineDash(seg: number[]) { if (!seg.every(v => Number.isFinite(v) && v >= 0)) return; this.st.dash = seg.length % 2 ? [...seg, ...seg] : seg.slice(); this.op(OP.setLineDash, [seg.slice()]); }
  getLineDash() { return this.st.dash.slice(); }

  // ---- paths ----
  beginPath() { this.op(OP.beginPath, []); }
  closePath() { this.op(OP.closePath, []); }
  moveTo(x: number, y: number) { this.op(OP.moveTo, [x, y]); }
  lineTo(x: number, y: number) { this.op(OP.lineTo, [x, y]); }
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number) { this.op(OP.bezierCurveTo, [a, b, c, d, e, f]); }
  quadraticCurveTo(a: number, b: number, c: number, d: number) { this.op(OP.quadraticCurveTo, [a, b, c, d]); }
  arc(x: number, y: number, r: number, s: number, e: number, ccw?: boolean) { this.op(OP.arc, [x, y, r, s, e, !!ccw]); }
  arcTo(a: number, b: number, c: number, d: number, r: number) { this.op(OP.arcTo, [a, b, c, d, r]); }
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number, ccw?: boolean) { this.op(OP.ellipse, [x, y, rx, ry, rot, s, e, !!ccw]); }
  rect(x: number, y: number, w: number, h: number) { this.op(OP.rect, [x, y, w, h]); }
  roundRect(x: number, y: number, w: number, h: number, r?: number | DOMPointInit | (number | DOMPointInit)[]) { this.op(OP.roundRect, [x, y, w, h, plainRadii(r)]); }
  private pathArgs(a: unknown[]): unknown[] {
    return a.length && a[0] instanceof Path2D ? [{ p: (a[0] as RecPath).ops ?? [] } as PathArg, ...a.slice(1)] : a;
  }
  fill(...a: unknown[]) { this.drew = true; this.op(OP.fill, this.pathArgs(a)); }
  stroke(...a: unknown[]) { this.drew = true; this.op(OP.stroke, this.pathArgs(a)); }
  clip(...a: unknown[]) { this.op(OP.clip, this.pathArgs(a)); }
  isPointInPath(...a: unknown[]): boolean { const r = this.realWithState(); return (r.isPointInPath as (...x: unknown[]) => boolean)(...a); }
  isPointInStroke(...a: unknown[]): boolean { const r = this.realWithState(); return (r.isPointInStroke as (...x: unknown[]) => boolean)(...a); }

  // ---- drawing ----
  fillRect(x: number, y: number, w: number, h: number) { this.drew = true; this.op(OP.fillRect, [x, y, w, h]); }
  strokeRect(x: number, y: number, w: number, h: number) { this.drew = true; this.op(OP.strokeRect, [x, y, w, h]); }
  clearRect(x: number, y: number, w: number, h: number) { this.op(OP.clearRect, [x, y, w, h]); }
  private pieces(t: string) { const p = this.st.p; return tabularPieces(String(p.font), t, parseFloat(String(p.letterSpacing)) || 0, parseFloat(String(p.wordSpacing)) || 0); }
  private checked(t: string) { sink?.text(plainFont(String(this.st.p.font)), t, parseFloat(String(this.st.p.letterSpacing)) || 0); }
  fillText(t: string, x: number, y: number, mw?: number) { this.drew = true; this.checked(t); const ps = this.pieces(t); if (ps) { for (const [s, dx] of ps) if (s) this.op(OP.fillText, [s, x + dx, y]); return; } this.op(OP.fillText, mw === undefined ? [t, x, y] : [t, x, y, mw]); }
  strokeText(t: string, x: number, y: number, mw?: number) { this.drew = true; this.checked(t); const ps = this.pieces(t); if (ps) { for (const [s, dx] of ps) if (s) this.op(OP.strokeText, [s, x + dx, y]); return; } this.op(OP.strokeText, mw === undefined ? [t, x, y] : [t, x, y, mw]); }
  measureText(t: string): TextMetrics {
    const r = real();
    for (const k of TEXT_PROPS) (r as unknown as Record<string, unknown>)[k] = this.st.p[k];
    return r.measureText(t);
  }
  drawImage(src: CanvasImageSource | RecCanvas, ...a: number[]) {
    let s: unknown;
    if (src instanceof RecCanvas) {
      const c = src.getContext('2d');
      // (also through a layer: a backdrop is a blurred copy of a copy)
      if (src.target || c.readsTarget) this.readsTarget = true;
      if (src.target || (src.sentIn === recFrame && src.sentAt === c.ops.length)) s = { R: src.id };
      else { s = { L: src.id, keep: src.keep || undefined, w: src.width, h: src.height, o: src.opts, ops: c.ops.slice() }; src.sentAt = c.ops.length; src.sentIn = recFrame; }
    } else {
      if (!sink) return;
      s = sink.ref(src);
    }
    this.drew = true;
    this.op(OP.drawImage, [s, ...a]);
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number) { return new RecGradient('linear', [x0, y0, x1, y1]) as unknown as CanvasGradient; }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) { return new RecGradient('radial', [x0, y0, r0, x1, y1, r1]) as unknown as CanvasGradient; }
  createConicGradient(a: number, x: number, y: number) { return new RecGradient('conic', [a, x, y]) as unknown as CanvasGradient; }

  /** A real context with this one's transform and stroke state (for hit tests). */
  private realWithState(): OffscreenCanvasRenderingContext2D {
    const r = real();
    r.setTransform(this.st.t[0], this.st.t[1], this.st.t[2], this.st.t[3], this.st.t[4], this.st.t[5]);
    for (const k of ['lineWidth', 'lineCap', 'lineJoin', 'miterLimit'] as const) (r as unknown as Record<string, unknown>)[k] = this.st.p[k];
    r.setLineDash(this.st.dash);
    return r;
  }
}

// property accessors: the state is kept (and read back), each write is recorded
for (const k of Object.keys(DEFAULTS) as Prop[]) {
  const code = PROP[k];
  Object.defineProperty(RecCtx.prototype, k, {
    get(this: RecCtx) { return (this as unknown as { st: State }).st.p[k]; },
    set(this: RecCtx, v: unknown) {
      const st = (this as unknown as { st: State }).st;
      if (typeof v === 'number' && !Number.isFinite(v)) return;
      if (v instanceof RecGradient) { st.p[k] = v; this.ops.push(SET, 2, code, v.arg); return; }
      if (st.p[k] === v && typeof v !== 'object') return;
      st.p[k] = v;
      this.ops.push(SET, 2, code, v);
    },
  });
}
