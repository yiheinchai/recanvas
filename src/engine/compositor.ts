// The compositor: what the engine paints is split into layers the browser composites, as it does for the DOM.
//
// - The page (everything that scrolls with the document) is painted into tiles: opaque canvases positioned in the
//   document, so the browser scrolls them natively and a scroll frame paints nothing. Only tiles near the viewport
//   exist; the visible part of a damaged tile is repainted in the frame, the rest of it (and the tiles just outside
//   the viewport) in idle time.
// - What is attached to the viewport (fixed to it, or sticky to the page) is painted in a 'fixed' pass into
//   transparent viewport-sized canvases on top. A backdrop-filtered context there becomes a real element with that
//   backdrop-filter, between the canvas below it and a fresh one above, so the browser blurs what is behind it.
// - A transparent element on top of everything receives input (and shows the cursor).
// - A page that does not scroll is painted whole into the first overlay canvas (flat), as Chrome paints it into one
//   layer: no tiles, and fixed content blends with what is under it in the same canvas.

import type { Box } from './layout/box';
import type { CElement } from './dom';
import type { Effect } from './anim';
import { beginFrame, layerInk, paintSC, paintTree, radii, type PaintEnv } from './paint/paint';
import { RecCanvas, RecCtx } from './raster/record';
import type { Job } from './raster/ops';
import type { RasterClient } from './raster/client';
import { viewRoot } from './host';

/** Tile height in CSS px (a whole number of device pixels at the usual scale factors). */
export const TILE = 256;

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A canvas element shown on screen and the bitmap painted for it. Painting goes to an offscreen canvas whose bitmap is
 * handed to the element (bitmaprenderer) once a paint is done: a 2D canvas element costs a copy of all its pixels on
 * every frame the page commits (scrolling included) in Chromium, a transferred bitmap costs nothing until it changes. */
class Surface {
  c: HTMLCanvasElement;
  back: OffscreenCanvas | HTMLCanvasElement | RecCanvas;
  ctx: Ctx2D;
  private bmr: ImageBitmapRenderingContext | null = null;
  /** Painted since it was last shown. */
  changed = false;
  /** All of it was repainted since it was last shown. */
  whole = false;
  /** With a raster worker: the element's drawing belongs to the worker, which replays what is recorded here. */
  private rc: RasterClient | null;
  private newSize: [number, number] | undefined;
  constructor(c: HTMLCanvasElement, alpha: boolean, rc: RasterClient | null, kept = true) {
    this.c = c;
    this.rc = rc;
    let ctx: Ctx2D | null = null;
    if (rc) {
      const rec = new RecCanvas(c.width, c.height, true);
      this.back = rec;
      this.ctx = rec.getContext('2d') as unknown as Ctx2D;
      rc.addSurface(rec.id, c, alpha, kept);
      return;
    }
    if (typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype) {
      const bmr = c.getContext('bitmaprenderer');
      const back = new OffscreenCanvas(c.width || 1, c.height || 1);
      const x = bmr ? back.getContext('2d', { alpha }) : null;
      if (bmr && x) { this.bmr = bmr; this.back = back; ctx = x; }
      else this.back = c;
    } else this.back = c;
    this.ctx = ctx ?? c.getContext('2d', { alpha })!;
  }
  get width() { return this.back.width; }
  get height() { return this.back.height; }
  size(w: number, h: number): boolean {
    if (this.back.width === w && this.back.height === h) return false;
    this.back.width = w; this.back.height = h;
    if (this.rc) { (this.ctx as unknown as RecCtx).resetState(); this.newSize = [w, h]; if (!this.rc.direct) { this.c.width = w; this.c.height = h; } }
    else if (this.back !== this.c) { this.c.width = w; this.c.height = h; }
    this.changed = true;
    return true;
  }
  /** With a worker: fill it with a colour ('': clear it), while it is not shown. */
  clear(color: string) {
    (this.ctx as unknown as RecCtx).take();
    this.changed = false; this.whole = false;
    this.rc?.job({ id: (this.back as RecCanvas).id, size: this.newSize, clear: color, whole: true });
    this.newSize = undefined;
  }
  /** Stop using it (its element was removed). */
  dispose() {
    if (this.rc) this.rc.job({ id: (this.back as RecCanvas).id, drop: true });
    else this.size(0, 0);
  }
  /** With a worker: draw a part of a shared recording (Job.part). */
  show(ops: unknown[], part: [number, number, number], whole: boolean, self?: Job['self']) {
    this.rc!.job({ id: (this.back as RecCanvas).id, size: this.newSize, ops, part, whole, self });
    this.newSize = undefined; this.changed = false; this.whole = false;
  }
  /** Show what was painted. */
  present() {
    if (!this.changed) return;
    this.changed = false;
    if (this.rc) {
      const ops = (this.ctx as unknown as RecCtx).take();
      this.rc.job({ id: (this.back as RecCanvas).id, size: this.newSize, ops, whole: this.whole });
      this.newSize = undefined; this.whole = false;
      return;
    }
    if (!this.bmr) return;
    const back = this.back as OffscreenCanvas, ctx = this.ctx as OffscreenCanvasRenderingContext2D;
    const bm = back.transferToImageBitmap();
    // the offscreen canvas starts blank again: it keeps a copy for partial repaints
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'copy'; ctx.filter = 'none';
    ctx.drawImage(bm, 0, 0);
    ctx.restore();
    this.bmr.transferFromImageBitmap(bm);
  }
}

interface Tile {
  i: number; s: Surface; dirty: [number, number][];
  /** When idle time last painted it: a tile re-damaged soon after (an animation under it) waits, see IDLE_GAP. */
  idleAt: number;
}
/** Off-screen damage repaints in idle time at most this often per tile (ms), so an animation that is only partly
 * visible does not repaint its hidden part every frame. */
const IDLE_GAP = 1000;

/** An element whose animation the browser's compositor runs: painted once, without its own opacity and transform, into a
 * canvas inside an element that a Web Animation moves and fades (`move`); or, for an animated box shadow, an element
 * that only has the shadow (`shadow`) or the background (`back`); or the whole page's layer (`page`), when the element holds all of the page. So
 * nothing is painted while it runs. */
export interface AnimLayer {
  el: CElement; box: Box; kind: 'move' | 'shadow' | 'back' | 'page';
  wrap: HTMLElement; surf: Surface | null;
  /** The part of the page (or of the viewport, `vp`) the canvas shows, CSS px. */
  x: number; y: number; w: number; h: number;
  vp: boolean; dirty: boolean; running: Animation[]; effects: Effect[]; ended: boolean;
  /** Its own animations finished, but not those of an element inside it. */
  waiting: boolean;
  /** Its animations are over; it stays until there is time to paint it with the rest (see park). */
  parked: boolean;
  parent: AnimLayer | null; css: string;
  /** All of what it paints, top and bottom (the canvas may show less, see placeLayer). */
  y0: number; y1: number;
}

/** The opacity of canvases that wait for their pictures (shown, or the browser would not draw them; `prime` has its own). */
const HELD = '0.002';
/** Band height of the overlay canvases, CSS px. */
const BAND = 256;
interface Band { c: HTMLCanvasElement; bmr: ImageBitmapRenderingContext | null; ctx2d: CanvasRenderingContext2D | null; scratch: OffscreenCanvas | null; id: number }

