// Main-thread side of the raster worker: sends it the recorded operations of each frame in one message (with the images
// drawn and the web fonts in use), and shows the pictures it sends back in the page's canvases.
// The pictures are shown by this thread, as they arrive: a canvas the worker drew into directly
// (transferControlToOffscreen) is presented on the worker's own schedule, which browsers throttle (a frame can take
// hundreds of milliseconds to appear, or seconds while some of those canvases are hidden).

import { SurfKind, faceKey, sameWidth, unq, type AckMsg, type DiffersMsg, type FaceMsg, type FrameMsg, type Job } from './ops';

/** How long an answer may take before the page draws by itself, ms (fonts may take the worker a few seconds). */
const PATIENCE = 8000;
import { faceData, loadedFaces, readFonts } from './fonts';
import { measure, measureNow } from '../layout/text';
import workerSource from 'inline-worker:./raster.worker.ts';
import { newId, nextRecFrame, setImageSink, type ImageSink } from './record';

const withLimit = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => 0), new Promise(r => setTimeout(r, ms))]);
/** A font of the page's own style sheets or scripts is one of those in `font`. */
function usesFace(font: string): boolean {
  try { for (const f of document.fonts as unknown as Iterable<FontFace>) if (font.includes(unq(f.family))) return true; } catch { /* no font set */ }
  return false;
}

export class RasterClient implements ImageSink {
  private worker: Worker;
  private posted = 0;
  private acked = 0;
  private waiters: [number, () => void][] = [];
  private msg: FrameMsg = { t: 'frame', n: 0, jobs: [] };
  private transfer: Transferable[] = [];
  private ids = new WeakMap<object, number>();
  /** Font faces the worker was sent, and the fonts (with the blocks of characters) whose text was compared. */
  private sent = new Set<string>();
  private seen = new Map<string, Set<number>>();
  private facesDirty = true;
  private freed: number[] = [];
  private registry = typeof FinalizationRegistry !== 'undefined' ? new FinalizationRegistry<number>(id => this.freed.push(id)) : null;
  /** The page's canvases, by surface id. */
  private views = new Map<number, ImageBitmapRenderingContext>();

  /** The worker draws straight into the page's canvases, which the browser shows without this thread. */
  readonly direct = typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';

  private constructor(w: Worker) {
    this.worker = w;
    w.onerror = w.onmessageerror = () => this.onUnlike?.();
    w.onmessage = (e: MessageEvent<AckMsg | DiffersMsg>) => {
      if (e.data.t === 'differs') { this.differs(e.data); return; }
      if (e.data.t !== 'ack') return;
      for (const [id, bm] of e.data.bms) {
        const v = this.views.get(id);
        if (v) v.transferFromImageBitmap(bm); else bm.close();
      }
      this.acked = Math.max(this.acked, e.data.n);
      this.tries = 0;
      while (this.copies.length && this.copies[0][0] <= this.acked) this.copies.shift()![1].close();
      this.watch(true);
      if (e.data.failed) this.fail();
      this.drawnAt = e.data.at - performance.timeOrigin;
      // (a canvas the worker drew into itself is on screen a frame or so after it was drawn)
      if (!this.direct || document.hidden) this.runShown();
      else if (this.shown.some(([n]) => n <= this.acked)) { const n = this.acked; const go = (k: number) => requestAnimationFrame(() => (k > 1 ? go(k - 1) : this.runShown(n))); go(this.settleFrames); this.settleFrames = 1; }
      this.waiters = this.waiters.filter(([n, f]) => { if (n > this.acked) return true; f(); return false; });
    };
    try { document.fonts.addEventListener('loadingdone', () => this.fontsChanged()); } catch { /* no font events */ }
  }

  /** A worker that can raster with the page's fonts, or null (painting stays on the main thread). */
  static async create(from: boolean | string | URL = true): Promise<RasterClient | null> {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof ImageBitmapRenderingContext === 'undefined') return null;
    let w: Worker;
    try {
      if (typeof from === 'boolean') {
        const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
        w = new Worker(url);
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else w = new Worker(from);
    } catch { return null; }
    const ok = await new Promise<boolean>(res => {
      // (this thread may be busy while the app starts, with the answer waiting behind the timer)
      let t = setTimeout(() => { t = setTimeout(() => res(false), 500); }, 3000);
      w.onmessage = (e: MessageEvent<{ t: string; ok: boolean }>) => { if (e.data.t === 'caps') { clearTimeout(t); res(e.data.ok); } };
      w.onerror = () => { clearTimeout(t); res(false); };
      w.postMessage({ t: 'caps' });
    });
    if (!ok) { w.terminate(); return null; }
    w.onerror = null;
    const c = new RasterClient(w);
    readFonts();
    setImageSink(c);
    return c;
  }

