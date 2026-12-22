// Main-thread side of the raster worker: sends it the recorded operations of each frame in one message (with the images
// drawn and the web fonts in use), and shows the pictures it sends back in the page's canvases.
// The pictures are shown by this thread, as they arrive: a canvas the worker drew into directly
// (transferControlToOffscreen) is presented on the worker's own schedule, which browsers throttle (a frame can take
// hundreds of milliseconds to appear, or seconds while some of those canvases are hidden).

import { SurfKind, type AckMsg, type FaceDesc, type FrameMsg, type InitMsg, type Job } from './ops';
import workerSource from 'inline-worker:./raster.worker.ts';
import { newId, nextRecFrame, setImageSink, type ImageSink } from './record';

export class RasterClient implements ImageSink {
  private worker: Worker;
  private posted = 0;
  private acked = 0;
  private waiters: [number, () => void][] = [];
  private msg: FrameMsg = { t: 'frame', n: 0, jobs: [] };
  private transfer: Transferable[] = [];
  private ids = new WeakMap<object, number>();
  private facesSig = '';
  private facesDirty = true;
  private freed: number[] = [];
  private registry = typeof FinalizationRegistry !== 'undefined' ? new FinalizationRegistry<number>(id => this.freed.push(id)) : null;
  /** The page's canvases, by surface id. */
  private views = new Map<number, ImageBitmapRenderingContext>();

  /** The worker draws straight into the page's canvases, which the browser shows without this thread. */
  readonly direct = typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';

  private constructor(w: Worker) {
    this.worker = w;
    w.onmessage = (e: MessageEvent<AckMsg>) => {
      if (e.data.t !== 'ack') return;
      for (const [id, bm] of e.data.bms) {
        const v = this.views.get(id);
        if (v) v.transferFromImageBitmap(bm); else bm.close();
      }
      this.acked = Math.max(this.acked, e.data.n);
      this.drawnAt = e.data.at - performance.timeOrigin;
      // (a canvas the worker drew into itself is on screen a frame or so after it was drawn)
      if (!this.direct || document.hidden) this.runShown();
      else if (this.shown.some(([n]) => n <= this.acked)) { const n = this.acked; const go = (k: number) => requestAnimationFrame(() => (k > 1 ? go(k - 1) : this.runShown(n))); go(this.settleFrames); this.settleFrames = 1; }
      this.waiters = this.waiters.filter(([n, f]) => { if (n > this.acked) return true; f(); return false; });
    };
    try { document.fonts.addEventListener('loadingdone', () => { this.facesDirty = true; }); } catch { /* no font events */ }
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
      const t = setTimeout(() => res(false), 3000);
      w.onmessage = (e: MessageEvent<{ t: string; ok: boolean }>) => { if (e.data.t === 'caps') { clearTimeout(t); res(e.data.ok); } };
      w.onerror = () => { clearTimeout(t); res(false); };
      w.postMessage({ t: 'caps' });
    });
    if (!ok) { w.terminate(); return null; }
    w.onerror = null;
    const c = new RasterClient(w);
    w.postMessage({ t: 'init', css: fontSheets() } satisfies InitMsg);
    setImageSink(c);
    return c;
  }

  dispose() { setImageSink(null); this.worker.terminate(); this.runShown(Infinity); for (const [, f] of this.waiters.splice(0)) f(); }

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
    if (!(src instanceof ImageBitmap)) this.transfer.push(bmp);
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
      const f = loadedFaces(), sig = JSON.stringify(f);
      if (sig !== this.facesSig) { this.facesSig = sig; m.faces = f; }
    }
    if (this.freed.length) m.free = this.freed.splice(0);
    m.n = ++this.posted;
    try { this.worker.postMessage(m, this.transfer); } catch (e) { console.error('raster', e); this.acked = this.posted; this.runShown(); this.waiters = this.waiters.filter(([, f]) => { f(); return false; }); }
    this.msg = { t: 'frame', n: 0, jobs: [] };
    this.transfer = [];
    nextRecFrame();
  }
  /** Frames sent and not yet drawn. */
  get pending() { return this.acked < this.posted || this.msg.jobs.length > 0; }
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

/** Where the page's @font-face rules are: their text, or the URL of a style sheet the page may not read (another
 * origin's, such as Google Fonts'), which the worker fetches. */
function fontSheets(): InitMsg['css'] {
  const out: InitMsg['css'] = [];
  const walk = (rules: CSSRuleList, base: string) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSFontFaceRule) out.push({ text: r.cssText, base });
      else if (r instanceof CSSImportRule && r.styleSheet) { try { walk(r.styleSheet.cssRules, r.styleSheet.href ?? base); } catch { if (r.styleSheet.href) out.push({ href: r.styleSheet.href, base: r.styleSheet.href }); } }
      else if ('cssRules' in r) { try { walk((r as CSSGroupingRule).cssRules, base); } catch { /* unreadable */ } }
    }
  };
  for (const s of Array.from(document.styleSheets)) {
    const base = s.href ?? location.href;
    let rules: CSSRuleList | null = null;
    try { rules = s.cssRules; } catch { rules = null; }
    if (rules) walk(rules, base);
    else if (s.href) out.push({ href: s.href, base: s.href });
  }
  return out;
}

function loadedFaces(): FaceDesc[] {
  const out: FaceDesc[] = [];
  try {
    for (const f of document.fonts as unknown as Iterable<FontFace>) {
      if (f.status === 'loaded') out.push({ family: f.family, style: f.style, weight: f.weight, stretch: f.stretch, range: f.unicodeRange });
    }
  } catch { /* no font set */ }
  return out;
}