/** One viewport-sized overlay layer: painted into an offscreen bitmap, shown as horizontal bands of which only those
 * with content exist on screen (an empty band costs the compositor nothing) and only damaged ones are updated. */
class OverlaySeg {
  el: HTMLDivElement;
  back: OffscreenCanvas | HTMLCanvasElement | RecCanvas;
  ctx: Ctx2D;
  private rc: RasterClient | null;
  private newSize: [number, number] | undefined;
  private bands: Band[] = [];
  private bandH = 0;
  /** The worker has a canvas for all of this layer, which the bands are copied from. When it draws into the page's
   * canvases it draws each band directly, except where painting reads what is under it. */
  private hidden = false;
  /** Device rects painted this pass, and the device rows repainted (null: all). */
  ink: number[][] = [];
  rows: [number, number] | null = null;
  changed = false;
  constructor(rc: RasterClient | null) {
    this.rc = rc;
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:0';
    this.el = el;
    if (rc) {
      const rec = new RecCanvas(1, 1, true);
      this.back = rec;
      this.ctx = rec.getContext('2d') as unknown as Ctx2D;
      if (!rc.direct) { rc.addSurface(rec.id, null, true); this.hidden = true; }
      this.newSize = [1, 1];
      return;
    }
    this.back = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    this.ctx = this.back.getContext('2d') as Ctx2D;
  }
  get width() { return this.back.width; }
  get height() { return this.back.height; }
  size(w: number, h: number, dpr: number): boolean {
    if (this.back.width === w && this.back.height === h && this.bandH === Math.round(BAND * dpr)) return false;
    this.back.width = w; this.back.height = h;
    if (this.rc) { (this.ctx as unknown as RecCtx).resetState(); this.newSize = [w, h]; }
    this.bandH = Math.round(BAND * dpr);
    for (const b of this.bands) { b.c.remove(); if (this.rc) this.rc.job({ id: b.id, drop: true }); }
    this.bands = [];
    for (let y = 0, k = 0; y < h; y += this.bandH, k++) {
      const c = document.createElement('canvas');
      const bh = Math.min(this.bandH, h - y);
      c.width = w; c.height = bh;
      c.style.cssText = `position:absolute;left:0;top:${k * BAND}px;width:${w / dpr}px;height:${bh / dpr}px;display:none;pointer-events:none`;
      this.el.appendChild(c);
      if (this.rc) {
        const id = new RecCanvas(1, 1).id;
        this.rc.addSurface(id, c, true, false);
        this.bands.push({ c, bmr: null, ctx2d: null, scratch: null, id });
        continue;
      }
      const bmr = typeof OffscreenCanvas !== 'undefined' ? c.getContext('bitmaprenderer') : null;
      this.bands.push({ c, bmr, ctx2d: bmr ? null : c.getContext('2d'), scratch: bmr ? new OffscreenCanvas(w, bh) : null, id: 0 });
    }
    this.changed = true; this.rows = null;
    return true;
  }
  /** Show the bands that hold ink, updating those whose rows were repainted. False: a band that was not on screen has to
   * be painted too, so the layer has to be painted whole. */
  present(): boolean {
    if (!this.changed) return true;
    this.changed = false;
    const H = this.bandH, rec = this.rc ? this.ctx as unknown as RecCtx : null;
    if (this.rc?.direct && rec && !rec.readsTarget) {
      const ops = rec.take();
      let ok = true;
      for (let k = 0; k < this.bands.length; k++) {
        const b = this.bands[k], y0 = k * H, y1 = Math.min(this.back.height, y0 + H);
        const used = this.ink.some(r => r[1] < y1 && r[1] + r[3] > y0 && r[2] > 0 && r[3] > 0), was = b.c.style.display !== 'none' && b.c.style.opacity === '';
        // (one still held back until its picture is there goes too, see `swap`: it would come up with old content)
        if (!used) { if (was || b.c.style.opacity === HELD) b.c.style.display = 'none'; continue; }
        b.c.style.opacity = '';
        if (!was) { b.c.style.display = 'block'; this.fresh.push(b.c); if (this.rows && (this.rows[0] > y0 || this.rows[1] < y1)) ok = false; }
        const from = this.rows ? Math.max(0, this.rows[0] - y0) : 0, to = this.rows ? Math.min(y1 - y0, this.rows[1] - y0) : y1 - y0;
        if (to > from) this.rc.job({ id: b.id, ops, part: [y0, from, to], whole: from <= 0 && to >= y1 - y0 });
      }
      this.hiddenStale = true;
      return ok;
    }
    if (this.rc && !this.hidden) { this.rc.addSurface((this.back as RecCanvas).id, null, true); this.hidden = true; this.newSize = [this.back.width, this.back.height]; }
    if (this.hiddenStale && this.rows) { rec?.take(); return false; }
    this.hiddenStale = false;
    const copies: [number, number, number, number][] = [];
    for (let k = 0; k < this.bands.length; k++) {
      const b = this.bands[k], y0 = k * H, y1 = Math.min(this.back.height, y0 + H);
      const used = this.ink.some(r => r[1] < y1 && r[1] + r[3] > y0 && r[2] > 0 && r[3] > 0);
      if (!used) { if (b.c.style.display !== 'none') b.c.style.display = 'none'; continue; }
      const wasHidden = b.c.style.display === 'none';
      if (wasHidden) b.c.style.display = 'block';
      if (!wasHidden && this.rows && (this.rows[1] <= y0 || this.rows[0] >= y1)) continue;
      const w = this.back.width, h = y1 - y0;
      if (this.rc) copies.push([b.id, y0, h, w]);
      else if (b.bmr && b.scratch) {
        const x = b.scratch.getContext('2d')!;
        x.globalCompositeOperation = 'copy';
        x.drawImage(this.back as OffscreenCanvas, 0, y0, w, h, 0, 0, w, h);
        b.bmr.transferFromImageBitmap(b.scratch.transferToImageBitmap());
      } else if (b.ctx2d) {
        b.ctx2d.globalCompositeOperation = 'copy';
        b.ctx2d.drawImage(this.back as OffscreenCanvas, 0, y0, w, h, 0, 0, w, h);
      }
    }
    if (this.rc) {
      this.rc.job({ id: (this.back as RecCanvas).id, size: this.newSize, ops: (this.ctx as unknown as RecCtx).take(), bands: copies, whole: !this.rows });
      this.newSize = undefined;
    }
    return true;
  }
  private hiddenStale = false;
  /** Have the browser show the bands not in use, invisibly, for as long as it takes to draw into them a few times. */
  prime() {
    const off = this.bands.filter(b => b.c.style.display === 'none');
    for (const b of off) { b.c.style.opacity = '0.001'; b.c.style.display = 'block'; }
    setTimeout(() => { for (const b of off) { if (b.c.style.opacity !== '0.001') continue; b.c.style.opacity = ''; b.c.style.display = 'none'; } }, 2500);
  }
  /** Bands displayed since this was last emptied. */
  fresh: HTMLElement[] = [];
  clearAll() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.width, this.height);
    this.ink = []; this.rows = null; this.changed = true;
  }
}
type Seg = OverlaySeg;

