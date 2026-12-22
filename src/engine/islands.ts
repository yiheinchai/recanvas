// <iframe>, <video>, <audio>, <embed> and <object>: canvas cannot draw what is in them, so the page shows real ones, placed
// where the drawn page leaves room. They lie above the page's tiles and below what is drawn over the whole window (fixed
// and sticky boxes, dialogs), or above that when they are part of it themselves.

import { CElement, ELEMENT_NODE, type CNode } from './dom';
import type { Box } from './layout/box';
import type { Engine } from './engine';
import { realOf } from './twins';
import { nativeAdd } from '../runtime/listeners';

export const ISLANDS = new Set(['iframe', 'video', 'audio', 'embed', 'object']);
const EVENTS = ['load', 'error', 'abort', 'canplay', 'canplaythrough', 'durationchange', 'emptied', 'ended', 'loadeddata', 'loadedmetadata', 'loadstart', 'pause', 'play', 'playing', 'progress', 'ratechange', 'seeked', 'seeking', 'stalled', 'suspend', 'timeupdate', 'volumechange', 'waiting', 'resize', 'encrypted', 'enterpictureinpicture', 'leavepictureinpicture'];
type Real = HTMLElement & Record<string, unknown>;
interface Island { real: Real; wrap: HTMLDivElement; own: boolean; attrs: Map<string, string>; kids: string; css: string; hole: string | null }

let layoutOf: ((el: CElement) => void) | null = null;
const reals = new WeakMap<CElement, Real>();
/** The real element behind a drawn one. */
function realFor(el: CElement): Real {
  let r = reals.get(el);
  if (!r) {
    r = (realOf(el) ?? document.createElement(el.localName)) as Real;
    reals.set(el, r);
    if (!realOf(el)) for (const t of EVENTS) nativeAdd(r, t, e => { if (/^(loadedmetadata|resize|emptied)$/.test(t)) layoutOf?.(el); el.dispatchEvent(new Event(e.type, { cancelable: e.cancelable })); }, undefined);
  }
  return r;
}

/** Scripts talk to the drawn element: what is about its content is asked of the real one. */
function delegate() {
  const P = CElement.prototype as unknown as Record<string, unknown>;
  const prop = (tags: Set<string>, k: string) => {
    const was = Object.getOwnPropertyDescriptor(P, k);
    Object.defineProperty(P, k, {
      configurable: true,
      get(this: CElement) { if (!tags.has(this.localName)) return was?.get ? was.get.call(this) : was?.value; sync(this); const r = realFor(this), v = r[k]; return typeof v === 'function' ? v.bind(r) : v; },
      set(this: CElement, v: unknown) { if (tags.has(this.localName)) realFor(this)[k] = v; else if (was?.set) was.set.call(this, v); else Object.defineProperty(this, k, { value: v, configurable: true, writable: true }); },
    });
  };
  const media = new Set(['video', 'audio']), frame = new Set(['iframe', 'object']);
  for (const k of ['play', 'pause', 'load', 'canPlayType', 'fastSeek', 'captureStream', 'requestPictureInPicture', 'requestVideoFrameCallback', 'cancelVideoFrameCallback', 'getVideoPlaybackQuality', 'addTextTrack', 'setSinkId',
    'currentTime', 'duration', 'paused', 'ended', 'volume', 'muted', 'defaultMuted', 'playbackRate', 'defaultPlaybackRate', 'preservesPitch', 'readyState', 'networkState', 'buffered', 'seekable', 'seeking', 'played', 'error', 'srcObject', 'currentSrc', 'textTracks', 'videoWidth', 'videoHeight', 'disablePictureInPicture']) prop(media, k);
  prop(ISLANDS, 'requestFullscreen');
  for (const k of ['contentWindow', 'contentDocument', 'getSVGDocument']) prop(frame, k);
}

const islands = new Map<CElement, Island>();
/** Attributes and content (sources, tracks, fallback) of the drawn element, on the real one. */
function sync(el: CElement) {
  if (realOf(el)) return;
  const real = realFor(el), i = islands.get(el), had = i?.attrs ?? (real.__attrs as Map<string, string> | undefined) ?? new Map<string, string>();
  if (!i) real.__attrs = had;
  const inner = el.childNodes.length ? el.innerHTML : '';
  if (inner !== (real.__kids ?? '')) { real.__kids = inner; real.innerHTML = inner; }
  for (const k of [...had.keys()]) if (!el.attrs.has(k)) { had.delete(k); real.removeAttribute(k); }
  // (what a frame may do is settled before it loads)
  const all = [...el.attrs].sort(([a], [b]) => Number(a === 'src' || a === 'srcdoc' || a === 'data') - Number(b === 'src' || b === 'srcdoc' || b === 'data'));
  for (const [k, v] of all) if (k !== 'style' && k !== 'class' && k !== 'id' && had.get(k) !== v) { had.set(k, v); real.setAttribute(k, v); if (k === 'muted') real.muted = true; }
}