  /** Web fonts have loaded: the worker needs them, and text is compared again. */
  fontsChanged() { this.facesDirty = true; this.seen.clear(); }

  dispose() { this.gone = true; clearTimeout(this.watchdog); setImageSink(null); this.worker.terminate(); this.runShown(Infinity); for (const [, f] of this.waiters.splice(0)) f(); }

  /** A surface the worker draws: shown in `canvas` (`kept`: partly repainted, else always drawn whole), or only
   * worker-side when null. False when the canvas cannot show bitmaps. */
  addSurface(id: number, canvas: HTMLCanvasElement | null, alpha: boolean, kept = true): boolean {
    let kind: SurfKind = SurfKind.Hidden;
    if (canvas && this.direct) {
      const off = canvas.transferControlToOffscreen();
      this.transfer.push(off);
      (this.msg.surf ??= []).push([id, SurfKind.Hidden, alpha, off.width, off.height, off]);
      return true;
    }
    if (canvas) {
      const v = canvas.getContext('bitmaprenderer');
      if (!v) return false;
      this.views.set(id, v);
      kind = kept ? SurfKind.Kept : SurfKind.Whole;
    }
    (this.msg.surf ??= []).push([id, kind, alpha, canvas?.width ?? 1, canvas?.height ?? 1]);
    return true;
  }
  /** When the worker finished drawing the last frame it reported (page time): for measurements. */
  drawnAt = 0;
  private shown: [number, () => void][] = [];
  /** Animation frames until what was just drawn is surely on screen (more for a canvas that was not displayed). */
  settleFrames = 1;
  /** Run `f` when the pictures of the frame being recorded are shown (changes to the page's elements that go with them). */
  whenShown(f: () => void) {
    this.shown.push([this.posted + 1, f]);
    // (asked for outside a frame, when there may be no other to go with)
    this.nudge ||= setTimeout(() => { this.nudge = 0; if (this.shown.some(([n]) => n > this.posted)) this.flush(); }, 100) as unknown as number;
  }
  private nudge = 0;
  private runShown(upTo = this.acked) {
    if (!this.shown.length) return;
    const now = this.shown.filter(([n]) => n <= upTo);
    if (!now.length) return;
    this.shown = this.shown.filter(([n]) => n > upTo);
    for (const [, f] of now) f();
    if (this.msg.jobs.length) this.flush(); // (surfaces they dropped)
  }
  job(j: Job) {
    if (j.drop) this.views.delete(j.id);
    this.msg.jobs.push(j);
  }