export interface CompositorHost {
  dpr: number; vw: number; vh: number; docW: number; docH: number;
  /** The page's scroll position. */
  readonly sx: number; readonly sy: number;
  htmlBox: Box | null;
  makeEnv(): PaintEnv;
  /** Fill the page background over the current clip (device transform). */
  paintBackground(ctx: Ctx2D, w: number, h: number): void;
  /** Paint the engine's own overlays (selection popups) in viewport coordinates. */
  paintOverlays(ctx: Ctx2D): boolean;
  /** The page's background colour. */
  readonly pageColor: string;
  /** Geometry caches built for painting were replaced: hit-testing must rebuild its own. */
  envChanged(): void;
  /** Style or layout is pending (idle painting waits for the next frame). */
  readonly stale: boolean;
  /** Generation of the damage comparison whose subtree rects match the current layout (0: none). */
  readonly cullGen: number;
  /** Stamp of the boxes marked as animated for this paint (Box.animRoot / noCull). */
  readonly animStamp: number;
  /** Real elements (frames, videos) are shown in the page, which needs its own tiles under the overlay. */
  readonly hasIslands: boolean;
}

type R = { x0: number; y0: number; x1: number; y1: number };

const merge = (list: [number, number][], a: number, b: number): [number, number][] => {
  const out: [number, number][] = [];
  for (const iv of list) {
    if (iv[1] < a || iv[0] > b) out.push(iv);
    else { a = Math.min(a, iv[0]); b = Math.max(b, iv[1]); }
  }
  out.push([a, b]);
  return out;
};
const subtract = (list: [number, number][], a: number, b: number): [number, number][] => {
  const out: [number, number][] = [];
  for (const iv of list) {
    if (iv[1] <= a || iv[0] >= b) { out.push(iv); continue; }
    if (iv[0] < a) out.push([iv[0], a]);
    if (iv[1] > b) out.push([b, iv[1]]);
  }
  return out;
};

export class Compositor {
  host: CompositorHost;
  /** Tiles' container, positioned over the document. */
  tileHost: HTMLDivElement;
  tiles = new Map<number, Tile>();
  private pool: Tile[] = [];
  /** Overlay canvases (viewport-attached content), bottom to top, and the backdrop elements between them. */
  segs: Seg[] = [];
  backdrops: HTMLDivElement[] = [];
  /** Receives input above every layer. */
  surface: HTMLDivElement;
  private tileW = 0; private dprUsed = 0;
  /** The document does not scroll: everything is painted in the overlay pass, on an opaque first canvas. */
  flat = false;
  /** The overlay needs repainting: everything, or a viewport region (CSS px). */
  private ovDirty: R | 'all' | null = 'all';
  /** Backdrop layout of the last overlay paint (a change repaints the overlay whole). */
  private bdSig = '';
  private segsUsed = 1;
  private idleQueued = false;
  /** Window-sticky boxes and their client offsets at the last overlay paint. */
  stickies: Box[] = [];
  private stickyPos = new Map<Box, string>();
  /** Counters for the perf harness. */
  stats = { tilePaints: 0, tileRows: 0, idlePaints: 0, overlayPaints: 0 };

  /** Elements shown in layers of their own while the compositor runs their animations. */
  layers = new Map<CElement, AnimLayer>();
  private layerHost!: HTMLDivElement;
  private tileBox!: HTMLDivElement;
  private vpHost!: HTMLDivElement;
  /** Where real elements go (see islands.ts): in the page, or above what is fixed to the window. */
  islands!: HTMLDivElement;
  islandsTop!: HTMLDivElement;
  /** Called when the compositor finished an element's animations. */
  onLayerEnd: (el: CElement) => void = () => {};
  /** An element's layer went before its animations finished. */
  onLayerLost: (el: CElement) => void = () => {};
  /** Rasterises off the main thread, when the browser can. */
  readonly rc: RasterClient | null;
  constructor(host: CompositorHost, first: HTMLCanvasElement, rc: RasterClient | null = null) {
    this.rc = rc;
    const view = viewRoot();
    first.style.display = 'none';
    view.appendChild(first);
    this.host = host;
    const th = document.createElement('div');
    th.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:0;contain:layout style';
    view.insertBefore(th, first);
    this.tileHost = th;
    const inner = (z: number, css = 'position:absolute;left:0;top:0;width:0;height:0') => { const e = document.createElement('div'); e.style.cssText = `${css};z-index:${z};pointer-events:none`; return e; };
    this.tileBox = th.appendChild(inner(0));
    this.layerHost = th.appendChild(inner(1));
    this.tileBox.setAttribute('aria-hidden', 'true'); this.layerHost.setAttribute('aria-hidden', 'true');
    this.islands = th.appendChild(inner(2));
    first.style.pointerEvents = 'none';
    const s0 = new OverlaySeg(rc);
    first.after(s0.el);
    this.segs.push(s0);
    this.vpHost = view.appendChild(inner(0, 'position:fixed;left:0;top:0;width:0;height:0'));
    this.vpHost.setAttribute('aria-hidden', 'true');
    this.islandsTop = view.appendChild(inner(0, 'position:fixed;left:0;top:0;width:0;height:0'));
    const s = document.createElement('div');
    s.setAttribute('aria-hidden', 'true');
    s.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:0;touch-action:auto;outline:none;-webkit-tap-highlight-color:transparent;background:transparent';
    view.appendChild(s);
    this.surface = s;
  }
  /** Take all of it out of the page. */
  dispose() {
    for (const e of [this.tileHost, this.vpHost, this.islandsTop, this.surface, ...this.segs.map(s => s.el), ...this.backdrops]) e.remove();
    this.rc?.dispose();
  }

  // ---------------- damage ----------------
  /** Everything changed. */
  damageAll() {
    for (const t of this.tiles.values()) t.dirty = [[t.i * TILE, (t.i + 1) * TILE]];
    for (const l of this.layers.values()) l.dirty = true;
    this.ovDirty = 'all';
  }
  /** A viewport region (CSS px) changed, in whichever layer it is. */
  damageClient(x0: number, y0: number, x1: number, y1: number) {
    if (x1 <= x0 || y1 <= y0) return;
    this.damageDoc(y0 + this.host.sy, y1 + this.host.sy);
    this.damageOv(x0, y0, x1, y1);
  }
  /** A viewport region (CSS px) of the overlay changed. */
  damageOv(x0: number, y0: number, x1: number, y1: number) {
    if (!(x1 > x0 && y1 > y0) || this.ovDirty === 'all') return;
    if (x1 <= 0 || y1 <= 0 || x0 >= this.host.vw || y0 >= this.host.vh) return;
    for (const l of this.layers.values()) if (l.vp && l.x < x1 && l.x + l.w > x0 && l.y < y1 && l.y + l.h > y0) l.dirty = true;
    const o = this.ovDirty;
    this.ovDirty = o ? { x0: Math.min(o.x0, x0), y0: Math.min(o.y0, y0), x1: Math.max(o.x1, x1), y1: Math.max(o.y1, y1) } : { x0, y0, x1, y1 };
  }
  /** Rows of the page (document CSS px) changed. */
  damageDoc(y0: number, y1: number) {
    if (!(y1 > y0)) return;
    if (this.flat) { this.damageOv(0, y0 - this.host.sy, this.host.vw, y1 - this.host.sy); return; }
    y0 = Math.floor(y0); y1 = Math.ceil(y1);
    for (const l of this.layers.values()) if (!l.vp && l.y < y1 && l.y + l.h > y0) l.dirty = true;
    for (let i = Math.max(0, Math.floor(y0 / TILE)); i * TILE < y1; i++) {
      const t = this.tiles.get(i);
      if (t) t.dirty = merge(t.dirty, Math.max(y0, i * TILE), Math.min(y1, (i + 1) * TILE));
    }
  }
  damageOverlay() { this.ovDirty = 'all'; }
  /** Does anything visible need painting? */
  get pending(): boolean {
    if (this.ovDirty) return true;
    for (const l of this.layers.values()) if (l.dirty) return true;
    if (this.flat) return false;
    const [a, b] = this.visibleRange();
    for (let i = a; i <= b; i++) { const t = this.tiles.get(i); if (!t || t.dirty.length) return true; }
    return false;
  }