export class Islands {
  private eng: Engine;
  constructor(eng: Engine) { this.eng = eng; layoutOf = el => eng.invalidateLayout(el); delegate(); nativeAdd(window, 'scroll', () => { if (islands.size) requestAnimationFrame(() => this.place()); }, { passive: true, capture: true }); }
  get any() { return islands.size > 0; }
  /** An element came into the document. */
  add(el: CElement) {
    if (islands.has(el)) return;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;visibility:hidden;width:0;height:0';
    const real = realFor(el);
    const had = (real.__attrs as Map<string, string> | undefined) ?? new Map<string, string>();
    islands.set(el, { real, wrap, own: !realOf(el), attrs: had, kids: '', css: '', hole: null });
  }
  private drop(el: CElement, i: Island) {
    islands.delete(el);
    if (i.own) i.real.__attrs = i.attrs;
    i.wrap.remove();
    if (el.localName === 'video' || el.localName === 'audio') try { (i.real as unknown as HTMLMediaElement).pause(); } catch { /* not started */ }
    if (i.real.parentNode === i.wrap) i.wrap.removeChild(i.real);
  }
  /** Put every real element where its box is. */
  place() {
    const { eng } = this, comp = eng.comp, shown: [CElement, number[]][] = [];
    let sig = '';
    for (const [el, i] of islands) {
      if (!el.isConnected) { this.drop(el, i); continue; }
      sync(el);
      const box = el.box as Box | null, cs = box?.style;
      let fixed = false, opacity = 1, top = false;
      const q = el.getBoundingClientRect(), w = box ? box.w - box.bl - box.br - box.pl - box.pr : 0, h = box ? box.h - box.bt - box.bb - box.pt - box.pb : 0;
      const k = box && box.w ? q.width / box.w : 1;
      const x = q.x + (box ? box.bl + box.pl : 0) * k, y = q.y + (box ? box.bt + box.pt : 0) * k;
      // what of it the boxes around it show
      let [x0, y0, x1, y1] = [x, y, x + w * k, y + h * k], round = '';
      if (cs) round = [cs.rTL, cs.rTR, cs.rBR, cs.rBL].some(v => radius(v) > 0) ? [cs.rTL, cs.rTR, cs.rBR, cs.rBL].map(v => `${Math.max(0, radius(v) - box!.bl - box!.pl)}px`).join(' ') : '';
      for (let p: CNode | null = el; p && p.nodeType === ELEMENT_NODE; p = p.parentNode) {
        const e = p as CElement, b = e.box as Box | null;
        if (e._topLayer) top = true;
        if (!b) continue;
        opacity *= b.style.opacity;
        if (b.style.position === 'fixed') fixed = true;
        if (e !== el && e.localName !== 'html' && e.localName !== 'body' && b.style.overflowX !== 'visible') {
          const r = e.getBoundingClientRect(), a = [r.x + b.bl * k, r.y + b.bt * k, r.right - b.br * k, r.bottom - b.bb * k];
          if (!round && radius(b.style.rTL) > 0 && Math.abs(a[0] - x) < 1 && Math.abs(a[1] - y) < 1) round = [b.style.rTL, b.style.rTR, b.style.rBR, b.style.rBL].map(v => `${Math.max(0, radius(v) - b.bl)}px`).join(' ');
          x0 = Math.max(x0, a[0]); y0 = Math.max(y0, a[1]); x1 = Math.min(x1, a[2]); y1 = Math.min(y1, a[3]);
        }
      }
      const shows = !!box && w > 0 && h > 0 && x1 > x0 && y1 > y0 && cs!.visibility === 'visible' && opacity > 0;
      const over = fixed || top;
      const host = over ? comp.islandsTop : comp.islands;
      if (i.wrap.parentNode !== host) host.appendChild(i.wrap);
      if (i.real.parentNode !== i.wrap) i.wrap.appendChild(i.real);
      let css = 'position:absolute;visibility:hidden;width:0;height:0;overflow:hidden';
      if (shows) {
        const cx = (Math.max(0, x0) + Math.min(innerWidth, x1)) / 2, cy = (Math.max(0, y0) + Math.min(innerHeight, y1)) / 2;
        const on = cx > 0 && cy > 0 && cx < innerWidth && cy < innerHeight, hit = on ? eng.elementFromPoint(cx, cy) : null;
        const [ox, oy] = over ? [0, 0] : [window.scrollX, window.scrollY];
        const clip = x0 > x || y0 > y || x1 < x + w * k - 0.01 || y1 < y + h * k - 0.01 || round ? `clip-path:inset(${(y0 - y) / k}px ${(x + w * k - x1) / k}px ${(y + h * k - y1) / k}px ${(x0 - x) / k}px${round ? ` round ${round}` : ''});` : '';
        css = `position:absolute;left:${x + ox}px;top:${y + oy}px;width:${w}px;height:${h}px;${k !== 1 ? `transform:scale(${k});transform-origin:0 0;` : ''}${clip}opacity:${opacity};pointer-events:${cs!.pointerEvents === 'none' ? 'none' : 'auto'};visibility:${over && on && hit && hit !== el && !hit.contains(el) ? 'hidden' : 'visible'}`;
        if (on && cs!.pointerEvents !== 'none') { const r = [Math.max(0, x0), Math.max(0, y0), Math.min(innerWidth, x1), Math.min(innerHeight, y1)]; shown.push([el, r]); sig += r.join(); }
      }
      if (css !== i.css) { i.css = css; i.wrap.style.cssText = css; }
      const own = `display:block;border:0;margin:0;padding:0;width:100%;height:100%;max-width:none;max-height:none;object-fit:${cs?.objectFit ?? 'contain'};object-position:${cs?.objectPosition ?? '50% 50%'};background:transparent;color-scheme:${cs?.colorScheme ?? 'normal'}`;
      if (i.kids !== own) { i.kids = own; if (i.own) i.real.style.cssText = own; else for (const d of own.split(';')) { const [p, v] = d.split(/:(.*)/); i.real.style.setProperty(p, v, 'important'); } }
    }
    // the pointer goes to them where nothing is above them (looked up once scrolling pauses)
    this.shown = shown;
    const moved = sig !== this.sig;
    this.sig = sig;
    if (!shown.length) this.open([]);
    else if (!moved) this.cutOut();
    else { clearTimeout(this.timer); this.timer = setTimeout(() => this.cutOut(), 60); }
  }
  private shown: [CElement, number[]][] = [];
  private sig = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private cutOut() {
    const holes: string[] = [];
    for (const [el, [x0, y0, x1, y1]] of this.shown) {
      const own = (x: number, y: number) => { const h = this.eng.elementFromPoint(Math.min(x1 - 0.5, Math.max(x0 + 0.5, x)), Math.min(y1 - 0.5, Math.max(y0 + 0.5, y))); return !h || h === el; };
      const cell = (a: number, b: number, c: number, d: number) => {
        const at = [own(a, b), own(c, b), own(a, d), own(c, d), own((a + c) / 2, (b + d) / 2)];
        if (at.every(v => v)) holes.push(`M${a} ${b}H${c}V${d}H${a}Z`);
        else if (at.some(v => v) && Math.max(c - a, d - b) > 4) { const m = (a + c) / 2, n = (b + d) / 2; cell(a, b, m, n); cell(m, b, c, n); cell(a, n, m, d); cell(m, n, c, d); }
      };
      const nx = Math.ceil((x1 - x0) / 96), ny = Math.ceil((y1 - y0) / 96), w = (x1 - x0) / nx, h = (y1 - y0) / ny;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) cell(x0 + i * w, y0 + j * h, x0 + (i + 1) * w, y0 + (j + 1) * h);
    }
    this.open(holes);
  }
  /** The element that takes the page's input leaves these out. */
  private open(holes: string[]) {
    const path = holes.length ? `path(evenodd,"M0 0H${innerWidth}V${innerHeight}H0Z${holes.join('')}")` : '';
    if (path !== this.cut) { this.cut = path; this.eng.comp.surface.style.clipPath = path; }
  }
  private cut = '';
}
const radius = (v: unknown): number => (typeof v === 'number' ? v : Array.isArray(v) ? radius(v[0]) : parseFloat(String(v)) || 0);