  /** Text is drawn: the first in each font (and block of characters, as a face can cover only some) goes to the worker
   * with its measured width. */
  text(font: string, t: string, ls: number) {
    let top = 0;
    for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); if (c > top) top = c; }
    if (top <= 32) return;
    let s = this.seen.get(font);
    if (!s) this.seen.set(font, s = new Set());
    if (s.has(top >> 8)) return;
    s.add(top >> 8);
    // (some browsers may not tell when a face has loaded)
    this.facesDirty = true;
    (this.msg.checks ??= []).push([font, t, ls, measure(font, t, ls)]);
  }
  /** Something was not drawn: everything is asked for again, and if that keeps failing the page draws it. */
  private failures = 0;
  private fail() { if (++this.failures > 3) this.onUnlike?.(); else this.onFailed?.(); }
  onFailed: (() => void) | null = null;
  /** A worker that does not answer (ended by the browser, or stuck) leaves the screen as it was: do not wait forever. */
  private watchdog = 0;
  private watch(again = false) {
    if (again) { clearTimeout(this.watchdog); this.watchdog = 0; }
    if (this.watchdog || this.acked >= this.posted || this.gone) return;
    const n = this.acked;
    this.watchdog = setTimeout(() => {
      // (this thread may have been busy, with the answer waiting behind this timer)
      this.watchdog = setTimeout(() => {
        this.watchdog = 0;
        if (this.acked > n || document.hidden) this.watch(); else if (this.acked < this.posted) this.onUnlike?.();
      }, 500) as unknown as number;
    }, PATIENCE) as unknown as number;
  }
  private gone = false;
  /** Text comes out different in the worker, whatever was tried (or it cannot draw at all): the page has to draw. */
  onUnlike: (() => void) | null = null;
  /** The page's text was measured before its font was there. */
  onStale: (() => void) | null = null;
  /** The last text that differed, and its width in the worker (for tests). */
  unlike: DiffersMsg | null = null;
  private differs(m: DiffersMsg) {
    const { check: [font, t, ls], width } = m;
    this.unlike = m;
    if (sameWidth(measureNow(font, t, ls), width)) { this.tries = 0; this.onStale?.(); this.worker.postMessage({ t: 'go' }); return; }
    // a web font may be there on one side and not yet on the other (a font that has just loaded is not used at once
    // everywhere): ask again before giving up
    const wait = [20, 80, 250, 600, 1200][this.tries];
    if (wait === undefined || !usesFace(font) || this.lacks.some(f => font.includes(f))) { this.onUnlike?.(); return; }
    this.tries++;
    void withLimit(document.fonts.load(font, t), 1000).then(() => setTimeout(() => {
      if (this.gone) return;
      this.sendFaces();
      this.worker.postMessage({ t: 'go', again: true });
    }, wait));
  }
  /** Families the worker cannot have. */
  private lacks: string[] = [];
  /** How often the same text was compared again. */
  private tries = 0;
  /** The faces loaded since the last time, for the worker; their keys. */
  private sendFaces(): string[] {
    const keys: string[] = [];
    for (const d of loadedFaces()) {
      const key = faceKey(d);
      if (this.sent.has(key)) continue;
      this.sent.add(key);
      keys.push(key);
      void faceData(d).catch(() => null).then(src => { if (src == null) this.lacks.push(unq(d.family)); this.worker.postMessage({ t: 'face', key, desc: d, src } satisfies FaceMsg, src instanceof ArrayBuffer ? [src] : []); });
    }
    return keys;
  }

  private copies: [number, ImageBitmap][] = [];
  /** An image drawn in this frame: sent once (images), or as it is now (canvases). */
  ref(src: CanvasImageSource): number {
    const live = (typeof HTMLCanvasElement !== 'undefined' && src instanceof HTMLCanvasElement) || src instanceof OffscreenCanvas ||
      (typeof HTMLVideoElement !== 'undefined' && src instanceof HTMLVideoElement) || (typeof VideoFrame !== 'undefined' && src instanceof VideoFrame);
    if (!live) { const id = this.ids.get(src); if (id) return id; }
    const id = newId();
    let bmp: ImageBitmap | null = null;
    if (src instanceof ImageBitmap) bmp = src;
    else {
      const s = src as { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number; displayWidth?: number; displayHeight?: number; width: number | SVGAnimatedLength; height: number | SVGAnimatedLength };
      const w = s.naturalWidth || s.videoWidth || s.displayWidth || (typeof s.width === 'number' ? s.width : 0);
      const h = s.naturalHeight || s.videoHeight || s.displayHeight || (typeof s.height === 'number' ? s.height : 0);
      if (w > 0 && h > 0) {
        const oc = new OffscreenCanvas(w, h);
        try { oc.getContext('2d')!.drawImage(src, 0, 0, w, h); bmp = oc.transferToImageBitmap(); } catch { bmp = null; }
      }
    }
    if (!bmp) return 0;
    (this.msg.imgs ??= []).push([id, bmp, live]);
    if (src instanceof ImageBitmap) { /* the app's own: copied */ }
    else if ('userAgentData' in navigator) this.transfer.push(bmp);
    // (Safari sometimes delivers the pixels of one bitmap in place of another made just before it when both are
    // transferred: they are copied, and let go once they have arrived)
    else this.copies.push([this.posted + 1, bmp]);
    if (!live) { this.ids.set(src, id); this.registry?.register(src, id); }
    return id;
  }

  /** Send what was recorded since the last flush. */
  flush() {
    const m = this.msg;
    if (!m.jobs.length && !m.surf && !m.imgs && !this.freed.length) {
      // nothing to draw: what waits for this frame goes with the last one sent
      for (const w of this.shown) if (w[0] > this.posted) w[0] = this.posted;
      this.runShown();
      return;
    }
    if (this.facesDirty) {
      this.facesDirty = false;
      const keys = this.sendFaces();
      if (keys.length) (m.faces ??= []).push(...keys);
    }
    if (this.freed.length) m.free = this.freed.splice(0);
    m.n = ++this.posted;
    try { this.worker.postMessage(m, this.transfer); } catch (e) { console.error('raster', e); this.acked = this.posted; this.runShown(); this.waiters = this.waiters.filter(([, f]) => { f(); return false; }); queueMicrotask(() => this.onUnlike?.()); }
    this.watch();
    this.msg = { t: 'frame', n: 0, jobs: [] };
    this.transfer = [];
    nextRecFrame();
  }
  /** Frames sent and not yet drawn. */
  get pending() { return this.acked < this.posted || this.msg.jobs.length > 0; }
  /** How many. */
  get behind() { return this.acked < this.posted ? this.posted - this.acked : 0; }
  /** Resolves when the worker answers next (or is let go). */
  answer(): Promise<void> { return new Promise(r => this.waiters.push([this.acked + 1, r])); }
  /** Changes to the page's elements wait for pictures to be shown. */
  get unshown() { return this.shown.length > 0; }
  /** Resolves when everything sent so far has been drawn. */
  idle(): Promise<void> {
    this.flush();
    const n = this.posted;
    if (this.acked >= n) return Promise.resolve();
    return new Promise(r => this.waiters.push([n, r]));
  }
}