  // ---------------- geometry ----------------
  private visibleRange(): [number, number] {
    const h = this.host, top = Math.max(0, this.host.sy), bottom = Math.min(h.docH, this.host.sy + h.vh);
    return [Math.floor(top / TILE), Math.max(Math.floor(top / TILE), Math.floor((bottom - 1) / TILE))];
  }
  /** Tiles kept: the visible ones, one above and two below. */
  private keepRange(): [number, number] {
    const [a, b] = this.visibleRange();
    const last = Math.max(0, Math.ceil(this.host.docH / TILE) - 1);
    return [Math.max(0, a - 1), Math.min(last, b + 2)];
  }
  private resize() {
    const h = this.host;
    const w = Math.max(h.vw, h.docW);
    if (w !== this.tileW || h.dpr !== this.dprUsed) {
      this.tileW = w; this.dprUsed = h.dpr;
      for (const t of this.tiles.values()) { t.s.c.remove(); t.s.dispose(); }
      this.tiles.clear();
      for (const t of this.pool) { t.s.c.remove(); t.s.dispose(); }
      this.pool = [];
    }
    this.tileHost.style.width = `${w}px`;
    const flat = h.docH <= h.vh && h.docW <= h.vw && !this.pageLayer && !h.hasIslands;
    if (flat !== this.flat) {
      this.flat = flat;
      // (what replaces it is drawn first)
      if (flat) this.later(() => { if (this.flat) this.tileHost.style.display = 'none'; }); else this.tileHost.style.display = '';
      this.damageAll();
    }
    for (const s of this.segs) this.sizeSeg(s);
  }
  private sizeSeg(s: Seg) {
    const h = this.host, bw = Math.round(h.vw * h.dpr), bh = Math.round(h.vh * h.dpr);
    if (s.size(bw, bh, h.dpr)) this.ovDirty = 'all';
  }
  private tile(i: number): Tile {
    let t = this.tiles.get(i);
    if (t) return t;
    // (the one unused for longest: a page's old tiles are still being cleared)
    t = this.pool.shift() ?? this.newTile(i);
    t.i = i;
    t.s.c.style.top = `${i * TILE}px`;
    t.s.c.style.opacity = '';
    t.s.c.style.display = 'block';
    t.dirty = [[i * TILE, (i + 1) * TILE]];
    this.tileBox.appendChild(t.s.c);
    this.tiles.set(i, t);
    return t;
  }
  private newTile(i: number): Tile {
    const h = this.host;
    {
      const c = document.createElement('canvas');
      c.style.cssText = 'position:absolute;left:0;display:block;pointer-events:none';
      c.width = Math.round(this.tileW * h.dpr); c.height = Math.round(TILE * h.dpr);
      c.style.width = `${this.tileW}px`; c.style.height = `${TILE}px`;
      const sf = new Surface(c, false, this.rc);
      sf.size(c.width, c.height);
      return { i, s: sf, dirty: [], idleAt: -Infinity };
    }
  }
  /** Tiles kept in all: two screens of them, so that a new page starts on blank ones. */
  private get spare() { return this.rc?.direct ? 2 * (Math.ceil(this.host.vh / TILE) + 3) : 3; }
  private release(t: Tile) {
    this.tiles.delete(t.i);
    t.s.c.style.display = 'none';
    if (this.pool.length + this.tiles.size >= Math.max(this.spare, 3) && this.pool.length >= 3) { t.s.c.remove(); t.s.dispose(); return; }
    if (this.rc?.direct) t.s.clear(this.host.pageColor);
    this.pool.push(t);
  }
  private recycle() {
    const [a, b] = this.keepRange();
    for (const [i, t] of this.tiles) {
      if (i >= a && i <= b) continue;
      this.release(t);
    }
  }

  // ---------------- painting ----------------
  /** Paint what is visible and damaged (or, with `all`, everything visible). Returns the device rows painted. */
  render(all = false) {
    const h = this.host;
    if (!h.htmlBox) return;
    for (const l of [...this.layers.values()]) if (!l.el.isConnected || !l.el.box || (l.parked && !this.still(l.el))) this.dropLayer(l.el);
      else if (l.kind === 'move' && !l.vp && (l.y > Math.max(l.y0, this.host.sy) || l.y + l.h < Math.min(l.y1, this.host.sy + h.vh))) l.dirty = true;
    this.resize();
    this.recycle();
    if (all) this.damageAll();
    this.checkStickies();
    const [a, b] = this.flat ? [0, -1] : this.visibleRange();
    const top = Math.floor(this.host.sy), bottom = Math.ceil(this.host.sy + h.vh);
    let painted = this.paintTogether(a, b, top, bottom);
    for (let i = a; i <= b; i++) {
      const t = this.tile(i);
      if (!t.dirty.length) continue;
      // the visible part now; the rest when idle
      const lo = Math.max(top, i * TILE), hi = Math.min(bottom, (i + 1) * TILE);
      for (const [y0, y1] of t.dirty) {
        const p0 = Math.max(lo, y0), p1 = Math.min(hi, y1);
        if (p1 > p0) { this.paintTile(t, p0, p1); painted = true; }
      }
      t.dirty = subtract(t.dirty, lo, hi);
      t.s.present();
    }
    if (this.ovDirty) { this.paintOverlay(); painted = true; }
    this.swap();
    for (const l of this.layers.values()) if (l.dirty) { this.paintLayer(l); painted = true; }
    if (painted) h.envChanged();
    this.rc?.flush();
    this.queueIdle();
  }
  private newBackdrops: HTMLElement[] = [];
  private held = new Set<HTMLElement>();
  private leaving = 0;
  /** Content that leaves a layer for overlay canvases not on screen until now: those take a few frames to show what the
   * worker draws into them, so they stay invisible until they do, and then replace the layer in one go. */
  private swap() {
    const list: HTMLElement[] = [...this.newBackdrops];
    this.newBackdrops = [];
    for (const s of this.segs) { list.push(...s.fresh); s.fresh = []; }
    if (!this.rc?.direct || !this.leaving || !list.length) return;
    for (const e of list) { if (this.backdrops.includes(e as HTMLDivElement)) e.style.visibility = 'hidden'; else e.style.opacity = HELD; this.held.add(e); }
    this.rc.settleFrames = 3;
    this.later(() => { for (const e of list) { this.held.delete(e); if (e.style.visibility) e.style.visibility = ''; else e.style.opacity = ''; } });
  }
  /** Raster work sent to the worker and not yet drawn. */
  get rasterPending() { return !!this.rc && (this.rc.pending || this.rc.unshown); }

  /** Several damaged tiles on screen: recorded once, for the worker to draw each tile's part of. */
  private paintTogether(a: number, b: number, top: number, bottom: number): boolean {
    if (!this.rc) return false;
    const list: Tile[] = [];
    let y0 = Infinity, y1 = -Infinity;
    for (let i = a; i <= b; i++) {
      const t = this.tile(i), lo = Math.max(top, i * TILE), hi = Math.min(bottom, (i + 1) * TILE);
      // (tiles repainted whole, as far as they are visible)
      if (!t.dirty.some(([p, q]) => p <= lo && q >= hi)) continue;
      list.push(t); y0 = Math.min(y0, lo); y1 = Math.max(y1, hi);
    }
    if (list.length < 2) return false;
    const d = this.host.dpr, ctx = (this.sharedCtx ??= RecCtx.shared());
    const read = this.paintRows(ctx as unknown as Ctx2D, Math.round(this.tileW * d), y0, y0, y1);
    const self = read && this.paintAround(y0, y1, read), at = self ? self.y0 : y0;
    const ops = self ? self.ops! : ctx.take();
    for (const t of list) {
      const tt = t.i * TILE, lo = Math.max(y0, tt), hi = Math.min(y1, tt + TILE);
      const from = Math.floor((lo - tt) * d), to = Math.ceil((hi - tt) * d);
      t.s.show(ops, [Math.round((tt - at) * d), from, to], from <= 0 && to >= t.s.height, self?.job);
      t.dirty = subtract(t.dirty, lo, hi);
      this.stats.tilePaints++; this.stats.tileRows += to - from;
    }
    return true;
  }
  private sharedCtx: RecCtx | null = null;

  private paintTile(t: Tile, y0: number, y1: number) {
    const d = this.host.dpr, top = t.i * TILE;
    const dy0 = Math.floor((y0 - top) * d), dy1 = Math.ceil((y1 - top) * d);
    if (dy0 <= 0 && dy1 >= t.s.height) t.s.whole = true;
    const read = this.paintRows(t.s.ctx, t.s.width, top, y0, y1);
    t.s.changed = true;
    if (read && (read[0] < y0 || read[1] > y1)) {
      // (a backdrop that goes on outside the rows painted: again, with all of what is behind it)
      const all = this.paintAround(y0, y1, read);
      if (all.ops) { t.s.present(); t.s.show(all.ops, [Math.round((top - all.y0) * d), Math.max(0, dy0), Math.min(t.s.height, dy1)], false, all.job); }
      else {
        const x = t.s.ctx;
        x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.beginPath(); x.rect(0, dy0, t.s.width, dy1 - dy0); x.clip();
        x.globalCompositeOperation = 'copy'; x.drawImage(all.canvas!, 0, -Math.round((top - all.y0) * d)); x.restore();
      }
    }
    this.stats.tilePaints++; this.stats.tileRows += dy1 - dy0;
  }
  /** Paint rows [y0, y1) and those that backdrops in them are read from, into one picture. */
  private paintAround(y0: number, y1: number, read: [number, number]): { y0: number; ops?: unknown[]; job?: Job['self']; canvas?: OffscreenCanvas } {
    const d = this.host.dpr, most = 2 * this.host.vh, w = Math.round(this.tileW * d);
    const from = Math.max(0, Math.floor(Math.max(Math.min(y0, read[0]), y0 - most))), to = Math.ceil(Math.min(Math.max(y1, read[1]), y1 + most)), h = Math.ceil((to - from) * d);
    if (this.rc) {
      const ctx = (this.sharedCtx ??= RecCtx.shared());
      ctx.canvas.width = w; ctx.canvas.height = h;
      ctx.take();
      this.paintRows(ctx as unknown as Ctx2D, w, from, from, to);
      return { y0: from, ops: ctx.take(), job: { id: ctx.canvas.id, w, h } };
    }
    const canvas = new OffscreenCanvas(w, h);
    this.paintRows(canvas.getContext('2d')!, w, from, from, to);
    return { y0: from, canvas };
  }
  /** Paint rows [y0, y1) of the page into a surface `w` device px wide whose top is at `top`. Returns the rows of the page
   * that backdrops were read from, if any. */
  private paintRows(ctx: Ctx2D, w: number, top: number, y0: number, y1: number): [number, number] | null {
    const h = this.host, d = h.dpr;
    const env = h.makeEnv();
    env.ctx = ctx; env.scrollX = 0; env.scrollY = top; env.pw = this.tileW; env.ph = y1 - top; env.pass = 'scroll';
    env.clip = { x0: 0, y0: y0 - top, x1: this.tileW, y1: y1 - top };
    env.cull = h.cullGen ? { x0: 0, y0, x1: this.tileW, y1, gen: h.cullGen, stamp: h.animStamp } : null;
    env.cullOff = 0; env.cullDx = 0; env.cullDy = 0;
    beginFrame(env);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save();
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    const dy0 = Math.floor((y0 - top) * d), dy1 = Math.ceil((y1 - top) * d);
    ctx.beginPath(); ctx.rect(0, dy0, w, dy1 - dy0); ctx.clip();
    h.paintBackground(ctx, w, dy1);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    paintTree(h.htmlBox!);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.restore();
    return env.readY0 === undefined ? null : [env.readY0, env.readY1!];
  }

  private paintOverlay() {
    const h = this.host, d = h.dpr;
    const dirty = this.ovDirty === 'all' ? null : this.ovDirty;
    this.ovDirty = null;
    const env = h.makeEnv();
    env.pass = this.flat ? undefined : 'fixed'; env.inFixed = false; env.layerDepth = env.layerX = env.layerY = 0;
    const flat = this.flat;
    let clip: [number, number, number, number] | null = null;
    if (dirty) {
      const x0 = Math.max(0, Math.floor(dirty.x0 * d) - 1), y0 = Math.max(0, Math.floor(dirty.y0 * d) - 1);
      const x1 = Math.min(Math.round(h.vw * d), Math.ceil(dirty.x1 * d) + 1), y1 = Math.min(Math.round(h.vh * d), Math.ceil(dirty.y1 * d) + 1);
      if (x1 <= x0 || y1 <= y0) return;
      clip = [x0, y0, x1 - x0, y1 - y0];
      env.clip = { x0: x0 / d, y0: y0 / d, x1: x1 / d, y1: y1 / d };
    }
    const begin = (s: Seg) => {
      const c = s.ctx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.save();
      c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.filter = 'none';
      if (clip) { c.beginPath(); c.rect(clip[0], clip[1], clip[2], clip[3]); c.clip(); c.clearRect(clip[0], clip[1], clip[2], clip[3]); }
      else c.clearRect(0, 0, s.width, s.height);
      if (flat && s === this.segs[0]) h.paintBackground(c, s.width, s.height);
      s.changed = true; s.rows = clip ? [clip[1], clip[1] + clip[3]] : null;
      c.setTransform(d, 0, 0, d, 0, 0);
    };
    const used = this.segsUsed;
    for (let i = 0; i < used; i++) begin(this.segs[i]);
    let seg = 0;
    const sig: string[] = [];
    // where each canvas of the pass was painted: only those bands of it are shown and copied
    const inks: number[][][] = [[]];
    env.inkOut = inks[0];
    env.ctx = this.segs[0].ctx;
    env.backdrop = (r, rect, radii) => {
      // the backdrop element, then a fresh canvas above it for the rest of the pass
      let bd = this.backdrops[seg];
      if (!bd) {
        bd = document.createElement('div');
        bd.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:0';
        this.backdrops.push(bd);
      }
      const prev = this.segs[seg].el;
      if (bd.previousSibling !== prev) prev.after(bd);
      const f = r.style.backdropFilter;
      const css = `position:fixed;left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px;pointer-events:none;z-index:0;` +
        `border-radius:${radii ? `${radii[0]}px ${radii[2]}px ${radii[4]}px ${radii[6]}px / ${radii[1]}px ${radii[3]}px ${radii[5]}px ${radii[7]}px` : '0'};` +
        `-webkit-backdrop-filter:${f};backdrop-filter:${f};opacity:${r.style.opacity}`;
      const wasOn = !!bd.style.display && bd.style.display !== 'none';
      if (bd.style.cssText !== css && !(this.held.has(bd) && bd.style.cssText.startsWith(css))) bd.style.cssText = css;
      sig.push(css);
      seg++;
      let s = this.segs[seg];
      if (!s) {
        s = new OverlaySeg(this.rc);
        this.segs.push(s);
        this.sizeSeg(s);
      }
      if (bd.nextSibling !== s.el) bd.after(s.el);
      if (seg >= used) begin(s);
      if (s.el.style.display !== 'block') s.el.style.display = 'block';
      if (!wasOn) this.newBackdrops.push(bd);
      bd.style.display = 'block';
      env.ctx = s.ctx;
      // the rest of the viewport-attached box being painted goes on the new canvas: its rectangle (the last recorded)
      const prevInk = inks[seg - 1], last = prevInk[prevInk.length - 1];
      env.inkOut = inks[seg] = last ? [last] : [];
      return true;
    };
    beginFrame(env);
    paintTree(h.htmlBox!);
    // the engine's own overlays (select popups) on the top surface
    env.ctx.setTransform(d, 0, 0, d, 0, 0);
    if (h.paintOverlays(env.ctx)) env.inkOut.push([0, 0, Math.round(h.vw * d), Math.round(h.vh * d)]);
    for (let i = 0; i < Math.max(used, seg + 1); i++) { const c = this.segs[i].ctx; c.setTransform(1, 0, 0, 1, 0, 0); c.restore(); }
    // canvases and backdrops no longer used are cleared and hidden
    for (let i = seg + 1; i < this.segs.length; i++) {
      const s = this.segs[i];
      if (s.el.style.display !== 'none') { s.clearAll(); s.el.style.display = 'none'; }
    }
    for (let i = 0; i <= seg; i++) this.segs[i].ink = flat ? [[0, 0, Math.round(h.vw * d), Math.round(h.vh * d)]] : inks[i];
    let ok = true;
    for (const sg of this.segs) if (!sg.present()) ok = false;
    for (let i = seg; i < this.backdrops.length; i++) if (this.backdrops[i].style.display !== 'none') this.backdrops[i].style.display = 'none';
    this.segsUsed = seg + 1;
    this.stats.overlayPaints++;
    const s = sig.join('|');
    if (s !== this.bdSig) {
      this.bdSig = s;
      // a partial repaint cannot move content between canvases: repaint the overlay whole
      if (dirty) { this.ovDirty = 'all'; this.paintOverlay(); return; }
    }
    if (!ok && dirty) { this.ovDirty = 'all'; this.paintOverlay(); return; }
    this.recordStickies();
  }

  // ---------------- layers of animated elements ----------------
  /** Run `f` when the pictures of this frame are shown (at once when painting is not done by a worker). */
  later(f: () => void) { if (this.rc) this.rc.whenShown(f); else f(); }
  /** The same, for what may come a frame before its pictures when the worker shows them itself (they do not wait for this
   * thread, so neither should this). */
  private with_(f: () => void) { if (this.rc && !this.rc.direct) this.rc.whenShown(f); else if (this.batch) this.batch.push(f); else f(); }
  private batch: (() => void)[] | null = null;
  /** Run `f`, making the changes to the page's elements it asks for only after it (it reads geometry in between). */
  together(f: () => void) { const b: (() => void)[] = []; this.batch = b; try { f(); } finally { this.batch = null; } for (const g of b) g(); }
  get pageLayer(): AnimLayer | null { for (const l of this.layers.values()) if (l.kind === 'page' && !l.ended) return l; return null; }

  /** Show `el` in a layer of its own and let the compositor run its animations. False: it cannot be placed. */
  addLayer(el: CElement, box: Box, kind: AnimLayer['kind'], effects: Effect[], still: { opacity: number; transform: string }, vp: boolean, parent: AnimLayer | null): boolean {
    this.dropLayer(el);
    const l: AnimLayer = { el, box, kind, wrap: this.tileHost, surf: null, x: 0, y: 0, w: 0, h: 0, vp, dirty: true, running: [], effects, ended: false, waiting: false, parked: false,
      parent: parent && parent.kind !== 'page' ? parent : null, css: '', y0: 0, y1: 0 };
    if (kind === 'page') {
      l.dirty = false; l.vp = false;
      el._layer = 'page';
      this.layers.set(el, l);
      this.tileHost.style.transformOrigin = this.origin(box, 0, 0, 0, 0);
      // (as in the DOM, the old page goes as the new one starts to appear, though its picture may take a frame more)
      if (this.rc?.direct) for (const t of [...this.tiles.values()]) this.release(t);
      this.with_(() => this.startLayer(l));
      return true;
    }
    l.wrap = document.createElement('div');
    if (!this.placeLayer(l)) return false;
    if (kind === 'move') { el._layer = 'own'; l.wrap.style.opacity = String(still.opacity); l.wrap.style.transform = still.transform; }
    this.layers.set(el, l);
    this.with_(() => {
      if (this.layers.get(el) !== l) return;
      (l.parent ? l.parent.wrap : vp ? this.vpHost : this.layerHost).appendChild(l.wrap);
      this.startLayer(l);
    });
    return true;
  }
  /** Where the layer goes now (the geometry environment is the host's current one). */
  private placeLayer(l: AnimLayer): boolean {
    const b = l.el.box, h = this.host;
    if (!b) return false;
    l.box = b;
    const q = layerInk(b);
    if (!q) return false;
    const ox = l.vp ? 0 : this.host.sx, oy = l.vp ? 0 : this.host.sy, st = l.wrap.style;
    const at = (x: number, y: number) => `${x - (l.parent?.x ?? 0)}px;top:${y - (l.parent?.y ?? 0)}px`;
    let css: string;
    if (l.kind === 'shadow' || l.kind === 'back') {
      const r = radii(b), d = (v: number) => Math.round(v), x = d(b.ax), y = d(b.ay);
      l.x = x + q.dx + ox; l.y = y + q.dy + oy; l.w = d(b.ax + b.w) - x; l.h = d(b.ay + b.h) - y;
      css = `position:absolute;pointer-events:none;left:${at(l.x, l.y)};width:${l.w}px;height:${l.h}px;` +
        `border-radius:${r ? `${r[0]}px ${r[2]}px ${r[4]}px ${r[6]}px / ${r[1]}px ${r[3]}px ${r[5]}px ${r[7]}px` : '0'}` +
        (l.kind === 'back' ? `;background-image:${b.style.backgroundImage};background-color:${b.style.backgroundColor};background-size:${b.style.backgroundSize};background-repeat:${b.style.backgroundRepeat}` : '');
    } else {
      // whole CSS pixels, and no more than what can be seen from about here
      const pad = 256;
      l.x = Math.floor(Math.max(q.x0, -pad)) + ox; l.y = Math.floor(Math.max(q.y0, -pad)) + oy;
      l.w = Math.max(1, Math.ceil(Math.min(q.x1, h.vw + pad)) + ox - l.x); l.h = Math.max(1, Math.ceil(Math.min(q.y1, h.vh + pad)) + oy - l.y);
      l.y0 = Math.floor(q.y0) + oy; l.y1 = Math.ceil(q.y1) + oy;
      const cw = Math.round(l.w * h.dpr), ch = Math.round(l.h * h.dpr);
      if (!l.surf || l.surf.width < cw || l.surf.height < ch) {
        if (l.surf) { l.surf.c.remove(); this.freeSurface(l.surf); }
        l.surf = this.layerSurface(cw, ch);
        l.wrap.appendChild(l.surf.c);
      }
      css = `position:absolute;pointer-events:none;width:0;height:0;left:${at(l.x, l.y)};transform-origin:${this.origin(b, ox + q.dx, oy + q.dy, l.x, l.y)}`;
    }
    if (css === l.css) return true;
    const first = !l.css, c = l.surf?.c, w = (l.surf?.width ?? 0) / h.dpr, hh = (l.surf?.height ?? 0) / h.dpr;
    l.css = css;
    const put = () => { for (const d of css.split(';')) { const k = d.indexOf(':'); st.setProperty(d.slice(0, k), d.slice(k + 1)); } if (c) { c.style.width = `${w}px`; c.style.height = `${hh}px`; } };
    if (first) put(); else this.with_(put);
    return true;
  }
  /** Canvases for the layers of animated elements are used again: making one costs both threads time. */
  /** In Chromium a new canvas's first pictures wait for the page's thread, whatever it is doing (see the worker): what
   * the first dialog to open needs is made, and drawn into, beforehand. */
  private readied = false;
  /** The same for a screen of the page, while the first one is still being made. */
  readyTiles() {
    if (!this.rc?.direct || !('userAgentData' in navigator) || this.host.vw * this.host.vh === 0) return;
    this.resize();
    const fresh: Tile[] = [];
    while (this.tiles.size + this.pool.length < Math.ceil(this.host.vh / TILE) + 2) {
      const t = this.newTile(0), st = t.s.c.style;
      st.top = '0px'; st.opacity = '0.001';
      this.tileBox.appendChild(t.s.c);
      t.s.clear(this.host.pageColor);
      this.pool.push(t); fresh.push(t);
    }
    if (fresh.length) {
      if (this.flat) this.tileHost.style.display = '';
      setTimeout(() => {
        for (const t of fresh) if (t.s.c.style.opacity) { t.s.c.style.opacity = ''; if (this.pool.includes(t)) t.s.c.style.display = 'none'; }
        if (this.flat) this.tileHost.style.display = 'none';
      }, 2500);
    }
    this.rc.flush();
  }
  ready() {
    if (this.readied || !this.rc?.direct || !('userAgentData' in navigator) || this.host.vw * this.host.vh === 0) return;
    this.readied = true;
    if (this.segs.length < 2) { const s = new OverlaySeg(this.rc); this.segs[0].el.after(s.el); this.segs.push(s); const o = this.ovDirty; this.sizeSeg(s); s.changed = false; this.ovDirty = o; s.prime(); }
    this.segs[0].prime();
    const w = (this.host.vw + 320) * this.host.dpr, h = (this.host.vh + 256) * this.host.dpr;
    this.freeSurfaces.push(...[0, 1, 2].map(() => this.layerSurface(w, h)));
    this.rc.flush();
  }
  private freeSurfaces: Surface[] = [];
  private layerSurface(w: number, h: number): Surface {
    let at = -1;
    this.freeSurfaces.forEach((s, i) => { if (s.width >= w && s.height >= h && s.width * s.height <= Math.max(4 * w * h, 1e5) && (at < 0 || s.width * s.height < this.freeSurfaces[at].width * this.freeSurfaces[at].height)) at = i; });
    if (at >= 0) return this.freeSurfaces.splice(at, 1)[0];
    const c = document.createElement('canvas');
    // (rounded up, so that it fits other elements too)
    c.width = Math.ceil(w / 128) * 128; c.height = Math.ceil(h / 128) * 128;
    c.style.cssText = 'position:absolute;left:0;top:0;display:block;pointer-events:none';
    return new Surface(c, true, this.rc, false);
  }
  private freeSurface(s: Surface) {
    const held = this.freeSurfaces.reduce((a, f) => a + f.width * f.height, 0);
    if (!this.rc || this.freeSurfaces.length >= 12 || held + s.width * s.height > 8e6) { s.dispose(); return; }
    s.clear('');
    this.freeSurfaces.push(s);
  }
  private origin(b: Box, dx: number, dy: number, x: number, y: number): string {
    const p = b.style.transformOrigin.trim().split(/\s+/);
    const one = (t: string | undefined, size: number) => (t === undefined || t === 'center' ? size / 2 : t === 'left' || t === 'top' ? 0 : t === 'right' || t === 'bottom' ? size : t.endsWith('%') ? parseFloat(t) / 100 * size : parseFloat(t) || 0);
    let [ox, oy] = p;
    if (ox === 'top' || ox === 'bottom' || oy === 'left' || oy === 'right') [ox, oy] = [oy ?? 'center', ox];
    return `${b.ax + dx + one(ox, b.w) - x}px ${b.ay + dy + one(oy, b.h) - y}px`;
  }
  private startLayer(l: AnimLayer) {
    if (this.layers.get(l.el) !== l || l.ended) return;
    try {
      l.running = l.effects.map(e => {
        const a = l.wrap.animate(e.frames, e.timing);
        // (one that was already under way goes on from there; a new one starts when its first picture is shown)
        if (e.elapsed > 100) a.currentTime = e.elapsed;
        return a;
      });
    } catch { this.endLayer(l); return; }
    void Promise.all(l.running.map(a => a.finished)).then(() => this.endLayer(l), () => {});
  }
  private endLayer(l: AnimLayer) {
    if (this.layers.get(l.el) !== l || l.ended) return;
    // an element inside it is still animated: it stays, in its end state, until that finishes too
    const kids = [...this.layers.values()].filter(k => k.parent === l && !k.parked);
    if (kids.some(k => !k.effects.some(e => e.timing.iterations === Infinity))) { l.waiting = true; return; }
    this.onLayerEnd(l.el);
    if (this.canPark(l)) this.park(l); else this.dropLayer(l.el);
    if (l.parent?.waiting) this.endLayer(l.parent);
  }
  /** A dialog that has faded in goes from its layer to overlay canvases that were not on screen before, which take a few
   * frames of a free main thread to show anything: it stays in the layer, in its end state, until things are quiet. */
  private canPark(l: AnimLayer): boolean {
    if (!this.rc?.direct || !l.vp || l.kind !== 'move' || this.flat) return false;
    if (l.parent && !(l.parent.kind === 'move' && l.parent.effects.every(e => e.timing.iterations !== Infinity))) return false;
    return this.still(l.el);
  }
  private still(el: CElement): boolean {
    const s = el.computed;
    return !!s && s.opacity === 1 && s.translate === 'none' && s.rotate === 'none' && s.scale === 'none' && (s.transform === 'none' || /^(?:(?:scale[XY3d]*\((?:1[,\s]*)+\)|(?:translate[XYZ3d]*|rotate[XYZ]*)\((?:-?0(?:px|deg|%)?[,\s]*)+\))\s*)+$/.test(s.transform));
  }
  private park(l: AnimLayer) {
    l.parked = true;
    if (l.parent) return; // (goes with it)
    const go = () => { if (this.layers.get(l.el) !== l || !l.parked) return; this.dropLayer(l.el); this.onLayerEnd(l.el); };
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    setTimeout(() => { if (ric) ric(go, { timeout: 2000 }); else go(); }, 120);
  }
  /** A dialog waits in its layer. */
  get parked(): boolean { for (const l of this.layers.values()) if (l.parked) return true; return false; }
  /** Take an element out of its layer: it is painted with the rest of the page again. */
  dropLayer(el: CElement) {
    const l = this.layers.get(el);
    if (!l) return;
    for (const k of [...this.layers.values()]) if (k.parent === l) { this.dropLayer(k.el); this.onLayerLost(k.el); }
    this.layers.delete(el);
    l.ended = true;
    el._layer = false;
    // what it showed is painted where it was, then the layer goes
    if (l.kind === 'move') { if (l.vp) this.damageOv(l.x, l.y, l.x + l.w, l.y + l.h); else this.damageDoc(l.y, l.y + l.h); }
    if (l.kind === 'move') this.leaving++;
    this.later(() => { if (l.kind === 'move') this.leaving--; for (const a of l.running) a.cancel(); if (l.kind !== 'page') { l.wrap.remove(); if (l.surf) { l.surf.c.remove(); this.freeSurface(l.surf); } } });
  }
  private paintLayer(l: AnimLayer) {
    l.dirty = false;
    const h = this.host, d = h.dpr;
    beginFrame(h.makeEnv());
    h.envChanged();
    if (l.kind === 'page' || !this.placeLayer(l)) return;
    const b = l.box;
    if (!l.surf) return;
    const env = h.makeEnv(), ctx = l.surf.ctx;
    env.ctx = ctx; env.pw = l.w; env.ph = l.h; env.layerRoot = b;
    if (l.vp) { env.pass = 'fixed'; env.inFixed = true; env.scrollX += l.x; env.scrollY += l.y; env.fixX = l.x; env.fixY = l.y; }
    else { env.pass = 'scroll'; env.scrollX = l.x; env.scrollY = l.y; }
    if (l.vp && this.flat && !b.vpAttached) env.pass = undefined;
    beginFrame(env);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save();
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
    ctx.clearRect(0, 0, l.surf.width, l.surf.height);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    l.surf.whole = true;
    paintSC(b);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.restore();
    l.surf.changed = true;
    l.surf.present();
    h.envChanged();
  }

  // ---------------- sticky ----------------
  private stickyKey(b: Box): string {
    const env = this.host.makeEnv();
    const o = env.stickyOffset(b);
    return `${o.x - this.host.sx},${o.y - this.host.sy}`;
  }
  private recordStickies() {
    this.stickyPos.clear();
    for (const b of this.stickies) this.stickyPos.set(b, this.stickyKey(b));
  }
  /** A window-sticky box that moved on screen (scrolling, not yet stuck) repaints the overlay. */
  private checkStickies() {
    if (this.ovDirty === 'all') return;
    for (const b of this.stickies) if (this.stickyPos.get(b) !== this.stickyKey(b)) { this.ovDirty = 'all'; return; }
  }

  // ---------------- idle ----------------
  private queueIdle() {
    if (this.idleQueued || this.flat) return;
    const [a, b] = this.keepRange();
    let any = false;
    for (let i = a; i <= b && !any; i++) { const t = this.tiles.get(i); if (!t || t.dirty.length) any = true; }
    if (!any && !this.short) return;
    this.idleQueued = true;
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(() => this.idle(), { timeout: 200 }); else setTimeout(() => this.idle(), 50);
  }
  private get short() { return !!this.rc?.direct && this.tiles.size + this.pool.length < this.spare; }
  private idleTimer = 0;
  /** Paint one slice of a kept tile's damage (nearest the viewport first). */
  private idle() {
    this.idleQueued = false;
    const h = this.host;
    if (!h.htmlBox) return;
    if (h.stale) return; // the frame that is coming paints first
    this.resize();
    if (this.flat) return;
    this.recycle();
    const [a, b] = this.keepRange();
    const mid = this.host.sy + h.vh / 2, now = performance.now();
    let best: Tile | null = null, bd = Infinity, wait = Infinity;
    for (let i = a; i <= b; i++) {
      const t = this.tile(i);
      if (!t.dirty.length) continue;
      const due = t.idleAt + IDLE_GAP - now;
      if (due > 0) { wait = Math.min(wait, due); continue; }
      const dist = Math.abs((i + 0.5) * TILE - mid);
      if (dist < bd) { bd = dist; best = t; }
    }
    if (best) {
      const [y0, y1] = best.dirty[0];
      const e = Math.min(y1, y0 + TILE);
      this.paintTile(best, y0, e);
      best.dirty = subtract(best.dirty, y0, e);
      best.s.present();
      best.idleAt = now;
      this.stats.idlePaints++;
      h.envChanged();
      this.rc?.flush();
      this.queueIdle();
    } else if (this.short) {
      // (tiles for the next page, made while there is time)
      const t = this.newTile(-1);
      t.s.c.style.display = 'none';
      this.tileBox.appendChild(t.s.c);
      t.s.clear(h.pageColor);
      this.pool.push(t);
      this.rc?.flush();
      this.queueIdle();
    } else if (wait < Infinity && !this.idleTimer) {
      // only recently painted tiles are damaged: look again when the first may repaint
      this.idleTimer = window.setTimeout(() => { this.idleTimer = 0; this.queueIdle(); }, wait);
    }
  }
}
